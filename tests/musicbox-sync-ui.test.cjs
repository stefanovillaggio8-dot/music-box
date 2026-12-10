const test=require("node:test");
const assert=require("node:assert/strict");
const fs=require("node:fs");
const path=require("node:path");
const vm=require("node:vm");
const {createHash}=require("node:crypto");
const MusicBoxPlaylistFile=require("../playlist-file.js");
const app=fs.readFileSync(path.join(__dirname,"..","app.js"),"utf8");
const part=app.slice(app.indexOf("  function _pcBatchParse"),app.indexOf("  async function _pcSpotifyList"));
assert(part.includes("_pcRebuildPlaylist"));

function harness(){
  const calls=[],button={disabled:false}, status={textContent:""}, file={size:10}, form={
    addEventListener(_type,fn){this.submit=fn;},reset(){this.resetCount=(this.resetCount||0)+1;},querySelector(){return button;}
  };
  const saved=new Map(),eventSink={addEventListener(){}},hooks={},timers=new Map();
  let time=100000,nextTimer=0;const intervals=new Map();
  const eventTarget={addEventListener:(type,fn)=>{hooks[type]=fn;}};
  async function advance(ms){
    time+=ms;
    for(const [id,timer] of [...timers])if(timer.at<=time&&timers.delete(id))await timer.fn();
  }
  const fields={pcBatchForm:form,pcBatchStatus:status,pcBatchFile:{files:[file]},pcBatchRights:{checked:true},
    pcExportFile:eventSink,pcExportForm:eventSink,cloudPanel:{hidden:true},pcSyncPanel:{open:false}};
  const ctx=vm.createContext({
    profile:"Damiano",DEFAULT_PROFILE:"Ste",Blob,tracks:[],playlists:[],received:0,
    _pcKey:x=>"pair:"+x,LS:{get:(k,d)=>k.startsWith("pair:")?"paired-"+k.slice(5):saved.get(k)??d,
      set:(k,v)=>saved.set(k,v)},$:(key)=>fields[key],
    _pcPlaylistSync:new Set(),_pcPlaylistId:id=>"pl-pc2-"+id,_pcPlaylistHistory:(o,id)=>"history:"+o+":"+id,MusicBoxPlaylistFile,
    AbortController,document:{...eventTarget,hidden:false},window:eventTarget,navigator:{onLine:true},
    Date:{now:()=>time},setInterval:(cb,ms)=>intervals.set(ms,cb),clearTimeout:id=>timers.delete(id),
    setTimeout:(fn,delay)=>{timers.set(++nextTimer,{fn,at:time+delay});return nextTimer;},
    MusicBoxOutbox:{digest:async blob=>createHash("sha256").update(Buffer.from(await blob.arrayBuffer())).digest("hex")},
    toast(){},_pcSpotifyList(){},_pcSyncRefresh(){},_pcObserveJobs(){},_pcRefreshVisibleQueue(){},
    _cloudReadPublishedCatalog:async()=>ctx.catalog||[],
    _idBranoStabile:row=>"b-"+row.file.split("/").pop().replace(/\.mp3$/,""),
    _cloudAudioAvailable:async row=>!row.notReady,
    async checkForNewSongs(){},
    _playlistCercata:name=>ctx.playlists.find(x=>x.name===name),
    saveCurrentState(){},_aggiornaBadgePlaylist(){},_disegnaLinguettePlaylist(){},render(){},_salvaPlaylistCondivise(){},
    _pcSyncCall:async(owner,key,action,fields,signal)=>{
      calls.push({owner,key,action,fields,signal});
      const override=ctx.pcCall?.({owner,key,action,fields,signal});
      if(override)return override;
      if(action==="plan-create")return {plan:{received:ctx.received}};
      if(action==="plan-read")return {results:ctx.results};
      if(action==="list")return {items:ctx.items||[],...(fields?.includePlans&&!ctx.oldWorker?{plans:ctx.plans||[]}: { })};
      if(action==="plan-list")return {plans:ctx.plans||[]};
      if(action==="plan-results")return {next:null,rows:(ctx.results||[]).flatMap((t,i)=>t?.state==="published"?
        [{position:i+1,trackId:t.trackId}]:[])};
      if(action==="plan-write"&&ctx.changeProfile)ctx.profile="Diego";
      return {};
    }
  });
  ctx._pcReadQueue=(owner,key,includePlans)=>ctx._pcSyncCall(owner,key,"list",includePlans?{includePlans:true}:{});
  vm.runInContext(part,ctx);
  const start=app.indexOf("  function _pcFollowTick(){");
  assert(start>=0);
  vm.runInContext(app.slice(start,app.indexOf("  const _cloudDefaultService",start)),ctx);
  return {ctx,calls,button,status,file,form,hooks,advance,fields,tick:intervals.get(65000)};
}
const manifest={title:"Prova",tracks:Array.from({length:7},(_,i)=>({title:"Brano "+(i+1),artists:["Artista"],durationMs:180000}))};

test("manual plan resumes the same digest and does not send Spotify identity or artwork",async ()=>{
  const {ctx,calls,file,form,status}=harness();
  file.text=async()=>JSON.stringify(manifest);
  ctx.received=6;
  await form.submit({currentTarget:form,preventDefault(){}});
  assert.deepEqual(calls.map(x=>x.action),["plan-create","plan-write","batch-queue"]);
  assert(calls.every(x=>x.owner==="Damiano"&&x.key==="paired-Damiano"));
  assert.equal(calls[0].fields.origin,"manual");
  assert.equal(calls[1].fields.page,1);
  assert.deepEqual(JSON.parse(JSON.stringify(calls[1].fields.tracks)),manifest.tracks.slice(6));
  assert.equal(calls[2].fields.rights,true);
  assert.match(status.textContent,/in coda/);
  calls.length=0;
  file.text=async()=>JSON.stringify({...manifest,origin:"spotify"});
  await form.submit({currentTarget:form,preventDefault(){}});
  assert.equal(calls.length,0);
  assert.match(status.textContent,/indipendente/);
});

test("switching profile during transfer stops the remaining writes and enqueue",async ()=>{
  const {ctx,calls,file,form}=harness();
  ctx.changeProfile=true;
  file.text=async()=>JSON.stringify(manifest);
  await form.submit({currentTarget:form,preventDefault(){}});
  assert.deepEqual(calls.map(x=>x.action),["plan-create","plan-write"]);
});

test("a partial playlist grows in source order without touching other playlists or re-adding removed tracks",async ()=>{
  const {ctx,button,status}=harness();
  const id="a".repeat(40),plan={id,title:"Esistente",total:5};
  const pub=trackId=>({state:"published",trackId});
  ctx.results=[null,pub("b-track-42"),pub("b-track-2"),pub("b-track-42"),{state:"review"}];
  const wrong={file:"songs/track-2.mp3",profile:"Diego"}, own={file:"songs/track-42.mp3",profile:"Damiano"};
  const newer={file:"songs/track-7.mp3",profile:"Damiano",notReady:true};
  ctx.catalog=[wrong,own,newer];
  ctx.tracks=["b-track-2","b-track-7","b-track-42"].map(id=>({id,profile:"Damiano"}));
  ctx.playlists.push({id:"keep",name:"Esistente",tracks:["old"]});
  await ctx._pcRebuildPlaylist("Damiano","paired-Damiano",plan,button);
  assert.equal(ctx.playlists.length,2);
  assert.equal(ctx.playlists[1].name,"Esistente (2)");
  assert.deepEqual([...ctx.playlists[1].tracks],["b-track-42","b-track-42"]);
  ctx.results[0]=pub("b-track-7");
  await ctx._pcRebuildPlaylist("Damiano","paired-Damiano",plan,button);
  assert.deepEqual([...ctx.playlists[1].tracks],["b-track-42","b-track-42"]);
  newer.notReady=false;wrong.profile="Damiano";
  await ctx._pcRebuildPlaylist("Damiano","paired-Damiano",plan,button);
  assert.equal(ctx.playlists.length,2);
  assert.deepEqual([...ctx.playlists[1].tracks],["b-track-7","b-track-42","b-track-2","b-track-42"]);
  ctx.playlists[1].tracks.splice(1,1);
  await ctx._pcRebuildPlaylist("Damiano","paired-Damiano",plan,button);
  assert.deepEqual([...ctx.playlists[1].tracks],["b-track-7","b-track-2","b-track-42"]);
  assert.equal(ctx.playlists.length,2);assert.deepEqual(ctx.playlists[0].tracks,["old"]);
});

test("a second paired device follows opted-in plans in the background without restoring a locally deleted playlist",async ()=>{
  const {ctx}=harness();
  const plan={id:"a".repeat(40),title:"Da seguire",total:2,origin:"manual",state:"ready",published:1};
  ctx.plans=[plan];
  ctx.results=[null,{state:"published",trackId:"b-track-42"}];
  ctx.catalog=[{file:"songs/track-42.mp3",profile:"Damiano"}];
  ctx.tracks=[{id:"b-track-42",profile:"Damiano"}];
  await ctx._pcFollowPlaylists();
  assert.equal(ctx.playlists.length,0);
  plan.follow=true;
  await ctx._pcFollowPlaylists();
  assert.deepEqual([...ctx.playlists[0].tracks],["b-track-42"]);
  ctx.playlists.pop();
  plan.published=2;
  await ctx._pcFollowPlaylists();
  assert.equal(ctx.playlists.length,0);
});

test("a transient plan failure retries once after backoff, even after hiding and showing the app",async ()=>{
  const {ctx,calls,hooks,advance}=harness();
  let failures=2;
  ctx.pcCall=({action})=>["list","plan-list"].includes(action)&&failures-- >0?
    Promise.reject(Object.assign(Error("temporarily unavailable"),{status:503})):null;
  await ctx._pcFollowPlaylists();
  ctx.document.hidden=true;hooks.visibilitychange();
  ctx.document.hidden=false;hooks.visibilitychange();
  await ctx._pcFollowPlaylists();
  await advance(5499);
  assert.equal(calls.filter(x=>x.action==="list").length,1);
  await advance(1);
  assert.equal(calls.filter(x=>x.action==="list").length,2);
  await advance(65000);
  assert.equal(calls.filter(x=>x.action==="list").length,2);
});

test("offline aborts a pending playlist request; coming back online resumes without stale writes",async ()=>{
  const {ctx,calls,hooks}=harness();
  ctx.plans=[{id:"a".repeat(40),title:"Da seguire",total:2,origin:"manual",state:"ready",published:1,follow:true}];
  ctx.results=[null,{state:"published",trackId:"b-track-42"}];
  ctx.catalog=[{file:"songs/track-42.mp3",profile:"Damiano"}];
  ctx.tracks=[{id:"b-track-42",profile:"Damiano"}];
  let notify;
  const started=new Promise(resolve=>{notify=resolve;});
  let finish;
  ctx.pcCall=({action,signal})=>action==="plan-results"?new Promise(resolve=>{finish=resolve;notify(signal);}):null;
  const pending=ctx._pcFollowPlaylists();
  const old=await started;
  await ctx._pcFollowPlaylists();
  assert.equal(calls.filter(x=>x.action==="list").length,1);
  ctx.navigator.onLine=false;hooks.offline();
  assert.equal(old.aborted,true);
  finish({next:null,rows:[{position:2,trackId:"b-track-42"}]});
  await pending;
  assert.equal(ctx.playlists.length,0);
  ctx.pcCall=null;
  ctx.navigator.onLine=true;
  await hooks.online();
  assert.equal(calls.filter(x=>x.action==="list").length,2);
  assert.deepEqual([...ctx.playlists[0].tracks],["b-track-42"]);
});

test("public preview falls back to official Spotify oEmbed with no cookies or synthetic rows",async ()=>{
  const start=app.indexOf("  async function _pcReadSpotifyPreview"),end=app.indexOf('  $("pcSpotifyForm").addEventListener("submit"',start);
  const seen=[];
  const ctx=vm.createContext({URL,AbortSignal,fetch:async(url,options)=>{
    seen.push({url,options});return Response.json({provider_name:"Spotify",title:"Anteprima",thumbnail_url:""});
  },_pcSyncCall:async()=>{throw Object.assign(Error("upstream unavailable"),{status:503});}});
  vm.runInContext(app.slice(start,end),ctx);
  for(const key of ["","paired"]){
    const r=await ctx._pcReadSpotifyPreview("Ste",key,"https://open.spotify.com/playlist/"+"a".repeat(22));
    assert.equal(r.title,"Anteprima");assert.equal(r.total,null);assert.equal(r.tracks.length,0);
  }
  assert(seen.every(call=>new URL(call.url).pathname==="/oembed"&&call.options.credentials==="omit"));
});

test("foreground follow reads one combined snapshot, and an older Worker transparently takes two reads",async ()=>{
  const {ctx,calls,hooks}=harness();
  await ctx._pcFollowPlaylists();
  assert.deepEqual(calls.map(x=>x.action),["list"]);
  assert.equal(calls[0].fields.includePlans,true);
  calls.length=0;ctx.oldWorker=true;
  await ctx._pcFollowPlaylists();
  assert.deepEqual(calls.map(x=>x.action),["list","plan-list"]);
  calls.length=0;ctx.oldWorker=false;ctx.document.hidden=true;
  hooks.visibilitychange();await ctx._pcFollowPlaylists();assert.equal(calls.length,0);
  ctx.document.hidden=false;hooks.visibilitychange();
  assert.deepEqual(calls.map(x=>x.action),["list"]);
});

test("only temporary snapshot unavailability tries the older playlist read",async ()=>{
  for(const [status,expected] of [[503,["list","plan-list"]],[504,["list","plan-list"]],
    [401,["list"]],[403,["list"]],[429,["list"]],[undefined,["list"]]]){
    const {ctx,calls}=harness();
    ctx.pcCall=({action})=>action==="list"?Promise.reject(Object.assign(Error("fixture"),{status})):null;
    await ctx._pcFollowPlaylists();
    assert.deepEqual(calls.map(x=>x.action),expected);
  }
  for(const state of ["disconnect","profile"]){
    const {ctx,calls}=harness();
    ctx.pcCall=({action})=>{
      if(action!=="list")return null;
      if(state==="disconnect")ctx.navigator.onLine=false;else ctx.profile="Diego";
      return Promise.reject(Object.assign(Error("fixture"),{status:503}));
    };
    await ctx._pcFollowPlaylists();
    assert.deepEqual(calls.map(x=>x.action),["list"]);
  }
});

test("returning focus wakes a stale snapshot but does not duplicate a recent visibility poll",async ()=>{
  const {ctx,calls,hooks,advance}=harness();
  await ctx._pcFollowPlaylists();
  hooks.focus();assert.equal(calls.length,1);
  await advance(2001);hooks.focus();assert.equal(calls.length,2);
  ctx.document.hidden=true;hooks.focus();assert.equal(calls.length,2);
  ctx.navigator.onLine=false;ctx.document.hidden=false;hooks.focus();assert.equal(calls.length,2);
});

test("idle foreground backs off only with confirmed inactivity, and trusted input wakes it",async ()=>{
  const {ctx,calls,advance,tick,hooks}=harness();
  await ctx._pcFollowPlaylists();
  for(let i=0;i<6;i++){await advance(65000);await tick();}
  // Baseline always sent seven combined reads including the initial wake.
  assert.deepEqual(calls.map(x=>x.action),["list","list","list"]);
  await hooks.pointerdown({isTrusted:false});
  assert.equal(calls.length,3);
  await hooks.pointerdown({isTrusted:true});
  assert.equal(calls.length,4);
  await advance(65000);await tick();
  assert.equal(calls.length,5,"interaction restores normal polling");
  ctx.document.hidden=true;
  hooks.visibilitychange();
  await advance(195000);await tick();
  assert.equal(calls.length,5,"hidden tab stays silent");
  ctx.navigator.onLine=false;ctx.document.hidden=false;
  await hooks.visibilitychange();
  assert.equal(calls.length,5,"offline does not poll");
  ctx.navigator.onLine=true;
  await hooks.online();
  assert.equal(calls.length,6,"reconnect pulls immediately");
});

test("in-progress jobs, followed playlists, an open panel and an old Worker keep the normal cadence",async ()=>{
  for(const scenario of [
    ({ctx})=>{ctx.items=[{state:"queued"}];},
    ({ctx})=>{ctx.items=[{state:"paused"}];},
    ({ctx})=>{ctx.plans=[{follow:true,state:"ready"}];},
    ({fields})=>{fields.cloudPanel.hidden=false;fields.pcSyncPanel.open=true;},
    ({ctx})=>{ctx.oldWorker=true;},
  ]){
    const fixture=harness(),{ctx,calls,advance,tick}=fixture;
    scenario(fixture);
    await ctx._pcFollowPlaylists();
    for(let i=0;i<6;i++){await advance(65000);await tick();}
    assert.equal(calls.filter(x=>x.action==="list").length,7);
    assert.equal(calls.filter(x=>x.action==="plan-list").length,ctx.oldWorker?7:0);
  }
});

test("Embed import writes ordered metadata and never queues audio; capped results cannot be saved as complete",async()=>{
  const textStart=app.indexOf('  $("pcSpotifyForm").addEventListener("submit"');
  const textEnd=app.indexOf('  setInterval(()=>{if(navigator.onLine',textStart);
  let profile="Ste";
  const calls=[],nodes={};
  const node=()=>({children:[],textContent:"",disabled:false,append(...x){this.children.push(...x);},
    contains(x){return this.children.includes(x);},
    replaceChildren(){this.children.length=0;},remove(){},addEventListener(_,fn){this.submit=fn;}});
  const $=id=>nodes[id]??=node();
  $("pcSpotifyLink").value="https://open.spotify.com/playlist/76psMBJ2hckeIVMvENeXez";
  const plan={method:"playlist-embed",trackCount:7,complete:true,title:"Playlist",
    tracks:Array.from({length:7},(_,i)=>({position:i+1,title:"Song "+i,artists:["Artist"],durationMs:120000}))};
  const context={$,get profile(){return profile;},_pcKey:o=>o,LS:{get:()=>"key"},document:{createElement:node},
    _pcSpotifyPasteDispatch:null,_pcReadSpotifyPreview:async()=>plan,_pcSpotifyList:async()=>{},_pcBatchActive:o=>o===profile,
    MusicBoxSpotifyPlan:require("../spotify-plan.js"),MusicBoxOutbox:{digest:async()=>"a".repeat(64)},Blob,
    _pcSpotifyButton:(text,fn)=>Object.assign(node(),{textContent:text,click:fn}),
    _pcSyncCall:async(o,k,action,body)=>{calls.push({o,k,action,body});return {plan:{received:0}};}};
  require("node:vm").runInNewContext(app.slice(textStart,textEnd),context);
  const event={preventDefault(){},submitter:{id:"pcSpotifyPreview"}};
  await $("pcSpotifyForm").submit(event);
  const save=$("pcSpotifyPreviewResult").children.find(x=>x.textContent==="Salva elenco (7 voci)");
  assert(save);
  await save.click();
  assert.deepEqual(calls.map(x=>x.action),["plan-create","plan-write","plan-write"]);
  assert.deepEqual(calls.slice(1).flatMap(x=>x.body.tracks.map(y=>y.position)),[1,2,3,4,5,6,7]);
  assert(calls.every(x=>x.o==="Ste"&&x.k==="key"));
  await $("pcSpotifyForm").submit(event);
  profile="Damiano";
  await $("pcSpotifyPreviewResult").children.find(x=>x.textContent==="Salva elenco (7 voci)").click();
  assert.equal(calls.length,3);
  plan.complete=false;plan.trackCount=100;
  await $("pcSpotifyForm").submit(event);
  assert.match($("pcSpotifyStatus").textContent,/non conferma il totale/);
  assert(!$("pcSpotifyPreviewResult").children.some(x=>x.textContent?.startsWith("Salva elenco")));
});
