"use strict";
const assert=require("node:assert/strict"),test=require("node:test");
const fs=require("node:fs"),path=require("node:path");
const app=fs.readFileSync(path.resolve(__dirname,"../app.js"),"utf8");
const extract=(a,b)=>{const i=app.indexOf(a),j=app.indexOf(b,i);assert.ok(i>=0&&j>i);return app.slice(i,j);};
const route=extract("  let _ripristinoCategoriaTimer=","  let _remoteIosPlayGeneration=");
const visibility=extract('document.addEventListener("visibilitychange", () => {','/* Su alcuni telefoni la pagina viene "congelata"').replace(/\}\s*catch \(e\) \{ \/\* noop \*\/ \}\s*$/,"");
const commands=extract("  function _comandoMusicaEsterno(","  function setSvgVisible(");
function fixture({room=false,hidden=false}={}){
 const changes=[],calls=[],timers=new Map();
 let state="active",type="playback",seed=0;
 const session=new EventTarget();
 Object.defineProperties(session,{type:{get:()=>type,set:v=>{if(v!==type)changes.push(v);type=v}},state:{get:()=>state}});
 const doc=new EventTarget();doc.hidden=hidden;
 const audio={paused:false,ended:false,src:"fixture.mp3",currentTime:42,play(){throw Error("a background handoff must not call play")}};
 const api=new Function("session","document","timers","calls","audio","room","alloc",`
   const navigator={audioSession:session}, window={addEventListener(){},MusicBoxRoom:{isActive:()=>room,control:(...a)=>calls.push(a)}};
   let _nascostoIl=0,_visibileIl=0,currentId="x",_vuoleSuonare=true,_pausaEsplicita=false,_ultimaPosizioneSchermo=0;
   const setTimeout=f=>{const x=alloc();timers.set(x,f);return x},clearTimeout=x=>timers.delete(x);
   const _configuraSessioneAudio=()=>{session.type="playback"},_usaControlliNativiIos=()=>true;
   const _mantieniCronometroRipresa=()=>{},updateMediaSession=()=>{},setPlaybackState=()=>{},savePos=()=>{},_salvaStatistiche=()=>{},_salvaStatoCondiviso=()=>{},_segna=()=>{},_aggiornaPosizioneSchermo=()=>{},_notificaStatoNativo=()=>{},_audioRecapPerSistema=()=>null;
   const _pausaVolontaria=()=>{_vuoleSuonare=false;_pausaEsplicita=true;calls.push(["local pause"])};
   `+route+visibility+commands+`
   _installaGestioneInterruzioneIos();
   return {invoke:_comandoMusicaEsterno,reset:_riattivaUscitaIos,intent:()=>_vuoleSuonare};`
 )(session,doc,timers,calls,audio,room,()=>++seed);
 return {api,audio,session,changes,calls,timers,
   state(v){state=v;session.dispatchEvent(new Event("statechange"));},
   hide(){doc.hidden=true;doc.dispatchEvent(new Event("visibilitychange"));}};
}
test("a native interruption cannot leave the background player in ambient while JavaScript timers are frozen",()=>{
 const f=fixture({hidden:true});f.state("interrupted");f.state("active");
 assert.equal(f.session.type,"playback","background category must already be restored before delayed tasks");
 assert.equal(f.audio.currentTime,42);assert.equal(f.audio.paused,false);
});
test("entering background completes a category repair started in the foreground before saving state",()=>{
 const f=fixture();f.api.reset();assert.equal(f.session.type,"ambient");f.hide();
 assert.equal(f.session.type,"playback");assert.equal(f.timers.size,0);
 assert.equal(f.audio.currentTime,42);assert.deepEqual(f.calls,[]);
});
test("an iOS system interruption doesn't become a user's Pause in either solo or a room",()=>{
 for(const room of [false,true]){
  const f=fixture({room,hidden:true});f.state("interrupted");f.api.invoke("pause");
  assert.equal(f.api.intent(),true,room?"room":"solo");assert.deepEqual(f.calls,[]);
  f.state("active");f.api.invoke("pause");
  assert.deepEqual(f.calls,room?[["pause",null,{fromSystem:true}]]:[["local pause"]]);
 }
});
