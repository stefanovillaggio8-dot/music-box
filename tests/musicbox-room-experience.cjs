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
 if(p.method==="POST"){const row=JSON.parse(p.body);ctxRows.set(row.id,{participants:[],library_profiles:null,room_avatars:null,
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
const mixUnderTest=process.env.ROOM_MIX_JS?read(process.env.ROOM_MIX_JS):null;
assert.ok(room.includes("stanzaCrea"));
const wait=(page,fn,arg)=>page.waitForFunction(fn,arg,{timeout:8500});
const users=[];
const fail=[];
function wavTone(hz){
 const rate=22050,n=rate*(process.env.CASE==="stale-poll"?30:10);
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
  if(req.url==="/mix-under-test.js"&&mixUnderTest){
   res.writeHead(200,{"content-type":"text/javascript; charset=utf-8"}).end(mixUnderTest);return;
  }
  if(req.url!=="/"){res.writeHead(404).end();return;}
  res.setHeader("Content-Type","text/html; charset=utf-8");
  res.end('<!doctype html><html lang="it"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><link rel="stylesheet" href="/app-style.css"><link rel="stylesheet" href="/room-style.css"><body>'+["btnAscoltoCondiviso","btnNext","btnPrev","btnShuffle","btnCasuale","btnPlay"].map(x=>'<button id="'+x+'">'+x+'</button>').join("")+room+'<script>'+read(process.env.ROOM_CLIENT||"stanza.js")+'</script>'+(mixUnderTest?'<script src="/mix-under-test.js"></script>':'')+'</body></html>');
 });
 await new Promise(resolve=>server.listen(0,"127.0.0.1",resolve));
 const origin="http://127.0.0.1:"+server.address().port+"/";
 browser=process.env.CHROMIUM_BIN?await chromium.launch({executablePath:process.env.CHROMIUM_BIN,headless:true,args:["--no-sandbox"]}):await webkit.launch({headless:true});
 const real=process.env.ROOM_REAL_AUDIO==="1";
 async function page(profile,{viewport={width:390,height:844},mobile=true,reducedMotion="no-preference",skew=0}={}){
  const ctx=await browser.newContext({viewport,isMobile:mobile,hasTouch:mobile,reducedMotion});
  const p=await ctx.newPage();
  p.setDefaultTimeout(10500);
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
   let current=null,loads=0,mixProbes=0,mixStops=0,compositeActive=false;
   window.qaRoom={lastToast:"",current:()=>current,setCompositeActive:()=>{compositeActive=true},
    mix:()=>({enabled:window.MusicBoxMix?.isEnabled(),probes:mixProbes,stops:mixStops}),
    playback:()=>({id:current,at:media.currentTime,paused:media.paused,ready:media.readyState,loads})};
   window.MusicBoxCompositeMix={
    active:()=>compositeActive,stop:()=>{mixStops++;compositeActive=false},cancelPreparation:()=>{}
   };
   window.MusicBoxBridge={
    profile:()=>profile, roomLibrary:()=>tracks.filter(t=>!t.id.startsWith("stanza-")), allTracks:()=>tracks,
    playable:()=>tracks,currentId:()=>current,audio:()=>media,
    mixNext:()=>{if(window.MusicBoxRoom?.isActive())mixProbes++;return null;},
    play:async(id,playing,at)=>{
     current=id;loads++;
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
  const sent=[];let offline=false,dropJoin=false;const holds=new Map(),heldResponses=new Map();
  await ctx.route("**/*",async route=>{
   if(route.request().url().startsWith(origin)||route.request().url().startsWith("blob:"+origin)||route.request().url().startsWith("data:image/")){await route.continue();return;}
   if(route.request().url()!==endpoint){await route.abort();return;}
   const body=route.request().postDataJSON();sent.push(body);
   const hold=holds.get(body.action);
   if(hold){holds.delete(body.action);hold.seen(body);await hold.untilRelease;}
   if(offline){await route.abort("internetdisconnected");return;}
   const responseControl=heldResponses.get(body.action);
   const requestBody=responseControl?.full?{...body,knownRevision:0}:body;
   const response=await edge(new Request(endpoint,{method:"POST",body:JSON.stringify(requestBody)}));
   if(dropJoin&&body.action==="join"){dropJoin=false;await route.abort("connectionreset");return;}
   const responseBody=await response.text();
   const heldResponse=heldResponses.get(body.action);
   if(heldResponse){heldResponses.delete(body.action);heldResponse.seen(JSON.parse(responseBody));await heldResponse.untilRelease;}
   await route.fulfill({status:response.status,headers:{"access-control-allow-origin":"*","content-type":"application/json"},body:responseBody});
  });
  const result={p,ctx,sent,dropNextJoin:()=>{dropJoin=true},setOffline:v=>{offline=v},
   holdNext:action=>{
    let seen,release;
    const wasSent=new Promise(ok=>seen=ok),untilRelease=new Promise(ok=>release=ok);
    holds.set(action,{seen,untilRelease});
    return {wasSent,release};
   },holdNextResponse:(action,{full=false}={})=>{
    let seen,release;
    const wasSent=new Promise(ok=>seen=ok),untilRelease=new Promise(ok=>release=ok);
    heldResponses.set(action,{seen,untilRelease,full});
    return {wasSent,release};
   }};
  users.push(result);
  return result;
 }
 const mixedQueue=process.env.CASE==="mixed-queue";
 const narrow=process.env.CASE==="stale-poll"||mixedQueue;
 const [ste,d,t,da,e]=await Promise.all([
  page("Ste",{viewport:{width:1366,height:768},mobile:false}),
  page("Diego",{reducedMotion:"reduce"}),...(narrow?[]:[page("Thomas",{skew:180000}),
  page("Damiano",{viewport:{width:320,height:680}}),page("Emanuele",{viewport:{width:414,height:896}})])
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
 if(mixedQueue){
  await d.p.goto(link);await d.p.click("#stanzaEntra");
  for(const entry of [ste,d])await wait(entry.p,()=>window.MusicBoxRoom.upcoming().length===3);
  const readOrder=entry=>entry.p.evaluate(()=>window.MusicBoxRoom.upcoming().map(t=>({id:t.id,profile:t.profile})));
  const both=await Promise.all([ste,d].map(readOrder));
  assert.deepEqual(both[0].map(t=>t.profile),["Diego","Ste","Diego"]);
  assert.deepEqual(both[0],both[1],"both clients must render the same play order");
  await ste.p.click("#stanzaPlay");
  for(const entry of [ste,d]){
   if(await entry.p.locator("#stanzaAscolta").isVisible())await entry.p.click("#stanzaAscolta");
   await wait(entry.p,()=>{const p=window.qaRoom.playback();return p.id?.includes("Ste")&&!p.paused&&p.ready>=2;});
  }
  const before=await Promise.all([ste,d].map(entry=>entry.p.evaluate(()=>window.qaRoom.playback())));
  await ste.p.evaluate(()=>window.MusicBoxRoom.control("library-filter",{profiles:["Ste","Diego"]}));
  for(const [i,entry] of [ste,d].entries()){
   await wait(entry.p,()=>document.getElementById("stanzaFiltroStato").textContent.includes("Ste, Diego"));
   const now=await entry.p.evaluate(()=>window.qaRoom.playback());
   assert.equal(now.id,before[i].id);assert.equal(now.loads,before[i].loads);assert.equal(now.paused,false);
  }
  await ste.p.click("#stanzaNext");
  for(const entry of [ste,d])await wait(entry.p,()=>{const p=window.qaRoom.playback();return p.id?.includes("Diego")&&!p.paused&&p.ready>=2;});
  await ste.p.click("#stanzaNext");
  for(const entry of [ste,d])await wait(entry.p,()=>{const p=window.qaRoom.playback();return p.id?.includes("Ste")&&!p.paused&&p.ready>=2;});
  assert.deepEqual(fail,[]);
  console.log(JSON.stringify({case:"mixed-queue",contexts:2,decodedWav:real,upcoming:both[0].map(t=>t.profile),restoredSameOrder:true,activeLoadUnchanged:true,synchronizedNext:["Diego","Ste"]}));
  return;
 }
 if(narrow){
  // The GET-like room state is a POST and is intercepted before any network.
  // Retain a completed older snapshot until the newer Skip ACK was delivered.
  await d.p.goto(link);await d.p.click("#stanzaEntra");
  await wait(d.p,()=>window.MusicBoxRoom.isActive());
  await ste.p.click("#stanzaPlay");
  await wait(ste.p,()=>!window.qaRoom.playback().paused&&window.qaRoom.playback().ready>=1);
  await wait(d.p,()=>!window.qaRoom.playback().paused&&window.qaRoom.playback().ready>=1);
  const old=await ste.p.evaluate(()=>window.qaRoom.playback());
  const row=()=>[...ctxRows.values()][0];
  const full=process.env.ROOM_STALE_FULL==="1",clockCase=process.env.ROOM_STALE_CLOCK==="1";
  const ad=ste.holdNextResponse("state",{full});
  await ste.p.evaluate(()=>{window.MusicBoxRoom.refresh();});
  let stale;
  try{
   stale=await Promise.race([ad.wasSent,new Promise((_,no)=>setTimeout(()=>no(Error("stale poll not captured")),4000))]);
   const before=row().revision;
   if(full)assert.equal(stale.room.revision,before,"captured a full older snapshot before command acceptance");
   await ste.p.click("#stanzaNext");
   for(let until=Date.now()+3500;row().revision===before&&Date.now()<until;){await new Promise(r=>setTimeout(r,25));}
   assert.equal(row().revision,before+1,"authoritative next already accepted exactly once");
   const wanted="stanza-"+row().playlist[row().current_index].key.replace(/[^a-zA-Z0-9_-]/g,"_");
   assert.notEqual(wanted,old.id,"a genuine Next is used in the fixture");
   try{
    await ste.p.waitForFunction(id=>window.qaRoom.playback().id===id&&window.qaRoom.playback().ready>=1,wanted,{timeout:1450});
   }catch(_){
    const live=await ste.p.evaluate(()=>window.qaRoom.playback());
    assert.equal(live.id,wanted,"Skip ACK must apply the actual audio while an older state response is still in flight");
    throw Error("new audio not ready after Skip ACK");
   }
   const newAudio=await ste.p.evaluate(()=>window.qaRoom.playback());
   assert.equal(newAudio.loads,old.loads+1,"only one local load is allowed for one acknowledged Skip");
   // An old, very slow unchanged state can carry a server clock sampled
   // before the Skip. Its late arrival must not scrub the current song.
   if(clockCase){assert.equal(stale.unchanged,true);await new Promise(r=>setTimeout(r,6650));}
   const beforeRelease=await ste.p.evaluate(()=>window.qaRoom.playback());
   const returned=ste.p.waitForResponse(r=>r.request().url()===endpoint&&r.request().postDataJSON().action==="state",{timeout:5000});
   ad.release();
   await returned;
   await new Promise(r=>setTimeout(r,280));
   const released=await ste.p.evaluate(()=>window.qaRoom.playback());
   if(clockCase){
    const step=released.at-beforeRelease.at;
    console.log(JSON.stringify({case:"stale-server-clock",beforeSec:beforeRelease.at,afterSec:released.at,stepSec:step}));
    assert.ok(step>=-.45,"older polling clock must not jump the confirmed track backwards (step "+step+" s)");
   }
   await wait(d.p,id=>window.qaRoom.playback().id===id,wanted);
   assert.equal(released.id,wanted,"older poll may not resurrect the previous track");
   assert.equal(released.loads,newAudio.loads);
   // Lose the guest's polls; the guest must not invent a skip while away.
   d.setOffline(true);
   await d.p.evaluate(()=>{window.dispatchEvent(new Event("offline"));return window.MusicBoxRoom.refresh()});
   const guestBefore=await d.p.evaluate(()=>window.qaRoom.playback());
   const revBefore=row().revision;
   await ste.p.click("#stanzaNext");
   for(let until=Date.now()+3500;row().revision===revBefore&&Date.now()<until;){await new Promise(r=>setTimeout(r,25));}
   assert.equal(row().revision,revBefore+1);
   const next="stanza-"+row().playlist[row().current_index].key.replace(/[^a-zA-Z0-9_-]/g,"_");
   assert.notEqual(next,wanted);
   assert.equal((await d.p.evaluate(()=>window.qaRoom.playback())).id,wanted,"offline member holds its last track");
   d.setOffline(false);
   await d.p.evaluate(()=>{window.dispatchEvent(new Event("online"));return window.MusicBoxRoom.refresh()});
   await wait(d.p,id=>window.qaRoom.playback().id===id&&window.qaRoom.playback().ready>=1,next);
   const rejoined=await d.p.evaluate(()=>window.qaRoom.playback());
   assert.equal(rejoined.loads,guestBefore.loads+1,"one local load to catch up with the authority");
   assert.equal(d.sent.filter(x=>x.action==="control"&&["next","select"].includes(x.command)).length,0,"reconnection never sends local Next");
   assert.deepEqual(fail,[]);
   console.log(JSON.stringify({case:"stale-poll",contexts:2,decodedWav:real,oldPollingUnchanged:stale.unchanged===true,appliedBeforeStaleReply:true,numberOfLoadsOnAck:newAudio.loads-old.loads,stableAfterReply:true,rejoinLoads:rejoined.loads-guestBefore.loads,guestSentNext:false}));
  }finally{ad.release();}
  return;
 }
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
 if(process.env.CASE==="polish"){
  for(const entry of [ste,d]){
   await wait(entry.p,()=>document.querySelectorAll(".stanza-library-count").length===5);
   const displayed=await entry.p.locator(".stanza-library-count").allTextContents();
   assert.deepEqual(displayed,Array(5).fill("2 brani"));
   assert.match(await entry.p.locator("#stanzaFiltroTotale").textContent(),/5 librerie.*10 brani/);
   assert.equal(await entry.p.locator(".stanza-library-option img").count(),0);
   assert.equal(await entry.p.locator(".stanza-library-avatar[aria-hidden=true]").count(),5);
   const sameColors=await entry.p.evaluate(()=>[...document.querySelectorAll(".stanza-library-option")].every(option=>{
    const roster=[...document.querySelectorAll("#stanzaPersone li")].find(x=>x.lastElementChild.textContent.split(" · ")[0]===option.dataset.library);
    return roster&&getComputedStyle(roster.firstElementChild).backgroundColor===getComputedStyle(option.firstElementChild).backgroundColor;
   }));
   assert.equal(sameColors,true,"avatar colors must identify the same profile in both views");
  }
  if(mixUnderTest){
   await ste.p.evaluate(()=>window.qaRoom.setCompositeActive());
   await wait(ste.p,()=>window.qaRoom.mix().stops===1);
   const state=await ste.p.evaluate(()=>window.qaRoom.mix());
   assert.deepEqual(state,{enabled:true,probes:0,stops:1});
  }
 }
 if(process.env.CASE==="close-room"){
  const close=ste.p.locator("#stanzaTermina");
  await ste.p.setViewportSize({width:320,height:680});
  assert.equal(await ste.p.locator("#stanzaPanel .import-head").evaluate(head=>head.scrollWidth<=head.clientWidth+1),true,"closure button fits a narrow mobile header");
  assert.equal(await close.isVisible(),true,"host gets the global close action");
  assert.equal(await d.p.locator("#stanzaTermina").isVisible(),false);
  await ste.p.click("#stanzaPlay");
  await wait(t.p,()=>!window.qaRoom.playback().paused);
  ste.setOffline(true);
  await ste.p.evaluate(()=>{window.dispatchEvent(new Event("offline"));return window.MusicBoxRoom.refresh();});
  assert.equal(await t.p.evaluate(()=>window.MusicBoxRoom.hasSession()),true,"disconnect is not an exit");
  ste.setOffline(false);
  await ste.p.evaluate(()=>window.dispatchEvent(new Event("online")));
  await wait(ste.p,()=>document.querySelector("#stanzaPanel").dataset.connection==="online");
  await close.click();
  await ste.p.click("#stanzaAnnullaChiusura");
  assert.equal(ste.sent.filter(x=>x.action==="close-room").length,0,"cancel does not send anything");
  await close.click();
  await ste.p.click("#stanzaConfermaChiusura");
  await wait(ste.p,()=>!window.MusicBoxRoom.hasSession());
  await wait(t.p,()=>!window.MusicBoxRoom.hasSession()&&window.qaRoom.playback().paused);
  assert.match(await t.p.locator("#stanzaStato").textContent(),/ha chiuso la stanza/);
  await t.p.click("#stanzaClose");
  await t.p.click("#btnAscoltoCondiviso");
  assert.match(await t.p.locator("#stanzaStato").textContent(),/ha chiuso la stanza/,"notice survives reopening the panel");
  assert.equal(ste.sent.filter(x=>x.action==="close-room").length,1);
  assert.equal([...ctxRows.values()][0].playlist.length,10);
  assert.deepEqual(fail,[]);
  console.log("OK (five contexts) only confirmed host closure stops the room, not cancellation or disconnection");
  return;
 }
 if(process.env.CASE==="remember-photo"){
  const remember=t.p.locator("#stanzaRicordaFoto");
  assert.equal(await remember.isChecked(),false,"automatic sharing must be off by default");
  const fake=await t.p.evaluate(()=>{
   const c=document.createElement("canvas");c.width=72;c.height=72;
   const g=c.getContext("2d");g.fillStyle="#147d82";g.fillRect(0,0,72,72);
   return c.toDataURL("image/png").split(",")[1];
  });
  const put=()=>t.p.locator("#stanzaFileFoto").setInputFiles({name:"synthetic-profile.png",mimeType:"image/png",buffer:Buffer.from(fake,"base64")});
  const photoOn=()=>wait(ste.p,()=>document.querySelector('[data-library="Thomas"] .stanza-avatar img')?.naturalWidth>0);
  const photoOff=()=>wait(ste.p,()=>!document.querySelector('[data-library="Thomas"] .stanza-avatar img'));
  const reenter=async()=>{await t.p.goto(link);await t.p.click("#stanzaEntra");await wait(t.p,()=>window.MusicBoxRoom.isActive());};
  const leave=async()=>{await t.p.click("#stanzaEsciTop");await wait(ste.p,()=>![...document.querySelectorAll("#stanzaPersone li")].some(row=>row.lastElementChild.textContent==="Thomas"));};
  await put();await photoOn();await leave();await reenter();await photoOff();
  await remember.check();await put();await photoOn();await leave();await reenter();await photoOn();
  const another=await page("Thomas");await another.p.goto(link);await another.p.click("#stanzaEntra");
  await wait(another.p,()=>window.MusicBoxRoom.isActive());
  assert.equal(await another.p.locator("#stanzaRicordaFoto").isChecked(),false,"another device does not inherit authority by matching name");
  assert.equal(another.sent.filter(x=>x.action==="avatar").length,0);
  await leave();
  const next=await page("Emanuele");await next.p.goto(origin);await next.p.click("#btnAscoltoCondiviso");
  await next.p.click("#stanzaCrea");await wait(next.p,()=>Boolean(window.MusicBoxRoom.getInviteLink()));
  const nextLink=await next.p.evaluate(()=>window.MusicBoxRoom.getInviteLink());assert.notEqual(nextLink,link);
  const joinNext=async()=>{await t.p.goto(nextLink);await t.p.click("#stanzaEntra");await wait(t.p,()=>window.MusicBoxRoom.isActive());};
  await joinNext();
  await wait(next.p,()=>document.querySelector('[data-library="Thomas"] .stanza-avatar img')?.naturalWidth>0);
  await t.p.click("#stanzaTogliFoto");
  await wait(next.p,()=>!document.querySelector('[data-library="Thomas"] .stanza-avatar img'));
  await t.p.click("#stanzaEsciTop");
  await wait(next.p,()=>![...document.querySelectorAll("#stanzaPersone li")].some(row=>row.lastElementChild.textContent==="Thomas"));
  await joinNext();
  await wait(next.p,()=>[...document.querySelectorAll("#stanzaPersone li")].some(row=>row.lastElementChild.textContent==="Thomas"));
  assert.equal(await remember.isChecked(),false);
  assert.equal(t.sent.filter(x=>x.action==="avatar"&&x.photo).length,4,"two uploads plus reuse in the original and new rooms; no reuse after revocation");
  assert.deepEqual(fail,[]);
  console.log("OK (two rooms and separate browser contexts) photo reuse off by default, explicit opt-in, revocation and no same-name cross-device sharing");
  return;
 }
 if(process.env.CASE==="photos"){
  await ste.p.click('#stanzaScelteLibrerie input[value="Thomas"]');
  const draft=ste.p.locator('#stanzaScelteLibrerie input[value="Thomas"]');
  await draft.focus();
  const fake=await t.p.evaluate(()=>{
   const c=document.createElement("canvas");c.width=180;c.height=100;
   const g=c.getContext("2d");g.fillStyle="#147d82";g.fillRect(0,0,180,100);
   g.fillStyle="#eec259";g.beginPath();g.arc(90,50,35,0,7);g.fill();
   return c.toDataURL("image/png").split(",")[1];
  });
  assert.equal(await t.p.locator("#stanzaAggiungiFoto").isVisible(),true);
  assert.equal(await t.p.locator("#stanzaTogliFoto").isVisible(),false);
  await t.p.locator("#stanzaFileFoto").setInputFiles({name:"synthetic-profile.png",mimeType:"image/png",buffer:Buffer.from(fake,"base64")});
  try{
   for(const entry of [ste,t])await wait(entry.p,()=>{
    const img=document.querySelector('[data-library="Thomas"] .stanza-avatar img');
    return img?.complete&&[56,72].includes(img.naturalWidth)&&img.naturalHeight===img.naturalWidth;
   });
  }catch(e){
   console.error("photo diagnostics",JSON.stringify({serverAvatars:Object.keys([...ctxRows.values()][0].room_avatars||{}),
    browser:await Promise.all([ste,t].map(entry=>entry.p.evaluate(()=>({notice:window.qaRoom.lastToast,
      avatars:[...document.querySelectorAll(".stanza-avatar img")].map(x=>[x.naturalWidth,x.naturalHeight,x.complete])})))),
    requestSizes:t.sent.filter(x=>x.action==="avatar").map(x=>x.photo?.length),fail}));
   throw e;
  }
  assert.equal(await draft.isChecked(),true,"photo does not erase the host's draft");
  assert.equal(await ste.p.evaluate(()=>document.activeElement?.value),"Thomas","photo does not steal keyboard focus");
  assert.equal(await ste.p.locator('[data-library="Thomas"] small').textContent(),"2 brani");
  const entry=t.sent.find(q=>q.action==="avatar");
  assert.match(entry.photo,/^data:image\/jpeg;base64,/);assert.ok(entry.photo.length<=7200);
  assert.equal(Object.keys(entry).sort().join(","),"action,id,photo,token");
  if(process.env.ROOM_SCREENSHOT)await ste.p.screenshot({path:process.env.ROOM_SCREENSHOT+"-photos.png"});
  await t.p.click("#stanzaTogliFoto");
  await wait(ste.p,()=>!document.querySelector('[data-library="Thomas"] .stanza-avatar img'));
  assert.equal(await ste.p.locator('[data-library="Thomas"] .stanza-avatar').textContent(),"T");
  assert.deepEqual(fail,[]);
  console.log("OK (actual browser photo decode) room-only JPEG, counts and draft/focus preserved, deletion clears photo and restores initials");
  return;
 }
 if(process.env.CASE==="session-race"){
  const old=await ste.p.evaluate(()=>JSON.parse(localStorage.getItem("mb.stanza.v1")).id);
  const a=ste.holdNext("control"),poll=ste.holdNext("state");
  try{
   await ste.p.evaluate(()=>{window.MusicBoxRoom.control("next");window.MusicBoxRoom.control("previous");window.MusicBoxRoom.refresh();});
   assert.equal((await a.wasSent).command,"next");
   assert.equal((await poll.wasSent).id,old);
   await ste.p.evaluate(()=>window.MusicBoxRoom.leave());
   await ste.p.click("#stanzaCrea");
   await wait(ste.p,()=>document.getElementById("stanzaStato").textContent.includes("in attesa"));
   const pair=await ste.p.evaluate(()=>({id:JSON.parse(localStorage.getItem("mb.stanza.v1")).id,link:window.MusicBoxRoom.getInviteLink()}));
   assert.notEqual(pair.id,old);
   const newGuest=await page("Diego");
   await newGuest.p.goto(pair.link);await newGuest.p.click("#stanzaEntra");
   await wait(newGuest.p,()=>window.MusicBoxRoom.isActive());
   await wait(ste.p,()=>window.MusicBoxRoom.isActive());
   a.release();poll.release();
   await ste.p.evaluate(()=>window.MusicBoxRoom.refresh());
   await ste.p.click("#stanzaNext");
   await wait(newGuest.p,()=>document.querySelector("#stanzaActivityList").textContent.toLowerCase().includes("successiva"));
   assert.ok(ste.sent.every(x=>x.action!=="control"||x.id!==pair.id||x.command!=="previous"),"stale previous crossed room boundary");
   assert.deepEqual(fail,[]);
   console.log("OK (two rooms in same tab) late poll cannot block rejoin, queued old command cannot affect the new room");
   return;
  }finally{a.release();poll.release();}
 }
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
 if(process.env.CASE==="polish"){
  // A new filter still containing the current track must not reload, rewind
  // or pause either the creator or the listener, even while Smart Mix is on.
  const playing=await Promise.all([ste,t].map(entry=>entry.p.evaluate(()=>window.qaRoom.playback())));
  await ste.p.click('#stanzaScelteLibrerie input[value="Ste"]');
  await wait(ste.p,()=>document.getElementById("stanzaFiltroModifiche").textContent.includes("non ancora applicata"));
  assert.match(await ste.p.locator("#stanzaFiltroStato").textContent(),/Solo Emanuele/);
  await ste.p.click("#stanzaApplicaLibrerie");
  await wait(t.p,()=>document.getElementById("stanzaFiltroStato").textContent.includes("Ste, Emanuele"));
  assert.match(await t.p.locator("#stanzaFiltroTotale").textContent(),/2 librerie.*4 brani/);
  for(const [i,entry] of [ste,t].entries()){
   const after=await entry.p.evaluate(()=>window.qaRoom.playback());
   assert.equal(after.id,playing[i].id);assert.equal(after.loads,playing[i].loads);assert.equal(after.paused,false);
   assert.ok(after.at>=playing[i].at-.12,JSON.stringify({before:playing[i],after}));
  }
  await ste.p.click('#stanzaScelteLibrerie input[value="Ste"]');await ste.p.click("#stanzaApplicaLibrerie");
  await wait(t.p,()=>document.getElementById("stanzaFiltroStato").textContent.includes("Solo Emanuele"));
 }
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
 if(mixUnderTest){
  for(const entry of [ste,d,t,da,e]){
   const state=await entry.p.evaluate(()=>window.qaRoom.mix());
   assert.equal(state.enabled,true);assert.equal(state.probes,0);
  }
  console.log("OK (actual Smart Mix engine) no private next candidate/overlap during a room; previous composite stopped; preference unchanged");
 }
 assert.deepEqual(fail,[]);
 console.log("OK (five contexts; "+(real?"actual HTML audio tones":"deterministic audio clock")+") deep/paste invite, response-loss retry, reload/rejoin, five profiles, private host selector, play/pause/seek/next, device-clock skew, interruption recovery, touch/desktop layout, reduced motion");
})().catch(err=>{console.error(err);process.exitCode=1;}).finally(async()=>{for(const r of users)await r.ctx.close();await browser?.close();server?.close()});
