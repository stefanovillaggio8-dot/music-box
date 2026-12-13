import assert from "node:assert/strict";
import {test} from "node:test";
import worker,{SyncQueue} from "../cloud/musicbox-sync/worker.mjs";
import {normalizeVerifiedPlaylist} from "../cloud/musicbox-sync/playlist-metadata-jobs.mjs";

const id="Q".repeat(22), link="https://open.spotify.com/playlist/"+id;
const revision="test-revision-1", source="fixture-approved";
const credential="a".repeat(48), other="b".repeat(48);
const playlistCover="https://i.scdn.co/image/C0FFEE";
const track={id:"T".repeat(22),title:"Test recording",artists:["Test artist"],album:"Test album",durationMs:120042};
const fixture=()=>({id,link,kind:"playlist",source,complete:true,immutableRevisionProven:true,snapshotId:revision,
  title:"Test playlist",cover:playlistCover,coverAuthorized:true,total:3,tracks:[
    {position:1,...track},{position:2,unavailable:true},{position:3,...track}]});

test("rejects observed-but-unproven revisions and mismatched canonical identity",()=>{
  for(const options of [{immutableRevisionProven:false},{immutableRevisionProven:undefined},{link:link+"a"}]){
    assert.throws(()=>normalizeVerifiedPlaylist({...fixture(),...options},id,source),/Unverified provider result/);
  }
  assert.equal(normalizeVerifiedPlaylist({...fixture(),coverAuthorized:false},id,source).cover,"");
});

function harness(){
  let now=1000000, reads=0;
  const profiles=new Map(),orig=Date.now;
  const env={PROFILE_TOKENS:JSON.stringify({QA:credential,Other:other}),PLAYLIST_METADATA_V1:"enabled",
    PLAYLIST_METADATA_PROFILES:"QA,Other",PLAYLIST_METADATA_SOURCE:source,
    PLAYLIST_METADATA_PROVIDER:{getVerifiedPlaylist:async()=>{reads++;return fixture();}}};
  env.QUEUE={idFromName:name=>name,get(name){
    if(!profiles.has(name)){
      let rows=new Map(), chain=Promise.resolve(),alarm=null;
      const storage={transaction(fn){
        const run=chain.then(async()=>{
          const copy=structuredClone(rows);let next=alarm;
          const ret=await fn({get:async k=>structuredClone(copy.get(k)),put:async(k,v)=>copy.set(k,structuredClone(v)),
            delete:async k=>copy.delete(k),setAlarm:async t=>{next=t}});
          rows=copy;alarm=next;return ret;
        });
        chain=run.catch(()=>{});return run;
      }};
      profiles.set(name,new SyncQueue({id:{name},storage},env));
    }
    return {fetch:(url,init)=>profiles.get(name).fetch(new Request(url,init))};
  }};
  return {start(){Date.now=()=>now;}, restore(){Date.now=orig;}, step(){now+=1000;return profiles.get("QA").alarm();},
    get reads(){return reads;}, async call(action,extra={},profile="QA"){
      const result=await worker.fetch(new Request("https://qa.invalid/v1",{method:"POST",
        headers:{origin:"https://stefanovillaggio8-dot.github.io",authorization:"Bearer "+(profile==="QA"?credential:other)},
        body:JSON.stringify({profile,action,...extra})}),env);
      return {code:result.status,data:await result.json()};
    }};
}
test("a cloud-only metadata plan keeps its source, cover, positions and immutable rows",async()=>{
  const h=harness();h.start();
  try{
    const spoof=await h.call("plan-create",{id:"f".repeat(40),origin:"spotify-verified",link,title:"False",total:3,
      providerMetadata:{source,snapshotId:revision,cover:playlistCover}});
    assert.equal(spoof.code,400);
    const queued=await h.call("playlist-metadata-request",{link});
    assert.equal(queued.data.job.state,"pending");
    await h.step();
    const ready=await h.call("playlist-metadata-status",{id});
    assert.equal(ready.data.job.audioPublished,false);
    const planId=ready.data.job.planId;
    const saved=await h.call("plan-read",{id:planId,page:0});
    assert.equal(saved.data.plan.origin,"spotify-verified");
    assert.equal(saved.data.plan.cover,playlistCover);
    assert.deepEqual(saved.data.tracks.map(r=>[r.position,r.id??null]),[[1,track.id],[2,null],[3,track.id]]);
    assert.equal((await h.call("plan-write",{id:planId,page:0,tracks:fixture().tracks})).code,403);
    assert.equal((await h.call("plan-read",{id:planId,page:0},"Other")).code,404);
    assert.equal((await h.call("plan-remove",{id:planId})).code,200);
    assert.equal((await h.call("playlist-metadata-status",{id})).code,404);
    assert.equal((await h.call("playlist-metadata-request",{link})).data.job.state,"pending");
    await h.step();
    assert.equal(h.reads,2);
  }finally{h.restore();}
});


test("the verified paste handshake is independent of oEmbed and makes no Spotify request",async()=>{
  const h=harness(), originalFetch=globalThis.fetch;
  let external=0;
  globalThis.fetch=async()=>{external++;throw Error("DNS unavailable");};
  try{
    const reply=await h.call("spotify-preview",{link});
    assert.equal(reply.code,200);
    assert.equal(reply.data.preview.playlistMetadataAuto,true);
    assert.equal(reply.data.preview.complete,false);
    assert.equal(external,0);
    assert.equal(h.reads,0);
  }finally{globalThis.fetch=originalFetch;}
});

test("repeat paste reports the original save clock without pretending to reread the source",async()=>{
  const h=harness();h.start();
  try{
    const first=await h.call("playlist-metadata-request",{link});
    assert.equal(first.data.job.state,"pending");
    assert.equal(first.data.job.savedAt,null);
    assert.notEqual(first.data.alreadySaved,true);
    await h.step();
    const verified=await h.call("playlist-metadata-status",{id});
    assert.equal(verified.data.job.savedAt,1001000);
    await h.step();
    const again=await h.call("playlist-metadata-request",{link});
    assert.equal(again.data.alreadySaved,true);
    assert.equal(again.data.job.savedAt,verified.data.job.savedAt);
    assert.equal(again.data.job.planId,verified.data.job.planId);
    assert.equal(h.reads,1);
  }finally{h.restore();}
});
