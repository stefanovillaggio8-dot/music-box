"use strict";
const assert=require("node:assert/strict"),test=require("node:test");
const fs=require("node:fs"),path=require("node:path"),vm=require("node:vm");
const app=fs.readFileSync(path.join(__dirname,"..","app.js"),"utf8");
const id="a".repeat(40);
const single={id,origin:"manual",independentTrack:true,state:"ready",title:"Verified single",total:1,received:1,published:1,follow:true};
const track={title:"Verified single",artist:"Fixture",profile:"Ste",file:"songs/track-9011.mp3"};
const other={title:"Existing track",artist:"Fixture",profile:"Ste",file:"songs/track-9012.mp3"};
const stable=row=>"b-"+row.file.split("/").pop().replace(".mp3","");
function section(from,to){
  const first=app.indexOf(from),last=app.indexOf(to,first+from.length);
  assert(first>=0&&last>first);
  return app.slice(first,last);
}
class Element {
  constructor(tagName=""){this.tagName=tagName;this.children=[];this.dataset={};this.textContent="";}
  append(...children){this.children.push(...children);}
  replaceChildren(...children){this.children=children;}
  setAttribute(){}
}
function harness({catalog=[track],initial=[],receipts=[{position:1,trackId:stable(track)}],
  initialPlaylists=[],tombstones=[],available=true,plan=single}={}){
  const memory=new Map(),nodes=new Map(),reads=[],checks=[],notices=[];
  const playlists=structuredClone(initialPlaylists),BUILTIN=structuredClone(initial);
  let snapshots=0;
  const $=key=>{if(!nodes.has(key))nodes.set(key,new Element());return nodes.get(key);};
  const ctx=vm.createContext({
    $,DEFAULT_PROFILE:"Ste",profile:"Ste",navigator:{onLine:true},_indiceCondiviso:null,
    document:{hidden:false,createElement:t=>new Element(t)},AbortController,setTimeout,clearTimeout,
    playlists,BUILTIN,tracks:BUILTIN.map(t=>({...t,id:stable(t)})),_pcPlaylistSync:new Set(),
    _pcSpotifyReq:0,_pcSelection:null,_pcPlaylistProgressViews:new Map(),
    _pcPlaylistId:p=>"playlist-"+p,_pcPlaylistHistory:(owner,p)=>owner+"|"+p,
    _pcKey:owner=>"pair-"+owner,
    LS:{get:(k,d)=>k==="pair-Ste"?"paired-ste":memory.get(k)??d,set:(k,v)=>memory.set(k,v)},
    _pcBatchActive:(owner,key)=>owner===ctx.profile&&key==="paired-ste",
    _branoEliminato:(id,owner)=>owner==="Ste"&&tombstones.includes(id),
    _pcSpotifyButton:(label,action)=>Object.assign(new Element("button"),{textContent:label,action}),
    _pcReadQueue:async()=>({items:[],plans:[plan]}),
    _pcObserveJobs(){},_pcPaintPlaylistProgress(){},
    _pcSyncCall:async(owner,key,action,fields)=>{
      reads.push({owner,key,action,fields});
      if(action==="plan-results")return {rows:receipts,next:null};
      if(action==="plan-list")return {plans:[plan]};
      throw Error("Unexpected request: "+action);
    },
    _cloudReadPublishedCatalog:async()=>catalog,
    _cloudAudioAvailable:async row=>{checks.push(row.file);return available;},
    _idBranoStabile:stable,
    _playlistCercata:name=>playlists.some(p=>p.name===name),
    loadAll:async()=>{ctx.tracks=BUILTIN.filter(t=>!tombstones.includes(stable(t))).map(t=>({...t,id:stable(t)}));},
    saveCurrentState:()=>snapshots++,
    _aggiornaBadgePlaylist(){},_disegnaLinguettePlaylist(){},render(){},
    toast:message=>notices.push(message),
  });
  vm.runInContext(section("  function _pcMergePlaylistPositions","  async function _pcSpotifyList"),ctx);
  vm.runInContext(section("  async function _pcSpotifyList","  async function _pcSpotifyPage"),ctx);
  return {ctx,BUILTIN,playlists,reads,checks,notices,$,snapshotCount:()=>snapshots,
    follow:()=>ctx._pcFollowPlaylists()};
}
test("a verified independently imported single syncs directly to Libreria and not to a playlist",async()=>{
  const h=harness();
  await h.follow();
  assert.equal(h.ctx.tracks.filter(t=>t.id===stable(track)).length,1);
  assert.equal(h.playlists.length,0,"an independent job must never create a playlist");
  assert.equal(h.snapshotCount(),0,"the library-only import must not save playlist state");
  assert.deepEqual(h.checks,[track.file]);
  await h.follow();
  assert.equal(h.ctx.tracks.length,1);
  assert.equal(h.reads.filter(r=>r.action==="plan-results").length,1);
});
test("the same single does not add to or remove an old automatic playlist",async()=>{
  const existing={id:"playlist-"+id,name:"Do not change",tracks:[stable(other)]};
  const h=harness({initial:[other],initialPlaylists:[existing]});
  await h.follow();
  assert.equal(h.ctx.tracks.filter(t=>t.id===stable(track)).length,1);
  assert.deepEqual(h.playlists,[existing]);
  assert.equal(h.snapshotCount(),0);
});
test("a real Spotify playlist with only one track remains a playlist",async()=>{
  const h=harness({plan:{...single,origin:"spotify-embed",independentTrack:undefined}});
  await h.follow();
  assert.equal(h.playlists.length,1);
  assert.deepEqual(Array.from(h.playlists[0].tracks),[stable(track)]);
  assert.equal(h.ctx.tracks.length,1);
});
test("a single unavailable, deleted, or belonging to another profile does not get added",async()=>{
  const states=[{available:false},{tombstones:[stable(track)]},{catalog:[{...track,profile:"Diego"}]}];
  for(const opts of states){
    const h=harness(opts);
    await h.follow();
    assert.equal(h.ctx.tracks.length,0);
    assert.equal(h.playlists.length,0);
  }
});
test("the single plan card offers a library action, never a create/update playlist action",async()=>{
  const h=harness();
  await h.ctx._pcSpotifyList();
  const buttons=h.$("pcSpotifyPlans").children[0].children.filter(x=>x.tagName==="button");
  const action=buttons.find(b=>b.textContent==="Verifica in Libreria");
  assert(action,"expected the explicit library action for a single");
  assert(!buttons.some(b=>/Crea con|Aggiorna playlist/.test(b.textContent)));
  await action.action({currentTarget:action});
  assert.equal(h.ctx.tracks.length,1);
  assert.equal(h.playlists.length,0);
});
