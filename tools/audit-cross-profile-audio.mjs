import { createHash } from 'node:crypto';
import { lstat, open, readFile, realpath } from 'node:fs/promises';
import { isAbsolute, relative, resolve, sep } from 'node:path';
import { pathToFileURL } from 'node:url';

const profiles = new Set(['Ste', 'Damiano', 'Diego', 'Emanuele', 'Thomas']);
const licenses = new Set(['CC0-1.0', 'CC-BY-3.0', 'CC-BY-4.0']);
const id = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;
const pathPart = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;
const digest = /^[0-9a-f]{64}$/;
const MAX_ROWS = 10000;
const MAX_BYTES = 100 * 1024 * 1024;

function checkRow(row) {
  if (!row || !profiles.has(row.profile) || !id.test(row.trackId ?? '') ||
      typeof row.file !== 'string' || row.file.length > 512 ||
      !row.file.split('/').every(part => pathPart.test(part)) ||
      !/\.mp3$/i.test(row.file) || !id.test(row.storageScope ?? '') ||
      !['public', 'private', 'unknown'].includes(row.visibility)) {
    throw new Error('Invalid audit manifest row');
  }
  return row;
}

function sharedPolicy(row, hash) {
  // A local operator-provided evidence snapshot, not an assertion inferred
  // from profile, title, source URL or the public nature of existing hosting.
  return row.visibility === 'public' && row.grant?.reuse === 'cross-profile' &&
    licenses.has(row.grant?.license) && digest.test(row.grant?.sha256 ?? '') &&
    row.grant?.sha256 === hash &&
    (row.grant.license === 'CC0-1.0' || Boolean(
      typeof row.grant.credit === 'string' && row.grant.credit.trim() &&
      typeof row.grant.source === 'string' && /^https:\/\//.test(row.grant.source)
    ));
}

function within(root, file) {
  const name = relative(root, file);
  return Boolean(name && name !== '..' && !name.startsWith('..' + sep) && !isAbsolute(name));
}

function sameFileState(a, b) {
  return ['dev','ino','size','mtimeNs','ctimeNs'].every(k => a[k] === b[k]);
}

async function hashFile(root, key) {
  const parts = key.split('/');
  let file = root;
  for (const [i, part] of parts.entries()) {
    file = resolve(file, part);
    const info = await lstat(file);
    if (info.isSymbolicLink() || (i < parts.length - 1 ? !info.isDirectory() : !info.isFile())) {
      throw new Error('Unsafe file');
    }
  }
  const actual = await realpath(file);
  if (!within(root, actual)) throw new Error('Unsafe file');
  const f = await open(actual, 'r');
  try {
    const before = await f.stat({ bigint: true });
    if (!before.isFile() || before.size <= 0n || before.size > BigInt(MAX_BYTES)) {
      throw new Error('Unsafe file size');
    }
    const named = await lstat(file, { bigint: true });
    if (!sameFileState(before, named)) throw new Error('File changed');
    const hash = createHash('sha256');
    // Bound the read even if a changing local file grows concurrently.
    for await (const chunk of f.createReadStream({ autoClose: false, end: Number(before.size) - 1 })) hash.update(chunk);
    const after = await f.stat({ bigint: true });
    const stillNamed = await lstat(file, { bigint: true });
    if (!sameFileState(before, after) || !sameFileState(before, stillNamed)) throw new Error('File changed');
    return { hash: hash.digest('hex'), bytes: Number(before.size),
      physical: before.ino ? `${before.dev}:${before.ino}` : actual };
  } finally { await f.close(); }
}

export async function auditCrossProfileAudio({ root, rows }) {
  if (!Array.isArray(rows) || rows.length > MAX_ROWS) throw new Error('Expected an explicit manifest of at most 10,000 rows');
  const keys = new Set(), groups = new Map(), examined = new Map(), unavailable = [];
  for (const raw of rows) {
    const row = checkRow(raw);
    const key = `${row.profile}/${row.trackId}`;
    if (keys.has(key)) throw new Error('Duplicate logical track reference');
    keys.add(key);
  }
  root = await realpath(root);
  for (const row of rows) {
    const ref = { profile: row.profile, trackId: row.trackId };
    if (!examined.has(row.file)) examined.set(row.file, await hashFile(root, row.file).catch(() => null));
    const blob = examined.get(row.file);
    if (!blob) { unavailable.push(ref); continue; }
    const group = groups.get(blob.hash) ?? [];
    group.push({ ref, blob, row });
    groups.set(blob.hash, group);
  }
  const duplicates = [];
  for (const group of groups.values()) {
    if (new Set(group.map(x => x.ref.profile)).size < 2) continue;
    const copies = new Set(group.map(x => x.blob.physical)).size;
    const scope = new Set(group.map(x => x.row.storageScope));
    const licensable = group.every(x => sharedPolicy(x.row, x.blob.hash));
    const licenseConsistent = new Set(group.map(x => x.row.grant?.license)).size === 1;
    const scopeSafe = scope.size === 1 && group.every(x => x.row.visibility === 'public');
    const decision = !scopeSafe ? 'keep-separate-access-boundary' :
      !licensable || !licenseConsistent ? 'keep-separate-unverified-rights' :
      copies <= 1 ? 'already-shared' : 'eligible-additive-only';
    duplicates.push({
      references: group.map(x => x.ref),
      bytesPerCopy: group[0].blob.bytes,
      physicalCopies: copies,
      decision,
      potentialBytes: decision === 'eligible-additive-only' ? (copies - 1) * group[0].blob.bytes : 0,
    });
  }
  return { readOnly: true, rows: rows.length, readable: rows.length - unavailable.length, unavailable, duplicates };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [root, manifest, ...extra] = process.argv.slice(2);
  if (!root || !manifest || extra.length) {
    console.error('Usage: node tools/audit-cross-profile-audio.mjs <audio-root> <explicit-manifest.json>');
    process.exitCode = 2;
  } else {
    try {
      const result = await auditCrossProfileAudio({ root, rows: JSON.parse(await readFile(manifest, 'utf8')) });
      console.log(JSON.stringify(result, null, 2));
      if (result.unavailable.length) process.exitCode = 2;
    } catch {
      console.error('Audit failed: verify the root and manifest schema. No changes were made.');
      process.exitCode = 2;
    }
  }
}
