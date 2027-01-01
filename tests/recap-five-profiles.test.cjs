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
    const navigator={locks:{request:async(_,fn)=>fn()}};
    const _EPOCH_EMANUELE=epoch, BUILTIN=[], tracks=[];
    const LS={get:(k,d)=>local.get(k)??d,set:(k,v)=>local.set(k,structuredClone(v))};
    const statisticheProfilo=nome=>raw[nome];
    const _recapCover=()=>"",_tempoTesto=s=>s+" secondi";
    `+section("  function _chiaveMensile(","  function statisticheProfilo(")
    +section("function _titoloPerSchermo","function _riparaMetadatiTraccia")
    +section("  /* MUSIC BOX RECAP:", "  let _recapStories=")
    +section("  function _recapRitorni(","  function _recapMostraStory(")
    +`return {monthly:_chiaveMensile, archive:_recapArchiviaAnni, read:_recapStatsDelProfilo,
      select:nome=>{profile=nome}, streak:_recapMesiConsecutivi, stories:_recapStoriesPer, record:_recapRegistraRitmo, rhythm:_recapRitmoLocale, optKey:_recapCloudKey, cloudKey:_recapCloudDataKey, cloudRecord:_recapRegistraRitmoCloud, cloudRead:_recapCloudSnapshot};`)(local,raw,epoch);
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
  assert.match(habit,/role="img" aria-label="Gennaio: con ascolti registrati, Febbraio: dati non disponibili/);
  assert.match(habit,/<b>3<\/b><small>mesi di fila<\/small>/);
  assert.equal(api.stories({...base,secondi:0,mesi:sequence([])},false).some(card=>card.theme==="habit"),false);
});
test("monthly returns only use positive top-three observations for the same artist",()=>{
  const {api}=setup();
  const a={titolo:"Risveglio",artista:"A",secondi:90};
  const b={titolo:"Risveglio",artista:"B",secondi:95};
  const m=(numero,topBrani) => ({numero,secondi:100,topBrani});
  const data={nome:"Ste",anno:2026,secondi:300,ascolti:3,braniDistinti:2,artistiDistinti:2,
    topBrani:[b,a],topArtisti:[],mesi:[m(1,[a,b]),m(2,[a,{...a,secondi:2}]),m(3,[{...a,secondi:0}]),m(4,undefined)]};
  const card=api.stories(data,false).find(x=>x.theme==="returning");
  assert.match(card.html,/<h2>Risveglio<\/h2><p>A<\/p>/);
  assert.match(card.html,/<li>Gennaio<\/li><li>Febbraio<\/li>/);
  assert.doesNotMatch(card.html,/<li>Marzo<\/li>|<li>Aprile<\/li>/);
  assert.equal(api.stories({...data,mesi:[m(1,[a]),m(2,[b])]},false).some(x=>x.theme==="returning"),false);
});

test("Recap soundtrack fallback scans once and never picks unrelated or disallowed audio",()=>{
  const part=section("  function _recapTrovaBrano(","  let _recapAudioStatus");
  const calls=[];
  const choose=new Function("tracks","calls","currentId",`
    const profile="Ste",DEFAULT_PROFILE="Ste";
    const _mieiCopiati=()=>new Set(["copied"]);
    const _statNomeNormalizzato=x=>String(x||"").toLowerCase();
    const _riparaTestoMetadati=x=>x;
    const _mixPlayableNow=t=>{calls.push(t.id);return !t.unavailable;};
    `+part+"return _recapTrovaBrano;")([
    {id:"irrelevant",title:"Other",artist:"A",url:"x"},
    {id:"wrong-owner",title:"Winner",artist:"A",url:"x",profile:"Diego"},
    {id:"youtube",title:"Winner",artist:"A",url:"x",youtubeId:"123"},
    {id:"room",title:"Winner",artist:"A",url:"x",source:"stanza-condivisa"},
    {id:"offline-unavailable",title:"Winner",artist:"A",url:"x",unavailable:true},
    {id:"third",title:"Third",artist:"A",url:"x"},
    {id:"copied",title:"Second",artist:"A",url:"x",profile:"Diego"}
  ],calls,"");
  assert.equal(choose(["Winner","Second","Third"].map(titolo=>({titolo,artista:"A"}))).id,"copied");
  assert.deepEqual(calls,["offline-unavailable","third","copied"]);
});

test("taste changes describe only observed monthly winners and do not claim new artists or clock time",()=>{
 const {api}=setup();
 const a={titolo:"Ada & Leo",secondi:12},b={titolo:"Mira <3",secondi:15};
 const data={anno:2026,nome:"Diego",secondi:80,ascolti:5,braniDistinti:3,artistiDistinti:3,
  topArtisti:[b,a],topBrani:[],mesi:[{numero:1,secondi:0},
  {numero:3,secondi:24,artistiDistinti:2,artistiIdentificati:2,topArtisti:[a]},
  {numero:11,secondi:56,artistiDistinti:3,artistiIdentificati:3,topArtisti:[b,a]}]};
 const before=JSON.stringify(data);
 const cards=api.stories(data,false);
 const shift=cards.find(x=>x.theme==="shift").html;
 assert.match(shift,/Ada &amp; Leo/);assert.match(shift,/Mira &lt;3/);
 assert.match(shift,/Marzo/);assert.match(shift,/Novembre/);
 assert.match(cards.find(x=>x.theme==="variety").html,/<h2>Novembre<\/h2>/);
 assert.doesNotMatch(shift,/scoperto|alle ore|primo ascolto/);
 assert.equal(JSON.stringify(data),before);
 assert.equal(api.stories({...data,mesi:[data.mesi[1]]},false).some(x=>x.theme==="shift"||x.theme==="variety"),false);
 const tied={...data.mesi[2],topArtisti:[b,{...a,secondi:b.secondi}]};
 assert.equal(api.stories({...data,mesi:[data.mesi[1],tied]},false).some(x=>x.theme==="shift"),false);
});

test("device rhythm counts qualified local plays without backfilling, crossing profiles or counting January 1",()=>{
  const {api,local}=setup();
  const day=(d,h)=>new Date(2026,11,d,h);
  for(let i=0;i<5;i++)api.record("Ste",day(28,21));
  for(let i=0;i<4;i++)api.record("Ste",day(29,20));
  assert.equal(api.rhythm("Ste",2026),null);
  api.record("Ste",day(30,8));
  for(let i=0;i<20;i++)api.record("Diego",day(28,8));
  api.record("Ste",new Date(2027,0,1,18));
  assert.equal(local.has("mb.recap.ritmo.locale.v1.Ste.2027"),false);
  assert.equal(api.rhythm("Diego",2026),null);
  assert.deepEqual(api.rhythm("Ste",2026),{totale:10,fascia:{i:3,ascolti:9},record:{giorno:"12-28",ascolti:5}});
  const staged=api.read("Ste",2026,new Date(2027,0,2));
  const card=api.stories(staged,false).find(x=>x.tag==="LE ORE DELLA TUA MUSICA");
  assert.match(card.html,/questo dispositivo/);
  assert.match(card.html,/28 Dicembre/);
  api.record("Ste",day(29,21));
  const current=api.rhythm("Ste",2026);
  assert.equal(current.record,null);
  assert.equal(api.read("Ste",2026,new Date(2027,0,2)).ritmoLocale.record.giorno,"12-28");
});

test("Recap clouds only newly opted-in qualified counts and adds only unacknowledged local increments",async()=>{
  const {api,local}=setup();
  const id="a".repeat(32),year=2026,key=api.cloudKey("Ste",id,year);
  const day=(d,h)=>new Date(year,11,d,h);
  api.record("Ste",day(10,21));
  await api.cloudRecord("Ste",day(11,21),{});
  assert.equal(local.has(key),false);
  local.set(api.optKey("Ste"),{enabled:true,id});
  const repeated={};
  await Promise.all([api.cloudRecord("Ste",day(11,21),repeated),api.cloudRecord("Ste",day(11,21),repeated)]);
  await api.cloudRecord("Ste",day(11,9),repeated);
  for(let i=0;i<3;i++)await api.cloudRecord("Ste",day(11,21),{});
  await api.cloudRecord("Ste",day(11,21),null);
  await api.cloudRecord("Ste",day(12,21),{});
  await api.cloudRecord("Ste",day(13,9),{});
  await api.cloudRecord("Diego",day(13,9),{});
  assert.deepEqual(local.get(key),{"12-11":[0,0,0,4],"12-12":[0,0,0,1],"12-13":[0,1,0,0]});
  assert.equal(api.cloudRead("Ste",year),null,"without server receipt, no cloud claim");
  local.set(key+".last",{days:{"12-11":[0,0,0,7],"12-12":[0,0,0,2],"12-13":[0,2,0,0]},
    own:{"12-11":[0,0,0,3],"12-12":[0,0,0,1],"12-13":[0,1,0,0]}});
  assert.deepEqual(api.cloudRead("Ste",year),{totale:12,fascia:{i:3,ascolti:10},record:{giorno:"12-11",ascolti:8},condiviso:true});
  assert.equal(api.cloudRead("Diego",year),null);
  local.set(api.optKey("Ste"),{deleting:true,id});
  assert.equal(api.cloudRead("Ste",year),null);
  assert.ok(local.has("mb.recap.ritmo.locale.v1.Ste.2026"));
});

test("Recap compares only consecutive qualified months and observed top-three climbs",()=>{
  const {api}=setup();
  const a={titolo:"Risveglio <3",artista:"A & B",secondi:55},b={titolo:"Blu",artista:"A",secondi:70},c={titolo:"Rame",artista:"A",secondi:80};
  const m=(numero,secondi,ascolti,topBrani)=>({numero,secondi,ascolti,topBrani});
  const first=m(1,205,3,[c,b,a]),second=m(2,395,6,[{...a,secondi:235},c,b]);
  const data={nome:"Ste",anno:2026,secondi:600,ascolti:9,braniDistinti:3,artistiDistinti:2,topBrani:[a,b,c],topArtisti:[],mesi:[first,second]};
  const before=JSON.stringify(data),cards=api.stories(data,false);
  const tempo=cards.find(x=>x.theme==="tempo"),climb=cards.find(x=>x.theme==="climb");
  assert.match(tempo.html,/Gennaio/);assert.match(tempo.html,/Febbraio/);
  assert.match(tempo.html,/190 secondi/);assert.match(tempo.html,/--recap-bar:52%/);
  assert.match(climb.html,/Risveglio &lt;3/);assert.match(climb.html,/A &amp; B/);
  assert.match(climb.html,/#3/);assert.match(climb.html,/#1/);
  assert.equal(JSON.stringify(data),before);
  const find=(months,theme)=>api.stories({...data,mesi:months},false).some(card=>card.theme===theme);
  assert.equal(find([first,{...second,numero:3}],"climb"),false,"never bridge missing months");
  assert.equal(find([first,{...second,ascolti:1}],"tempo"),false,"don't infer a change from thin data");
  assert.equal(find([first,{...second,topBrani:[{...a,secondi:80},c,b]}],"climb"),false,"tie cannot claim a gain");
  assert.equal(find([first,{...second,topBrani:[{...a,artista:"Different",secondi:235},c,b]}],"climb"),false,"same title isn't the same track");
});
