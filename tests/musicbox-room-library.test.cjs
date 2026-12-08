const assert=require("node:assert/strict");
const fs=require("node:fs");const test=require("node:test");
test("room contribution ignores views but not visibility, provenance or ownership",()=>{
 const app=fs.readFileSync("app.js","utf8");
 const fn=app.match(/roomLibrary:(\(\)=>\{[\s\S]*?\n  \}),\n  allTracks:/)?.[1];
 assert.ok(fn);
 const tracks=[
  {id:"normal",builtin:true,url:"/1",profile:"Diego"},
  {id:"cloud",builtin:true,url:"https://published.invalid/file",profile:"Diego",source:"cloud-audio"},
  {id:"copy",builtin:true,url:"/2",profile:"Ste"},
  {id:"alien",builtin:true,url:"/3",profile:"Thomas"},
  {id:"local",url:"blob:sample",profile:"Diego"},
  {id:"incoming",builtin:true,url:"/4",profile:"Diego",source:"stanza-condivisa"},
  {id:"video",builtin:true,url:"/5",profile:"Diego",youtubeId:"abc"},
  {id:"playlist",builtin:true,url:"/6",profile:"Diego"},
  {id:"marker",builtin:true,url:"/7",profile:"Diego"},
 ];
 const make=Function("tracks","profile","DEFAULT_PROFILE","_nascostiDallePlaylist","_mieiCopiati","_soloInPlaylist","_chiaveSoloInPlaylist","return "+fn);
 const f=make(tracks,"Diego","Ste",()=>new Set(["playlist"]),()=>new Set(["copy"]),new Set(["Diego:marker"]),id=>"Diego:"+id);
 assert.deepEqual(f().map(x=>x.id),["normal","cloud","copy"]);
});
test("the updated view and both service-worker caches have the same script URLs",()=>{
 const html=fs.readFileSync("index.html","utf8"),sw=fs.readFileSync("sw.js","utf8");
 for(const asset of ["stanza","app"]){
  const u=[...html.matchAll(/<script src="([^"]+)"/g)].map(x=>x[1]).find(x=>x.startsWith(asset+".js"));
  assert.match(u,/room=\d+/);
  assert.equal(sw.split('"./'+u.replaceAll("&amp;","&")+'"').length-1,2);
 }
});


test("room styles come from an isolated file included by app and both cached shells",()=>{
 const html=fs.readFileSync("index.html","utf8"),sw=fs.readFileSync("sw.js","utf8");
 const u=html.match(/<link rel="stylesheet" href="(stanza-ui\.css\?v=\d+)"/)?.[1];
 assert.ok(u);
 assert.equal(sw.split('"./'+u+'"').length-1,2);
});
