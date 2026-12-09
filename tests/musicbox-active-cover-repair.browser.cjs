"use strict";
// Real browser CSS/MediaSession behavior with the checked-in rendering and
// repair paths. Local synthetic host deliberately serves the known missing
// artwork as 404; no user's library, audio, or browser data is accessed.
const assert=require("node:assert/strict"),fs=require("node:fs"),vm=require("node:vm"),http=require("node:http");
const pw=require(process.env.MUSICBOX_PLAYWRIGHT||"playwright");
const app=fs.readFileSync(process.env.ROOM_APP||"app.js","utf8");
const css=fs.readFileSync("style.css","utf8");
const missing="/copertine/senza-armi-farfalla.jpg";
const originalCover="https://cdn-images.dzcdn.net/images/cover/934c095a4eac15086cb3198e44f763f9/500x500-000000-80-0-0.jpg";
function span(from,to){
 const i=app.indexOf(from),j=app.indexOf(to,i);assert.ok(i>=0&&j>i,[from,to]);return app.slice(i,j);
}
const catalogue=vm.runInNewContext(span("const BUILTIN = [","];")+" ];BUILTIN");
const target=catalogue.find(r=>r.cover===missing.slice(1));
const knownMissing="/copertine/un-uomo.jpg",knownTarget=catalogue.find(r=>r.cover===knownMissing.slice(1));
const lateMissing="/copertine/kopi-luwak.jpg",lateTarget=catalogue.find(r=>r.cover===lateMissing.slice(1));
assert.equal(target.title,"Senza armi");
assert.equal(knownTarget.title,"UN UOMO SOLO PUÒ CAMBIARE IL MONDO");
assert.ok(Object.values(JSON.parse(fs.readFileSync("covers.json","utf8"))).some(c=>c.cover===originalCover));
const visibleSource=span("  function setArt(","  function updateLyricsButton()");
const repairSource=span("  const _copertineLocaliSulWeb = new Map();","  function _copertinaTentataDiRecente(");
const mediaSource=span("let _copertinaSchermoUrl =","  /* Dov'e' la canzone nella barra");
const metadataSource=span('  let _mediaSessionActionMode=""','  function totalDuration()');
const pic=Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aLuoAAAAASUVORK5CYII=","base64");
let browser,gets=0,heads=0,lateHead;
const server=http.createServer((req,res)=>{
 if([missing,knownMissing,lateMissing].includes(req.url)){
  if(req.method==="HEAD")heads++;else gets++;
  const reply=()=>res.writeHead(404,{"Content-Type":"text/plain","Cache-Control":"no-store"}).end();
  if(req.url===lateMissing&&req.method==="HEAD"&&lateHead){lateHead(reply);return;}
  reply();return;
 }
 if(req.url==="/icon-512.png"||req.url==="/user-cover.png"){
  res.writeHead(200,{"Content-Type":"image/png"}).end(pic);return;
 }
 if(req.url==="/style.css"){res.writeHead(200,{"Content-Type":"text/css"}).end(css);return;}
 if(req.url!=="/"){res.writeHead(404).end();return;}
 res.writeHead(200,{"Content-Type":"text/html; charset=utf-8"}).end(`<!doctype html>
 <link rel="stylesheet" href="/style.css"><div id="playerArt" class="player-art"></div>
 <div id="hudArt" class="hud-art"></div><span id="playerTitle"></span><span id="hudTitle"></span>
 <span id="hudSub"></span><script>
 const MAP=${JSON.stringify({normal:{name:target.title,artist:target.artist,file:target.file,cover:target.cover},
  known:{name:knownTarget.title,artist:knownTarget.artist,file:knownTarget.file,cover:knownTarget.cover},
  late:{name:lateTarget.title,artist:lateTarget.artist,file:lateTarget.file,cover:lateTarget.cover},originalCover})};
 const $=id=>document.getElementById(id);
 // Observe the browser's real MediaSession implementation.
 const session=navigator.mediaSession,set=session.setActionHandler.bind(session);
 let registrations=0,knownCover="",renders=0,searchRuns=0;
 session.setActionHandler=(act,fn)=>{set(act,fn);registrations++;};
 const _ricercaCopertineTentate=new Map(),APP_NAME="Music Box",audio={paused:true,ended:false};
 const current=()=>tracks.find(t=>t.id===currentId);
 const _titoloPerSchermo=v=>v,_titoloOriginalePerSchermo=()=>null,_artistaOriginalePerSchermo=()=>null;
 let recapAudio=null,_recapAudioTrack=null,savedRecapMetadata=null;
 const _audioRecapPerSistema=()=>recapAudio,_configuraSessioneAudio=()=>{},_aggiornaPosizioneSchermo=()=>{},_notificaStatoNativo=()=>{},setPlaybackState=()=>{};
 const _programmaRicercaCopertine=()=>searchRuns++,coverInfo=()=>knownCover?{cover:knownCover}:null;
 const render=()=>renders++,currentLyrics=()=>null,updateLyricsButton=()=>{};
 let tracks=[],currentId="",_ultimaPosizioneSchermo=0;
 ${visibleSource}
 ${mediaSource}
 ${metadataSource}
 ${repairSource.replace("location.hostname","publisherHostname")}
 const publisherHostname="stefanovillaggio8-dot.github.io";
 function view(){
   const img=el=>getComputedStyle($(el)).backgroundImage;
   return {art:img("playerArt"),hud:img("hudArt"),artwork:session.metadata?.artwork?.[0]?.src||"",
     id:currentId,reg:registrations,renders,searchRuns};
 }
 window.coverTest={view,known:()=>{knownCover=MAP.originalCover;},
   select:(opt={})=>{currentId="tracks-"+String(opt.id||"fixture");
     const pick=opt.late?MAP.late:opt.known?MAP.known:MAP.normal;
     tracks=[{id:currentId,title:pick.name,artist:pick.artist,file:pick.file,cover:opt.userCover?"/user-cover.png":pick.cover,
       builtin:true,userCover:!!opt.userCover,gradient:"linear-gradient(145deg,#136824,#482974)"}];
     _segnaRigaAttiva();updateMediaSession();return view();},
   repair:async()=>{await _riparaCopertineNonPubblicate();return view();},
   recap:()=>{recapAudio={paused:false,ended:false};_recapAudioTrack={id:"test-recap",title:"Recap",cover:"/user-cover.png"};
    updateMediaSession();savedRecapMetadata=session.metadata;},
   recapUnchanged:()=>session.metadata===savedRecapMetadata,
   endRecap:()=>{recapAudio=null;updateMediaSession();}};
 </script>`);
});
(async()=>{
 await new Promise(resolve=>server.listen(0,"127.0.0.1",resolve));
 const origin="http://127.0.0.1:"+server.address().port+"/";
 browser=process.env.CHROMIUM_BIN?await pw.chromium.launch({executablePath:process.env.CHROMIUM_BIN,headless:true,args:["--no-sandbox"]}):await pw.webkit.launch({headless:true});
 const ctx=await browser.newContext({viewport:{width:390,height:844},hasTouch:true});
 await ctx.route("**/*",route=>{
   const url=route.request().url();
   if(url.startsWith(origin))return route.continue();
   if(url===originalCover)return route.fulfill({status:200,body:pic,contentType:"image/png"});
   return route.abort();
 });
 const p=await ctx.newPage();await p.goto(origin);
 await p.waitForFunction(()=>!!window.coverTest);
 const requested=p.waitForResponse(res=>res.url()===origin.slice(0,-1)+missing&&res.status()===404);
 const before=await p.evaluate(()=>window.coverTest.select());
 await requested;
 const after=await p.evaluate(()=>window.coverTest.repair());
 await p.evaluate(()=>{window.coverTest.select({id:"verified",known:true});window.coverTest.known();});
 const known=await p.evaluate(()=>window.coverTest.repair());
 const priorHeads=heads;
 const localInit=await p.evaluate(()=>window.coverTest.select({id:"user",userCover:true}));
 const localAfter=await p.evaluate(()=>window.coverTest.repair());
 const personalCoverUnchanged=localInit.art===localAfter.art&&localInit.artwork===localAfter.artwork&&heads===priorHeads;
 await p.evaluate(()=>{window.coverTest.select({id:"cover-while-recap"});window.coverTest.recap();});
 await p.evaluate(()=>window.coverTest.repair());
 const recapMetadataUnchanged=await p.evaluate(()=>{const same=window.coverTest.recapUnchanged();window.coverTest.endRecap();return same;});
 const headArrived=new Promise(resolve=>lateHead=resolve);
 const oldRepair=p.evaluate(()=>{window.coverTest.select({id:"old",late:true});return window.coverTest.repair();});
 const sendLate404=await headArrived;
 const latest=await p.evaluate(()=>window.coverTest.select({id:"switched",userCover:true}));
 sendLate404();
 const afterLate=await oldRepair;
 const retainedTrackArt=afterLate.id===latest.id&&afterLate.art===latest.art&&
   afterLate.hud===latest.hud&&afterLate.artwork===latest.artwork;
 const observed={
   gets,heads,
   immediatePlayerGradient:/linear-gradient\(/.test(before.art),
   immediateHudGradient:/linear-gradient\(/.test(before.hud),
   noBrokenPlayerAfterRepair:!after.art.includes(missing)&&!after.hud.includes(missing),
   lockScreenShowsAppIcon:after.artwork.endsWith("/icon-512.png"),
   usesAlreadyKnownArt:known.art.includes(originalCover)&&known.hud.includes(originalCover)&&known.artwork===originalCover,
   noHandlerReRegistration:before.reg===after.reg&&before.reg===known.reg,
   personalCoverUnchanged,recapMetadataUnchanged,retainedTrackArt
 };
 console.log(JSON.stringify({browser:process.env.CHROMIUM_BIN?"Chromium":"WebKit",physicalDevice:false,...observed}));
 assert.ok(gets>0&&heads>0,"reproduced both actual 404 image and HEAD");
 assert.deepEqual(observed,{gets,heads,immediatePlayerGradient:true,immediateHudGradient:true,noBrokenPlayerAfterRepair:true,
  lockScreenShowsAppIcon:true,usesAlreadyKnownArt:true,noHandlerReRegistration:true,personalCoverUnchanged:true,
  recapMetadataUnchanged:true,retainedTrackArt:true});
})().catch(err=>{console.error(err);process.exitCode=1;}).finally(async()=>{await browser?.close();server.close();});
