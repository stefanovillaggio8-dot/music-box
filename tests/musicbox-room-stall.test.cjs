"use strict";
const assert=require("node:assert/strict"),test=require("node:test");
const fs=require("node:fs"),path=require("node:path"),vm=require("node:vm");
const stanza=fs.readFileSync(path.join(__dirname,"..","stanza.js"),"utf8");
const id="00000000-0000-4000-8000-000000000001";
const songs=[1,2,3].map(n=>({key:"Ste:songs/track-"+n+".mp3",title:"Fixture "+n,profile:"Ste",file:"songs/track-"+n+".mp3"}));
const roomId=n=>"stanza-Ste_songs_track-"+n+"_mp3";
function sharedState(){
 let state={id,joined:true,participants:["Ste","Diego"],participantProfiles:["Ste","Diego"],playlist:songs,
  hostProfile:"Ste",guestProfile:"Diego",revision:1,currentIndex:0,playing:true,offset:8,
  startedAt:new Date().toISOString()};
 return {
  view:()=>structuredClone(state),
  post:body=>{
   if(body.action==="state")return Number(body.knownRevision)===state.revision?
    {ok:true,unchanged:true,serverNow:new Date().toISOString()}:{ok:true,room:structuredClone(state)};
   if(body.action==="catalog")return {ok:true,catalog:songs};
   assert.equal(body.action,"control");
   if(body.command==="next")state={...state,currentIndex:(state.currentIndex+1)%songs.length,
    offset:0,startedAt:new Date().toISOString(),playing:true};
   else if(body.command==="pause")state={...state,playing:false,startedAt:null};
   else throw new Error("Unexpected command "+body.command);
   return {ok:true,room:structuredClone({...state,revision:++state.revision})};
  }};
}
function client(net,{profile="Diego",stallTrack=0,stallResume=false,accelerate=false}={}){
 let current=null,audio,pending,ready=false,intent=true;
 const events=[],win=new EventTarget();
 function setPlayer(name){
  current=name;
  audio=new EventTarget();
  Object.assign(audio,{paused:true,currentTime:0,readyState:1,seekable:{length:1},
   pause(){this.paused=true;this.dispatchEvent(new Event("pause"));},
   play(){this.paused=false;this.dispatchEvent(new Event("play"));return Promise.resolve();}});
 }
 const waitMedia=()=>new Promise(resolve=>{pending=()=>resolve();});
 const bridge={profile:()=>profile,currentId:()=>current,audio:()=>audio,
  allTracks:()=>tracks,urlForFile:f=>"/"+f,toast(){},refreshQueue(){},
  setRoomPlaybackIntent:value=>{intent=value;},
  play:async (name,wants,seconds)=>{
   events.push("load "+name);setPlayer(name);audio.currentTime=seconds;
   if(name===roomId(stallTrack)&&!ready){await waitMedia();return;}
   if(wants)await audio.play();
  },playCurrent:()=>{
   events.push("resume "+current);
   return stallResume&&!ready?waitMedia():audio.play();
  }};
 const tracks=[];
 win.MusicBoxBridge=bridge;
 const context=vm.createContext({window:win,document:{readyState:"loading",hidden:false,addEventListener(){},getElementById(){return null;}},
  navigator:{},performance,AbortController,DOMException,URL,console,clearTimeout,
  setTimeout:(fn,delay)=>setTimeout(fn,accelerate&&delay>=5000&&delay<10000?30:delay),
  fetch:async(_,init)=>{const body=JSON.parse(init.body);if(body.action==="state")events.push("state "+body.knownRevision);
   return Response.json(net.post(body));}});
 const inject="globalThis.seedRoom=(s,c)=>{room=s;creds=c;};\n";
 vm.runInContext(stanza.replace("window.MusicBoxRoom={",inject+"window.MusicBoxRoom={"),context);
 const token=profile==="Ste"?"1":"2";
 context.seedRoom(net.view(),{id,token,role:profile==="Ste"?"host":"guest",profile});
 return {events,room:win.MusicBoxRoom,view:()=>({current,paused:audio?.paused,intent}),
  release:()=>pending?.(),
  canPlay:()=>{ready=true;audio.readyState=3;audio.dispatchEvent(new Event("canplay"));}};
}
async function until(fn,message,budget=350){
 const end=Date.now()+budget;
 while(!fn()&&Date.now()<end)await new Promise(r=>setTimeout(r,5));
 assert.ok(fn(),message);
}
test("a hung decoder cannot disable state polling; a friend's Skip loads and plays the latest track only once",async()=>{
 const net=sharedState(),guest=client(net,{stallTrack:1}),host=client(net,{profile:"Ste"});
 const first=guest.room.refresh();
 try{
  await until(()=>guest.events.includes("load "+roomId(1)),"fixture must reach the stalled decoder");
  await host.room.control("next");
  await guest.room.refresh();
  await until(()=>guest.view().current===roomId(2)&&!guest.view().paused,"latest track must play even though the old Media Promise never settled");
  assert.deepEqual(guest.events.filter(e=>e.startsWith("load ")),["load "+roomId(1),"load "+roomId(2)]);
  guest.release();await first;
  assert.equal(guest.view().current,roomId(2),"a late old load must not restore the old track");
 }finally{guest.release();await first;}
});
test("a friend's Pause is honored during an unfinished play on the same track",async()=>{
 const net=sharedState(),guest=client(net,{stallTrack:1}),host=client(net,{profile:"Ste"});
 const first=guest.room.refresh();
 try{
  await until(()=>guest.events.includes("load "+roomId(1)),"fixture must reach the stalled decoder");
  await host.room.control("pause");await guest.room.refresh();
  await until(()=>!guest.view().intent,"pause must reach the room player during the stalled load");
  guest.release();await first;
  assert.equal(guest.view().paused,true);
  assert.equal(guest.events.filter(e=>e.startsWith("load ")).length,1,"do not load the same paused track again");
 }finally{guest.release();await first;}
});
test("a timed-out play retries once on actual media readiness and does not spam play on network polling",async()=>{
 const net=sharedState(),guest=client(net,{stallTrack:1,accelerate:true});
 const first=guest.room.refresh();
 try{
  await until(()=>guest.events.includes("load "+roomId(1)),"fixture must reach the stalled decoder");
  await new Promise(r=>setTimeout(r,55));
  await Promise.all([guest.room.refresh(),guest.room.refresh(),guest.room.refresh()]);
  assert.equal(guest.events.filter(e=>e.startsWith("load ")).length,1);
  assert.equal(guest.events.filter(e=>e.startsWith("resume ")).length,0,"same-track polls should not launch overlapping native play");
  guest.canPlay();
  await until(()=>!guest.view().paused,"actual readiness retries the same decoder");
  assert.equal(guest.events.filter(e=>e.startsWith("resume ")).length,1);
 }finally{guest.release();await first;}
});
