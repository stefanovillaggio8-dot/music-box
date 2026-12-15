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
export default {fetch(req,env){
  if(new URL(req.url).pathname==="/__qa__")return env.QUEUE.getByName("QA-A").fetch(req);
  return worker.fetch(req,{...env,...controlled});
}};
export class Probe extends SyncQueue {
  constructor(ctx,env){super(ctx,{...env,...controlled});this.instance=crypto.randomUUID();this.frames=0;}
  webSocketMessage(ws,data){this.frames++;return super.webSocketMessage(ws,data);}
  async fetch(req){
    if(new URL(req.url).pathname==="/__qa__"){
      const state=await this.ctx.storage.get("v1");
      return Response.json({instance:this.instance,frames:this.frames,at:state?.runnerAt,owner:state?.windowsDemandOwner,generic:state?.windowsPresence,native:state?.nativeWindowsPresence});
    }
    return super.fetch(req);
  }
}
`;
async function runtime(flag,callback,durable="disabled",idleCheck="disabled",demand="disabled"){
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
    vars:{WINDOWS_WAKE_HINTS_V1:flag,WINDOWS_WAKE_DURABLE_V3:durable,WINDOWS_WAKE_DEMAND_V1:demand,WINDOWS_WAKE_IDLE_CHECK_V3:idleCheck,WINDOWS_WAKE_RUNNERS:idleCheck==="enabled"?"local-a":"local-a,local-b,cloud",
      AUTHORIZED_AUDIO_HOSTS:"upload.wikimedia.org",RUNNER_TOKEN:legacy,PROFILE_TOKENS:JSON.stringify({[A]:pa,[B]:pb}),
      BOOT_GRANTS_ENABLED:"true",BOOT_GRANT_KEY:key(8),
      BOOT_RUNNERS:JSON.stringify({"local-a":{token:a,profiles:[A]},"local-b":{token:b,profiles:[B]},
        other:{token:other,profiles:[A]},cloud:{token:cloud,profiles:[A]}}),
      LICENSED_CLOUD_BATCH_RUNNERS:"cloud",
      PLAYLIST_METADATA_V1:"enabled",PLAYLIST_METADATA_PROFILES:A,PLAYLIST_METADATA_SOURCE:"trusted-fixture",
      VERIFIED_WINDOWS_SPOTIFY_V1:"enabled",VERIFIED_WINDOWS_SPOTIFY_PROFILES:A,VERIFIED_WINDOWS_RUNNERS:"local-a",
      NATIVE_PUBLISHER_FENCE_V1:"enabled",VERIFIED_WINDOWS_PUBLISHER_CONTRACT:"position-fence-v1"}
  }));
  let child;
  async function stop(){
    if(child&&child.exitCode===null&&child.signalCode===null){
      const exited=once(child,"exit");child.kill("SIGKILL");await exited;
    }
  }
  async function start(){
    child=spawn(bin,["serve","wrangler.json","-s","http=127.0.0.1:"+port,"--data-dir",join(dir,"sql")],
      {cwd:dir,stdio:["ignore","ignore","pipe"]});
    let error="";child.stderr.on("data",chunk=>error+=chunk);
    let ready=false;
    for(let i=0;i<100;i++){
      if(child.exitCode!==null)break;
      try{if((await fetch(url+"/health")).ok){ready=true;break;}}catch{}
      await delay(25);
    }
    assert.ok(ready,error);
  }
  try{
    await start();
    await callback(url,async()=>{await stop();await start();});
  }finally{
    await stop();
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

const v3="musicbox.runner.wake.v3";
test("v3 durable notification retries, replays on reconnect, and ACK is scoped",{skip:!bin,timeout:22000},()=>runtime("enabled",async url=>{
  assert.equal(await attempt(url,A,b,{protocol:v3}),401);
  const a1=await open(url,A,a,v3), b1=await open(url,B,b,v3);
  const first=event(a1.ws,"message",3000);
  const job=await queue(url,A,pa,"enqueue",{link:audio,rights:true});
  const message=JSON.parse((await first).data);
  assert.deepEqual(Object.keys(message).sort(),["event","type","version"]);
  assert.equal(message.type,"wake");assert.equal(message.version,3);
  assert.match(message.event,/^[a-f0-9-]{36}$/);
  // Drop the first delivery; the same durable identity arrives again without HTTP polling.
  assert.deepEqual(JSON.parse((await event(a1.ws,"message",8500)).data),message);
  a1.ws.close(1000);
  let a2;
  for(let i=0;i<30&&!a2;i++){try{a2=await open(url,A,a,v3);}catch{await delay(35);}}
  assert.ok(a2);
  if(!a2.observed.length)await event(a2.ws,"message",2500);
  assert.deepEqual(JSON.parse(a2.observed[0]),message);
  const ack=JSON.stringify({type:"ack",version:3,event:message.event});
  // Wrong-scope ACK cannot clear the pending event. An ACK before taking a lease
  // is only a receipt; it must not grant or change a job.
  b1.ws.send(ack);
  assert.equal((await queue(url,A,pa,"list")).items[0].state,"queued");
  const claimed=await queue(url,A,a,"claim");assert.equal(claimed.job.id,job.id);
  a2.ws.send(ack);a2.ws.send(ack);
  await delay(7400);
  assert.deepEqual(a2.observed.map(x=>JSON.parse(x)),[message]);
  assert.deepEqual(b1.observed,[]);
  assert.equal((await queue(url,A,a,"claim")).job,null);
  a2.ws.close();b1.ws.close();
},"enabled"));

test("v3 pending notice and original lease semantics survive a real Workerd process kill",{skip:!bin,timeout:14000},()=>runtime("enabled",async(url,restart)=>{
  const conn=await open(url,A,a,v3);
  const p=event(conn.ws,"message");
  const job=await queue(url,A,pa,"enqueue",{link:audio,rights:true});
  const first=(await p).data;
  await restart();
  const next=await open(url,A,a,v3);
  if(!next.observed.length)await event(next.ws,"message",3000);
  assert.equal(next.observed[0],first);
  const claim=await queue(url,A,a,"claim");assert.equal(claim.job.id,job.id);
  next.ws.send(JSON.stringify({type:"ack",version:3,event:JSON.parse(first).event}));
  assert.equal((await queue(url,A,a,"claim")).job,null);
  next.ws.close();
},"enabled"));

test("v3 outbox retry coexists with Spotify metadata alarm",{skip:!bin,timeout:11000},()=>runtime("enabled",async url=>{
  const conn=await open(url,A,a,v3);
  const first=event(conn.ws,"message");
  const audioJob=await queue(url,A,pa,"enqueue",{link:audio,rights:true});
  const firstEvent=JSON.parse((await first).data);
  const metadata=event(conn.ws,"message",4200);
  const link="https://open.spotify.com/playlist/"+"E".repeat(22);
  assert.equal((await queue(url,A,pa,"playlist-metadata-request",{link,rights:true})).status,200);
  const verifiedEvent=JSON.parse((await metadata).data);
  assert.notEqual(verifiedEvent.event,firstEvent.event);
  conn.ws.send(JSON.stringify({type:"ack",version:3,event:firstEvent.event}));
  const retry=JSON.parse((await event(conn.ws,"message",8500)).data);
  assert.deepEqual(retry,verifiedEvent,"old ACK must not clear a newer generation");
  const list=await queue(url,A,pa,"list");
  assert.ok(list.items.some(x=>x.id===audioJob.id));
  assert.equal(list.items.filter(i=>i.kind==="manual-batch"&&i.batchOrigin==="spotify-verified"&&i.state==="queued").length,1);
  conn.ws.close();
},"enabled"));

test("v3 scoped empty check refreshes presence, and cannot lease queued work",{skip:!bin,timeout:14000},()=>runtime("enabled",async (url,restart)=>{
  const c=await open(url,A,a,v3);
  assert.equal((await queue(url,A,a,"claim",{nativeFenceVersion:1})).windowsIdleCheckV3,true);
  const old=await fetch(url+"/__qa__").then(r=>r.json());await delay(15);
  const eventId="12345678-abcd-4987-abcd-123456789012";
  const request=JSON.stringify({type:"check-idle",version:3,event:eventId});
  assert.ok(request.length<=96);
  const ack=event(c.ws,"message");c.ws.send(request);
  assert.deepEqual(JSON.parse((await ack).data),{type:"idle-result",version:3,event:eventId,idle:true});
  const wake=event(c.ws,"message");await queue(url,A,pa,"enqueue",{link:audio,rights:true});
  await wake;
  const nonIdle=event(c.ws,"message");c.ws.send(request);
  assert.deepEqual(JSON.parse((await nonIdle).data),{type:"idle-result",version:3,event:eventId,idle:false});
  assert.equal((await queue(url,A,pa,"list")).items[0].state,"queued");
  const durableAt=await fetch(url+"/__qa__").then(r=>r.json());
  assert.ok(durableAt.at>old.at);
  assert.deepEqual(durableAt.generic,{at:durableAt.at,ready:true});
  assert.deepEqual(durableAt.native,durableAt.generic);
  await restart();
  const after=await fetch(url+"/__qa__").then(r=>r.json());
  assert.notEqual(after.instance,durableAt.instance);
  assert.equal(after.at,durableAt.at);
  assert.deepEqual(after.native,durableAt.native);
  assert.ok((await queue(url,A,a,"claim")).job.id);
},"enabled","enabled"));

test("demand auto-response is quiet, loses certification on enqueue, and recovers after Workerd kill",{skip:!bin,timeout:14000},()=>runtime("enabled",async(url,restart)=>{
  const conn=await open(url,A,a,v3);
  const old=await fetch(url+"/__qa__").then(r=>r.json());
  const native={nativeFenceVersion:1,windowsWakeDemandV1:1};
  assert.equal((await queue(url,A,a,"claim",native)).windowsDemandV1,true);
  const started=await fetch(url+"/__qa__").then(r=>r.json());
  assert.equal(typeof started.owner,"string");
  for(let i=0;i<5;i++){
    const msg=event(conn.ws,"message");conn.ws.send("mb:wake:demand:ping");
    assert.equal((await msg).data,"mb:wake:demand:idle");
  }
  const after=await fetch(url+"/__qa__").then(r=>r.json());
  assert.equal(after.at,old.at??0);
  assert.equal(after.frames,started.frames,"runtime reply, not webSocketMessage()");
  const wake=event(conn.ws,"message");
  const job=await queue(url,A,pa,"enqueue",{link:audio,rights:true});
  const first=(await wake).data;
  conn.ws.send("mb:wake:demand:ping");
  await delay(120);
  assert.deepEqual(conn.observed.slice(-1),[first]); // no stale empty-queue auto response
  await restart();
  const next=await open(url,A,a,v3);
  if(!next.observed.length)await event(next.ws,"message",3000);
  assert.equal(next.observed[0],first);
  assert.equal((await queue(url,A,a,"claim",native)).job.id,job.id);
  assert.equal((await queue(url,A,a,"claim",native)).job,null);
  next.ws.close();
},"enabled","disabled","enabled"));
