import {test} from 'node:test';
import assert from 'node:assert/strict';
import worker,{SyncQueue} from '../cloud/musicbox-sync/worker.mjs';

const link='https://open.spotify.com/track/2eTGVZQNS8JTFJbJBeuicV';
const tokens={ImportQA:'a'.repeat(43),Normal:'b'.repeat(43)};
function fixture(overrides={}){
 const byName=new Map();
 const env={
  INDEPENDENT_TRACK_LINK_V1:'enabled',NATIVE_PUBLISHER_FENCE_V1:'enabled',
  INDEPENDENT_TRACK_PROFILES:'ImportQA',INDEPENDENT_TRACK_FOLLOW_V1:'enabled',
  PUBLISHER_PROOF:{lookupCommitted(){}},PROFILE_TOKENS:JSON.stringify(tokens),
  ...overrides
 };
 function storage(name){
  if(!byName.has(name)){
   const records=new Map(), tx={async get(k){return structuredClone(records.get(k));},async put(k,v){records.set(k,structuredClone(v));},async delete(k){records.delete(k);}};
   byName.set(name,{records,queue:new SyncQueue({id:{name},storage:{transaction:f=>f(tx)}},env)});
  }
  return byName.get(name);
 }
 env.QUEUE={idFromName:name=>name,get:name=>({fetch:(...args)=>storage(name).queue.fetch(new Request(...args))})};
 return {env,storage,post:(profile,action,args={},token=tokens[profile])=>worker.fetch(new Request('https://stage.example/v1',{
   method:'POST',headers:{authorization:'Bearer '+token,'content-type':'application/json'},
   body:JSON.stringify({profile,action,...args})}),env)};
}
test('new qualified single-track imports follow by default; re-pasting respects later opt-out',async()=>{
 const {post}=fixture(), profile='ImportQA';
 const r=await post(profile,'independent-track-queue',{link,rights:true});
 assert.equal(r.status,200);
 const newJob=await r.json();
 const list=()=>post(profile,'list',{includePlans:true}).then(x=>x.json());
 assert.equal((await list()).plans[0].follow,true);
 assert.equal((await post(profile,'plan-follow',{id:newJob.id,enabled:false})).status,200);
 const again=await post(profile,'independent-track-queue',{link,rights:true}).then(x=>x.json());
 assert.equal(again.id,newJob.id);assert.equal(again.existing,true);
 assert.equal((await list()).plans[0].follow,false);
});
test('access to the new import path is server-side scoped; disabled intake does not affect the status of accepted work',async()=>{
 const f=fixture();
 assert.equal((await f.post('Normal','independent-track-preview',{link})).status,404);
 assert.equal((await f.post('Normal','independent-track-queue',{link,rights:true})).status,404);
 assert.equal((await f.post('ImportQA','independent-track-queue',{link,rights:true},tokens.Normal)).status,401);
 const r=await f.post('ImportQA','independent-track-queue',{link,rights:true}).then(x=>x.json());
 f.env.INDEPENDENT_TRACK_LINK_V1='false';
 assert.equal((await f.post('ImportQA','independent-track-preview',{link})).status,404);
 assert.equal((await f.post('ImportQA','plan-results',{id:r.id,page:0})).status,200);
 assert.equal((await f.post('Normal','plan-results',{id:r.id,page:0})).status,404);
 const bare=fixture({INDEPENDENT_TRACK_PROFILES:''});
 assert.equal((await bare.post('ImportQA','independent-track-queue',{link,rights:true})).status,404);
});
test('the existing plan results view distinguishes published, unavailable, needs review, and pending',async()=>{
 const f=fixture(), id='d'.repeat(40);
 const {records}=f.storage('ImportQA');
 records.set('plan:'+id,{id,title:'Isolated flow',origin:'manual',state:'ready',total:4,published:1,review:2,follow:true,independentTrack:true});
 records.set('plan:'+id+':r:0',[{state:'published',trackId:'b-track-42'},{state:'review',reason:'source',detail:'Nessuna fonte con licenza verificata.'},{state:'review',detail:'Versione da verificare.'}]);
 const r=await f.post('ImportQA','plan-results',{id,page:0});
 assert.equal(r.status,200);
 const {rows,outcomes,next,total}=await r.json();
 assert.deepEqual(rows,[{position:1,trackId:'b-track-42'}]);
 assert.deepEqual(outcomes,[
   {position:1,state:'published',trackId:'b-track-42'},
   {position:2,state:'unavailable',detail:'Nessuna fonte con licenza verificata.'},
   {position:3,state:'review',detail:'Versione da verificare.'},
   {position:4,state:'pending'}
 ]);
 assert.equal(total,4);assert.equal(next,null);
});

test('Cylinder Five preview performs no write and intake requires the active paired pilot and explicit action',async()=>{
 const f=fixture(), profile='ImportQA', link='https://open.spotify.com/track/5RTePJhUghQZNhUF9MsI5a';
 const {records}=f.storage(profile);
 assert.equal((await f.post('Normal','independent-track-preview',{link})).status,404);
 assert.equal((await f.post('Normal','independent-track-queue',{link,rights:true})).status,404);
 const preview=await f.post(profile,'independent-track-preview',{link});
 assert.equal(preview.status,200);
 assert.deepEqual((await preview.json()).preview.recording,{
  title:'Cylinder Five',artists:['Chris Zabriskie'],album:'Cylinders',durationMs:173592,id:'5RTePJhUghQZNhUF9MsI5a',position:1
 });
 assert.equal(records.size,0);
 assert.equal((await f.post(profile,'independent-track-queue',{link})).status,400);
 assert.equal(records.size,0);
 const accepted=await f.post(profile,'independent-track-queue',{link,rights:true});
 assert.equal(accepted.status,200);
 const newJob=await accepted.json();
 const second=await f.post(profile,'independent-track-queue',{link,rights:true}).then(x=>x.json());
 assert.equal(second.existing,true);
 assert.equal(second.id,newJob.id);
 const {plans}=await f.post(profile,'list',{includePlans:true}).then(x=>x.json());
 assert.equal(plans.length,1);
 assert.equal(plans[0].id,newJob.id);
});


test('no verified source is distinct from a disabled route and never queues audio',async()=>{
 const id='0000000000000000000000', missing='https://open.spotify.com/track/'+id;
 const enabled=fixture(), before=enabled.storage('ImportQA').records.size;
 const r=await enabled.post('ImportQA','independent-track-preview',{link:missing});
 assert.equal(r.status,200);
 assert.deepEqual((await r.json()).preview,{trackId:id,sourceStatus:'unavailable'});
 assert.equal((await enabled.post('ImportQA','independent-track-queue',{link:missing,rights:true})).status,422);
 assert.equal(enabled.storage('ImportQA').records.size,before);
 assert.equal((await fixture({INDEPENDENT_TRACK_LINK_V1:'disabled'}).post('ImportQA','independent-track-preview',{link:missing})).status,404);
});