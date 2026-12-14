import assert from "node:assert/strict";
import {createRequire} from "node:module";
import {randomBytes} from "node:crypto";
import {mkdtemp,readdir,rm} from "node:fs/promises";
import {tmpdir} from "node:os";
import {join,resolve} from "node:path";
const {Miniflare,convertV4MiniflareOptions}=createRequire(import.meta.url)(process.env.MB_MINIFLARE_DIR||"miniflare");
const raw=resolve("cloud/musicbox-sync"),db=await mkdtemp(join(tmpdir(),"mb-qa-sqlite-"));
const token=randomBytes(32).toString("hex"),id="a".repeat(40),profile="QAFixture";
const until=String(Date.now()+15*60000);
let outbound=0,requests=0;
const modules=["qa-entry.mjs",...(await readdir(raw)).filter(n=>n.endsWith(".mjs")&&n!=="qa-entry.mjs")].map(n=>({type:"ESModule",path:join(raw,n)}));
function start(expiry=until){
  const options={cf:false,host:"127.0.0.1",port:0,rootPath:db,durableObjectsPersist:db,workers:[{
    name:"musicbox-private-sync-qa",modules,modulesRoot:raw,
    compatibilityDate:"2026-11-01",durableObjects:{QUEUE:{className:"QASyncQueue",useSQLite:true}},
    bindings:{QA_MODE:"isolated-fixture-v1",QA_TOKEN:token,QA_UNTIL:expiry},
    outboundService:()=>{outbound++;return new Response("No external HTTP allowed",{status:451});}
  }]};
  // Miniflare v5 persists resources via resourcePersistencePath; the v4
  // compatibility converter does not preserve the old durableObjectsPersist path.
  if(typeof convertV4MiniflareOptions==="function"){
    const {rootPath,durableObjectsPersist,...legacy}=options;
    return new Miniflare({...convertV4MiniflareOptions(legacy),resourcePersistencePath:db});
  }
  return new Miniflare(options);
}
let mf;
const call=async(action,more={},auth=token,headers={})=>{
  const r=await mf.dispatchFetch("http://127.0.0.1/v1",{method:"POST",
    headers:{authorization:"Bearer "+auth,"content-type":"application/json",...headers},
    body:JSON.stringify({profile,id,action,...more})});
  requests++;assert.equal(r.headers.get("access-control-allow-origin"),null);
  return {status:r.status,data:await r.json()};
};
async function restart(expiry=until){await mf?.dispose();mf=start(expiry);}
try{
  await restart();
  assert.equal((await call("plan-list",{},"wrong")).status,401);
  assert.equal((await call("plan-list",{profile:"Ste"})).status,403);
  assert.equal((await call("plan-list",{},token,{origin:"https://stefanovillaggio8-dot.github.io"})).status,404);
  for(const action of ["spotify-preview","enqueue","push-test","publisher-recover","claim"])
    assert.equal((await call(action)).status,403);
  assert.deepEqual((await call("plan-list")).data.plans,[]);
  const startPlan=await call("plan-create",{title:"ignored",total:999});
  assert.equal(startPlan.status,200);assert.equal(startPlan.data.plan.total,3);
  const created=startPlan.data.plan.created;
  assert.equal((await call("plan-write")).status,200);
  assert.equal((await call("plan-reuse",{created})).status,200);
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
  await restart();
  assert.equal((await call("plan-reuse-edit",repeat)).data.existing,true);
  const snapshot=(await call("plan-reuse-state",{created})).data.snapshot;
  assert.equal(snapshot.name,"QA new name");
  assert.deepEqual(snapshot.order,[["p1",1],["p3",3],["p2",2],["r"+"3".repeat(32),1]]);
  const del={created,revision:3,opId:"4".repeat(32),command:{type:"delete"}};
  assert.equal((await call("plan-reuse-edit",del)).data.applied,true);
  assert.equal((await call("plan-remove")).status,200);
  await restart();
  assert.deepEqual((await call("plan-reuse-state",{created})).data.snapshot,{id,created,revision:4,deleted:true});
  assert.equal((await call("plan-reuse-edit",del)).data.existing,true);
  await restart("0");
  assert.equal((await call("plan-list")).status,503);
  assert.equal(outbound,0);
  console.log(JSON.stringify({workerdSQLite:true,qaEntrypoint:true,runtimeRestarts:3,requests,concurrencyConflict:true,
    replayAfterRestart:true,tombstoneAfterRestart:true,expiredTokenDenied:true,outboundAttempts:outbound,
    cloudDeployment:false,productionWrites:0,physicalDevice:false,audioPlayback:false}));
}finally{await mf?.dispose();await rm(db,{recursive:true,force:true});}
