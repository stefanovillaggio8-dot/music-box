
"use strict";
const test=require("node:test");
const assert=require("node:assert/strict");
const fs=require("node:fs");
const path=require("node:path");
const vm=require("node:vm");
const app=fs.readFileSync(path.join(__dirname,"..","app.js"),"utf8");
const part=app.slice(app.indexOf("  const _pcPushLocal="),app.indexOf("  function _pcObserveJobs"));
function setup(options={}){
  const events=[],wires=[],saved=new Map(),elements=new Map();
  const element=id=>{
    if(!elements.has(id))elements.set(id,{open:true,addEventListener(type,fn){this[type]=fn}});
    return elements.get(id);
  };
  const enrollment={endpoint:"https://web.push.apple.com/token",toJSON(){return {endpoint:this.endpoint}},unsubscribe(){assert.fail("Do not unsubscribe other profiles");}};
  let subscription=options.existing?enrollment:null;
  const reg={active:options.workerActive!==false,pushManager:{async getSubscription(){return subscription},async subscribe(input){
    assert.equal(input.userVisibleOnly,true);
    assert.equal(input.applicationServerKey.length,65);
    events.push("subscribe");
    if(options.subscriptionDecision)await options.subscriptionDecision();
    subscription=enrollment;return enrollment;
  }}};
  const Notification={permission:options.denied?"denied":options.granted?"granted":"default",requestPermission(){
    events.push("prompt");return options.decision?options.decision():Promise.resolve("granted");
  }};
  const scope=vm.createContext({
    $:element,profile:"Ste",_pcKey:x=>"pair:"+x,
    _pcBatchActive:(owner,key)=>owner===scope.profile&&key==="paired:"+owner,
    LS:{get:(k,d)=>k.startsWith("pair:")?(options.unpaired?d:"paired:"+k.slice(5)):saved.get(k)??d,
      set:(k,v)=>saved.set(k,v)},
    window:{Notification,matchMedia:()=>({matches:false})},Notification,
    navigator:{userAgent:options.apple?"iPhone":"Chrome",standalone:!!options.standalone,serviceWorker:{getRegistration:async()=>reg}},
    atob,_pcSyncCall:async(owner,key,action,fields)=>{
      assert.equal(key,"paired:"+owner);
      wires.push({owner,action,fields});
      events.push(action);
      if(action==="push-status"){
        if(options.statusError)throw Object.assign(Error(),{status:options.statusError});
        return {enabled:options.enabled!==false,publicKey:"A".repeat(87)};
      }
      if(action==="push-test")return {ok:true,accepted:true};
      return {ok:true};
    }
  });
  vm.runInContext(part,scope);
  const run=name=>vm.runInContext(name,scope);
  return {events,wires,elements,element,saved,scope,run};
}
test("a fresh screen checks capability but never prompts until an explicit click",async()=>{
  const io=setup();
  await io.run("_pcPushRefresh()");
  assert.deepEqual(io.events,["push-status"]);
  assert.equal(io.element("syncPushEnable").disabled,false);
  const p=io.run("_pcPushChange(true)");
  assert.equal(io.events.at(-1),"subscribe");
  await p;
  assert.deepEqual(io.events,["push-status","subscribe","push-subscribe","push-status"]);
  assert.match(io.element("syncPushStatus").textContent,/attivate.*Ste/);
  assert.equal(io.element("syncPushDisable").hidden,false);
});
test("iPhone Safari explains installing to Home, and a disabled server does not prompt",async()=>{
  const bare=setup({apple:true});
  await bare.run("_pcPushRefresh()");
  assert.match(bare.element("syncPushStatus").textContent,/Aggiungi alla schermata Home/);
  assert.deepEqual(bare.events,[]);
  const disabled=setup({apple:true,standalone:true,enabled:false});
  await disabled.run("_pcPushRefresh()");
  await disabled.run("_pcPushChange(true)");
  assert.deepEqual(disabled.events,["push-status"]);
  assert.equal(disabled.element("syncPushEnable").disabled,true);
});
test("revoking a profile leaves the shared browser endpoint and another profile alone",async()=>{
  const io=setup({existing:true,enabled:false});
  io.saved.set("mb.pcPush.v1.Ste",true);io.saved.set("mb.pcPush.v1.Diego",true);
  await io.run("_pcPushRefresh()");
  await io.run("_pcPushChange(false)");
  const revoke=io.wires.find(x=>x.action==="push-unsubscribe");
  assert.equal(revoke.owner,"Ste");
  assert.equal(revoke.fields.endpoint,"https://web.push.apple.com/token");
  assert.equal(io.saved.get("mb.pcPush.v1.Diego"),true);
  assert.equal(io.saved.get("mb.pcPush.v1.Ste"),false);
});
test("switching profiles while the OS permission prompt is open never sends an enrollment",async()=>{
  let finish;
  const io=setup({subscriptionDecision:()=>new Promise(r=>{finish=r})});
  await io.run("_pcPushRefresh()");
  const p=io.run("_pcPushChange(true)");
  io.scope.profile="Diego";finish();await p;
  assert.deepEqual(io.events,["push-status","subscribe","push-status"]);
  assert.match(io.element("syncPushStatus").textContent,/Diego/);
});

test("test push is explicit, scoped to this device and does not claim delivery",async()=>{
  const io=setup({existing:true,granted:true,apple:true,standalone:true});
  io.saved.set("mb.pcPush.v1.Ste",true);
  await io.run("_pcPushRefresh()");
  assert.deepEqual(io.events,["push-status"]);
  assert.equal(io.element("syncPushTest").hidden,false);
  await io.run("_pcSendTestPush()");
  assert.deepEqual(io.events,["push-status","push-test"]);
  assert.equal(io.wires[1].owner,"Ste");
  assert.equal(io.wires[1].fields.endpoint,"https://web.push.apple.com/token");
  assert.match(io.element("syncPushStatus").textContent,/Prova accettata.*Controlla se arriva/);
  io.scope.profile="Diego";
  await io.run("_pcSendTestPush()");
  assert.deepEqual(io.events,["push-status","push-test"]);
});

test("not paired, invalid key and worker installing have actionable different states",async()=>{
  for(const [options,button,matched] of [
    [{unpaired:true},"syncPushPair",/Collega Ste/],
    [{statusError:401},"syncPushPair",/non corrisponde/],
    [{workerActive:false},"syncPushRetry",/installazione/],
    [{statusError:503},"syncPushRetry",/contattare/],
  ]){
    const io=setup({apple:true,standalone:true,...options});
    await io.run("_pcPushRefresh()");
    assert.equal(io.element("syncPushEnable").disabled,true);
    assert.equal(io.element(button).hidden,false);
    assert.match(io.element("syncPushStatus").textContent,matched);
  }
});
