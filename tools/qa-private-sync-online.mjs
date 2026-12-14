// Explicit online smoke: does not deploy or contact production; synthetic fixture only.
import assert from "node:assert/strict";
const token=process.env.MB_QA_TOKEN;
const endpoint=new URL(process.env.MB_QA_URL||"https://invalid.invalid");
assert.match(token||"",/^[a-f0-9]{64}$/,"Missing synthetic QA token");
assert.equal(endpoint.protocol,"https:");
assert.equal(endpoint.username,"");assert.equal(endpoint.password,"");
assert.equal(endpoint.port,"");assert.equal(endpoint.pathname,"/");
assert.equal(endpoint.search,"");assert.equal(endpoint.hash,"");
assert.match(endpoint.hostname,/^musicbox-private-sync-qa\.[a-z0-9.-]+$/,"Only a dedicated, approved QA hostname is accepted");
assert.equal(process.env.MB_QA_APPROVED_HOST,endpoint.hostname,"Explicitly confirm the isolated hostname");
const id="a".repeat(40),profile="QAFixture";
let requests=0;
async function call(action,more={},auth=token){
  const res=await fetch(new URL("/v1",endpoint),{method:"POST",redirect:"error",cache:"no-store",
    signal:AbortSignal.timeout(10000),headers:{authorization:"Bearer "+auth,"content-type":"application/json"},
    body:JSON.stringify({profile,id,action,...more})});
  requests++;
  assert.equal(res.headers.get("access-control-allow-origin"),null);
  return {status:res.status,data:await res.json()};
}
const denied=token[0]==="a"?"b".repeat(64):"a".repeat(64);
assert.equal((await call("plan-list",{},denied)).status,401);
assert.equal((await call("plan-list",{profile:"Ste"})).status,403);
assert.equal((await call("spotify-preview")).status,403);
const empty=await call("plan-list");assert.equal(empty.status,200);assert.deepEqual(empty.data.plans,[]);
const initial=await call("plan-create");assert.equal(initial.status,200);
const created=initial.data.plan.created;
assert.equal((await call("plan-write")).status,200);
assert.equal((await call("plan-reuse",{created})).status,200);
assert.deepEqual((await call("plan-reuse-state",{created})).data.snapshot.order,[["p1",1],["p2",2],["p3",3]]);
const edits=[
  {created,revision:0,opId:"1".repeat(32),command:{type:"rename",from:"QA synthetic playlist",name:"QA new name"}},
  {created,revision:0,opId:"2".repeat(32),command:{type:"move",occurrence:"p3",before:"p2"}}
];
const results=await Promise.all(edits.map(e=>call("plan-reuse-edit",e)));
assert.equal(results.filter(r=>r.data.applied).length,1);
assert.equal(results.filter(r=>r.data.conflict).length,1);
for(let i=0;i<results.length;i++)if(results[i].data.conflict)
  assert.equal((await call("plan-reuse-edit",{...edits[i],revision:results[i].data.snapshot.revision})).data.applied,true);
const repeat={created,revision:2,opId:"3".repeat(32),command:{type:"repeat",occurrence:"p1",before:null}};
assert.equal((await call("plan-reuse-edit",repeat)).data.applied,true);
assert.equal((await call("plan-reuse-edit",repeat)).data.existing,true);
const snapshot=(await call("plan-reuse-state",{created})).data.snapshot;
assert.equal(snapshot.name,"QA new name");
assert.deepEqual(snapshot.order,[["p1",1],["p3",3],["p2",2],["r"+"3".repeat(32),1]]);
const del={created,revision:3,opId:"4".repeat(32),command:{type:"delete"}};
assert.equal((await call("plan-reuse-edit",del)).data.applied,true);
assert.equal((await call("plan-remove")).status,200);
assert.equal((await call("plan-reuse-state",{created})).data.snapshot.deleted,true);
assert.equal((await call("plan-reuse-edit",del)).data.existing,true);
console.log(JSON.stringify({isolatedOnlineHTTP:true,syntheticProfile:true,concurrentConflict:true,replayedEdit:true,
  tombstonePersists:true,requests,productionWrites:0,physicalDevice:false,audioPlayback:false}));
