"use strict";
// Real WebKit using only a local origin. No account data or network requests to services.
const assert=require("node:assert/strict"),fs=require("node:fs"),http=require("node:http"),path=require("node:path");
const {webkit,devices}=require("playwright");
const root=path.resolve(__dirname,".."), prefix="spotifynonavraiimieisoldi";
const worker=fs.readFileSync(process.env.MUSICBOX_OFFLINE_TEST_WORKER||path.join(root,"sw.js"));
const audio=fs.readFileSync(path.join(root,"silenzio.mp3"));
const oldCache=""+prefix+"-v5990";
const legacyCloud="https://adnteitlhopehllutlua.supabase.co/functions/v1/musicbox-import-queue?action=audio&id=12345678-9abc-4def-9123-456789abcdef";
const mime={".html":"text/html",".css":"text/css",".js":"application/javascript",".mjs":"application/javascript",".json":"application/json"};
const html=Buffer.from('<!doctype html><meta name="viewport" content="width=device-width, initial-scale=1"><h1 id="ready">Music Box test</h1><audio id="audio" preload="auto"></audio><button id="play" onclick="document.querySelector(\'audio\').play()">Play</button>');
let outage=false, metadataVersion=1, trackRequests=0;
const backgroundRequests=new Map();let inFlight=0,peakInFlight=0;
const server=http.createServer((req,res)=>{
 const url=new URL(req.url,"http://127.0.0.1"),name=url.pathname;
 res.setHeader("Cache-Control","no-store");
 if(outage){res.writeHead(503,{"Content-Type":"text/plain"}).end("Temporary outage");return;}
 if(name==="/sw.js"){res.writeHead(200,{"Content-Type":"application/javascript"}).end(worker);return;}
 if(name==="/songs/track-1.mp3"){
  trackRequests++;
  res.writeHead(200,{"Content-Type":"audio/mpeg","Content-Length":audio.length}).end(audio);return;
 }
 if(name==="/songs/track-2.mp3"){
  res.writeHead(200,{"Content-Type":"audio/mpeg","Content-Length":3}).end("ID3");return;
 }
 const bg=/^\/songs\/track-(1[0-7])\.mp3$/.exec(name);
 if(bg){
  const n=Number(bg[1]);backgroundRequests.set(n,(backgroundRequests.get(n)||0)+1);
  inFlight++;peakInFlight=Math.max(peakInFlight,inFlight);
  const timer=setTimeout(()=>res.writeHead(200,{"Content-Type":"audio/mpeg","Content-Length":audio.length}).end(audio),n>=14?2500:350);
  res.once("close",()=>{clearTimeout(timer);inFlight--;});
  return;
 }
 if(/^\/(online-imports|playlist|stato)\.json$/.test(name)){
  res.writeHead(200,{"Content-Type":"application/json"}).end(JSON.stringify({version:metadataVersion}));return;
 }
 if(name==="/"||name==="/index.html"){res.writeHead(200,{"Content-Type":"text/html"}).end(html);return;}
 // The rest of the cache shell is not executed in this isolated worker test.
 res.writeHead(200,{"Content-Type":mime[path.extname(name)]||"application/octet-stream"}).end("ok");
});
(async()=>{
 await new Promise(resolve=>server.listen(0,"127.0.0.1",resolve));
 const origin="http://127.0.0.1:"+server.address().port;
 let browser;
 try {
  browser=await webkit.launch();
  const context=await browser.newContext({...devices["iPhone 13"],serviceWorkers:"allow"});
  await context.route("**/*",route=>new URL(route.request().url()).origin===origin?route.continue():route.abort());
  const page=await context.newPage();
  await page.goto(origin);
  await page.evaluate(async({oldCache,legacyCloud})=>{
   await(await caches.open(oldCache)).put(legacyCloud,new Response("legacy-cloud-download"));
   await navigator.serviceWorker.register("/sw.js");await navigator.serviceWorker.ready;
  },{oldCache,legacyCloud});
  await page.waitForFunction(()=>navigator.serviceWorker.controller);
  const old=await page.evaluate(async({prefix,legacyCloud})=>
   await(await(await caches.open(prefix+"-brani-Ste")).match(legacyCloud))?.text(),{prefix,legacyCloud});
  // A fresh cache-busting query has never appeared in the cache.
  outage=true;
  const initial=await page.evaluate(async()=>{
   const r=await fetch("/online-imports.json?v=unseen");return [r.status,r.ok?await r.json():null];
  });
  assert.deepEqual(initial,[200,{version:1}],"precache must survive new query and an HTTP outage");
  assert.equal(old,"legacy-cloud-download","legacy online-import audio survives worker cleanup");
  outage=false;
  await page.evaluate(()=>{
   const ctl=navigator.serviceWorker.controller;
   ctl.postMessage({type:"SET_PROFILE",profile:"Diego"});
   ctl.postMessage({type:"SCARICA",url:["/songs/track-1.mp3","/songs/track-2.mp3"].map(p=>new URL(p,location.href).href)});
  });
  await page.waitForFunction(async prefix=>!!await(await caches.open(prefix+"-brani-Diego")).match("/songs/track-1.mp3"),prefix);
  while(trackRequests===0)await new Promise(r=>setTimeout(r,10));
  metadataVersion=2;
  for(const name of ["online-imports","playlist","stato"]){
   const fresh=await page.evaluate(async name=>await(await fetch("/"+name+".json?t=online")).json(),name);
   assert.equal(fresh.version,2);
  }
  assert.equal(await page.evaluate(async prefix=>!!await(await caches.open(prefix+"-brani-Diego")).match("/songs/track-2.mp3"),prefix),false,"a 3-byte stub is never a download");
  await page.close();
  outage=true;
  const cold=await context.newPage();
  await cold.goto(origin+"/?force=unseen");
  assert.equal(await cold.locator("#ready").textContent(),"Music Box test");
  await context.setOffline(true);
  await cold.reload();
  await cold.waitForFunction(()=>navigator.serviceWorker.controller);
  await cold.evaluate(()=>navigator.serviceWorker.controller.postMessage({type:"SET_PROFILE",profile:"Diego"}));
  await cold.waitForFunction(async prefix=>{
   const keys=await(await caches.open(prefix+"-info")).keys();
   return keys.filter(r=>r.url.includes("/__profile__/")).length>=2;
  },prefix);
  for(const name of ["online-imports","playlist","stato"]){
   const saved=await cold.evaluate(async name=>await(await fetch("/"+name+".json?t=never-requested")).json(),name);
   assert.equal(saved.version,2,"most recent cached "+name);
  }
  const offline=await cold.evaluate(async()=>{
   const r=await fetch("/songs/track-1.mp3",{headers:{Range:"bytes=100-199"}});
   const bytes=(await r.arrayBuffer()).byteLength;
   return [r.status,r.headers.get("content-range"),bytes];
  });
  assert.deepEqual(offline,[206,"bytes 100-199/"+audio.length,100]);
  await cold.evaluate(()=>{document.querySelector("audio").src="/songs/track-1.mp3";});
  await cold.locator("#play").tap();
  await cold.waitForFunction(()=>document.querySelector("audio").currentTime>.2);
  await cold.evaluate(()=>{document.querySelector("audio").currentTime=60;});
  await cold.waitForFunction(()=>document.querySelector("audio").currentTime>60.1&&!document.querySelector("audio").seeking);
  assert.equal(trackRequests,1,"offline playback and seek never request the network");
  // The receiving page can go away; only its service worker is allowed to
  // finish the bounded batch. Keep a second page only as a read-only probe.
  await context.setOffline(false);outage=false;
  await cold.reload();
  await cold.waitForFunction(()=>navigator.serviceWorker.controller);
  const sender=await context.newPage();await sender.goto(origin);
  await sender.waitForFunction(()=>navigator.serviceWorker.controller);
  const send=async(page,nums)=>page.evaluate(nums=>{
   const ctl=navigator.serviceWorker.controller;
   ctl.postMessage({type:"SET_PROFILE",profile:"Emanuele"});
   ctl.postMessage({type:"SCARICA",url:nums.map(n=>new URL("/songs/track-"+n+".mp3",location.href).href)});
  },nums);
  await send(sender,[10,11,12,13]);
  await sender.close();
  let bgSaved=[];
  for(let i=0;i<80;i++){
   bgSaved=await cold.evaluate(async prefix=>{
    const c=await caches.open(prefix+"-brani-Emanuele");
    return (await c.keys()).map(k=>new URL(k.url).pathname).filter(k=>/track-1[0-3]\.mp3$/.test(k)).sort();
   },prefix);
   if(bgSaved.length===4)break;
   await new Promise(resolve=>setTimeout(resolve,125));
  }
  assert.deepEqual(bgSaved,[10,11,12,13].map(n=>"/songs/track-"+n+".mp3"));
  assert.equal(peakInFlight,2,"background keeps exactly two transfers in flight");
  for(let n=10;n<=13;n++)assert.equal(backgroundRequests.get(n),1,"network requests for "+n+": "+JSON.stringify([...backgroundRequests]));

  await send(cold,[14,15,16,17]);
  for(let i=0;i<80&&(!backgroundRequests.has(14)||!backgroundRequests.has(15));i++)await new Promise(r=>setTimeout(r,25));
  assert.ok(backgroundRequests.has(14)&&backgroundRequests.has(15),"first transfers have started");
  await cold.evaluate(()=>new Promise((resolve,reject)=>{
   const ch=new MessageChannel(),timer=setTimeout(()=>reject(new Error("No worker cancellation reply")),3000);
   ch.port1.onmessage=event=>{clearTimeout(timer);ch.port1.close();resolve(event.data)};
   navigator.serviceWorker.controller.postMessage({type:"SCARICA_FERMA"},[ch.port2]);
  }));
  assert.equal(backgroundRequests.has(16)||backgroundRequests.has(17),false,"cancellation does not start more tracks");
  assert.equal(await cold.evaluate(async prefix=>{
   const c=await caches.open(prefix+"-brani-Emanuele");
   return (await c.keys()).filter(k=>/track-1[4-7]\.mp3$/.test(k.url)).length;
  },prefix),0,"cancelled bytes are not visible as downloads");
  console.log("WebKit iPhone 13: worker migration, complete download, 503 fallback, offline cold start, playback and seek passed");
  await context.close();
 }finally{await browser?.close();server.close()}
})().catch(err=>{console.error(err);process.exitCode=1;});
