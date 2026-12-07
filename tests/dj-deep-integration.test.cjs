"use strict";
const test=require("node:test"),assert=require("node:assert/strict");
const fs=require("node:fs"),path=require("node:path");
const text=fs.readFileSync(path.join(__dirname,"..","mix-intelligente.js"),"utf8");
const start=text.indexOf("function verifiedIndexedGridTempo(");
const end=text.indexOf("function deepStatus(){",start);
assert.ok(start>0&&end>start);
const lookup=(entries,revision,profile)=>new Function("deepIndex","bridge",text.slice(start,end)+"return deepLookup")({
 version:1,entries,introExposureRevision:revision},()=>({profile:()=>profile}));
const features={sha:"test",status:"ok",duration:160,analyzer:"librosa-onsets-chroma-rms-v1",
 chroma:Array.from({length:12},(_,i)=>i/78),bpm:120,introDrive:.8};
test('an old offline index keeps basic measurements but cannot reactivate pre-screen static plans',()=>{
 const entry={...features,structuralBeatPlans:{target:{cue:{kind:'beat'}}},pcmBeatPlans:{target:{cue:{kind:'beat'}}}};
 const old=lookup({'audio/songs/future.mp3':entry})({file:'songs/future.mp3'});
 assert.equal(old.sha,entry.sha);assert.equal(old.duration,entry.duration);
 assert.equal(old.structuralBeatPlans,undefined);assert.equal(old.pcmBeatPlans,undefined);
 assert.equal(entry.structuralBeatPlans.target.cue.kind,'beat','cached measurements themselves are not deleted');
 assert.equal(lookup({'audio/songs/future.mp3':entry},2)({file:'songs/future.mp3'}),entry);
});
test("precomputed real audio from main audio library avoids MP3 download",()=>{
 const get=lookup({"audio/songs/track-88.mp3":features});
 assert.equal(get({file:"songs/track-88.mp3"}),features);
 assert.equal(get({url:"https://raw.githubusercontent.com/stefanovillaggio8-dot/music-box-brani/main/songs/track-88.mp3"}),features);
});
test("future smartphone uploads on mobile-audio are recognized",()=>{
 const get=lookup({"mobile/songs/youtube-abc123def45.mp3":features});
 assert.equal(get({file:"songs/youtube-abc123def45.mp3"}),features);
});
test("failed, unknown and stale/incomplete analyses safely fall back",()=>{
 const get=lookup({"audio/songs/track-88.mp3":{status:"failed",duration:100},
 "audio/songs/track-89.mp3":{...features,chroma:null}});
 assert.equal(get({file:"songs/track-88.mp3"}),null);
 assert.equal(get({file:"songs/track-89.mp3"}),null);
 assert.equal(get({file:"songs/track-90.mp3"}),null);
});
test("v6 and v8 real waveform indexes remain usable by Smart Mix",()=>{
 const get=lookup({
  "audio/songs/track-21.mp3":{...features,sha:"a".repeat(40),
   analyzer:"librosa-onsets-chroma-rms-v6-phrases",
   outroOnsetWindows:[{start:140,end:144}]},
  "app/songs/track-22.mp3":{...features,sha:"b".repeat(40),
   analyzer:"librosa-onsets-chroma-rms-v8-harmonic-sections",
   structureEvents:[{at:142,direction:"harmonic",change:.4}]},
  "audio/songs/track-23.mp3":{...features,
   analyzer:"librosa-onsets-chroma-rms-v99-unknown"}
 });
 assert.equal(get({file:"songs/track-21.mp3"})?.sha,"a".repeat(40),
  "indexed v6 drums/phrase evidence must not be dropped");
 assert.equal(get({file:"songs/track-22.mp3"})?.sha,"b".repeat(40),
  "v8 harmonic transitions must be available");
 assert.equal(get({file:"songs/track-23.mp3"}),null,
  "unknown future analyzer needs explicit schema review");
});
test("same MP3 filename in different repos never borrows unrelated waveform",()=>{
 const first={...features,sha:"a".repeat(40),bpm:90};
 const second={...features,sha:"b".repeat(40),bpm:134};
 const third={...features,sha:"c".repeat(40),bpm:172};
 const get=lookup({
  "audio/songs/shared.mp3":first,
  "mobile/songs/shared.mp3":second,
  "app/songs/shared.mp3":third
 });
 assert.equal(get({file:"songs/shared.mp3",
  url:"https://raw.githubusercontent.com/stefanovillaggio8-dot/music-box-brani/main/songs/shared.mp3"})?.sha,first.sha);
 assert.equal(get({file:"songs/shared.mp3",
  url:"https://raw.githubusercontent.com/stefanovillaggio8-dot/music-box/mobile-audio/songs/shared.mp3"})?.sha,second.sha);
 assert.equal(get({file:"songs/shared.mp3",
  url:"https://raw.githubusercontent.com/stefanovillaggio8-dot/music-box/main/songs/shared.mp3"})?.sha,third.sha);
 const missing=lookup({"audio/songs/shared.mp3":first});
 assert.equal(missing({file:"songs/shared.mp3",
  url:"https://raw.githubusercontent.com/stefanovillaggio8-dot/music-box/mobile-audio/songs/shared.mp3"}),null,
  "known mobile source must not use a different main-audio recording");
});
test("the actual Gym audio variant uses its own real MP3 analysis, not the catalogue master",()=>{
 const index=JSON.parse(fs.readFileSync(path.join(__dirname,"..","dj-deep-analysis.json"),"utf8"));
 const root="https://raw.githubusercontent.com/stefanovillaggio8-dot/music-box-brani/main/";
 const track={file:"songs/track-257.mp3",url:root+"songs/track-257.mp3"};
 let effective=track.url;
 const get=new Function("deepIndex","bridge",text.slice(start,end)+"return deepLookup")(
  index,()=>({profile:()=>"Ste",mixUrl:()=>effective}));
 const normal=get(track);
 assert.ok(normal&&Number.isFinite(normal.bpm));
 effective=root+"songs/bassi/track-257.mp3";
 const boosted=get(track);
 assert.ok(boosted&&Number.isFinite(boosted.bpm));
 assert.notEqual(boosted.sha,normal.sha);
 assert.ok(Math.abs(boosted.bpm-normal.bpm)>15,"different recordings cannot share a beat plan");
 effective=root+"songs/bassi/missing.mp3";
 assert.equal(get(track),null,"do not fall back to the catalogue master");
 effective=track.url;
 assert.equal(get(track).sha,normal.sha);
});
test("the deployed planner selects the real Gym bridge only for the matching pair of masters",()=>{
 const vm=require("node:vm");
 const fixtureIndex=JSON.parse(fs.readFileSync(path.join(__dirname,"..","dj-deep-analysis.json"),"utf8"));
 const root="https://raw.githubusercontent.com/stefanovillaggio8-dot/music-box-brani/main/";
 const tracks=[53,51].map(id=>({id,file:"songs/track-"+id+".mp3",url:root+"songs/track-"+id+".mp3"}));
 const boosted=new Set();
 let profile="Ste";
 const sandbox={fixtureIndex,navigator:{userAgent:"Linux x64"},
  localStorage:{getItem:()=>null},document:{readyState:"loading",addEventListener(){},getElementById:()=>null},
  window:{MusicBoxBridge:{profile:()=>profile,allTracks:()=>tracks,
   mixUrl:t=>boosted.has(t.id)?t.url.replace("/songs/","/songs/bassi/"):t.url}}};
 const code=text.replace('if(document.readyState==="loading")',
  'deepIndex=fixtureIndex; if(document.readyState==="loading")');
 assert.notEqual(code,text,"inject precomputed index without fetching");
 vm.runInNewContext(code,sandbox);
 const inspect=()=>sandbox.window.MusicBoxMix.inspectPair(53,51).cue;
 let cue=inspect();
 assert.equal(cue.kind,"underlay");
 assert.ok(Math.abs(cue.begin-198.057)<.01);
 boosted.add(53);
 assert.notEqual(inspect()?.structuralBeat,true,"never use a two-bass cue with a different incoming master");
 boosted.add(51);
 cue=inspect();
 assert.equal(cue.kind,"beat");
 assert.equal(cue.structuralBeat,true);
 assert.equal(cue.metricalRhythmic,true);
 assert.ok(Math.abs(cue.begin-193.061)<.01);
 assert.ok(Math.abs(cue.fade-14.154)<.01);
 assert.ok(Math.abs(cue.tempo-.985)<.001);
 for(profile of ["Diego","Emanuele","Damiano","Thomas",null])
  assert.equal(inspect()?.kind,"underlay","all other profiles retain the 6.815 path");
 profile="Ste";
 assert.equal(inspect()?.structuralBeat,true,"the same application can return to Ste");

 boosted.delete(53);
 assert.notEqual(inspect()?.structuralBeat,true,"never use a two-bass cue with a different outgoing master");
});
test("unknown origins and ambiguous local mirrors cannot borrow a recording by filename",()=>{
 const first={...features,sha:"a".repeat(40)},second={...features,sha:"b".repeat(40)};
 const ambiguous=lookup({"audio/songs/shared.mp3":first,"mobile/songs/shared.mp3":second},2,"Ste");
 assert.equal(ambiguous({file:"songs/shared.mp3"}),null);
 assert.equal(ambiguous({file:"songs/shared.mp3",url:"http://192.168.1.1:8080/songs/shared.mp3"}),null);
 const exact=lookup({"audio/songs/shared.mp3":first,"mobile/songs/shared.mp3":first},2,"Ste");
 for(const url of [
  "https://example.test/songs/shared.mp3",
  "https://example.test/stefanovillaggio8-dot/music-box-brani/main/songs/shared.mp3",
  "blob:https://example.test/temporary-file"
 ])assert.equal(exact({file:"songs/shared.mp3",url}),null);
 assert.equal(exact({file:"songs/shared.mp3"}),first);
});
test("index analyzed asynchronously, unindexed songs retain local analysis",()=>{
 assert.match(text,/fetch\(indexUrl,/);
 assert.match(text,/music-box\/main\/dj-deep-analysis\.json\?mb-dj-refresh=1/);
 assert.ok(text.includes('loadDeepIndex().catch(()=>{})'));
 assert.ok(text.includes('const saved=await savedAnalysis(key)'));
 assert.ok(text.includes('decode(next,true).catch(()=>{})'));
 assert.ok(text.includes('mobileClipWindow(audio)'));
});

test("deep index voice scan is restricted to active and next tracks",()=>{
 assert.ok(text.includes("scheduleDeepVoice(track,key,merged)"));
 assert.ok(text.includes("scheduleDeepVoice(track,key,merged)"));
 assert.ok(text.includes("if(!merged.voiceModel)scheduleDeepVoice"));
 assert.ok(text.includes("voiceModelVersion:local.voiceModelVersion"));
});
function vocalFixture(){
 const start=text.indexOf("const voiceRetry=new Map();");
 const end=text.indexOf("function toast(m)",start);
 assert.ok(start>0&&end>start);
 const app={currentId:()=>1,mixNext:()=>({id:2}),
  audio:()=>({duration:210,currentTime:15,paused:false,seeking:false})};
 const window={
  MusicBoxVocal:{analyze:async()=>({
   source:"yamnet",modelVersion:3,firstVoiceAt:0,lastVoiceAt:98,
   firstVoiceConfidence:.74,lastVoiceConfidence:.91,
   voiceIntervals:[{at:95,end:98,confidence:.91}],
   scannedFrom:70,scannedEnd:100
  })},
  OfflineAudioContext:class{
   async decodeAudioData(){return {duration:100}}
   async close(){}
  }
 };
 let fetched=0,persisted=0;
 const env={
  app,window,doc:{hidden:false},
  fetch:async()=>{fetched++;return {
   ok:true,headers:{get:()=>"40"},arrayBuffer:async()=>new ArrayBuffer(40)
  }},
  saved:async()=>{persisted++}
 };
 const runner=new Function("env",[
  "const window=env.window,document=env.doc,navigator={connection:{effectiveType:'4g'}},isIOS=false,enabled=true;",
  "const bridge=()=>env.app,fetch=env.fetch,saveAnalysis=env.saved;"+
  "const setTimeout=(fn,ms)=>ms===4500?(queueMicrotask(fn),0):globalThis.setTimeout(fn,ms);",
  "const cache=new Map(),voiceJobs=new Map();",
  "let active=null,mobileActive=null,plan=null,mixing=false,plannedFor='old';",
  "const voiceThreatensPlan=()=>false,cancel=()=>{};",
  text.slice(start,end),
  "return {cache,voiceJobs,scheduleDeepVoice,voiceIsRelevant};"
 ].join("\n"))(env);
 return {...runner,count:()=>fetched,saved:()=>persisted};
}
test("deep-index vocal scan enriches only the current song without sending PCM",async()=>{
 const f=vocalFixture(),key="https://example.test/audio.mp3",data={duration:100,last:100};
 f.cache.set(key,data);
 f.scheduleDeepVoice({id:99},key,data);
 assert.equal(f.count(),0);
 f.scheduleDeepVoice({id:1},key,data);
 const job=f.voiceJobs.get(key);
 assert.ok(job);
 await job;
 assert.equal(f.count(),1);
 assert.equal(f.saved(),1);
 assert.equal(f.cache.get(key).voiceModel,"yamnet");
 assert.equal(f.cache.get(key).voiceModelVersion,3);
 assert.equal(f.cache.get(key).lastVoiceAt,98);
 assert.equal(f.cache.get(key).voiceIntervals[0].at,95);
});
test("deep-index enrichment refuses audio durations that disagree",async()=>{
 const f=vocalFixture(),key="https://example.test/audio.mp3",data={duration:170,last:170};
 f.cache.set(key,data);
 f.scheduleDeepVoice({id:1},key,data);
 const job=f.voiceJobs.get(key);assert.ok(job);
 await job;
 assert.equal(f.cache.get(key).voiceModel,undefined);
 assert.equal(f.saved(),0);
});

test("deep audio always wins over stale local beat analysis; vocal veto remains",()=>{
 const begin=text.indexOf("function withValidatedVoice(");
 const end=text.indexOf("function deepStatus(){",begin);
 assert.ok(begin>0&&end>begin);
 const merge=new Function(text.slice(begin,end)+"return withValidatedVoice")();
 const deep={duration:180,bpm:126,beatConfidence:.24,
  outroFinalNotes:Array(12).fill(.12)};
 const local={duration:180,bpm:95,voiceModel:"YAMNet",
  voiceModelVersion:4,lastVoiceAt:156,voiceScannedEnd:177};
 const result=merge(deep,local);
 assert.equal(result.bpm,126);
 assert.deepEqual(result.outroFinalNotes,deep.outroFinalNotes);
 assert.equal(result.lastVoiceAt,156);
 assert.equal(result.voiceModel,"YAMNet");
 assert.equal(merge(deep,{...local,duration:173}).voiceModel,undefined);
 assert.match(text,/withValidatedVoice\(deepLookup\(t\),cache\.get\(url\)\)/);
});

test("iPhone skip aborts stale optional MP3 work but never touches playback or offline downloads",()=>{
 const start=text.indexOf("let djPlaybackEpoch=0,");
 const end=text.indexOf("function rememberMobileClip(",start);
 assert.ok(start>0&&end>start);
 let now=20000,hidden=false;
 const clock={now:()=>now},doc={get hidden(){return hidden}};
 const x=new Function("clock","doc",
  "const isIOS=true,Date={now:()=>clock.now()},document=doc;"+
  text.slice(start,end)+
  "return {abortObsoleteDJWork,mobileDJMayWork,"+
  "add:c=>djFetchControllers.add(c),"+
  "status:()=>({epoch:djPlaybackEpoch,active:djFetchControllers.size})};"
 )(clock,doc);
 let aborts=0;
 x.add({abort:()=>{aborts++}});
 assert.equal(x.status().active,1);
 x.abortObsoleteDJWork();
 assert.equal(aborts,1);
 assert.equal(x.status().epoch,1);
 assert.equal(x.status().active,0);
 assert.equal(x.mobileDJMayWork(),false,"skip takes priority over analysis");
 now+=6000;
 assert.equal(x.mobileDJMayWork(),true);
 hidden=true;
 assert.equal(x.mobileDJMayWork(),false);
 const skip=text.slice(text.indexOf("function abortObsoleteDJWork("),
  text.indexOf("function mobileDJMayWork("));
 assert.doesNotMatch(skip,/caches\.|indexedDB\.|localStorage\.|audio\.pause/);
});
test("Safari previews reuse index features and never run whole-track vocal ML",()=>{
 const app=fs.readFileSync(path.join(__dirname,"..","app.js"),"utf8");
 const worker=fs.readFileSync(path.join(__dirname,"..","sw.js"),"utf8");
 assert.match(text,/if\(isIOS&&deep&&Math\.abs\(decoded\.duration-deep\.duration\)<1\.5\)/);
 assert.match(text,/if\(!isIOS&&voice\?\.analyze/);
 assert.match(text,/if\(!enabled\|\|isIOS\|\|!voice\?\.analyze/);
 assert.match(app,/_preparato\.preload = \(_usaControlliNativiIos\(\)\|\|_meglioNonScaricareTutto\(\)\)/);
 assert.match(worker,/function cacheBraniName\(p\)/);
 assert.match(worker,/migrateOfflineSongsAndCleanup\(\)/);
 assert.doesNotMatch(text,/caches\.delete\(/);
});

test("skipping rapidly never starts stale lyrics searches or skips unmeasured musical intros",()=>{
 const app=fs.readFileSync(path.join(__dirname,"..","app.js"),"utf8");
 assert.match(app,/setTimeout\(\(\) => \{ if\(currentId===id&&!document\.hidden\) _completaTestoInAscolto\(t\)/);
 assert.match(text,/const measured=deepLookup\(track\)\|\|cache\.get\(String\(source\)\)/);
 assert.match(text,/return musicalIntroEntry\(measured\)/);
});
