import { readFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';

const oid = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/;
const mp3 = /^songs\/[A-Za-z0-9._-]+\.mp3$/i;
const profiles = ['Ste', 'Damiano', 'Diego', 'Emanuele', 'Thomas'];

// Only the checked-in BUILTIN array of flat literal rows is in scope.
// Tokenize quoted strings to avoid recognizing apparent fields inside titles.
export function readBuiltinAudio(source) {
  const block = source.match(/^\s*const BUILTIN = \[\s*\r?\n([\s\S]*?)^\s*\];\s*$/m)?.[1];
  if (!block) throw new Error('BUILTIN catalog array not found');
  const firstProfile = source.match(/^\s*const PROFILI = \[\s*\{\s*nome:\s*"(Ste|Damiano|Diego|Emanuele|Thomas)"/m)?.[1];
  const rows = [];
  let inComment = false;
  for (const raw of block.split(/\r?\n/)) {
    const line = raw.trim();
    if (inComment || line.startsWith('/*')) {
      inComment = !line.endsWith('*/');
      continue;
    }
    if (!line || line.startsWith('//')) continue;
    if (!line.startsWith('{') || !/\},?\s*$/.test(line)) throw new Error('Malformed BUILTIN row');
    const fields = new Map();
    const endings = /(?<key>[a-zA-Z_$][\w$]*)\s*:\s*(?<quoted>"(?:[^"\\]|\\.)*")?|"(?:[^"\\]|\\.)*"/g;
    for (const entry of line.matchAll(endings)) {
      const {key, quoted} = entry.groups;
      if (!['file', 'profile'].includes(key)) continue;
      if (!quoted || fields.has(key)) throw new Error('Ambiguous BUILTIN file or profile');
      fields.set(key, JSON.parse(quoted));
    }
    const file = fields.get('file'), profile = fields.get('profile') ?? firstProfile;
    if (!mp3.test(file ?? '') || !profiles.includes(profile)) throw new Error('Unexpected BUILTIN audio path or profile');
    rows.push({file, profile});
  }
  if (inComment) throw new Error('Unclosed BUILTIN comment');
  if (!rows.length) throw new Error('Empty BUILTIN catalog');
  return rows;
}

function totals(groups) {
  let paths = 0, pathBytes = 0, objectBytes = 0;
  for (const group of groups) {
    paths += group.paths.size;
    pathBytes += group.paths.size * group.size;
    objectBytes += group.size;
  }
  return {paths, uniqueBlobs: groups.length, pathBytes, uniqueBlobBytes: objectBytes,
    repeatedPathBytes: pathBytes - objectBytes};
}

export function auditGitAudio({tree, catalog}) {
  if (!tree || tree.truncated !== false || !oid.test(tree.sha ?? '') || !Array.isArray(tree.tree)) {
    throw new Error('An untruncated Git tree API snapshot is required');
  }
  const blobs = new Map(), paths = new Map();
  for (const entry of tree.tree) {
    if (!entry || !mp3.test(entry.path ?? '')) continue;
    if (paths.has(entry.path) || entry.type !== 'blob' || !['100644', '100755'].includes(entry.mode) ||
        !oid.test(entry.sha ?? '') || !Number.isSafeInteger(entry.size) || entry.size <= 0 ||
        entry.sha.length !== tree.sha.length) throw new Error('Invalid MP3 blob metadata');
    const group = blobs.get(entry.sha) ?? {size:entry.size, paths:new Set(), catalogPaths:new Set(), profiles:new Set()};
    if (group.size !== entry.size) throw new Error('One blob has contradictory sizes');
    group.paths.add(entry.path);
    blobs.set(entry.sha, group);
    paths.set(entry.path, group);
  }
  const byProfile = Object.fromEntries(profiles.map(profile => [profile, {references:0, available:0}]));
  if (!Array.isArray(catalog) || !catalog.length) throw new Error('Explicit catalog rows required');
  for (const {file,profile} of catalog) {
    if (!mp3.test(file ?? '') || !Object.hasOwn(byProfile, profile)) throw new Error('Invalid catalog row');
    byProfile[profile].references++;
    const group = paths.get(file);
    if (!group) continue;
    byProfile[profile].available++;
    group.catalogPaths.add(file);
    group.profiles.add(profile);
  }
  const groups = [...blobs.values()];
  const across = groups.filter(g => g.profiles.size > 1);
  const withDistinctPaths = across.filter(g => g.catalogPaths.size > 1);
  const crossTotals = totals(across.map(g => ({size:g.size, paths:g.catalogPaths})));
  return {readOnly:true, tree:tree.sha, byProfile, currentHead:totals(groups),
    crossProfile:{groups:across.length, groupsWithDistinctCatalogPaths:withDistinctPaths.length, ...crossTotals},
    additionalGitBlobPayloadSavings:0, measurement:'Uncompressed object payload, not packed disk bytes or client cache usage.'};
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [treePath,sourcePath,...rest] = process.argv.slice(2);
  try {
    if (!treePath || !sourcePath || rest.length) throw new Error('Usage: node tools/audit-git-audio.mjs <media-tree.json> <app.js>');
    const tree = JSON.parse((await readFile(treePath, 'utf8')).replace(/^\uFEFF/, ''));
    const catalog = readBuiltinAudio(await readFile(sourcePath, 'utf8'));
    console.log(JSON.stringify(auditGitAudio({tree,catalog}), null, 2));
  } catch (error) {
    console.error(error.message);
    process.exitCode = 2;
  }
}
