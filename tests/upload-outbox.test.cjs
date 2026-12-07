const {test}=require("node:test");
const assert=require("node:assert/strict");
const {change,next,digest}=require("../upload-outbox.js");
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
