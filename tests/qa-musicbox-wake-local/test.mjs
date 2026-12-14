import test from "node:test";
import assert from "node:assert/strict";
import { once } from "node:events";
import {setTimeout as delay} from "node:timers/promises";
import {spawn} from "node:child_process";
import {createServer} from "node:net";
import {mkdtemp,rm} from "node:fs/promises";
import {fileURLToPath} from "node:url";
import {resolve} from "node:path";
const server=createServer();
await new Promise(r=>server.listen(0,"127.0.0.1",r));
const port=server.address().port;
await new Promise(r=>server.close(r));
const base="http://127.0.0.1:"+port;
if(!process.env.WORKERD_BIN)throw Error("Set WORKERD_BIN to the verified local Workerd binary");
const worker=resolve(process.env.WORKERD_BIN), cwd=fileURLToPath(new URL(".",import.meta.url));
let runtime;
const dataDir=await mkdtemp(fileURLToPath(new URL(".probe-state-",import.meta.url)));
async function start(){
  runtime=spawn(worker,["serve","wrangler.json","-s","http=127.0.0.1:"+port,"--data-dir",dataDir],{cwd,stdio:["ignore","ignore","pipe"]});
  let err="";runtime.stderr.on("data",b=>err+=b);
  for(let i=0;i<60;i++){
    try {if((await fetch(base+"/health")).ok) return;}catch{}
    if(runtime.exitCode!==null)break;
    await delay(50);
  }
  throw Error("workerd failed: "+err);
}
async function stop(){
  if(!runtime||runtime.exitCode!==null||runtime.signalCode!==null)return;
  const exited=once(runtime,"exit");runtime.kill("SIGKILL");await exited;
}
const secretA="qa-only-runner-aaaa",secretB="qa-only-runner-bbbb";
const headers=(token=secretA)=>({Authorization:"Bearer "+token});
const api=(name,token=secretA)=>fetch(base+"/A/"+name,{method:name==="state"?"GET":"POST",headers:headers(token)});
const state=()=>api("state").then(r=>r.json());
function open(token=secretA){
  const ws=new WebSocket(base.replace("http","ws")+"/A/wake",{headers:headers(token)});
  return new Promise((resolve,reject)=>{
    ws.addEventListener("open",()=>resolve(ws),{once:true});
    ws.addEventListener("error",reject,{once:true});
  });
}
function event(target,name){
  return new Promise((resolve,reject)=>{
    const timer=setTimeout(()=>reject(Error("timeout for "+name)),2000);
    target.addEventListener(name,e=>{clearTimeout(timer);resolve(e);},{once:true});
  });
}
async function ping(ws){
  const pong=event(ws,"message");ws.send("mb-presence-ping/v1");
  assert.equal((await pong).data,"mb-presence-pong/v1");
}
async function pollState(pred){
  let s;for(let i=0;i<80;i++){s=await state();if(pred(s))return s;await delay(25);}
  throw Error("state failed deadline: "+JSON.stringify(s));
}
test("native Workerd hibernation, scope, timestamp, close checkpoint, and full runtime reset boundary",{timeout:35000},async t=>{
  await start();
  try{
    await t.test("profile B cannot attach on profile A; a login token cannot address the runner route",async()=>{
      await assert.rejects(open(secretB));await assert.rejects(open("qa-user-token"));
      assert.equal((await api("state",secretB)).status,401);
    });
    let socket;
    await t.test("same authenticated socket can receive durable hints and update liveness without invoking JS",async()=>{
      socket=await open();
      let s=await state();assert.equal(s.last,null);assert.equal(s.pingsHandled,0);
      assert.equal(s.writes,0);assert.equal(s.connections,1);
      const mark=s.instance;
      await delay(11000);
      for(let i=0;i<7;i++)await ping(socket);
      s=await state();assert.notEqual(s.instance,mark,"native hibernation reinitializes JS but keeps the socket");
      assert.ok(s.last>Date.now()-2000);assert.equal(s.pingsHandled,0);assert.equal(s.writes,0);
      assert.ok(s.canBlockAt89999);assert.equal(s.canBlockAt90000,false);
      const w=event(socket,"message");const r=await api("enqueue");assert.equal(r.status,200);
      assert.deepEqual(JSON.parse((await w).data),{kind:"wake",rev:1});
    });
    await t.test("close flushes timestamp and reconnect gets a hint for queued state",async()=>{
      const pingState=await state();socket.close(1000,"done");
      const closed=await pollState(s=>s.closedAt!==null&&s.connections===0);
      assert.equal(closed.closedAt,pingState.last);assert.equal(closed.last,pingState.last);
      assert.equal(closed.writes,2);
      socket=await open();
      const response=await api("bootstrap").then(r=>r.json());assert.equal(response.recheck,true);
      assert.equal(response.rev,1);
      await ping(socket);
      const later=await state();assert.ok(later.last>=pingState.last);
    });
    await t.test("full process loss keeps queued state but does not restore uncheckpointed heartbeat",async()=>{
      const before=await state();
      await delay(70);await ping(socket);
      const newer=await state();assert.ok(newer.last>before.closedAt);
      await stop();
      await start();
      const after=await state();
      assert.equal(after.rev,1);assert.equal(after.connections,0);
      assert.equal(after.last,before.closedAt);assert.ok(after.last<newer.last);
    });
    await t.test("persistent WebSocket liveness survives hard runtime loss without an HTTP poll",async()=>{
      const durable=await open();
      let observed;
      const writeCounts=[];
      const timings=[];
      for(let i=0;i<100;i++){
        const reply=event(durable,"message");const start=performance.now();durable.send("mb-presence-persist/v1");
        observed=JSON.parse((await reply).data);assert.equal(observed.kind,"presence");
        timings.push(performance.now()-start);writeCounts.push(observed.writes);
      }
      timings.sort((a,b)=>a-b);
      console.log("MEASURE loopback durable heartbeat n=100 p50ms="+timings[49].toFixed(2)+" p95ms="+timings[94].toFixed(2));
      assert.equal(writeCounts.at(-1)-writeCounts[0],99);
      await stop();await start();
      const after=await state();
      assert.equal(after.rev,1);assert.equal(after.connections,0);
      assert.equal(after.last,observed.at);
      assert.equal(after.writes,observed.writes);
      assert.equal(after.canBlockAt89999,true);assert.equal(after.canBlockAt90000,false);
    });
  }finally{await stop();await rm(dataDir,{recursive:true,force:true});}
});
