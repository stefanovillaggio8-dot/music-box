import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtemp, writeFile, readFile, link, rm, mkdir, symlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { auditCrossProfileAudio } from '../tools/audit-cross-profile-audio.mjs';

const buffer = Buffer.from('synthetic-audio-payload');
const grant = { license: 'CC0-1.0', reuse: 'cross-profile', sha256: createHash('sha256').update(buffer).digest('hex') };
const row = (profile, trackId, file, extra = {}) => ({ profile, trackId, file, visibility: 'public', storageScope: 'media-v1', grant, ...extra });

async function fixture(t) {
  const root = await mkdtemp(join(tmpdir(), 'mb-audit-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  await writeFile(join(root, 'a.mp3'), buffer);
  await writeFile(join(root, 'b.mp3'), buffer);
  await writeFile(join(root, 'c.mp3'), Buffer.from(buffer).fill('X', 1, 2));
  return root;
}

test('reads exact bytes, covers all profiles, preserves logical track references and all files', async t => {
  const root = await fixture(t);
  const rows = [
    row('Ste','track-1','a.mp3'), row('Damiano','track-1','b.mp3'), row('Diego','track-1','a.mp3'),
    row('Thomas','track-2','b.mp3'), row('Emanuele','track-3','a.mp3'), row('Ste','track-2','c.mp3'),
  ];
  const result = await auditCrossProfileAudio({ root, rows });
  assert.equal(result.readable, 6);
  assert.deepEqual(result.unavailable, []);
  assert.deepEqual(result.duplicates, [{
    references: rows.slice(0,5).map(({profile,trackId}) => ({profile,trackId})),
    bytesPerCopy: buffer.length, physicalCopies: 2,
    potentialBytes: buffer.length, decision: 'eligible-additive-only',
  }]);
  assert.ok(result.readOnly);
  assert.deepEqual(await readFile(join(root, 'a.mp3')), buffer);
  assert.deepEqual(await readFile(join(root, 'b.mp3')), buffer);
});

test('same pathname or hard-linked bytes are already physically shared', async t => {
  const root = await fixture(t);
  await link(join(root, 'a.mp3'), join(root, 'hardlink.mp3'));
  const r = await auditCrossProfileAudio({ root, rows: [row('Ste','1','a.mp3'),row('Diego','2','hardlink.mp3'),row('Thomas','3','a.mp3')] });
  assert.equal(r.duplicates[0].physicalCopies, 1);
  assert.equal(r.duplicates[0].decision, 'already-shared');
  assert.equal(r.duplicates[0].potentialBytes, 0);
});

test('different visibility/storage boundaries remain separate, even with matching bytes', async t => {
  const root = await fixture(t);
  for (const settings of [{visibility:'private'},{visibility:'unknown'},{storageScope:'private-repo'}]) {
    const r = await auditCrossProfileAudio({ root, rows: [row('Ste','1','a.mp3'),row('Damiano','2','b.mp3',settings)] });
    assert.equal(r.duplicates[0].decision, 'keep-separate-access-boundary');
    assert.equal(r.duplicates[0].potentialBytes, 0);
  }
});

test('refuses missing, incompatible, unattributed or content-mismatched license evidence', async t => {
  const root = await fixture(t);
  for (const evidence of [undefined, {...grant,sha256:'0'.repeat(64)}, {...grant,license:'CC-BY-4.0'},
    {...grant,license:'CC-BY-4.0',source:'https://example.test/recording',credit:'Artist'}, {...grant,reuse:'private'}]) {
    const r = await auditCrossProfileAudio({ root, rows: [row('Ste','1','a.mp3'),row('Damiano','2','b.mp3',{grant:evidence})] });
    assert.equal(r.duplicates[0].decision, 'keep-separate-unverified-rights');
  }
  const ccBy = {...grant,license:'CC-BY-4.0',source:'https://example.test/recording',credit:'Artist'};
  const r = await auditCrossProfileAudio({ root, rows: [row('Ste','1','a.mp3',{grant:ccBy}),row('Damiano','2','b.mp3',{grant:ccBy})] });
  assert.equal(r.duplicates[0].decision, 'eligible-additive-only');
});

test('reports missing inputs and rejects remote paths, traversal, and repeated logical refs', async t => {
  const root = await fixture(t);
  const r = await auditCrossProfileAudio({ root, rows: [row('Ste','1','a.mp3'),row('Damiano','2','missing.mp3')] });
  assert.deepEqual(r.unavailable,[{profile:'Damiano',trackId:'2'}]);
  assert.equal(r.duplicates.length,0);
  for (const path of ['https://example.test/file.mp3','../x.mp3','C:\\folder\\file.mp3','/absolute.mp3','a.mp3:bad.mp3']) {
    await assert.rejects(auditCrossProfileAudio({ root, rows: [row('Ste','1',path)] }), /Invalid/);
  }
  await assert.rejects(auditCrossProfileAudio({ root, rows: [row('Ste','1','a.mp3'),row('Ste','1','b.mp3')] }), /Duplicate logical/);
});

test('does not follow a junction/symlink outside the authorized local root', async t => {
  const root = await fixture(t);
  const external = join(root, 'outside');
  await mkdir(external);
  await writeFile(join(external,'outside.mp3'),buffer);
  const inner = join(root,'inside');
  await mkdir(inner);
  await symlink(external,join(inner,'junction'),process.platform === 'win32' ? 'junction' : 'dir');
  const r = await auditCrossProfileAudio({ root: inner, rows: [row('Ste','1','junction/outside.mp3')] });
  assert.deepEqual(r.unavailable,[{profile:'Ste',trackId:'1'}]);
});
