import test from 'node:test';
import assert from 'node:assert/strict';
import { readExactPilot } from '../cloud/musicbox-sync/exact-cloud-pilot.mjs';
import { queueReady } from '../cloud/musicbox-sync/worker.mjs';

const versionTick = 1797031200000, profile='Ste';
const base={PROFILE_TOKENS:JSON.stringify({Ste:'A'.repeat(43)}),
    LICENSED_CLOUD_GITHUB_PROFILE:profile, INDEPENDENT_TRACK_PROFILES:profile, LICENSED_CLOUD_OIDC_V1:'enabled', BOOT_GRANTS_ENABLED:'true',
    BOOT_GRANT_KEY:'A'.repeat(43), NATIVE_PUBLISHER_FENCE_V1:'enabled',
    LICENSED_CLOUD_CRON_GATE_V1:'enabled', LICENSED_CLOUD_CRON_LAUNCHER_V1:'enabled',
    LICENSED_CLOUD_CRON_REPO_ID:'1491972263',LICENSED_CLOUD_CRON_ACTOR_ID:'367614668',
    LICENSED_CLOUD_CRON_WORKFLOW_SHA:'4d5fcca157977e97f676b3e1768cf0a68542fd0c'};
test('an active scheduled Ste mode checks publisher readiness before touching the durable queue',async()=>{
  let reads=0,probes=0;
  const env={...base, LICENSED_CLOUD_STE_RELEASE_V1:'enabled',
    PUBLISHER_PROOF:{ lookupCommitted(){}, async licensedSteReady(){probes++; return false;} },
    QUEUE:{idFromName:n=>n,get:n=>({fetch(){reads++;throw Error('must never enter the queue');}})}};
  assert.deepEqual(await queueReady(env,versionTick),{ready:false});
  assert.equal(probes,1); assert.equal(reads,0);
});
test('existing third-generation exact replay is accepted only with its dedicated enable flag and a bounded prior window',()=>{
  const flags={LICENSED_CLOUD_EXACT_PILOT_V1:'enabled',LICENSED_CLOUD_EXACT_RECOVERY_V1:'enabled',LICENSED_CLOUD_EXACT_PUBLICATION_RECOVERY_V1:'enabled'};
  const cfg={id:'a'.repeat(40),profile,from:versionTick-60000,until:versionTick+12*60000,previousFrom:versionTick-50*60000,previousUntil:versionTick-40*60000,rejectedFrom:versionTick-25*60000,rejectedUntil:versionTick-20*60000,rejectedOwner:'b'.repeat(64)};
  const env={...flags,LICENSED_CLOUD_EXACT_PILOT:JSON.stringify(cfg)};
  assert.deepEqual(readExactPilot(env,profile,versionTick),cfg);
  assert.equal(readExactPilot({...env,LICENSED_CLOUD_EXACT_PUBLICATION_RECOVERY_V1:'disabled'},profile,versionTick),null);
  const wrong={...env,LICENSED_CLOUD_EXACT_PILOT:JSON.stringify({...cfg,rejectedUntil:versionTick+60000})};
  assert.equal(readExactPilot(wrong,profile,versionTick),null);
});

import { createHash } from 'node:crypto';
import { SyncQueue } from '../cloud/musicbox-sync/worker.mjs';
import { pinnedLicensedSeed } from '../cloud/musicbox-sync/licensed-audio-policy.mjs';
const approvedId='1YegteVYwNgUU3s702praI';
const id=createHash('sha256').update('musicbox-independent-track/v1:'+approvedId).digest('hex').slice(0,40);
const ms=60000;
function fixture(t,{replay=false}={}){
  t.mock.method(Date,'now',()=>versionTick);
  const oldFrom=versionTick-24*ms, oldUntil=versionTick-20*ms;
  const previousFrom=versionTick-45*ms, previousUntil=versionTick-38*ms;
  const priorOwner='1'.repeat(64), rejectedOwner='2'.repeat(64), freshOwner='3'.repeat(64);
  const created=versionTick-70*ms;
  const row={id,planId:id,kind:'manual-batch',nativeFence:true,created,
    ...(replay?{state:'completed',phase:'publish',attempts:2,claimGeneration:2,finished:oldFrom+ms,
      exactRecovery:{from:previousFrom,until:previousUntil,resumed:true,retry:true,firstOwner:priorOwner}}:
      {state:'queued',at:0,attempts:0})};
  const result={state:'review',detail:'Pubblicazione HTTP 403'};
  const plan={id,created,total:1,received:1,state:'ready',origin:'manual',independentTrack:true,review:replay?1:0,published:0};
  const track={...pinnedLicensedSeed(approvedId),position:1};
  const db=new Map([['v1',{items:[row]}],['plan:'+id,plan],['plan:'+id+':p:0',[track]],
    ['independent-track:'+id,{status:'waiting'}]]);
  if(replay){
    db.set('plan:'+id+':r:0',[result]);
    db.set('v1:cloud-cron:exact',{id,from:oldFrom,until:oldUntil,generation:2,tick:oldFrom,at:oldFrom});
  }
  const store={get:async k=>structuredClone(db.get(k)),put:async(k,v)=>db.set(k,structuredClone(v)),
    transaction:async f=>f(store)};
  const calls=[];
  const env={...base, LICENSED_CLOUD_STE_RELEASE_V1:'enabled', INDEPENDENT_TRACK_LINK_V1:'enabled',
    PUBLISHER_PROOF:{lookupCommitted(){throw Error('No publication in reservation tests');},
      async licensedSteReady(){calls.push('Ste');return true;}, async publicationReplayReady(review){calls.push(review);return true;}},
    ...(replay?{LICENSED_CLOUD_EXACT_PILOT_V1:'enabled',LICENSED_CLOUD_EXACT_RECOVERY_V1:'enabled',
      LICENSED_CLOUD_EXACT_PUBLICATION_RECOVERY_V1:'enabled',
      LICENSED_CLOUD_EXACT_PILOT:JSON.stringify({id,profile,from:versionTick-ms,until:versionTick+12*ms,
        previousFrom,previousUntil,rejectedFrom:oldFrom,rejectedUntil:oldUntil,rejectedOwner})}:{})};
  const queue=new SyncQueue({id:{name:profile},storage:store},env);
  env.QUEUE={idFromName:n=>n,get:n=>({fetch:(...args)=>{assert.equal(n,profile);return queue.fetch(new Request(...args));}})};
  const claimBody=owner=>({cloudOnly:true,cloudOidc:true,bootRunner:{id:'github-licensed-cloud',owner,oidc:true,launcher:true,
    launchAttempt:'1',validUntil:versionTick+4*ms},manualBatchVersion:1,nativeFenceVersion:1});
  async function req(b){
    const res=await queue.fetch(new Request('https://queue.internal/',{method:'POST',body:JSON.stringify({profile,...b})}));
    return {http:res.status,...await res.json()};
  }
  const claim=(owner=freshOwner)=>req({action:'claim',...claimBody(owner)});
  return {env,db,row,plan,track,id,result,calls,req,claim,claimBody,priorOwner,rejectedOwner,freshOwner};
}
test('Ste Cron reserves only a pinned independent track; verified Windows jobs never enter Cron',async t=>{
  const f=fixture(t);
  f.db.set('v1',{items:[{...f.row,batchOrigin:'spotify-verified'}]});
  assert.deepEqual(await queueReady(f.env,versionTick),{ready:false});
  assert.equal(f.db.has('v1:cloud-cron:last'),false);
  f.db.set('v1',{items:[f.row],nativeWindowsPresence:{ready:true,at:versionTick-1000}});
  assert.deepEqual(await queueReady(f.env,versionTick),{ready:false});
  f.db.set('v1',{items:[f.row]});
  assert.equal((await f.claim()).job,null);
  assert.deepEqual(await queueReady(f.env,versionTick),{ready:true});
  assert.equal(f.db.get('v1:cloud-cron:last').id,f.id);
  const claim=await f.claim();
  assert.equal(claim.job?.id,f.id,JSON.stringify(claim));
  assert.equal(f.db.get('v1:cloud-cron:last').claimed,true);
  assert.equal((await f.claim()).job,null);
});
test('exact replay consumes one fresh owner and preserves the prior review if stopped before publishing',async t=>{
  const f=fixture(t,{replay:true});
  assert.deepEqual(await queueReady(f.env,versionTick),{ready:true});
  assert.deepEqual(f.calls,[{profile,job:f.id}]);
  assert.equal((await f.claim(f.priorOwner)).job,null);
  assert.equal((await f.claim(f.rejectedOwner)).job,null);
  const claimed=await f.claim();
  assert.equal(claimed.job?.id,f.id,JSON.stringify(claimed));
  assert.equal(f.db.get('v1').items[0].claimGeneration,3);
  assert.equal(f.db.get('plan:'+f.id+':r:0')[0],null);
  const stopped=await f.req({action:'finish',id:f.id,lease:claimed.job.lease,ok:false,retry:true,...f.claimBody(f.freshOwner)});
  assert.equal(stopped.http,200,JSON.stringify(stopped));
  assert.deepEqual(f.db.get('plan:'+f.id+':r:0')[0],f.result);
  assert.equal(f.db.get('plan:'+f.id).review,1);
  assert.equal(f.db.get('v1').items[0].state,'error');
  assert.equal((await f.req({action:'retry',id:f.id})).http,409);
});
