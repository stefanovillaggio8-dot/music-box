import { test } from 'node:test';
import assert from 'node:assert/strict';
import { auditGitAudio, readBuiltinAudio } from '../tools/audit-git-audio.mjs';

const oid = ch => ch.repeat(40);
const gitEntry = (path, sha, size) => ({path, type:'blob', mode:'100644', sha:oid(sha), size});
const snapshots = entries => ({sha:oid('a'), truncated:false, tree:entries});
const catalogRow = (profile,file) => ({profile,file});

test('parses the actual catalog format safely without evaluating app code', () => {
  const script = 'const BUILTIN = [\n' +
    ' { title: "literal profile: \\"Damiano\\"", file: "songs/a.mp3" },\n' +
    ' /* this is not a real row\n' +
    ' {file: "songs/x.mp3", profile:"Ste"},\n' +
    ' */\n' +
    ' { title: "Song", file: "songs/b.mp3", profile: "Damiano" }\n];\n' +
    'const PROFILI = [{ nome: "Ste" }];';
  assert.deepEqual(readBuiltinAudio(script), [
    catalogRow('Ste','songs/a.mp3'), catalogRow('Damiano','songs/b.mp3')
  ]);
  assert.throws(() => readBuiltinAudio(script.replace('file: "songs/b.mp3"','file: "songs/b.mp3", file: "songs/x.mp3"')), /Ambiguous/);
  assert.throws(() => readBuiltinAudio(script.replace('nome: "Ste"','nome: "Unknown"')), /Unexpected/);
});

test('distinguishes one URL with multiple profile references from real path aliases', () => {
  const tree = snapshots([
    gitEntry('songs/a.mp3','b',24),
    gitEntry('songs/b.mp3','c',48),
    gitEntry('songs/c.mp3','c',48),
    gitEntry('songs/unreferenced.mp3','d',65),
  ]);
  const catalog = [
    catalogRow('Ste','songs/a.mp3'), catalogRow('Damiano','songs/a.mp3'),
    catalogRow('Ste','songs/b.mp3'), catalogRow('Diego','songs/c.mp3'),
    catalogRow('Thomas','songs/does-not-exist.mp3')
  ];
  const result = auditGitAudio({tree,catalog});
  assert.deepEqual(result.currentHead,{paths:4,uniqueBlobs:3,pathBytes:185,uniqueBlobBytes:137,repeatedPathBytes:48});
  assert.deepEqual(result.crossProfile,{groups:2,groupsWithDistinctCatalogPaths:1,paths:3,uniqueBlobs:2,pathBytes:120,uniqueBlobBytes:72,repeatedPathBytes:48});
  assert.equal(result.additionalGitBlobPayloadSavings,0);
  assert.deepEqual(result.byProfile.Thomas,{references:1,available:0});
  assert(!JSON.stringify(result).includes('songs/'));
});

test('rejects truncated trees, duplicate paths, conflicting metadata, and Git symlinks', () => {
  const catalog = [catalogRow('Ste','songs/a.mp3')];
  const a = gitEntry('songs/a.mp3','b',10), b = gitEntry('songs/b.mp3','b',30);
  assert.throws(() => auditGitAudio({tree:{...snapshots([a]),truncated:true},catalog}), /untruncated/);
  assert.throws(() => auditGitAudio({tree:snapshots([a,a]),catalog}), /Invalid MP3/);
  assert.throws(() => auditGitAudio({tree:snapshots([a,b]),catalog}), /contradictory/);
  assert.throws(() => auditGitAudio({tree:snapshots([{...a,mode:'120000'}]),catalog}), /Invalid MP3/);
});
