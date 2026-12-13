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

function validateGitTree(tree) {
  if (!tree || tree.truncated !== false || !oid.test(tree.sha ?? '') || !Array.isArray(tree.tree)) {
    throw new Error('An untruncated Git tree API snapshot is required');
  }
}

export function auditGitAudio({tree, catalog}) {
  validateGitTree(tree);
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

function readMainRepositoryAudioPaths(source) {
  // Recognize only the static dispatch rule in the actual player. Do not execute
  // application JavaScript or infer a fallback from finding a same-named blob.
  const body = /function _doveStaIlBrano\(file\) \{([\s\S]*?)\n[ \t]*\}/.exec(source)?.[1];
  const routes = [...(body ?? '').matchAll(/^[ \t]*if\(\/\^songs\\\/youtube-\(\?:([A-Za-z0-9_-]+(?:\|[A-Za-z0-9_-]+)*)\)\\\.mp3\$\/\.test\(nome\)\)[ \t]*\r?\n[ \t]*return "https:\/\/raw\.githubusercontent\.com\/stefanovillaggio8-dot\/music-box\/main\/"\+nome;[ \t]*$/gm)];
  if (routes.length !== 1) throw new Error('Main repository audio route not recognized');
  return new Set(routes[0][1].split('|').map(name => 'songs/youtube-' + name + '.mp3'));
}

export function auditRoutedBuiltinAudio({mediaTree, appTree, source}) {
  const routed = readMainRepositoryAudioPaths(source);
  const catalog = readBuiltinAudio(source);
  const bySource = {};
  const crossProfile = {groups:0, samePathGroups:0, multiplePathGroups:0, aliasPathBytes:0};
  let found = 0;
  for (const [label,tree,appHosted] of [
    ['mediaRepository',mediaTree,false], ['appRepository',appTree,true]
  ]) {
    const rows = catalog.filter(row => routed.has(row.file) === appHosted);
    validateGitTree(tree);
    let count = 0;
    if (rows.length) {
      // Separately scoped Git repositories can contain the same object ID. Do
      // not conflate access or existing physical objects across repositories.
      const audit = auditGitAudio({tree,catalog:rows});
      count = Object.values(audit.byProfile).reduce((sum,value) => sum + value.available, 0);
      crossProfile.groups += audit.crossProfile.groups;
      crossProfile.samePathGroups += audit.crossProfile.groups - audit.crossProfile.groupsWithDistinctCatalogPaths;
      crossProfile.multiplePathGroups += audit.crossProfile.groupsWithDistinctCatalogPaths;
      crossProfile.aliasPathBytes += audit.crossProfile.repeatedPathBytes;
    }
    bySource[label] = {tree:tree.sha,references:rows.length,found:count,unresolved:rows.length-count};
    found += count;
  }
  return {readOnly:true, catalog:{references:catalog.length,found,unresolved:catalog.length-found}, bySource, crossProfile,
    additionalGitBlobPayloadSavings:0, reuseGrantsVerified:0,
    measurement:'Static configured routes compared to Git tree metadata; no network playback or rights verification.'};
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [treePath,sourcePath,...rest] = process.argv.slice(2);
  try {
    const routed = rest.length === 2 && rest[0] === '--app-tree';
    if (!treePath || !sourcePath || (rest.length && !routed)) {
      throw new Error('Usage: node tools/audit-git-audio.mjs <media-tree.json> <app.js> [--app-tree <app-tree.json>]');
    }
    const parseTree = async file => JSON.parse((await readFile(file, 'utf8')).replace(/^\uFEFF/, ''));
    const tree = await parseTree(treePath), source = await readFile(sourcePath, 'utf8');
    const report = routed ? auditRoutedBuiltinAudio({mediaTree:tree,appTree:await parseTree(rest[1]),source}) :
      auditGitAudio({tree,catalog:readBuiltinAudio(source)});
    console.log(JSON.stringify(report, null, 2));
  } catch (error) {
    console.error(error.message);
    process.exitCode = 2;
  }
}
