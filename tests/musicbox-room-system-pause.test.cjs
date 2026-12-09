"use strict";
const assert=require("node:assert/strict");
const test=require("node:test");
const fs=require("node:fs");
const path=require("node:path");
const vm=require("node:vm");
const {createHash}=require("node:crypto");
const {stripTypeScriptTypes}=require("node:module");
const read=file=>fs.readFileSync(path.join(__dirname,"..",file),"utf8");
const app=read("app.js"),stanza=read("stanza.js");
const edgeSource=stripTypeScriptTypes(read("supabase/functions/musicbox-listen-together/index.ts"));
const id="00000000-0000-4000-8000-000000000001";
const hostToken="1".repeat(64),guestToken="2".repeat(64);
const digest=t=>createHash("sha256").update(id+":"+t).digest("hex");
const track={key:"Ste:songs/track-1.mp3",title:"Fixture",profile:"Ste",file:"songs/track-1.mp3"};
const audioId="stanza-Ste_songs_track-1_mp3";
function extract(src,start,end){
 const i=src.indexOf(start),j=src.indexOf(end,i);
 assert.ok(i>=0&&j>i,[start,end].join(" to "));
 return src.slice(i,j);
}
function server(){
 const now=Date.now();
 const db={id,host_profile:"Ste",guest_profile:"Diego",host_hash:digest(hostToken),
  guest_hash:digest(guestToken),host_tracks:[track],guest_tracks:[],playlist:[track],activity:[],
  library_profiles:null,revision:7,current_index:0,playing:true,offset_seconds:12,
  started_at:new Date(now).toISOString(),expires_at:new Date(now+7200000).toISOString()};
 let edge,conflict=false;
 new Function("Deno","fetch",edgeSource)({env:{get:k=>k==="SUPABASE_URL"?"http://stub.invalid":"local-test"},serve:fn=>edge=fn},
  async (url,opt)=>{
   const u=new URL(url);
   assert.equal(u.origin,"http://stub.invalid");
   assert.equal(u.searchParams.get("id"),"eq."+id);
   if(opt.method==="GET")return Response.json([db]);
   assert.equal(opt.method,"PATCH");
   if(conflict){conflict=false;db.revision++;return Response.json([]);}
   if(u.searchParams.get("revision")!=="eq."+db.revision)return Response.json([]);
   Object.assign(db,JSON.parse(opt.body));return Response.json([db]);
  });
 return {db,conflict:()=>{conflict=true;},
  post:(url,opt)=>edge(new Request(url,opt)),
  state:async token=>{
   const res=await edge(new Request("http://stub.invalid/edge",{method:"POST",body:JSON.stringify({action:"state",id,token})}));
   assert.ok(res.ok);return (await res.json()).room;
  }};
}
async function client(cloud,{profile="Ste",hidden=false,held=false,interrupted=false,hold=null}={}){
 const token=profile==="Ste"?hostToken:guestToken;
 const state=await cloud.state(token),events=[];
 const doc={hidden,readyState:"loading",addEventListener(){},getElementById(){return null;}};
 const media=new EventTarget();
 Object.assign(media,{src:"/songs/track-1.mp3",currentTime:12,paused:false,readyState:2,seekable:{length:1},
  pause(){if(this.paused)return;events.push("native-pause");this.paused=true;this.dispatchEvent(new Event("pause"));},
  play(){this.paused=false;this.dispatchEvent(new Event("play"));return Promise.resolve();}});
 const mediaSession={handlers:{},setActionHandler(type,fn){this.handlers[type]=fn;}};
 const nav={mediaSession,audioSession:{state:interrupted?"interrupted":"active"}};
 const win=new EventTarget();
 const tracks=[]; const bridge={profile:()=>profile,currentId:()=>audioId,
  audio:()=>media,allTracks:()=>tracks,urlForFile:f=>"/"+f,
  setRoomPlaybackIntent(){},refreshQueue(){},toast(msg){events.push({toast:msg});}};
 Object.assign(win,{MusicBoxBridge:bridge});
 const context=vm.createContext({window:win,document:doc,navigator:nav,media,performance,
  setTimeout,clearTimeout,AbortController,DOMException,URL,console,
  fetch:(url,opt)=>{
   const body=JSON.parse(opt.body);
   if(body.action==="control")events.push({command:body.command,keepalive:opt.keepalive,contentType:opt.headers["Content-Type"],revision:body.expectedRevision});
   const answer=cloud.post(url,opt);
   if(hold?.match(body))return answer.then(async response=>{hold.seen();await hold.resume;return response;});
   return answer;
  },MediaMetadata:class{constructor(props){Object.assign(this,props);}}});
 const injection='globalThis.roomTest={seed:(s,c,held)=>{room=s;creds=c;attachAudio();return held?beginRoomPlayback():()=>{};}};\n';
 vm.runInContext(stanza.replace("window.MusicBoxRoom={",injection+"window.MusicBoxRoom={"),context);
 const release=context.roomTest.seed(state,{id,token,role:profile==="Ste"?"host":"guest",profile},held);
 const entry=extract(app,"  function _comandoMusicaEsterno(","  function setSvgVisible(");
 const localPause=extract(app,"  function _pausaVolontaria(","  function _segnaIntenzioneSono(");
 const install=extract(app,'  let _mediaSessionActionMode=""','  function totalDuration()');
 vm.runInContext(`
  let audio=media,currentId='fixture',_pausaEsplicita=false,_vuoleSuonare=true;
  let _silenziDiFila=0,_timerRiprove=null,_timerAiuto=null,_ultimaPosizioneSchermo=0;
  const APP_NAME="Fixture",_audioRecapPerSistema=()=>null,current=()=>({title:'Fixture',artist:'Fixture'});
  const _configuraSessioneAudio=()=>{},_copertinaPerSchermo=()=>null;
  const _titoloPerSchermo=v=>v,_titoloOriginalePerSchermo=()=>null,_artistaOriginalePerSchermo=()=>null;
  const _aggiornaPosizioneSchermo=()=>{},_notificaStatoNativo=()=>{},setPlaybackState=()=>{},syncPlayUI=()=>{};
  const _annullaInterruzioneIos=()=>{},_annullaRipresaAvvio=()=>{},_chiudiAscolto=()=>{},_memorizzaPausaCorrente=()=>{},
   _segnaIntenzioneSono=()=>{},_nascondiAiuto=()=>{},_segna=()=>{};
  `+localPause+entry+install+"\nupdateMediaSession();",context);
 return {media,doc,events,release,room:win.MusicBoxRoom,handler:mediaSession.handlers.pause};
}
test("a hidden host's lock-screen pause reaches the friend even during a room render",async()=>{
 const net=server(),host=await client(net,{hidden:true,held:true}),friend=await client(net,{profile:"Diego"});
 try{
  assert.equal(host.room.isApplying(),true);
  const completed=host.handler();
  assert.equal(host.events[0]?.command,"pause","send the room command before the native decoder pauses");
  assert.equal(host.media.paused,true);
  await completed;
  await friend.room.refresh();
  assert.equal(net.db.playing,false);
  assert.equal(friend.media.paused,true);
  assert.equal(net.db.activity.filter(x=>x.action==="pause").length,1);
 }finally{host.release();}
});
test("the background command uses a simple keepalive body without a separate preflight",async()=>{
 const net=server(),host=await client(net,{hidden:true});
 const completed=host.handler();
 assert.deepEqual(host.events[0],{command:"pause",keepalive:true,contentType:"text/plain;charset=UTF-8",revision:7});
 await completed;
 assert.equal(net.db.playing,false);
});
test("an interrupted iPhone and a generic hidden pause do not pause the other listener",async()=>{
 const net=server(),host=await client(net,{hidden:true,interrupted:true});
 await host.handler();
 host.media.pause();
 assert.equal(net.db.playing,true);
 assert.equal(host.events.filter(e=>e.command==="pause").length,0);
});
test("one concurrent room update does not lose the media-session pause",async()=>{
 const net=server(),host=await client(net,{hidden:true});
 net.conflict();
 await host.handler();
 assert.equal(net.db.playing,false);
 assert.equal(net.db.revision,9);
 assert.deepEqual(host.events.filter(e=>e.command==="pause").map(e=>e.revision),[7,8]);
});

function deferred(matcher){
 let seen,resume;
 const started=new Promise(r=>seen=r),released=new Promise(r=>resume=r);
 return {match:matcher,seen,started,resume:released,release:resume};
}
test("a previous transmitted mutation keeps its order: local pause is immediate, shared pause follows its ACK",async()=>{
 const net=server(),hold=deferred(b=>b.command==="seek"),host=await client(net,{hidden:true,hold});
 const earlier=host.room.control("seek",{seconds:21});
 try{
  await hold.started; // server has accepted seek; its ACK is still withheld
  const pause=host.handler();
  assert.equal(host.media.paused,true);
  assert.equal(net.db.playing,true,"pause delivery waits for the earlier write's ACK");
  assert.deepEqual(host.events.filter(e=>e.command).map(e=>e.command),["seek"]);
  hold.release();
  await Promise.all([earlier,pause]);
  assert.equal(net.db.playing,false);
  assert.deepEqual(host.events.filter(e=>e.command).map(e=>e.command),["seek","pause"]);
 }finally{hold.release();}
});
test("a delayed state response cannot undo a newer system Pause ACK",async()=>{
 const net=server(),hold=deferred(b=>b.action==="state"),host=await client(net,{hidden:true,hold});
 const previousPoll=host.room.refresh();
 try{
  await hold.started;
  await host.handler();
  assert.equal(net.db.playing,false);
  hold.release();
  await previousPoll;
  assert.equal(host.room.shouldPlay(),false);
  assert.equal(host.media.paused,true);
 }finally{hold.release();}
});
