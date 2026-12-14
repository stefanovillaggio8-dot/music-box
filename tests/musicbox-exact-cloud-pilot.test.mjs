import {test} from 'node:test';
import assert from 'node:assert/strict';
import worker,{SyncQueue,queueReady} from '../cloud/musicbox-sync/worker.mjs';

const secret='A'.repeat(43), profile='Ste', id='b'.repeat(40), other='c'.repeat(40);
const envBase={PROFILE_TOKENS:JSON.stringify({Ste:secret}),INDEPENDENT_TRACK_LINK_V1:'enabled',NATIVE_PUBLISHER_FENCE_V1:'enabled',
 INDEPENDENT_TRACK_PROFILES:'Ste',LICENSED_CLOUD_GITHUB_PROFILE:'Ste',LICENSED_CLOUD_OIDC_V1:'enabled',
 BOOT_GRANTS_ENABLED:'true',BOOT_GRANT_KEY:secret,LICENSED_CLOUD_CRON_GATE_V1:'enabled',LICENSED_CLOUD_CRON_LAUNCHER_V1:'enabled',
 LICENSED_CLOUD_CRON_REPO_ID:'1491972263',LICENSED_CLOUD_CRON_ACTOR_ID:'367614668',
 LICENSED_CLOUD_CRON_WORKFLOW_SHA:'4d5fcca157977e97f676b3e1768cf0a68542fd0c',PUBLISHER_PROOF:{lookupCommitted(){}}};
const minute=(t=Date.now())=>Math.floor(t/60000)*60000;
const entry=(jobId=id,extra={})=>({id:jobId,planId:jobId,kind:'manual-batch',state:'queued',at:0,attempts:0,nativeFence:true,...extra});

function fixture({rows=[entry()],configure=true,windowsReady=true,overrides={},conf={}}={}){
 const now=Date.now(), db=new Map([['v1',{items:structuredClone(rows),runnerAt:1,runnerState:'online',
   windowsPresence:{ready:windowsReady,at:now-5000},nativeWindowsPresence:{ready:windowsReady,at:now-5000}}]]);
 for(const job of rows)db.set('plan:'+job.id,{id:job.id,origin:'manual',state:'ready',total:1,independentTrack:true});
 const kv={get:async k=>structuredClone(db.get(k)),put:async(k,v)=>db.set(k,structuredClone(v))};
 let chain=Promise.resolve();
 const env={...envBase,...(configure?{LICENSED_CLOUD_EXACT_PILOT_V1:'enabled',LICENSED_CLOUD_EXACT_PILOT:JSON.stringify({profile,id,from:now-90000,until:now+8*60000,...conf})}:{}),...overrides};
 const queue=new SyncQueue({id:{name:profile},storage:{transaction:fn=>{const out=chain.then(()=>fn(kv));chain=out.catch(()=>{});return out;}}},env);
 env.QUEUE={idFromName:n=>n,get:n=>({fetch:(...args)=>{assert.equal(n,profile);return queue.fetch(new Request(...args));}})};
 function claim(mode,extra={}){
  const cloud=mode!=='windows', hosted=mode==='isolated'||mode==='original';
  const b={profile,action:'claim',cloudOnly:cloud,cloudOidc:hosted,bootRunner:{id:hosted?'github-licensed-cloud':cloud?'cloud-native':'windows-native',
    owner:'fixture-'+mode,oidc:hosted,launcher:mode==='isolated',launchAttempt:'1',validUntil:now+120000},
    manualBatchVersion:1,nativeFenceVersion:1,...extra};
  return queue.fetch(new Request('https://queue.internal/',{method:'POST',body:JSON.stringify(b)})).then(x=>x.json());
 }
 return {env,db,claim};
}
test('exact pilot reserves and claims only one chosen row while actual Windows presence stays online',async()=>{
 const f=fixture();
 assert.equal((await f.claim('windows')).job,null);
 assert.equal((await f.claim('isolated')).job,null,'Must have a recent exact scheduler reservation');
 assert.deepEqual(await Promise.all([queueReady(f.env,minute()),queueReady(f.env,minute())]),[{ready:true},{ready:false}]);
 assert.equal(f.db.get('v1').items[0].attempts,0,'Reservation must not be a claim');
 const [win,first,second]=await Promise.all([f.claim('windows'),f.claim('isolated'),f.claim('isolated')]);
 assert.equal(win.job,null);assert.equal(first.job.id,id);assert.equal(second.job,null);
 assert.equal(f.db.get('v1').items[0].attempts,1);
 assert.equal(f.db.get('v1').windowsPresence.ready,true);
});
test('wrong hosted principal, prior retry, and injected pilot identifiers cannot take the reserved row',async()=>{
 const f=fixture({windowsReady:false});
 assert.deepEqual(await queueReady(f.env,minute()),{ready:true});
 assert.equal((await f.claim('original')).job,null);
 assert.equal((await f.claim('cloud-native')).job,null);
 assert.equal((await f.claim('isolated',{bootRunner:{id:'github-licensed-cloud',owner:'rerun',oidc:true,launcher:true,launchAttempt:'2'}})).job,null);
 const r=await worker.fetch(new Request('https://qa.invalid/v1',{method:'POST',headers:{authorization:'Bearer '+secret},
  body:JSON.stringify({profile,action:'claim',cloudBatch:'oidc-v1',bootRunner:{oidc:true,launcher:true,launchAttempt:'1'},pilotJob:id})}),f.env);
 assert.equal(r.status,401);
 assert.equal(f.db.get('v1').items[0].attempts,0);
});
test('Windows remains free to handle other jobs and an unrelated queued song cannot wake the pilot',async()=>{
 const f=fixture({rows:[entry(other),entry(id)],windowsReady:false});
 assert.equal((await f.claim('windows')).job.id,other);
 assert.deepEqual(await queueReady(f.env,minute()),{ready:false},'No preemption or second active job');
 const noExact=fixture({rows:[entry(other)],windowsReady:false});
 assert.deepEqual(await queueReady(noExact.env,minute()),{ready:false});
 assert.equal((await noExact.claim('isolated')).job,null);
 assert.equal((await noExact.claim('windows')).job.id,other);
});
test('expired, malformed, or oversized config stops targeted launch and does not strand Windows',async()=>{
 for(const bad of [{from:Date.now()-400000,until:Date.now()-10000},{until:Date.now()+61*60000},{profile:'Thomas'},{id:'invalid'},{unexpected:true}]){
  const f=fixture({conf:bad,windowsReady:false});
  assert.deepEqual(await queueReady(f.env,minute()),{ready:false});
  assert.equal((await f.claim('isolated')).job,null);
  assert.equal((await f.claim('windows')).job.id,id);
 }
});
test('never retries a prior selected cloud job even if its old lease expired',async()=>{
 const f=fixture({rows:[entry(id,{state:'active',attempts:1,until:Date.now()-1000}),entry(other)],windowsReady:false});
 assert.deepEqual(await queueReady(f.env,minute()),{ready:false});
 assert.equal((await f.claim('isolated')).job,null);
 assert.equal(f.db.get('v1').items[0].attempts,1);
 assert.equal((await f.claim('windows')).job.id,other);
});
test('without the licensed Ste release flag, the exact-off path never wakes a hosted runner',async()=>{
 const f=fixture({configure:false,windowsReady:false,rows:[entry(other)]});
 assert.deepEqual(await queueReady(f.env,minute()),{ready:false});
 assert.equal((await f.claim('windows')).job.id,other);
});
