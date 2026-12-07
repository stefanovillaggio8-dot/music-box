"use strict";
const {test}=require("node:test");
const assert=require("node:assert/strict");
const fs=require("node:fs");
const path=require("node:path");
const vm=require("node:vm");
const app=fs.readFileSync(path.join(__dirname,"..","app.js"),"utf8");
const part=app.slice(app.indexOf("  const _cloudDefaultService ="),app.indexOf("  async function _pubblicaDaTelefono"));
assert(part.includes("async function _pubblicaSulSito"));
const digest="a".repeat(64), origin="https://musicbox-dal-telefono.stefanovillaggio8.workers.dev";
const ticket=(name)=>({ok:true,ticket:name,until:Date.now()+60000});
function setup(initial,replies){
  const audio=new Blob([new Uint8Array(1024*1024+64)],{type:"audio/mpeg"});
  const source={id:"u-receipt-test",profile:"Diego",artist:"",title:"Originale",blob:audio};
  const calls=[],writes=[];
  let stored=initial;
  let storageWrites=0;
  let reads=0;
  class FileReader {
    readAsDataURL(blob){
      assert.equal(blob,audio);
      reads++;
      this.result="data:audio/mpeg;base64,AAAA";
      queueMicrotask(()=>this.onload());
    }
    abort(){}
  }
  const scope=vm.createContext({
    Blob,FileReader,URL,AbortController,setTimeout,clearTimeout,SERVIZIO_PUBBLICA:origin,
    _chiavePubblica:()=>"test-only",window:{},
    LS:{get:()=>stored,set:(_key,v)=>{stored=v;storageWrites++;},remove:()=>{stored=null;}},
    async dbPut(record){writes.push({...record});},
    async fetch(input,init){
      calls.push({phase:new URL(input).searchParams.get("phase"),body:init.body});
      assert(replies.length);
      const data=replies.shift();
      return {ok:true,status:200,async json(){return data;}};
    },
  });
  vm.runInContext(part,scope);
  return {calls,writes,reads:()=>reads,storageWrites:()=>storageWrites,
    stored:()=>stored,source,upload:()=>scope._pubblicaSulSito({...source},undefined,digest)};
}

test("unbound older receipt and malformed digest-bound bodies are re-staged without sending their ticket",async()=>{
  for(const initial of [ticket("legacy"),{...ticket({opaque:"bad"}),digest},{...ticket("wrong-date"),until:String(Date.now()+60000),digest}]){
    const fixture=setup(initial,[ticket("fresh"),{ok:true}]);
    await fixture.upload();
    assert.deepEqual(fixture.calls.map(x=>x.phase),["stage","finish"]);
    assert.equal(fixture.calls[1].body,"fresh");
    assert.equal(fixture.reads(),1);
    assert.equal(fixture.writes[0].blob,fixture.source.blob);
  }
});

test("malformed stage acknowledgements do not finalize or mark the source published",async()=>{
  const fixture=setup(null,[ticket({opaque:"bad"}),ticket("fresh"),{ok:true}]);
  await assert.rejects(fixture.upload(),e=>e.code==="transient"&&/rimasto sul telefono/.test(e.message));
  assert.deepEqual(fixture.calls.map(x=>x.phase),["stage"]);
  assert.equal(fixture.storageWrites(),0);
  assert.deepEqual(fixture.writes,[]);
  await fixture.upload();
  assert.deepEqual(fixture.calls.map(x=>x.phase),["stage","stage","finish"]);
  assert.equal(fixture.writes[0].blob,fixture.source.blob);
});

test("unconfirmed finish preserves a valid digest-bound receipt and retries without re-reading audio",async()=>{
  const initial={...ticket("valid"),digest};
  const fixture=setup(initial,[{result:"not a confirmation"},{ok:true}]);
  await assert.rejects(fixture.upload(),e=>e.code==="transient");
  assert.equal(fixture.stored(),initial);
  assert.deepEqual(fixture.writes,[]);
  await fixture.upload();
  assert.deepEqual(fixture.calls.map(x=>[x.phase,x.body]),[["finish","valid"],["finish","valid"]]);
  assert.equal(fixture.reads(),0);
  assert.equal(fixture.writes[0].blob,fixture.source.blob);
});
