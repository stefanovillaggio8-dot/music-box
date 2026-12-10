import {test} from 'node:test';
import assert from 'node:assert/strict';
import worker,{SyncQueue} from '../cloud/musicbox-sync/worker.mjs';
const a='https://open.spotify.com/track/5RTePJhUghQZNhUF9MsI5a';
const b='https://open.spotify.com/track/2eTGVZQNS8JTFJbJBeuicV';
const unknown='https://open.spotify.com/track/0000000000000000000000';
const tokens={Ste:'a'.repeat(43),Normal:'b'.repeat(43)};
function fixture(vars={}){
 const by=new Map();
 const env={
  INDEPENDENT_TRACK_LINK_V1:'enabled',NATIVE_PUBLISHER_FENCE_V1:'enabled',
  INDEPENDENT_TRACK_PROFILES:'Ste,Normal',
  PUBLISHER_PROOF:{lookupCommitted(){}},PROFILE_TOKENS:JSON.stringify(tokens),...vars
 };
 env.QUEUE={idFromName:n=>n,get:n=>{
  if(!by.has(n)){
   const records=new Map(),tx={get:async k=>structuredClone(records.get(k)),
    put:async(k,v)=>records.set(k,structuredClone(v)),delete:async k=>records.delete(k)};
   const queue=new SyncQueue({id:{name:n},storage:{transaction:f=>f(tx)}},env);
   by.set(n,{records,fetch:(...args)=>queue.fetch(new Request(...args))});
  }
  return by.get(n);
 }};
 const request=(profile,action,args={},token=tokens[profile])=>worker.fetch(new Request('https://fixture.invalid/v1',{
  method:'POST',headers:{authorization:'Bearer '+token,'content-type':'application/json'},
  body:JSON.stringify({profile,action,...args})
 }),env);
 return {env,by,request};
}
const enabled={INDEPENDENT_TRACK_AUTOSTART_V1:'enabled',INDEPENDENT_TRACK_AUTOSTART_PROFILES:'Ste'};
const preview=async(f,profile='Ste',link=a)=>(await (await f.request(profile,'independent-track-preview',{link})).json()).preview;
const queue=(f,proof,link=a,profile='Ste')=>f.request(profile,'independent-track-queue',{link,autoStart:true,autoRevision:proof});
test('default-off preserves manual rights confirmation and will not queue an automated request',async()=>{
 const f=fixture();
 assert.equal((await preview(f)).autoAllowed,undefined);
 assert.equal((await queue(f,'0'.repeat(64))).status,403);
 assert.equal(f.by.get('Ste').records.size,0);
 assert.equal((await f.request('Ste','independent-track-queue',{link:a,rights:true})).status,200);
});
test('only an explicitly allowlisted paired Ste can receive exact-recording autostart proof',async()=>{
 const f=fixture(enabled);
 assert.equal((await f.request('Ste','independent-track-preview',{link:a},tokens.Normal)).status,401);
 const p=await preview(f);
 assert.equal(p?.recording.id,a.split('/').pop());assert.equal(p?.origin,'artist');assert.equal(p?.license,'CC BY 4.0');
 assert.equal(p.autoAllowed,true);
 assert.match(p.autoRevision,/^[a-f0-9]{64}$/);
 assert.equal((await preview(f,'Normal')).autoAllowed,undefined);
 const missing=await f.request('Ste','independent-track-preview',{link:unknown});
 assert.equal(missing.status,200);
 assert.deepEqual((await missing.json()).preview,{trackId:unknown.split('/').pop(),sourceStatus:'unavailable'});
 assert.equal((await f.request('Ste','independent-track-preview',{link:a.replace('/track/','/playlist/')})).status,400);
 assert.equal(f.by.size,0,'preview did not write or create a queue object');
 for(const list of ['', 'Normal', 'Ste,Normal', 'Ste,Ste']){
  assert.equal((await preview(fixture({...enabled,INDEPENDENT_TRACK_AUTOSTART_PROFILES:list}))).autoAllowed,undefined);
 }
});
test('commit rechecks exact source/track, pilot, flags and proof instead of accepting client rights',async()=>{
 const f=fixture(enabled),proof=(await preview(f))?.autoRevision;
 assert.ok(proof);
 assert.equal((await queue(f,proof,b)).status,403);
 assert.equal((await queue(f,proof,a,'Normal')).status,403);
 assert.equal((await f.request('Ste','independent-track-queue',{link:a,rights:true,autoStart:true})).status,400);
 f.env.INDEPENDENT_TRACK_AUTOSTART_V1='disabled';
 assert.equal((await queue(f,proof)).status,403);
 f.env.INDEPENDENT_TRACK_AUTOSTART_V1='enabled';
 assert.equal((await queue(f,'0'.repeat(64))).status,403);
 assert.equal(f.by.get('Ste').records.size,0);
 assert.equal(f.by.get('Normal').records.size,0);
});
test('eligible automatic and explicit requests share one deterministic plan and do not reset follow',async()=>{
 const f=fixture({...enabled,INDEPENDENT_TRACK_FOLLOW_V1:'enabled'}),proof=(await preview(f))?.autoRevision;
 assert.ok(proof);
 const accepted=await queue(f,proof),added=await accepted.json();
 assert.equal(accepted.status,200);assert.equal(added.state,'queued');
 await f.request('Ste','plan-follow',{id:added.id,enabled:false});
 for(const existing of [await queue(f,proof),await f.request('Ste','independent-track-queue',{link:a,rights:true})]){
  const body=await existing.json();
  assert.equal(existing.status,200);assert.equal(body.id,added.id);assert.equal(body.existing,true);
 }
 const list=await (await f.request('Ste','list',{includePlans:true})).json();
 assert.equal(list.items.length,1);assert.equal(list.plans.length,1);assert.equal(list.plans[0].follow,false);
});
