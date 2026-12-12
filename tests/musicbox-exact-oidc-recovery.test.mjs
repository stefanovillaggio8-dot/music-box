import {test} from 'node:test';
import assert from 'node:assert/strict';
import {SyncQueue,queueReady} from '../cloud/musicbox-sync/worker.mjs';
const profile='RelQA',id='b'.repeat(40),other='c'.repeat(40);
const firstOwner='1'.repeat(64),nextOwner='2'.repeat(64);
const minute=t=>Math.floor(t/60000)*60000;
function make(t,{flag=true,history=false}={}){
 let now=1797031200000;
 t.mock.method(Date,'now',()=>now);
 const row=(id,extra={})=>({id,planId:id,kind:'manual-batch',state:'queued',at:0,attempts:0,nativeFence:true,...extra});
 const stale=history?{state:'active',attempts:1,claimGeneration:1,until:now-1,lease:'legacy'}:{};
 const db=new Map([['v1',{items:[row(id,stale),row(other,{at:now+28*60000})]}]]);
 for(const a of [id,other])db.set('plan:'+a,{id:a,origin:'manual',state:'ready',total:1,independentTrack:true,published:0,review:0});
 const env={PROFILE_TOKENS:JSON.stringify({[profile]:'0'.repeat(43)}),INDEPENDENT_TRACK_LINK_V1:'enabled',NATIVE_PUBLISHER_FENCE_V1:'enabled',
  INDEPENDENT_TRACK_PROFILES:profile,LICENSED_CLOUD_GITHUB_PROFILE:profile,LICENSED_CLOUD_OIDC_V1:'enabled',BOOT_GRANTS_ENABLED:'true',BOOT_GRANT_KEY:'A'.repeat(43),
  LICENSED_CLOUD_CRON_GATE_V1:'enabled',LICENSED_CLOUD_CRON_LAUNCHER_V1:'enabled',LICENSED_CLOUD_CRON_REPO_ID:'1491972263',LICENSED_CLOUD_CRON_ACTOR_ID:'367614668',
  LICENSED_CLOUD_CRON_WORKFLOW_SHA:'fbf32b43ac2d3b2523191c3a1217ff62a5ec95fa',PUBLISHER_PROOF:{lookupCommitted(){throw Error('No media or publisher in eligibility tests');}},
  LICENSED_CLOUD_EXACT_PILOT_V1:'enabled',LICENSED_CLOUD_EXACT_PILOT:JSON.stringify({id,profile,from:now-60000,until:now+25*60000}),
  ...(flag?{LICENSED_CLOUD_EXACT_RECOVERY_V1:'enabled'}:{})};
 let chain=Promise.resolve();
 const kv={get:async k=>structuredClone(db.get(k)),put:async(k,v)=>db.set(k,structuredClone(v))};
 const queue=new SyncQueue({id:{name:profile},storage:{transaction:f=>{const out=chain.then(()=>f(kv));chain=out.catch(()=>{});return out;}}},env);
 env.QUEUE={idFromName:n=>n,get:n=>({fetch:(...args)=>{assert.equal(n,profile);return queue.fetch(new Request(...args));}})};
 const b=(owner,kind,attempt)=>({cloudOnly:kind!=='windows',cloudOidc:kind==='isolated'||kind==='original',
  bootRunner:{id:kind==='windows'?'windows-native':'github-licensed-cloud',owner,oidc:kind!=='windows',launcher:kind==='isolated',launchAttempt:attempt,validUntil:now+220000},manualBatchVersion:1,nativeFenceVersion:1});
 const req=async action=>{const p=await queue.fetch(new Request('https://queue.internal/',{method:'POST',body:JSON.stringify({profile,...action})}));return {http:p.status,...await p.json()};};
 const claim=(owner=firstOwner,kind='isolated',attempt='1')=>req({action:'claim',...b(owner,kind,attempt)});
 const finish=(owner,job,changes)=>req({action:'finish',id,lease:job.lease,...b(owner,'isolated','1'),...changes});
 const tick=()=>queueReady(env,minute(now));
 return {env,db,req,claim,finish,tick,advance:ms=>{now+=ms;}};
}
test('new dormant OIDC contract: one fresh reservation after expired lease; same job, distinct signed run and no third claim',async t=>{
 const f=make(t); assert.deepEqual(await f.tick(),{ready:true});const first=(await f.claim()).job;
 assert.equal(first.id,id);assert.equal(first.attempts,1);assert.equal((await f.claim(nextOwner)).job,null);assert.deepEqual(await f.tick(),{ready:false});
 f.advance(180001);
 assert.equal((await f.claim('a'.repeat(64),'windows')).job,null);
 assert.equal(f.db.get('v1').items[0].state,'active','Windows must not discard the expired exact lease provenance');
 assert.equal((await f.claim(nextOwner,'original')).job,null);
 assert.deepEqual(await f.tick(),{ready:true}); assert.deepEqual(await f.tick(),{ready:false});
 assert.equal((await f.claim(firstOwner)).job,null,'same launch cannot gain generation two');
 assert.equal((await f.claim(nextOwner,'isolated','2')).job,null,'workflow rerun is not a fresh dispatch');
 const second=(await f.claim(nextOwner)).job;assert.equal(second.id,first.id);assert.equal(second.attempts,2);assert.notEqual(second.lease,first.lease);assert.equal(second.recoverReceiptVersion,2);
 assert.equal(Object.hasOwn(second,'exactRecovery'),false);assert.equal((await f.finish(firstOwner,first,{ok:false,retry:true})).http,409);
 f.advance(180001);assert.deepEqual(await f.tick(),{ready:false});assert.equal((await f.claim('3'.repeat(64))).job,null);
 assert.equal(f.db.get('v1').items[0].state,'error','an expired second lease is terminal, not a lingering active row');
 f.env.LICENSED_CLOUD_EXACT_RECOVERY_V1='disabled';f.env.LICENSED_CLOUD_EXACT_PILOT_V1='disabled';
 assert.equal((await f.claim('a'.repeat(64),'windows')).job,null,'rollback cannot hand out the exact job as automatic attempt three');
});
test('authenticated explicit retry becomes eligible once; wrong owner, reset and pause cannot manufacture retry',async t=>{
 const f=make(t);await f.tick();const first=(await f.claim()).job;
 assert.equal((await f.finish(nextOwner,first,{ok:false,retry:true})).http,409);
 assert.equal((await f.req({action:'retry',id})).http,409);
 assert.equal((await f.finish(firstOwner,first,{ok:false,retry:true})).http,200);
 f.advance(60000);assert.deepEqual(await f.tick(),{ready:true});const second=(await f.claim(nextOwner)).job;
 assert.equal(second.attempts,2);assert.equal((await f.finish(nextOwner,second,{ok:false,retry:true})).http,200);
 f.advance(60000);assert.deepEqual(await f.tick(),{ready:false});assert.equal((await f.claim('3'.repeat(64))).job,null);
});
test('feature off, unverified prior generation or an app-close pause cannot be promoted to extra hosted work',async t=>{
 for(const opts of [{flag:false},{history:true}]){
  const f=make(t,opts);if(!opts.history){assert.deepEqual(await f.tick(),{ready:true});assert.equal((await f.claim()).job.attempts,1);}
  f.advance(180001);assert.deepEqual(await f.tick(),{ready:false});assert.equal((await f.claim(nextOwner)).job,null);
  t.mock.restoreAll();
 }
 const f=make(t);await f.tick();const first=(await f.claim()).job;
 await f.finish(firstOwner,first,{ok:false,paused:true,retry:true});
 f.advance(180001);assert.deepEqual(await f.tick(),{ready:false});assert.equal((await f.claim(nextOwner)).job,null);
});
test('expiry and window changes cannot promote an old job; Windows can still claim unrelated eligible rows',async t=>{
 const f=make(t);await f.tick();const first=(await f.claim()).job;
 const state=f.db.get('v1');state.items[1].at=0;f.db.set('v1',state);
 assert.equal((await f.claim('a'.repeat(64),'windows')).job,null,'there is still a genuine active lease');
 f.advance(180001);
 const otherJob=(await f.claim('a'.repeat(64),'windows')).job;
 assert.equal(otherJob.id,other);assert.equal(f.db.get('v1').items[0].lease,first.lease);
 assert.deepEqual(await f.tick(),{ready:false},'cannot interrupt the valid Windows lease for the other job');
 f.advance(180001);
 const cfg=JSON.parse(f.env.LICENSED_CLOUD_EXACT_PILOT);cfg.from+=60000;f.env.LICENSED_CLOUD_EXACT_PILOT=JSON.stringify(cfg);
 assert.deepEqual(await f.tick(),{ready:false},'first generation is bound to the exact original pilot window');
 assert.equal((await f.claim(nextOwner)).job,null);
});
test('even after closure a resumed lease may settle but never becomes a third automatic Windows attempt',async t=>{
 const f=make(t);await f.tick();const first=(await f.claim()).job;
 assert.equal(first.attempts,1);f.advance(180001);await f.tick();const second=(await f.claim(nextOwner)).job;
 assert.equal(second.attempts,2);f.env.LICENSED_CLOUD_EXACT_RECOVERY_V1='disabled';f.env.LICENSED_CLOUD_EXACT_PILOT_V1='disabled';
 assert.equal((await f.claim('a'.repeat(64),'windows')).job,null,'an unexpired signed lease remains in flight');
 f.advance(180001);assert.equal((await f.claim('a'.repeat(64),'windows')).job,null);
 assert.equal(f.db.get('v1').items[0].state,'error');assert.equal(f.db.get('v1').items[0].attempts,2);
});

test('opening a new recovery window resumes only the original signed retry and never re-enqueues it',async t=>{
  const f=make(t); assert.deepEqual(await f.tick(),{ready:true});
  const first=(await f.claim()).job;
  assert.equal(first.id,id);
  assert.equal((await f.finish(firstOwner,first,{ok:false,retry:true})).http,200);
  const old=JSON.parse(f.env.LICENSED_CLOUD_EXACT_PILOT);
  f.advance(27*60000);
  const from=old.until+1,until=from+28*60000;
  f.env.LICENSED_CLOUD_EXACT_PILOT=JSON.stringify({profile,id,from,until,previousFrom:old.from,previousUntil:old.until});
  assert.equal((await f.claim('a'.repeat(64),'windows')).job,null);
  assert.equal((await f.claim(nextOwner,'original')).job,null);
  assert.deepEqual(await f.tick(),{ready:true});
  assert.deepEqual(await f.tick(),{ready:false});
  assert.equal((await f.claim(firstOwner)).job,null);
  const second=(await f.claim(nextOwner)).job;
  assert.equal(second.id,first.id);assert.equal(second.attempts,2);assert.notEqual(second.lease,first.lease);
  assert.equal(second.recoverReceiptVersion,2);
  assert.equal(f.db.get('v1').items.length,2);
  await f.finish(nextOwner,second,{ok:false,retry:true});
  f.advance(60000);
  assert.deepEqual(await f.tick(),{ready:false});
  assert.equal((await f.claim('3'.repeat(64))).job,null);
});
test('resume cannot promote a fresh row or a wrong original window',async t=>{
  const f=make(t);const old=JSON.parse(f.env.LICENSED_CLOUD_EXACT_PILOT);
  f.advance(27*60000);
  const from=old.until+1,until=from+28*60000;
  const cfg={profile,id,from,until,previousFrom:old.from,previousUntil:old.until};
  f.env.LICENSED_CLOUD_EXACT_PILOT=JSON.stringify(cfg);
  assert.deepEqual(await f.tick(),{ready:false});
  const state=f.db.get('v1');Object.assign(state.items[0],{attempts:1,claimGeneration:1,exactRecovery:{from:old.from-1,until:old.until,firstOwner,retry:true}});f.db.set('v1',state);
  f.db.set('v1:cloud-cron:exact',{id,from:old.from,until:old.until,tick:old.from,at:old.from,generation:1});
  assert.deepEqual(await f.tick(),{ready:false});
  assert.equal((await f.claim(nextOwner)).job,null);
});
