"use strict";
const fs=require("node:fs"),assert=require("node:assert/strict"),{test}=require("node:test");
const app=fs.readFileSync("app.js","utf8");
const monthly=app.slice(app.indexOf("  function _chiaveMensile("),app.indexOf("  function statisticheProfilo("));
const archive=app.slice(app.indexOf("  function _recapAnnoDaArchiviare("),app.indexOf("  let _recapStories="));
const mem=new Map();
const api=new Function("mem","let profile='Ste',raw=123; const LS={get:(k,d)=>mem.get(k)??d,set:(k,v)=>mem.set(k,structuredClone(v))};const statisticheProfilo=()=>raw;const _riepilogoAnnoDaStats=(s,anno,nome)=>({anno,nome,secondi:s,ascolti:1});"+monthly+archive+"return {_chiaveMensile,_recapStatsDelProfilo,_recapArchiviaAnni,set:v=>raw=v};")(mem);
test("January 1 is viewing day; January 2 starts the new yearly counter",()=>{
 assert.equal(api._chiaveMensile("song",new Date(2026,11,31)),"m:2026-12|song");
 assert.equal(api._chiaveMensile("song",new Date(2027,0,1)),null);
 assert.equal(api._chiaveMensile("song",new Date(2027,0,2)),"m:2027-01|song");
});
test("archive freezes historical recap on January 2; keeps profiles and years distinct",()=>{
 assert.equal(api._recapStatsDelProfilo("Ste",2026,new Date(2027,0,1)).secondi,123);
 assert.equal(mem.size,0);
 api._recapArchiviaAnni(new Date(2027,0,2));
 api.set(222);
 assert.equal(api._recapStatsDelProfilo("Ste",2026,new Date(2027,0,3)).secondi,123);
 assert.equal(api._recapStatsDelProfilo("Ste",2027,new Date(2027,0,3)).secondi,222);
 assert.equal(api._recapStatsDelProfilo("Diego",2026,new Date(2027,0,3)).secondi,222);
});
test("recap audio is independent of playById and only starts once per story session",()=>{
 const block=app.slice(app.indexOf("  // Scoped native audio:"),app.indexOf("  function _recapCover("));
 assert.match(block,/new Audio\(\)/);assert.doesNotMatch(block,/\bplayById\(/);
 assert.match(app,/if\(s.theme==="song"&&!_recapAudioStarted\)_recapAvviaAudio\(\)/);
 assert.match(block,/before\.id===currentId&&before\.player===audio/);
});
