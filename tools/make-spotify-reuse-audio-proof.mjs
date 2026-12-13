import {readFile,writeFile} from "node:fs/promises";
import {resolve} from "node:path";
const [analysisPath,treePath,outputPath]=process.argv.slice(2);
if(!analysisPath||!treePath||!outputPath)throw Error("usage: node tools/make-spotify-reuse-audio-proof.mjs <published acoustic index> <non-truncated public media tree> <output>");
const [analysis,media]=await Promise.all([analysisPath,treePath].map(async path=>JSON.parse(await readFile(resolve(path),"utf8"))));
const sha=/^[a-f0-9]{40}$/;
if(!analysis?.entries||!sha.test(media?.sha??"")||media.truncated!==false||!Array.isArray(media.tree))
  throw Error("Full public media tree and the published analysis are required.");
const paths=new Map();
for(const row of media.tree){
  if(/^songs\/track-[1-9]\d{0,9}\.mp3$/.test(row?.path||"")&&row.type==="blob"&&sha.test(row.sha)){
    if(paths.has(row.path))throw Error("Ambiguous physical path in media tree.");
    paths.set(row.path,row.sha);
  }
}
const files={};
for(const [path,currentHash] of paths){
  const duration=analysis.entries["audio/"+path], ms=Math.round(duration?.duration*1000);
  if(duration?.status==="ok"&&duration.sha===currentHash&&Number.isSafeInteger(ms)&&ms>=250&&ms<=86400000)
    files[path.slice("songs/track-".length,-4)]=[currentHash,ms];
}
if(!Object.keys(files).length)throw Error("No measurements matched current blobs.");
await writeFile(resolve(outputPath),JSON.stringify({version:1,mediaTree:media.sha,files})+"\n");
console.log(JSON.stringify({measuredExactPublishedBlobs:Object.keys(files).length,sourceTree:media.sha,missingOrUnverifiedPaths:paths.size-Object.keys(files).length}));
