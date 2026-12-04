"use strict";
const assert=require("node:assert/strict"),test=require("node:test");
const fs=require("node:fs"),vm=require("node:vm"),path=require("node:path");
const app=fs.readFileSync(path.resolve(__dirname,"../app.js"),"utf8");
const id=n=>String(n).repeat(22),row=(n,extra={})=>({spotifyId:id(n),title:"Test",artist:"Artist",...extra});
function setup(tracks=[]){
  const mem=new Map();
  const LS={get:(k,d)=>mem.get(k)??d,set:(k,v)=>mem.set(k,v),remove:k=>mem.delete(k)};
  const code=app.slice(app.indexOf("function _spotifyIdBrano("),app.indexOf("/* Leggo la lista e la mando al computer. */"));
  const coda=app.slice(app.indexOf("function _spotifyCodeInAttesa("),app.indexOf("/* Il passaggio vero:"));
  assert.ok(code&&coda);
  const c=vm.createContext({LS,tracks,DEFAULT_PROFILE:"Ste",toast(){},_spotifyPlaylistIdValido:v=>/^[A-Za-z0-9]{22}$/.test(v)});
  return {LS,...vm.runInContext(code+coda+"\n({filter:_spotifyNuoviBrani, pending:_spotifyRicordaLavoro, finish:_spotifyLavoroFinito, queue:_spotifyAccodaLista})",c)};
}
test("exact duplicate excluded; same-title versions and other profiles stay separate",()=>{
  const {filter}=setup([row(3,{profile:"Ste"}),row(4,{profile:"Diego"}),row(5,{review:true,profile:"Ste"})]);
  const result=filter([row(1),row(1),row(2),row(3),row(4),row(5)],"Ste");
  assert.deepEqual(Array.from(result.picked,x=>x.spotifyId),[id(1),id(2),id(4),id(5)]);
  assert.equal(result.duplicates,1);
  assert.equal(result.existing,1);
});
test("overlapping queues and accepted sends suppress duplicate work only in the same profile",()=>{
  const {filter,queue,pending,finish}=setup();
  assert.equal(queue([row(1)],"Ste"),true);
  pending("01","Ste",[row(2)]);
  assert.deepEqual(Array.from(filter([row(1),row(2),row(3)],"Ste").picked,x=>x.spotifyId),[id(3)]);
  assert.equal(filter([row(1),row(2)],"Diego").picked.length,2);
  assert.deepEqual(Array.from(filter([row(1),row(2)],"Ste",{ignoraCoda:true}).picked,x=>x.spotifyId),[id(1)]);
  finish("01","Ste");
  assert.deepEqual(Array.from(filter([row(1),row(2)],"Ste").picked,x=>x.spotifyId),[id(2)]);
});
test("public link without IDs uses full title + artist, including version suffixes",()=>{
  const {filter,queue,pending}=setup([{title:"Già",artist:"Ada",profile:"Ste"}]);
  const noId=(title,artist="Ada")=>({title,artist});
  queue([noId("In coda")],"Ste");
  pending("1","Ste",[noId("In corso")]);
  const source=[noId(" Test   song "),noId("test song"),noId("Test song (Live)"),
    noId("test song","Nina"),noId("Già"),noId("In coda"),noId("In corso")];
  const r=filter(source,"Ste");
  assert.deepEqual(Array.from(r.picked,x=>[x.title,x.artist]),[
    [" Test   song ","Ada"],["Test song (Live)","Ada"],["test song","Nina"]]);
  assert.equal(r.duplicates,1);
  assert.equal(r.existing,1);
  assert.equal(r.queued,2);
});
test("an ID-bearing row matches a prior catalog or queue row without an ID",()=>{
  const existing={title:"Catalogo",artist:"Artist",profile:"Ste"};
  const {filter,queue,pending}=setup([existing]);
  queue([{title:"Attesa",artist:"Artist"}],"Ste");
  pending("work","Ste",[{title:"Lavorazione",artist:"Artist"}]);
  const result=filter([row(1,existing),row(2,{title:"Attesa"}),row(3,{title:"Lavorazione"}),row(4)],"Ste");
  assert.deepEqual(Array.from(result.picked,x=>x.spotifyId),[id(4)]);
  assert.equal(result.existing,1);
  assert.equal(result.queued,2);
});
test("queue keeps equal titles by different artists; finished imports have a sync grace period",()=>{
  const {LS,filter,queue,pending,finish}=setup();
  queue([{title:"Song",artist:"A"}],"Ste");
  queue([{title:"Song",artist:"B"}],"Ste");
  assert.equal(LS.get("mb.codaSpotify").length,2);
  pending("work","Ste",[row(1)]);
  finish("work","Ste",true);
  assert.equal(filter([row(1)],"Ste").queued,1);
  LS.get("mb.spotifyLavoriInCorso")[0].quando-=16*60*1000;
  assert.equal(filter([row(1)],"Ste").picked.length,1);
});
