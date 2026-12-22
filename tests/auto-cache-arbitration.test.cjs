"use strict";
const {test}=require("node:test"),assert=require("node:assert/strict"),fs=require("node:fs");
const app=fs.readFileSync(process.env.MB_APP||require("node:path").join(__dirname,"../app.js"),"utf8");
const deferred=()=>{let resolve;const promise=new Promise(r=>resolve=r);return {promise,resolve}};
const spin=async pred=>{for(let i=0;i<30&&!pred();i++)await Promise.resolve();assert.ok(pred(),"awaited stage reached")};
const a=app.indexOf("  async function _scaricaDaSolaSeServe(brano)"),b=app.indexOf("  /* Libero le canzoni offline",a);
assert.ok(a>=0&&b>a);
const latch=app.includes("  let autoOfflineReservation=null;")?"let autoOfflineReservation=null;\n":"";
function fixture({holdLookup=false,holdEstimate=false,holdTrack=false,online=true}={}){
 const lookup=deferred(),estimate=deferred(),download=deferred(),calls=[],checks=[],opened=[],manual=new AbortController();
 const env={lookup,estimate,download,calls,checks,opened,holdLookup,holdEstimate,holdTrack,online,manual};
 const api=new Function("e",`
 let profile="Ste",offlineBusy=false,offlineAbort=null,offlinePreparing=false,offlineBackgroundOwner="",_vuoleSuonare=false;
 const window={caches:{}},navigator={onLine:e.online,storage:{estimate:()=>e.holdEstimate?e.estimate.promise:Promise.resolve({usage:0})},serviceWorker:{controller:{postMessage(){}}}},LS={get:(k,d)=>d},
 _usaControlliNativiIos=()=>false,CACHE_PREFIX="prefix",cacheBraniName=o=>"protected-"+o,cacheStreamName=o=>"stream-"+o,
 _copiaAudioEsatta=()=>{e.checks.push(profile);return e.holdLookup?e.lookup.promise:Promise.resolve(false)},
 streamCache=async o=>{e.opened.push(o??profile);return {}},toast=()=>{},
 cacheTrack=async(row,cache,owner,opts)=>{e.calls.push({owner,profile,url:row.track.url,signal:offlineAbort.signal});if(e.holdTrack)await e.download.promise;row.state="ok"};
 ${latch}${app.slice(a,b)}
 return {auto:_scaricaDaSolaSeServe,set:p=>profile=p,manual:()=>{offlineBusy=true;offlineAbort=e.manual},controller:()=>offlineAbort,online:v=>navigator.onLine=v};`)(env);
 return {api,...env};
}
test("two simultaneous auto-cache requests do not start parallel fetches or compete for abort ownership",async()=>{
 const f=fixture({holdLookup:true});const first=f.api.auto({url:"a.mp3"}),second=f.api.auto({url:"b.mp3"});
 await spin(()=>f.checks.length>0);f.lookup.resolve(false);await Promise.all([first,second]);
 assert.equal(f.calls.length,1);assert.equal(f.api.controller(),null);
});
test("an account switch during storage preflight does not start obsolete automatic download",async()=>{
 const f=fixture({holdEstimate:true});const job=f.api.auto({url:"a.mp3"});await spin(()=>f.opened.length>0);
 f.api.set("Diego");f.estimate.resolve({usage:0});await job;assert.equal(f.calls.length,0);
});
test("auto-cache cleanup cannot overwrite a more recent manual-download abort controller",async()=>{
 const f=fixture({holdTrack:true});const job=f.api.auto({url:"a.mp3"});await spin(()=>f.calls.length===1);
 f.api.manual();f.download.resolve();await job;assert.equal(f.api.controller(),f.manual);
});
test("no speculative auto-cache work when no internet, and no new fetch after disconnected preflight",async()=>{
 const offline=fixture({online:false});await offline.api.auto({url:"a.mp3"});assert.equal(offline.calls.length,0);
 const f=fixture({holdEstimate:true});const job=f.api.auto({url:"a.mp3"});await spin(()=>f.opened.length>0);
 f.api.online(false);f.estimate.resolve({usage:0});await job;assert.equal(f.calls.length,0);
});
test("an explicit manual save aborts temporary auto-cache work instead of competing with it",async()=>{
 const ac=new AbortController(),env={ac};
 const a=app.indexOf("  async function _downloadAllOffline(selectedUrls)"),b=app.indexOf("  function _copiaProblemiOffline",a);assert.ok(a>=0&&b>a);
 const run=new Function("e",`let offlineBusy=false,offlinePreparing=false,offlineBackgroundOwner="",offlineAbort=e.ac,offlineStopRequested=false,profile="Ste";
 const tracks=[{url:"a.mp3"}],navigator={storage:{}},document={hidden:false},window={},appCache=async()=>({}),scanOffline=async()=>[{track:tracks[0],state:"ok"}],
 $=()=>({textContent:""}),_persistPendingOffline=()=>{},_offlineQueueUrl=x=>x,_chiaveFileOffline=x=>x,toast=()=>{};
 ${app.slice(a,b)}
 return _downloadAllOffline;`)(env);
 await run();assert.equal(ac.signal.aborted,true);
});
