import test from "node:test";
import assert from "node:assert/strict";
import plan from "../spotify-plan.js";
const source="s".repeat(22), a="a".repeat(22), b="b".repeat(22);
const raw={id:source,title:"Fixture",method:"playlist-embed",total:null,complete:false,positionBasis:"embed-order",trackCount:3,
 tracks:[a,b,a].map((id,i)=>({id,position:i+1,durationMs:120000}))};
const first={observed:3,total:null,complete:false,selected:[{position:1,id:"owned-a",spotifyId:a}],
 missing:[{position:2,reason:"missing"},{position:3,reason:"missing"}]};
const save=()=>plan.mergePartialLocalPlaylist([],raw,first).playlist;
test("resume reuses a saved observation without a Spotify request and only with a new same-profile candidate",()=>{
 const saved=save();let calls=0;
 const r=plan.partialResumeObservation(saved,{owner:"Ste",find:id=>{calls++;return id===a?
   [{id:"owned-a",profile:"Ste",file:"a.mp3"}]:[{id:"other-b",profile:"Emanuele",file:"b.mp3"}];}});
 assert.equal(r.preview.id,source);assert.equal(r.preview.total,null);
 assert.deepEqual(r.preview.tracks.map(x=>[x.position,x.id,x.durationMs]),[[1,a,120000],[2,b,120000],[3,a,120000]]);
 assert.deepEqual(r.probable,[{position:3,id:"owned-a",file:"a.mp3"}]);assert.equal(calls,2);
});
test("manual order edits, missing local profile ownership and old records cannot trigger an automatic retry",()=>{
 const saved=save();
 assert.equal(plan.partialResumeObservation({...saved,tracks:["changed"]},{owner:"Ste",find:()=>[]}),null);
 const noProof={...saved,partialImport:{...saved.partialImport,durations:undefined}};
 assert.equal(plan.partialResumeObservation(noProof,{owner:"Ste",find:()=>[]}),null);
 assert.equal(plan.partialResumeObservation(saved,{owner:"Ste",find:()=>[{profile:"Diego",id:"a",file:"a.mp3"}]}),null);
});
test("recreating the same canonical source never reuses a prior automatic generation",()=>{
  const existing=save(),recreated=save();
  assert.equal(existing.id,recreated.id);
  assert.notEqual(existing.partialImport.generation,recreated.partialImport.generation);
});
