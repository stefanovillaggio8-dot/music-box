"use strict";
// Real native media decoding in Playwright. No production hosts or personal tracks.
// Requires Playwright browsers and ffmpeg on PATH (or override FFMPEG).
// MB_OFFLINE_ENGINES=Edge uses installed Chromium/Edge; WebKit,Chromium default.
// MB_OFFLINE_EMULATION=1 also asks Playwright to disable browser networking.
// The loopback server rejects audio regardless, so a browser cannot appear
// offline while still quietly streaming. On Windows WebKit native media can
// bypass the SW despite a valid protected CacheStorage 206: this diagnostic
// exits nonzero and includes request/media traces rather than hiding failure.
// MB_OFFLINE_BLOB_COMPARE=1 tests a temporary Blob URL as a diagnostic only.
const assert=require("node:assert/strict");
const fs=require("node:fs"),http=require("node:http"),path=require("node:path"),os=require("node:os");
const {spawnSync}=require("node:child_process");
const {webkit,chromium,devices}=require("playwright");
const root=path.resolve(__dirname,"..");
const nativeOnly=process.env.MB_OFFLINE_BLOB_COMPARE!=="1";
const workerPath=process.env.MUSICBOX_OFFLINE_TEST_WORKER||path.join(root,"sw.js");
const baseWorker=fs.readFileSync(workerPath,"utf8");
const worker=baseWorker.replace("event.respondWith(cachedMusicResponse(event));",
  "event.respondWith(cachedMusicResponse(event).then(r=>{self.__seekTrace.push([event.request.url,event.request.headers.get('range'),event.request.destination,event.clientId,r.status,r.headers.get('content-range')]);return r}));")
  +"\nself.__seekTrace=[]; self.addEventListener('message',e=>{if(e.data?.type==='SEEK_TRACE')e.ports[0]?.postMessage(self.__seekTrace.slice(-100))});";

const host="127.0.0.1",prefix="spotifynonavraiimieisoldi";
const dir=fs.mkdtempSync(path.join(os.tmpdir(),"mb-offline-seek-"));
const fixtures=new Map();
const html=Buffer.from('<!doctype html><meta name="viewport" content="width=device-width, initial-scale=1"><audio preload="metadata"></audio><button id="play" onclick="document.querySelector(\'audio\').play().catch(e=>window.playError=String(e))">Play</button>');
const requests=[];
const server=http.createServer((req,res)=>{
 const url=new URL(req.url,"http://127.0.0.1");
 res.setHeader("Cache-Control","no-store");
 if(url.pathname==="/sw.js")return res.writeHead(200,{"Content-Type":"application/javascript"}).end(worker);
 if(url.pathname==="/"||url.pathname==="/index.html")return res.writeHead(200,{"Content-Type":"text/html"}).end(html);
 if(fixtures.has(url.pathname)){
  requests.push({path:url.pathname,range:req.headers.range||null,offline});
  if(offline)return res.writeHead(503,{"Content-Type":"text/plain"}).end("Offline");
  const audio=fixtures.get(url.pathname).audio;
  return res.writeHead(200,{"Content-Type":"audio/mpeg","Content-Length":audio.length}).end(audio);
 }
 res.writeHead(200,{"Content-Type":"text/plain"}).end("ok");
});
let offline=false;
function samples(){
 const source=[["track-982041",180,null],["track-982042",95,320],["track-982043",425,320]];
 for(const [name,duration,bitrate] of source){
  const output=path.join(dir,name+".mp3");
  if(bitrate){
   const f=spawnSync(process.env.FFMPEG||"ffmpeg",["-nostdin","-loglevel","error","-f","lavfi","-i","sine=frequency=440:sample_rate=44100","-t",String(duration),"-b:a",bitrate+"k",output]);
   assert.equal(f.status,0,String(f.stderr||f.error));
  }
  const audio=fs.readFileSync(bitrate?output:path.join(root,"silenzio.mp3"));
  fixtures.set("/songs/"+name+".mp3",{audio,duration});
 }
 assert.ok([...fixtures.values()].at(-1).audio.length>16*1024*1024);
}
async function run(engine,origin){
 offline=false;
 const browser=await (engine==="WebKit"?webkit:chromium).launch({headless:true,
   ...(engine==="Edge"?{channel:"msedge"}:{})});
 try{
  const c=await browser.newContext({...devices["iPhone 13"],serviceWorkers:"allow"});
  await c.route(url=>/^https?:$/.test(url.protocol)&&url.origin!==origin,route=>route.abort());
  const page=await c.newPage();
  const responses=[],failures=[];
  c.on("response",response=>{
   if(fixtures.has(new URL(response.url()).pathname))responses.push({
    url:new URL(response.url()).pathname,range:response.request().headers().range||null,
    status:response.status(),contentRange:response.headers()["content-range"]||null,sw:response.fromServiceWorker()
   });
  });
  const control=async p=>{
   await p.waitForFunction(()=>navigator.serviceWorker.controller);
   await p.evaluate(()=>navigator.serviceWorker.controller.postMessage({type:"SET_PROFILE",profile:"Diego"}));
  };
  await page.goto(origin);
  await page.evaluate(async()=>{await navigator.serviceWorker.register("/sw.js");await navigator.serviceWorker.ready;});
  await control(page);
  const keys=[...fixtures.keys()];
  const requestStart=requests.length;
  await page.evaluate(keys=>navigator.serviceWorker.controller.postMessage({type:"SCARICA",url:keys.map(p=>new URL(p,location.href).href)}),keys);
  let ready=false;
  for(let i=0;i<100&&!ready;i++){
   ready=await page.evaluate(async({keys,prefix})=>{
    const cache=await caches.open(prefix+"-brani-Diego");
    return (await Promise.all(keys.map(key=>cache.match(key)))).every(Boolean);
   },{keys,prefix});
   if(!ready)await new Promise(r=>setTimeout(r,100));
  }
  assert.ok(ready,"worker completed all offline downloads");
  assert.equal(requests.length-requestStart,keys.length,"one complete download per fixture: "+JSON.stringify(requests.slice(requestStart)));
  offline=true; if(process.env.MB_OFFLINE_EMULATION==="1")await c.setOffline(true);
  await page.reload();await control(page);
  await page.evaluate(()=>{
   const player=document.querySelector("audio");
   window.trace=[];
   for(const name of ["loadstart","loadedmetadata","seeking","seeked","canplay","playing","waiting","stalled","error"])
    player.addEventListener(name,()=>window.trace.push({event:name,position:player.currentTime,
      ready:player.readyState,seeking:player.seeking,error:player.error?.code||null}));
  });
  for(const [url,{audio,duration}] of fixtures){
   const result={engine,source:nativeOnly?"http":"blob-comparison",bytes:audio.length,url,seeks:[],responses:[]};
   const start=responses.length;
   try{
    await page.evaluate(async({path,prefix,nativeOnly})=>{
     window.trace=[];window.playError=null;
     const a=document.querySelector("audio");
     if(window.offlineObjectUrl)URL.revokeObjectURL(window.offlineObjectUrl);
     const blob=nativeOnly?null:await (await (await caches.open(prefix+"-brani-Diego")).match(path)).blob();
     window.offlineObjectUrl=blob?URL.createObjectURL(blob):null;
     a.src=window.offlineObjectUrl||path;
    },{path:url,prefix,nativeOnly});
    await page.locator("#play").tap();
    await page.waitForFunction(()=>{
     const a=document.querySelector("audio");return !a.paused&&!a.seeking&&a.readyState>=2&&a.currentTime>.2;
    },null,{timeout:5000});
    for(const target of [.65*duration,.2*duration,.86*duration,.08*duration]){
     const started=Date.now();
     await page.evaluate(target=>{document.querySelector("audio").currentTime=target;},target);
     await page.waitForFunction(target=>{
      const a=document.querySelector("audio");
      return !a.seeking&&!a.paused&&a.readyState>=2&&a.currentTime>target+.16&&a.currentTime<target+3;
     },target,{timeout:6500});
     result.seeks.push({target,advanceMs:Date.now()-started});
    }
   }catch(error){
    result.failingTrace=await page.evaluate(()=>({trace:window.trace,playError:window.playError,online:navigator.onLine,
     media:[document.querySelector("audio").currentTime,document.querySelector("audio").readyState,document.querySelector("audio").networkState]}));
    result.responses=responses.slice(start);
    result.requests=requests.slice(requestStart);
    result.workerTrace=await page.evaluate(()=>new Promise(resolve=>{
     const ch=new MessageChannel(),timer=setTimeout(()=>resolve([]),1000);
     ch.port1.onmessage=e=>{clearTimeout(timer);ch.port1.close();resolve(e.data)};
     navigator.serviceWorker.controller.postMessage({type:"SEEK_TRACE"},[ch.port2]);
    }));
    failures.push({url,message:String(error)});
   }
   result.responses=responses.slice(start);
   const audit=await page.evaluate(async({prefix,url})=>{
    const cache=await caches.open(prefix+"-brani-Diego"),hit=await cache.match(url);
    const read=await fetch(url,{headers:{Range:"bytes=100-199"}});
    return {saved:hit?(await hit.blob()).size:0,status:read.status,range:read.headers.get("content-range"),bytes:(await read.arrayBuffer()).byteLength};
   },{prefix,url});
   result.cachedRange=audit;
   assert.deepEqual(audit,{saved:audio.length,status:206,range:"bytes 100-199/"+audio.length,bytes:100},
     "protected download and controlled Range must remain readable");
   console.log(JSON.stringify(result));
  }
  await c.close();
  assert.deepEqual(failures,[],engine+" native playback/seek failed");
  assert.equal(requests.length-requestStart,keys.length,"offline playback and seeks never contact audio origin: "+JSON.stringify(requests.slice(requestStart)));
 }finally{await browser.close();}
}
(async()=>{
 try{
  samples();
  await new Promise(resolve=>server.listen(0,host,resolve));
  let failed=false;
  for(const engine of (process.env.MB_OFFLINE_ENGINES||"WebKit,Chromium").split(",")){
   try{await run(engine,"http://"+host+":"+server.address().port);}
   catch(error){failed=true;console.error(error);}
  }
  if(failed)process.exitCode=1;
 }finally{
  server.close();
  fs.rmSync(dir,{recursive:true,force:true});
 }
})().catch(error=>{console.error(error);process.exitCode=1;});
