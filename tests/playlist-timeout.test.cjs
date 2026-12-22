"use strict";
const {test}=require("node:test"),assert=require("node:assert/strict"),fs=require("node:fs");
const app=fs.readFileSync(process.env.MB_APP||require("node:path").join(__dirname,"../app.js"),"utf8");
const deferred=()=>{let resolve;const promise=new Promise(r=>resolve=r);return {promise,resolve}};
const spin=async pred=>{for(let i=0;i<30&&!pred();i++)await Promise.resolve();assert.ok(pred(),"awaited stage reached")};
const a=app.indexOf("let _playlistInvioUltimo ="),b=app.indexOf("  /* ---------- Cosa togliere",a);assert.ok(a>=0&&b>a);
test("an unresponsive playlist POST has a bounded abort and leaves the newer unsent state pending",async()=>{
 const timers=[],requests=[],mem=new Map();
 const fetch=(url,options)=>new Promise((resolve,reject)=>{
  requests.push(options);
  options.signal?.addEventListener("abort",()=>reject(Error("timeout")),{once:true});
 });
 const make=new Function("fetch","mem","timers",`let profile="Ste",playlists=[{id:"pl-a",name:"A",tracks:["one"]}],_playlistDaSincronizzare=false;
 const SERVIZIO_PUBBLICA="https://fixture.invalid", LS={get:(k,d)=>k==="mb.chiave"?"qa-key":mem.get(k)??d,set:(k,v)=>mem.set(k,v)},
 setTimeout=(cb,ms)=>{timers.push({cb,ms});return timers.length},clearTimeout=()=>{};
 ${app.slice(a,b)}
 return {save:_salvaPlaylistCondivise,edit:x=>playlists[0].tracks=x,dirty:()=>_playlistDaSincronizzare};`);
 const f=make(fetch,mem,timers),old=f.save();await spin(()=>requests.length===1);
 f.edit(["one","two"]);const queued=f.save();await Promise.resolve();
 assert.equal(requests.length,1);assert.ok(requests[0].signal,"request must be cancellable");
 assert.equal(timers[0].ms,8000);timers[0].cb();assert.equal(await old,false);assert.equal(await queued,false);
 assert.equal(requests.length,1,"do not race an uncertain receipt with an immediate retry");
 assert.equal(f.dirty(),true);assert.equal(mem.get("mb.playlistDaSincronizzare"),true);
});
