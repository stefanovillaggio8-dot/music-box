import {test} from "node:test";
import assert from "node:assert/strict";
import {serialize} from "node:v8";
import worker,{SyncQueue} from "../cloud/musicbox-sync/worker.mjs";
const action="recap-events-v1",month=new Date().toISOString().slice(0,7);
const A="a".repeat(32),B="b".repeat(32),D="d".repeat(32),eid="9".repeat(32);
const secret={Ste:"s".repeat(48),Diego:"d".repeat(48)},origin="https://stefanovillaggio8-dot.github.io";
function fixture(){
  const env={PROFILE_TOKENS:JSON.stringify(secret),RECAP_EVENTS_V1:"enabled",RUNNER_TOKEN:"r".repeat(48)};
  const stores=new Map();
  env.QUEUE={idFromName:s=>s,get(p){
    if(!stores.has(p)){
      const kv=new Map();let chain=Promise.resolve();
      const queue=new SyncQueue({storage:{transaction(fn){
        const run=chain.then(()=>fn({get:async k=>structuredClone(kv.get(k)),
          put:async(k,v)=>kv.set(k,structuredClone(v)),delete:async k=>kv.delete(k)}));
        chain=run.catch(()=>{});return run;
      }}},env);
      stores.set(p,{fetch:(url,init)=>queue.fetch(new Request(url,init))});
    }
    return stores.get(p);
  }};
  async function send(install,events=[],opts={}){
    const profile=opts.profile||"Ste",token=opts.token??secret[profile];
    const payload={action,profile,install,...(opts.del?{operation:"delete"}:{operation:"sync",month,events}),...opts.extra};
    const out=await worker.fetch(new Request(origin+"/v1",{method:"POST",body:JSON.stringify(payload),
      headers:{origin,authorization:"Bearer "+token}}),env);
    return {status:out.status,data:await out.json()};
  }
  return {send,env};
}
test("profile bearer only, disabled without flag, install-scoped identities and no metadata keys",async()=>{
  const {send,env}=fixture();
  const reading=await send(A,[],{token:secret.Diego});assert.equal(reading.status,401);
  assert.equal((await send(A,[],{token:env.RUNNER_TOKEN})).status,401);
  assert.equal((await send(B,[[A+":"+eid,"song-12",10000]])).status,400);
  assert.equal((await send(A,[],{extra:{title:"Should never enter cloud"}})).status,400);
  env.RECAP_EVENTS_V1="disabled";
  assert.equal((await send(A)).status,404);
});
test("overlapping/offline replay changes seconds monotonically without counted copies",async()=>{
  const {send}=fixture(),event=A+":"+eid, second=A+":"+"8".repeat(32);
  const responses=await Promise.all([send(A,[[event,"song-12",23000]]),send(A,[[event,"song-12",10000]]),send(A,[[second,"song-12",19000]])]);
  assert.ok(responses.every(r=>r.status===200));
  assert.deepEqual((await send(B)).data.remote,[["song-12",2,42000]]);
  assert.deepEqual((await send(A)).data.remote,[]);
  assert.deepEqual((await send(D,[],{profile:"Diego"})).data.remote,[]);
  assert.equal((await send(A,[[event,"song-13",24000]])).status,409);
  assert.deepEqual((await send(B)).data.remote,[["song-12",2,42000]]);
  assert.equal((await send(A,[],{del:true})).status,200);
  assert.equal((await send(A,[[event,"song-12",23000]])).status,409);
  assert.deepEqual((await send(B)).data.remote,[]);
});

test("a full shard rejects only new events there and does not lose valid updates or peers",async()=>{
  const {send}=fixture(),track="z".repeat(72);
  const event=(n,prefix="0")=>prefix+n.toString(16).padStart(31,"0");
  const rows=Array.from({length:900},(_,i)=>[A+":"+event(i),track,21000000]);
  const stored=Object.fromEntries(rows.map(([id,t,ms])=>[id.slice(33),[t,ms]]));
  assert.ok(Buffer.byteLength(JSON.stringify(stored))<128*1024);
  assert.ok(serialize(stored).byteLength<128*1024);
  for(let i=0;i<rows.length;i+=48){
    const r=await send(A,rows.slice(i,i+48),{extra:{includeRemote:false}});
    assert.equal(r.status,200);assert.equal(r.data.acks.length,Math.min(48,rows.length-i));assert.equal(r.data.remote,undefined);
  }
  const rejected=event(901),newShard=event(1,"1"),existing=event(2);
  const mix=await send(A,[[A+":"+rejected,track,21000000],[A+":"+existing,track,21500000],[A+":"+newShard,track,21000000]]);
  assert.equal(mix.status,200);
  assert.deepEqual(mix.data.full,[rejected]);
  assert.deepEqual(mix.data.acks,[existing,newShard]);
  assert.deepEqual((await send(B)).data.remote,[[track,901,901*21000000+500000]]);
});

test("installation capacity is retryable after another installation opts out",async()=>{
  const {send}=fixture(),track="test",devices=Array.from({length:13},(_,i)=>i.toString(16).padStart(32,"f"));
  const event=id=>[[id+":"+eid,track,10000]];
  for(const id of devices.slice(0,12))assert.deepEqual((await send(id,event(id))).data.acks,[eid]);
  const newcomer=devices[12],out=await send(newcomer,event(newcomer));
  assert.equal(out.status,200);assert.deepEqual(out.data.capacity,[eid]);assert.deepEqual(out.data.full,[]);
  assert.equal((await send(devices[0],[],{del:true})).status,200);
  assert.deepEqual((await send(newcomer,event(newcomer))).data.acks,[eid]);
});

test("Recap is refused if the configured profile credentials are not independent",async()=>{
  const {send,env}=fixture();
  env.PROFILE_TOKENS=JSON.stringify({Ste:secret.Ste,Diego:secret.Ste});
  assert.equal((await send(A)).status,403);
});

test("Existing device opt-out cannot be blocked by an old lifetime revocation cap",async()=>{
  const {send}=fixture();
  for(let i=0;i<257;i++)assert.equal((await send(i.toString(16).padStart(32,"0"),[],{del:true})).status,200);
  assert.equal((await send(A,[[A+":"+eid,"song-12",10000]])).status,200);
  assert.equal((await send(A,[],{del:true})).status,200);
  assert.equal((await send(A,[[A+":"+eid,"song-12",10000]])).status,409);
  assert.deepEqual((await send(B)).data.remote,[]);
});
