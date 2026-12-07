'use strict';
// Desk browser media decoders (iPhone layout in WebKit), not physical iOS.
const assert=require('node:assert/strict'),http=require('node:http'),path=require('node:path');
const fs=require('node:fs'),{chromium,webkit}=require('playwright');
const root=path.resolve(__dirname,'..'),clip=fs.readFileSync(process.env.MUSICBOX_QA_CLIP);
const ids=['b-track-27','b-track-50','b-track-53'],target=29;
const mime={html:'text/html',css:'text/css',json:'application/json',js:'application/javascript',mjs:'application/javascript',webp:'image/webp',png:'image/png'};
const server=http.createServer((req,res)=>{
 const pathname=new URL(req.url,'http://127.0.0.1').pathname;
 if(/^\/songs\/track-\d+\.mp3$/.test(pathname)){
  const headers={'Accept-Ranges':'bytes','Content-Type':'audio/mpeg'};
  const range=/^bytes=(\d+)-(\d*)$/.exec(req.headers.range||'');
  if(!range)return res.writeHead(200,{...headers,'Content-Length':clip.length}).end(clip);
  const lo=Number(range[1]),hi=Math.min(clip.length-1,range[2]?+range[2]:clip.length-1);
  if(lo>hi)return res.writeHead(416,{...headers,'Content-Range':'bytes */'+clip.length}).end();
  return res.writeHead(206,{...headers,'Content-Length':hi-lo+1,'Content-Range':'bytes '+lo+'-'+hi+'/'+clip.length}).end(clip.subarray(lo,hi+1));
 }
 const f=path.resolve(root,'.'+(pathname==='/'?'/index.html':pathname));
 if(!f.startsWith(root+path.sep))return res.writeHead(403).end();
 fs.readFile(f,(err,data)=>err?res.writeHead(404).end():
  res.writeHead(200,{'Content-Type':mime[f.split('.').at(-1)]||'application/octet-stream'}).end(data));
});
async function run(){
 await new Promise(r=>server.listen(0,'127.0.0.1',r));const origin='http://127.0.0.1:'+server.address().port;
 try{for(const [name,type] of [['chromium',chromium],['webkit',webkit]]){
  if(process.env.MUSICBOX_QA_BROWSER&&!process.env.MUSICBOX_QA_BROWSER.includes(name))continue;
  const mobile=name==='webkit'; const b=await type.launch({headless:true,...(mobile?{}:{channel:'msedge'})});
  try{const c=await b.newContext({serviceWorkers:'block',viewport:mobile?{width:390,height:844}:{width:1400,height:950},...(mobile?{isMobile:true,hasTouch:true,userAgent:'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1'}:{})});
   const p=await c.newPage();p.setDefaultTimeout(7500);
   await c.route('**/*',async r=>{
    const url=new URL(r.request().url());
    if(url.origin===origin)return r.continue();
    const headers={'Accept-Ranges':'bytes','Access-Control-Allow-Origin':'*'};
    if(/\/(songs\/track-\d+\.mp3)$/.test(url.pathname)){
      const range=/^bytes=(\d+)-(\d*)$/.exec(r.request().headers().range||'');
      if(!range)return r.fulfill({contentType:'audio/mpeg',headers,body:clip});
      const lo=Number(range[1]),hi=Math.min(clip.length-1,range[2]?+range[2]:clip.length-1);
      return r.fulfill({status:206,contentType:'audio/mpeg',headers:{...headers,'Content-Range':`bytes ${lo}-${hi}/${clip.length}`},body:clip.subarray(lo,hi+1)});
    }
    return url.origin===origin?r.continue():r.abort();
   });
   await p.addInitScript(({target,id})=>{
    if(sessionStorage.getItem('qa.seeded'))return;
    sessionStorage.setItem('qa.seeded','yes');const quando=Date.now()-104*60000;
    for(const [k,v] of Object.entries({'mb.profile':'Ste','mb.profiles':['Ste'],'mb.state':{Ste:{last:id,time:target,quando}},'mb.playback.Ste':{id,time:target,quando},'mb.suonava':'no','mb.shuffle':false}))localStorage.setItem(k,JSON.stringify(v));
   },{target,id:ids[0]});
   await p.goto(origin,{waitUntil:'domcontentloaded'});
   const snap=()=>p.evaluate(()=>{const a=MusicBoxBridge.audio();return {id:MusicBoxBridge.currentId(),paused:a.paused,time:a.currentTime,muted:a.muted,vol:MusicBoxBridge.volume()}});
   const ready=(id,t=0)=>p.waitForFunction(([id,t])=>{const a=MusicBoxBridge.audio();return MusicBoxBridge.currentId()===id&&!a.paused&&!a.muted&&a.currentTime>t},[id,t],{timeout:10000}).catch(async e=>{console.error(await p.evaluate(()=>{const a=MusicBoxBridge.audio();return {id:MusicBoxBridge.currentId(),time:a.currentTime,paused:a.paused,muted:a.muted,ready:a.readyState,error:a.error?.message,src:a.currentSrc,seek:a.seeking}}));throw e});
   const click=async selector=>{const btn=p.locator(selector);if(await btn.isVisible())await btn.click();else await btn.evaluate(el=>el.click());};
   await p.waitForFunction(id=>window.MusicBoxBridge?.currentId()===id,ids[0]);
   assert.equal((await snap()).paused,true);await p.locator('#btnPlay').click();await ready(ids[0],target);
   await click('#btnImmersive');await p.locator('#immersivePanel').waitFor();
   let t0=(await snap()).time;await ready(ids[0],t0+.25);
   await p.locator('#imToggle').click();await p.waitForFunction(()=>MusicBoxBridge.audio().paused);t0=(await snap()).time;
   await p.locator('#imToggle').click();await ready(ids[0],t0+.1);
   await p.locator('#imClose').click();await p.locator('#immersivePanel').waitFor({state:'hidden'});await ready(ids[0],t0+.15);
   await p.locator('#btnPlay').click();const saved=(await snap()).time;
   await p.reload({waitUntil:'domcontentloaded'});await p.waitForFunction(id=>window.MusicBoxBridge?.currentId()===id,ids[0]);assert.equal((await snap()).paused,true);
   await p.locator('#btnPlay').click();await ready(ids[0],saved-.15);
   await click('#btnShuffle');
   assert.equal(await p.evaluate(()=>JSON.parse(localStorage.getItem('mb.shuffle'))),true);
   assert.equal(await p.evaluate(ids=>MusicBoxBridge.mixEnqueue([ids[1],ids[1],ids[2]]),ids),2);
   await click('#btnAltro');const dj0=await p.evaluate(()=>MusicBoxMix.diagnostics().enabled);
   await click('#btnMixIntelligente');assert.equal(await p.evaluate(()=>MusicBoxMix.diagnostics().enabled),!dj0);
   await click('#btnChiudiAltro');
   await click('#btnNext');await ready(ids[1],.05);
   await click('#btnNext');await ready(ids[2],.05);
   await p.locator('#volExact').evaluate(el=>{el.value='37';el.dispatchEvent(new Event('change',{bubbles:true}))});
   assert.equal((await snap()).vol,.37);
   await click('#btnVolIcon');assert.equal((await snap()).vol,0);
   await click('#btnVolIcon');assert.equal((await snap()).vol,.37);
   if(process.env.MUSICBOX_QA_SOAK_SECONDS){
    const seconds=Number(process.env.MUSICBOX_QA_SOAK_SECONDS);
    assert.ok(Number.isInteger(seconds)&&seconds>=20&&seconds<=300);
    const cdp=mobile?null:await c.newCDPSession(p),samples=[];
    const sample=async()=>{if(!cdp)return;await cdp.send('HeapProfiler.collectGarbage');const {usedSize}=await cdp.send('Runtime.getHeapUsage');samples.push(Math.round(usedSize/1024));};
    const started=Date.now(); let polls=0,stalls=0,unchanged=0,last=null;
    await sample();
    for(let i=0;i<Math.floor(seconds/3);i++){
     if(i%3===0){await click('#btnImmersive');await p.locator('#immersivePanel').waitFor();await p.locator('#imClose').click();await p.locator('#immersivePanel').waitFor({state:'hidden'});}
     await new Promise(r=>setTimeout(r,3000));const now=await snap();polls++;
     if(now.paused||now.muted)stalls++;
     if(last?.id===now.id&&Math.abs(now.time-last.time)<.2)unchanged++;
     if((i+1)%10===0)await sample();last=now;
    }
    await sample();
    assert.equal(stalls,0,'Audio paused unexpectedly while navigating the player');
    assert.equal(unchanged,0,'Audio clock stalled across multiple-second samples');
    console.log(JSON.stringify({name,mode:'audio-soak',realElapsedSeconds:Math.round((Date.now()-started)/1000),polls,unexpectedPauses:stalls,clockStalls:unchanged,jsHeapAfterGcKiB:samples}));
   }
   console.log(JSON.stringify({name,syntheticAudio:true,externalRequestsBlockedExceptSyntheticAudio:true,sessionAgeMinutes:104,resumeAfterReload:saved,immersiveContinuity:true,queueOrder:true,shuffle:true,smartMixToggle:true,volume:true}));
   await c.close();
  }finally{await b.close()}
 }}finally{server.close()}
}
run().catch(e=>{console.error(e);process.exitCode=1});
