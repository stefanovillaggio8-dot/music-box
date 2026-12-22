"use strict";
const {test}=require("node:test"),assert=require("node:assert/strict"),fs=require("node:fs");
const app=fs.readFileSync(process.env.MB_APP||require("node:path").join(__dirname,"../app.js"),"utf8");
const deferred=()=>{let resolve;const promise=new Promise(r=>resolve=r);return {promise,resolve}};
const spin=async pred=>{for(let i=0;i<30&&!pred();i++)await Promise.resolve();assert.ok(pred(),"awaited stage reached")};
const a=app.indexOf("let _playlistInvioUltimo ="),b=app.indexOf("  /* ---------- Cosa togliere",a);assert.ok(a>=0&&b>a);
function fixture(){
 const requests=[],mem=new Map(),fixture={requests,mem};
 const fetch=(url,options)=>{const wait=deferred();requests.push({wait,payload:JSON.parse(options.body),url});return wait.promise};
 const api=new Function("fetch","mem",`let profile="Ste",playlists=[{id:"pl-a",name:"A",tracks:["one"]}],_playlistDaSincronizzare=false;
 const SERVIZIO_PUBBLICA="https://fixture.invalid", LS={get:(k,d)=>k==="mb.chiave"?"qa-key":mem.get(k)??d,set:(k,v)=>mem.set(k,v)};
 ${app.slice(a,b)}
 return {save:_salvaPlaylistCondivise,edit:x=>playlists[0].tracks=x,select:p=>{profile=p},dirty:()=>_playlistDaSincronizzare};`)(fetch,mem);
 return {api,...fixture};
}
test("rapid playlist edits serialize real posts, submitting the latest payload after the pending acknowledgement",async()=>{
 const f=fixture(),first=f.api.save();await spin(()=>f.requests.length===1);
 f.api.edit(["one","two"]);const second=f.api.save();await Promise.resolve();assert.equal(f.requests.length,1);
 f.requests[0].wait.resolve({ok:true});await spin(()=>f.requests.length===2);
 assert.deepEqual(f.requests[0].payload.playlist[0].tracks,["one"]);assert.deepEqual(f.requests[1].payload.playlist[0].tracks,["one","two"]);
 f.requests[1].wait.resolve({ok:true});await Promise.all([first,second]);assert.equal(f.api.dirty(),false);
});
test("an older acknowledgement must leave unsubmitted local playlist changes marked pending",async()=>{
 const f=fixture(),job=f.api.save();await spin(()=>f.requests.length===1);f.api.edit(["one","two"]);
 f.requests[0].wait.resolve({ok:true});await job;assert.equal(f.api.dirty(),true);assert.equal(f.mem.get("mb.playlistDaSincronizzare"),true);
});
test("an older acknowledgement cannot clear pending state belonging to a now-selected profile",async()=>{
 const f=fixture(),job=f.api.save();await spin(()=>f.requests.length===1);f.api.select("Diego");f.api.edit(["D"]);
 f.requests[0].wait.resolve({ok:true});await job;assert.equal(f.api.dirty(),true);
});
test("identical saves of an acknowledged current-profile playlist are not posted again",async()=>{
 const f=fixture(),job=f.api.save();await spin(()=>f.requests.length===1);f.requests[0].wait.resolve({ok:true});await job;
 assert.equal(await f.api.save(),true);assert.equal(f.requests.length,1);
});
test("an identical payload on another account is not mistaken for a prior acknowledgement",async()=>{
 const f=fixture(),job=f.api.save();await spin(()=>f.requests.length===1);f.requests[0].wait.resolve({ok:true});await job;
 f.api.select("Diego");const second=f.api.save();await spin(()=>f.requests.length===2);f.requests[1].wait.resolve({ok:true});assert.equal(await second,true);
});
