"use strict";
const {test}=require("node:test");
const assert=require("node:assert/strict");
const app=require("node:fs").readFileSync(require("node:path").join(__dirname,"../app.js"),"utf8");

function fixture({ios=true,available=true}={}) {
  const timers=[],changes=[];
  let type="playback",now=10000;
  const session=new EventTarget();
  session.state="active";
  Object.defineProperty(session,"type",{get:()=>type,set:v=>{type=v;changes.push(v)}});
  const player={paused:false,ended:false,src:"track.mp3",currentTime:42,play(){throw Error("must not call play")}};
  const i=app.indexOf("  let _ripristinoCategoriaTimer=");
  const j=app.indexOf("  let _remoteIosPlayGeneration=",i);
  const api=Function("session","player","ios","timers","clock",`
    const navigator={audioSession:session}, window={};
    const Date={now:clock};
    let audio=player,currentId="id",_vuoleSuonare=true,_pausaEsplicita=false,_ultimaPosizioneSchermo=0;
    const setTimeout=f=>{timers.push(f);return timers.length;},
      _usaControlliNativiIos=()=>ios,_configuraSessioneAudio=()=>session.type="playback",
      _aggiornaPosizioneSchermo=()=>{},_notificaStatoNativo=()=>{};
    `+app.slice(i,j)+`
    _installaGestioneInterruzioneIos();
    return {systemPause:_rilevaInterruzioneIos,playing:_riprendiUscitaDopoInterruzioneIos,
      pause:()=>{_vuoleSuonare=false;_pausaEsplicita=true;_annullaInterruzioneIos();player.paused=true;},
      switchTrack:()=>currentId="different",room:()=>window.MusicBoxRoom={isActive:()=>true}};
    `)(available?session:undefined,player,ios,timers,()=>now);
  return {session,player,api,changes,advance:n=>now+=n,
    state:s=>{session.state=s;session.dispatchEvent(new Event("statechange"))},
    flush:()=>{while(timers.length)timers.shift()()}};
}

test("Instagram-style interruption: native resume without any Play command restores the same output and cursor",()=>{
  const f=fixture();
  f.state("interrupted");
  f.player.paused=true;f.advance(14000);
  assert.equal(f.api.systemPause(f.player),true);
  f.state("active");
  assert.deepEqual(f.changes,[],"must not start or switch category while paused");
  f.player.paused=false;
  f.api.playing(f.player);f.api.playing(f.player);
  f.flush();
  assert.deepEqual(f.changes,["ambient","playback"]);
  assert.equal(f.player.currentTime,42);
});

test("recovery works even if the native element never reports pause or another playing event",()=>{
  const f=fixture();
  f.state("interrupted");f.advance(10000);f.state("active");f.flush();
  assert.deepEqual(f.changes,["ambient","playback"]);
});

test("playing can precede active, but must not fight the app that still owns audio",()=>{
  const f=fixture();
  f.state("interrupted");f.api.playing(f.player);
  assert.deepEqual(f.changes,[]);
  f.state("active");f.flush();
  assert.deepEqual(f.changes,["ambient","playback"]);
});

test("manual pause, a replaced track/source, Rooms, desktop, and missing AudioSession stay untouched",()=>{
  for(const name of ["pause","switchTrack","newSource","room","desktop","unavailable"]){
    const f=fixture({ios:name!=="desktop",available:name!=="unavailable"});
    f.state("interrupted");f.advance(10000);
    if(name==="newSource")f.player.src="new.mp3";
    else f.api[name]?.();
    f.state("active");f.api.playing(f.player);f.flush();
    assert.deepEqual(f.changes,[],name);
  }
});

test("normal next-track playing and an ordinary headset pause do not trigger recovery",()=>{
  const f=fixture();
  assert.equal(f.api.systemPause(f.player),false);
  f.api.playing(f.player);f.state("active");f.flush();
  assert.deepEqual(f.changes,[]);
});

test("a category reset cannot create an immediate feedback loop, but a new interruption can recover later",()=>{
  const f=fixture();
  f.state("interrupted");f.state("active");f.flush();
  f.advance(100);f.state("interrupted");f.state("active");f.flush();
  assert.deepEqual(f.changes,["ambient","playback"]);
  f.advance(1200);f.state("interrupted");f.state("active");f.flush();
  assert.deepEqual(f.changes,["ambient","playback","ambient","playback"]);
});
