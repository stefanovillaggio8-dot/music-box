"use strict";
const assert=require("node:assert/strict"),test=require("node:test");
const fs=require("node:fs"),path=require("node:path"),vm=require("node:vm");
const read=f=>fs.readFileSync(path.join(__dirname,"..",f),"utf8");
const {stripTypeScriptTypes}=require("node:module");
const {createHash}=require("node:crypto");
const app=read("app.js"),stanza=read("stanza.js");
const edgeSource=stripTypeScriptTypes(read("supabase/functions/musicbox-listen-together/index.ts"));
const id="00000000-0000-4000-8000-000000000022";
const hostToken="1".repeat(64),guestToken="2".repeat(64);
const digest=t=>createHash("sha256").update(id+":"+t).digest("hex");
const track={key:"Ste:songs/track-1.mp3",title:"Fixture",profile:"Ste",file:"songs/track-1.mp3"};
const audioId="stanza-Ste_songs_track-1_mp3";
function extract(src,start,end){
 const i=src.indexOf(start),j=src.indexOf(end,i);
 assert.ok(i>=0&&j>i,[start,end].join(" to "));
 return src.slice(i,j);
}
function sharedRoom(){
 const now=Date.now();
 const db={id,host_profile:"Ste",guest_profile:"Diego",host_hash:digest(hostToken),
  guest_hash:digest(guestToken),host_tracks:[track],guest_tracks:[],playlist:[track],activity:[],
  library_profiles:null,revision:7,current_index:0,playing:false,offset_seconds:39.25,started_at:null,
  expires_at:new Date(now+7200000).toISOString()};
 let edge;
 new Function("Deno","fetch",edgeSource)({env:{get:k=>k==="SUPABASE_URL"?"http://stub.invalid":"local-test"},serve:fn=>edge=fn},
  async (url,opt)=>{
   const u=new URL(url);
   assert.equal(u.origin,"http://stub.invalid");
   assert.equal(u.searchParams.get("id"),"eq."+id);
   if(opt.method==="GET")return Response.json([db]);
   assert.equal(opt.method,"PATCH");
   if(u.searchParams.get("revision")!=="eq."+db.revision)return Response.json([]);
   Object.assign(db,JSON.parse(opt.body));return Response.json([db]);
  });
 return {db,post:(url,opt)=>edge(new Request(url,opt)),
  state:async token=>{
   const res=await edge(new Request("http://stub.invalid/edge",{method:"POST",body:JSON.stringify({action:"state",id,token})}));
   assert.ok(res.ok);return (await res.json()).room;
  }};
}
async function client(cloud,{profile="Ste",held=false,outOfSource=false,solo=false}={}){
 const token=profile==="Ste"?hostToken:guestToken;
 const state=await cloud.state(token),events=[];
 const doc={hidden:true,readyState:"loading",addEventListener(){},getElementById(){return null;}};
 const media=new EventTarget();
 Object.assign(media,{src:outOfSource?"":"/songs/track-1.mp3",currentTime:39.25,paused:true,readyState:2,seekable:{length:1},
  pause(){this.paused=true;this.dispatchEvent(new Event("pause"));},
  play(){this.paused=false;this.dispatchEvent(new Event("play"));return Promise.resolve(true);}});
 const mediaSession={handlers:{},setActionHandler(type,fn){this.handlers[type]=fn;}};
 const win=new EventTarget();
 const tracks=[]; const bridge={profile:()=>profile,currentId:()=>audioId,
  audio:()=>media,allTracks:()=>tracks,urlForFile:f=>"/"+f,
  setRoomPlaybackIntent(){},refreshQueue(){},toast(msg){events.push({toast:msg});},playCurrent:()=>media.play()};
 Object.assign(win,{MusicBoxBridge:bridge});
 const context=vm.createContext({window:win,document:doc,navigator:{mediaSession},media,performance,
  setTimeout,clearTimeout,AbortController,DOMException,URL,console,events,
  fetch:(url,opt)=>{
   const body=JSON.parse(opt.body);
   if(body.action==="control")events.push(body.command);
   return cloud.post(url,opt);
  },MediaMetadata:class{constructor(props){Object.assign(this,props);}}});
 const injection='globalThis.roomTest={seed:(s,c,held)=>{room=s;creds=c;attachAudio();return held?beginRoomPlayback():()=>{};}};\n';
 vm.runInContext(stanza.replace("window.MusicBoxRoom={",injection+"window.MusicBoxRoom={"),context);
 const release=solo?()=>{}:context.roomTest.seed(state,{id,token,role:profile==="Ste"?"host":"guest",profile},held);
 const entry=extract(app,"  function _comandoMusicaEsterno(","  function setSvgVisible(");
 const localPlay=extract(app,"  function _riproduciVolontaria(","  // A new playback session");
 const roomIntercept=extract(app,"      if (window.MusicBoxRoom?.interceptTrack?.(id)) return;","      try { audio?._mbInitialSeekCleanup?.(); }");
 const install=extract(app,'  let _mediaSessionActionMode=""','  function totalDuration()');
 vm.runInContext(`
  let audio=media,currentId='stanza-Ste_songs_track-1_mp3',_pausaEsplicita=true,_vuoleSuonare=false;
  let _remoteIosPlayGeneration=0,_ultimoScorrimento=0,_ultimaPosizioneSchermo=0;
  let _silenziDiFila=0,_timerRiprove=null,_timerAiuto=null,_ripresaAvvio=null;
  const APP_NAME="Fixture",_audioRecapPerSistema=()=>null,current=()=>({title:'Fixture',artist:'Fixture'});
  const _configuraSessioneAudio=()=>{},_copertinaPerSchermo=()=>null;
  const _titoloPerSchermo=v=>v,_titoloOriginalePerSchermo=()=>null,_artistaOriginalePerSchermo=()=>null;
  const _aggiornaPosizioneSchermo=()=>{},_notificaStatoNativo=()=>{},setPlaybackState=()=>{},syncPlayUI=()=>{};
  const _usaControlliNativiIos=()=>true,_mantieniCronometroRipresa=()=>{},_riprovaPlayEsternoIos=()=>{},
   _riattivaUscitaIos=()=>{},_segnaIntenzioneSono=()=>{},_pausaSalvata=()=>({time:0}),
   _preparaRipresaAudio=()=>false;
  const doPlay=()=>{events.push("local");return window.MusicBoxRoom?.isActive()&&!window.MusicBoxRoom.shouldPlay()?
   Promise.resolve(false):media.play()};
  const playById=(id,autoplay,at)=>{`+roomIntercept+`events.push("rebuild "+at)};
  `+localPlay+entry+install+"\nupdateMediaSession();",context);
 return {media,events,release,room:win.MusicBoxRoom,handler:mediaSession.handlers.play};
}
async function until(fn,message){
 const end=Date.now()+350;
 while(!fn()&&Date.now()<end)await new Promise(r=>setTimeout(r,5));
 assert.ok(fn(),message);
}
test("a system Play while rendering a room resumes both listeners at the paused position",async()=>{
 const net=sharedRoom(),host=await client(net,{held:true}),friend=await client(net,{profile:"Diego"});
 try{
  assert.equal(host.room.isApplying(),true);
  await host.handler();
  await until(()=>net.db.playing,"lock-screen Play must be a shared command, not a local blocked attempt");
  await friend.room.refresh();await until(()=>!friend.media.paused,"the friend actually resumes");
  assert.deepEqual(host.events,["play"]);
  assert.equal(net.db.offset_seconds,39.25);
  assert.equal(net.db.current_index,0);
 }finally{host.release();}
});
test("a system Play cannot turn into Select at the beginning when a local decoder has no source",async()=>{
 const net=sharedRoom(),host=await client(net,{outOfSource:true});
 await host.handler();
 await until(()=>net.db.playing,"the room resumes despite the local decoder problem");
 assert.deepEqual(host.events,["play"]);
 assert.equal(net.db.offset_seconds,39.25);
 assert.equal(net.db.current_index,0);
});
test("system Play still uses the private player when outside the room",async()=>{
 const net=sharedRoom(),player=await client(net,{solo:true});
 assert.equal(await player.handler(),true);
 assert.deepEqual(player.events,["local"]);
 assert.equal(net.db.playing,false);
});
