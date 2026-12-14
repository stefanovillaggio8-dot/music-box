import {test} from "node:test";
import assert from "node:assert/strict";
import worker,{SyncQueue} from "../cloud/musicbox-sync/worker.mjs";
const origin="https://stefanovillaggio8-dot.github.io",key="s".repeat(48),other="d".repeat(48);
const id="a".repeat(40),link="https://open.spotify.com/playlist/"+"A".repeat(22),t={id:"A".repeat(22),title:"Test",artists:["Original"],durationMs:1000};
function fixture(){
  const env={PROFILE_TOKENS:JSON.stringify({Ste:key,Diego:other}),PRIVATE_PLAYLIST_REUSE_V1:"enabled",PRIVATE_PLAYLIST_REUSE_EDITS_V1:"enabled"};
  const objects=new Map();
  env.QUEUE={idFromName:name=>name,get(name){
    if(!objects.has(name)){
      const map=new Map();let queue=Promise.resolve();
      const instance=new SyncQueue({id:{name},storage:{transaction(work){
        const run=queue.then(()=>work({get:async k=>structuredClone(map.get(k)),
          put:async(k,v)=>map.set(k,structuredClone(v)),delete:async k=>map.delete(k)}));
        queue=run.catch(()=>{});return run;
      }}},env);
      objects.set(name,{fetch:(url,init)=>instance.fetch(new Request(url,init))});
    }
    return objects.get(name);
  }};
  const call=async(action,body={},profile="Ste",token=key)=>{
    const response=await worker.fetch(new Request("https://example.test/v1",{method:"POST",
      headers:{origin,authorization:"Bearer "+token},body:JSON.stringify({profile,action,id,...body})}),env);
    return {status:response.status,data:await response.json()};
  };
  return {env,call,async seed(){
    const row=(await call("plan-create",{origin:"spotify",title:"Original name",link,total:3})).data.plan;
    assert.equal((await call("plan-write",{page:0,tracks:[t,t,{...t,id:"B".repeat(22)}]})).status,200);
    assert.equal((await call("plan-reuse",{created:row.created})).status,200);
    return row.created;
  }};
}
test("a profile can read an independent revision and edit individual repeated occurrences without erasing others",async()=>{
  const f=fixture(),created=await f.seed();
  const read=await f.call("plan-reuse-state",{created});
  assert.equal(read.status,200);
  assert.deepEqual(read.data.snapshot,{id,created,revision:0,deleted:false,name:"Original name",cover:"",order:[["p1",1],["p2",2],["p3",3]]});
  const one="1".repeat(32),two="2".repeat(32),three="3".repeat(32),four="4".repeat(32);
  const rename={created,revision:0,opId:one,command:{type:"rename",from:"Original name",name:"New name"}};
  const move={created,revision:0,opId:two,command:{type:"move",occurrence:"p3",before:"p2"}};
  const outputs=await Promise.all([f.call("plan-reuse-edit",rename),f.call("plan-reuse-edit",move)]);
  assert.equal(outputs.filter(x=>x.data.applied===true).length,1);
  assert.equal(outputs.filter(x=>x.data.conflict===true).length,1);
  for(const [req,result] of [[rename,outputs[0]],[move,outputs[1]]])
    if(result.data.conflict)assert.equal((await f.call("plan-reuse-edit",{...req,revision:result.data.snapshot.revision})).data.applied,true);
  const repeat={created,revision:2,opId:three,command:{type:"repeat",occurrence:"p1",before:null}};
  assert.equal((await f.call("plan-reuse-edit",repeat)).data.snapshot.revision,3);
  assert.equal((await f.call("plan-reuse-edit",repeat)).data.existing,true);
  const remove={created,revision:3,opId:four,command:{type:"remove",occurrence:"p2"}};
  const result=await f.call("plan-reuse-edit",remove);
  assert.deepEqual(result.data.snapshot,{id,created,revision:4,deleted:false,name:"New name",cover:"",order:[["p1",1],["p3",3],["r"+three,1]]});
  assert.equal((await f.call("plan-reuse-edit",{...remove,command:{type:"remove",occurrence:"p3"}})).status,409);
  assert.equal((await f.call("plan-reuse-edit",{created,revision:4,opId:"5".repeat(32),command:{type:"cover",url:"https://cdn.example.com/image"}})).status,400);
  assert.equal((await f.call("plan-reuse-state",{created},"Diego",key)).status,401);
  assert.equal((await f.call("plan-reuse-state",{created},"Diego",other)).status,404);
});
test("deletion requires the current revision, is replay-safe, and the tombstone outlives removal of the source plan",async()=>{
  const f=fixture(),created=await f.seed();
  assert.equal((await f.call("plan-remove")).status,409);
  const rename={created,revision:0,opId:"1".repeat(32),command:{type:"rename",from:"Original name",name:"Second title"}};
  assert.equal((await f.call("plan-reuse-edit",rename)).data.applied,true);
  const deletion={created,revision:0,opId:"2".repeat(32),command:{type:"delete"}};
  assert.equal((await f.call("plan-reuse-edit",deletion)).data.conflict,true);
  const fresh={...deletion,revision:1};
  assert.deepEqual((await f.call("plan-reuse-edit",fresh)).data.snapshot,{id,created,revision:2,deleted:true});
  assert.equal((await f.call("plan-reuse-edit",fresh)).data.existing,true);
  assert.equal((await f.call("plan-reuse",{created})).status,409);
  assert.equal((await f.call("plan-remove")).status,200);
  assert.deepEqual((await f.call("plan-reuse-state",{created})).data.snapshot,{id,created,revision:2,deleted:true});
  assert.equal((await f.call("plan-reuse-state",{created},"Diego",other)).status,404);
  f.env.PRIVATE_PLAYLIST_REUSE_EDITS_V1="disabled";
  assert.equal((await f.call("plan-reuse-state",{created})).status,404);
});

test("only artwork already authorized by the trusted metadata result can be restored",async()=>{
  const {normalizeVerifiedPlaylist,VERIFIED_PLAYLIST_ORIGIN}=await import("../cloud/musicbox-sync/playlist-metadata-jobs.mjs");
  const {approvedReuseCover,initialReuseRecord,editReuseRecord}=await import("../cloud/musicbox-sync/playlist-reuse-edits.mjs");
  const cover="https://i.scdn.co/image/ApprovedTestArtwork";
  const meta={id:"A".repeat(22),kind:"playlist",source:"fixture-provider",complete:true,total:1,link,
    immutableRevisionProven:true,snapshotId:"provider-revision",title:"Fixture title",cover,
    tracks:[{position:1,...t,album:"Test album"}]};
  const unapproved=normalizeVerifiedPlaylist({...meta,coverAuthorized:false},meta.id,meta.source);
  const approved=normalizeVerifiedPlaylist({...meta,coverAuthorized:true},meta.id,meta.source);
  assert.equal(approvedReuseCover({...unapproved,origin:VERIFIED_PLAYLIST_ORIGIN},VERIFIED_PLAYLIST_ORIGIN),"");
  assert.equal(approvedReuseCover({...approved,origin:"spotify"},VERIFIED_PLAYLIST_ORIGIN),"");
  const initial=initialReuseRecord({...approved,id,created:1,origin:VERIFIED_PLAYLIST_ORIGIN},VERIFIED_PLAYLIST_ORIGIN);
  assert.equal(initial.cover,cover);
  const cleared=editReuseRecord(initial,{opId:"1".repeat(32),revision:0,command:{type:"cover",mode:"none"}});
  assert.equal(cleared.data.snapshot.cover,"");
  assert.equal(editReuseRecord(cleared.record,{opId:"2".repeat(32),revision:1,command:{type:"cover",mode:"original"}}).data.snapshot.cover,cover);
  assert.equal(editReuseRecord(cleared.record,{opId:"3".repeat(32),revision:1,command:{type:"cover",mode:"original",url:"https://cdn.example.com/image"}}).status,400);
});

test("a tombstone retains only the deletion receipt, not prior names, order or artwork",async()=>{
  const {initialReuseRecord,editReuseRecord}=await import("../cloud/musicbox-sync/playlist-reuse-edits.mjs");
  const initial=initialReuseRecord({id,created:1,title:"Initial",total:3},"spotify-verified");
  const renamed=editReuseRecord(initial,{opId:"1".repeat(32),revision:0,command:{type:"rename",from:"Initial",name:"Private title"}});
  const result=editReuseRecord(renamed.record,{opId:"2".repeat(32),revision:1,command:{type:"delete"}});
  assert.deepEqual(result.record,{id,created:1,revision:2,deleted:true,receipts:[["2".repeat(32),'{"type":"delete"}']]});
});

test("rollout scope blocks all non-selected profiles, preserves stored state and fails closed on malformed configuration",async()=>{
  const f=fixture(),created=await f.seed();
  f.env.PRIVATE_PLAYLIST_REUSE_PROFILES="Diego";
  const list=await f.call("plan-list");
  assert.equal(list.status,200);
  assert.equal(list.data.reuseSync,undefined);
  assert.equal(list.data.plans[0].reuseRequested,undefined);
  assert.equal((await f.call("plan-reuse-state",{created})).status,404);
  assert.equal((await f.call("plan-reuse-edit",{created,revision:0,opId:"1".repeat(32),command:{type:"delete"}})).status,404);
  assert.equal((await f.call("plan-list",{},"Diego",other)).data.reuseEditing,true);
  assert.equal((await f.call("plan-reuse-state",{created},"Diego",other)).status,404);
  for(const invalid of ["","*","Ste,","Ste,Ste","Ste,invalid/profile",false]){
    f.env.PRIVATE_PLAYLIST_REUSE_PROFILES=invalid;
    assert.equal((await f.call("plan-list")).data.reuseSync,undefined);
    assert.equal((await f.call("plan-reuse",{created})).status,404);
  }
  f.env.PRIVATE_PLAYLIST_REUSE_PROFILES="Ste";
  assert.equal((await f.call("plan-reuse-state",{created})).data.snapshot.revision,0);
  assert.equal((await f.call("plan-list",{},"Diego",other)).data.reuseSync,undefined);
  f.env.PRIVATE_PLAYLIST_REUSE_V1="disabled";
  assert.equal((await f.call("plan-reuse-state",{created})).status,404);
});

test("disabling a pilot before its first edit cannot unlock deletion of its source plan",async()=>{
  const f=fixture(),created=await f.seed();
  f.env.PRIVATE_PLAYLIST_REUSE_PROFILES="Diego";
  assert.equal((await f.call("plan-remove")).status,409);
  f.env.PRIVATE_PLAYLIST_REUSE_V1="disabled";
  assert.equal((await f.call("plan-remove")).status,409);
  f.env.PRIVATE_PLAYLIST_REUSE_PROFILES="Ste";
  f.env.PRIVATE_PLAYLIST_REUSE_V1="enabled";
  assert.equal((await f.call("plan-reuse-state",{created})).data.snapshot.revision,0);
  assert.equal((await f.call("plan-reuse-edit",{created,revision:0,opId:"2".repeat(32),command:{type:"delete"}})).status,200);
  assert.equal((await f.call("plan-remove")).status,200);
});
