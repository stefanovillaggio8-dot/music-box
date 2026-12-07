"use strict";
const test=require("node:test"),assert=require("node:assert/strict"),fs=require("node:fs"),path=require("node:path");
const app=fs.readFileSync(path.join(__dirname,"..","app.js"),"utf8");
const a=app.indexOf("let _casualeFresche = null;"),b=app.indexOf("  function nextIndex() {",a);
assert.ok(a>=0&&b>a);
function make(storage=new Map(),profile="Ste"){
 return new Function("store","name",
  'const LS={get:(k,d)=>store.has(k)?JSON.parse(store.get(k)):d,set:(k,v)=>store.set(k,JSON.stringify(v))};'+
  'let profile=name,_playlistAttiva="",_posizionePlaylist=-1,_playlistSuona=[],'+
  'favOnly=false,soloMaiAscoltati=false,soloScaricate=false,query="",shuffle=true,currentId="a";'+
  'const tracks=["a","b","c","d"].map(id=>({id,url:"x"}));'+
  'const window={MusicBoxRoom:{isActive:()=>false}},renderQueueCount=()=>{},_mixPlayableNow=t=>!t.unavailable,'+
  '_listaPerIlSeguito=()=>tracks,_braniPlaylistInRiproduzione=()=>tracks;'+
  app.slice(a,b)+
  'return {start:()=>_iniziaCicloCasuale(tracks),offline:id=>{tracks.find(t=>t.id===id).unavailable=true},peek:()=>_listaProssimiCasuali(tracks),next:()=>{const i=_prossimaCasuale(tracks);return i>=0?tracks[i].id:null},'+
  'play:id=>{currentId=id;if(_casualeProgrammate[0]===id)_casualeProgrammate.shift();else _casualeProgrammate=[];_casualeSegnaAscoltata(id)},'+
  'reset:_azzeraCasuale,add:id=>tracks.push({id,url:"x"}),context:c=>{_playlistAttiva=c;_azzeraCasuale()}}'
 )(storage,profile);
}
test("every song appears exactly once before a new shuffle cycle",()=>{
 const s=make(),seen=new Set(["a"]);
 for(let remaining=3;remaining>0;remaining--){
  const upcoming=s.peek(),next=s.next();
  assert.equal(upcoming.length,remaining);
  assert.equal(new Set(upcoming).size,remaining);
  assert.ok(upcoming.every(id=>!seen.has(id)));
  assert.ok(!seen.has(next));seen.add(next);s.play(next);
 }
 assert.equal(seen.size,4);
});
test("reload and passive preview reset retain the played-song history",()=>{
 const store=new Map(),s=make(store);
 const song=s.next();s.play(song);s.reset();
 assert.ok(!s.peek().includes(song));
 assert.ok(!make(store).peek().includes(song));
});
test("playlist and profile histories are independent",()=>{
 const storage=new Map(),s=make(storage);
 s.next();s.play("b");s.context("Gym");
 assert.ok(s.peek().includes("a"));
 s.context("");assert.ok(!s.peek().includes("a"));
 assert.ok(make(storage,"Diego").peek().includes("b"));
});
test("Smart Mix selection only accepts unplayed tracks",()=>{
 assert.match(app,/fresh\.has\(t\.id\)/);
 assert.match(app,/if\(!_casualeFresche\?\.has\(pickId\)\|\|pickId===currentId\)return false;/);
 assert.match(app,/if\(autoplay\)_casualeSegnaAscoltata\(id\)/);
});


test("entering a playlist containing the current song does not schedule it again",()=>{
 const s=make(),first=s.peek();
 assert.ok(!first.includes("a"));
 s.context("Gym");
 const gym=s.peek();
 assert.ok(gym.length>0);
 assert.ok(!gym.includes("a"),"already playing song must be marked as visited in this context");
 assert.equal(new Set(gym).size,gym.length,"no duplicates in playlist preview");
 s.context("");
 assert.ok(!s.peek().includes("a"),"library history survives changing tabs");
});

test("automatic next-song candidates exclude missing audio but browsing still shows them",()=>{
 const start=app.indexOf("function visibleTracks(perSuono) {");
 const end=app.indexOf("  /* Se un brano e' stato tolto",start);
 assert.ok(start>0&&end>start);
 const build=new Function("library",
  'let tracks=library,profile="Ste",DEFAULT_PROFILE="Ste",_playlistAttiva="",'+
  'favOnly=false,soloMaiAscoltati=false,soloScaricate=false,query="";'+
  'const _soloInPlaylist=new Set(),favorites=new Set(),hiddenTracks=new Set(),'+
  '_chiaveSoloInPlaylist=id=>id,_nascostiDallePlaylist=()=>new Set(),_mieiCopiati=()=>new Set(),'+
  'ordinaLista=list=>list,_diChe=()=>{};'+
  app.slice(start,end)+'return visibleTracks;');
 const visible=build([
  {id:"playable",url:"https://example.org/a.mp3",profile:"Ste"},
  {id:"missing-url",url:"",profile:"Ste"},
  {id:"undefined-url",profile:"Ste"},
  {id:"waiting-video",youtubeId:"pending",url:"https://example.org/video",profile:"Ste"},
  {id:"friend",url:"https://example.org/f.mp3",profile:"Diego"}
 ]);
 assert.deepEqual(visible(true).map(t=>t.id),["playable"],
   "auto-next and DJ should see only playable tracks owned by the current profile");
 assert.equal(visible(false).length,5,
   "do not hide broken/importing entries from the normal library view");
});


test("ten displayed shuffle songs are previews; DJ promotion changes the ACTUAL next track",()=>{
 const start=app.indexOf("let _casualeFresche = null;");
 const end=app.indexOf("  function nextIndex() {",start);
 const begin=app.indexOf("mixSelectShuffle:({");
 const until=app.indexOf("  mixHandoff:",begin);
 assert.ok(start>0&&end>start&&begin>0&&until>begin);
 const expression=app.slice(begin+"mixSelectShuffle:".length,until)
   .trim().replace(/,\s*$/,"");
 const tracks=Array.from({length:22},(_,i)=>({
  id:i===0?"a":"track-"+i,url:"/audio/"+i+".mp3"
 }));
 const make=new Function("tracks","selector",
  'const LS={get:()=>({}),set:()=>{}},profile="Ste";'+
  'let _playlistAttiva="",_posizionePlaylist=-1,_playlistSuona=[],'+
  'favOnly=false,soloMaiAscoltati=false,soloScaricate=false,query="",'+
  'shuffle=true,repeat=false,currentId="a",queue=[];'+
  'const window={MusicBoxRoom:{isActive:()=>false},MusicBoxBridge:{}};'+
  'let renderQueueCount=()=>{};'+
  'const _listaPerIlSeguito=()=>tracks,_braniPlaylistInRiproduzione=()=>tracks;'+
  app.slice(start,end)+
  'const select=eval("("+selector+")");'+
  'window.MusicBoxBridge.mixShufflePool=()=>tracks.filter(t=>'+
  't.id!=="a"&&_casualeFresche.has(t.id));'+
  'return {preview:()=>_listaProssimiCasuali(tracks,10),'+
  'next:()=>tracks[_prossimaCasuale(tracks)]?.id,'+
  'select,manual:id=>queue.push(id),dj:()=>_casualeSceltaDJ};');
 const c=make(tracks,expression);
 const firstTen=c.preview();
 assert.equal(firstTen.length,10);
 const outside=tracks.find(t=>t.id!=="a"&&!firstTen.includes(t.id)).id;
 assert.equal(c.select({fromId:"a",initialFirst:firstTen[0],pickId:outside}),true);
 assert.equal(c.preview()[0],outside);
 assert.equal(c.next(),outside,"real auto-next must match DJ-selected first ID");
 assert.equal(c.dj(),outside,"UI labels precisely the selected DJ candidate");
 assert.equal(new Set(c.preview()).size,10);
 c.manual("manual-id");
 assert.equal(c.select({fromId:"a",initialFirst:outside,pickId:firstTen[1]}),false,
  "a user's manual queue must override any automatic DJ reorder");
});


test("stale DJ overlays cannot override a manually changed first song",()=>{
 const mix=fs.readFileSync(path.join(__dirname,"..","mix-intelligente.js"),"utf8");
 const fade=mix.slice(mix.indexOf("function fadeStep(){"),
  mix.indexOf("const time=clamp((performance.now()",mix.indexOf("function fadeStep(){")));
 assert.match(fade,/app\.mixNext\?\.\(\)\?\.id!==song\.id/);
 const h=mix.slice(mix.indexOf("function quietDirectHandoff("),
  mix.indexOf("// A phase offset",mix.indexOf("function quietDirectHandoff(")));
 assert.match(h,/app\.mixNext\?\.\(\)\?\.id!==next\.id/);
 const natural=mix.slice(mix.indexOf("function naturalEndHandoff("),
  mix.indexOf("async function handoff(",mix.indexOf("function naturalEndHandoff(")));
 assert.match(natural,/const latest=app\.mixNext\?\.\(\)/);
});

test("songs imported during playback join shuffle without replaying listened tracks",()=>{
 const s=make(),played=s.next();
 s.play(played);
 s.add("fresh-import-7");
 const upcoming=s.peek();
 assert.ok(upcoming.includes("fresh-import-7"),
  "new MP3 is immediately included in the same shuffle cycle");
 assert.ok(!upcoming.includes(played),
  "already played items stay excluded when the library grows");
 assert.equal(new Set(upcoming).size,upcoming.length);
});
test("new catalog notifications rearm DJ selection without interrupting audio",()=>{
 const mix=fs.readFileSync(path.join(__dirname,"..","mix-intelligente.js"),"utf8");
 const appUpdate=app.slice(app.indexOf("let _djCatalogoPrecedente"),
  app.indexOf("/* Canzoni gia' suonate",app.indexOf("let _djCatalogoPrecedente")));
 assert.match(appUpdate,/onLibraryChange/);
 assert.match(app,/const allowed=new Set\(playlist\.tracks\)/);
 assert.match(mix,/onLibraryChange:\(change\)=>/);
 assert.match(mix,/shuffleGeneration\+\+;shuffleBusy=false;shuffleRunFor="";/);
 assert.match(mix,/const byPriority=new Set\(\[\.\.\.recentLibraryIds/);
});

test("a newly imported song enters an already-filled ten-song preview",()=>{
 const source=fs.readFileSync(path.join(__dirname,"..","app.js"),"utf8");
 const start=source.indexOf("let _casualeFresche = null;");
 const end=source.indexOf("  function nextIndex() {",start);
 assert.ok(start>0&&end>start);
 const tracks=Array.from({length:18},(_,i)=>({
  id:i===0?"a":"old-"+i,url:"/audio/"+i+".mp3",aggiunto:Date.now()-86400000
 }));
 const f=new Function("tracks",
  'const LS={get:()=>({}),set:()=>{}},profile="Ste";'+
  'let _playlistAttiva="",_posizionePlaylist=-1,_playlistSuona=[],'+
  'favOnly=false,soloMaiAscoltati=false,soloScaricate=false,query="",'+
  'shuffle=true,currentId="a";'+
  'const window={MusicBoxRoom:{isActive:()=>false}},renderQueueCount=()=>{};'+
  'const _listaPerIlSeguito=()=>tracks,_braniPlaylistInRiproduzione=()=>tracks;'+
  source.slice(start,end)+
  'return {peek:()=>_listaProssimiCasuali(tracks,10),'+
  'add:t=>tracks.push(t),next:()=>tracks[_prossimaCasuale(tracks)]?.id};'
 )(tracks);
 const original=f.peek();
 assert.equal(original.length,10);
 f.add({id:"fresh-new-song",url:"/audio/fresh.mp3",aggiunto:Date.now()});
 const updated=f.peek();
 assert.equal(updated.length,10,"preview remains capped to ten");
 assert.ok(updated.includes("fresh-new-song"),"fresh song must join upcoming preview");
 assert.equal(updated[0],original[0],"currently scheduled next song stays stable");
 assert.equal(new Set(updated).size,10,"no duplicates");
});
test("Smart Mix exposes the full playable catalog rather than first 80 entries",()=>{
 const source=fs.readFileSync(path.join(__dirname,"..","app.js"),"utf8");
 const section=source.slice(source.indexOf("mixCandidates:()=>"),
  source.indexOf("mixEnqueue:",source.indexOf("mixCandidates:()=>")));
 assert.doesNotMatch(section,/\.slice\(0,80\)/);
 const dj=fs.readFileSync(path.join(__dirname,"..","mix-intelligente.js"),"utf8");
 assert.match(dj,/const freshImports=unknown\.filter/);
 assert.match(dj,/const byPriority=new Set/);
 assert.match(dj,/const recent=recentLibraryIds\.includes\(track\.id\)/);
});

test("explicit shuffle activation restarts the cycle and avoids the preceding starting song",()=>{
 const storage=new Map(),s=make(storage);
 const first=s.start();
 assert.ok(first&&first!=="a");
 const second=s.start();
 assert.ok(second&&second!=="a"&&second!==first);
 assert.notEqual(make(storage).start(),second,"remember last activation across reloads");
});
test("explicit shuffle starts only from playable audio and respects the no-repeat cycle",()=>{
 const s=make();
 s.offline("b");s.offline("c");
 assert.equal(s.start(),"d");
 const t=make(),first=t.start();
 t.play(first);
 const seen=new Set(["a",first]);
 for(let i=0;i<2;i++){
  const id=t.next();assert.ok(!seen.has(id));seen.add(id);t.play(id);
 }
 assert.equal(seen.size,4);
});
test("explicit activation samples the full candidate pool, not just the first track",()=>{
 const old=Math.random;
 try{
  const starts=new Set();
  for(let i=0;i<12;i++){
   Math.random=()=>i/12;
   starts.add(make().start());
  }
  assert.deepEqual([...starts].sort(),["b","c","d"]);
 }finally{Math.random=old}
});

test("fresh Play with saved Shuffle uses the full scoped pool, including native Play",async()=>{
 const begin=app.indexOf("  function _avviaPrimaRiproduzione()");
 const end=app.indexOf("  async function togglePlay()",begin);
 const toggleEnd=app.indexOf("  // Same commands for the Safari notification",end);
 assert.ok(begin>0&&end>begin&&toggleEnd>end);
 const factory=new Function("random","shuffle","currentId","list","started",
  'const tracks=[{id:"wrong-first",url:"x"},...list];let _posizionePlaylist=-1,_playlistSuona=[];'+
  'const _listaPerIlSeguito=()=>list,_braniPlaylistInRiproduzione=()=>list,_mixPlayableNow=t=>!t.unavailable;'+
  'const _iniziaCicloCasuale=xs=>{const ok=xs.filter(t=>t.url&&!t.youtubeId&&!t.unavailable);return ok[Math.floor(random*ok.length)]?.id};'+
  'const playById=id=>{started.push(id);return id};const window={MusicBoxRoom:{isActive:()=>false}};'+
  'const audio={paused:true,src:"x"},_riproduciVolontaria=()=>{started.push("resume");return "resume"};'+
  app.slice(begin,toggleEnd)+'return {togglePlay,_avviaPrimaRiproduzione};');
 const list=[{id:"a",url:"x"},{id:"b",url:"x"},{id:"c",url:"x"},{id:"pending",youtubeId:"x",url:"x"}];
 const started=[];
 await factory(.9,true,null,list,started).togglePlay();
 await factory(.1,true,null,list,started)._avviaPrimaRiproduzione();
 await factory(.9,false,null,list,started).togglePlay();
 await factory(.9,true,"b",list,started).togglePlay();
 assert.deepEqual(started,["c","a","a","resume"]);
 assert.equal(await factory(.5,true,null,[],started).togglePlay(),false);
 assert.match(app.slice(toggleEnd,app.indexOf('  window.addEventListener("musicbox-native-control"',toggleEnd)),/return _riproduciVolontaria\(true\);/);
 const remote=app.slice(app.indexOf("  function _riproduciVolontaria("),begin);
 assert.match(remote,/if\(!currentId\)return _avviaPrimaRiproduzione\(\)/);
});

test("Shuffle avoids the last five starts when six alternatives exist, including across reloads",()=>{
 const storage=new Map();
 const starts=[];
 for(let i=0;i<24;i++){
  const s=make(storage);
  for(let n=0;n<12;n++)s.add("large-"+n);
  const id=s.start();
  assert.ok(id&&!starts.slice(-5).includes(id));
  starts.push(id);
 }
});

test("Shuffle accepts the old last-start record and always falls back in a tiny list",()=>{
 const storage=new Map(),initial=make(storage);
 const oldStarter=initial.start();
 const key="mb.shuffle.ultimiAvvii.v1.Ste";
 storage.set(key,JSON.stringify(Object.fromEntries(Object.entries(JSON.parse(storage.get(key)))
  .map(([k,v])=>[k,{id:v.id,at:v.at}]))));
 const same=make(storage);
 assert.notEqual(same.start(),oldStarter);
 const pool=new Set();
 for(let i=0;i<9;i++)pool.add(same.start());
 assert.equal(pool.size,3);
});

test("large shuffle previews preserve their first choice and contain ten unique playable IDs",()=>{
 const s=make();
 for(let i=0;i<2200;i++)s.add("large-"+i);
 s.add("large-1234");
 const preview=s.peek();
 assert.equal(preview.length,10);
 assert.equal(new Set(preview).size,10);
 assert.deepEqual(s.peek(),preview);
 assert.equal(s.next(),preview[0]);
 assert.ok(!preview.includes("a"));
});
