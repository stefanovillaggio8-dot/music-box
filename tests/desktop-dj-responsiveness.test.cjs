"use strict";
const test=require("node:test"),assert=require("node:assert/strict"),fs=require("node:fs"),path=require("node:path");
const dj=fs.readFileSync(path.join(__dirname,"..","mix-intelligente.js"),"utf8");
const app=fs.readFileSync(path.join(__dirname,"..","app.js"),"utf8");
function section(s,a,b){const i=s.indexOf(a),j=s.indexOf(b,i+a.length);
 assert.ok(i>=0&&j>i,"missing "+a);return s.slice(i,j);}
test("desktop vocal scan includes queued intro only when native playback has headroom",()=>{
 const code=section(dj,"function mayScanDesktopVoice(","function scheduleDeepVoice(");
 const policy=new Function("let mixing=false,active=null;"+code+"return mayScanDesktopVoice;")();
 const media={duration:180,currentTime:20,paused:false,seeking:false,
  readyState:4,buffered:{length:0}};
 const bridge={currentId:()=>"a",mixNext:()=>({id:"b"}),audio:()=>media};
 assert.equal(policy(bridge,{id:"a"}),true);
 assert.equal(policy(bridge,{id:"b"}),true);
 assert.equal(policy(bridge,{id:"c"}),false);
 media.readyState=2;assert.equal(policy(bridge,{id:"b"}),false);
 media.readyState=4;media.currentTime=105;
 assert.equal(policy(bridge,{id:"b"}),false);
 assert.equal(policy(bridge,{id:"a"}),true);
 media.currentTime=120;assert.equal(policy(bridge,{id:"a"}),false);
 media.currentTime=20;media.paused=true;assert.equal(policy(bridge,{id:"a"}),false);
 media.paused=false;media.seeking=true;assert.equal(policy(bridge,{id:"b"}),false);
});
test("heavy voice ML is delayed and single-flight on desktop",()=>{
 const code=section(dj,"function scheduleDeepVoice(","function toast(");
 assert.ok(code.includes("voiceJobs.size>=1"));
 assert.ok(code.includes("setTimeout(resolve,4500)"));
 assert.ok(code.includes("mayScanDesktopVoice(bridge(),track)"));
});
test("desktop library beat search yields event loop during large candidate comparisons",()=>{
 const code=section(dj,"async function intelligentShuffle(","let shuffleBusy=");
 assert.ok(code.includes("if(++batchCount%24===0)"));
 assert.ok(code.includes("await new Promise(resolve=>setTimeout(resolve,0))"));
 assert.ok(!code.includes("if(isIOS&&++batchCount%24===0)"));
});
test("normal desktop preloader never duplicates the active DJ audio preview",()=>{
 const code=section(app,"function _preparaIlSuccessivo(id) {","let _timerRiprove = null;");
 assert.ok(code.includes("if (_usaControlliNativiIos()) return;"));
 assert.ok(code.includes("if (window.MusicBoxMix?.isEnabled?.()) return;"));
});
test("console explains matching outcomes with explicit candidate counts",()=>{
 assert.ok(dj.includes('scored.length+" beat verificati'));
 assert.ok(!dj.includes('console.info("[Music Box DJ] Ricerca beat in libreria",shuffleLastDecision)'));
});


test("desktop fades in next song only after proven digital silence",()=>{
 const start=dj.indexOf("function desktopSilentTailBridge(");
 const end=dj.indexOf("function continuityFallback(",start);
 assert.ok(start>=0&&end>start);
 const safe=new Function("isIOS","hasImmediateMusicalIntro","musicalIntroEntry",
  dj.slice(start,end)+"return desktopSilentTailBridge;")(false,()=>true,()=>0);
 const a={duration:180,last:176,confidentTail:true,protectedEnding:false};
 const p=safe(a,{introDrive:.7},180);
 assert.ok(p);
 assert.equal(p.certifiedSilentBridge,true);
 assert.equal(p.kind,"soft");
 assert.equal(p.score,null);
 assert.ok(p.begin>=a.last+.3&&p.end<180);
 assert.equal(safe({...a,protectedEnding:true},{},180),null);
 assert.equal(safe({...a,confidentTail:false},{},180),null);
 assert.equal(safe({...a,lastLyricAt:175.8},{},180),null);
 assert.equal(safe({...a,last:179},{},180),null);
});
test("desktop prefers a certified silent bridge to a dry cut",()=>{
 assert.match(dj,/const silentBridge=!isIOS&&a&&b/);
 assert.match(dj,/chosen&&chosen.kind!=="cut"\?chosen:null/);
 assert.match(dj,/certifiedQuietAlternative\|\|certifiedSilentBridge/);
 assert.match(dj,/cue\.certifiedSilentBridge===true&&cue\.kind==="soft"/);
});

test("missing track analysis schedules bounded DJ retry without approving unsafe pairs",()=>{
 assert.match(dj,/plannedFor===next\.id&&!plan&&lastPlanMissing&&planRetryCount<4/);
 assert.match(dj,/epoch!==planEpoch/);
 assert.match(dj,/lastPlanMissing=!\(a&&b\)/);
 assert.match(dj,/planWaitingAnalysis:!!lastPlanMissing/);
});
test("current release prioritizes final-impact before postlude",()=>{
 const app=fs.readFileSync(path.join(__dirname,"..","app.js"),"utf8");
 const html=fs.readFileSync(path.join(__dirname,"..","index.html"),"utf8");
 const sw=fs.readFileSync(path.join(__dirname,"..","sw.js"),"utf8");
 const version=JSON.parse(fs.readFileSync(path.join(__dirname,"..","versione.json"),"utf8")).versione;
 assert.match(version,/^\d+\.\d+$/);
 const revision=version.replace(".","");
 assert.ok(app.includes('const APP_VERSION = "'+version+'"'));
 assert.ok(html.includes('mix-intelligente.js?v='+revision));
 assert.ok(html.includes('app.js?v='+revision),
  'iPhone and PC must reload the matching player version');
 assert.ok(sw.includes('spotifynonavraiimieisoldi-v'+revision));
 assert.ok(dj.includes('certifiedImpact||(chosen&&chosen.kind!=="cut"?chosen:null)'),
  "plan must prefer final beat over the quiet postlude");
 assert.ok(dj.includes('const choicePool=scored.length?scored:partialScored.length?partialScored:impactScored.length?impactScored:'),
  "auto selector must prefer the final-beat successor");
 assert.ok(dj.includes("plan.measuredFinalImpact===true"),
  "measured beat must use the precision timer");
 assert.ok(dj.includes("finalImpactAt:Number.isFinite(plan?.finalImpactAt)?plan.finalImpactAt:null"),
  "diagnostics must disclose actual final-impact timing");
});

test("real final-beat release joins before encoded silence, without losing the instrumental ending",()=>{
 const code=section(dj,"function rhythmicReleaseBeatBridge(","function verifiedRhythmicGridBridge(");
 const validators=section(dj,"function iphoneBeatPairCertified(","function iphoneQuietReleaseCertified(");
 const api=new Function("rhythmicGridEvidence","onsetPairAgreement",
  "hasImmediateMusicalIntro","musicalIntroEntry","onsetGridPhase","clamp",
  validators+code+"return {plan:rhythmicReleaseBeatBridge,pc:desktopBeatPairCertified,ios:iphoneBeatPairCertified};"
 )(
  (_,b)=>b?.badHarmony?null:{longCompatible:true,score:.91,tempo:1,groove:.9},
  (_,b)=>({certified:!b?.offBeat}),
  ()=>true,()=>0,()=>0,(n,min,max)=>Math.max(min,Math.min(max,n))
 );
 const a={duration:200,last:196,bpm:120,lastLyricAt:171,
  confidentTail:true,protectedEnding:false,
  dropRelease:{lastImpactAt:193.4,releaseAt:194.25,score:.87,quietLevel:.1}};
 const b={bpm:120,safeIntroAt:0,firstLyricAt:8,firstVoiceAt:9};
 const cue=api.plan(a,b,200);
 assert.equal(cue?.kind,"beat");
 assert.equal(cue?.measuredRhythmicRelease,true);
 assert.ok(cue.begin<a.dropRelease.lastImpactAt-1.1,
  "incoming beat must begin while old percussion is still playing");
 assert.ok(cue.end<a.duration-3.5,
  "the transition must finish before digital silence, not at EOF");
 assert.ok(cue.end>a.last&&cue.preserveTail===true,
  "preserve the original decay through its final audible sound");
 assert.ok(api.pc(a,b,cue)&&api.ios(a,b,cue),
  "both devices must certify the same measured release");
 assert.equal(api.plan({...a,lastLyricAt:190},b,200),null,
  "late vocal phrasing must never be overlaid");
 assert.equal(api.plan({...a,lastLyricAt:undefined},b,200),null,
  "no vocal evidence is not proof of an instrumental ending");
 assert.equal(api.plan(a,{...b,offBeat:true},200),null,
  "similar BPM cannot hide incompatible actual beat onsets");
 assert.equal(api.plan(a,{...b,badHarmony:true},200),null,
  "unrelated chord boundaries must never mix");
 assert.equal(api.pc(a,b,{...cue,begin:194.8}),false,
  "a mix started after the last actual beat is not beatmatched");
});

test("a measured early musical decay outranks a proposed late soft fade without overriding real beats",()=>{
 const selector=section(dj,"const latePlannedSoft=Boolean(candidate&&",
  "function transition(a,b,actualDuration){");
 assert.ok(selector.includes('["soft","fade","rise","continuity"].includes(candidate.kind)'),
  "only late non-beat plans may be replaced");
 assert.ok(selector.includes("candidate.begin>a.dropRelease.releaseAt+1.2"),
  "the replacement must be measurably earlier");
 assert.ok(selector.includes("certifiedNeutralBridge(a,b,dur)"),
  "the early release must independently pass the existing strict safety gate");
 assert.ok(selector.includes("certifiedQuietAlternative.begin+.65<candidate.begin"),
  "a nearly identical cue should not be churned");
 assert.ok(selector.includes("chosen=certifiedQuietAlternative"),
  "the selected cue must actually be promoted");
 assert.ok(selector.includes('realBeat||certifiedImpact||'),
  "an already approved musical beat always retains priority");
});

test("earlier four-second real beat windows can mix before the last impact without clipping lyrics",()=>{
 const body=section(dj,"function alignedEarlyOnsetAgreement(","function rhythmicReleaseBeatBridge(");
 // The isolated fixture must include the shipped local PCM helper even
 // though this legacy synthetic sample has no new measured timestamps.
 const local=section(dj,"function measuredLocalBeatGrid(","function measuredPulseAlignment(");
 const make=new Function("env",
  "const {clamp,hasImmediateMusicalIntro,camelotMatch,musicalIntroEntry,"+
  "onsetGridPhase,similarNotes,grooveAgreement,onsetPeriodicity,hasReliableHarmony}=env;"+
  "const beatBearingIntro=(b,min)=>Number(b?.introDrive)>=min;"+
  local+body+"return earlyMatchedBar;");
 const env={
  clamp:(x,a,b)=>Math.max(a,Math.min(b,x)),
  hasImmediateMusicalIntro:()=>true,
  camelotMatch:()=>({weight:.5,score:.9}),
  musicalIntroEntry:()=>0,
  onsetGridPhase:()=>0,
  similarNotes:()=>({matches:true,focused:.90,phrase:.85}),
  grooveAgreement:()=>({score:.9,correlation:.70}),
  onsetPeriodicity:()=>.72,
  hasReliableHarmony:()=>true
 };
 const plan=make(env);
 const beatProfile=Array.from({length:96},(_,i)=>i%12===0?2:.05);
 const a={duration:200,last:198,bpm:120,beatConfidence:.8,
  protectedEnding:false,lastLyricAt:172,voiceModel:"checked",
  voiceScannedEnd:198,
  outroOnsetWindows:[{start:190,end:194,onset:beatProfile,
    groove:Array(32).fill(.6),notes:Array(12).fill(.09),levelRatio:.7}]};
 const b={bpm:120,beatConfidence:.8,introDrive:.8,
  introOnset:beatProfile,firstLyricAt:20};
 const cue=plan(a,b,200);
 assert.ok(cue&&cue.kind==="beat", "must recognize certified earlier musical bars");
 assert.equal(cue.earlyBeatJoin,true);
 assert.ok(cue.earlyOnsetAgreement>=.62,
  "the actual shifted PCM rhythmic accents must match in both halves");
 assert.ok(cue.begin<a.last-6&&cue.end>=a.last-.2,
  "start before final beat but preserve the entire original ending");
 assert.equal(plan({...a,lastLyricAt:188},b,200),null,
  "late original lyrics forbid an early overlay");
 assert.equal(plan({...a,lastLyricAt:undefined,voiceModel:null},b,200),null,
  "unknown vocal safety cannot be guessed");
 assert.equal(plan(a,{...b,firstLyricAt:4},200),null,
  "incoming vocals must not overlap the first song");
 assert.equal(plan({...a,outroOnsetWindows:[]},b,200),null,
  "older indexes fall back safely, with no invented early beats");
 assert.equal(plan(a,b,190),null,"incorrect decoded duration vetoes a mix");
 assert.equal(plan(a,{...b,bpm:85},200),null,
  "tempo-incompatible music cannot be aligned by a simple fade");
 assert.equal(plan(a,b,200)?.preserveTail,true);
 assert.equal(plan(a,{...b,introOnset:Array.from({length:96},
  (_,i)=>i%6===0?2:.05)},200),null,
  "a dense competing rhythm is not the same drum pattern");
 assert.equal(plan(a,{...b,introOnset:Array.from({length:96},
  (_,i)=>i%12===6?2:.05)},200),null,
  "a similar BPM with off-beat percussion is NOT a synchronized musical beat");
 assert.match(dj,/librosa-onsets-chroma-rms-v4-windows/,
  "new indexed beat windows must be loaded on both desktop and iPhone");
});

test("headphone Play starts native media before seek and storage",()=>{
 const code=section(app,"function _riproduciVolontaria(","async function togglePlay()");
 const trace=[];
 const make=()=>new Function("env",
  'const {window,audio,trace}=env;const _ripresaAvvio=null;let _remoteIosPlayGeneration=0;const _usaControlliNativiIos=()=>false,currentId="track";'+
  'let _pausaEsplicita=true,_vuoleSuonare=false,_ultimoScorrimento=0,'+
  '_silenziDiFila=0,_timerRiprove=null,_timerAiuto=null;'+
  'const _segna=()=>trace.push("log"),'+
  '_preparaRipresaAudio=()=>trace.push("prepare-seek"),'+
  '_riallineaPausaReale=()=>trace.push("seek"),'+
  '_segnaIntenzioneSono=()=>trace.push("storage"),'+
  'doPlay=()=>{trace.push("native-play");return Promise.resolve(true)};'+
  code+'return _riproduciVolontaria;')({
   window:{MusicBoxRoom:{isActive:()=>false}},
   audio:{paused:true},trace
  });
 make()(true);
 assert.deepEqual(trace,["native-play","storage"]);
 trace.length=0;
 make()(false);
 assert.deepEqual(trace.slice(0,4),["log","prepare-seek","seek","native-play"]);
 assert.ok(app.includes('return _riproduciVolontaria(true);'));
 assert.ok(app.includes('setHandler("play", () => _comandoMusicaEsterno("play"));'));
});

test("iPhone early matched beats wait for Web Audio's exact grid",()=>{
 const code=section(dj,
  '  const maxBeatWait=',
  '  const startedAt=ctx.currentTime+delay;');
 const wait=new Function("p","phase","period","syncMeasured","secondsLeft",
  'let mobileMixLastBlocker="";'+code+'return delay;');
 assert.equal(wait({kind:"beat",measuredBeatBridge:true,fade:7},.41,.5,true,7),.41);
 assert.equal(wait({kind:"snap",measuredBeatBridge:true,fade:.8},.41,.5,true,2),false);
 assert.equal(wait({kind:"beat",measuredBeatBridge:true,fade:7},.41,.5,true,3),false);
 assert.equal(wait({kind:"beat",measuredBeatBridge:true,fade:7},.035,.5,true,7),.035);
});

test("iPhone pause keeps Now Playing metadata and native player bound",()=>{
 const body=section(app,"  function _pausaVolontaria() {",'  /* Ste: "riapro l\'app');
 const events=[];
 const fakeAudio={paused:false,pause(){this.paused=true;events.push("native-pause")}};
 const pause=new Function("env",
  "const {audio,events}=env;"+
  "const window={MusicBoxRoom:{isActive:()=>false},MusicBoxMix:{cancel:()=>events.push('cancel-dj')}};"+
  "let _pausaEsplicita=false,_vuoleSuonare=true,_silenziDiFila=0,"+
  "_timerRiprove=null,_timerAiuto=null;"+
  "const _chiudiAscolto=()=>events.push('stats'),"+
  "updateMediaSession=()=>events.push('now-playing'),"+
  "setPlaybackState=()=>events.push('state'),"+
  "syncPlayUI=()=>events.push('ui'),"+
  "_memorizzaPausaCorrente=()=>events.push('checkpoint'),"+
  "_segnaIntenzioneSono=()=>events.push('storage'),"+
  "_nascondiAiuto=()=>{},_segna=()=>{},_annullaRipresaAvvio=()=>{},_annullaInterruzioneIos=()=>{};"+
  body+"return {pause:_pausaVolontaria,flags:()=>({paused:_pausaEsplicita,wants:_vuoleSuonare})};")({audio:fakeAudio,events});
 pause.pause();
 assert.deepEqual(events.slice(0,4),["native-pause","stats","now-playing","state"],
  "iOS must see native pause and media metadata before storage");
 assert.ok(events.indexOf("storage")>events.indexOf("now-playing"));
 assert.deepEqual(pause.flags(),{paused:true,wants:false},
  "intent stays paused; no automatic re-play after leaving");
 pause.pause();
 assert.equal(events.filter(e=>e==="native-pause").length,1);
 assert.equal(events.filter(e=>e==="now-playing").length,1,
  "duplicate Safari pause event must not re-register the session");
});

test("backgrounding refreshes the real track media metadata before cloud state",()=>{
 const body=section(app,'document.addEventListener("visibilitychange", () => {\n  if (document.hidden) {',
  '/* Su alcuni telefoni la pagina viene "congelata"');
 assert.ok(body.includes('if (audio && currentId && !audio.ended) updateMediaSession();'));
 assert.ok(body.indexOf('updateMediaSession();')<body.indexOf('savePos();'));
 assert.ok(body.indexOf('updateMediaSession();')<body.indexOf('_salvaStatoCondiviso();'));
 assert.ok(body.includes('audio && !audio.paused && !audio.ended ? "playing" : "paused"'));
 const audioEvents=section(app,'a.addEventListener("pause", () => {','a.addEventListener("playing", () => {');
 assert.ok(audioEvents.includes('if (_pausaEsplicita && !_vuoleSuonare)'));
 assert.ok(audioEvents.includes('updateMediaSession();'));
});

test("iOS remote Play/Pause handlers remain registered with stable paused artwork",()=>{
 const code=section(app,'  let _mediaSessionActionMode="";','  function totalDuration() {');
 const installed=[],session={metadata:null,setActionHandler:(action,fn)=>installed.push({action,fn})};
 const el={paused:false,ended:false},room={isActive:()=>false};
 const get=new Function("e",
 'const {session,el,room}=e;const navigator={mediaSession:session},window={MusicBoxRoom:room};'+
 "const current=()=>({title:'Track',artist:'Artist'});let currentId='track-a',audio=el;"+
 "const APP_NAME='Music Box',_configuraSessioneAudio=()=>{},"+
 "_aggiornaPosizioneSchermo=()=>{},_notificaStatoNativo=()=>{},"+
 "_usaControlliNativiIos=()=>true,_copertinaPerSchermo=()=>'',"+
 "_titoloPerSchermo=value=>String(value||''),_originaleDi=()=>null,_titoloOriginalePerSchermo=()=>'',_artistaOriginalePerSchermo=()=>'';"+
 "const _riproduciVolontaria=()=>{},_pausaVolontaria=()=>{},playById=()=>{},"+
 "playNext=()=>{},prevIndex=()=>{},idBranoA=()=>{},_chiudiAscolto=()=>{},"+
 "updateProgressUI=()=>{},setPlaybackState=s=>{session.playbackState=s};"+
 "const tracks=[],_audioRecapPerSistema=()=>null;let _ultimaPosizioneSchermo=0;class MediaMetadata{constructor(x){Object.assign(this,x)}};"+
 code+"return {update:updateMediaSession,setRoom:v=>{room.isActive=()=>v}};"
 )({session,el,room});
 get.update();
 assert.ok(installed.some(x=>x.action==='play'&&
  (x.fn===null||typeof x.fn==='function')));
 assert.ok(installed.some(x=>x.action==='pause'&&
  (x.fn===null||typeof x.fn==='function')));
 const same=session.metadata,count=installed.length;
 el.paused=true;get.update();
 assert.equal(session.metadata,same);
 assert.equal(installed.length,count,'do not re-register MediaRemote on pause');
 assert.equal(session.playbackState,'paused');
 get.setRoom(true);get.update();
 assert.ok(installed.slice(count).some(x=>x.action==='play'&&typeof x.fn==='function'));
});

test("iOS native resume restores paused intent without reviving stale events",()=>{
 const code=section(app,'    a.addEventListener("play", () => {','a.addEventListener("pause", () => {');
 function run(paused,changing,ios){
  const listeners={},calls={pause:0,updated:0};
  const a={paused,ended:false,_mbCambioBrano:changing,
   pause(){this.paused=true;calls.pause++},addEventListener:(k,fn)=>{listeners[k]=fn}};
  const api=new Function("ctx",
   "const {a,calls,listeners}=ctx;let audio=a,_pausaEsplicita=true,"+
   "_vuoleSuonare=false,_ultimoScorrimento=0;"+
   "const window={MusicBoxRoom:{isActive:()=>false,shouldPlay:()=>true}},"+
   "_usaControlliNativiIos=()=>ctx.ios,_segnaIntenzioneSono=()=>{},"+
   "_configuraSessioneAudio=()=>{},_segna=()=>{},syncPlayUI=()=>{},"+
   "updateMediaSession=()=>{calls.updated++},setPlaybackState=()=>{},"+
   "_iniziaAscolto=()=>{},_notificaStatoNativo=()=>{};"+
   code+"return {run:()=>listeners.play(),state:()=>({explicit:_pausaEsplicita,wants:_vuoleSuonare})};"
  )({a,calls,listeners,ios});
  api.run();return {state:api.state(),calls};
 }
 assert.deepEqual(run(false,false,true).state,{explicit:false,wants:true});
 assert.equal(run(false,false,true).calls.pause,0);
 assert.deepEqual(run(true,false,true).state,{explicit:true,wants:false});
 assert.equal(run(true,false,true).calls.pause,1);
 assert.deepEqual(run(false,true,true).state,{explicit:true,wants:false});
 assert.deepEqual(run(false,false,false).state,{explicit:true,wants:false});
});

test("adaptive beat analysis finds measured kicks below old hard-coded peak threshold",()=>{
 const fingerprint=section(dj,"function onsetPairAgreement(","function iphoneBeatPairCertified(");
 const compare=new Function(fingerprint+"return onsetPairAgreement;")();
 const a=Array(96).fill(-.80),b=Array(96).fill(-.73);
 for(const i of [8,20,32,44,56,68,80,92])a[i]=.84;
 for(const i of [9,21,33,45,57,69,81,93])b[i]=.91;
 const result=compare({outroOnset:a},{introOnset:b});
 assert.equal(result?.certified,true,"multiple real low-amplitude attacks should align");
 assert.equal(result?.method,"prominence","legacy hard 1.2 threshold would miss these");
 assert.ok(Math.abs(result.lagMs-4000/96)<1);
 const flat=Array(96).fill(-.5);
 assert.equal(compare({outroOnset:flat},{introOnset:b}),null,
  "constant background noise is not independent rhythm evidence");
 const isolated=Array(96).fill(-.73);isolated[9]=.91;isolated[69]=.91;
 assert.equal(compare({outroOnset:a},{introOnset:isolated})?.certified,false,
  "two isolated transients cannot authorize a musical cut");
});

test("negative-normalized real MP3 attacks survive beat-phase shifts without inventing a match",()=>{
 const code=section(dj,"function onsetPairAgreement(","function iphoneBeatPairCertified(");
 const compare=new Function(code+"return onsetPairAgreement;")();
 // The source and next MP3 contain the SAME five measured kick attacks
 // in both 2-second halves. Their decoded windows start 7/24 s apart.
 const outgoing=Array.from({length:96},()=>-.42),
       incoming=Array.from({length:96},()=>-.37);
 for(const k of [8,20,32,44,56,68,80,92])outgoing[k]=2.8;
 for(const k of [15,27,39,51,63,75,87])incoming[k]=2.7;
 const result=compare({outroOnset:outgoing},{introOnset:incoming});
 assert.ok(result?.certified===true);
 assert.ok(Math.abs(result.lagMs-7*4000/96)<1);
 assert.ok(result.firstHalf>=.4&&result.secondHalf>=.4);
 assert.ok(result.matchedHits>=3);
 const weak=Array.from({length:96},()=>-.4);
 weak[15]=2.7;weak[75]=2.7;
 assert.equal(compare({outroOnset:outgoing},{introOnset:weak})?.certified,false,
  "only two coincident kicks are not a verified beat pattern");
 const unrelated=Array.from({length:96},(_,i)=>i%11===0?2.8:-.4);
 assert.equal(compare({outroOnset:outgoing},{introOnset:unrelated})?.certified,false,
  "unrelated off-grid hits must not be described as matching beats");
});

test("DJ only reorders certified or harmonically compatible songs; weak rhythms remain diagnostic",()=>{
 const sectionText=section(dj,"async function intelligentShuffle(","let shuffleBusy=");
 assert.doesNotMatch(sectionText,/rhythmOrderScored\.length\?rhythmOrderScored:\[\]/);
 assert.match(sectionText,/rhythmOrderCandidates:rhythmOrderScored\.length/);
 assert.match(sectionText,/rhythm\.score>=\.62&&ratio>=\.945/);
 assert.match(sectionText,/mixSelectShuffle\(\{fromId,initialFirst,pickId:best\.track\.id\}\)/);
 assert.match(sectionText,/groove misurato \(nessuna sovrapposizione autorizzata\)/);
 assert.match(dj,/(?:const|let) musicallyPlayable=!!cue&&musicallyCompatibleOverlay/);
 assert.match(dj,/if\(!verified\)\{/);
});

test("measured quiet postlude can hand off before MP3 EOF only after verified vocals",()=>{
 const source=section(dj,"function certifiedSettledTailHandoff(","// Desktop-only safety net");
 const handoff=new Function(source+"return certifiedSettledTailHandoff;")();
 const release={lastImpactAt:154,releaseAt:154.5,score:.84,quietLevel:.14};
 const measured={duration:172,last:163.5,protectedEnding:false,
  dropRelease:release,voiceModel:"YAMNet",voiceScannedEnd:164,lastVoiceAt:147};
 assert.equal(handoff(measured,172,163.8,null),true);
 assert.equal(handoff({...measured,voiceModel:null},172,163.8,null),false,
  "no vocal proof must not shorten a track");
 assert.equal(handoff({...measured,voiceModel:null},172,163.8,146),true,
  "verified early last lyric may protect the old song");
 assert.equal(handoff(measured,172,163.8,152),false,
  "late lyric veto overrides an earlier speech scan");
 assert.equal(handoff({...measured,protectedEnding:true},172,163.8,146),false);
 assert.equal(handoff({...measured,lastVoiceAt:159},172,163.8,146),false);
 assert.equal(handoff({...measured,dropRelease:{...release,quietLevel:.39}},172,163.8,146),false);
 assert.equal(handoff(measured,172,162,null),false,
  "never cut before the final measured musical sound");
 assert.equal(handoff({...measured,duration:190},172,163.8,146),false,
  "mismatched analysis version cannot authorize a cut");
});

test("desktop early measured tail handoff never overrides an active beat mix",()=>{
 const body=section(dj,' const mobileCueReady=reserveMobileSilentBridge(',' const silentFadeReady=');
 assert.match(body,/!isIOS&&!active&&!mixing&&!mobileActive/);
 assert.match(body,/certifiedSettledTailHandoff\(measuredEnding,audio\.duration/);
 assert.match(body,/quietDirectHandoff\(app,audio,id,next,entry/);
 assert.match(body,/ultimo evento musicale concluso e voce verificata/);
});

test("desktop beatmatch keeps the real drum speed through the audible overlap then eases to 1x",()=>{
 const code=section(dj,"function matchedTempoRate(","function desktopBeatStartDelay(");
 const rate=new Function("const clamp=(x,a,b)=>Math.max(a,Math.min(b,x));"+code+
  "return matchedTempoRate;")();
 for(const tempo of [.97,1.03]){
  assert.equal(rate(tempo,0),tempo);
  assert.equal(rate(tempo,.70),tempo);
  assert.equal(rate(tempo,1),1);
  const interim=rate(tempo,.86);
  assert.ok(interim>Math.min(tempo,1)&&interim<Math.max(tempo,1));
  let previous=rate(tempo,.72);
  for(let step=73;step<=100;step++){
   const now=rate(tempo,step/100);
   assert.ok(Math.abs(now-1)<=Math.abs(previous-1)+1e-12);
   assert.ok(now>=Math.min(tempo,1)-1e-12&&now<=Math.max(tempo,1)+1e-12);
   previous=now;
  }
 }
 assert.equal(rate(Infinity,.4),1);
 assert.match(dj,/upcoming\.playbackRate=matchedTempoRate\(act\.tempo,time\)/);
 assert.doesNotMatch(dj,/upcoming\.playbackRate=1\+\(act\.tempo-1\)\*\(1-time\)/);
});

test("desktop starting kick accounts for the actual incoming playback rate",()=>{
 const code=section(dj,"function desktopBeatStartDelay(","async function beginMix(");
 const start=new Function(code+"return desktopBeatStartDelay;")();
 const phase={kind:"beat",tempo:1.03,beatPeriod:.5,
  beatAnchor:102.5,nextBeat:2.06,end:105};
 const delay=start(phase,101.35);
 assert.ok(delay!==null);
 assert.ok(Math.abs(delay-.15)<1e-9,
  "the incoming onset is earlier by 60ms after speed-up");
 const actualBeat=101.35+delay+phase.nextBeat/phase.tempo;
 assert.ok(Math.abs((actualBeat-phase.beatAnchor)/phase.beatPeriod-
  Math.round((actualBeat-phase.beatAnchor)/phase.beatPeriod))<1e-9);
 const impact={kind:"beat",measuredFinalImpact:true,tempo:1.03,
  finalImpactAt:104,nextBeat:1.545,end:105};
 assert.ok(Math.abs(start(impact,102.45)-.05)<1e-9,
  "the final-impact relay must account for tempo adjustment");
 assert.ok(Math.abs(start({...phase,tempo:1,nextBeat:2},101.35)-.15)<1e-9);
});

test("distinct real kick samples can join on matching short pulse grids, not on BPM alone",()=>{
 const body=section(dj,"function onsetPeriodicity(","// Mix a rhythm only when");
 const api=new Function("grooveAgreement","similarNotes","camelotMatch",
  "function clamp(x,a,b){return Math.max(a,Math.min(b,x))}"+
  body+"return {rhythmicGridEvidence,independentPulseTrain};")(
  (_a,b)=>b.groove,(_a,b)=>b.notes,(_a,b)=>b.key);
 const drumsA=Array.from({length:96},(_,i)=>i%12===0?2:-1);
 const drumsB=Array.from({length:96},(_,i)=>i%12===0?1.9:i%12===5?.1:-1);
 const a={bpm:120,beatConfidence:.8,outroOnset:drumsA};
 const b={bpm:120,beatConfidence:.8,introDrive:.9,introOnset:drumsB,
  groove:{score:.65,correlation:.3},
  notes:{matches:true,focused:.90,phrase:.84,alignment:{matches:true,score:.9,weakest:.8}},
  key:{weight:.3,score:.9}};
 const match=api.rhythmicGridEvidence(a,b);
 assert.ok(match?.independentGrid,"different timbres, same measured pulses");
 assert.equal(match.longCompatible,false,"different timbres cannot certify 4s of overlap");
 assert.ok(match.score>=.69);
 assert.equal(api.rhythmicGridEvidence(a,{...b,bpm:128}),null,"wrong BPM rejected");
 assert.equal(api.rhythmicGridEvidence(a,{...b,
  notes:{matches:false,focused:.4,phrase:.3}}),null,"wrong chords rejected");
 assert.equal(api.rhythmicGridEvidence(a,{...b,
  introOnset:Array(96).fill(-1)}),null,"constant intro rejected");
});

test("a confident one-beat boundary can match different drums with realistic .22 onset periodicity",()=>{
 const body=section(dj,"function independentPulseTrain(","// Mix a rhythm only when");
 const api=new Function("onsetGridPhase","onsetPeriodicity","grooveAgreement",
  "similarNotes","camelotMatch","clamp",body+"return rhythmicGridEvidence;")(
   ()=>0,()=>.22,(_a,b)=>b.groove,(_a,b)=>b.notes,(_a,b)=>b.key,
   (x,a,b)=>Math.max(a,Math.min(b,x)));
 const drumsA=Array.from({length:96},(_,i)=>i%12===0?2:-1);
 const drumsB=Array.from({length:96},(_,i)=>i%12===0?2.2:i%12===6?0:-1);
 const a={bpm:120,beatConfidence:.8,outroOnset:drumsA};
 const b={bpm:120,beatConfidence:.8,introDrive:.8,introOnset:drumsB,
  groove:{score:.66,correlation:.32},
  notes:{matches:false,focused:.88,phrase:.80,
   alignment:{matches:false,score:.70,weakest:.54}},
  key:{weight:.21,score:.92}};
 const short=api(a,b);
 assert.equal(short?.independentGrid,true,"measured repeated real pulses should be usable");
 assert.equal(short.longCompatible,false,"no long fade from a short boundary chord");
 assert.equal(api(a,{...b,notes:{...b.notes,alignment:{
  matches:false,score:.49,weakest:.25}}}),null,"harmonic mismatch still vetoes");
 assert.equal(api(a,{...b,key:{weight:.30,score:.10}}),null,
  "verified incompatible tonalities still veto the join");
});
