import {test} from 'node:test';
import assert from 'node:assert/strict';
import worker,{SyncQueue} from '../cloud/musicbox-sync/worker.mjs';
import {OIDC,verifyCloudRun} from '../cloud/musicbox-sync/github-cloud-oidc.mjs';
const profile='Ste', token='s'.repeat(43), id='b'.repeat(40), now=()=>Date.now();
const source='https://open.spotify.com/track/5RTePJhUghQZNhUF9MsI5a';
const ready={id,origin:'manual',state:'ready',total:1};
const legacy=()=>({id,planId:id,kind:'manual-batch',state:'queued',at:0,attempts:0});
function fixture(){
 const db=new Map(),storage={get:async k=>structuredClone(db.get(k)),put:async(k,v)=>db.set(k,structuredClone(v)),delete:async k=>db.delete(k)};
 const env={PROFILE_TOKENS:JSON.stringify({Ste:token}),INDEPENDENT_TRACK_LINK_V1:'enabled',NATIVE_PUBLISHER_FENCE_V1:'enabled',INDEPENDENT_TRACK_PROFILES:'Ste',PUBLISHER_PROOF:{lookupCommitted(){}}};
 const queue=new SyncQueue({id:{name:profile},storage:{transaction:f=>f(storage)}},env);
 env.QUEUE={idFromName:n=>n,get:n=>({fetch:(...args)=>{assert.equal(n,profile);return queue.fetch(new Request(...args));}})};
 const q=(action,args={})=>queue.fetch(new Request('https://queue.internal/',{method:'POST',body:JSON.stringify({profile,action,...args})})).then(x=>x.json());
 const cloud=()=>q('claim',{cloudOnly:true,cloudOidc:true,bootRunner:{id:'github-licensed-cloud',owner:'fixture-cloud',oidc:true,validUntil:now()+120000},manualBatchVersion:1,nativeFenceVersion:1});
 const windows=(action='claim',args={})=>q(action,{bootRunner:{id:'windows-native',owner:'fixture-windows'},manualBatchVersion:1,nativeFenceVersion:1,...args});
 const add=()=>worker.fetch(new Request('https://qa.invalid/v1',{method:'POST',headers:{authorization:'Bearer '+token,'content-type':'application/json'},body:JSON.stringify({profile,action:'independent-track-queue',rights:true,link:source})}),env).then(x=>x.json());
 return {db,cloud,windows,q,add};
}
test('keyless cloud does not claim even an otherwise valid old manual batch or report a phantom heartbeat',async()=>{
 const f=fixture(), before={items:[legacy()],runnerAt:1,runnerState:'offline'};
 f.db.set('v1',structuredClone(before));f.db.set('plan:'+id,ready);
 assert.equal((await f.cloud()).job,null);
 assert.deepEqual(f.db.get('v1'),before);
});
test('a legacy Windows poll does not starve a new native import, and two claimants do not receive it',async()=>{
 const f=fixture(), added=await f.add();assert.equal(added.state,'queued');
 assert.equal((await f.q('claim')).job,null);
 const takeover=await f.cloud();assert.equal(takeover.job?.id,added.id);
 assert.equal(takeover.job.recoverReceiptVersion,2);
 assert.equal((await f.windows()).job,null);
 assert.equal((await f.cloud()).job,null);
});
test('compatible Windows readiness takes precedence, expires, and never breaks a live Windows lease',async()=>{
 const f=fixture(), added=await f.add();assert.equal(added.state,'queued');
 await f.windows('heartbeat');
 const a=await f.cloud();assert.equal(a.job,null);assert.equal(a.deferred,'windows-ready');
 // The in-memory transaction clock is real; move only the fixture's readiness timestamp.
 const s=f.db.get('v1');assert.equal(s.nativeWindowsPresence.ready,true);s.nativeWindowsPresence.at=now()-91000;
 const win=await f.windows();assert.equal(win.job?.id,added.id);
 assert.equal((await f.cloud()).job,null);
 const stuck=f.db.get('v1');stuck.items[0].until=now()-1000;stuck.nativeWindowsPresence.at=now()-91000;
 const restart=await f.cloud();assert.equal(restart.job?.id,added.id);assert.notEqual(restart.job.lease,win.job.lease);
 assert.equal(restart.job.attempts,2);
});
const keys=await crypto.subtle.generateKey({name:'RSASSA-PKCS1-v1_5',modulusLength:2048,publicExponent:new Uint8Array([1,0,1]),hash:'SHA-256'},true,['sign','verify']);
const jwk={...await crypto.subtle.exportKey('jwk',keys.publicKey),kid:'only-production-workflow-fixture',use:'sig',alg:'RS256'};
const fetchImpl=async u=>{assert.equal(u,OIDC.keys);return new Response(JSON.stringify({keys:[jwk]}));};
const nowSec=1_800_000_000;
const ref='refs/heads/main', repo='stefanovillaggio8-dot/music-box', sha='1'.repeat(40);
const claims={iss:OIDC.issuer,aud:OIDC.audience,repository:repo,repository_id:'1383642474',repository_owner:'stefanovillaggio8-dot',repository_owner_id:'329139919',ref,ref_type:'branch',workflow_ref:OIDC.workflow,workflow_sha:sha,sha,repository_visibility:'public',runner_environment:'github-hosted',environment:OIDC.environment,sub:'repo:stefanovillaggio8-dot@329139919/music-box@1383642474:environment:musicbox-licensed-cloud',run_id:'932',run_attempt:'1',iat:nowSec-1,nbf:nowSec-1,exp:nowSec+100};
const base=s=>Buffer.from(JSON.stringify(s)).toString('base64url');
async function signed(more){
 const msg=base({alg:'RS256',kid:jwk.kid})+'.'+base({...claims,...more});
 const sig=await crypto.subtle.sign('RSASSA-PKCS1-v1_5',keys.privateKey,Buffer.from(msg));
 return msg+'.'+Buffer.from(sig).toString('base64url');
}
test('a signed schedule token is allowed only with an explicit schedule switch; forks and other triggers remain denied',async()=>{
 const options={now:nowSec,fetchImpl};
 assert.equal((await verifyCloudRun(await signed({event_name:'workflow_dispatch'}),options))?.runId,'932');
 const scheduled=await signed({event_name:'schedule'});
 assert.equal(await verifyCloudRun(scheduled,options),null);
 assert.equal((await verifyCloudRun(scheduled,{...options,allowScheduled:true}))?.runId,'932');
 for(const c of [{event_name:'push'},{event_name:'pull_request'},{event_name:'schedule',repository_id:'22'},{event_name:'schedule',ref:'refs/heads/test'},{event_name:'schedule',repository_visibility:'private'},{event_name:'schedule',runner_environment:'self-hosted'},{event_name:'schedule',workflow_ref:'other'}]){
  assert.equal(await verifyCloudRun(await signed(c),{...options,allowScheduled:true}),null);
 }
});

test('immutable owner, repository and environment must all match',async()=>{const options={now:nowSec,fetchImpl};const token=await signed({event_name:'workflow_dispatch'});assert.equal((await verifyCloudRun(token,options))?.runId,'932');for(const c of [{sub:'repo:stefanovillaggio8-dot/music-box:environment:musicbox-licensed-cloud'},{repository_owner_id:'329139918'},{sub:'repo:stefanovillaggio8-dot@329139919/music-box@1383642474:environment:foreign'}])assert.equal(await verifyCloudRun(await signed({event_name:'workflow_dispatch',...c}),options),null);});

test("Worker-compatible JWKS transport rejects redirects without following them",async()=>{
 const jwt=await signed({event_name:"workflow_dispatch"});
 const fixture=async (u,opt)=>{assert.equal(opt.redirect,"manual");return fetchImpl(u);};
 assert.equal((await verifyCloudRun(jwt,{now:nowSec,fetchImpl:fixture}))?.runId,"932");
 const redirect=async (u,opt)=>{assert.equal(u,OIDC.keys);assert.equal(opt.redirect,"manual");
  return new Response(JSON.stringify({keys:[jwk]}),{status:302,headers:{location:"https://not-an-issuer.invalid/"}});};
 assert.equal(await verifyCloudRun(jwt,{now:nowSec,fetchImpl:redirect}),null);
});
test('the isolated identity is pinned to the live app bot, repository and workflow revision',async()=>{
 const sha='4d5fcca157977e97f676b3e1768cf0a68542fd0c';
 const options={now:nowSec,fetchImpl,launcher:{repositoryId:'1491972263',actorId:'367614668',workflowSha:sha}};
 const c={event_name:'workflow_dispatch',repository:'stefanovillaggio8-dot/musicbox-cloud-launcher',repository_id:'1491972263',
  actor_id:'367614668',workflow_ref:'stefanovillaggio8-dot/musicbox-cloud-launcher/.github/workflows/convert-one.yml@refs/heads/main',
  sub:'repo:stefanovillaggio8-dot@329139919/musicbox-cloud-launcher@1491972263:environment:musicbox-licensed-cloud',
  sha,workflow_sha:sha};
 assert.equal((await verifyCloudRun(await signed(c),options))?.runId,'932');
 assert.equal(await verifyCloudRun(await signed(c),{now:nowSec,fetchImpl}),null);
 for(const more of [{actor_id:'329139919'},{repository_owner_id:'2'},{repository_id:'1383642474'},
  {workflow_sha:'3'.repeat(40),sha:'3'.repeat(40)},{event_name:'schedule'},{ref:'refs/heads/not-main'},
  {repository_visibility:'private'},{environment:'musicbox-sync'},{job_workflow_ref:OIDC.workflow}]){
  assert.equal(await verifyCloudRun(await signed({...c,...more}),options),null);
 }
});
