"use strict";
const fs = require("node:fs");
const assert = require("node:assert/strict");
const {test} = require("node:test");
const app = fs.readFileSync("app.js", "utf8");
const owners = ["Ste", "Diego", "Emanuele", "Damiano", "Thomas"];
const epoch = "e-reset-20261031|";
const section = (start,end) => {
  const a=app.indexOf(start), b=app.indexOf(end,a+start.length);
  assert.ok(a>=0&&b>a,start);
  return app.slice(a,b);
};
function setup(){
  const local=new Map();
  const raw={};
  const key=(owner,month)=>"m:"+month+"|"+(owner==="Emanuele"?epoch:"")+"shared-song-id";
  owners.forEach((owner,i)=>{
    const row=(s,v)=>Object.freeze({s,v,t:"Brano "+owner,a:"Artista "+owner});
    raw[owner]=Object.freeze({
      [key(owner,"2026-12")]:row(60*(i+1),i+1),
      [key(owner,"2027-01")]:row(25*(i+1),1),
      ["m:2026-11|legacy-skip"]:row(0,200),
      ...(owner==="Emanuele"?{"m:2026-12|shared-song-id":row(9999,999)}:{})
    });
  });
  const api=new Function("local","raw","epoch", `
    let profile="Ste";
    const _EPOCH_EMANUELE=epoch, BUILTIN=[], tracks=[];
    const LS={get:(k,d)=>local.get(k)??d,set:(k,v)=>local.set(k,structuredClone(v))};
    const statisticheProfilo=nome=>raw[nome];
    const _recapCover=()=>"",_tempoTesto=s=>s+" secondi";
    `+section("  function _chiaveMensile(","  function statisticheProfilo(")
    +section("function _titoloPerSchermo","function _riparaMetadatiTraccia")
    +section("  /* MUSIC BOX RECAP:", "  let _recapStories=")
    +section("  function _recapMesiConsecutivi(","  function _recapMostraStory(")
    +`return {monthly:_chiaveMensile, archive:_recapArchiviaAnni, read:_recapStatsDelProfilo,
      select:nome=>{profile=nome}, streak:_recapMesiConsecutivi, stories:_recapStoriesPer};`)(local,raw,epoch);
  return {api,raw,local,key};
}
test("five owners with shared song IDs stay isolated at the local New Year boundary",()=>{
  const {api,raw,local,key}=setup();
  const last=new Date(2026,11,31,23,59,59), viewing=new Date(2027,0,1,0,0,0);
  const first=new Date(2027,0,2,0,0,0);
  assert.equal(api.monthly("id",last),"m:2026-12|id");
  assert.equal(api.monthly("id",viewing),null);
  assert.equal(api.monthly("id",first),"m:2027-01|id");
  owners.forEach((owner,i)=>{
    api.select(owner);
    api.archive(viewing);
    assert.deepEqual([api.read(owner,2026,viewing).secondi,api.read(owner,2026,viewing).ascolti],[60*(i+1),i+1]);
  });
  assert.equal(local.size,0);
  for(const owner of owners){api.select(owner);api.archive(first);}
  assert.deepEqual([...local.keys()].sort(),owners.map(owner=>"mb.recap.archivio.v1."+owner+".2026").sort());
  owners.forEach((owner,i)=>{
    const k=key(owner,"2026-12"),before=raw[owner];
    raw[owner]={...before,[k]:{...before[k],s:99999}};
    const archived=api.read(owner,2026,first),running=api.read(owner,2027,first);
    assert.equal(archived.secondi,60*(i+1));
    assert.equal(archived.topBrani[0].titolo,"Brano "+owner);
    assert.equal(running.secondi,25*(i+1));
    assert.equal(running.topBrani[0].titolo,"Brano "+owner);
    assert.equal(before[k].s,60*(i+1));
  });
});
test("calendar highlights only the earliest longest continuous run inside the Recap year",()=>{
  const {api}=setup();
  const sequence=active=>Array.from({length:12},(_,i)=>({numero:i+1,secondi:active.includes(i+1)?30:0}));
  assert.deepEqual(api.streak(sequence([])),{numero:0,inizio:0,fine:0});
  assert.deepEqual(api.streak(sequence([1,4,5,8,9,12])),{numero:2,inizio:4,fine:5});
  const base={nome:"Ste",anno:2026,secondi:150,ascolti:5,braniDistinti:2,artistiDistinti:2,
    topBrani:[],topArtisti:[],mesi:sequence([1,3,4,5,12])};
  const habit=api.stories(base,false).find(card=>card.theme==="habit").html;
  assert.equal((habit.match(/active streak/g)||[]).length,3);
  assert.match(habit,/Marzo \/ Maggio/);
  assert.match(habit,/role="img" aria-label="Gennaio: con ascolti, Febbraio: nessun ascolto/);
  assert.match(habit,/<b>3<\/b><small>mesi di fila<\/small>/);
  assert.equal(api.stories({...base,secondi:0,mesi:sequence([])},false).some(card=>card.theme==="habit"),false);
});
