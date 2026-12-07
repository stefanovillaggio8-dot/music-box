const {test}=require("node:test");
const assert=require("node:assert/strict");
const {change,next,digest,recover,history}=require("../upload-outbox.js");
test("confirmation stores identifiers without audio and duplicates are not queued",()=>{
  const rows=change([],{type:"add",rows:[{id:"a",title:"A",blob:new Blob(["x"])},{id:"a"}]});
  assert.equal(rows.length,1);assert(!("blob" in rows[0]));
  assert.equal(next(JSON.parse(JSON.stringify(rows))).id,"a");
});
test("offline retry backs off and cancel survives reopen",()=>{
  let rows=change([],{type:"add",rows:[{id:"a"}]},0);
  rows=change(rows,{type:"fail",id:"a",transient:true},100);
  assert.equal(next(rows,5000),undefined);assert.equal(next(rows,5100).id,"a");
  rows=change(rows,{type:"cancel",id:"a"},6000);
  assert.equal(next(rows,7000),undefined);
  assert.equal(change(rows,{type:"accept",id:"a"},8000)[0].state,"cancelled");
});
test("only identical bytes give the same digest",async()=>{
  assert.equal(await digest(new Blob(["tone"])),await digest(new Blob(["tone"])));
  assert.notEqual(await digest(new Blob(["tone"])),await digest(new Blob(["tones"])));
});
test("repair picks only exhausted temporary failures and keeps manual failures untouched",()=>{
  let rows=change([],{type:"add",rows:[{id:"a"},{id:"b"},{id:"c"}]},0);
  for(let i=0;i<6;i++)rows=change(rows,{type:"fail",id:"a",transient:true},i+1);
  rows=change(rows,{type:"fail",id:"b",transient:false},7);
  rows=change(rows,{type:"cancel",id:"c"},8);
  assert.deepEqual(recover(rows),["a"]);
});
test("history reports accepted and duplicate uploads without storing audio, tokens or tickets",()=>{
  let rows=change([],{type:"add",rows:[{id:"a",title:"A"}]},0);
  rows=change(rows,{type:"accept",id:"a",duplicate:true},10);
  const events=history([{...rows[0],digest:"not in the output"}],
    [{title:"B",state:"completed",kind:"manual-batch",finished:20,lease:"not in the output"}]);
  assert.deepEqual(events.map(x=>x.label),["Ricerca e conversione concluse","Duplicato evitato"]);
  assert(!JSON.stringify(events).includes("not in the output"));
});
