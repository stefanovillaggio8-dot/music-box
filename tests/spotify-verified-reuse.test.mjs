import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {test} from "node:test";
import vm from "node:vm";

const source=readFileSync(new URL("../app.js",import.meta.url),"utf8");
const first=source.indexOf("  function _pcFindExactSpotifyMatches(");
const last=source.indexOf("  async function _pcShowExistingSpotifyTrack(",first);
const owners=["Ste","Diego","Emanuele","Damiano","Thomas"];
const T="T".repeat(22), U="U".repeat(22), V="V".repeat(22), X="X".repeat(22);
const recording=(i,profile,spotifyId)=>({file:"songs/track-"+i+".mp3",profile,spotifyId,id:"b-track-"+i,builtin:true});
const track=(position,id)=>({position,id,isrc:"",title:"Test",artists:["Test"]});
function harness(owner, tracks, catalog=tracks, hidden=[], copies=[]){
  let reads=0;
  const c={DEFAULT_PROFILE:"Ste",profile:owner,BUILTIN:catalog,tracks,_soloInPlaylist:new Set(),
    _mieiCopiati:()=>new Set(copies),_nascostiDallePlaylist:()=>new Set(hidden),
    _chiaveSoloInPlaylist:id=>owner+"."+id,_branoEliminato:()=>false,_idPerCopia:r=>r.id,
    _cloudAudioAvailable:async r=>{reads++;return !r.missing;}};
  vm.runInNewContext(source.slice(first,last)+"\nthis.match = typeof _pcReconcileVerifiedPlaylistRows === 'function' && _pcReconcileVerifiedPlaylistRows;",c);
  return {match:(rows,active=()=>true)=>c.match(owner,rows,active),get reads(){return reads;}};
}

test("all five profiles can recognize their own approved file without borrowing another profile's access",async()=>{
  for(const [index,owner] of owners.entries()){
    const own=recording(index+1,owner,T), foreign=recording(99,owners[(index+1)%owners.length],U);
    const h=harness(owner,[own,foreign]);
    const r=await h.match([track(6,T),track(7,U),track(8,T),{position:9,unavailable:true}]);
    assert.deepEqual(JSON.parse(JSON.stringify(r)),[
      {position:6,state:"existing",trackId:own.id},{position:7,state:"source-needed"},
      {position:8,state:"existing",trackId:own.id},{position:9,state:"unavailable"}]);
    assert.equal(h.reads,1);
  }
});
test("suppressed, conflicting and no-longer-readable recordings do not become automatic reuse",async()=>{
  const hidden=recording(1,"Ste",T), one=recording(2,"Ste",U), two=recording(3,"Ste",U);
  const own={...recording(4,"Ste",V),missing:true}, copy=recording(5,"Diego",X);
  const h=harness("Ste",[hidden,one,two,own,copy],undefined,[hidden.id],[copy.id]);
  const r=await h.match([track(1,T),track(2,U),track(3,V),track(4,X)]);
  assert.deepEqual(Array.from(r,x=>x.state),["suppressed","ambiguous","missing-file","existing"]);
  const interrupted=harness("Ste",[own]);
  let activeCalls=0;
  assert.equal(await interrupted.match([track(1,V)],()=>++activeCalls===1),null);
});
