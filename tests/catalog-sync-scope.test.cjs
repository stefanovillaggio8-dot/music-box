"use strict";
const {test}=require("node:test"),assert=require("node:assert/strict"),fs=require("node:fs");
const app=fs.readFileSync(process.env.MB_APP||require("node:path").join(__dirname,"../app.js"),"utf8");
const deferred=()=>{let resolve;const promise=new Promise(r=>resolve=r);return {promise,resolve}};
const spin=async pred=>{for(let i=0;i<30&&!pred();i++)await Promise.resolve();assert.ok(pred(),"awaited stage reached")};
const chunk=(a,b)=>{let i=app.indexOf(a),j=app.indexOf(b,i);assert.ok(i>=0&&j>i);return app.slice(i,j)};
const published=chunk("  let _ultimaLetturaCopiePubblicate","  let _syncCatalogoInCorso");
const data={miei:{Ste:["b-track-1"],Diego:["b-track-2"]}},res=(v)=>({ok:true,json:async()=>v});
function copies(fetch){
 const mem=new Map(),writes=[];
 const api=new Function("fetch","mem","writes",`let profile="Ste";const Date={now:()=>100000},DEFAULT_PROFILE="Ste",LS_MIEI="copies",BUILTIN=[{id:"b-track-1"},{id:"b-track-2"}],
 LS={get:(k,d)=>mem.get(k)??d,set:(k,v)=>{mem.set(k,v);writes.push({profile,k,v})}},_idBranoStabile=t=>t.id,_branoEliminato=()=>false,_salvaStatoCondiviso=()=>{};
 ${published}
 return {read:_recuperaCopiePubblicate,select:p=>profile=p};`)(fetch,mem,writes);
 return {api,mem,writes};
}
test("a deferred previous-profile published-copy read cannot write under the newly selected account",async()=>{
 const wait=deferred(),f=copies(()=>wait.promise);const job=f.api.read();f.api.select("Diego");wait.resolve(res(data));assert.equal(await job,0);assert.deepEqual(f.writes,[]);
});
test("published-copy refresh throttle is scoped per profile, not shared across everyone",async()=>{
 let calls=0;const f=copies(async()=>{calls++;return res(data)});assert.equal(await f.api.read(),1);
 f.api.select("Diego");assert.equal(await f.api.read(),1);assert.equal(calls,2);
 assert.deepEqual(JSON.parse(f.mem.get("copies")),{Ste:["b-track-1"],Diego:["b-track-2"]});
});
test("failed published-copy read is immediately retryable",async()=>{
 let calls=0;const f=copies(async()=>{if(++calls===1)throw Error("offline");return res(data)});assert.equal(await f.api.read(),0);assert.equal(await f.api.read(),1);assert.equal(calls,2);
});
const merge=chunk("function _unisciPlaylistCondivise(","async function _caricaPlaylistCondivise(");
test("new Worker playlist preserves valid published, YouTube and local stable references in order",()=>{
 const items=[];const fn=new Function("items",`let playlists=items,profile="Ste",_playlistDaSincronizzare=false,_soloInPlaylist=new Set();
 const _playlistCercata=n=>playlists.find(x=>x.name===n),_ricalcolaSoloInPlaylist=()=>new Set(),saveCurrentState=()=>{},_disegnaLinguettePlaylist=()=>{},render=()=>{},_aggiornaBadgePlaylist=()=>{};
 ${merge}
 return _unisciPlaylistCondivise;`)(items);
 const tracks=["b-track-1","b-youtube-Abcdef12345","yt-Abcdef12345","u-100-a","b-track-1",null,""];
 fn([{id:"pl-a",name:"New",tracks}],true);
 assert.deepEqual(items[0].tracks,tracks.slice(0,4));
});
const playlist=chunk("async function _caricaPlaylistCondivise(","let _gymInvioUltimo");
function playlistFixture(fetch,online=true){
 const timers=[],merges=[],renders=[];
 const api=new Function("fetch","online","timers","merges","renders",`let profile="Ste",playlists=[],_playlistDaSincronizzare=false;
 const DEFAULT_PROFILE="Ste",SERVIZIO_PUBBLICA="https://fixture.invalid",navigator={onLine:online},setTimeout=cb=>{timers.push(cb);return timers.length},clearTimeout=()=>{},
 _unisciPlaylistCondivise=(rows,worker)=>{merges.push({profile,rows,worker});return rows.length},_playlistCercata=()=>null,_salvaPlaylistCondivise=async()=>true,
 render=()=>renders.push(profile),segnalaErrore=()=>{};
 ${playlist}
 return {read:_caricaPlaylistCondivise,select:p=>profile=p};`)(fetch,online,timers,merges,renders);
 return {api,timers,merges,renders};
}
test("late playlist response from the former account never merges into new account",async()=>{
 const wait=deferred();const f=playlistFixture(()=>wait.promise);const job=f.api.read();f.api.select("Diego");wait.resolve(res({playlist:[{name:"Ste old",tracks:["b-track-1"]}]}));await job;
 assert.deepEqual(f.merges,[]);
});
test("valid empty Worker response never resurrects ordinary playlists from stale static fallback",async()=>{
 const f=playlistFixture(async url=>url.endsWith("/playlist")?res({playlist:[]}):res([{name:"Old ghost",tracks:["b-track-1"]}]));
 await f.api.read();assert.ok(!f.merges.some(x=>x.rows.some(r=>r.name==="Old ghost")));
});
test("missing playlists retry at most once while online, never loop or poll while offline",async()=>{
 const f=playlistFixture(async()=>{throw Error("down")});await f.api.read();
 assert.equal(f.timers.length,1);const cb=f.timers.shift();await cb();for(let i=0;i<10;i++)await Promise.resolve();
 assert.equal(f.timers.length,0);
 const g=playlistFixture(async()=>{throw Error("offline")},false);await g.api.read();assert.equal(g.timers.length,0);
});
test("a pending playlist retry is not started after profile selection changes",async()=>{
 const f=playlistFixture(async()=>{throw Error("down")});await f.api.read();const cb=f.timers.shift();f.api.select("Diego");await cb();for(let i=0;i<10;i++)await Promise.resolve();assert.equal(f.timers.length,0);assert.deepEqual(f.merges,[]);
});
const sync=chunk("  let _syncCatalogoInCorso","  /* Mette dentro quello che arriva dal Worker");
function syncFixture(){
 const wait=deferred(),calls=[],renders=[],snapshot=owner=>({profile:owner,tracks:[{id:owner+"-track"}]});
 const api=new Function("wait","calls","renders","snapshot",`let profile="Ste",_soloInPlaylist=new Set();
 const window={MusicBoxBridge:{librarySnapshot:()=>snapshot(profile)}},_mbUltimaLetturaWorker={},navigator={onLine:true},_ytCloudFetchState={},
 _caricaPlaylistCondivise=()=>{calls.push("playlist:"+profile);return calls.length===1?wait.promise:Promise.resolve()},
 _caricaStatoCondiviso=async()=>calls.push("state:"+profile),_recuperaCopiePubblicate=async()=>0,loadAll=async()=>calls.push("load:"+profile),
 _ytBraniDalCloud=async()=>[],_ytCopieDaAltriProfili=async()=>[],_ytAggiornaVociLibreria=()=>{},_nascostiDallePlaylist=()=>new Set(),
 _chiaveSoloInPlaylist=id=>id,_salvaSoloInPlaylist=()=>{},_disegnaLinguettePlaylist=()=>{},render=()=>renders.push(profile);
 ${sync}
 return {read:_sincronizzaCatalogoDispositivi,select:p=>profile=p};`)(wait,calls,renders,snapshot);
 return {api,wait,calls,renders};
}
test("a new-profile manual sync does not join an obsolete account's pending job",async()=>{
 const f=syncFixture(),old=f.api.read(),observed=old.catch(e=>e);f.api.select("Diego");
 const newer=f.api.read(),same=newer===old;f.wait.resolve();const value=await newer;const prior=await observed;
 assert.equal(same,false);assert.equal(value.profile,"Diego");assert.ok(prior instanceof Error||prior?.cancelled===true);
 assert.deepEqual(f.calls,["playlist:Ste","playlist:Diego","state:Diego","load:Diego"]);
});
const stateRead=chunk("  async function _caricaStatoCondiviso()","  // Recupera soltanto ID di copie PUBBLICATE");
test("a previous-profile state response cannot apply preferences or remote diagnostics after selection changed",async()=>{
 const wait=deferred(),calls=[];
 const api=new Function("fetch","calls",`let profile="Ste";const SERVIZIO_PUBBLICA="https://fixture.invalid",_mbUltimaLetturaWorker={},
 _diChe=()=>{},_applicaStatoCondiviso=async(j,worker)=>calls.push({profile,j,worker}),_accodaEliminazioniLocaliNonCondivise=()=>{};
 ${stateRead}
 return {read:_caricaStatoCondiviso,select:p=>profile=p};`)(()=>wait.promise,calls);
 const job=api.read();api.select("Diego");wait.resolve(res({stato:{prefs:"Ste"}}));await job;assert.deepEqual(calls,[]);
});
const compare=chunk("async function _mbConfrontaCatalogoConWorker(silent=false)","$(\"btnCompareCatalogo\")?.addEventListener");
test("a stale catalog comparison stops before querying further data or writing diagnostic state",async()=>{
 const wait=deferred(),calls=[],nodes={};
 const api=new Function("fetch","nodes",`let profile="Ste",_mbCatalogConfrontoTesto="",_mbCatalogEsclusioniCondivisibili=[],_mbCatalogReference=null;
 const SERVIZIO_PUBBLICA="https://fixture.invalid",$=id=>nodes[id]??={disabled:false,hidden:false,textContent:""};
 ${compare}
 return {read:_mbConfrontaCatalogoConWorker,select:p=>profile=p,ref:()=>_mbCatalogReference};`)(
 url=>{calls.push(url);return wait.promise},nodes);
 const job=api.read();api.select("Diego");wait.resolve(res({stato:{},playlist:[]}));await job;
 assert.equal(calls.length,2);assert.equal(api.ref(),null);
});
const share=chunk('$(\"btnShareCatalogExclusions\")?.addEventListener','function _mbCatalogDiagnosi(');
test("sharing exclusions from a stale comparison is blocked before confirmation or queued writes",()=>{
 let handler;const writes=[],prompts=[];
 new Function("register","writes","prompts",`const profile="Diego",DEFAULT_PROFILE="Ste",_mbCatalogReference={profile:"Ste"},_mbCatalogEsclusioniCondivisibili=[{id:"b-track-1",key:"Ste.b-track-1",category:"deleted-local"}],
 $=()=>({addEventListener:(event,fn)=>register(fn)}),_branoEliminato=()=>true,_soloInPlaylist=new Set(),_chiaveSoloInPlaylist=id=>id,
 toast=()=>{},confirm=msg=>{prompts.push(msg);return true},_eliminatiDaMandareSegna=k=>writes.push(k),_eliminatiRimossiDaMandare=()=>[],LS={set:()=>{}},
 _salvaStatoCondiviso=()=>writes.push("save");
 ${share}`)(fn=>handler=fn,writes,prompts);handler();assert.deepEqual(prompts,[]);assert.deepEqual(writes,[]);
});
