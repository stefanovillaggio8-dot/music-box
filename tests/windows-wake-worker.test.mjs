// Native integration (no production bindings). Run with WORKERD_BIN=/path/to/workerd node --test tests/windows-wake-worker.test.mjs
import test from "node:test";
import assert from "node:assert/strict";
import { once } from "node:events";
import {spawn} from "node:child_process";
import {cp,mkdtemp,rm,writeFile} from "node:fs/promises";
import http from "node:http";
import {createServer} from "node:net";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {setTimeout as delay} from "node:timers/promises";
const bin=process.env.WORKERD_BIN;
const q="musicbox.runner.wake.v1", A="QA-A", B="QA-B", key=n=>Buffer.alloc(32,n).toString("base64url");
const a=key(1),b=key(2),pa=key(3),pb=key(4),legacy=key(5),other=key(6),cloud=key(7);
const source=new URL("../cloud/musicbox-sync/",import.meta.url);
const fixture=`
import worker,{SyncQueue} from "./worker-entry.mjs";
const controlled={
 PLAYLIST_METADATA_PROVIDER:{async getVerifiedPlaylist({id,link}){return {id,link,kind:"playlist",source:"trusted-fixture",
 complete:true,immutableRevisionProven:true,total:1,snapshotId:"next",title:"synthetic",
 tracks:[{position:1,id:"Q".repeat(22),title:"Test",album:"Fixture",artists:["QA"],durationMs:147000}]} }},
 PUBLISHER_PROOF:{async lookupCommitted(){throw Error("Not permitted in this test");}},
};
export default {fetch(req,env){return worker.fetch(req,{...env,...controlled});}};
export class Probe extends SyncQueue {constructor(ctx,env){super(ctx,{...env,...controlled});}}
`;
async function runtime(flag,callback,idle="disabled"){
  const dir=await mkdtemp(join(tmpdir(),"mb-window-wake-"));
  const portServer=createServer();await new Promise(r=>portServer.listen(0,"127.0.0.1",r));
  const port=portServer.address().port;await new Promise(r=>portServer.close(r));
  const url="http://127.0.0.1:"+port;
  await cp(source,dir,{recursive:true});
  await writeFile(join(dir,"probe.mjs"),fixture);
  await writeFile(join(dir,"wrangler.json"),JSON.stringify({
    name:"musicbox-wake-qa",main:"probe.mjs",no_bundle:true,compatibility_date:"2026-11-01",
    durable_objects:{bindings:[{name:"QUEUE",class_name:"Probe"}]},
    migrations:[{tag:"v1",new_sqlite_classes:["Probe"]}],
    vars:{WINDOWS_WAKE_HINTS_V1:flag,WINDOWS_WAKE_IDLE_V2:idle,WINDOWS_WAKE_RUNNERS:"local-a,local-b,cloud",
      AUTHORIZED_AUDIO_HOSTS:"upload.wikimedia.org",RUNNER_TOKEN:legacy,PROFILE_TOKENS:JSON.stringify({[A]:pa,[B]:pb}),
      BOOT_GRANTS_ENABLED:"true",BOOT_GRANT_KEY:key(8),
      BOOT_RUNNERS:JSON.stringify({"local-a":{token:a,profiles:[A]},"local-b":{token:b,profiles:[B]},
        other:{token:other,profiles:[A]},cloud:{token:cloud,profiles:[A]}}),
      LICENSED_CLOUD_BATCH_RUNNERS:"cloud",
      PLAYLIST_METADATA_V1:"enabled",PLAYLIST_METADATA_PROFILES:A,PLAYLIST_METADATA_SOURCE:"trusted-fixture",
      VERIFIED_WINDOWS_SPOTIFY_V1:"enabled",VERIFIED_WINDOWS_SPOTIFY_PROFILES:A,VERIFIED_WINDOWS_RUNNERS:"local-a",
      NATIVE_PUBLISHER_FENCE_V1:"enabled",VERIFIED_WINDOWS_PUBLISHER_CONTRACT:"position-fence-v1"}
  }));
  const child=spawn(bin,["serve","wrangler.json","-s","http=127.0.0.1:"+port],{cwd:dir,stdio:["ignore","ignore","pipe"]});
  let error="";child.stderr.on("data",chunk=>error+=chunk);
  try{
    let ready=false;
    for(let i=0;i<100;i++){
      if(child.exitCode!==null)break;
      try{if((await fetch(url+"/health")).ok){ready=true;break;}}catch{}
      await delay(25);
    }
    assert.ok(ready,error);
    await callback(url);
  }finally{
    if(child.exitCode===null&&child.signalCode===null){const exited=once(child,"exit");child.kill("SIGKILL");await exited;}
    await rm(dir,{recursive:true,force:true});
  }
}
function attempt(url,name,token,{protocol=q,path="/v1/windows-wake",origin}={}){
  return new Promise((resolve,reject)=>{
    const req=http.request(url+path+"?profile="+encodeURIComponent(name),{headers:{
      Connection:"Upgrade",Upgrade:"websocket","Sec-WebSocket-Version":"13","Sec-WebSocket-Key":Buffer.alloc(16,6).toString("base64"),
      "Sec-WebSocket-Protocol":protocol,Authorization:"Bearer "+token,...(origin?{Origin:origin}:{})}},r=>{r.resume();resolve(r.statusCode);});
    req.once("upgrade",(r,socket)=>{socket.destroy();resolve(r.statusCode);});
    req.once("error",reject);req.end();
  });
}
function event(target,type,ms=2000){
  return new Promise((resolve,reject)=>{
    const patch=e=>{clearTimeout(timer);resolve(e);};
    const timer=setTimeout(()=>{target.removeEventListener(type,patch);reject(Error("Timed out: "+type));},ms);
    target.addEventListener(type,patch,{once:true});
  });
}
async function open(url,profile,token,protocol=q){
  const ws=new WebSocket(url.replace("http","ws")+"/v1/windows-wake?profile="+encodeURIComponent(profile),
    {protocols:[protocol],headers:{Authorization:"Bearer "+token}});
  const observed=[];ws.addEventListener("message",e=>observed.push(e.data));
  await Promise.race([event(ws,"open",450),event(ws,"error",450).then(()=>{throw Error("Upgrade refused");})]);
  assert.equal(ws.protocol,protocol);return {ws,observed};
}
async function queue(url,profile,token,action,rest={}){
  const r=await fetch(url+"/v1",{method:"POST",headers:{Authorization:"Bearer "+token,"Content-Type":"application/json"},
    body:JSON.stringify({action,profile,...rest})});return {status:r.status,...await r.json()};
}
const hint='{"type":"wake","version":1}';
const audio="https://upload.wikimedia.org/wikipedia/commons/1/11/Wake-QA.ogg";
test("hint lane is default off; legacy enqueue/claim still work",{skip:!bin,timeout:15000},()=>runtime("disabled",async url=>{
  assert.equal(await attempt(url,A,a),404);
  assert.equal((await queue(url,A,pa,"enqueue",{link:audio,rights:true})).status,200);
  assert.ok((await queue(url,A,a,"claim")).job?.id);
}));
test("auth scope, post-commit wake, rollback-free idempotence, no replay, and alarm-created Spotify job",{skip:!bin,timeout:20000},()=>runtime("enabled",async url=>{
  for(const token of [pa,legacy,b,other,cloud])assert.equal(await attempt(url,A,token),401);
  assert.equal(await attempt(url,A,a,{protocol:"wrong-v1"}),400);
  assert.equal(await attempt(url,A,a,{origin:"https://example.net"}),403);
  const A1=await open(url,A,a), B1=await open(url,B,b);
  assert.deepEqual(A1.observed,[]);
  assert.equal((await queue(url,A,pa,"enqueue",{link:audio,rights:false})).status,400);
  const next=event(A1.ws,"message");const pending=queue(url,A,pa,"enqueue",{link:audio,rights:true});
  assert.equal((await next).data,hint);
  assert.equal(await pending.then(r=>r.status),200);
  const reserved=await queue(url,A,a,"claim");assert.equal(reserved.job?.kind,"audio");
  assert.equal(reserved.job?.attempts,1);
  assert.equal((await queue(url,A,a,"claim")).job,null);
  assert.equal((await queue(url,A,pa,"enqueue",{link:audio,rights:true})).existing,true);
  await delay(100);
  assert.deepEqual(A1.observed,[hint]);assert.deepEqual(B1.observed,[]);
  assert.equal(await attempt(url,A,a),429);
  A1.ws.close(1000,"QA reconnect");
  let A2;
  for(let i=0;i<30&&!A2;i++){
    try{A2=await open(url,A,a);}catch{await delay(30);}
  }
  assert.ok(A2,"closed socket releases this runner slot");
  assert.deepEqual(A2.observed,[]);
  assert.equal((await queue(url,A,a,"finish",{id:reserved.job.id,lease:reserved.job.lease,ok:true})).status,200);
  const wake=event(A2.ws,"message",5000);
  const link="https://open.spotify.com/playlist/"+"E".repeat(22);
  assert.equal((await queue(url,A,pa,"playlist-metadata-request",{link,rights:true})).status,200);
  assert.equal((await wake).data,hint);
  const list=await queue(url,A,pa,"list");
  assert.equal(list.items.filter(i=>i.kind==="manual-batch"&&i.batchOrigin==="spotify-verified"&&i.state==="queued").length,1);
  assert.deepEqual(B1.observed,[]);
  const close=event(A2.ws,"close");
  A2.ws.send("cannot-claim-or-mutate-over-a-socket");
  assert.equal((await close).code,1008);
  assert.deepEqual((await queue(url,A,pa,"list")).items,list.items);
  // A hint cannot be delivered here: the only socket of this profile was closed.
  const miss=await queue(url,A,pa,"enqueue",{link:audio.replace("Wake-QA","Missed-Wake"),rights:true});
  assert.equal(miss.status,200);
  let A3;
  for(let i=0;i<30&&!A3;i++){
    try{A3=await open(url,A,a);}catch{await delay(30);}
  }
  assert.ok(A3);assert.deepEqual(A3.observed,[],"no persisted hint/replay");
  assert.equal((await queue(url,A,a,"claim")).job.id,miss.id,"reconnect or legacy periodic claim finds the missed job");
}));

const v2="musicbox.runner.wake.v2";
test("v2 disabled fails closed; v1 remains available",{skip:!bin,timeout:15000},()=>runtime("enabled",async url=>{
  assert.notEqual(await attempt(url,A,a,{protocol:v2}),101);
  const c=await open(url,A,a);c.ws.close();
}));
test("v2 socket health is scoped and work still uses authenticated HTTP",{skip:!bin,timeout:15000},()=>runtime("enabled",async url=>{
  assert.equal(await attempt(url,A,b,{protocol:v2}),401);
  const c=await open(url,A,a,v2);
  const response=event(c.ws,"message");c.ws.send("mb:wake:ping");
  assert.equal((await response).data,"mb:wake:pong");
  assert.equal((await queue(url,A,a,"claim",{windowsWakeIdleVersion:2})).windowsIdleSafe,true);
  assert.equal((await queue(url,A,pa,"enqueue",{link:audio,rights:true})).status,200);
  const job=(await queue(url,A,a,"claim",{windowsWakeIdleVersion:2})).job;
  assert.ok(job);
  assert.notEqual((await queue(url,A,a,"claim",{windowsWakeIdleVersion:2})).windowsIdleSafe,true);
  c.ws.close();
},"enabled"));
