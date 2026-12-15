import test from "node:test";
import assert from "node:assert/strict";
import plan from "../spotify-plan.js";
const a="a".repeat(22), b="b".repeat(22), c="c".repeat(22);
const input={method:"playlist-embed",total:null,complete:false,positionBasis:"embed-order",trackCount:4,
 tracks:[a,b,a,c].map((id,i)=>({id,position:i+1,durationMs:120000}))};
const options={owner:"Ste",active:()=>true,recheck:()=>true,prove:()=>true,find:id=>
 id===a?[{id:"file-a",profile:"Ste",file:"a.mp3"}]:id===c?[{id:"file-c",profile:"Ste",file:"c.mp3"}]:
 [{id:"foreign-b",profile:"Emanuele",file:"b.mp3"}]};
test("private reuse leaves gaps, keeps duplicate occurrences and never declares completeness",async()=>{
 let proven=0;
 const r=await plan.selectPartialPlaylistTracks(input,{...options,prove:()=>{proven++;return true;}});
 assert.deepEqual(r.selected.map(x=>[x.position,x.id]),[[1,"file-a"],[3,"file-a"],[4,"file-c"]]);
 assert.deepEqual(r.missing.map(x=>x.position),[2]);assert.equal(r.total,null);assert.equal(r.complete,false);
 assert.equal(proven,2);
});
test("rejects overtaken profile/read and leaves unverified files out",async()=>{
 await assert.rejects(plan.selectPartialPlaylistTracks(input,{...options,recheck:()=>false}));
 const r=await plan.selectPartialPlaylistTracks(input,{...options,prove:()=>false});
 assert.equal(r.selected.length,0);assert.equal(r.missing.length,4);
 await assert.rejects(plan.selectPartialPlaylistTracks({...input,tracks:input.tracks.slice().reverse()},options));
});
