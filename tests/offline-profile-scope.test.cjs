"use strict";
const {test}=require("node:test"),assert=require("node:assert/strict"),fs=require("node:fs"),vm=require("node:vm");
const app=fs.readFileSync(process.env.MB_APP||require("node:path").join(__dirname,"../app.js"),"utf8");
const deferred=()=>{let resolve;const promise=new Promise(r=>resolve=r);return {promise,resolve}};
const spin=async pred=>{for(let i=0;i<30&&!pred();i++)await Promise.resolve();assert.ok(pred(),"awaited stage reached")};
const chunk=(a,b)=>{let i=app.indexOf(a),j=app.indexOf(b,i);assert.ok(i>=0&&j>i);return app.slice(i,j)};
const read=chunk("  async function _elencoOfflineDelProfilo(","  async function refreshCachedSongs()");
const refresh=chunk("  async function refreshCachedSongs()","  // A complete MP3 already in temporary streaming cache");
const scan=chunk("  async function scanOffline() {","  /* Ste: \"nelle canzoni nuove");
const cacheVars=app.match(/  let cachedSongs = new Set\(\);(?:\n  let cachedSongsOwner[^\n]*\n)?/)?.[0]||"let cachedSongs=new Set();";
test("an explicit offline cache inventory owner cannot be silently replaced by the selected profile",async()=>{
 const names={"prefix-brani-Ste":[{url:"s.mp3"}],"prefix-brani-Diego":[{url:"d.mp3"}],"prefix-stream-Diego":[{url:"temp.mp3"}]};
 const api=new Function("caches",`const window={caches},profile="Ste",CACHE_PREFIX="prefix";
 const cacheBraniName=(p=profile)=>"prefix-brani-"+p,cacheStreamName=(p=profile)=>"prefix-stream-"+p;
 const _eUrlAudioOffline=()=>true,_chiaveFileOffline=x=>x;
 ${read}
 return _elencoOfflineDelProfilo;`)({keys:async()=>Object.keys(names),open:async n=>({keys:async()=>names[n]})});
 assert.deepEqual([...await api(false,"Diego")],["d.mp3","temp.mp3"]);
 assert.deepEqual([...await api(true,"Diego")],["d.mp3"]);
});
function fixture(){
 const wait=deferred(),calls=[],renders=[],nodes={};const f={wait,calls,renders,nodes};
 const api=new Function("e",`
 let profile="Ste",tracks=[{title:"Ste",url:"same.mp3"}];
 ${cacheVars}
 const _elencoOfflineDelProfilo=(saved=false,owner=profile)=>{e.calls.push({saved,owner});return e.calls.length===1?e.wait.promise:Promise.resolve(new Set(owner==="Diego"?["d.mp3"]:["same.mp3"]))};
 const render=()=>e.renders.push({owner:profile,cache:[...cachedSongs]}),absUrl=x=>x,_chiaveFileOffline=x=>x;
 const appCache=async()=>({}),$=id=>e.nodes[id]??={textContent:""},_offlineMotivo=()=>"",renderOfflineRows=rows=>e.renders.push({owner:profile,rows});
 ${refresh}
 ${scan}
 return {refresh:refreshCachedSongs,scan:scanOffline,isCached:t=>isCached(t),set:p=>{profile=p;tracks=[{title:p,url:"d.mp3"}]},cached:()=>[...cachedSongs]};`)(f);
 return {api,...f};
}
test("a late old-profile cache scan cannot overwrite fresh new-profile readiness",async()=>{
 const f=fixture(),old=f.api.refresh();await spin(()=>f.calls.length===1);
 f.api.set("Diego");await f.api.refresh();f.wait.resolve(new Set(["same.mp3"]));await old;
 assert.deepEqual(f.api.cached(),["d.mp3"]);assert.equal(f.api.isCached({url:"same.mp3"}),false);
 assert.ok(f.renders.every(r=>r.owner!=="Diego"||!r.cache?.includes("same.mp3")));
});
test("previous profile's cached readiness cannot be used immediately after switching",async()=>{
 const f=fixture(),old=f.api.refresh();await spin(()=>f.calls.length===1);f.wait.resolve(new Set(["same.mp3"]));await old;
 assert.equal(f.api.isCached({url:"same.mp3"}),true);f.api.set("Diego");
 assert.equal(f.api.isCached({url:"same.mp3"}),false);
});
test("offline panel discards its pending scan when profile changes rather than mixing two inventories",async()=>{
 const f=fixture(),old=f.api.scan();await spin(()=>f.calls.length===1);f.api.set("Diego");
 f.wait.resolve(new Set(["same.mp3"]));const rows=await old;
 assert.deepEqual(rows,[]);assert.equal(f.calls.length,1);assert.deepEqual(f.renders,[]);
});
const hooks=chunk("  let offlineBusy = false;","  // Failure details survive");
const downloads=chunk("  async function downloadAllOffline(selectedUrls) {","  function _copiaProblemiOffline");
async function allReadyFixture(unknown=false){
 const tracks=[{title:"A",url:"https://test.invalid/a"},{title:"B",url:"https://test.invalid/b"}];const pending={};
 const ctx={profile:"Ste",tracks,window:{MusicBoxMix:{}},navigator:{onLine:true,storage:{}},document:{hidden:false},Set,AbortController,
  $:()=>({textContent:""}),toast:()=>{},_offlineQueueUrl:x=>x,_chiaveFileOffline:x=>x,appCache:async()=>({}),
  scanOffline:async()=>unknown?null:tracks.map(track=>({track,state:"ok",title:track.title})),
  _persistPendingOffline:(p,r,u=[])=>pending[p]=[...r.filter(x=>x.state!=="ok").map(x=>x.track.url),...u],
  _clearPendingOffline:p=>pending[p]=[],_pendingOfflineUrls:p=>pending[p]||[],_stopWorkerOfflineBatch:async()=>{},
  cacheTrack:async()=>{throw Error("no fetch for already saved audio")}};
 vm.createContext(ctx);vm.runInContext(hooks+"\n"+downloads,ctx);
 await vm.runInContext("downloadAllOffline()",ctx);return {pending,tracks};
}
test("download all with already saved music clears its pending queue without network work",async()=>{
 const {pending}=await allReadyFixture();assert.deepEqual(pending.Ste,[]);
});
test("unavailable cache scan retains pending files and never falsely reports all downloaded",async()=>{
 const {pending,tracks}=await allReadyFixture(true);assert.deepEqual(pending.Ste,tracks.map(t=>t.url));
});
test("a later same-profile readiness refresh supersedes a pending earlier one",async()=>{
 const f=fixture(),old=f.api.refresh();await spin(()=>f.calls.length===1);await f.api.refresh();
 f.wait.resolve(new Set(["obsolete.mp3"]));await old;assert.deepEqual(f.api.cached(),["same.mp3"]);
 assert.equal(f.api.isCached({url:"obsolete.mp3"}),false);
});
