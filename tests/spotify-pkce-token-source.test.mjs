import assert from "node:assert/strict";
import { test } from "node:test";
import { createSpotifyPkceTokenSource } from "../cloud/musicbox-sync/spotify-pkce-token-source.mjs";

const day=86400000, profile="QA", clientId="c".repeat(32), issuedAt=1780000000000;
const now=issuedAt+day, expiry=issuedAt+180*day;
const scope=["playlist-read-private","user-read-private"];
const base=extra=>({revision:1,profile,clientId,subject:"spotify-user",grantId:"grant-1",issuedAt,
  refreshExpiresAt:expiry,accessExpiresAt:now+60000,accessToken:"fixture-access",
  refreshToken:"fixture-refresh",scopes:scope,...extra});
const identity={profile,subject:"spotify-user",grantId:"grant-1"};
const auth=(extra={})=>Response.json({access_token:"fixture-new-access",expires_in:3600,...extra});
function setup({value=base(),at=()=>now,provide=()=>auth(),beforeCAS}={}){
  let record=value, writes=0;
  const calls=[];
  const vault={
    async read(key){assert.equal(key,profile);return record?structuredClone(record):null;},
    async compareAndSwap(key,expected,next){
      assert.equal(key,profile);
      if(beforeCAS && !next.refreshLease)record=beforeCAS(record);
      if(!record||Object.keys(expected).some(k=>record[k]!==expected[k]))return false;
      assert.equal(next.profile,record.profile);
      for(const field of ["clientId","subject","grantId","issuedAt","refreshExpiresAt"])
        assert.equal(next[field],record[field]);
      if(next.accessToken!==record.accessToken || next.refreshToken!==record.refreshToken || next.disabled!==record.disabled)writes++;
      record={...structuredClone(next),revision:record.revision+1};return true;
    }
  };
  const make=(separate=false)=>createSpotifyPkceTokenSource({profile,clientId,vault:separate?{...vault}:vault,now:at,
    fetcher:async(url,options)=>{
      assert.equal(url,"https://accounts.spotify.com/api/token");
      assert.equal(options.method,"POST");
      assert.equal(options.redirect,"manual");
      assert.equal(options.credentials,"omit");
      const headers=new Headers(options.headers);
      assert.match(headers.get("Content-Type"),/^application\/x-www-form-urlencoded/);
      assert.equal(headers.has("Authorization"),false);
      const fields=new URLSearchParams(options.body);
      assert.deepEqual([...fields.keys()].sort(),["client_id","grant_type","refresh_token"]);
      assert.equal(fields.get("client_id"),clientId);
      assert.equal(fields.get("grant_type"),"refresh_token");
      calls.push(fields.get("refresh_token"));
      return provide();
    }});
  return {source:make(),make,calls,get writes(){return writes},get record(){return record}};
}
test("a valid bound grant yields only the reader shape, not its refresh token",async()=>{
  const h=setup(),result=await h.source.get({profile});
  assert.deepEqual(result,{profile,subject:"spotify-user",grantId:"grant-1",scopes:scope,accessToken:"fixture-access"});
  assert.equal(h.calls.length,0);
});
test("expiry refreshes on the official PKCE form and keeps an omitted refresh token",async()=>{
  const h=setup({value:base({accessExpiresAt:now-1})});
  assert.equal((await h.source.get({profile})).accessToken,"fixture-new-access");
  assert.deepEqual(h.calls,["fixture-refresh"]);
  assert.equal(h.record.refreshToken,"fixture-refresh");
  assert.equal(h.record.issuedAt,issuedAt);
  assert.equal(h.record.refreshExpiresAt,expiry);
  assert.equal(h.writes,1);
});
test("rotation atomically retains the new secret and accepts only narrowed scopes",async()=>{
  const h=setup({provide:()=>auth({refresh_token:"fixture-rotated",scope:"playlist-read-private"})});
  assert.deepEqual((await h.source.refresh(identity)).scopes,["playlist-read-private"]);
  assert.equal(h.record.refreshToken,"fixture-rotated");
  const widened=setup({provide:()=>auth({scope:"playlist-read-private playlist-modify-public"})});
  assert.equal(await widened.source.refresh(identity),null);
  assert.equal(widened.writes,0);
});
test("wrong profile, wrong identity, unknown vault grant and elapsed/overlong deadlines never reach Spotify",async()=>{
  const h=setup();
  assert.equal(await h.source.get({profile:"another"}),null);
  assert.equal(await h.source.refresh({...identity,subject:"wrong"}),null);
  assert.equal(await h.source.refresh({...identity,grantId:"wrong"}),null);
  assert.equal(h.calls.length,0);
  for(const entry of [null,base({profile:"another"}),base({clientId:"wrong"}),
    base({issuedAt:now+1}),base({refreshExpiresAt:expiry+1}),base({refreshExpiresAt:now})]){
    const x=setup({value:entry});
    assert.equal(await x.source.get({profile}),null);
    assert.equal(await x.source.refresh(identity),null);
    assert.equal(x.calls.length,0);
  }
});
test("a concurrent get and refresh across aliases join one flight for the same vault and profile",async()=>{
  let resolveResponse, started;
  const entered=new Promise(r=>{started=r});
  const response=new Promise(r=>{resolveResponse=r});
  const h=setup({value:base({accessExpiresAt:now-1}),provide:()=>{started();return response}});
  const a=h.source.get({profile});
  await entered;
  const b=h.make().refresh(identity);
  const c=h.make().refresh({...identity,grantId:"different"});
  resolveResponse(auth({refresh_token:"fixture-rotated"}));
  assert.equal(await c,null);
  assert.equal((await a).accessToken,"fixture-new-access");
  assert.equal((await b).accessToken,"fixture-new-access");
  assert.deepEqual(h.calls,["fixture-refresh"]);
  assert.equal(h.writes,1);
});
test("a replaced grant cannot receive the stale response or stale rotated secret",async()=>{
  const h=setup({beforeCAS:r=>({...r,grantId:"different-grant",revision:r.revision+1})});
  assert.equal(await h.source.refresh(identity),null);
  assert.equal(h.record.grantId,"different-grant");
  assert.equal(h.record.refreshToken,"fixture-refresh");
  assert.equal(h.writes,0);
});
test("a response after immutable expiry is not returned or saved",async()=>{
  let time=expiry-1;
  const h=setup({at:()=>time,provide:()=>{time=expiry;return auth()}});
  assert.equal(await h.source.refresh(identity),null);
  assert.equal(h.writes,0);
});
test("invalid_grant disables retries; transient errors and redirects return no credential",async()=>{
  const h=setup({provide:()=>Response.json({error:"invalid_grant",error_description:"fixture-refresh"}, {status:400})});
  assert.equal(await h.source.refresh(identity),null);
  assert.equal(await h.source.refresh(identity),null);
  assert.equal(await h.source.get({profile}),null);
  assert.equal(h.calls.length,1);
  assert.equal(h.record.refreshToken,"");
  assert.equal(h.record.accessToken,"");
  for(const provide of [
    ()=>{throw Error("contains fixture-refresh");},
    ()=>new Response(null,{status:302,headers:{Location:"https://another.invalid"}}),
    ()=>Response.json({error:"fixture-refresh"},{status:503})
  ]){
    const x=setup({provide});
    assert.equal(await x.source.refresh(identity),null);
    assert.equal(x.writes,0);
    assert.equal(x.calls.length,1);
  }
});

test("independent vault handles sharing storage cannot refresh in parallel",async()=>{
  let resolveResponse, started;
  const entered=new Promise(r=>{started=r});
  const response=new Promise(r=>{resolveResponse=r});
  const h=setup({provide:()=>{started();return response}});
  const a=h.source.refresh(identity);
  await entered;
  const b=h.make(true).refresh(identity);
  // Let the other handle attempt an independent reservation before OAuth returns.
  await Promise.resolve();
  await Promise.resolve();
  assert.equal(h.calls.length,1);
  resolveResponse(auth({refresh_token:"fixture-rotated"}));
  assert.equal(await b,null);
  assert.equal((await a).accessToken,"fixture-new-access");
  assert.equal(h.record.refreshLease,null);
});
