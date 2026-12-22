"use strict";
const {test}=require("node:test"),assert=require("node:assert/strict"),fs=require("node:fs");
const app=fs.readFileSync(process.env.MB_APP||require("node:path").join(__dirname,"../app.js"),"utf8");
const deferred=()=>{let resolve,reject;const promise=new Promise((a,b)=>{resolve=a;reject=b});return {promise,resolve,reject}};
const spin=async pred=>{for(let i=0;i<50&&!pred();i++)await Promise.resolve();assert.ok(pred(),"awaited stage reached")};
const chunk=(start,end)=>{let a=app.indexOf(start),b=app.indexOf(end,a);assert.ok(a>=0&&b>a);return app.slice(a,b)};
const rawLoad=chunk("  async function loadAll(","  /* L'indice pubblicato contiene solo gli ID LRCLIB");
const load=app.includes("  let _libraryLoadGeneration=0;")?"let _libraryLoadGeneration=0;\n"+rawLoad:rawLoad;
function fixture(holdSecond=false,holdThird=false){
 const wait=deferred(),waitSecond=deferred(),waitThird=deferred(),calls=[],renders=[],mem=new Map(),builtin=[{title:"Ste music",file:"s.mp3",artist:"A",profile:"Ste"},{title:"Diego music",file:"d.mp3",artist:"B",profile:"Diego"}];
 const api=new Function("e",`
 let profile="Ste",tracks=[],_indiceCondiviso=null,_ultimiDuplicati=0,query="",favOnly=false,soloMaiAscoltati=false,_playlistAttiva="";
 const DEFAULT_PROFILE="Ste",BUILTIN=e.builtin,PALETTE=["a"],hiddenTracks=new Set(),_urlCopertineSalvate=new Map(),_copieLocali=e.mem;
 const dbAllCover=async()=>[],dbAll=()=>{e.calls.push(profile);return e.calls.length===1?e.wait.promise:e.holdSecond&&e.calls.length===2?e.waitSecond.promise:e.holdThird&&e.calls.length===3?e.waitThird.promise:Promise.resolve(e.records)};
 const LS={get:(k,d)=>d},_ytOnlineCache=[],_braniYouTubePubblicati=async()=>[],_branoEliminato=()=>false,
 _idBranoStabile=b=>b.file,_chiaveEliminato=id=>id,_devoVedereBrano=own=>own,stripArtistPrefix=(a,t)=>t,
 _spostaStatistiche=()=>{},_copertinaDelBuiltin=()=>null,_dataAggiuntaBrano=()=>0,_branoInGym=()=>false,
 _doveStaIlBranoConBassi=f=>f,_doveStaIlBrano=f=>f,_branoInRevisione=()=>false,
 _cloudRememberLoaded=()=>{},eGiaCondiviso=()=>false,_chiaveBrano=t=>t.artist+"|"+t.title,hashId=()=>1,
 copertinaNonAffidabile=()=>false,coverInfo=()=>null,URL={createObjectURL:()=> "blob:local"},
 _segnaGiaCondivisi=()=>{},segnalaErrore=()=>{},_dedupLocalePiuCompleto=x=>x,_unisciDuplicatiLocali=x=>x,
 _diChe=()=>{},applicaRinomine=()=>{},_ytBraniDalCloud=async()=>[],_ytCopieDaAltriProfili=async()=>[],_ytAggiornaVociLibreria=()=>{},
 _pulisciFallitiRisolti=()=>{},_programmaRicercaCopertine=()=>{},_riparaCopertineNonPubblicate=async()=>{},_programmaTestiKaraoke=()=>{},
 _aggiornaBadgeFalliti=()=>{},_segna=()=>{},_diag=()=>{},_controllaNuoviBraniMix=()=>{},
 location={host:"fixture"},render=()=>e.renders.push({owner:profile,ids:tracks.map(t=>t.id)});
 ${load}
 return {load:loadAll,switchTo:p=>profile=p,rows:()=>tracks.map(t=>t.id)};`)
 ({wait,waitSecond,waitThird,holdSecond,holdThird,calls,renders,mem,builtin,records:[]});
 return {api,wait,waitSecond,waitThird,calls,renders};
}
test("an awaited superseded reload cannot falsely finish before the latest same-profile snapshot is actually ready",async()=>{
 const {api,wait,waitSecond,calls}=fixture(true);let finished=false;
 const first=api.load().then(()=>{finished=true});await spin(()=>calls.length===1);
 const latest=api.load();await spin(()=>calls.length===2);wait.resolve([]);
 for(let i=0;i<20;i++)await Promise.resolve();
 assert.equal(finished,false,"startup/switch caller must not resume before current library is ready");
 waitSecond.resolve([{id:"new-local",title:"New local",artist:"A",profile:"Ste",blob:{}}]);await Promise.all([first,latest]);
 assert.equal(finished,true);assert.deepEqual(api.rows(),["s.mp3","new-local"]);
});
test("three successive same-profile loads all settle only after the actual latest rows",async()=>{
 const {api,wait,waitSecond,waitThird,calls}=fixture(true,true);let done=0;
 const a=api.load().then(()=>done++);await spin(()=>calls.length===1);
 const b=api.load().then(()=>done++);await spin(()=>calls.length===2);
 wait.resolve([]);await Promise.resolve();
 const c=api.load().then(()=>done++);await spin(()=>calls.length===3);
 waitSecond.resolve([]);for(let i=0;i<20;i++)await Promise.resolve();assert.equal(done,0);
 waitThird.resolve([{id:"newest-local",title:"Newest",artist:"A",profile:"Ste",blob:{}}]);await Promise.all([a,b,c]);
 assert.equal(done,3);assert.deepEqual(api.rows(),["s.mp3","newest-local"]);
});
