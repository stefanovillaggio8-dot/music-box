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
const env={PROFILE_TOKENS:JSON.stringify(creds),RECAP_EVENTS_V1:"enabled"};
const origin="https://stefanovillaggio8-dot.github.io";
const queues=new Map(),posts=[];
let refuseMonth=null;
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
      const body=Buffer.concat(chunks).toString(),post=JSON.parse(body);posts.push(post);
      if(refuseMonth&&post.month===refuseMonth&&post.events?.length){
        res.writeHead(400,{"content-type":"application/json"});res.end('{"error":"Dati Recap non validi"}');return;
      }
      const out=await worker.fetch(new Request(origin+"/v1",{method:"POST",
        headers:{origin,authorization:req.headers.authorization},body}),env);
      res.writeHead(out.status,{"content-type":"application/json"});res.end(await out.text());return;
    }
    const p=new URL(req.url,"http://localhost").searchParams;
    const owner=p.get("owner")||"Ste",key=p.get("key")||creds[owner];
    res.setHeader("content-type","text/html; charset=utf-8");
    res.end(`<!doctype html><main id="recapPanel"><button id="recapPrivateToggle">Toggle</button><output id="recapPrivateStatus"></output></main><script>
    let profile=${JSON.stringify(owner)};const $=s=>document.getElementById(s);
    ${extract("  const LS = {","  let lyricsData")}
    ${extract("  function _chiaveMensile(","  function statisticheProfilo(")}
    ${extract("  function _recapAnnoDaArchiviare(","  let _recapStories=")}
    ${extract("  let _statsSessione = null;","  let _statsPosVisto = 0;")}
    const catalog=[{id:"track-one",title:"One",artist:"Artist"}];
    const statisticheProfilo=()=>({}),_statCatalogo=()=>catalog,_identitaBrano=t=>t.id;
    const _riepilogoAnnoDaStats=(stats,anno,nome)=>({anno,nome,secondi:1,stats});
    const _pcSyncBase=location.origin,_pcKey=owner=>"mb.pcSync.v1."+encodeURIComponent(owner);
    LS.set(_pcKey(profile),${JSON.stringify(key)});
    ${extract("  async function _pcSyncCall(","  const _pcPushLocal=")}
    const year=new Date().getFullYear(),m="m:"+year+"-01";
    _recapPrivatePaint();
    window.test={
      sync:()=>_recapPrivateRefresh(true), opt:()=>_recapPrivateOpt(profile),
      close:()=>{$("recapPanel").hidden=true;},
      monthWindow:_recapPrivateMonthWindow,
      stageMonth:(month,id)=>{
        const opt=_recapPrivateOpt(profile),key=_recapPrivatePrefix(profile,opt.id)+month+"."+id;
        LS.set(key,{track:"track-one",ms:12345,sent:0});
        return key;
      },
      saved:key=>LS.get(key,null),
      visible:value=>{
        Object.defineProperty(document,"hidden",{configurable:true,value:!value});
        document.dispatchEvent(new Event("visibilitychange"));
      },
      acknowledged:()=>{const opt=_recapPrivateOpt(profile);return _recapPrivateKeys(_recapPrivatePrefix(profile,opt.id)).filter(k=>{const row=LS.get(k,{});return row?.ms>0&&row.sent===row.ms;}).length;},
      plays:(n,sec)=>{for(let i=0;i<n;i++){
        const s=_nuovaSessioneAscolto("track-one",profile);
        _recapPrivateRecord(profile,s,"track-one",m,_qualificaAscolto(s,sec,180,m));
        if(sec>=10)_recapPrivateRecord(profile,s,"track-one",m,_qualificaAscolto(s,2,180,m));
      }_recapPrivateFlush(profile);},
      read:()=>_recapPrivateCurrent(profile,year)?.stats,
      pending:()=>{const opt=_recapPrivateOpt(profile);return _recapPrivateKeys(_recapPrivatePrefix(profile,opt.id)).filter(k=>LS.get(k,{})?.ms);},
      archive:()=>_recapStatsDelProfilo(profile,year,new Date(year+1,0,2)),
      busy:()=>_recapPrivateBusy.has(profile),
      toggle:_recapPrivateToggle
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
  await pageA.evaluate(()=>window.test.plays(2,20));
  assert.equal(posts.length,0);
  assert.equal(await pageA.evaluate(()=>window.test.read()),undefined);
  await Promise.all([pageA.getByRole("button").click(),pageB.getByRole("button").click(),pageD.getByRole("button").click()]);
  for(const p of [pageA,pageB,pageD])await p.getByText(/Aggiornamento riuscito/).waitFor();
  assert.deepEqual(await pageA.evaluate(()=>window.test.monthWindow(Date.parse("2026-12-31T09:59:59Z"))),["2025-01","2026-12"]);
  assert.deepEqual(await pageA.evaluate(()=>window.test.monthWindow(Date.parse("2026-12-31T10:00:00Z"))),["2025-01","2027-01"]);
  assert.deepEqual(await pageA.evaluate(()=>window.test.monthWindow(Date.parse("2027-01-01T12:00:00Z"))),["2026-01","2027-01"]);
  assert.equal((await pageA.evaluate(()=>window.test.opt())).id,(await tabA.evaluate(()=>window.test.opt())).id);
  assert.notEqual((await pageA.evaluate(()=>window.test.opt())).id,(await pageB.evaluate(()=>window.test.opt())).id);
  const aBefore=await pageA.evaluate(()=>window.test.archive());
  await Promise.all([pageA.evaluate(()=>window.test.close()),tabA.evaluate(()=>window.test.close())]);
  const sentBeforeOffline=posts.length;
  await phone.setOffline(true);
  await Promise.all([pageA.evaluate(()=>{window.test.plays(18,1);window.test.plays(21,10);}),tabA.evaluate(()=>window.test.plays(27,10))]);
  const pending=await pageA.evaluate(()=>window.test.pending());
  assert.equal(new Set(pending).size,48);
  assert.equal(posts.length,sentBeforeOffline);
  assert.deepEqual(await pageB.evaluate(()=>window.test.read()),{});
  await phone.setOffline(false);
  // No manual producer call. Reconnect must upload while both Recaps are closed.
  await pageA.waitForFunction(()=>window.test.acknowledged()===48);
  const resumed=posts.slice(sentBeforeOffline);
  assert.equal(resumed.length,1,"cross-tab reconnect produces exactly one upload");
  assert.equal(resumed[0].events.length,48);
  assert.equal(resumed[0].includeRemote,false,"closed Recap does not fetch peer aggregates");
  await phone.setOffline(true);
  await phone.setOffline(false);
  await pageA.waitForTimeout(500);
  assert.equal(posts.length,sentBeforeOffline+1,"idle reconnect produces no cloud call");
  await phone.setOffline(true);
  await Promise.all([pageA.evaluate(()=>window.test.visible(false)),tabA.evaluate(()=>window.test.visible(false))]);
  const y=rollover.getUTCFullYear();
  refuseMonth=(y-1)+"-12";
  const held=await pageA.evaluate(([past,future,blocked])=>[
    window.test.stageMonth(past,"4".repeat(32)),window.test.stageMonth(future,"5".repeat(32)),window.test.stageMonth(blocked,"6".repeat(32))
  ],[(y-2)+"-12",y+"-02",refuseMonth]);
  await pageA.evaluate(()=>window.test.plays(1,10));
  await phone.setOffline(false);
  await pageA.waitForTimeout(500);
  assert.equal(posts.length,sentBeforeOffline+1,"no upload while the app is hidden");
  // Browser page visibility is controlled explicitly in headless mode.
  await pageA.evaluate(()=>window.test.visible(true));
  await pageA.waitForFunction(()=>window.test.acknowledged()===49);
  const resumedOnReturn=posts.slice(sentBeforeOffline+1);
  assert.equal(resumedOnReturn.length,2);
  assert.deepEqual(resumedOnReturn.map(r=>r.month).sort(),[refuseMonth,y+"-01"]);
  assert.ok(resumedOnReturn.every(r=>r.events.length===1&&r.includeRemote===false));
  const localRows=await pageA.evaluate(keys=>keys.map(window.test.saved),held);
  assert.ok(localRows.every(r=>r?.ms===12345&&r.sent===0&&!r.localOnly),"retain expired, future and rejected events unchanged");
  refuseMonth=null;
  await pageB.evaluate(()=>window.test.sync());
  const row="m:"+rollover.getUTCFullYear()+"-01|track-one";
  assert.deepEqual(await pageB.evaluate(()=>window.test.read()),{[row]:{v:49,s:588,t:"One",a:"Artist"}});
  assert.deepEqual((await pageA.evaluate(()=>window.test.read()))[row],(await pageB.evaluate(()=>window.test.read()))[row],"do not add own cloud rows again");
  assert.deepEqual(await pageA.evaluate(()=>window.test.archive()),aBefore);
  await pageD.evaluate(()=>window.test.sync());
  assert.deepEqual(await pageD.evaluate(()=>window.test.read()),{});
  const steadyBefore=posts.length;
  await pageA.evaluate(()=>{
    const real=window.setTimeout.bind(window);
    window.setTimeout=(fn,ms,...args)=>real(fn,ms===300000?70:ms,...args);
    window.test.plays(1,10);
  });
  await pageA.waitForFunction(()=>window.test.acknowledged()>=50);
  await pageB.evaluate(()=>window.test.sync());
  assert.equal((await pageB.evaluate(()=>window.test.read()))[row].v,50);
  assert.ok(posts.slice(steadyBefore).some(p=>p.month===y+"-01"&&p.includeRemote===false&&p.events.length===1),"ongoing playback syncs without opening the Recap");
  await pageA.waitForFunction(()=>!window.test.busy());
  await pageA.evaluate(()=>window.test.toggle());
  assert.equal(await pageA.evaluate(()=>window.test.opt()),null);
  await pageB.evaluate(()=>window.test.sync());
  assert.deepEqual(await pageB.evaluate(()=>window.test.read()),{});
  for(const p of posts)assert.ok(Object.keys(p).every(k=>["profile","action","operation","month","install","events","includeRemote"].includes(k)));
  assert.deepEqual(errors,[]);
  console.log("OK actual WebKit + Chromium: explicit opt-in, qualified vs skipped, offline/concurrent automatic pending-only reconnect, profile isolation, archive, removal");
}finally{
  Date.now=realNow;
  await cr?.close();await wk?.close();server.close();
}
