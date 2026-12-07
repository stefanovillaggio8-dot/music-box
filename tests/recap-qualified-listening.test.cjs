"use strict";
const fs=require("node:fs"),assert=require("node:assert/strict"),{test}=require("node:test");
const app=fs.readFileSync("app.js","utf8");
const block=app.slice(app.indexOf("  let _statsSessione = null;"),app.indexOf("  let _statsPosVisto = 0;"));
const {start,qualify,event}=new Function(block+"return {start:_nuovaSessioneAscolto,qualify:_qualificaAscolto,event:_recapEventoQualificato};")();
test("skip sessions cannot add up, including a quick replay of the same track",()=>{
  for(let i=0;i<20;i++)assert.deepEqual(qualify(start("same","Ste"),1,180,"m:2026-12"),{nuovo:false,mensili:0,nuovoMensile:false});
});
test("qualified playback flushes actual time once and does not add another play",()=>{
  const s=start("song","Ste"), month="m:2026-12";
  assert.equal(qualify(s,7,180,month).mensili,0);
  assert.deepEqual(qualify(s,3.2,180,month),{nuovo:true,mensili:10.2,nuovoMensile:true});
  assert.deepEqual(qualify(s,2,180,month),{nuovo:false,mensili:2,nuovoMensile:false});
});
test("January 1 is lifetime-only, and monthly buffers never leak into a new period",()=>{
  const s=start("short","Ste");
  assert.deepEqual(qualify(s,3,8,null),{nuovo:false,mensili:0,nuovoMensile:false});
  assert.deepEqual(qualify(s,1,8,null),{nuovo:true,mensili:0,nuovoMensile:false});
  assert.deepEqual(qualify(s,4,8,"m:2027-01"),{nuovo:false,mensili:4,nuovoMensile:true});
  const t=start("long","Ste");
  assert.equal(qualify(t,9,180,"m:2027-02").mensili,0);
  assert.equal(qualify(t,2,180,"m:2027-03").mensili,0);
});
test("playback Recap event identity does not change on revisiting a month after a calendar change",()=>{
  const jan="m:2027-01",feb="m:2027-02",s=start("song","Ste");
  assert.equal(qualify(s,10,180,jan).nuovoMensile,true);
  const a=event(s,jan);
  assert.equal(qualify(s,10,180,feb).nuovoMensile,true);
  assert.notEqual(event(s,feb),a);
  assert.equal(qualify(s,10,180,jan).nuovoMensile,true); // unchanged legacy stats
  assert.equal(event(s,jan),a);
  assert.notEqual(event(start("song","Ste"),jan),a); // a real replay is distinct
});
