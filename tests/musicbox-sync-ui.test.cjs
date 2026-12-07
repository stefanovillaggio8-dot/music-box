const test=require("node:test");
const assert=require("node:assert/strict");
const fs=require("node:fs");
const path=require("node:path");
const vm=require("node:vm");
const {createHash}=require("node:crypto");
const app=fs.readFileSync(path.join(__dirname,"..","app.js"),"utf8");
const part=app.slice(app.indexOf("  function _pcBatchParse"),app.indexOf("  async function _pcSpotifyList"));
assert(part.includes("_pcRebuildPlaylist"));

function harness(){
  const calls=[],button={disabled:false}, status={textContent:""}, file={size:10}, form={
    addEventListener(_type,fn){this.submit=fn;},reset(){this.resetCount=(this.resetCount||0)+1;},querySelector(){return button;}
  };
  const fields={pcBatchForm:form,pcBatchStatus:status,pcBatchFile:{files:[file]},pcBatchRights:{checked:true}};
  const ctx=vm.createContext({
    profile:"Damiano",DEFAULT_PROFILE:"Ste",Blob,tracks:[],playlists:[],received:0,
    _pcKey:x=>x,LS:{get:k=>"paired-"+k},$:(key)=>fields[key],
    MusicBoxOutbox:{digest:async blob=>createHash("sha256").update(Buffer.from(await blob.arrayBuffer())).digest("hex")},
    toast(){},_pcSpotifyList(){},_pcSyncRefresh(){},
    _cloudReadPublishedCatalog:async()=>ctx.catalog||[],
    _idBranoStabile:row=>"b-"+row.file.split("/").pop().replace(/\.mp3$/,""),
    _cloudAudioAvailable:async row=>!row.notReady,
    async checkForNewSongs(){},
    _playlistCercata:name=>ctx.playlists.find(x=>x.name===name),
    saveCurrentState(){},_aggiornaBadgePlaylist(){},_disegnaLinguettePlaylist(){},render(){},_salvaPlaylistCondivise(){},
    _pcSyncCall:async(owner,key,action,fields)=>{
      calls.push({owner,key,action,fields});
      if(action==="plan-create")return {plan:{received:ctx.received}};
      if(action==="plan-read")return {results:ctx.results};
      if(action==="plan-write"&&ctx.changeProfile)ctx.profile="Diego";
      return {};
    }
  });
  vm.runInContext(part,ctx);
  return {ctx,calls,button,status,file,form};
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

test("playlist is never built from a different profile or unavailable file and keeps order without overwrite",async ()=>{
  const {ctx,button,status}=harness();
  const id="a".repeat(40),plan={id,title:"Esistente",total:3};
  ctx.results=["b-track-42","b-track-2","b-track-42"].map(trackId=>({state:"published",trackId}));
  const wrong={file:"songs/track-2.mp3",profile:"Diego"}, own={file:"songs/track-42.mp3",profile:"Damiano"};
  ctx.catalog=[wrong,own];ctx.tracks=[{id:"b-track-2",profile:"Damiano"},{id:"b-track-42",profile:"Damiano"}];
  ctx.playlists.push({id:"keep",name:"Esistente",tracks:["old"]});
  await ctx._pcRebuildPlaylist("Damiano","paired-Damiano",plan,button);
  assert.equal(ctx.playlists.length,1);assert.match(status.textContent,/catalogo/);
  wrong.profile="Damiano";wrong.notReady=true;
  await ctx._pcRebuildPlaylist("Damiano","paired-Damiano",plan,button);
  assert.equal(ctx.playlists.length,1);assert.match(status.textContent,/raggiungibili/);
  wrong.notReady=false;
  await ctx._pcRebuildPlaylist("Damiano","paired-Damiano",plan,button);
  assert.equal(ctx.playlists.length,2);
  assert.equal(ctx.playlists[1].name,"Esistente (2)");
  assert.deepEqual([...ctx.playlists[1].tracks],["b-track-42","b-track-2","b-track-42"]);
  await ctx._pcRebuildPlaylist("Damiano","paired-Damiano",plan,button);
  assert.equal(ctx.playlists.length,2);assert.deepEqual(ctx.playlists[0].tracks,["old"]);
});
