import test from 'node:test';
import assert from 'node:assert/strict';
import worker,{SyncQueue} from '../cloud/musicbox-sync/worker.mjs';
import {metadataEnabled,verifiedWindowsEnabled} from '../cloud/musicbox-sync/playlist-metadata-jobs.mjs';
const origin='https://stefanovillaggio8-dot.github.io', KEY='s'.repeat(48), OTHER='o'.repeat(48);
const id='R'.repeat(22), link='https://open.spotify.com/playlist/'+id;
function fixture(overrides={}){
  const mem=new Map(),storage={get:async k=>mem.get(k),put:async(k,v)=>mem.set(k,v),delete:async k=>mem.delete(k),transaction:fn=>fn(storage)};
  const env={PROFILE_TOKENS:JSON.stringify({Ste:KEY,Damiano:OTHER}),LISTENBRAINZ_STE_ACCOUNT:'Fixture',
    LISTENBRAINZ_STE_VAULT_KEY:Buffer.alloc(32,9).toString('base64url'),LISTENBRAINZ_STE_VAULT_V1:'enabled',LISTENBRAINZ_STE_REVIEW_V1:'enabled',
    QUEUE:{idFromName:name=>name,get:name=>({fetch(url,init){
      return new SyncQueue({id:{name},storage},env).fetch(new Request(url,init));}})},...overrides};
  const post=(action,fields={},key=KEY,site=origin)=>worker.fetch(new Request('https://worker.example/v1',{
    method:'POST',headers:{origin:site,authorization:'Bearer '+key,'content-type':'application/json'},
    body:JSON.stringify({action,profile:'Ste',...fields})}),env);
  return {mem,env,post};
}
test('real Worker routes are opt-in, exact origin, and restricted to paired Ste',async()=>{
  assert.equal((await fixture({LISTENBRAINZ_STE_VAULT_V1:'disabled'}).post('listenbrainz-ste-status')).status,404);
  assert.equal((await fixture().post('listenbrainz-ste-status',{profile:'Damiano'},OTHER)).status,404);
  assert.equal((await fixture().post('listenbrainz-ste-status',{},OTHER)).status,401);
  assert.equal((await fixture().post('listenbrainz-ste-status',{},KEY,'https://different.example')).status,403);
  const r=await fixture().post('listenbrainz-ste-status');assert.equal(r.status,200);assert.equal(r.headers.get('cache-control'),'no-store');
  assert.deepEqual(await r.json(),{ok:true,stored:false});
});
test('copy is explicit and stays out of all publisher and queue plans',async t=>{
  const f=fixture();let calls=0;
  t.mock.method(globalThis,'fetch',async(url,init)=>{
    assert.equal(init.redirect,'manual');assert.match(init.headers.authorization,/^Token /);calls++;
    if(String(url).endsWith('/validate-token'))return Response.json({valid:true,user_name:'Fixture'});
    assert.equal(url,'https://api.listenbrainz.org/1/playlist/spotify/'+id+'/tracks');
    return Response.json({playlist:{title:'Fake',track:[{title:'Synthetic only',creator:'Artist'}]}});
  });
  const put=await f.post('listenbrainz-ste-connect',{lbToken:'fixture-token-long-0001'});
  assert.equal(put.status,200);assert.doesNotMatch(JSON.stringify([...f.mem]),/fixture-token/);
  assert.equal((await f.post('listenbrainz-ste-review',{link})).status,400);assert.equal(calls,1);
  const r=await f.post('listenbrainz-ste-review',{link,publishPublicCopy:true,rights:true});
  assert.equal(r.status,200);
  const data=await r.json();assert.equal(data.review.received,1);assert.equal(data.review.complete,false);assert.equal(data.review.queued,false);assert.equal(data.review.sourceTotal,null);
  assert.equal(f.mem.has('playlist-metadata-jobs:v1'),false);
  assert.equal((await f.post('listenbrainz-ste-revoke')).status,200);
  assert.deepEqual(await (await f.post('listenbrainz-ste-status')).json(),{ok:true,stored:false});
  assert.equal(calls,2);
});
test('a configured ListenBrainz review adapter cannot impersonate a verified metadata provider',()=>{
  const env={...fixture().env,PLAYLIST_METADATA_V1:'enabled',PLAYLIST_METADATA_PROFILES:'Ste',
    PLAYLIST_METADATA_SOURCE:'listenbrainz-spotify-jspf',PLAYLIST_METADATA_PROVIDER:{getVerifiedPlaylist(){}},VERIFIED_WINDOWS_SPOTIFY_V1:'enabled'};
  assert.equal(metadataEnabled(env,'Ste'),false);
  assert.equal(verifiedWindowsEnabled(env,'Ste'),false);
});
test('a late successful validator cannot re-link after revoke',async t=>{
  const f=fixture();
  t.mock.method(globalThis,'fetch',async()=>{
    assert.equal((await f.post('listenbrainz-ste-revoke')).status,200);
    return Response.json({valid:true,user_name:'Fixture'});
  });
  const put=await f.post('listenbrainz-ste-connect',{lbToken:'fixture-token-long-0001'});
  assert.equal(put.status,409);
  assert.deepEqual(await (await f.post('listenbrainz-ste-status')).json(),{ok:true,stored:false});
});
