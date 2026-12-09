"use strict";
// Real app and HTMLAudioElement under desktop WebKit with iPhone UA.
// Synthetic OS dispatch and fault injection; real decode, seek and time advance.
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
   let type="auto";
   const trace=[];
   session.state="inactive";
   Object.defineProperty(session,"type",{get:()=>type,set:v=>{if(v!==type)trace.push(v);type=v}});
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
    freeze:v=>{frozen=v},type:()=>session.type,blockedTimers:()=>blockedTimers};
  },id);
  await page.goto(origin+"/index.html",{waitUntil:"domcontentloaded"});
  await page.waitForFunction(id=>window.MusicBoxBridge?.currentId()===id,id);
  await page.click("#btnPlay",{force:true});
  await page.waitForFunction(()=>{const a=MusicBoxBridge.audio();return !a.paused&&!a.muted&&a.currentTime>2.1});
  await page.evaluate(()=>{MusicBoxBridge.audio().currentTime=14;});
  await page.waitForFunction(()=>MusicBoxBridge.audio().currentTime>14.1);
  await page.click("#btnPlay",{force:true});
  await page.waitForFunction(()=>MusicBoxBridge.audio().paused);
  await page.evaluate(()=>{
   const f=__iosAudio;f.nativePlayer=MusicBoxBridge.audio();f.before=f.nativePlayer.currentTime;
   f.hide(true);f.state("inactive");
  });
  const wait=Number(process.env.LOCK_WAIT_MS||0);
  if(wait)await page.waitForTimeout(wait);
  const mode=process.env.QA_LOCK_MODE||"pending";
  console.log("Dispatching simulated Play after",wait,"ms:",mode);
  await page.evaluate(async mode=>{
   const f=__iosAudio,a=f.nativePlayer;
   if(mode==="reset"){
    // The OS discarded the decoder cursor, not a user seek. Keep the saved
    // checkpoint; don't let the synthetic reset call the app's seek handler.
    await new Promise(resolve=>{
     a.addEventListener("seeked",e=>{e.stopImmediatePropagation();resolve()},{capture:true,once:true});
     a.currentTime=0;
    });
   }
   f.attempts=0;
   const nativePlay=a.play.bind(a);
   a.play=()=>{
    ++f.attempts;
    if(mode==="pending"&&f.attempts===1)return new Promise(()=>{});
    f.state("active");
    return nativePlay();
   };
   window.dispatchEvent(new CustomEvent("musicbox-native-control",{detail:{action:"play"}}));
  },mode);
  console.log("Dispatched");
  try{
   await page.waitForFunction(()=>MusicBoxBridge.audio().currentTime>__iosAudio.before+.18,null,{timeout:6200,polling:150});
  }catch(e){
   const evidence=await page.evaluate(()=>({attempts:__iosAudio.attempts,before:__iosAudio.before,
    at:MusicBoxBridge.audio().currentTime,paused:MusicBoxBridge.audio().paused,errors:MusicBoxBridge.audio().error?.code}));
   throw new Error(mode+" did not resume at the paused checkpoint: "+JSON.stringify(evidence),{cause:e});
  }
  const continued=await page.evaluate(()=>({attempts:__iosAudio.attempts,before:__iosAudio.before,
   at:MusicBoxBridge.audio().currentTime,same:__iosAudio.nativePlayer===MusicBoxBridge.audio(),
   muted:MusicBoxBridge.audio().muted,paused:MusicBoxBridge.audio().paused}));
  assert.equal(continued.same,true);assert.equal(continued.muted,false);assert.equal(continued.paused,false);
  assert.ok(continued.at<continued.before+3,JSON.stringify(continued));
  assert.equal(continued.attempts,mode==="pending"?2:1,JSON.stringify(continued));
  await page.evaluate(()=>window.dispatchEvent(new CustomEvent("musicbox-native-control",{detail:{action:"pause"}})));
  await page.waitForTimeout(900);
  assert.equal(await page.evaluate(()=>MusicBoxBridge.audio().paused),true);
  assert.deepEqual(errors,[]);
  console.log(JSON.stringify({engine:"desktop WebKit with iPhone UA and synthetic system interruption",
    mode,pausedMilliseconds:wait,explicitPauseRespected:true,...continued}));
 }finally{if(browser)await browser.close();server.close()}
}
run().catch(e=>{console.error(e);process.exitCode=1});
