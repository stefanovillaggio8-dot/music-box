import test from "node:test";
import assert from "node:assert/strict";
import plan from "../spotify-plan.js";
const sourceId="s".repeat(22),a="a".repeat(22),b="b".repeat(22);
const preview={id:sourceId,title:"Example",method:"playlist-embed",total:null,complete:false,positionBasis:"embed-order",trackCount:3,
  tracks:[a,b,a].map((id,i)=>({id,position:i+1,durationMs:120000}))};
const first={observed:3,total:null,complete:false,selected:[{position:1,id:"owned-a",spotifyId:a}],
  missing:[{position:2,reason:"missing"},{position:3,reason:"missing"}]};
const next={...first,selected:[{position:1,id:"owned-a",spotifyId:a},{position:2,id:"owned-b",spotifyId:b},
 {position:3,id:"owned-a",spotifyId:a}],missing:[]};
test("an existing partial grows at exact observed positions without a duplicate or lost repeats",()=>{
 const initial=plan.mergePartialLocalPlaylist([],preview,first);
 const updated=plan.mergePartialLocalPlaylist(initial.playlists,preview,next);
 assert.equal(updated.mode,"updated");assert.equal(updated.playlists.length,1);assert.equal(updated.playlist.id,initial.playlist.id);
 assert.deepEqual(updated.playlist.tracks,["owned-a","owned-b","owned-a"]);
 assert.equal(updated.playlist.partialImport.complete,false);
 assert.equal(plan.mergePartialLocalPlaylist(updated.playlists,preview,next).mode,"unchanged");
});
test("source reorder, lost verified reference, and manual edits cannot silently rewrite a previous partial",()=>{
 const firstSave=plan.mergePartialLocalPlaylist([],preview,first);
 const tracks=preview.tracks.map((r,i)=>({...r,id:i===0?b:i===1?a:r.id}));
 assert.throws(()=>plan.mergePartialLocalPlaylist(firstSave.playlists,{...preview,tracks},{...first,selected:[{position:1,id:"owned-b",spotifyId:b}]}),/cambiata/i);
 assert.throws(()=>plan.mergePartialLocalPlaylist(firstSave.playlists,preview,{...first,selected:[],missing:[
  {position:1,reason:"missing"},...first.missing]}),/disponibile/i);
 const edited=[{...firstSave.playlist,tracks:["manual"]}];
 assert.throws(()=>plan.mergePartialLocalPlaylist(edited,preview,next),/manualmente/i);
 assert.deepEqual(edited[0].tracks,["manual"]);
});
test("real progress callbacks signal checked rows and never label other-profile files as ready",async()=>{
 const progress=[];
 const report=await plan.selectPartialPlaylistTracks(preview,{owner:"Ste",active:()=>true,recheck:()=>true,prove:()=>true,
 find:id=>id===a?[{id:"owned-a",profile:"Ste",file:"a.mp3"}]:[{id:"foreign",profile:"Emanuele",file:"b.mp3"}],
 progress:x=>progress.push(x)});
 assert.deepEqual(progress.map(x=>[x.position,x.state]),[[1,"ready"],[2,"missing"],[3,"ready"]]);
 assert.equal(progress[2].checked,3);assert.equal(progress[2].observed,3);assert.equal(report.total,null);
});
