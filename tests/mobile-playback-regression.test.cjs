"use strict";
const test=require("node:test"),assert=require("node:assert/strict");
const fs=require("node:fs"),path=require("node:path");
const app=fs.readFileSync(path.join(__dirname,"..","app.js"),"utf8");
const sw=fs.readFileSync(path.join(__dirname,"..","sw.js"),"utf8");
function excerpt(src,start,end){
 const i=src.indexOf(start),j=src.indexOf(end,i);
 assert.ok(i>=0&&j>i,"missing "+start);
 return src.slice(i,j);
}
test("system-induced Safari pause must not erase playback intent",()=>{
 const policy=new Function("ios","const _usaControlliNativiIos=()=>ios;"+
  excerpt(app,"function _pausaNativaVolontaria(","function createAudio()")+
  "return _pausaNativaVolontaria;")(true);
 const a={ended:false,_mbCambioBrano:false};
 assert.equal(policy(a,true),false);
 assert.equal(policy(a,false),true);
 assert.equal(policy({...a,ended:true},false),false);
 assert.equal(policy({...a,_mbCambioBrano:true},false),false);
});
test("stale ended/timeupdate/metadata events cannot change the new track",()=>{
 for(const ev of ["ended","timeupdate","loadedmetadata"]){
  assert.ok(app.includes('a.addEventListener("'+ev+'", () => { if (a === audio)'));
 }
});
test("repeated unchanged timeupdate cannot conceal a stalled iPhone stream",()=>{
 const code=excerpt(app,"let _ultimoAudioTracciato = null,","function handleTime()");
 const run=new Function("runtime",
  "const audio=runtime.player,Date={now:()=>runtime.time};"+
  "let _ultimoScorrimento=0,_silenziDiFila=3;"+
  code+"return {check:_registraAvanzamentoAudio,stats:()=>"+
  "({time:_ultimoScorrimento,retries:_silenziDiFila})};");
 const a={currentTime:0},env={player:a,time:1000},x=run(env);
 assert.equal(x.check(a),true);env.time=6000;
 assert.equal(x.check(a),false);
 assert.equal(x.stats().time,1000);
 a.currentTime=.06;assert.equal(x.check(a),false);
 a.currentTime=.34;assert.equal(x.check(a),true);
 assert.equal(x.stats().time,6000);
 assert.equal(x.stats().retries,0);
 assert.equal(x.check({currentTime:30}),false);
});
test("buffering does not reset heartbeat forever",()=>{
 const check=excerpt(app,"function _controllaCheSuoni(","function _riprovaPiuTardi(");
 assert.ok(check.includes("audio.readyState < 3 &&"));
 assert.ok(check.includes("18000) return"));
 assert.ok(!check.includes("if (audio.readyState < 3) { _ultimoScorrimento = Date.now(); return; }"));
});
test("offline MP3 lookup remains fast even with thousands of cached songs",async()=>{
 const code=excerpt(sw,"async function findCachedMusic(","async function rispostaDallaCache(");
 let enumerations=0,lookups=0;
 const cache={
  keys:async()=>["spotifynonavraiimieisoldi-brani-Ste","spotifynonavraiimieisoldi-stream-Ste"],
  open:async()=>({
   match:async()=>{lookups++;return null},
   keys:async()=>{enumerations++;return [new Request("https://old.test/songs/track-44.mp3")]}
  })
 };
 const lookup=new Function("caches",
  "const CACHE_BRANI='spotifynonavraiimieisoldi-brani',CACHE='spotifynonavraiimieisoldi-v6566';"+
  "const cacheBraniName=p=>'spotifynonavraiimieisoldi-brani-'+p;"+
  "const cacheStreamName=p=>'spotifynonavraiimieisoldi-stream-'+p;"+
  "const cachePrefetchName=p=>'spotifynonavraiimieisoldi-prefetch-'+p;"+
  code+"return findCachedMusic;")(cache);
 for(let n=0;n<250;n++)assert.equal(await lookup("https://new.test/songs/track-44.mp3","Ste"),null);
 assert.equal(enumerations,0,"normal playback must not enumerate every MP3");
 assert.equal(lookups,500);
 await lookup("https://new.test/songs/track-44.mp3","Ste",true);
 assert.ok(enumerations>0,"legacy offline URLs still recover on network failure");
});
test("new versions preserve user-downloaded MP3 caches",()=>{
 const activation=excerpt(sw,'self.addEventListener("activate"',"const CORE_EXT =");
 assert.ok(!activation.includes("caches.delete(cacheBraniName"));
 assert.ok(!activation.includes("caches.delete(cacheStreamName"));
 assert.ok(sw.includes("findCachedMusic(event.request.url, profile, true)"));
});


test("Safari seeking interrupts optional DJ work and preserves offline cache",()=>{
 assert.ok(app.includes('window.MusicBoxMix?.onSeek?.("media")'));
 assert.ok(app.includes('window.MusicBoxMix?.onSeek?.("user")'));
 assert.ok(app.includes('const pausaPerSeek = a.seeking ||'));
 assert.ok(app.includes('if (_vuoleSuonare && a.paused && !a.ended'));
 assert.ok(app.includes('if (_usaControlliNativiIos() && _vuoleSuonare) return;'));
 const mix=fs.readFileSync(path.join(__dirname,"..","mix-intelligente.js"),"utf8");
 assert.ok(mix.includes('headers:{"Range":"bytes=0-786431"}'));
 assert.ok(mix.includes("if(response.status!==206"));
 assert.ok(mix.includes("onSeek:(reason)=>{"));
 assert.ok(mix.includes('reason!=="user"'));
 assert.ok(mix.includes("active?.handingOff&&active.track.id===target"));
});
test("cached MP3 Range responses reuse one bounded Blob on repeated seeks",async()=>{
 const code=excerpt(sw,"let _rangeBlobMemo=null;","let _ultimaRivalidazione");
 const rangeFn=new Function("Response","Date",code+"return rispostaDallaCache;")(Response,Date);
 let reads=0;
 const cached={blob:async()=>{reads++;return new Blob([new Uint8Array(1000)],{type:"audio/mpeg"})}};
 const url="https://raw.githubusercontent.com/example/songs/track-1.mp3";
 const a=await rangeFn(cached,"bytes=100-199",url);
 const b=await rangeFn(cached,"bytes=300-399",url);
 assert.equal(a.status,206);assert.equal(b.status,206);
 assert.equal(a.headers.get("Content-Range"),"bytes 100-199/1000");
 assert.equal(b.headers.get("Content-Range"),"bytes 300-399/1000");
 assert.equal((await a.blob()).size,100);
 assert.equal(reads,1);
 const c=await rangeFn(cached,"bytes=0-9",url+"?different=1");
 assert.equal(c.status,206);assert.equal(reads,2);
});
test("iPhone DJ loads bounded intro range and refuses a full file response",async()=>{
 const mix=fs.readFileSync(path.join(__dirname,"..","mix-intelligente.js"),"utf8");
 const code=excerpt(mix,"async function decodeMobileIntroRange(","async function decode(track,needClip=false)");
 let requested=null,decoded=0,cancelled=0,mode=206,exposedRange=true;
 const runtime={
  fetch:async(url,options)=>{
   requested={url,options};
   return {ok:true,status:mode,
    headers:new Headers(mode===206?(exposedRange?{"content-range":"bytes 0-19999/100000","content-length":"20000"}:{"content-length":"20000"}):{}),
    body:{cancel:async()=>{cancelled++}},
    arrayBuffer:async()=>new ArrayBuffer(20000)};
  },
  Offline:class {async decodeAudioData(){decoded++;return {duration:7}}}
 };
 const init="const document={hidden:false},djPlaybackEpoch=0,djFetchControllers=new Set();"+
  "const cache=new Map(),mobileIntroClips=new Map(),mobileClipRetryAt=new Map();"+
  "const mobileClipMetrics={ranges:0,fullFetches:0,successes:0,errors:0,method:\'\',lastError:\'\'};"+
  "let mobileClipFailure=null,offlineTransferPriority=false;const bridge=()=>null;"+
  "const mobileDJMayWork=()=>true;"+
  "const rememberMobileClip=(key,b)=>mobileIntroClips.set(key,b);"+
  "const withValidatedVoice=(v)=>v;"+
  "const fetch=(...args)=>r.fetch(...args);"+
  "const window={OfflineAudioContext:r.Offline};";
 const load=new Function("r",init+code+"return decodeMobileIntroRange;")(runtime);
 const deep={bpm:120};
 assert.equal(await load("https://example.com/song.mp3","s",deep,0),deep);
 assert.equal(requested.options.headers.Range,"bytes=0-786431");
 assert.equal(decoded,1);
 exposedRange=false; // Browser CORS hides response Content-Range, but 206 is still valid.
 assert.equal(await load("https://example.com/song-noexpose.mp3","s3",deep,0),deep);
 assert.equal(decoded,2);
 mode=200;
 assert.equal(await load("https://example.com/song2.mp3","s2",deep,0),deep);
 assert.equal(decoded,3,"bounded full MP3 is a valid Safari fallback");
 assert.equal(cancelled,0);
});


test("1000 rapid offline iPhone seeks keep valid HTTP 206 ranges and one cached Blob",async()=>{
 const code=excerpt(sw,"let _rangeBlobMemo=null;","let _ultimaRivalidazione");
 const rangeFn=new Function("Response","Date",code+"return rispostaDallaCache;")(Response,Date);
 let reads=0;
 const cached={blob:async()=>{reads++;return new Blob([new Uint8Array(200000)],{type:"audio/mpeg"})}};
 const url="https://raw.githubusercontent.com/example/rapid.mp3";
 for(let i=0;i<1000;i++){
  const start=(i*1013)%199000,end=Math.min(199999,start+511);
  const res=await rangeFn(cached,"bytes="+start+"-"+end,url);
  assert.equal(res.status,206);
  assert.equal(res.headers.get("Content-Range"),"bytes "+start+"-"+end+"/200000");
  assert.equal(Number(res.headers.get("Content-Length")),end-start+1);
 }
 assert.equal(reads,1,"rapid scrubbing must not re-read a large cached MP3");
 const impossible=await rangeFn(cached,"bytes=300000-350000",url);
 assert.equal(impossible.status,416);
});
test("iPhone DJ stops an unexpectedly oversized streaming response before decoding",async()=>{
 const mix=fs.readFileSync(path.join(__dirname,"..","mix-intelligente.js"),"utf8");
 const code=excerpt(mix,"async function decodeMobileIntroRange(","async function decode(track,needClip=false)");
 let reads=0,cancels=0,decoded=0;
 const runtime={
  fetch:async()=>({ok:true,status:206,headers:new Headers(),
   body:{getReader:()=>({read:async()=>{reads++;return {done:false,value:new Uint8Array(300000)}},
    cancel:async()=>{cancels++}})}}),
  Offline:class {async decodeAudioData(){decoded++;return {duration:10}}}
 };
 const init="const document={hidden:false},djPlaybackEpoch=0,djFetchControllers=new Set();"+
  "const cache=new Map(),mobileIntroClips=new Map(),mobileClipRetryAt=new Map();"+
  "const mobileClipMetrics={ranges:0,fullFetches:0,successes:0,errors:0,method:\'\',lastError:\'\'};"+
  "let mobileClipFailure=null,offlineTransferPriority=false;const bridge=()=>null;"+
  "const mobileDJMayWork=()=>true;"+
  "const rememberMobileClip=(key,b)=>mobileIntroClips.set(key,b);"+
  "const withValidatedVoice=(v)=>v;"+
  "const fetch=(...args)=>r.fetch(...args);"+
  "const window={OfflineAudioContext:r.Offline};";
 const load=new Function("r",init+code+"return decodeMobileIntroRange;")(runtime);
 assert.equal(await load("https://example.com/oversize.mp3","x",{bpm:120},0),null);
 assert.equal(reads,3);assert.equal(cancels,1);assert.equal(decoded,0);
});

test("locked iPhone headphone pause after several seconds is intentional",()=>{
 const classify=new Function(
  excerpt(app,"function _pausaDuranteCambioVisibilita(",
    "function _pausaNativaVolontaria(")+
  "return _pausaDuranteCambioVisibilita;")();
 assert.equal(classify(true,1000,0,1650),true,
  "a simultaneous hide/pause may be system interruption");
 assert.equal(classify(true,1000,0,5500),false,
  "headphone pause 4.5s after lock must be deliberate");
 assert.equal(classify(true,1000,0,45000),false,
  "headphone pause while long backgrounded must be deliberate");
 assert.equal(classify(false,1000,30000,30800),true,
  "iOS foreground transition interruption is still protected");
 assert.equal(classify(false,1000,30000,35000),false);
});
test("iOS MediaSession play/pause handlers must be registered, never null",()=>{
 const session=excerpt(app,"function updateMediaSession()","function totalDuration()");
 assert.ok(session.includes('setHandler("pause", () => _comandoMusicaEsterno("pause"));'));
 assert.ok(session.includes('setHandler("play", () => _comandoMusicaEsterno("play"));'));
 assert.ok(!session.includes('setHandler("pause", null)'));
 assert.ok(!session.includes('setHandler("play", null)'));
});
test("headphone pause cancels all retry work and persists paused intent",()=>{
 const pauseSource=excerpt(app,"function _pausaVolontaria()",
  "/* Ste: \"riapro l'app e si ferma la canzone");
 const observed={paused:false,cancels:0,intent:true,stats:0};
 const build=new Function("o",
  "const window={MusicBoxMix:{cancel:()=>o.cancels++}};"+
  "let _vuoleSuonare=true,_pausaEsplicita=false;"+
  "let _silenziDiFila=3,_timerRiprove=null,_timerAiuto=null;"+
  "const audio={pause:()=>{o.paused=true}};"+
  "const _segna=()=>{},_annullaInterruzioneIos=()=>{o.interruptionCleared=true},_chiudiAscolto=()=>{o.stats++};"+
  "const _memorizzaPausaCorrente=()=>{},_annullaBloccoRipresaAudio=()=>{},_annullaRipresaAvvio=()=>{};"+
  "const _segnaIntenzioneSono=v=>{o.intent=v};"+
  "const setPlaybackState=()=>{},_nascondiAiuto=()=>{},"+
   "syncPlayUI=()=>{},_usaControlliNativiIos=()=>true,"+
   "updateMediaSession=()=>{};"+
  pauseSource+
  "return {pause:_pausaVolontaria,state:()=>({want:_vuoleSuonare,explicit:_pausaEsplicita})};"
 )(observed);
 build.pause();
 assert.equal(observed.paused,true);
 assert.equal(observed.interruptionCleared,true);
 assert.equal(observed.intent,false);
 assert.equal(observed.cancels,1);
 assert.equal(observed.stats,1);
 assert.deepEqual(build.state(),{want:false,explicit:true});
});
test("delayed play, retry and resume cannot resurrect an explicit iPhone pause",()=>{
 const player=excerpt(app,"function createAudio()","function rebuildAudio(");
 const recovery=excerpt(app,"function _riprendiDopoRicarica()",
  "function _riproduciVolontaria(");
 const retry=excerpt(app,"function _riprovaPiuTardi(",
  "/* L'intestazione esce");
 const voluntary=excerpt(app,"function _riproduciVolontaria(",
  "async function togglePlay()");
 assert.ok(player.includes('if(_pausaEsplicita&&!_vuoleSuonare){'));
 assert.ok(player.includes('try{a.pause()}catch(_){}'));
 assert.ok(recovery.includes('if(audio!==resumeAudio||_pausaEsplicita||'));
 assert.ok(recovery.includes('!_avevoIntesoDiAscoltare()'));
 assert.ok(retry.includes('if(_pausaEsplicita||!_vuoleSuonare)return;'));
 assert.ok(voluntary.includes('_pausaEsplicita = false;'));
 assert.ok(app.includes('if(_pausaEsplicita&&!_vuoleSuonare)return false;'));
});

test("background pause saves the precise decoder time, not just a painted progress bar",()=>{
 const script=excerpt(app,"function _pausaSalvata()","function updatePlayerHeight()");
 const state=new Map();
 const LS={get:(k,d)=>state.has(k)?state.get(k):d,
  set:(k,v)=>state.set(k,v),remove:k=>state.delete(k)};
 let track={id:"b-track-80",currentTime:143.658,paused:true,readyState:4,
  duration:238,playCalls:0,play(){this.playCalls++;return Promise.resolve()}};
 const writes=[];
 const env={track,LS,writes};
 const make=new Function("env",
  "let audio=env.track,currentId='b-track-80',profile='Ste';"+
  "let _pausaCheckpoint=null,_pausaEsplicita=true,_vuoleSuonare=false;let _ripresaAvvio=null;const _segnaAttivitaSessione=()=>{};"+
  "let _ultimoSeekUtente=0;"+
  "const LS=env.LS,writeProfileState=(p,v)=>env.writes.push(v);"+
  "const profileState=()=>({last:currentId,time:143.658});"+
  "const totalDuration=()=>audio.duration;"+
  "const updateProgressUI=(pos,dur)=>env.display={pos,dur};"+
  script+
  "return {checkpoint:_memorizzaPausaCorrente,save:savePos,"+
   "restore:_riallineaPausaReale,reset:(a)=>{audio=a},stored:()=>_pausaCheckpoint};"
 )(env);
 make.checkpoint();
 assert.equal(LS.get("mb.pausaPos.Ste").time,143.658);
 assert.equal(LS.get("mb.playback.Ste").time,143.658);
 // Safari discards the decoded playback position while suspended.
 track.currentTime=0;
 make.save();
 assert.equal(LS.get("mb.playback.Ste").time,143.658,
  "a broken audio element must not overwrite an authoritative pause point");
 assert.equal(make.restore(),true);
 assert.equal(track.currentTime,143.658,"real audio decoder must seek");
 assert.equal(track.playCalls,0,"restoring a PAUSED song must never press play");
 assert.equal(env.display.pos,143.658);
});
test("a paused track can recover after a full iPhone page recreation",()=>{
 const script=excerpt(app,"function _pausaSalvata()","function updatePlayerHeight()");
 const state=new Map([["mb.pausaPos.Ste",{id:"b-track-42",time:119.127,quando:400}],
   ["mb.playback.Ste",{id:"b-track-42",time:119.127,quando:400}]]);
 const audio={paused:true,currentTime:0,readyState:1,duration:211,
  playCalls:0,play(){this.playCalls++}};
 const fn=new Function("s",
  "const LS={get:(k,d)=>s.state.has(k)?s.state.get(k):d,set:(k,v)=>s.state.set(k,v)};"+
  "let audio=s.audio,currentId='b-track-42',profile='Ste';"+
  "let _pausaCheckpoint=null,_pausaEsplicita=false,_vuoleSuonare=false;"+
  "let _ultimoSeekUtente=0;"+
  "const profileState=()=>({last:currentId,time:119.127});"+
  "const writeProfileState=()=>{};"+
  "const totalDuration=()=>audio.duration,updateProgressUI=(pos,d)=>{s.display=pos};"+
  script+"return _riallineaPausaReale;"
 )({state,audio});
 assert.equal(fn(),true);
 assert.equal(audio.currentTime,119.127);
 assert.equal(audio.playCalls,0);
});
test("the resume event keeps paused near-end timestamps, short positions and state",()=>{
 const metadata=excerpt(app,"function handleMetadata()", "function _avvisaBranoNonDisponibile(");
 const env={audio:{paused:true,duration:200,currentTime:0},
  resumeAt:199.45,display:null};
 const metadataFn=new Function("env",
  "let audio=env.audio,resumeAt=env.resumeAt,currentId='b-track-1',_ripresaAvvio=null;"+
  "const totalDuration=()=>audio.duration;"+
  "const LS={get:()=> 'no'};const _pausaEsplicita=true;"+
  "const _pausaSalvata=()=>({id:'b-track-1',time:199.45});"+
  "const _riallineaPausaReale=()=>true,_confermaRipresaAudio=()=>false;"+
  "const _bloccoRipresaAudio=null,_vuoleSuonare=false;"+
  "const updateProgressUI=(p,d)=>env.display={p,d};"+
  metadata+"return {run:handleMetadata,resume:()=>resumeAt};"
 )(env);
 metadataFn.run();
 assert.ok(Math.abs(env.audio.currentTime-199.45)<.05,
  "a pause near the end must not restart from zero");
 assert.equal(metadataFn.resume(),0);
 assert.equal(env.display.p,env.audio.currentTime);
 assert.match(app,/resumeAt=ripresa\.time>\.01\?ripresa\.time:0/);
 assert.match(app,/mb\.pausaPos\."\+profile/);
});
test("foreground recovery seeks the HTMLAudioElement and does not autoplay paused music",()=>{
 assert.match(app,/if\(typeof _riallineaPausaReale==="function"\)\s*_riallineaPausaReale\(\)/);
 assert.match(app,/a\.addEventListener\("canplay",\s*\(\) =>/);
 assert.match(app,/const pending=_ripristinoPausaAtteso/);
 const pause=excerpt(app,"function _pausaVolontaria(","function _segnaIntenzioneSono(");
 assert.match(pause,/setPlaybackState\("paused"\)/);
 assert.match(pause,/_memorizzaPausaCorrente\(\)/);
 assert.ok(pause.indexOf("audio.pause()")<pause.indexOf("_memorizzaPausaCorrente()"),
  "native iPhone pause must be applied before potentially slow storage writes");
 assert.match(app,/if\(\(audio\?\.paused&&!_vuoleSuonare\)\|\|_bloccoRipresaAudio\)/);
 assert.match(app,/const sec=Math\.max\(0,Math\.round/);
});

test("resume-before-metadata: iOS does not go silent while waiting for decoder seek",()=>{
 const code=excerpt(app,"function _pausaSalvata()","function updatePlayerHeight()");
 const state=new Map([["mb.pausaPos.Ste",{id:"b-track-55",time:125.375}]]);
 const env={audio:{currentTime:0,paused:true,readyState:0,duration:240,
  seeking:false,muted:false},state};
 const run=new Function("e",
  "let audio=e.audio,currentId='b-track-55',profile='Ste';"+
  "let _pausaCheckpoint=null,_vuoleSuonare=false,_pausaEsplicita=true;let _ripresaAvvio=null;const _segnaAttivitaSessione=()=>{};"+
  "const LS={get:(k,d)=>e.state.has(k)?e.state.get(k):d,"+
   "set:(k,v)=>e.state.set(k,v)};"+
  "const _usaControlliNativiIos=()=>true;"+
  "const totalDuration=()=>audio.duration;"+
  "const updateProgressUI=(t,d)=>{e.display=t};"+
  "const profileState=()=>({last:currentId,time:125.375});"+
  "const writeProfileState=()=>{};"+
  code+
  "return {gate:_preparaRipresaAudio,seek:_riallineaPausaReale,"+
   "release:_confermaRipresaAudio,inspect:()=>_bloccoRipresaAudio};"
 )(env);
 assert.equal(run.gate(),true);
 assert.equal(env.audio.muted,false,"never silence the iPhone decoder during a seek");
 assert.equal(run.seek(),false,"no metadata: cannot seek yet");
 env.audio.readyState=2;
 assert.equal(run.seek(),true);
 assert.equal(env.audio.currentTime,125.375);
 assert.equal(run.release(),true);
 assert.equal(env.audio.muted,false);
 assert.equal(run.inspect(),null);
 assert.equal(env.display,125.375);
});
test("iPhone pause during delayed decoder restore retains original timestamp",()=>{
 const code=excerpt(app,"function _pausaSalvata()","function updatePlayerHeight()");
 const map=new Map([["mb.pausaPos.Ste",{id:"b-track-8",time:62.4}]]);
 const env={audio:{currentTime:.4,paused:true,readyState:0,
   seeking:false,muted:false,duration:180},map,writes:[]};
 const run=new Function("e",
  "let audio=e.audio,currentId='b-track-8',profile='Ste';"+
  "let _pausaCheckpoint=null,_vuoleSuonare=false,_pausaEsplicita=true;let _ripresaAvvio=null;const _segnaAttivitaSessione=()=>{};"+
  "const LS={get:(k,d)=>e.map.has(k)?e.map.get(k):d,"+
   "set:(k,v)=>e.map.set(k,v)};"+
  "const _usaControlliNativiIos=()=>true;"+
  "const totalDuration=()=>audio.duration;"+
  "const updateProgressUI=()=>{};"+
  "const profileState=()=>({last:currentId,time:62.4});"+
  "const writeProfileState=(p,v)=>e.writes.push(v);"+
  code+
  "return {start:_preparaRipresaAudio,pause:_memorizzaPausaCorrente,"+
   "stop:_annullaBloccoRipresaAudio};"
 )(env);
 run.start();assert.equal(env.audio.muted,false);
 run.pause();run.stop();
 assert.equal(env.audio.muted,false);
 assert.equal(map.get("mb.pausaPos.Ste").time,62.4);
 assert.equal(map.get("mb.playback.Ste").time,62.4);
});
test("iOS canplay, seeked and changing songs settle outstanding restore",()=>{
 assert.match(app,/else if\(\(a\.paused&&!_vuoleSuonare\)\|\|_bloccoRipresaAudio\)/);
 assert.match(app,/a\.addEventListener\("canplay",\s*\(\) =>/);
 assert.match(app,/if\(audio\.readyState<2\|\|audio\.seeking/);
 assert.match(app,/_annullaBloccoRipresaAudio\(\);\s*_pausaCheckpoint=null/);
 assert.match(app,/_annullaBloccoRipresaAudio\(\);\s*_pausaCheckpoint=null;\s*_ripristinoPausaAtteso=null;/);
 assert.match(app,/_preparaRipresaAudio\(\);\s*_riallineaPausaReale\(\)/);
});

test("restoring a paused iPhone song never traps audio output muted",()=>{
 const code=excerpt(app,"function _pausaSalvata()","function updatePlayerHeight()");
 const state=new Map([["mb.pausaPos.Ste",{id:"b-track-22",time:82.625}]]);
 const player={currentTime:0,paused:true,readyState:0,duration:200,
   seeking:false,muted:false};
 const context={player,state};
 const runtime=new Function("e",
  "let audio=e.player,currentId='b-track-22',profile='Ste',resumeAt=0;"+
  "let _pausaCheckpoint=null,_vuoleSuonare=false,_pausaEsplicita=true;let _ripresaAvvio=null;const _segnaAttivitaSessione=()=>{};"+
  "const LS={get:(k,d)=>e.state.has(k)?e.state.get(k):d,"+
   "set:(k,v)=>e.state.set(k,v)};"+
  "const _usaControlliNativiIos=()=>true;"+
  "const totalDuration=()=>audio.duration,updateProgressUI=()=>{};"+
  "const profileState=()=>({last:currentId,time:82.625});"+
  "const writeProfileState=()=>{};"+
  code+
  "return {start:_preparaRipresaAudio,confirm:_confermaRipresaAudio,"+
   "gate:()=>_bloccoRipresaAudio,resume:()=>resumeAt};"
 )(context);
 assert.equal(runtime.start(),true);
 assert.equal(player.muted,false,"missing metadata must not make ALL playback silent");
 assert.equal(runtime.resume(),82.625,"seek must be retried when metadata arrives");
 assert.equal(runtime.confirm(),false);
 assert.equal(player.muted,false);
 player.readyState=2;
 player.currentTime=82.625;
 assert.equal(runtime.confirm(),true);
 assert.equal(player.muted,false);
 assert.equal(runtime.gate(),null);
});
test("iOS seek gate expires harmlessly without muting when Safari never completes range load",()=>{
 const source=excerpt(app,"function _preparaRipresaAudio()",
   "let _ripristinoPausaAtteso=null");
 assert.doesNotMatch(source,/audio\.muted=true/);
 assert.match(source,/Date\.now\(\)-Number\(gate\.started\|\|0\)>6500/);
 assert.match(source,/_annullaBloccoRipresaAudio\(\)/);
 assert.match(source,/resumeAt=target/);
 assert.match(app,/const _avvioImmediato = autoplay \? doPlay\(\) : null/);
});

test("DJ index bypasses stale JSON cache while preserving music cache",()=>{
 const fresh=sw.indexOf("if (/\\/dj-deep-analysis\\.json$/i.test(url.pathname))");
 const generic=sw.indexOf("const isCore = CORE_EXT.some");
 assert.ok(fresh>=0&&fresh<generic);
 assert.ok(sw.includes('cache:"no-cache",credentials:"same-origin"'));
 assert.ok(sw.includes("event.waitUntil(job.then(()=>persistence)"),
   "DJ index cache persistence keeps the worker alive");
 assert.ok(sw.includes("const CACHE_DJ_INDEX = CACHE_PREFIX + \"-dj-index\""),
   "DJ index survives app-version cache rotation");
 assert.ok(sw.includes("const saved=await cache.match(key)"),
   "read persisted analysis before downloading megabytes");
 assert.ok(sw.includes("if(saved?.status===200&&!revalidate)"),
   "ordinary index reads retain cache priority; deliberate new-track revalidation fetches fresh metadata");
 assert.ok(sw.includes("Date.now()-previous<60*60*1000"),
   "no repeated 5 MB DJ re-download during offline batches");
});

// Regression: the iPhone's two saved-MP3 transfers must take priority over
// optional DJ analysis, without dropping existing downloaded tracks.
test("offline downloads take priority without deleting saved music",()=>{
 const mix=fs.readFileSync(path.join(__dirname,"..","mix-intelligente.js"),"utf8");
 assert.ok(app.includes("const concurrency=2;"));
 assert.ok(app.includes("window.MusicBoxMix?.pauseForOffline?.()"));
 assert.ok(app.includes("window.MusicBoxMix?.resumeAfterOffline?.()"));
 assert.ok(mix.includes("offlineTransferPriority=true"));
 assert.ok(mix.includes("deepTransferController?.abort()"));
 assert.ok(mix.includes("offlineTransferPriority=false"));
 assert.ok(sw.includes("key !== CACHE_DJ_INDEX"));
 assert.ok(sw.includes("key !== cacheInfoName()"));
});

test("iPhone DJ retries a bounded wider intro before requesting a full MP3",()=>{
 const mix=fs.readFileSync(path.join(__dirname,"..","mix-intelligente.js"),"utf8");
 assert.ok(mix.includes('"Range":"bytes=0-786431"'));
 assert.ok(mix.includes('"Range":"bytes=0-2097151"'));
 assert.ok(mix.includes('mobileClipMetrics.method="HTTP 206 · intro estesa"'));
 assert.ok(mix.includes("setTimeout(()=>ctrl.abort(),55000)"));
 assert.ok(mix.includes("remaining>95||remaining<6"));
});

test("large HTTP 200 fallback keeps only a bounded iPhone preview and cancels the rest",async()=>{
 const mix=fs.readFileSync(path.join(__dirname,"..","mix-intelligente.js"),"utf8");
 const code=excerpt(mix,"async function decodeMobileIntroRange(","async function decode(track,needClip=false)");
 let read=0,cancelled=0,decoded=0;
 const input={
  fetch:async()=>({ok:true,status:200,
   headers:new Headers({"content-length":"14000000"}),
   body:{getReader:()=>({
    read:async()=>{read++;return {done:false,value:new Uint8Array(300000).fill(4)}},
    cancel:async()=>{cancelled++}
   })}
  }),
  Offline:class {async decodeAudioData(buf){decoded++;return {duration:12}}}
 };
 const init="const document={hidden:false},djPlaybackEpoch=0,djFetchControllers=new Set();"+
  "const cache=new Map(),mobileIntroClips=new Map(),mobileClipRetryAt=new Map();"+
  "const mobileClipMetrics={ranges:0,fullFetches:0,successes:0,errors:0,method:'',lastError:''};"+
  "let mobileClipFailure=null,offlineTransferPriority=false;"+
  "const bridge=()=>null,mobileDJMayWork=()=>true;"+
  "const rememberMobileClip=(key,b)=>mobileIntroClips.set(key,b);"+
  "const withValidatedVoice=x=>x;"+
  "const fetch=(...args)=>r.fetch(...args);"+
  "const window={OfflineAudioContext:r.Offline};";
 const run=new Function("r",init+code+"return decodeMobileIntroRange;")(input);
 const sample={duration:192,bpm:129};
 const result=await run("https://example.com/large.mp3","large",sample,0);
 assert.equal(result,sample);
 assert.equal(decoded,1);
 assert.equal(cancelled,1,"cancel the unused rest of a large remote MP3");
 assert.ok(read<=8,"no unbounded full-MP3 memory use");
});
test("mobile DJ status does not promise a preview when the pair has no safe cue",()=>{
 const mix=fs.readFileSync(path.join(__dirname,"..","mix-intelligente.js"),"utf8");
 const status=excerpt(mix,"function updateMobileStatus()","function draw()");
 assert.ok(status.indexOf('else if(!plan||plan.kind==="cut")')<
           status.indexOf('else if(!clip)status'));
 assert.ok(status.includes("plan.pulseUnderlay"));
});

test("Safari complete 8.5MB MP3 retries after its short prefix cannot decode",async()=>{
 const mix=fs.readFileSync(path.join(__dirname,"..","mix-intelligente.js"),"utf8");
 const code=excerpt(mix,"async function decodeMobileIntroRange(","async function decode(track,needClip=false)");
 let calls=0,decoded=0,cancelled=0;
 const r={
  fetch:async()=>{
   calls++;
   if(calls===1)return {ok:true,status:200,headers:new Headers({"content-length":"8500000"}),
    body:{getReader:()=>({read:async()=>({done:false,value:new Uint8Array(400000)}),
     cancel:async()=>{cancelled++}})}};
   return {ok:true,status:200,headers:new Headers({"content-length":"8500000"}),
    body:null,arrayBuffer:async()=>new ArrayBuffer(8500000)};
  },
  Offline:class {async decodeAudioData(bytes){
   decoded++;if(bytes.byteLength<5000000)throw Error("Safari requires complete MP3");
   return {duration:165};
  }}
 };
 const init="const document={hidden:false},djPlaybackEpoch=0,djFetchControllers=new Set();"+
  "const cache=new Map(),mobileIntroClips=new Map(),mobileClipRetryAt=new Map();"+
  "const mobileClipMetrics={ranges:0,fullFetches:0,successes:0,errors:0,method:'',lastError:''};"+
  "let mobileClipFailure=null,offlineTransferPriority=false;"+
  "const bridge=()=>({audio:()=>({paused:false,seeking:false,readyState:4,buffered:{length:0}})});"+
  "const mobileDJMayWork=()=>true;"+
  "const rememberMobileClip=(key,b)=>mobileIntroClips.set(key,b);"+
  "const withValidatedVoice=v=>v;"+
  "const fetch=(...args)=>r.fetch(...args);"+
  "const window={OfflineAudioContext:r.Offline};";
 const load=new Function("r",init+code+"return decodeMobileIntroRange;")(r);
 const deep={duration:165,bpm:120};
 assert.equal(await load("https://example.com/audio.mp3","audio",deep,0),deep);
 assert.equal(decoded,2);
 assert.equal(cancelled,1);
 assert.equal(calls,2);
});
test("Safari preview gate allows normal readyState 3 with 3 seconds buffered",()=>{
 const mix=fs.readFileSync(path.join(__dirname,"..","mix-intelligente.js"),"utf8");
 assert.ok(mix.includes("return audio.readyState>=4||ahead>=(audio.readyState===2?8:3);"));
});


test("Safari fallback decode accepts readyState 2 only with a deep playback buffer",()=>{
  const mix=fs.readFileSync(path.join(__dirname,"..","mix-intelligente.js"),"utf8");
  const from=mix.indexOf("const playing=bridge()?.audio?.();");
  const fallback=mix.slice(from,mix.indexOf("// Reuse a complete MP3 saved offline",from));
  assert.ok(from>0,"bounded fallback gate present");
  assert.ok(fallback.includes("playing.readyState<2"),
    "WebKit state 2 must not permanently prevent fallback when music is playing");
  assert.ok(fallback.includes("playing.readyState<4&&ahead<12"),
    "fallback full-file requests still need at least 12 buffered seconds");
  assert.ok(fallback.includes('conn?.saveData'),
    "data saver must retain priority over optional DJ decode");
});

test("iPhone lock-screen pause and play retain active media and recover a discarded decoder",()=>{
 const handlers={},events=[],metadata=[],changes=[];
 const player={paused:false,ended:false,src:"https://example.test/song.mp3",
  currentSrc:"https://example.test/song.mp3",currentTime:74,duration:200,error:null};
 const harness={
  player,handlers,events,metadata,changes,
  checkpoint:{id:"b-track-42",time:74.345}
 };
 const source=excerpt(app,"function _comandoMusicaEsterno(",'  window.addEventListener("musicbox-native-control"')+excerpt(app,"let _mediaSessionActionMode=","function totalDuration()");
 const run=new Function("r",
  `"use strict";
   const audio=r.player,currentId="b-track-42",tracks=[{id:"b-track-42"}];
   const window={MusicBoxRoom:{isActive:()=>false}};
   const navigator={mediaSession:{metadata:null,setActionHandler:(name,fn)=>r.handlers[name]=fn}};
   const MediaMetadata=class {constructor(values){r.metadata.push(values)}};
   const current=()=>({title:"Song",artist:"Singer"});
   const _audioRecapPerSistema=()=>null;let _ultimaPosizioneSchermo=0;
   const APP_NAME="Music Box";
   const _configuraSessioneAudio=()=>{},_copertinaPerSchermo=()=>"",
    _titoloPerSchermo=s=>s,_titoloOriginalePerSchermo=()=>"",
    _artistaOriginalePerSchermo=()=>{},_aggiornaPosizioneSchermo=()=>{},
    _notificaStatoNativo=()=>{},setPlaybackState=s=>r.changes.push(s);
   const _riproduciVolontaria=external=>{r.events.push(["play",external]);audio.paused=false};
   const _pausaVolontaria=()=>{r.events.push(["pause"]);audio.paused=true};
   const _pausaSalvata=()=>r.checkpoint;
   const playById=(id,autoplay,time)=>r.events.push(["rebuild",id,autoplay,time]);
   const playNext=()=>{},idBranoA=()=>null,prevIndex=()=>0,_chiudiAscolto=()=>{},
    updateProgressUI=()=>{};
   `+source+`
   updateMediaSession();
   return {updateMediaSession,session:navigator.mediaSession};
  `)(harness);
 assert.equal(typeof handlers.play,"function");
 assert.equal(typeof handlers.pause,"function");
 assert.equal(typeof handlers.stop,"function");
 const play=handlers.play;
 handlers.pause(); handlers.play(); run.updateMediaSession();
 assert.deepEqual(events,[["pause"],["play",true]]);
 assert.equal(handlers.play,play,"paused/resumed actions must not be re-registered");
 assert.equal(metadata.length,1,"same song must retain its MediaMetadata");
 assert.equal(run.session.playbackState,undefined,"mock does not pretend to own the OS state");
 player.src="";player.currentSrc="";player.error={code:2};
 handlers.play();
 assert.deepEqual(events.at(-1),["rebuild","b-track-42",true,74.345]);
});

test("rapid seeking gives the native decoder priority over DJ analysis",()=>{
 const djSource=fs.readFileSync(path.join(__dirname,"..","mix-intelligente.js"),"utf8");
 const tick=excerpt(djSource,"function tick(){"," onSeek:(reason)=>{");
 // Tick is explicitly short-circuited before computing the next song.
 assert.ok(tick.includes("audio.seeking||Date.now()<seekRecoveryUntil"));
 assert.ok(tick.indexOf("audio.seeking||Date.now()<seekRecoveryUntil")<
    tick.indexOf("const next=app?.mixNext()"));
 const seek=excerpt(djSource," onSeek:(reason)=>{"," onLibraryChange:(change)=>{");
 assert.match(seek,/seekRecoveryUntil=now\+1600/);
 assert.match(seek,/now-lastSeekCancelledAt<350/);
 assert.match(app,/function _saveSeekAfterDecoder\(\)/);
 assert.match(app,/scrubRect=progressBar.getBoundingClientRect\(\)/);
 assert.match(app,/pendingSeek = null;\s+_saveSeekAfterDecoder\(\)/);
 assert.ok(!excerpt(app,"function seekBy(delta)","async function exportTrack(").includes("    savePos();"));
});

test("seek uses preload and emits bounded network/decoder timing",()=>{
 assert.ok(app.includes('if (!existing) a.preload = "auto";'));
 assert.ok(app.includes('_misuraSeekAudio(audio,pendingSeek,"cursore")'));
 assert.ok(app.includes('_misuraSeekAudio(audio,t,"pulsante")'));
 assert.ok(app.includes('console.warn("[Music Box SEEK] buffering lento"'));
 assert.ok(app.includes('if(event?.target?.closest?.("#playerProgress,#btnSeekFor,#btnSeekBack"))return;'));
});
test("uncached MP3 ranges skip repeated CacheStorage misses without dropping offline fallback",()=>{
 assert.ok(sw.includes('const _streamRangeMisses=new Map();'));
 const segment=excerpt(sw,"async function cachedMusicResponse(event)","// Static shell refreshes");
 assert.ok(segment.indexOf("_streamRangeMisses.get(memoKey)")<segment.indexOf("findCachedMusic(event.request.url, profile)"));
 assert.ok(segment.includes('_streamRangeMisses.delete(memoKey)'));
 assert.ok(segment.includes("if(range){\n    _streamRangeMisses.set(memoKey,Date.now()+4000)"));
 assert.ok(segment.includes('const legacy = await findCachedMusic(event.request.url, profile, true)'));
});
