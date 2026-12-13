import assert from "node:assert/strict";
import {createRequire} from "node:module";
import {join,resolve} from "node:path";
import {mkdtemp,rm} from "node:fs/promises";
import {tmpdir} from "node:os";
const {Miniflare}=createRequire(import.meta.url)(process.env.MB_MINIFLARE_DIR||"miniflare");
const raw=resolve(process.argv[2]||".","cloud/musicbox-sync");
const db=await mkdtemp(join(tmpdir(),"mb-v2-revisions-"));
const origin="https://stefanovillaggio8-dot.github.io",key="s".repeat(48),other="d".repeat(48);
const id="a".repeat(40),link="https://open.spotify.com/playlist/"+"A".repeat(22),t={id:"A".repeat(22),title:"Test",artists:["Original"],durationMs:1000};
let blocked=0;
function start(){return new Miniflare({cf:false,host:"127.0.0.1",port:0,durableObjectsPersist:db,workers:[{
 name:"musicbox-reuse-qa",modules:true,modulesRoot:raw,scriptPath:join(raw,"worker-entry.mjs"),compatibilityDate:"2026-07-30",
 durableObjects:{QUEUE:{className:"SyncQueue",useSQLite:true}},
 bindings:{PROFILE_TOKENS:JSON.stringify({Ste:key,Diego:other}),PRIVATE_PLAYLIST_REUSE_V1:"enabled",PRIVATE_PLAYLIST_REUSE_EDITS_V1:"enabled"},
 outboundService:()=>{blocked++;return new Response("No outbound traffic in playlist QA",{status:451});}
}]});}
let mf=start();
const call=async(action,body={},profile="Ste",token=profile==="Ste"?key:other)=>{
 const out=await mf.dispatchFetch("http://127.0.0.1/v1",{method:"POST",headers:{origin,authorization:"Bearer "+token,
   "content-type":"application/json"},body:JSON.stringify({profile,action,id,...body})});
 return {status:out.status,data:await out.json()};
};
try{
 const seeded=await call("plan-create",{origin:"spotify",title:"Private fixture name",link,total:3});
 assert.equal(seeded.status,200);const created=seeded.data.plan.created;
 assert.equal((await call("plan-write",{page:0,tracks:[t,t,{...t,id:"B".repeat(22)}]})).status,200);
 assert.equal((await call("plan-reuse",{created})).status,200);
 const name={created,revision:0,opId:"1".repeat(32),command:{type:"rename",from:"Private fixture name",name:"Name after the edit"}};
 const move={created,revision:0,opId:"2".repeat(32),command:{type:"move",occurrence:"p3",before:"p2"}};
 const results=await Promise.all([call("plan-reuse-edit",name),call("plan-reuse-edit",move)]);
 assert.equal(results.filter(x=>x.data.applied).length,1);assert.equal(results.filter(x=>x.data.conflict).length,1);
 for(let i=0;i<results.length;i++) if(results[i].data.conflict) {
   assert.equal((await call("plan-reuse-edit",{...[name,move][i],revision:results[i].data.snapshot.revision})).data.applied,true);
 }
 const dup={created,revision:2,opId:"3".repeat(32),command:{type:"repeat",occurrence:"p1",before:null}};
 assert.equal((await call("plan-reuse-edit",dup)).data.applied,true);
 assert.equal((await call("plan-reuse-edit",dup)).data.existing,true);
 await mf.dispose();mf=start();
 const snapshot=(await call("plan-reuse-state",{created})).data.snapshot;
 assert.equal(snapshot.name,"Name after the edit");
 assert.deepEqual(snapshot.order,[["p1",1],["p3",3],["p2",2],["r"+"3".repeat(32),1]]);
 assert.equal((await call("plan-reuse-state",{created},"Diego")).status,404);
 assert.equal((await call("plan-reuse-state",{created},"Diego",key)).status,401);
 const del={created,revision:3,opId:"4".repeat(32),command:{type:"delete"}};
 assert.equal((await call("plan-reuse-edit",del)).data.applied,true);
 assert.equal((await call("plan-remove")).status,200);
 await mf.dispose();mf=start();
 assert.deepEqual((await call("plan-reuse-state",{created})).data.snapshot,{id,created,revision:4,deleted:true});
 assert.equal((await call("plan-reuse-edit",del)).data.existing,true);
 assert.equal(blocked,0);
 console.log(JSON.stringify({workerdSQLite:true,profileScoped:true,actualWorker:true,syntheticPlan:true,concurrentConflict:1,
   editsPersistAfterRestart:true,preservesDuplicates:true,deletePersistsAfterSourceRemovalAndRestart:true,replaysOnce:true,
   externalHTTPAttempts:blocked,productionWrites:0}));
}finally{await mf.dispose();await rm(db,{recursive:true,force:true});}
