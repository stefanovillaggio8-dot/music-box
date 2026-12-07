const {test}=require("node:test");
const assert=require("node:assert/strict");
const {load,link,youtubeSearch}=require("../spotify-plan.js");
const id="2HFZ1BfFTMvJKMk4rjxEI7";
const title="Canzone test";
const sample={id,type:"track",name:title,duration_ms:201234,artists:[{name:"A"},{name:"B"}],
 album:{name:"Album",images:[{url:"https://i.scdn.co/image/demo"}]},external_ids:{isrc:"ITABC2612345"}};
test("read complete track information, no audio",async()=>{
 const p=await load("spotify:track:"+id,async path=>{assert.equal(path,"/tracks/"+id);return sample});
 assert.deepEqual(p.tracks[0],{id,title,position:1,artists:["A","B"],album:"Album",cover:"https://i.scdn.co/image/demo",
 durationMs:201234,isrc:"ITABC2612345"});
 assert.equal(new URL(youtubeSearch(p.tracks[0])).hostname,"www.youtube.com");
 assert.equal(link("https://open.spotify.com.evil.example/track/"+id),null);
});
for(const total of [157,617])test("preserves order and all "+total+" Spotify items",async()=>{
 let calls=0;
 const plan=await load("https://open.spotify.com/intl-it/playlist/"+id+"?si=ignore",async path=>{
   if(path.includes("fields="))return {name:"Lunga",snapshot_id:"constant"};
   const offset=Number(new URL("https://api.spotify.com"+path).searchParams.get("offset"));
   ++calls;
   const items=Array.from({length:Math.min(50,total-offset)},(_,i)=>offset+i===101?null:{item:{...sample,name:"Track "+(offset+i)}});
   const next=offset+items.length;
   return {items,total,offset,next:next<total?"https://api.spotify.com/v1/playlists/"+id+"/items?offset="+next:null};
 });
 assert.equal(calls,Math.ceil(total/50));
 assert.equal(plan.tracks.length,total);assert(plan.tracks[101].unavailable);
 assert.equal(plan.tracks[total-1].title,"Track "+(total-1));
 assert.equal(plan.tracks[total-1].position,total);
});
test("rejects cross-origin pagination, incomplete pages and changed snapshot",async()=>{
 const url="spotify:playlist:"+id;
 for(const next of ["https://example.test/a","https://api.spotify.com/v1/me/playlists?offset=1",null]){
   await assert.rejects(load(url,async path=>path.includes("fields=")?null:{items:[{item:sample}],total:2,offset:0,next}));
 }
 let snapshot=0;
 await assert.rejects(load(url,async path=>path.includes("fields=")?{snapshot_id:"v"+(++snapshot)}:{items:[{item:sample}],total:1,offset:0,next:null}),/cambiata/);
});
