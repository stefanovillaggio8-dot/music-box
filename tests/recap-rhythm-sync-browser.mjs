import {createRequire} from "node:module";
import {readFileSync} from "node:fs";
import {createServer} from "node:http";
import assert from "node:assert/strict";
import worker,{SyncQueue} from "../cloud/musicbox-sync/worker.mjs";
const {chromium,webkit,devices}=createRequire(import.meta.url)("playwright");
const app=readFileSync("app.js","utf8");
const extract=(start,end)=>{
  const a=app.indexOf(start),b=app.indexOf(end,a+start.length);
  assert.ok(a>=0&&b>a);return app.slice(a,b);
};
const creds={Ste:"s".repeat(48),Diego:"d".repeat(48)};
const env={PROFILE_TOKENS:JSON.stringify(creds),RECAP_RHYTHM_V1:"enabled"};
const origin="https://stefanovillaggio8-dot.github.io";
const queues=new Map(),posts=[];
const realNow=Date.now,rollover=new Date(Date.UTC(Math.max(2027,new Date().getUTCFullYear()),0,2,9));
env.QUEUE={idFromName:x=>x,get(name){
  if(!queues.has(name)){
    const map=new Map();let chain=Promise.resolve();
    const queue=new SyncQueue({storage:{transaction(fn){
      const run=chain.then(()=>fn({get:async k=>structuredClone(map.get(k)),
        put:async(k,v)=>map.set(k,structuredClone(v)),delete:async k=>map.delete(k)}));
      chain=run.catch(()=>{});return run;
    }}},env);
    queues.set(name,{fetch:(url,init)=>queue.fetch(new Request(url,init))});
  }return queues.get(name);
}};
const server=createServer(async(req,res)=>{
  try{
    if(req.url==="/v1"&&req.method==="POST"){
      const chunks=[];for await(const p of req)chunks.push(p);
      const body=Buffer.concat(chunks).toString();posts.push(JSON.parse(body));
      const out=await worker.fetch(new Request(origin+"/v1",{method:"POST",
        headers:{origin,authorization:req.headers.authorization},body}),env);
      res.writeHead(out.status,{"content-type":"application/json"});res.end(await out.text());return;
    }
    const p=new URL(req.url,"http://localhost").searchParams;
    const owner=p.get("owner")||"Ste",key=p.get("key")||creds[owner];
    res.setHeader("content-type","text/html; charset=utf-8");
    res.end(`<!doctype html><main id="recapPanel"><button id="recapCloudToggle">Toggle</button><output id="recapCloudStatus"></output></main><script>
    let profile=${JSON.stringify(owner)};const $=s=>document.getElementById(s);
    ${extract("  const LS = {","  let lyricsData")}
    ${extract("  function _chiaveMensile(","  function statisticheProfilo(")}
    ${extract("  function _recapAnnoDaArchiviare(","  let _recapStories=")}
    const statisticheProfilo=()=>({});
    const _riepilogoAnnoDaStats=(_,anno,nome)=>({anno,nome,secondi:1});
    const _pcSyncBase=location.origin,_pcKey=owner=>"mb.pcSync.v1."+encodeURIComponent(owner);
    LS.set(_pcKey(profile),${JSON.stringify(key)});
    ${extract("  async function _pcSyncCall(","  const _pcPushLocal=")}
    const year=new Date().getFullYear();
    _recapCloudPaint();
    window.test={
      toggle:_recapCloudToggle,sync:()=>_recapCloudRefresh(true), opt:()=>_recapCloudSettings(profile),
      plays:async(n,day,h)=>{await Promise.all(Array.from({length:n},async()=>{const event={},d=new Date(year,1,day,h);
        await Promise.all([_recapRegistraRitmoCloud(profile,d,event),_recapRegistraRitmoCloud(profile,d,event)]);}));},
      localPlay:()=>_recapRegistraRitmo(profile,new Date(year,1,2,7)),
      december:async()=>{const d=new Date(year-1,11,31,23);_recapRegistraRitmo(profile,d);await _recapRegistraRitmoCloud(profile,d,{});},
      previousAck:()=>LS.get(_recapCloudDataKey(profile,_recapCloudSettings(profile)?.id,year-1)+".last",null),
      previousArchive:()=>_recapStatsDelProfilo(profile,year-1,new Date(year,0,2)),
      oldReplay:install=>_pcSyncCall(profile,LS.get(_pcKey(profile),""),"recap-rhythm-v1",{operation:"sync",year:year-1,install,days:{"12-31":[0,0,0,1]}}).catch(e=>e.status),
      oldPeer:()=>_pcSyncCall(profile,LS.get(_pcKey(profile),""),"recap-rhythm-v1",{operation:"sync",year:year-1,install:_recapCloudSettings(profile).id,days:{}}),
      local:()=>LS.get(_recapRitmoKey(profile,year),{}),
      rows:()=>LS.get(_recapCloudDataKey(profile,_recapCloudSettings(profile)?.id,year),{}),
      ack:()=>LS.get(_recapCloudDataKey(profile,_recapCloudSettings(profile)?.id,year)+".last",null),
      archive:()=>_recapStatsDelProfilo(profile,year,new Date(year+1,0,2)),
      visible:()=>_recapCloudSnapshot(profile,year)
    };<\/script>`);
  }catch(e){res.writeHead(500);res.end("fixture failure");console.error(e);}
});
await new Promise(r=>server.listen(0,"127.0.0.1",r));
let wk,cr;
try{
  const base="http://127.0.0.1:"+server.address().port;
  wk=await webkit.launch();
  cr=await chromium.launch();
  const phone=await wk.newContext({...devices["iPhone 13"],timezoneId:"Europe/Rome"}),desktop=await cr.newContext({timezoneId:"America/Los_Angeles"}),other=await cr.newContext();
  const pageA=await phone.newPage(), tabA=await phone.newPage(),pageB=await desktop.newPage(),pageD=await other.newPage();
  const pages=[pageA,tabA,pageB,pageD],errors=[];
  pages.forEach(page=>page.on("pageerror",error=>errors.push(error.message)));
  Date.now=()=>rollover.getTime();
  await Promise.all(pages.map(page=>page.clock.setFixedTime(rollover)));
  await Promise.all([pageA.goto(base),tabA.goto(base),pageB.goto(base),pageD.goto(base+"?owner=Diego")]);
  await pageA.evaluate(async()=>{window.test.localPlay();await window.test.plays(3,2,8);});
  assert.equal(posts.length,0);
  assert.deepEqual(await pageA.evaluate(()=>window.test.rows()),{});
  await Promise.all([pageA.getByRole("button").click(),pageB.getByRole("button").click(),pageD.getByRole("button").click()]);
  for(const p of [pageA,pageB,pageD])await p.getByText(/Aggiornamento riuscito/).waitFor();
  assert.equal((await pageA.evaluate(()=>window.test.opt())).id,(await tabA.evaluate(()=>window.test.opt())).id);
  assert.notEqual((await pageA.evaluate(()=>window.test.opt())).id,(await pageB.evaluate(()=>window.test.opt())).id);
  await phone.setOffline(true);
  await Promise.all([pageA.evaluate(()=>window.test.plays(21,2,20)),tabA.evaluate(()=>window.test.plays(27,2,20))]);
  const all=await pageA.evaluate(()=>window.test.rows());
  assert.deepEqual(all,{"02-02":[0,0,0,48]});
  await pageA.evaluate(()=>window.test.sync());
  assert.deepEqual((await pageB.evaluate(()=>window.test.ack())).days,{});
  await phone.setOffline(false);
  await pageA.evaluate(()=>window.test.sync());
  await pageA.waitForFunction(()=>window.test.ack()?.days?.["02-02"]?.[3]===48);
  await pageA.evaluate(()=>window.test.sync()); // deliberate replay
  await pageB.evaluate(async()=>{await window.test.plays(3,3,7);await window.test.plays(2,4,0);await window.test.sync();});
  assert.deepEqual((await pageB.evaluate(()=>window.test.ack())).days,{"02-02":[0,0,0,48],"02-03":[0,3,0,0],"02-04":[2,0,0,0]});
  await pageD.evaluate(()=>window.test.sync());
  assert.deepEqual((await pageD.evaluate(()=>window.test.ack())).days,{});
  await pageA.evaluate(()=>window.test.sync());
  assert.equal((await pageA.evaluate(()=>window.test.visible())).totale,53,"cross-device summary exists before archiving");
  const archive=await pageA.evaluate(()=>window.test.archive());
  assert.equal(archive.ritmoCondiviso,undefined);
  await phone.setOffline(true);
  await pageA.evaluate(()=>window.test.december());
  const previousArchive=await pageA.evaluate(()=>window.test.previousArchive());
  assert.equal(await pageA.evaluate(()=>window.test.previousAck()),null);
  await phone.setOffline(false);
  await pageA.evaluate(()=>window.test.sync());
  await pageA.waitForFunction(()=>window.test.previousAck()?.days?.["12-31"]?.[3]===1);
  assert.deepEqual(await pageA.evaluate(()=>window.test.previousArchive()),previousArchive);
  const before=posts.filter(p=>p.days?.["12-31"]).length;
  await pageA.evaluate(()=>window.test.sync());
  assert.equal(posts.filter(p=>p.days?.["12-31"]).length,before,"do not resend acknowledged December bins");
  const revoked=(await pageA.evaluate(()=>window.test.opt())).id;
  await pageA.evaluate(()=>window.test.toggle());
  assert.deepEqual((await pageB.evaluate(()=>window.test.oldPeer())).days,{});
  assert.equal(await pageB.evaluate(id=>window.test.oldReplay(id),revoked),409);
  assert.equal(await pageA.evaluate(()=>window.test.opt()),null);
  assert.deepEqual(await pageA.evaluate(()=>window.test.local()),{"02-02":[0,1,0,0]});
  assert.deepEqual(await pageA.evaluate(()=>window.test.archive()),archive);
  await pageB.evaluate(()=>window.test.sync());
  assert.deepEqual((await pageB.evaluate(()=>window.test.ack())).days,{"02-03":[0,3,0,0],"02-04":[2,0,0,0]});
  assert.ok(posts.every(p=>Object.keys(p).every(k=>["profile","action","operation","year","install","days"].includes(k))),"no track IDs, timestamps or timezone on the wire");
  assert.deepEqual(errors,[]);
  console.log("OK real WebKit + Chromium clients, same-install tabs, offline/replay, isolation and opt-out; local Worker and synthetic counts");
}finally{
  Date.now=realNow;
  await cr?.close();await wk?.close();server.close();
}
