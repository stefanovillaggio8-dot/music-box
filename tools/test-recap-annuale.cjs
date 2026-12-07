"use strict";
const fs=require("node:fs"),vm=require("node:vm"),assert=require("node:assert/strict");
const code=fs.readFileSync("app.js","utf8");
const state=JSON.parse(fs.readFileSync("stato.json","utf8"));
// Production snapshot is a read-only fixture. The cloud may retain counters
// from before Emanuele's reset. Prove the app excludes them from both merge
// and export rather than requiring somebody to delete rows from stato.json.
const epoch="e-reset-20261031|";
const snapshot=state.statistiche.Emanuele||{};
const active=Object.keys(snapshot).filter(k=>/^(?:m:[0-9]{4}-(?:0[1-9]|1[0-2])\|)?e-reset-20261031\|.+$/.test(k));
assert(active.length>0,"Mancano gli ascolti correnti di Emanuele nella fotografia di produzione");
for(const k of active){
  const row=snapshot[k];
  assert.ok(Number.isFinite(row.s)&&row.s>=0&&Number.isInteger(row.v)&&row.v>=0,
    "Contatore corrente di Emanuele non valido");
}
assert(Object.keys(state.statistiche.Ste).length>20,"Ste non deve essere modificato");
assert(Object.keys(state.statistiche.Diego).length>20,"Diego non deve essere modificato");
assert(/_resetEmanueleSeNecessario\(\);/.test(code),"Marcatura reset mancante");
const section=(begin,end)=>{
  const a=code.indexOf(begin),b=code.indexOf(end,a+begin.length);
  assert.ok(a>=0&&b>a,begin);
  return code.slice(a,b);
};
const legacy={
  old:{v:42,s:2000},
  "m:2026-11|vecchio":{v:42,s:2000},
  "m:2026-11|prima|e-reset-20261031|falso":{v:42,s:2000},
  "m:2026-13|e-reset-20261031|falso":{v:42,s:2000}
};
const original={...legacy,[epoch+"presente"]:{v:2,s:60}};
const profiles={Emanuele:{stats:original,favs:["favorito"]},Ste:{stats:{soloSte:{s:10,v:1}}}};
const writes=[];
const isolation={
  profileState:name=>profiles[name], allState:()=>profiles,
  writeProfileState:(name,patch)=>{writes.push(name);Object.assign(profiles[name],patch);}
};
vm.runInNewContext(section("  const _EPOCH_EMANUELE","  function _chiaveMensile")+
  section("function _unisciStatistiche","/* I minuti devono anche PARTIRE")+
  "\nthis.api={reset:_resetEmanueleSeNecessario,merge:_unisciStatistiche,exportStats:_statisticheDiTutti};",isolation);
assert.equal(isolation.api.reset(),true);
assert.equal(isolation.api.reset(),false);
assert.strictEqual(profiles.Emanuele.stats,original,"La marcatura non deve riscrivere gli ascolti");
assert.deepEqual(profiles.Emanuele.favs,["favorito"]);
assert.deepEqual(Object.keys(isolation.api.exportStats().Emanuele),[epoch+"presente"]);
const staleRemote=Object.fromEntries(Object.keys(legacy).map(k=>[k,{s:9000,v:91}]));
staleRemote.remoteOnly={s:9000,v:91};
isolation.api.merge({Emanuele:{...snapshot,...staleRemote},Ste:{soloSte:{s:10,v:1}}});
assert.deepEqual(writes,["Emanuele","Emanuele"],"Un profilo immutato non deve essere riscritto");
assert.ok(!Object.hasOwn(profiles.Emanuele.stats,"remoteOnly"),"Non importare nuovi contatori fuori epoca");
for(const k of Object.keys(snapshot)){
  if(!active.includes(k))assert.ok(!Object.hasOwn(profiles.Emanuele.stats,k),"Non recuperare righe storiche dalla fotografia");
}
const outgoing=isolation.api.exportStats();
assert.deepEqual(Object.keys(outgoing.Emanuele).sort(),[...new Set([...active,epoch+"presente"])].sort());
for(const [k,v] of Object.entries(legacy))assert.deepEqual({...profiles.Emanuele.stats[k]},v,"La riga storica locale deve restare intatta");
const start=code.indexOf("  /* MUSIC BOX RECAP:"),
      end=code.indexOf("  const _RECAP_MESI",start);
assert(start>0 && end>start,"Funzioni recap non trovate");
const repairStart=code.indexOf("function _titoloPerSchermo"),repairEnd=code.indexOf("function _riparaMetadatiTraccia");
const ctx={_EPOCH_EMANUELE:"e-reset-20261031|",BUILTIN:[],tracks:[],Map,Array,Object,Number,Math,Date,String};
vm.runInNewContext(code.slice(repairStart,repairEnd)+code.slice(start,end)+"\nthis.recap=_riepilogoAnnoDaStats;",ctx);
const calc=ctx.recap;
const raw={
  "m:2026-11|aaa":{t:"Brano A",a:"Artista X",s:300,v:2},
  "m:2026-11|bbb":{t:"Brano B",a:"Artista Y",s:120,v:1},
  "m:2026-12|aaa":{t:"Brano A",a:"Artista X",s:600,v:3},
  "m:2027-01|aaa":{t:"Brano A",a:"Artista X",s:900,v:1},
  "aaa":{t:"Brano A",a:"Artista X",s:100000,v:999}
};
const r=calc(raw,2026,"Ste");
assert.equal(r.mesi.length,12);
assert.equal(r.secondi,1020);
assert.equal(r.ascolti,6);
assert.equal(r.mesi[10].secondi,420);
assert.equal(r.mesi[11].secondi,600);
assert.equal(r.braniDistinti,2);
assert.equal(r.topBrani[0].titolo,"Brano A");
assert.equal(r.topBrani[0].secondi,900);
assert.equal(r.mesePiuAscoltato.numero,12);
assert.equal(calc(raw,2027,"Ste").secondi,900);
assert.equal(calc(raw,2025,"Ste").secondi,0);
const er=calc({
  "m:2026-11|vecchi":{t:"Vecchio",a:"A",s:9000,v:5},
  "m:2026-11|e-reset-20261031|nuovi":{t:"Nuovo",a:"B",s:30,v:1},
  "m:2026-11|e-reset-20261031|skip":{t:"Skip storico",a:"B",s:0,v:42}
},2026,"Emanuele");
assert.equal(er.secondi,30);
assert.equal(er.ascolti,1);
assert.deepEqual(Array.from(er.topBrani,row=>row.titolo),["Nuovo"]);
console.log("OK: 12 mesi, totale, top annuale, isolamento anni e reset solo Emanuele");
