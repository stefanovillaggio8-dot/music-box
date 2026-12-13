import { test } from 'node:test';
import assert from 'node:assert/strict';
import { auditGitAudio, auditRoutedBuiltinAudio, readBuiltinAudio } from '../tools/audit-git-audio.mjs';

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

const routedSource = String.raw`
const BUILTIN = [
  { title: "Test audio 1", file: "songs/youtube-case-one.mp3" },
  { title: "Test audio 1 (same asset, different profile)", file: "songs/youtube-case-one.mp3", profile: "Diego" },
  { title: "Test audio 2", file: "songs/media-a.mp3", profile: "Diego" },
  { title: "Test audio 3", file: "songs/media-b.mp3", profile: "Ste" },
  { title: "Test audio 4", file: "songs/missing-at-runtime.mp3", profile: "Ste" },
];
const PROFILI = [{ nome: "Ste" }];
function _doveStaIlBrano(file) {
  const nome = String(file || "");
  if(/^songs\/youtube-(?:case-one|case-two)\.mp3$/.test(nome))
    return "https://raw.githubusercontent.com/stefanovillaggio8-dot/music-box/main/"+nome;
  return BRANI_ONLINE + nome;
}
`;

test('routed static audit fixes false missing counts without mixing separate repositories or disclosing rows', () => {
  const mediaTree = snapshots([
    gitEntry('songs/media-a.mp3','b',24),
    gitEntry('songs/media-b.mp3','b',24),
    gitEntry('songs/youtube-case-one.mp3','c',48)
  ]);
  const appTree = {...snapshots([
    gitEntry('songs/youtube-case-one.mp3','b',24),
    gitEntry('songs/missing-at-runtime.mp3','d',65)
  ]),sha:oid('e')};
  const result = auditRoutedBuiltinAudio({mediaTree,appTree,source:routedSource});
  assert.deepEqual(result.catalog,{references:5,found:4,unresolved:1});
  assert.deepEqual(result.bySource.appRepository,{tree:oid('e'),references:2,found:2,unresolved:0});
  assert.deepEqual(result.bySource.mediaRepository,{tree:oid('a'),references:3,found:2,unresolved:1});
  assert.deepEqual(result.crossProfile,{groups:2,samePathGroups:1,multiplePathGroups:1,aliasPathBytes:24});
  assert.equal(result.additionalGitBlobPayloadSavings,0);
  assert.equal(result.reuseGrantsVerified,0);
  const out=JSON.stringify(result);
  for(const disallowed of ["Ste","Diego","songs/","case-one","Test audio",oid('b')]) assert.ok(!out.includes(disallowed),disallowed);
});

test('routed static audit refuses an unrecognized app mapping or incomplete tree', () => {
  const valid=snapshots([gitEntry('songs/media-a.mp3','b',24)]);
  assert.throws(()=>auditRoutedBuiltinAudio({mediaTree:valid,appTree:valid,
    source:routedSource.replace('music-box/main/','music-box/other/')}),/route not recognized/);
  assert.throws(()=>auditRoutedBuiltinAudio({mediaTree:valid,appTree:{...valid,truncated:true},
    source:routedSource}),/untruncated/);
});
