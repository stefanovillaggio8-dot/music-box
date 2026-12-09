"use strict";
// Two local browser sessions, a real HTMLAudioElement on each, actual checked-in
// app handler and room transport, actual Edge handler and in-memory records.
// CDP/Playwright cannot press an iPhone lock-screen button: dispatch its
// registered native callback and simulate page visibility without a device.
const assert=require("node:assert/strict");
const fs=require("node:fs");
const http=require("node:http");
const {stripTypeScriptTypes}=require("node:module");
const {webkit,chromium}=require(process.env.MUSICBOX_PLAYWRIGHT||"playwright");
const read=f=>fs.readFileSync(f,"utf8");
const app=read("app.js"),stanza=read("stanza.js");
const get=(a,b)=>{const s=app.indexOf(a),e=app.indexOf(b,s);assert.ok(s>=0&&e>s);return app.slice(s,e);};
const controls=get("  function _comandoMusicaEsterno(","  function setSvgVisible(")
 +get("  let _mediaSessionActionMode=","  function totalDuration()");
let endpoint="https://adnteitlhopehllutlua.supabase.co/functions/v1/musicbox-listen-together";
const canonicalEndpoint=endpoint,latencyProbe=process.env.ROOM_PAUSE_LATENCY==="1",fastProbe=process.env.ROOM_FAST_RELEASE==="1";
const requests=[];let rejectState=false;
const edgeServer=http.createServer(async(req,res)=>{
 try{
  const chunks=[];for await(const chunk of req)chunks.push(chunk);
  const bytes=Buffer.concat(chunks).toString("utf8");
  const parsed=bytes?JSON.parse(bytes):null;
  requests.push({method:req.method,action:parsed?.action,contentType:req.headers["content-type"]});
  if(rejectState&&parsed?.action==="state"){
   requests.at(-1).throttled=true;
   res.writeHead(429,{"content-type":"application/json","access-control-allow-origin":"*"}).end('{"ok":false,"error":"QA rate limit"}');
   return;
  }
  const reply=await edge(new Request(endpoint,{method:req.method,headers:req.headers,body:bytes||undefined}));
  res.writeHead(reply.status,Object.fromEntries(reply.headers)).end(await reply.text());
 }catch(e){res.writeHead(500).end(String(e));}
});
let edge;
const rows=new Map();
new Function("Deno","fetch",stripTypeScriptTypes(read("supabase/functions/musicbox-listen-together/index.ts")))({
 env:{get:k=>k==="SUPABASE_URL"?"http://stub.invalid":"local-test"},serve:fn=>edge=fn
},async(u,p)=>{
 const url=new URL(u),id=url.searchParams.get("id")?.slice(3);
 assert.equal(url.origin,"http://stub.invalid");
 if(p.method==="POST"){const row=JSON.parse(p.body);rows.set(row.id,{participants:[],library_profiles:null,
  revision:1,expires_at:new Date(Date.now()+43200000).toISOString(),...row});return Response.json([row]);}
 const row=rows.get(id);
 if(p.method==="GET")return Response.json(row?[row]:[]);
 assert.equal(p.method,"PATCH");
 if(!row||url.searchParams.get("revision")!=="eq."+row.revision)return Response.json([]);
 Object.assign(row,JSON.parse(p.body));return Response.json([row]);
});
const wav=Buffer.alloc(44+2*22050*35);
wav.write("RIFF",0);wav.writeUInt32LE(wav.length-8,4);wav.write("WAVEfmt ",8);wav.writeUInt32LE(16,16);
wav.writeUInt16LE(1,20);wav.writeUInt16LE(1,22);wav.writeUInt32LE(22050,24);wav.writeUInt32LE(44100,28);
wav.writeUInt16LE(2,32);wav.writeUInt16LE(16,34);wav.write("data",36);wav.writeUInt32LE(wav.length-44,40);
for(let i=0;i<22050*35;i++)wav.writeInt16LE(Math.floor(1600*Math.sin(i*Math.PI*2*261.63/22050)),44+2*i);
const html=read("index.html");
const room=html.slice(html.indexOf('<div class="import-overlay" id="stanzaPanel"'),html.indexOf('<script src="fuoco.js'));
assert.ok(room.includes("stanzaCrea"));
const server=http.createServer((req,res)=>{
 if(req.url.startsWith("/songs/")){
  let start=0,end=wav.length-1;
  const m=/^bytes=(\d+)-(\d*)$/.exec(req.headers.range||"");
  if(m){start=+m[1];end=Math.min(m[2]?+m[2]:end,end);}
  res.writeHead(m?206:200,{"Content-Type":"audio/wav","Accept-Ranges":"bytes","Content-Length":end-start+1,
   ...(m?{"Content-Range":`bytes ${start}-${end}/${wav.length}`}:{})});
  res.end(wav.subarray(start,end+1));return;
 }
 if(req.url==="/stanza.js"||req.url==="/controls.js"){
  res.writeHead(200,{"Content-Type":"application/javascript"});
  res.end(req.url==="/stanza.js"?stanza.replace(canonicalEndpoint,endpoint):`
   let currentId='fixture',audio=window.pauseTest.audio,_ultimaPosizioneSchermo=0;
   const APP_NAME="Fixture",_audioRecapPerSistema=()=>null,current=()=>({title:'Fixture',artist:'Fixture'});
   const _configuraSessioneAudio=()=>{},_copertinaPerSchermo=()=>null;
   const _titoloPerSchermo=v=>v,_titoloOriginalePerSchermo=()=>null,_artistaOriginalePerSchermo=()=>null;
   const _aggiornaPosizioneSchermo=()=>{},_notificaStatoNativo=()=>{},setPlaybackState=()=>{};
   `+controls+"\nupdateMediaSession();");return;
 }
 if(req.url!=="/"){res.writeHead(404).end();return;}
 res.writeHead(200,{"Content-Type":"text/html; charset=utf-8"});
 res.end("<!doctype html><meta name='viewport' content='width=device-width,initial-scale=1'><body>"
  +["btnAscoltoCondiviso","btnNext","btnPrev","btnShuffle","btnCasuale","btnPlay"].map(x=>'<button id="'+x+'">'+x+'</button>').join("")
  +room+"<script src='/stanza.js'></script><script src='/controls.js'></script></body>");
});
let browser;
(async()=>{
 await new Promise(resolve=>server.listen(0,"127.0.0.1",resolve));
 const origin="http://127.0.0.1:"+server.address().port+"/";
 if(latencyProbe){
  await new Promise(resolve=>edgeServer.listen(0,"127.0.0.1",resolve));
  endpoint="http://127.0.0.1:"+edgeServer.address().port+"/musicbox-listen-together";
 }
 browser=process.env.CHROMIUM_BIN?await chromium.launch({executablePath:process.env.CHROMIUM_BIN,headless:true,args:["--no-sandbox"]}):await webkit.launch({headless:true});
 const errors=[];
 async function page(profile,n){
  const ctx=await browser.newContext({viewport:{width:390,height:844},isMobile:true,hasTouch:true});
  await ctx.route("**/*",async route=>{
   const req=route.request(),url=req.url();
   if(url.startsWith(origin)){await route.continue();return;}
   if(url!==endpoint){await route.abort();return;}
   if(latencyProbe){await route.continue();return;}
   const result=await edge(new Request(url,{method:req.method(),headers:req.headers(),body:req.postData()||undefined}));
   await route.fulfill({status:result.status,headers:Object.fromEntries(result.headers),body:await result.text()});
  });
  const p=await ctx.newPage();p.on("pageerror",e=>errors.push(String(e)));
  await p.addInitScript(({profile,n})=>{
   const handlers={},calls=[];let statePolls=0;
   // Preserve the browser's real handler registration, while capturing the
   // callback we can't invoke through the OS on this test machine.
   const session=navigator.mediaSession,set=session.setActionHandler.bind(session);
   session.setActionHandler=(name,cb)=>{set(name,cb);handlers[name]=cb;};
   const media=new Audio();
   media.muted=true;
   const realFetch=window.fetch.bind(window);
   window.fetch=(url,opt)=>{
    if(url.endsWith("musicbox-listen-together")&&opt?.body){
     const body=JSON.parse(opt.body);
     if(body.action==="state")statePolls++;
     if(body.command==="pause"){
      calls.push({keepalive:opt.keepalive,paused:media.paused,hidden:document.hidden});
     }
    }
    return realFetch(url,opt);
   };
   const tracks=[{id:"track-"+n,file:"songs/track-"+n+".mp3",url:"/songs/track-"+n+".mp3",profile,title:"Fixture"}];
   let current=null;
   let fakeHidden=false;
   window.pauseTest={audio:media,handlers,calls,statePolls:()=>statePolls,
    hide(){fakeHidden=true;Object.defineProperty(document,"hidden",{get:()=>fakeHidden});},
    show(){fakeHidden=false;}};
   window.MusicBoxBridge={
    profile:()=>profile,roomLibrary:()=>tracks.filter(t=>!t.id.startsWith("stanza-")),allTracks:()=>tracks,
    currentId:()=>current,audio:()=>media,play:async (id,playing,seconds)=>{
     current=id;media.src=tracks.find(t=>t.id===id).url;
     await new Promise((ok,no)=>{
      const timeout=setTimeout(()=>no(Error("no decoded media")),5000);
      media.addEventListener("loadedmetadata",()=>{clearTimeout(timeout);ok();},{once:true});
     });
     media.currentTime=seconds;if(playing)await media.play();
    },
    playCurrent:()=>media.play(),urlForFile:f=>"/"+f,toast(){},refreshQueue(){}
   };
  },{profile,n});
  return p;
 }
 const [host,friend]=await Promise.all([page("Ste",1),page("Diego",2)]);
 await host.goto(origin);await host.locator("#btnAscoltoCondiviso").click();await host.locator("#stanzaCrea").click();
 await host.waitForFunction(()=>window.MusicBoxRoom.getInviteLink());
 await friend.goto(await host.evaluate(()=>window.MusicBoxRoom.getInviteLink()));
 await friend.locator("#stanzaEntra").click();
 await friend.waitForFunction(()=>window.MusicBoxRoom.isActive());
 await host.waitForFunction(()=>window.MusicBoxRoom.isActive());
 await host.locator("#stanzaPlay").click();
 await Promise.all([host,friend].map(p=>p.waitForFunction(()=>{const a=window.pauseTest.audio;return !a.paused&&a.readyState>=2&&a.currentTime>.18;})));
 await friend.evaluate(()=>window.pauseTest.hide());
 if(latencyProbe){
  // Worst phase: send Pause just after the receiver has asked for state.
  const prev=await friend.evaluate(()=>window.pauseTest.statePolls());
  await friend.waitForFunction(previous=>window.pauseTest.statePolls()>previous,prev,{timeout:3200});
 }
 const before=Date.now();
 const from=await host.evaluate(()=>{
  window.pauseTest.hide();
  window.pauseTest.handlers.pause(); // no explicit refresh or button click
  return {call:window.pauseTest.calls[0],paused:window.pauseTest.audio.paused};
 });
 assert.deepEqual(from,{call:{keepalive:true,paused:false,hidden:true},paused:true});
 await friend.waitForFunction(()=>document.hidden&&window.pauseTest.audio.paused,undefined,{timeout:5500});
 assert.equal([...rows.values()][0].playing,false);
 assert.equal([...rows.values()][0].activity.filter(t=>t.action==="pause").length,1);
 const delay=Date.now()-before,afterPause=await friend.evaluate(()=>window.pauseTest.statePolls());
 await new Promise(resolve=>setTimeout(resolve,2200));
 assert.equal(await friend.evaluate(()=>window.pauseTest.statePolls()),afterPause,"a hidden paused player stops poll traffic");
 assert.deepEqual(errors,[]);
 if(latencyProbe){
  const states=requests.filter(r=>r.method==="POST"&&r.action==="state");
  const data={receiverPausedInMillis:delay,stateRequests:states.length,options:requests.filter(r=>r.method==="OPTIONS").length,
   usableSimpleState:states.length>0&&states.every(r=>r.contentType.startsWith("text/plain"))};
  console.log(JSON.stringify(data));
  if(fastProbe){
   const pausedOffset=[...rows.values()][0].offset_seconds;
   await friend.evaluate(()=>window.pauseTest.show());
   const last=await friend.evaluate(()=>window.pauseTest.statePolls());
   await friend.waitForFunction(count=>window.pauseTest.statePolls()>count,last,{timeout:3500});
   const beforeResume=Date.now();
   await host.evaluate(()=>window.pauseTest.handlers.play());
   await friend.waitForFunction(()=>!window.pauseTest.audio.paused,undefined,{timeout:4000});
   const resumeDelay=Date.now()-beforeResume, active=[...rows.values()][0];
   assert.ok(active.playing&&active.offset_seconds===pausedOffset,"resume must keep the exact local room anchor");
   const commands=requests.filter(r=>r.method==="POST"&&r.action==="control");
   console.log(JSON.stringify({pauseMs:delay,resumeMs:resumeDelay,pausedOffset,controlType:commands.at(-1)?.contentType}));
   assert.ok(delay<1120,"phase-aligned Pause latency target missed: "+delay+" ms");
   assert.ok(resumeDelay<1120,"phase-aligned Resume latency target missed: "+resumeDelay+" ms");
   assert.ok(commands.at(-1)?.contentType.startsWith("text/plain"),"system Play must use a simple POST");
   if(process.env.ROOM_THROTTLE_PROBE==="1"){
    rejectState=true;
    const until=Date.now()+2300;
    while(requests.filter(r=>r.throttled).length<2&&Date.now()<until)
     await new Promise(resolve=>setTimeout(resolve,25));
    assert.equal(requests.filter(r=>r.throttled).length,2,"both listeners must encounter the rate limit once");
    await new Promise(resolve=>setTimeout(resolve,2250));
    assert.equal(requests.filter(r=>r.throttled).length,2,"neither listener may immediately retry throttled polling");
    console.log(JSON.stringify({retainedBackoff:true,throttledListeners:2}));
   }
  }
  if(process.env.ROOM_MEASURE_ONLY!=="1"){
   assert.ok(delay<1590,"just-missed-poll pause must arrive under 1590 ms on loopback; got "+delay);
   assert.ok(data.usableSimpleState,"state polls must be a CORS-simple POST");
  }
 }
 console.log(JSON.stringify({browser:process.env.CHROMIUM_BIN?"Chromium":"WebKit",clients:2,decodedWav:true,hiddenSender:true,hiddenReceiver:true,
   receiverPausedInMillis:delay,noHiddenPausedPolling:true,physicalDevice:false}));
})().catch(err=>{console.error(err);process.exitCode=1;}).finally(async()=>{await browser?.close();server.close();edgeServer.close();});
