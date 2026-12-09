"use strict";
const test=require("node:test"),assert=require("node:assert/strict"),fs=require("node:fs"),path=require("node:path");
const app=fs.readFileSync(path.join(__dirname,"..","app.js"),"utf8");
const extract=(a,b)=>{
 const i=app.indexOf(a), j=app.indexOf(b,i+1);
 assert.ok(i>=0&&j>i);
 return app.slice(i,j);
};
const native=extract("  let _remoteIosPlayGeneration","  // A new playback session");
const flush=async()=>{for(let i=0;i<5;i++)await Promise.resolve()};
function harness({ position=48.25, readyState=4, result="normal" }={}){
 const player={paused:true,ended:false,seeking:false,readyState,currentTime:position,src:"/song.wav"};
 const log=[];
 const session={state:"active"};
 let now=120001, serial=0;
 const timers=new Map();
 const schedule=(fn,ms)=>{const id=++serial;timers.set(id,{fn,at:now+ms});return id};
 const clear=id=>timers.delete(id);
 async function step(ms){
  const limit=now+ms;await flush();
  while(true){
   const next=[...timers].filter(([,t])=>t.at<=limit).sort((a,b)=>a[1].at-b[1].at)[0];
   if(!next)break;
   now=next[1].at;timers.delete(next[0]);void next[1].fn();await flush();
  }
  now=limit;await flush();
 }
 const code=new Function("player","log","result","session","setTimeout","clearTimeout","Date",`
   let currentId="track",audio=player,_vuoleSuonare=false,_pausaEsplicita=true;
   let _ripresaAvvio=null,_timerRiprove=null,_timerAiuto=null,_ultimoScorrimento=0,_silenziDiFila=0;
   const navigator={audioSession:session},document={hidden:true},window={};
   const _usaControlliNativiIos=()=>true;
   const _segna=()=>{},_mantieniCronometroRipresa=()=>{},_riattivaUscitaIos=()=>{};
   const _segnaIntenzioneSono=()=>{},_avviaPrimaRiproduzione=()=>false;
   const _preparaRipresaAudio=()=>Math.abs(player.currentTime-48.25)>.6;
   const _riallineaPausaReale=()=>{log.push("seek");player.currentTime=48.25;return true};
   let attempts=0;
   function doPlay(){
    log.push("play");attempts++;
    if(attempts===1&&result==="paused-pending")return new Promise(()=>{});
    player.paused=false;
    if(attempts===1&&result==="pending")return new Promise(()=>{});
    return Promise.resolve(true);
   }
   ${native}
   return {play:()=>_riproduciVolontaria(true),
    pause:()=>{_pausaEsplicita=true;_vuoleSuonare=false;++_remoteIosPlayGeneration;player.paused=true;},
    switchSource:()=>{player.src="/new-source.wav";}};
 `)(player,log,result,session,schedule,clear,{now:()=>now});
 return {...code,step,log,player,session};
}
test("a delivered lock-screen Play retries an unresolved ready decoder without replacing it",async()=>{
 const x=harness({result:"pending"});
 x.play();assert.deepEqual(x.log,["play"]);
 await x.step(1700);
 assert.deepEqual(x.log,["play","play"]);
 x.player.currentTime+=.3;
 await x.step(3000);
 assert.deepEqual(x.log,["play","play"]);assert.equal(x.player.src,"/song.wav");
});
test("a native Play still paused and pending is retried once the timeout runs",async()=>{
 const x=harness({result:"paused-pending"});
 x.play();
 await x.step(1700);
 assert.deepEqual(x.log,["play","play"]);assert.equal(x.player.paused,false);
});
test("progress, slow buffering, interruption, a second Pause and replacement source do not get a stale retry",async()=>{
 for(const mode of ["progress","buffer","interruption","pause","replacement"]){
  const x=harness({result:"pending",readyState:mode==="buffer"?1:4});
  x.play();
  if(mode==="progress")x.player.currentTime+=.35;
  if(mode==="interruption")x.session.state="interrupted";
  if(mode==="pause")x.pause();
  if(mode==="replacement")x.switchSource();
  await x.step(7500);
  assert.deepEqual(x.log,["play"],mode);
 }
});
test("the native gesture starts first; a reset decoder then jumps to the real paused offset",async()=>{
 const x=harness({position:0});
 await x.play();
 assert.deepEqual(x.log,["play","seek"]);assert.equal(x.player.currentTime,48.25);
 const healthy=harness();
 await healthy.play();
 assert.deepEqual(healthy.log,["play"]);
});
test("metadata returning after lock-screen Play respects a checkpoint near the end",()=>{
 const evaluate=new Function(extract("function handleMetadata() {","  function _avvisaBranoNonDisponibile")+`
   let audio={duration:125,currentTime:0},resumeAt=124.6;
   const _ripresaAvvio=null,_bloccoRipresaAudio={player:audio,id:"track",target:124.6};
   const currentId="track",_pausaEsplicita=false,_vuoleSuonare=true;
   const totalDuration=()=>audio.duration,_pausaSalvata=()=>({id:"track",time:124.6});
   const LS={get:()=>"si"};
   function _riallineaPausaReale(){}
   function _confermaRipresaAudio(){}
   function updateProgressUI(){}
   handleMetadata();return audio.currentTime;
 `);
 assert.equal(evaluate(),124.6);
});
