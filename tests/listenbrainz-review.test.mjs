import test from 'node:test';
import assert from 'node:assert/strict';
import * as reader from '../cloud/musicbox-sync/listenbrainz-review.mjs';
const ID='1JOQ7UMaCHNy5M2wLpOdzu', URL='https://open.spotify.com/playlist/'+ID;
const MBID='deadbeef-1234-4567-8123-123456789abc';
test('JSPF with resolved recordings only always remains review-only',()=>{
  const track={identifier:['https://musicbrainz.org/recording/'+MBID],title:'A',creator:'Artist',album:'Release'};
  const result=reader.readListenBrainzJspf({playlist:{title:'Sample',track:[track,track],total:2,complete:true,snapshotId:'bogus'}},ID);
  assert.equal(result.complete,false);assert.equal(result.sourceTotal,null); assert.equal(result.queued,false);
  assert.deepEqual(result.tracks.map(t=>[t.copyPosition,t.recordingMbid]),[[1,MBID],[2,MBID]]);
  assert.equal(result.tracks[0].position,undefined);assert.equal(result.tracks[0].id,undefined);
  assert.throws(()=>reader.readListenBrainzJspf({tracks:[track]},ID));
});
test('a remote redirect never receives the ListenBrainz token',async()=>{
  let called=0;
  await assert.rejects(reader.requestListenBrainzCopy({id:ID,token:'fixture-token-long-0001',fetcher:async(url,opts)=>{
    called++; assert.equal(url,'https://api.listenbrainz.org/1/playlist/spotify/'+ID+'/tracks');
    assert.equal(opts.redirect,'manual');assert.equal(opts.headers.authorization,'Token fixture-token-long-0001');
    return new Response(null,{status:302,headers:{location:'https://example.com/'}});
  }}),/ListenBrainz/);assert.equal(called,1);
});
test('no account mutation via an implicit read or after duplicate/failed attempts',async()=>{
  const jobs=new Map(),storage={get:k=>jobs.get(k),put:(k,v)=>jobs.set(k,v),transaction:fn=>fn(storage)};
  const env={LISTENBRAINZ_STE_REVIEW_V1:'enabled',LISTENBRAINZ_STE_ACCOUNT:'Fixture'};
  let calls=0;
  const opts={storage,env,profile:'Ste',link:URL,normalizeLink:()=>({kind:'spotify-playlist',url:URL}),now:()=>1,
    readToken:async()=>({token:'fixture-token-long-0001',epoch:7}),vaultStatus:async()=>({stored:true,epoch:7}),vaultEpoch:async()=>7,
    fetcher:async()=>{calls++;return new Response(null,{status:503});}};
  assert.equal((await reader.handleListenBrainzReview(opts)).status,400);
  assert.equal((await reader.handleListenBrainzReview({...opts,publishPublicCopy:true})).status,502);
  assert.equal((await reader.handleListenBrainzReview({...opts,publishPublicCopy:true})).status,409);
  assert.equal(calls,1);
  assert.equal((await reader.handleListenBrainzReview({...opts,profile:'Damiano',publishPublicCopy:true})).status,404);
});
test('pin token ownership via official validator and return no token',async()=>{
  let seen;
  const ok=await reader.validateListenBrainzToken({token:'fixture-token-long-0001',account:'Fixture',fetcher:async(url,opts)=>{
    seen=url;return Response.json({valid:true,user_name:'Fixture'});
  }});assert.equal(ok,true);assert.equal(seen,'https://api.listenbrainz.org/1/validate-token');
  assert.equal(await reader.validateListenBrainzToken({token:'fixture-token-long-0001',account:'Fixture',fetcher:async()=>Response.json({valid:true,user_name:'fixture'})}),false);
});