"use strict";
const {test}=require("node:test"),assert=require("node:assert/strict"),fs=require("node:fs");
const app=fs.readFileSync(process.env.MB_APP||require("node:path").join(__dirname,"../app.js"),"utf8");
const deferred=()=>{let resolve,reject;const promise=new Promise((a,b)=>{resolve=a;reject=b});return {promise,resolve,reject}};
const spin=async pred=>{for(let i=0;i<50&&!pred();i++)await Promise.resolve();assert.ok(pred(),"awaited stage reached")};
const chunk=(start,end)=>{let a=app.indexOf(start),b=app.indexOf(end,a);assert.ok(a>=0&&b>a);return app.slice(a,b)};
const rawLoad=chunk("  async function loadAll(","  /* L'indice pubblicato contiene solo gli ID LRCLIB");
const load=app.includes("  let _libraryLoadGeneration=0;")?"let _libraryLoadGeneration=0;\n"+rawLoad:rawLoad;
function fixture(){
 const wait=deferred(),calls=[],renders=[],mem=new Map(),builtin=[{title:"Ste music",file:"s.mp3",artist:"A",profile:"Ste"},{title:"Diego music",file:"d.mp3",artist:"B",profile:"Diego"}];
 const api=new Function("e",`
 let profile="Ste",tracks=[],_indiceCondiviso=null,_ultimiDuplicati=0,query="",favOnly=false,soloMaiAscoltati=false,_playlistAttiva="";
 const DEFAULT_PROFILE="Ste",BUILTIN=e.builtin,PALETTE=["a"],hiddenTracks=new Set(),_urlCopertineSalvate=new Map(),_copieLocali=e.mem;
 const dbAllCover=async()=>[],dbAll=()=>{e.calls.push(profile);return e.calls.length===1?e.wait.promise:Promise.resolve(e.records)};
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
 ({wait,calls,renders,mem,builtin,records:[]});
 return {api,wait,calls,renders};
}
test("a deferred old-profile library read cannot mix tracks into a newly selected account",async()=>{
 const {api,wait,calls,renders}=fixture();const first=api.load();await spin(()=>calls.length===1);
 api.switchTo("Diego");await api.load();assert.deepEqual(api.rows(),["d.mp3"]);
 wait.resolve([]);await first;
 assert.deepEqual(api.rows(),["d.mp3"]);assert.ok(renders.every(r=>r.owner!=="Diego"||!r.ids.includes("s.mp3")));
});
test("an older same-profile read cannot replace a later completed library refresh",async()=>{
 const {api,wait,calls,renders}=fixture();const old=api.load();await spin(()=>calls.length===1);await api.load();
 wait.resolve([{id:"old-local",title:"Old local",artist:"A",profile:"Ste",blob:{}}]);await old;
 assert.deepEqual(api.rows(),["s.mp3"]);assert.equal(renders.length,1);
});
const copy=chunk("  async function usaCopiaLocale(","  /* Bridge opzionale per il wrapper iOS");
const localHelper=app.includes("  function _chiaveCopiaLocale(")?chunk("  function _chiaveCopiaLocale(","  /* Ste: alcune canzoni si duplicavano"):"";
function lookup({rows=[],wait,initial="Ste"}={}){
 const mem=new Map(),reads=[];
 const api=new Function("e",`
 let profile=e.initial;const DEFAULT_PROFILE="Ste",_copieLocali=e.mem,_chiaveBrano=t=>t.artist&&t.title?t.artist+"|"+t.title:"";
 const dbAll=()=>{e.reads.push(profile);return e.wait?e.wait.promise:Promise.resolve(e.rows)};
 ${localHelper}\n${copy}
 return {find:usaCopiaLocale,set:p=>profile=p};`)({rows,wait,mem,reads,initial});
 return {api,reads,mem};
}
const same={title:"Same",artist:"Artist"},rec=(owner,blob)=>({...same,profile:owner,blob});
test("local playback fallback never uses another account's same-title file or cached record",async()=>{
 const {api}=lookup({rows:[rec("Diego","D"),rec("Ste","S")]});
 assert.equal(await api.find(same),"S");api.set("Diego");assert.equal(await api.find(same),"D");
});
test("another profile's recording alone is not a fallback for current profile",async()=>{
 const {api}=lookup({rows:[rec("Diego","D")]});assert.equal(await api.find(same),null);
});
test("a profile switch while the local fallback reads IndexedDB discards the obsolete result",async()=>{
 const wait=deferred(),{api,reads}=lookup({wait});const job=api.find(same);await spin(()=>reads.length===1);
 api.set("Diego");wait.resolve([rec("Ste","S")]);assert.equal(await job,null);
});
const manifest=chunk("  let _ytOnlineCache = [];","  // Per i link YouTube mostriamo voci");
const response=items=>({ok:true,json:async()=>items});
const item={title:"New",artist:"One",file:"songs/youtube-Abcdef12345.mp3",profile:"Ste"};
function manifestFixture(fetch){
 const api=new Function("fetch",`const APP_VERSION="6.842",_riparaTestoMetadati=x=>x;\n${manifest}\nreturn {read:_braniYouTubePubblicati};`)(fetch);
 return api;
}
test("a concurrent manifest read waits for the same in-flight fresh response instead of false empty catalogue",async()=>{
 const wait=deferred();let calls=0;const api=manifestFixture(()=>{calls++;return wait.promise});
 const a=api.read(),b=api.read();wait.resolve(response([item]));
 const [x,y]=await Promise.all([a,b]);assert.equal(calls,1);assert.equal(x.length,1);assert.equal(y.length,1);
});
test("failed manifest fetch remains immediately retryable and does not claim freshness",async()=>{
 let calls=0,down=true;const api=manifestFixture(async()=>{calls++;if(down)throw Error("offline");return response([item])});
 assert.deepEqual(await api.read(),[]);down=false;assert.equal((await api.read()).length,1);assert.equal(calls,3);
});
test("a negative fallback lookup does not hide a later locally imported copy",async()=>{
 const rows=[],{api,reads}=lookup({rows});assert.equal(await api.find(same),null);
 rows.push(rec("Ste","S"));assert.equal(await api.find(same),"S");assert.equal(reads.length,2);
});
test("unknown/empty identity cannot select an unrelated local file",async()=>{
 const {api,reads}=lookup({rows:[{profile:"Ste",title:"",artist:"",blob:"unrelated"}]});
 assert.equal(await api.find({title:"",artist:""}),null);assert.equal(reads.length,0);
});
const callback=chunk("    const failingId=currentId,failingAudio=audio","    return;\n  }\n  rebuildAudio(true);");
function fallbackFixture(){
 const wait=deferred(),events=[];
 const api=new Function("e",`
 let currentId="same",audio={id:1},profile="Ste",_vuoleSuonare=true,_pausaEsplicita=false;
 const t={},usaCopiaLocale=()=>e.wait.promise,_avvisaBranoNonDisponibile=()=>e.events.push("unavailable"),
 segnalaErrore=()=>{},createAudio=()=>({id:2}),_assegnaAudioSorgente=()=>e.events.push("source"),
 URL={createObjectURL:()=>"blob:fixture"},_applicaAudio=()=>{},doPlay=()=>e.events.push("play");
 ${callback}
 return {profile:p=>profile=p,pause:()=>{_vuoleSuonare=false;_pausaEsplicita=true}};`)({wait,events});
 return {api,wait,events};
}
test("a pending local-fallback callback does not play or stop an identical track after account switch",async()=>{
 const {api,wait,events}=fallbackFixture();api.profile("Diego");wait.resolve("blob");await Promise.resolve();
 assert.deepEqual(events,[]);
});
test("explicit Pause while a local fallback is pending remains authoritative",async()=>{
 const {api,wait,events}=fallbackFixture();api.pause();wait.resolve("blob");await Promise.resolve();
 assert.deepEqual(events,[]);
});
test("an authorized still-current playback uses its own available fallback normally",async()=>{
 const {wait,events}=fallbackFixture();wait.resolve("blob");await Promise.resolve();
 assert.deepEqual(events,["source","play"]);
});
