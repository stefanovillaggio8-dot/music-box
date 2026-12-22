"use strict";
// Real app and HTMLAudioElement under desktop WebKit with iPhone UA.
// Inject the operating-system AudioSession signals, not the player.
const assert=require("node:assert/strict"),fs=require("node:fs"),path=require("node:path"),http=require("node:http");
const {webkit}=require("playwright"),root=path.resolve(__dirname,"..");
const id="b-track-27",rate=16000,samples=rate*30,bytes=Buffer.alloc(44+samples*2);
bytes.write("RIFF",0);bytes.writeUInt32LE(bytes.length-8,4);
bytes.write("WAVEfmt ",8);bytes.writeUInt32LE(16,16);bytes.writeUInt16LE(1,20);bytes.writeUInt16LE(1,22);
bytes.writeUInt32LE(rate,24);bytes.writeUInt32LE(rate*2,28);bytes.writeUInt16LE(2,32);bytes.writeUInt16LE(16,34);
bytes.write("data",36);bytes.writeUInt32LE(samples*2,40);
for(let i=0;i<samples;i++)bytes.writeInt16LE(Math.round(6000*Math.sin(i*2*Math.PI*440/rate)),44+i*2);

async function run(){
 const server=http.createServer((req,res)=>{
  const name=new URL(req.url,"http://localhost").pathname,file=path.resolve(root,"."+name);
  if(!file.startsWith(root+path.sep))return res.writeHead(403).end();
  fs.readFile(name==="/app.js"&&process.env.BASELINE_APP||file,(err,body)=>{
   if(err)return res.writeHead(404).end();
   const mime={".html":"text/html",".js":"text/javascript",".json":"application/json",".css":"text/css",".mjs":"text/javascript"};
   res.writeHead(200,{"Content-Type":mime[path.extname(file)]||"application/octet-stream"}).end(body);
  });
 });
 await new Promise(resolve=>server.listen(0,"127.0.0.1",resolve));
 const origin="http://127.0.0.1:"+server.address().port;
 let browser;
 try{
  browser=await webkit.launch({headless:true});
  const context=await browser.newContext({serviceWorkers:"block",viewport:{width:390,height:844},isMobile:true,hasTouch:true,
   userAgent:"Mozilla/5.0 (iPhone; CPU iPhone OS 26_3 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.0 Mobile/15E148"});
  await context.route("**/*",async route=>{
   const url=new URL(route.request().url());
   if(!/\/songs\/track-27\.mp3$/.test(url.pathname))
    return url.origin===origin?route.continue():route.abort();
   const range=/^bytes=(\d+)-(\d*)$/.exec(route.request().headers().range||"");
   const headers={"Accept-Ranges":"bytes","Access-Control-Allow-Origin":"*"};
   if(!range)return route.fulfill({status:200,contentType:"audio/wav",headers,body:bytes});
   const lo=Number(range[1]),hi=Math.min(bytes.length-1,range[2]?Number(range[2]):bytes.length-1);
   if(lo>hi)return route.fulfill({status:416,headers:{...headers,"Content-Range":"bytes */"+bytes.length},body:""});
   return route.fulfill({status:206,contentType:"audio/wav",headers:{...headers,"Content-Range":`bytes ${lo}-${hi}/${bytes.length}`},body:bytes.subarray(lo,hi+1)});
  });
  const page=await context.newPage();
  const errors=[];page.on("pageerror",err=>errors.push(err.message));
  await page.addInitScript(id=>{
   const quando=Date.now();
   localStorage.setItem("mb.profile",JSON.stringify("Ste"));
   localStorage.setItem("mb.state",JSON.stringify({Ste:{last:id,time:2,quando}}));
   localStorage.setItem("mb.playback.Ste",JSON.stringify({id,time:2,quando}));
   localStorage.setItem("mb.suonava",JSON.stringify("no"));
   Object.defineProperty(navigator,"standalone",{value:true});
   const session=new EventTarget();
   let type="auto",lastTypeChange=0;
   const trace=[];
   session.state="inactive";
   Object.defineProperty(session,"type",{get:()=>type,set:v=>{if(v!==type){trace.push(v);lastTypeChange=Date.now();}type=v}});
   Object.defineProperty(navigator,"audioSession",{value:session});
   let hidden=false,frozen=false,blockedTimers=0;
   Object.defineProperty(document,"hidden",{get:()=>hidden});
   const realTimeout=window.setTimeout.bind(window);
   window.setTimeout=(fn,delay,...args)=>{
    if(hidden&&frozen&&Number(delay)===0){blockedTimers++;return 100000+blockedTimers;}
    return realTimeout(fn,delay,...args);
   };
   window.__iosAudio={trace,state:v=>{session.state=v;session.dispatchEvent(new Event("statechange"))},
    hide:v=>{hidden=v;document.dispatchEvent(new Event("visibilitychange"))},
    freeze:v=>{frozen=v},type:()=>session.type,stable:()=>type==="playback"&&Date.now()-lastTypeChange>=550,blockedTimers:()=>blockedTimers};
  },id);
  await page.goto(origin+"/index.html",{waitUntil:"domcontentloaded"});
  await page.waitForFunction(id=>window.MusicBoxBridge?.currentId()===id,id);
  await page.click("#btnPlay",{force:true});
  await page.waitForFunction(()=>{const a=MusicBoxBridge.audio();return !a.paused&&!a.muted&&a.currentTime>2.1});
  // Initial Play may itself repair the category. The real app suppresses
  // the resulting re-entrant route events for 500 ms. Inject an independent
  // OS interruption only once that startup repair has actually settled.
  await page.waitForFunction(()=>__iosAudio.stable()&&!MusicBoxBridge.audio().paused&&!MusicBoxBridge.audio().muted);
  await page.evaluate(()=>{
   const f=__iosAudio;f.trace.length=0;f.nativePlayer=MusicBoxBridge.audio();f.before=f.nativePlayer.currentTime;
   f.seeks=0;f.nativePlayer.addEventListener("seeking",()=>f.seeks++);
   f.hide(true);f.freeze(true);f.state("interrupted");f.state("active");
  });
  await page.waitForFunction(()=>MusicBoxBridge.audio().currentTime>__iosAudio.before+.2);
  const resumed=await page.evaluate(()=>({trace:__iosAudio.trace.slice(),same:__iosAudio.nativePlayer===MusicBoxBridge.audio(),
   seeks:__iosAudio.seeks,muted:MusicBoxBridge.audio().muted,category:__iosAudio.type()}));
  assert.equal(resumed.category,"playback","the background category must survive frozen JavaScript timers");
  assert.deepEqual(resumed.trace,["ambient","playback"],"native resume never invokes a notification Play command");
  assert.equal(resumed.same,true);assert.equal(resumed.muted,false);assert.equal(resumed.seeks,0);
  await page.evaluate(()=>{
   const f=__iosAudio;f.state("interrupted");
   window.dispatchEvent(new CustomEvent("musicbox-native-control",{detail:{action:"pause"}}));
  });
  assert.equal(await page.evaluate(()=>MusicBoxBridge.audio().paused),false,"a WebKit interruption must not commit an explicit Pause");
  await page.evaluate(()=>{__iosAudio.hide(false);__iosAudio.freeze(false);__iosAudio.state("active")});
  await page.waitForTimeout(550);
  await page.evaluate(()=>{__iosAudio.trace.length=0;__iosAudio.state("interrupted")});
  await page.click("#btnPlay",{force:true});
  await page.evaluate(()=>__iosAudio.state("active"));
  await page.waitForTimeout(500);
  assert.deepEqual(await page.evaluate(()=>({trace:__iosAudio.trace,paused:MusicBoxBridge.audio().paused})),{trace:[],paused:true});
  assert.deepEqual(errors,[]);
  console.log("WebKit: real WAV advanced through synthetic background/timer freeze; native decoder and position retained, confirmed interruption ignored and deliberate Pause respected.");
 }finally{if(browser)await browser.close();server.close()}
}
run().catch(e=>{console.error(e);process.exitCode=1});
