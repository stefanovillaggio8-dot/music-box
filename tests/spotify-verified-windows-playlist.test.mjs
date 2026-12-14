import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import vm from "node:vm";

const code=readFileSync(new URL("../app.js",import.meta.url),"utf8"),
  from=code.indexOf("  function _pcVerifiedWindowsPlan("),to=code.indexOf("  let _pcFollowRun",from),
  rebuildFrom=code.indexOf("  async function _pcRebuildPlaylist("),rebuildTo=code.indexOf("  let _pcFollowRun",rebuildFrom);
const plan={id:"a".repeat(40),state:"ready",origin:"spotify-verified",verifiedWindowsBatch:true,
  verifiedRevision:"d".repeat(64),created:234,title:"QA in ordine",total:112,received:112,published:112,
  follow:true,coverAuthorized:true,cover:"https://i.scdn.co/image/QAcover"};
const emptyState={Ste:{favs:["keep"],playlists:[{id:"old",name:plan.title,tracks:["old"]}]},
  Other:{playlists:[{id:"other",name:"non cambiare"}]}};
const trackA={id:"b-track-42",profile:"Ste",file:"songs/track-42.mp3",builtin:true},trackB={id:"b-track-79",profile:"Ste",file:"songs/track-79.mp3",builtin:true};
function setup(options={}){
  const copy=x=>JSON.parse(JSON.stringify(x));
  let local=copy(emptyState),writes=0,active=true;
  const calls=[],checks=[],node={textContent:"",append(...items){this.children=items;}};
  const item=(position)=>({position,state:"published",audioVerified:true,trackId:position===112?trackB.id:trackA.id});
  const owner=options.owner||"Ste";
  const c={profile:owner,playlists:copy(local[owner].playlists),tracks:[trackA,trackB],BUILTIN:[],
    _statoInMemoria:null,_indiceCondiviso:null, _pcPlaylistSync:new Set, _pcBatchActive:()=>active,document:{hidden:false,createElement:()=>({...node})},
    navigator:{onLine:true},LS:{get:k=>k==="mb.state"?copy(local):null,set:(k,v)=>{
      if(k==="mb.state"){writes++;if(options.storageFail)return false;local=copy(v);}return true;
    }},window:{},AbortController,console,
    _idBranoStabile:t=>t.id, _branoEliminato:(id,p)=>options.deleted===id,
    _cloudReadPublishedCatalog:async()=>options.foreign?[{...trackA,profile:"Other"},trackB]:[trackA,trackB],
    _cloudAudioAvailable:async row=>{checks.push(row.id);if(options.switchProfile)active=false;return options.unavailable!==row.id;},
    _pcSyncCall:async(_owner,_key,action,args)=>{
      calls.push([action,copy(args)]);
      if(action==="plan-results"){
        const base=args.page*72,end=Math.min(plan.total,base+72);
        const outcomes=Array.from({length:end-base},(_,i)=>options.outcome?.(item(base+i+1))??item(base+i+1));
        return {ok:true,verifiedRevision:options.stalePage===args.page?"f".repeat(64):plan.verifiedRevision,
          total:plan.total,next:end<plan.total?args.page+1:null,outcomes,
          rows:outcomes.filter(r=>r.state==="published").map(({position,trackId})=>({position,trackId}))};
      }
      if(action==="plan-list")return {ok:true,plans:[{...plan,...options.finalPlan}]};
      throw Error("Unexpected "+action);
    },
    _aggiornaBadgePlaylist(){},_disegnaLinguettePlaylist(){},render(){},toast(){},loadAll:async()=>{},
    $:()=>node
  };
  if(from<0||to<0)throw Error("La UI non ha il percorso Spotify verificato Windows.");
  vm.runInNewContext(code.slice(from,rebuildTo)+"\nthis.rebuild=_pcRebuildPlaylist;",c);
  return {run:(overrides={})=>c.rebuild(owner,"paired-fixture",{...plan,...overrides},{disabled:false}),
    read:()=>({local:copy(local),writes,calls,checks,message:node.textContent,children:node.children}),
    remove:()=>local.Ste.playlists.splice(1)};
}
test("gated exact server revision + 112 receipts sync atomically in order, preserving repeat refs, own profile and approved playlist cover",async()=>{
  const h=setup();await h.run();await h.run();
  const r=h.read(),made=r.local.Ste.playlists[1];
  assert.equal(r.writes,1);
  assert.deepEqual(Object.keys(r.local),["Ste","Other"]);assert.deepEqual(r.local.Other,emptyState.Other);
  assert.deepEqual(r.local.Ste.favs,["keep"]);assert.deepEqual(r.local.Ste.playlists[0],emptyState.Ste.playlists[0]);
  assert.equal(made.pcVerifiedCover,plan.cover);assert.match(made.id,/^pl-pc2-/);
  assert.equal(made.tracks.length,112);assert.ok(made.tracks.slice(0,111).every(x=>x===trackA.id));
  assert.equal(made.tracks[111],trackB.id);assert.equal(r.checks.length,2);
  assert.match(r.message,/112\/112|già sincronizzata/);assert.notEqual(r.calls.length,0);
});
test("metadata-only, stale revision, unreachable file, foreign or user-deleted file, incomplete/unsafe receipt and profile switch cannot create a partial playlist",async()=>{
  const fixtures=[
    [{},{verifiedWindowsBatch:false}],
    [{stalePage:1},{}],[{finalPlan:{verifiedRevision:"e".repeat(64)}},{}],[{unavailable:trackB.id},{}],
    [{foreign:true},{}],[{deleted:trackA.id},{}],[{switchProfile:true},{}],
    [{outcome:x=>x.position===2?{...x,audioVerified:false}:x},{}],
    [{outcome:x=>x.position===2?{position:2,state:"review",detail:"Nessuna fonte autorizzata"}:x},{}],
    [{outcome:x=>x.position===2?{...x,position:1}:x},{}]
  ];
  for(const [opts,p] of fixtures){const h=setup(opts);await h.run(p);assert.equal(h.read().writes,0,JSON.stringify([opts,p]));}
  const reviewed=setup({outcome:x=>x.position===2?{position:2,state:"review",detail:"Nessuna fonte autorizzata"}:x});
  await reviewed.run();assert.match(reviewed.read().message,/1 voce|1 da verificare|1 non disponibi/i);
});
test("without cover consent do not persist artwork; after user removes local synced playlist never recreate it",async()=>{
  const h=setup({finalPlan:{coverAuthorized:false}});await h.run({coverAuthorized:false});
  assert.equal(h.read().local.Ste.playlists[1].pcVerifiedCover,undefined);
  h.remove();await h.run({coverAuthorized:false});assert.equal(h.read().local.Ste.playlists.length,1);assert.equal(h.read().writes,1);
});
