"use strict";
const fs=require("node:fs"),path=require("node:path"),assert=require("node:assert/strict"),{test}=require("node:test");
const app=fs.readFileSync(path.join(__dirname,"../app.js"),"utf8");
const h=app.slice(app.indexOf("function _titoloPerSchermo"),app.indexOf("function _riparaMetadatiTraccia"));
const s=app.slice(app.indexOf("  function _statNomeNormalizzato"),app.indexOf("  const _RECAP_MESI"));
const catalog=[{title:"Favola",artist:"Modà"},{title:"Dove è sempre sole",artist:"Modà"},{title:"Favola",artist:"Another Artist"}];
const api=new Function("BUILTIN","const tracks=[],_EPOCH_EMANUELE='e-reset-20261031|';const _chiaveStatVisibile=(n,k)=>!k.startsWith('m:');"+h+s+"return {_statMetadati,_riepilogoAnnoDaStats,_statRigheAggregate,_annoRecapDisponibile};")(catalog);
test("repair corrupted names and combine rankings without changing listening time",()=>{
 const bad="Mod"+"Ã\u0083Â\u0083".repeat(20);
 const stats={"m:2026-11|bad":{t:"Favola",a:bad,s:60,v:1},"m:2026-11|clean":{t:"Favola",a:"Modà",s:90,v:2},"m:2026-12|other":{t:"Dove Ã¨ sempre sole",a:bad,s:30,v:1}};
 const snapshot=JSON.stringify(stats),d=api._riepilogoAnnoDaStats(stats,2026,"Ste",catalog);
 assert.equal(d.secondi,180);assert.equal(d.topBrani.length,2);assert.equal(d.topBrani[0].artista,"Modà");assert.equal(d.topArtisti.length,1);assert.equal(d.topBrani[1].titolo,"Dove è sempre sole");assert.equal(JSON.stringify(stats),snapshot);
});
test("January 1 eligibility",()=>{assert.equal(api._annoRecapDisponibile(new Date(2026,11,31,23,59)),null);assert.equal(api._annoRecapDisponibile(new Date(2027,0,1)),2026);});
test("same title by unrelated artists remains distinct",()=>{assert.equal(api._statRigheAggregate({a:{t:"Favola",a:"Modà",s:12},b:{t:"Favola",a:"Another Artist",s:18}},"Ste",catalog).length,2);});

test("reversible encoding clones counted once within the same month, separate counters retained",()=>{
 const raw={"m:2026-11|[\"favola\",\"modà\"]":{"t":"Favola","a":"Modà","s":60,"v":1},"m:2026-11|[\"favola\",\"modÃ \"]":{"t":"Favola","a":"ModÃ ","s":60,"v":1},"m:2026-11|[\"favola\",\"modÃÂ \"]":{"t":"Favola","a":"ModÃÂ ","s":90,"v":2},"m:2026-12|[\"favola\",\"modà\"]":{"t":"Favola","a":"Modà","s":60,"v":1}};
 assert.equal(api._riepilogoAnnoDaStats(raw,2026,"Ste",catalog).secondi,210);
});
