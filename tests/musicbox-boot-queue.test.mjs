import {test} from "node:test";
import assert from "node:assert/strict";
import worker,{SyncQueue,checkPublisherGrant} from "../cloud/musicbox-sync/worker.mjs";
const key=n=>Buffer.alloc(32,n).toString("base64url");
const legacy=key(1), ste=key(2), damiano=key(3), a=key(4), b=key(5);
const roster={pcA:{token:a,profiles:["Ste"]},pcB:{token:b,profiles:["Ste"]}};
const serialize=r=>JSON.stringify(Object.fromEntries(Object.entries(r).map(([id,v])=>[id.toLowerCase(),v])));
function setup(enabled) {
  const env={PROFILE_TOKENS:JSON.stringify({Ste:ste,Damiano:damiano}),
    RUNNER_TOKEN:legacy,BOOT_GRANT_KEY:key(6),BOOT_GRANTS_ENABLED:enabled,
    BOOT_RUNNERS:serialize(roster),AUTHORIZED_AUDIO_HOSTS:"media.example.com,upload.wikimedia.org"};
  const queues=new Map();
  env.QUEUE={idFromName:x=>x,get(name){
    if(!queues.has(name)){
      const map=new Map();
      const instance=new SyncQueue({storage:{transaction:work=>work({
        get:async k=>structuredClone(map.get(k)),
        put:async(k,v)=>map.set(k,structuredClone(v)),
        delete:async k=>map.delete(k)
      })}},env);
      queues.set(name,{fetch:(url,init)=>instance.fetch(new Request(url,init))});
    }
    return queues.get(name);
  }};
  const call=async(action,token,extra={},profile="Ste")=>{
    const reply=await worker.fetch(new Request("https://queue.test/v1",{method:"POST",
      headers:{authorization:"Bearer "+token},body:JSON.stringify({action,profile,...extra})}),env);
    return [reply.status,await reply.json()];
  };
  const health=async()=>(await worker.fetch(new Request("https://queue.test/health"),env)).json();
  return {env,call,health};
}
const decode=token=>JSON.parse(Buffer.from(token.split(".")[1],"base64url"));
test("scoped boot contract is default off and fails closed for invalid secrets; legacy still works",async()=>{
  const {env,call,health}=setup(undefined);
  for(const secret of [env.BOOT_RUNNERS,serialize({pcA:{token:legacy,profiles:["Ste"]}}),
    serialize({pcA:{token:env.BOOT_GRANT_KEY,profiles:["Ste"]}}),
    serialize({pcA:{token:a,profiles:["Star"]}})]){
    env.BOOT_RUNNERS=secret;
    assert.equal((await health()).scopedRunnerContract,undefined);
    assert.equal((await call("claim",a))[0],401);
    env.BOOT_GRANTS_ENABLED="true";
  }
  assert.equal((await call("claim",legacy))[0],200);
});
test("scoped runner can grant only its profile and live publish lease; RPC revalidation fails on rotation and completion",async()=>{
  const {env,call,health}=setup("true");
  assert.equal((await health()).scopedRunnerContract,"musicbox-lease-upload-v1");
  assert.equal((await call("claim",a,{},"Damiano"))[0],401);
  assert.equal((await call("list",a))[0],401);
  const own=await call("enqueue",ste,{rights:true,link:"https://upload.wikimedia.org/wikipedia/commons/a/a0/Own.mp3"});
  assert.equal(own[0],200);
  const [,claim]=await call("claim",a);
  const lease={id:own[1].id,lease:claim.job.lease};
  assert(!("bootRunner" in claim.job));
  const [,list]=await call("list",ste);
  assert(!("bootRunner" in list.items[0]));
  const grant={...lease,phase:"stage",position:0,sha256:"a".repeat(64),name:"Brano"};
  assert.equal((await call("publish-grant",a,grant))[0],409);
  assert.equal((await call("progress",legacy,{...lease,phase:"publish",bootRunner:{id:"pca"}}))[0],409);
  assert.equal((await call("progress",b,{...lease,phase:"publish"}))[0],409);
  assert.equal((await call("progress",a,{...lease,phase:"publish"}))[0],200);
  assert.equal((await call("publish-grant",legacy,grant))[0],401);
  assert.equal((await call("publish-grant",b,grant))[0],409);
  assert.equal((await call("publish-grant",a,{...grant,position:1}))[0],409);
  const [status,data]=await call("publish-grant",a,grant);
  assert.equal(status,200);
  const claims=decode(data.token);
  for(const token of [a,legacy,ste])assert.equal((await call("boot-revalidate",token,{claims}))[0],404);
  assert.equal(await checkPublisherGrant(env,claims),true);
  assert.equal(await checkPublisherGrant(env,{...claims,sub:"Damiano"}),false);
  assert.equal(await checkPublisherGrant(env,{...claims,position:1}),false);
  env.BOOT_RUNNERS=serialize({...roster,pcA:{token:key(7),profiles:["Ste"]}});
  assert.equal(await checkPublisherGrant(env,claims),false);
  env.BOOT_RUNNERS=serialize(roster);
  assert.equal((await call("finish",a,{...lease,ok:true}))[0],200);
  assert.equal(await checkPublisherGrant(env,claims),false);
});
test("legacy-only audio host is not taken by the restricted service",async()=>{
  const {call}=setup("true");
  assert.equal((await call("enqueue",ste,{rights:true,link:"https://media.example.com/sample.mp3"}))[0],200);
  assert.equal((await call("claim",a))[1].job,null);
  assert.equal((await call("claim",legacy))[1].job.kind,"audio");
});
