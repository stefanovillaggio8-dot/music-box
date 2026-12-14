import {test} from 'node:test';
import assert from 'node:assert/strict';
import worker,{SyncQueue,queueReady} from '../cloud/musicbox-sync/worker.mjs';
import {createHash} from 'node:crypto';
import {pinnedLicensedSeed} from '../cloud/musicbox-sync/licensed-audio-policy.mjs';
const approvedId='1YegteVYwNgUU3s702praI';
const id=createHash('sha256').update('musicbox-independent-track/v1:'+approvedId).digest('hex').slice(0,40);
const token='A'.repeat(43), profile='Ste';
const envBase={PROFILE_TOKENS:JSON.stringify({Ste:token}),INDEPENDENT_TRACK_LINK_V1:'enabled',NATIVE_PUBLISHER_FENCE_V1:'enabled',
  INDEPENDENT_TRACK_PROFILES:'Ste',LICENSED_CLOUD_GITHUB_PROFILE:'Ste',LICENSED_CLOUD_OIDC_V1:'enabled',
  BOOT_GRANTS_ENABLED:'true',BOOT_GRANT_KEY:token,LICENSED_CLOUD_CRON_GATE_V1:'enabled',LICENSED_CLOUD_CRON_LAUNCHER_V1:'enabled',
  LICENSED_CLOUD_CRON_REPO_ID:'1491972263',LICENSED_CLOUD_CRON_ACTOR_ID:'367614668',
  LICENSED_CLOUD_CRON_WORKFLOW_SHA:'4d5fcca157977e97f676b3e1768cf0a68542fd0c',LICENSED_CLOUD_STE_RELEASE_V1:'enabled',PUBLISHER_PROOF:{lookupCommitted(){},async licensedSteReady(){return true;}}};
function fixture(state){
 const db=new Map([['v1',state],['plan:'+id,{id,origin:'manual',state:'ready',total:1,received:1,review:0,published:0,independentTrack:true}],['plan:'+id+':p:0',[{...pinnedLicensedSeed(approvedId),position:1}]],['independent-track:'+id,{status:'waiting'}]]);
 const kv={get:async k=>structuredClone(db.get(k)),put:async(k,v)=>db.set(k,structuredClone(v))};
 let chain=Promise.resolve();
 const env={...envBase};
 const queue=new SyncQueue({id:{name:profile},storage:{transaction:f=>{const out=chain.then(()=>f(kv));chain=out.catch(()=>{});return out;}}},env);
 env.QUEUE={idFromName:n=>n,get:n=>({fetch:(...args)=>{assert.equal(n,profile);return queue.fetch(new Request(...args));}})};
 function claim(cloud){
  const b={profile,action:'claim',cloudOnly:cloud,cloudOidc:cloud,bootRunner:{id:cloud?'github-licensed-cloud':'windows-native',
    owner:cloud?'fixture-cloud':'fixture-windows',oidc:cloud,validUntil:Date.now()+120000},manualBatchVersion:1,nativeFenceVersion:1};
  return queue.fetch(new Request('https://queue.internal/',{method:'POST',body:JSON.stringify(b)})).then(x=>x.json());
 }
 return {env,db,claim};
}
const job=()=>({id,planId:id,kind:'manual-batch',state:'queued',at:0,attempts:0,nativeFence:true});
const minute=(t=Date.now())=>Math.floor(t/60000)*60000;
test('public ingress cannot reserve a cron wake even with the ordinary verified profile token',async()=>{
 const f=fixture({items:[job()],runnerAt:1,runnerState:'offline'});
 const r=await worker.fetch(new Request('https://qa.invalid/v1',{method:'POST',headers:{authorization:'Bearer '+token},
   body:JSON.stringify({profile,action:'cron-reserve',tick:minute()})}),f.env);
 assert.equal(r.status,404);
 assert.equal(f.db.size,4);
});
test('disabled and malformed launcher configurations never touch the existing queue',async()=>{
 const f=fixture({items:[job()],runnerAt:1,runnerState:'offline'});
 assert.deepEqual(await queueReady({...f.env,LICENSED_CLOUD_CRON_GATE_V1:'disabled'},minute()),{ready:false});
 assert.deepEqual(await queueReady({...f.env,LICENSED_CLOUD_CRON_REPO_ID:'1383642474'},minute()),{ready:false});
 assert.equal(f.db.size,4);
});
test('Windows priority, one wake reservation and one actual claim are separate safeguards',async()=>{
 const now=Date.now(), tick=minute(now);
 const f=fixture({items:[job()],runnerAt:1,runnerState:'offline',nativeWindowsPresence:{ready:true,at:now-5000}});
 assert.deepEqual(await queueReady(f.env,tick),{ready:false});
 f.db.get('v1').nativeWindowsPresence.at=now-95000;
 const saved=structuredClone(f.db.get('v1'));
 const rr=await Promise.all([queueReady(f.env,tick),queueReady(f.env,tick)]);
 assert.deepEqual(rr,[{ready:true},{ready:false}]);
 assert.deepEqual(f.db.get('v1'),saved,'The wake must not claim or modify the job');
 const [win,cloud]=await Promise.all([f.claim(false),f.claim(true)]);
 assert.equal(win.job?.id,id);
 assert.equal(cloud.job,null);
 assert.equal(f.db.get('v1').items[0].attempts,1);
});
