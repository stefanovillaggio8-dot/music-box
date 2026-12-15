import {test} from "node:test";
import assert from "node:assert/strict";
import {mkdtemp,readdir,rm,writeFile,readFile} from "node:fs/promises";
import {tmpdir} from "node:os";
import {join,resolve,dirname,basename} from "node:path";
import {NEGATIVE_TTL,POSITIVE_TTL,eligibleRecording,recordingEdition,readRecordingCache,sourceCacheKey,writeRecordingCache} from "./recording-search-policy.mjs";
const track={id:"Abcd123",origin:"listenbrainz",title:"A Song",artists:["An Artist"],album:"First album",durationMs:121500};
const source={title:track.title,artist:track.artists[0],durationMs:track.durationMs,provider:"commons",
  url:"https://upload.wikimedia.org/wikipedia/commons/a/a0/A_Song.ogg",sourceUrl:"https://commons.wikimedia.org/wiki/File:A_Song.ogg",
  license:"CC-BY-4.0",licenseUrl:"https://creativecommons.org/licenses/by/4.0/",credit:"Recording artist",sha1:"a".repeat(40)};
const match={overall:true,isrcMatch:"unknown"};
const positive={found:true,source,match},negative={found:false,source:null,error:"no-authorized-source"};
const now=1780000000000;
async function sandbox(run){
 const root=await mkdtemp(join(tmpdir(),"mb-recording-policy-test-"));
 try{await run(root);}finally{
  assert.equal(dirname(resolve(root)),resolve(tmpdir())); assert.ok(basename(root).startsWith("mb-recording-policy-test-"));
  await rm(root,{recursive:true,force:true});
 }
}
test("cache identities include album, version, original provider and case-sensitive Spotify ID",()=>{
 for(const alternate of [{album:"other"},{origin:"spotify-verified"},{version:"Live"},{id:"abcd123"},{listenbrainzMbid:"other"}])
    assert.notEqual(sourceCacheKey(track),sourceCacheKey({...track,...alternate}));
});
test("version comparison keeps radio edit, remix, live and remaster year apart",()=>{
 assert.equal(recordingEdition("A Song - 2015 Remaster"),"remaster|2015");
 for(const title of ["A Song (Live)","A Song (Radio Edit)","A Song (Remix)","A Song (Instrumental)"])
   assert.equal(eligibleRecording(track,{...source,title},match),false);
 assert.equal(eligibleRecording({...track,title:"A Song - 2011 Remaster"},{...source,title:"A Song - 2015 Remaster"},match),false);
});
test("no licence is inferred from YouTube, a wrong hash, or an artist/ISRC conflict",()=>{
 assert.equal(eligibleRecording(track,source,match),true);
 assert.equal(eligibleRecording(track,{...source,url:"https://www.youtube.com/watch?v=fixture"},match),false);
 assert.equal(eligibleRecording(track,{...source,sha1:""},match),false);
 assert.equal(eligibleRecording(track,source,{...match,isrcMatch:"conflict"}),false);
 assert.equal(eligibleRecording(track,source,{...match,overall:false}),false);
});
test("positive grant expires and a cache hit cannot extend the grant",()=>sandbox(async root=>{
 await writeRecordingCache(root,track,positive,now);
 assert.deepEqual(await readRecordingCache(root,track,now+POSITIVE_TTL-1),positive);
 await writeRecordingCache(root,track,{...positive,fromCache:true},now+POSITIVE_TTL-1);
 assert.equal(await readRecordingCache(root,track,now+POSITIVE_TTL),null);
 assert.equal((await readdir(root)).length,1);
}));
test("negative lookup expires sooner and legacy entries are ignored",()=>sandbox(async root=>{
 await writeRecordingCache(root,track,negative,now);
 assert.deepEqual(await readRecordingCache(root,track,now+NEGATIVE_TTL-1),negative);
 assert.equal(await readRecordingCache(root,track,now+NEGATIVE_TTL),null);
 await writeFile(join(root,sourceCacheKey(track)+".json"),JSON.stringify({result:positive,cachedAt:now}));
 assert.equal(await readRecordingCache(root,track,now+3),null);
}));
test("proof edited in persisted cache is rejected at read time",()=>sandbox(async root=>{
 await writeRecordingCache(root,track,positive,now);
 const f=join(root,sourceCacheKey(track)+".json");
 const data=JSON.parse(await readFile(f,"utf8"));
 data.result.source.licenseUrl="https://creativecommons.org/licenses/by-nc/4.0/";
 await writeFile(f,JSON.stringify(data));
 assert.equal(await readRecordingCache(root,track,now+1),null);
}));