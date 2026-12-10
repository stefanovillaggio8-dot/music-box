import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import vm from "node:vm";

const source=readFileSync(new URL("../app.js",import.meta.url),"utf8");
const first=source.indexOf("  function _pcFindExactSpotifyMatches(");
const last=source.indexOf("  async function _pcShowExistingSpotifyTrack(",first);
assert.ok(first>=0&&last>first);
const link="Z".repeat(22), conflicting="A".repeat(22), isrc="USAAA1234567";
const asset=(n,profile,spotifyId)=>({file:"songs/track-"+n+".mp3",profile,...(spotifyId?{spotifyId}:{})});
const view=(n,profile,spotifyId,extra)=>({...asset(n,profile,spotifyId),id:"b-track-"+n,builtin:true,...extra});
function harness({catalog=[],rows=[],copies=[],hidden=[],only=[],deleted=[],profile="Ste"}={}){
  const c={
    DEFAULT_PROFILE:"Ste",profile,BUILTIN:catalog,tracks:rows,_soloInPlaylist:new Set(only),
    _mieiCopiati:()=>new Set(copies),_nascostiDallePlaylist:()=>new Set(hidden),
    _chiaveSoloInPlaylist:id=>profile+"."+id,
    _branoEliminato:(id,owner)=>owner===profile&&deleted.includes(id),
    _idPerCopia:row=>{const m=/songs\/track-(\d+)\.mp3$/i.exec(row.file||"");return m?"b-track-"+m[1]:"";}
  };
  vm.runInNewContext(source.slice(first,last)+"\nthis.lookup = _pcFindExactSpotifyMatches; this.known = _pcSpotifyKnownInProfile;",c);
  return {find:(id=link,owner=profile,recording="")=>Array.from(c.lookup(owner,id,recording)),
    known:(id=link,owner=profile,recording="")=>c.known(owner,id,recording)};
}

test("finds the already-readable owning alias on the exact shared canonical numeric file",()=>{
  const existing=view(30,"Ste");
  const x=harness({catalog:[asset(30,"Emanuele",link),asset(30,"Ste")],rows:[existing]});
  assert.deepEqual(x.find(),[existing]);
  assert.equal(existing.spotifyId,undefined); // Don't rewrite or attach the foreign record.
  assert.equal(x.known(),true);
});

test("a legacy cross-profile copy cannot borrow a new path identity, but existing direct copies are unchanged",()=>{
  const existing=view(30,"Diego");
  const args={catalog:[asset(30,"Emanuele",link),asset(30,"Diego")],rows:[existing]};
  assert.deepEqual(harness(args).find(),[]);
  const approved=harness({...args,copies:[existing.id]});
  assert.deepEqual(approved.find(),[]);
  assert.equal(approved.known(),true);
  assert.deepEqual(approved.find(link,"Diego"),[]); // Active paired profile changed.
  const direct=view(30,"Emanuele",link);
  assert.deepEqual(harness({...args,rows:[direct],copies:[direct.id]}).find(),[direct]);
});

test("direct Spotify ID and trusted ISRC retain their existing priority over alias fallback",()=>{
  const alias=view(30,"Ste"),direct=view(31,"Ste",link),recording=view(32,"Ste",undefined,{isrc});
  const catalog=[asset(30,"Emanuele",link),asset(30,"Ste")];
  const both=harness({catalog,rows:[alias,direct,recording]});
  assert.deepEqual(both.find(link,"Ste",isrc),[direct]);
  assert.deepEqual(harness({catalog,rows:[alias,recording]}).find(link,"Ste","US-AAA-12-34567"),[recording]);
});

test("valid conflicting Spotify IDs fail closed, including if the catalog refreshes in place",()=>{
  const catalog=[asset(30,"Emanuele",link),asset(30,"Ste")], own=view(30,"Ste");
  const x=harness({catalog,rows:[own]});
  assert.deepEqual(x.find(),[own]);
  catalog.push(asset(30,"Diego",conflicting));
  assert.deepEqual(x.find(),[]);
  assert.equal(x.known(),false);
});

test("playlist-only and deleted aliases never surface but existing owner tombstones suppress auto-import",()=>{
  const own=view(30,"Ste"),catalog=[asset(30,"Emanuele",link),asset(30,"Ste")];
  for(const flag of [{hidden:[own.id]},{only:["Ste."+own.id]},{only:[own.id]},{deleted:[own.id]}]){
    const x=harness({catalog,rows:[own],...flag});
    assert.deepEqual(x.find(),[]);
    assert.equal(x.known(),true);
  }
  const gone=harness({catalog,rows:[],deleted:[own.id]});
  assert.deepEqual(gone.find(),[]);
  assert.equal(gone.known(),true);
});

test("rejects aliases outside the immutable static numeric path and virtual/stanza rows",()=>{
  const fakePaths=["other/songs/track-30.mp3","/songs/track-30.mp3","songs/track-030.mp3",
    "songs/track-30.mp3?variant=other","songs/Track-30.mp3","songs/youtube-j4PR-KPNIAA.mp3"];
  for(const file of fakePaths){
    const x=harness({catalog:[{...asset(30,"Emanuele",link),file},{...asset(30,"Ste"),file}],
      rows:[view(30,"Ste",undefined,{file})]});
    assert.deepEqual(x.find(),[]);
    assert.equal(x.known(),false);
  }
  for(const x of [harness({catalog:[asset(30,"Emanuele",link)],rows:[view(30,"Ste",undefined,{builtin:false})]}),
    harness({catalog:[asset(30,"Emanuele",link)],rows:[view(30,"Ste",undefined,{source:"stanza-condivisa"})]}),
    harness({catalog:[asset(30,"Emanuele",link)],rows:[view(30,"Ste",undefined,{id:"b-track-31"})]})]){
    assert.deepEqual(x.find(),[]);
    assert.equal(x.known(),false);
  }
});

test("a public exact ID for Il Ferro does not make it readable or known to Ste",()=>{
  const ferro="0fNKABHyuS6JHqmQyZv3fM", own=view(528,"Emanuele",ferro);
  const x=harness({catalog:[asset(528,"Emanuele",ferro)],rows:[own]});
  assert.deepEqual(x.find(ferro),[]);
  assert.equal(x.known(ferro),false);
  assert.deepEqual(harness({catalog:[asset(528,"Emanuele",ferro)],rows:[own],profile:"Emanuele"}).find(ferro),[own]);
});
