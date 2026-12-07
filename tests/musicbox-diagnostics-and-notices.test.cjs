"use strict";
const test=require("node:test"),assert=require("node:assert/strict"),fs=require("node:fs"),vm=require("node:vm");
const app=fs.readFileSync(require("node:path").join(__dirname,"..","app.js"),"utf8");
const sw=fs.readFileSync(require("node:path").join(__dirname,"..","sw.js"),"utf8");
const diagnostic=app.slice(app.indexOf("  let _pcDiagnostic=null;"),app.indexOf('  $("pcSyncConnect").addEventListener'));
function setup({offline=false,key="pair",invalid=false,paused=false,publisherKey=true}={}){
 const fields=new Map(),calls={health:0,queue:0,resume:0,repairs:0};
 const $=id=>{
  if(!fields.has(id))fields.set(id,{textContent:"",hidden:true,addEventListener(_,fn){this.click=fn},focus(){this.focused=true}});
  return fields.get(id);
 };
 $("phonePause").click=()=>{calls.resume++;paused=false;};
 let running;
 const _pcReadQueue=()=>running??=(calls.queue++,invalid?Promise.reject(Object.assign(Error("pair"),{status:401})):Promise.resolve({runner:"online",items:[]}));
 const scope=vm.createContext({$,profile:"Ste",_pcKey:x=>x,_phoneOwnerKey:()=> "pause",AbortSignal,
  LS:{get:(k,d)=>k==="pause"?paused:key,set(){calls.repairs++}},
  _pcBatchActive:(owner,pair)=>owner===scope.profile&&pair===key,
  _pcSyncRefresh:async()=>{try{await _pcReadQueue()}catch(_){}},_pcReadQueue,
  navigator:{onLine:!offline},_chiavePubblica:()=>publisherKey?"fixture":"",
  _phoneRows:()=>[],MusicBoxOutbox:{recover:()=>[]},
  fetch:async()=>{calls.health++;return {ok:true,json:async()=>({ok:true})}}
 });
 vm.runInContext(diagnostic,scope);
 return {$,scope,calls};
}
test("diagnostics offline do not send requests or resume an upload",async()=>{
 const {$,calls}=setup({offline:true,paused:true});
 await $("pcSyncCheck").click();
 assert.match($("pcSyncCheckResult").textContent,/offline/);
 assert.equal($("pcSyncFix").hidden,true);
 assert.deepEqual(calls,{health:0,queue:0,resume:0,repairs:0});
});
test("diagnostics share one queue request and only resume a paused upload after a tap",async()=>{
 const {$,calls}=setup({paused:true});
 await $("pcSyncCheck").click();
 assert.deepEqual(calls,{health:1,queue:1,resume:0,repairs:0});
 assert.match($("pcSyncFix").textContent,/Riprendi/);
 $("pcSyncFix").click();
 assert.equal(calls.resume,1);
 assert.equal($("pcSyncFix").hidden,true);
});
test("diagnostics never act on the former profile or expose credentials",async()=>{
 const {$,scope,calls}=setup({invalid:true});
 await $("pcSyncCheck").click();
 assert.match($("pcSyncFix").textContent,/codice del profilo/);
 $("pcSyncFix").click();
 assert.equal($("pcSyncToken").focused,true);
 scope.profile="Diego";$("pcSyncToken").focused=false;
 $("pcSyncFix").click();
 assert.equal($("pcSyncToken").focused,false);
 assert.equal(calls.repairs,0);
 const missing=setup({publisherKey:false});
 await missing.$("pcSyncCheck").click();
 missing.$("pcSyncFix").click();
 assert.equal(missing.$("cloudKey").focused,true);
});
test("push categories use distinct stable tags; repeating one never re-alerts or exposes the payload",async()=>{
 let handler;const rows=[];
 const begin=sw.indexOf("const syncPushBodies"),end=sw.indexOf('self.addEventListener("notificationclick"',begin);
 assert.ok(end>begin&&begin>0);
 vm.runInNewContext(sw.slice(begin,end),{URL,self:{
  addEventListener(type,fn){assert.equal(type,"push");handler=fn;},
  registration:{scope:"https://music.test/",showNotification(name,opts){rows.push({name,opts});return Promise.resolve()}}
 }});
 for(const kind of ["test","completed","ready","ready","action","private"])handler({
  data:{json:()=>({v:1,kind,profile:"PRIVATE"})},waitUntil:()=>{}
 });
 assert.deepEqual(rows.map(x=>x.opts.tag),["test","completed","ready","ready","action","update"].map(k=>"musicbox-sync-"+k));
 assert(rows.every(x=>x.opts.renotify===false&&x.name==="Music Box"));
 assert(!JSON.stringify(rows).includes("PRIVATE"));
});
