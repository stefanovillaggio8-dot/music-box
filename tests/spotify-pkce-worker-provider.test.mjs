import assert from "node:assert/strict";
import {test} from "node:test";
import {metadataEnabled,readConfiguredMetadataPlaylist} from "../cloud/musicbox-sync/playlist-metadata-jobs.mjs";

const profile="QA", other="Other", clientId="c".repeat(32), id="Q".repeat(22), link="https://open.spotify.com/playlist/"+id;
const day=86400000;
function setup(){
  const time=Date.now(), reads=[], approvals=[], requests=[];
  const vault={read:async name=>{
    reads.push(name);
    if(name!==profile)return null;
    return {revision:1,profile,clientId,subject:"profile-owner",grantId:"fixture-bound-consent",
      issuedAt:time-day,refreshExpiresAt:time+days(179),accessExpiresAt:time+60000,
      accessToken:"fixture-access",refreshToken:"fixture-refresh",scopes:["playlist-read-private"]};
  }, compareAndSwap:async()=>{assert.fail("the existing valid grant must not refresh")}};
  const env={PLAYLIST_METADATA_V1:"enabled",PLAYLIST_METADATA_PROFILES:"QA,Other",PLAYLIST_METADATA_SOURCE:"spotify-web-api-pkce",
    SPOTIFY_PKCE_METADATA_V1:"enabled",SPOTIFY_CLIENT_ID:clientId,SPOTIFY_PKCE_VAULT:vault,
    SPOTIFY_METADATA_RIGHTS:{authorize:async request=>{
      approvals.push(request);
      return {metadata:true,transfer:true,retention:true,expectedOwnerId:"other-user-owns-playlist"};
    }}};
  const fetcher=async (href,options)=>{
    const u=new URL(href);
    assert.equal(u.origin,"https://api.spotify.com");
    assert.equal(new Headers(options.headers).get("authorization"),"Bearer fixture-access");
    requests.push(u.pathname);
    if(u.pathname.endsWith("/items"))return Response.json({offset:0,limit:100,total:1,items:[{item:null}],next:null});
    return Response.json({id,type:"playlist",name:"Shared playlist",owner:{id:"other-user-owns-playlist"},
      snapshot_id:"snapshot-1",items:{total:1},images:[]});
  };
  return {env,fetcher,reads,approvals,requests};
}
const days=n=>n*day;
test("official provider wired to the authenticated profile reuses a stored PKCE grant for a permitted other-user playlist",async()=>{
  const h=setup();
  assert.equal(metadataEnabled(h.env,profile),true);
  const out=await readConfiguredMetadataPlaylist(h.env,{profile,id,link},h.fetcher);
  assert.equal(out.source,"spotify-web-api-pkce");
  assert.deepEqual(out.tracks,[{position:1,unavailable:true}]);
  assert.deepEqual(h.reads,[profile]);assert.equal(h.requests.length,3);
  assert.equal(h.approvals[0].grantId,"fixture-bound-consent");
  await assert.rejects(readConfiguredMetadataPlaylist(h.env,{profile:other,id,link},h.fetcher));
  assert.equal(h.requests.length,3);
});
test("official provider without its vault/rights is disabled even if a different reader exists",async()=>{
  const h=setup();
  h.env.PLAYLIST_METADATA_PROVIDER={getVerifiedPlaylist:async()=>assert.fail("not an approved fallback")};
  delete h.env.SPOTIFY_METADATA_RIGHTS;
  assert.equal(metadataEnabled(h.env,profile),false);
  await assert.rejects(readConfiguredMetadataPlaylist(h.env,{profile,id,link},h.fetcher));
  assert.deepEqual(h.requests,[]);
});
