"use strict";
// Real desktop WebKit integration, using an iPhone viewport + UA. This is
// NOT a physical iPhone test and does not certify background iOS audio.
const assert=require("node:assert/strict");
const http=require("node:http"),fs=require("node:fs"),path=require("node:path");
const {webkit}=require("playwright");
const root=path.resolve(__dirname,"..");
const mime={".html":"text/html",".js":"text/javascript",".mjs":"text/javascript",".json":"application/json",
 ".css":"text/css",".svg":"image/svg+xml",".png":"image/png",".jpg":"image/jpeg"};
const srv=http.createServer((req,res)=>{
 const url=new URL(req.url,"http://127.0.0.1"),name=decodeURIComponent(url.pathname);
 const file=path.resolve(root,"."+name);
 if(!(file===root||file.startsWith(root+path.sep))){res.writeHead(403);res.end();return}
 fs.readFile(file,(err,body)=>{
  if(err){res.writeHead(404);res.end();return}
  res.writeHead(200,{"Content-Type":mime[path.extname(file)]||"application/octet-stream",
   "Cache-Control":"no-store"});res.end(body);
 });
});
async function run(){
 await new Promise(resolve=>srv.listen(0,"127.0.0.1",resolve));
 const port=srv.address().port;
 const browser=await webkit.launch({headless:true});
 try{
  const context=await browser.newContext({
   // This tests foreground WebAudio, not the PWA worker. Disable workers so
   // Playwright can intercept optional Supabase polling without CORS noise.
   serviceWorkers:"block",
   viewport:{width:390,height:844},isMobile:true,hasTouch:true,
   userAgent:"Mozilla/5.0 (iPhone; CPU iPhone OS 26_3 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.0 Mobile/15E148 Safari/604.1"
  });
  const page=await context.newPage();
  // Test-only instrumentation. Production DJ source is unchanged: the
  // real WebKit engine will schedule an ORIGINAL synthetic AudioBuffer.
  await page.route("**/mix-intelligente.js*",async route=>{
   const original=fs.readFileSync(path.join(root,"mix-intelligente.js"),"utf8");
   const marker="window.MusicBoxMix={";
   assert.equal(original.split(marker).length,2);
   const hook="window.__MB_WEBKIT_DJ_TEST__={"+
    "seed:(key,buffer,info)=>rememberMobileClip(key,buffer,info),"+
    "clip:key=>mobileIntroClips.get(key),end:naturalEndHandoff,isolate:()=>{tick=()=>{};stopSnapPrecision()},"+
    "put:(key,info)=>cache.set(key,info),"+
    "start:startMobileMix,active:()=>mobileActive,stop:stopMobileMix,"+
    "played:mobilePlayedSeconds,seekReady:mobileNativeSeekReady};";
   await route.fulfill({status:200,contentType:"text/javascript",
    body:original.replace(marker,hook+marker)});
  });
  // The Supabase import-queue is unrelated to audio mixing. Stub its
  // optional startup polling so a network/CORS outage cannot mask a
  // real browser-level DJ test failure.
  await page.route("**/functions/v1/musicbox-import-queue*",route=>
   route.fulfill({status:200,contentType:"application/json",
    headers:{"Access-Control-Allow-Origin":"*",
     "Access-Control-Allow-Methods":"GET,POST,OPTIONS",
     "Access-Control-Allow-Headers":"*"},
    body:'{"items":[],"queue":[],"status":"ok"}'}));
  // The desktop-only 127.0.0.1:8788 diagnostics bridge is not installed
  // on the GitHub Actions runner. Make its optional /log endpoint inert
  // without concealing actual WebKit JavaScript exceptions in the DJ.
  await page.route(/^https?:\/\/127\.0\.0\.1:8788\/log(?:\?|$)/,route=>
   route.fulfill({status:204,headers:{
    "Access-Control-Allow-Origin":"*",
    "Access-Control-Allow-Methods":"GET,POST,OPTIONS"}}));
  // This is a localhost foreground fixture, not an authenticated cloud
  // account. Never send its startup diagnostics or state to real Workers.
  // Model an unavailable backend with an ordinary CORS-visible HTTP 503,
  // so real JS exceptions and fallback regressions are still detectable.
  const workerRequests=[];
  const fixtureOrigin="http://127.0.0.1:"+port;
  await page.route(/^https:\/\/musicbox-(?:dal-telefono|sync)\.stefanovillaggio8\.workers\.dev\//,route=>{
   const request=route.request(),method=request.method();
   workerRequests.push({method,path:new URL(request.url()).pathname});
   return route.fulfill({status:method==="OPTIONS"?204:503,
    headers:{"Access-Control-Allow-Origin":fixtureOrigin,
     "Access-Control-Allow-Credentials":"true",
     "Access-Control-Allow-Methods":"GET,POST,OPTIONS",
     "Access-Control-Allow-Headers":request.headers()["access-control-request-headers"]||"Content-Type,Authorization"},
    ...(method==="OPTIONS"?{}:{contentType:"application/json",body:'{"ok":false,"error":"QA backend unavailable"}'})});
  });
  const errors=[];
  page.on("pageerror",e=>errors.push(e.message));
  await page.goto("http://127.0.0.1:"+port+"/index.html",{waitUntil:"domcontentloaded",timeout:45000});
  await page.waitForFunction(()=>!!window.MusicBoxBridge&&!!window.MusicBoxMix,
   {timeout:25000});
  const unavailable=await page.evaluate(async()=> {
   const response=await fetch("https://musicbox-dal-telefono.stefanovillaggio8.workers.dev/stato",{cache:"no-store"});
   return {status:response.status,body:await response.json()};
  });
  assert.equal(unavailable.status,503);
  assert.equal(unavailable.body.error,"QA backend unavailable");
  assert.ok(workerRequests.some(r=>r.path==="/stato"&&r.method==="GET"));
  const initial=await page.evaluate(()=>({
   hasMix:typeof window.MusicBoxMix?.diagnostics==="function",
   hasBridge:typeof window.MusicBoxBridge?.mixHandoff==="function",
   ios:window.MusicBoxMix.diagnostics()?.isIOS
  }));
  assert.equal(initial.hasMix,true);
  assert.equal(initial.hasBridge,true);
  assert.equal(initial.ios,true,"iPhone code path not selected in WebKit");
  await page.evaluate(()=>{
   const panel=document.getElementById("mixPanel");
   if(panel)panel.hidden=false;
   document.getElementById("btnMixSettings")?.click();
  });
  const status=await page.locator("#mixIphoneStatus").textContent();
  assert.ok(status&&status.trim().length>4,"Safari DJ status must explain its state");
  await page.evaluate(()=>{
   const toggle=document.getElementById("mixIphoneToggle");
   if(toggle)toggle.click();
  });
  const toggled=await page.evaluate(()=>window.MusicBoxMix.diagnostics().enabled);
  assert.equal(typeof toggled,"boolean");
  // A REAL trusted WebKit gesture must unlock a true AudioContext. We do
  // not merely mock createBufferSource/start() as the Node DJ tests do.
  await page.evaluate(()=>{
   const button=document.getElementById("mixIphoneToggle");
   button.addEventListener("pointerdown",()=>{
    const AC=window.AudioContext||window.webkitAudioContext;
    const ctx=new AC();window.__MB_REAL_CONTEXT__=ctx;
    ctx.resume().catch(()=>{});
   },{once:true});
  });
  await page.locator("#mixIphoneToggle").click();
  await page.waitForFunction(()=>window.__MB_REAL_CONTEXT__?.state==="running",
   null,{timeout:10000});
  const audioResult=await page.evaluate(async()=>{
   const ctx=window.__MB_REAL_CONTEXT__,testing=window.__MB_WEBKIT_DJ_TEST__;
   const buffer=ctx.createBuffer(2,44100*9,44100);
   for(let c=0;c<2;c++){
    const samples=buffer.getChannelData(c);
    for(let i=0;i<samples.length;i++)
     samples[i]=.05*Math.sin(2*Math.PI*(c?330:220)*i/44100);
   }
   const outgoing={id:"old",url:"memory:old"};
   const incoming={id:"new",url:"memory:new"};
   testing.put(outgoing.url,{duration:30,last:30,protectedEnding:false});
   testing.seed(incoming.url,buffer,{
    duration:120,first:0,safeIntroAt:0,introDrive:.9,beatConfidence:.8
   });
   const old={currentTime:27,paused:false,
    addEventListener(){},removeEventListener(){}};
   const app={currentId:()=>"old",allTracks:()=>[outgoing,incoming],
    mixUrl:track=>track.url,mixLyricCues:()=>null,
    mixRunningContext:()=>ctx,volume:()=>.45,
    mixHandoff:()=>Promise.resolve()};
   const plan={kind:"soft",begin:26,end:30,fade:4,entry:0,
    quietCertified:true,safeOutroAt:26,tempo:1};
   const clockStart=ctx.currentTime;
   const started=testing.start(incoming,plan,app,old);
   const active=testing.active();
   const scheduled=!!active?.source?.buffer&&
    active.source.buffer.duration>=8.8;
   await new Promise(resolve=>setTimeout(resolve,250));
   const advanced=ctx.currentTime-clockStart;
   testing.stop();
   // Repeat real native-WebKit AudioBufferSource lifecycle events.
   // This catches leaked preview state after rapid Next, pause or seek.
   const handlers={};
   old.addEventListener=(name,fn)=>{handlers[name]=fn};
   old.removeEventListener=(name,fn)=>{
    if(handlers[name]===fn)delete handlers[name];
   };
   let rapidStarts=0,pausedStops=0,cleanStops=0;
   for(let i=0;i<24;i++){
    const ok=testing.start(incoming,plan,app,old);
    if(!ok||!testing.active())break;
    rapidStarts++;
    if(i%4===0){
     handlers.pause?.();
     pausedStops++;
    }else testing.stop();
    if(testing.active()!==null)break;
    cleanStops++;
   }
   // Independently compare native handoff offsets against WebAudio's
   // scheduled hold/linear-ramp playbackRate on real WebKit JS.
   let maxClockError=0,rateCases=0;
   for(const speed of [.97,.98,.99,1,1.01,1.02,1.03]){
    for(let j=0;j<=40;j++){
     const t=j*.1,hold=2,ramp=1;
     const state={ctx:{currentTime:10+t},started:10,
      rateSpeed:speed,rateHold:hold,rateRamp:ramp};
     const expected=t<=hold?speed*t:t<hold+ramp?
      speed*hold+speed*(t-hold)+(1-speed)*(t-hold)*(t-hold)/(2*ramp):
      t+(speed-1)*(hold+ramp/2);
     maxClockError=Math.max(maxClockError,
      Math.abs(testing.played(state)-expected));
     rateCases++;
    }
   }
   const seekable={length:1,start:()=>0,end:()=>60};
   const buffered=(end)=>({length:1,start:()=>0,end:()=>end});
   const safeSeek=testing.seekReady({readyState:2,seeking:false,
    seekable,buffered:buffered(12)},5);
   const unsafeSeek=testing.seekReady({readyState:4,seeking:false,
    seekable,buffered:buffered(4)},5);
   // Keep the user-gesture-unlocked context alive for the full-beat test
   // below. A closed AudioContext cannot start another Safari preview.
   return {started,scheduled,advanced,contextState:ctx.state,
    rapidStarts,pausedStops,cleanStops,maxClockError,rateCases,
    safeSeek,unsafeSeek};
  });
  assert.equal(audioResult.started,true,
   "Real WebKit refused an iPhone DJ AudioBufferSource on trusted gesture");
  assert.equal(audioResult.scheduled,true);
  assert.ok(audioResult.advanced>.05,
   "WebKit audio playback clock did not advance while preview was active");
  assert.equal(audioResult.rapidStarts,24,
   "Safari DJ cannot repeatedly start decoded preview sources");
  assert.equal(audioResult.cleanStops,24,
   "Safari DJ leaves stale preview state after a pause/skip");
  assert.equal(audioResult.pausedStops,6,
   "Safari manual pauses must cancel a playing preview");
  assert.equal(audioResult.rateCases,287);
  assert.ok(audioResult.maxClockError<1e-8,
   "WebKit native handoff clock drifts across an adapted BPM");
  assert.equal(audioResult.safeSeek,true);
  assert.equal(audioResult.unsafeSeek,false,
   "WebKit must not seek into unbuffered audio");

  const pitchSafe=await page.evaluate(async()=>{
   const ctx=window.__MB_REAL_CONTEXT__,testing=window.__MB_WEBKIT_DJ_TEST__;
   testing.isolate();
   const sr=16000,buffer=ctx.createBuffer(1,sr*16,sr),pcm=buffer.getChannelData(0);let seed=991;
   for(let i=0;i<pcm.length;i++){
    seed=(1664525*seed+1013904223)>>>0;const phase=i%(sr/2);
    pcm[i]=.04*Math.sin(2*Math.PI*440*i/sr)+(phase<sr*.07?(.5-seed/2**32)*Math.exp(-phase/(sr*.018))*.7:0);
   }
   const outgoing={id:"full-old",url:"memory:full-old"},incoming={id:"full-new",url:"memory:full-new"};
   const p={kind:"beat",measuredFullBeat:true,nativeTailFullBeat:true,sourceSha:"source",targetSha:"next",
    begin:27,entry:0,fade:6.849,end:33.849,safeOutroAt:27,tempo:1.0458,
    quietCertified:false,preserveTail:true,silenceTrim:false,measuredBeatBridge:true,
    measuredBeatCount:13,beatPulseAgreement:.93,measuredPlacementError:.02,grooveScore:.57,
    fullOnsetFirst:.63,fullOnsetSecond:.47,harmonicMode:"compatible-key",harmonicKeyConfidence:.88,
    harmonicDissonanceMax:-.02,harmonicRawDissonanceMax:.29,beatPeriod:.5,beatAnchor:27,nextBeat:0};
   testing.put(outgoing.url,{sha:"source",duration:p.end+.035,last:p.end,
    pcmBeatPlans:{next:{version:1}}});
   testing.seed(incoming.url,buffer,{duration:120,first:0,safeIntroAt:0});
   const raw=testing.clip(incoming.url),processed=await window.MusicBoxStretch.prepare(raw,p);
   if(!processed)return {verified:false};
   const old={currentTime:27,paused:false,ended:false,volume:.45,addEventListener(){},removeEventListener(){}};
   const handoffs=[];
   const app={currentId:()=>outgoing.id,allTracks:()=>[outgoing,incoming],mixUrl:t=>t.url,
    audio:()=>old,mixNext:()=>incoming,mixLyricCues:()=>null,mixRunningContext:()=>ctx,volume:()=>.45,
    mixHandoff:(id,position)=>{handoffs.push({id,position});return Promise.resolve()}};
   const started=testing.start(incoming,p,app,old),act=testing.active();
   const result={verified:processed.timing.verified,timing:processed.timing,started,
    sourceRate:act?.source?.playbackRate?.value,mappedRate:act?.rateSpeed,
    pitchPreserved:processed.pitchPreserved,originalVolume:old.volume};
   if(!started||!act){
    testing.stop();window.MusicBoxStretch.cancel();await ctx.close();
    return {...result,blocker:window.MusicBoxMix.diagnostics()?.mobileMixLastBlocker};
   }
   const originalBridge=window.MusicBoxBridge;window.MusicBoxBridge=app;
   old.ended=true;old.currentTime=p.end+.035;
   act.started=ctx.currentTime-(old.currentTime-act.audioStartedAt);
   result.nativeEOFHandled=testing.end();testing.end();
   result.handoffCount=handoffs.length;result.nativePosition=handoffs[0]?.position;
   testing.stop();window.MusicBoxBridge=originalBridge;
   window.MusicBoxStretch.cancel();await ctx.close();return result;
  });
  assert.ok(pitchSafe.verified&&pitchSafe.started&&pitchSafe.pitchPreserved);
  assert.equal(pitchSafe.sourceRate,1,"WebKit must not pitch the prepared buffer a second time");
  assert.equal(pitchSafe.mappedRate,1.0458);assert.equal(pitchSafe.originalVolume,.45);
  assert.ok(pitchSafe.nativeEOFHandled);assert.equal(pitchSafe.handoffCount,1);
  assert.ok(pitchSafe.nativePosition>7,'native handoff must resume after the already-heard intro');
  console.log("[WEBKIT PITCH-PRESERVING FULL BEAT]",JSON.stringify(pitchSafe));

  // A missing/stalled audio context must not crash the app or hide the
  // native song controls. User-gesture requirements remain iOS-specific.
  assert.ok(errors.length===0,
   "Unexpected WebKit JS exceptions: "+errors.join(" | "));
  console.log("[IPHONE WEBKIT SMOKE]",JSON.stringify({
   initial,status,errors:errors.length,audioResult
  }));
  await context.close();
 }finally{await browser.close()}
}
run().then(()=>srv.close(),e=>{
 console.error(e?.stack||e);srv.close();process.exitCode=1;
});
