/* Only a loopback fixture plus real room UI; five unrelated profile contexts. */
const assert=require("node:assert/strict");
const fs=require("node:fs");
const http=require("node:http");
const {stripTypeScriptTypes}=require("node:module");
const {chromium,webkit}=require(process.env.MUSICBOX_PLAYWRIGHT||"playwright");
const endpoint="https://adnteitlhopehllutlua.supabase.co/functions/v1/musicbox-listen-together";
const songs={Ste:[1,2],Diego:[3,4],Thomas:[5,6],Damiano:[7,8],Emanuele:[9,10]};
const read=n=>fs.readFileSync(n,"utf8");
const ctxRows=new Map();
let edge;
new Function("Deno","fetch",stripTypeScriptTypes(read(process.env.ROOM_EDGE||"supabase/functions/musicbox-listen-together/index.ts")))({
 env:{get:k=>k==="SUPABASE_URL"?"http://qa.invalid":"fixture"},serve:fn=>edge=fn
},async(u,p)=>{
 const url=new URL(u);
 assert.equal(url.hostname,"qa.invalid");
 const id=url.searchParams.get("id")?.slice(3);
 if(p.method==="POST"){const row=JSON.parse(p.body);ctxRows.set(row.id,{participants:[],library_profiles:null,
  revision:1,expires_at:new Date(Date.now()+43200000).toISOString(),...row});return Response.json([row]);}
 if(p.method==="GET")return Response.json(ctxRows.has(id)?[ctxRows.get(id)]:[]);
 assert.equal(p.method,"PATCH");
 const row=ctxRows.get(id);
 if(!row||String(row.revision)!==url.searchParams.get("revision")?.slice(3))return Response.json([]);
 Object.assign(row,JSON.parse(p.body));return Response.json([row]);
});
let browser,server;
const html=read("index.html");
const room=html.slice(html.indexOf('<div class="import-overlay" id="stanzaPanel"'),html.indexOf('<script src="fuoco.js'));
assert.ok(room.includes("stanzaCrea"));
const wait=(page,fn,arg)=>page.waitForFunction(fn,arg,{timeout:8500});
const users=[];
const fail=[];
function wavTone(hz){
 const rate=22050,n=rate*10;
 const out=Buffer.alloc(44+2*n);
 out.write("RIFF",0);out.writeUInt32LE(out.length-8,4);out.write("WAVEfmt ",8);out.writeUInt32LE(16,16);
 out.writeUInt16LE(1,20);out.writeUInt16LE(1,22);out.writeUInt32LE(rate,24);out.writeUInt32LE(rate*2,28);
 out.writeUInt16LE(2,32);out.writeUInt16LE(16,34);out.write("data",36);out.writeUInt32LE(n*2,40);
 for(let i=0;i<n;++i)out.writeInt16LE(Math.round(1000*Math.sin(i*Math.PI*2*hz/rate)),44+2*i);
 return out;
}
(async()=>{
 const tracksAudio=new Map(Object.values(songs).flat().map(i=>["/songs/track-"+i+".mp3",wavTone(220+i*20)]));
 server=http.createServer((req,res)=>{
  if(tracksAudio.has(req.url)){
   const bytes=tracksAudio.get(req.url);
   const range=/^bytes=(\d+)-(\d*)$/.exec(req.headers.range||"");
   if(range) {
    const start=+range[1],end=Math.min(range[2]?+range[2]:bytes.length-1,bytes.length-1);
    if(start>end){res.writeHead(416,{"Content-Range":"bytes */"+bytes.length}).end();return;}
    res.writeHead(206,{"Content-Type":"audio/wav","Content-Range":"bytes "+start+"-"+end+"/"+bytes.length,"Content-Length":end-start+1,"Accept-Ranges":"bytes"});
    res.end(bytes.subarray(start,end+1));return;
   }
   res.writeHead(200,{"Content-Type":"audio/wav","Content-Length":bytes.length,"Accept-Ranges":"bytes"}).end(bytes);return;
  }
  if(req.url==="/app-style.css"||req.url==="/room-style.css"){
   const f=req.url==="/app-style.css"?"style.css":"stanza-ui.css";
   res.writeHead(200,{"content-type":"text/css"});
   res.end(fs.existsSync(f)?read(f):"");return;
  }
  res.setHeader("Content-Type","text/html; charset=utf-8");
  res.end('<!doctype html><html lang="it"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><link rel="stylesheet" href="/app-style.css"><link rel="stylesheet" href="/room-style.css"><body>'+["btnAscoltoCondiviso","btnNext","btnPrev","btnShuffle","btnCasuale","btnPlay"].map(x=>'<button id="'+x+'">'+x+'</button>').join("")+room+'<script>'+read(process.env.ROOM_CLIENT||"stanza.js")+'</script></body></html>');
 });
 await new Promise(resolve=>server.listen(0,"127.0.0.1",resolve));
 const origin="http://127.0.0.1:"+server.address().port+"/";
 browser=process.env.CHROMIUM_BIN?await chromium.launch({executablePath:process.env.CHROMIUM_BIN,headless:true,args:["--no-sandbox"]}):await webkit.launch({headless:true});
 const real=process.env.ROOM_REAL_AUDIO==="1";
 async function page(profile,{viewport={width:390,height:844},mobile=true,reducedMotion="no-preference",skew=0}={}){
  const ctx=await browser.newContext({viewport,isMobile:mobile,hasTouch:mobile,reducedMotion});
  const p=await ctx.newPage();
  const tracks=songs[profile].map(n=>({id:"track-"+n,file:"songs/track-"+n+".mp3",title:"Track "+n,artist:"Fixture",url:"/songs/track-"+n+".mp3",profile,builtin:true}));
  p.on("pageerror", e=>fail.push(profile+": "+e.message));
  await p.addInitScript(({tracks,profile,skew,real})=>{
   const originalDate=Date.now.bind(Date);
   Date.now=()=>originalDate()+skew;
   const media=real?new Audio():new EventTarget();
   if(real){media.muted=true;media.preload="auto";}
   if(!real){
    let elapsed=0,base=0;
    Object.defineProperty(media,"currentTime",{get(){return elapsed+(this.paused?0:(performance.now()-base)/1000)},set(v){elapsed=v;base=performance.now()}});
    Object.assign(media,{paused:true,readyState:2,seekable:{length:1},pause(){if(this.paused)return;elapsed=this.currentTime;this.paused=true;this.dispatchEvent(new Event("pause"))},play(){if(this.paused){base=performance.now();this.paused=false;this.dispatchEvent(new Event("play"))}return Promise.resolve()}});
   }
   let current=null;
   window.qaRoom={lastToast:"",current:()=>current,playback:()=>({id:current,at:media.currentTime,paused:media.paused,ready:media.readyState})};
   window.MusicBoxBridge={
    profile:()=>profile, roomLibrary:()=>tracks.filter(t=>!t.id.startsWith("stanza-")), allTracks:()=>tracks,
    playable:()=>tracks,currentId:()=>current,audio:()=>media,
    play:async(id,playing,at)=>{
     current=id;
     if(real){
      const t=tracks.find(t=>t.id===id);media.src=t.url;
      await new Promise((ok,no)=>{const budget=setTimeout(()=>no(Error("audio metadata timeout")),5000);media.addEventListener("loadedmetadata",()=>{clearTimeout(budget);ok()},{once:true});media.addEventListener("error",()=>{clearTimeout(budget);no(Error("audio fixture decode failed"))},{once:true});});
     }
     if(Number.isFinite(at))media.currentTime=real?Math.min(at,9):at;
     if(playing)await media.play().catch(()=>{});else media.pause();
    },
    playCurrent:async()=>media.play(),wantsPlayback:()=>!media.paused,
    urlForFile:f=>"/"+f,toast:x=>window.qaRoom.lastToast=x, refreshQueue:()=>{},setRoomPlaybackIntent:()=>{}
   };
  },{tracks,profile,skew,real});
  const sent=[];let offline=false,dropJoin=false;
  await ctx.route("**/*",async route=>{
   if(route.request().url().startsWith(origin)){await route.continue();return;}
   if(route.request().url()!==endpoint){await route.abort();return;}
   const body=route.request().postDataJSON();sent.push(body);
   if(offline){await route.abort("internetdisconnected");return;}
   const response=await edge(new Request(endpoint,{method:"POST",body:JSON.stringify(body)}));
   if(dropJoin&&body.action==="join"){dropJoin=false;await route.abort("connectionreset");return;}
   await route.fulfill({status:response.status,headers:{"access-control-allow-origin":"*","content-type":"application/json"},body:await response.text()});
  });
  const result={p,ctx,sent,dropNextJoin:()=>{dropJoin=true},setOffline:v=>{offline=v}};
  users.push(result);
  return result;
 }
 const [ste,d,t,da,e]=await Promise.all([
  page("Ste",{viewport:{width:1366,height:768},mobile:false}),
  page("Diego",{reducedMotion:"reduce"}),page("Thomas",{skew:180000}),
  page("Damiano",{viewport:{width:320,height:680}}),page("Emanuele",{viewport:{width:414,height:896}})
 ]);
 await ste.p.goto(origin);await ste.p.click("#btnAscoltoCondiviso");
 if(process.env.CASE==="keyboard"){
  await ste.p.keyboard.press("Escape");
  assert.equal(await ste.p.locator("#stanzaPanel").isVisible(),false,"Escape must close without leaving");
  assert.equal(await ste.p.evaluate(()=>document.activeElement.id),"btnAscoltoCondiviso");
  return;
 }
 await ste.p.click("#stanzaCrea");
 await wait(ste.p,()=>Boolean(window.MusicBoxRoom.getInviteLink()));
 await wait(ste.p,()=>document.getElementById("stanzaStato").textContent.includes("in attesa"));
 const link=await ste.p.evaluate(()=>window.MusicBoxRoom.getInviteLink());
 await d.p.goto(link);
 await d.p.waitForSelector("#stanzaEntra",{state:"visible"});
 d.dropNextJoin();
 await d.p.click("#stanzaEntra");
 await wait(d.p,()=>document.getElementById("stanzaStato").textContent.includes("Connessione"));
 await d.p.reload();
 await d.p.click("#stanzaEntra");await wait(d.p,()=>window.MusicBoxRoom.isActive());
 assert.equal(d.sent.filter(x=>x.action==="join").length,2,"retry lost successful response");
 assert.equal([...ctxRows.values()][0].participants.length,1,"one seat after retrying");
 await d.p.goto(link);await wait(d.p,()=>window.MusicBoxRoom.isActive());
 assert.equal(d.sent.filter(x=>x.action==="join").length,2,"reload accepted invitation must reuse its seat");
 await t.p.goto(origin);await t.p.click("#btnAscoltoCondiviso");
 await t.p.fill("#stanzaLinkInput",link);await t.p.press("#stanzaLinkInput","Enter");
 await t.p.click("#stanzaEntra");await wait(t.p,()=>window.MusicBoxRoom.isActive());
 await da.p.goto(link);await da.p.click("#stanzaEntra");await wait(da.p,()=>window.MusicBoxRoom.isActive());
 await e.p.goto(link);await e.p.click("#stanzaEntra");await wait(e.p,()=>window.MusicBoxRoom.isActive());
 await wait(ste.p,()=>document.querySelectorAll("#stanzaScelteLibrerie input").length===5);
 for(const other of [t,da,e])assert.equal(await other.p.locator("#stanzaApplicaLibrerie").isVisible(),false);
 await ste.p.click('#stanzaScelteLibrerie input[value="Emanuele"]');await ste.p.click("#stanzaApplicaLibrerie");
 await wait(ste.p,()=>document.getElementById("stanzaFiltroStato").textContent.includes("Solo Emanuele"));
 await ste.p.click("#stanzaPlay");
 if(real){
  for(const entry of [ste,d,t,da,e]){
   const audioButton=entry.p.locator("#stanzaAscolta");
   const click=await audioButton.isVisible();
   if(click)await audioButton.click();
  }
 }
 await Promise.all([ste,d,t,da,e].map(x=>wait(x.p,()=>{const p=window.qaRoom.playback();return p.id?.includes("Emanuele")&&!p.paused&&p.ready>=2;})));
 const steAudio=await ste.p.evaluate(()=>window.qaRoom.playback());
 const tAudio=await t.p.evaluate(()=>window.qaRoom.playback());
 assert.ok(Math.abs(steAudio.at-tAudio.at)<2.8,"three-minute device clock skew must not desynchronize audio: "+steAudio.at+" vs "+tAudio.at);
 if(process.env.CASE==="clock"){
  console.log("OK (five contexts; "+(real?"actual HTML audio tones":"deterministic audio clock")+") 180s clock skew, measured playback delta "+Math.abs(steAudio.at-tAudio.at).toFixed(3)+"s");
  return;
 }
 // Test abrupt network loss, continued actions by others, and eventual resync.
 da.setOffline(true);
 await da.p.evaluate(()=>{window.dispatchEvent(new Event("offline"));return window.MusicBoxRoom.refresh()});
 await wait(da.p,()=>document.querySelector("#stanzaPanel").dataset.connection==="offline");
 const before=await da.p.evaluate(()=>window.qaRoom.playback().id);
 await ste.p.click("#stanzaNext");
 await wait(t.p,prior=>window.qaRoom.playback().id!==prior,before);
 await ste.p.click("#stanzaPlay");
 await wait(e.p,()=>window.qaRoom.playback().paused);
 await ste.p.evaluate(()=>window.MusicBoxRoom.control("seek",{seconds:5}));
 da.setOffline(false);
 await da.p.evaluate(()=>window.dispatchEvent(new Event("online")));
 await wait(da.p,prior=>{const p=window.qaRoom.playback();return document.querySelector("#stanzaPanel").dataset.connection==="online"&&p.id!==prior&&p.paused&&Math.abs(p.at-5)<.2;},before);
 assert.equal([...ctxRows.values()][0].participants.length,4,"disconnect should not take a new seat");
 // Participants and already shared libraries are different. The filtered
 // song remains available until removed from the room; the seat can rejoin.
 await e.p.click("#stanzaEsciTop");
 await wait(e.p,()=>!window.MusicBoxRoom.hasSession());
 await wait(ste.p,()=>!document.getElementById("stanzaPersone").textContent.includes("Emanuele"));
 assert.match(await ste.p.locator("#stanzaFiltroStato").textContent(),/Solo Emanuele/);
 assert.equal(await ste.p.locator('#stanzaScelteLibrerie input[value="Emanuele"]').count(),1);
 await e.p.goto(link);await e.p.click("#stanzaEntra");await wait(e.p,()=>window.MusicBoxRoom.isActive());
 await wait(ste.p,()=>document.getElementById("stanzaPersone").textContent.includes("Emanuele"));
 assert.equal([...ctxRows.values()][0].participants.length,4,"explicit rejoin returns to 5 participants");
 // Mobile overflow, 44px touch targets, responsive desktop, and reduced motion.
 for(const entry of [ste,d,da,e]){
   const layout=await entry.p.evaluate(()=>{
    const panel=document.querySelector(".stanza-card"),btn=document.getElementById("stanzaClose");
    const cs=getComputedStyle(panel);
    return {window:innerWidth,width:panel.getBoundingClientRect().width,scrollWidth:panel.scrollWidth,clientWidth:panel.clientWidth,
      touch:btn.getBoundingClientRect().height,animation:cs.animationName,motion:matchMedia("(prefers-reduced-motion: reduce)").matches};
   });
   assert.ok(layout.width<=layout.window&&layout.scrollWidth<=layout.clientWidth+1,JSON.stringify(layout));
   assert.ok(layout.touch>=44,JSON.stringify(layout));
   if(layout.motion)assert.equal(layout.animation,"none");
   else assert.notEqual(layout.animation,"none");
 }
 if(process.env.ROOM_SCREENSHOT){
  await ste.p.screenshot({path:process.env.ROOM_SCREENSHOT+"-desktop.png"});
  await ste.p.setViewportSize({width:390,height:844});
  await ste.p.screenshot({path:process.env.ROOM_SCREENSHOT+"-mobile.png"});
 }
 assert.deepEqual(fail,[]);
 console.log("OK (five contexts; "+(real?"actual HTML audio tones":"deterministic audio clock")+") deep/paste invite, response-loss retry, reload/rejoin, five profiles, private host selector, play/pause/seek/next, device-clock skew, interruption recovery, touch/desktop layout, reduced motion");
})().catch(err=>{console.error(err);process.exitCode=1;}).finally(async()=>{for(const r of users)await r.ctx.close();await browser?.close();server?.close()});
