import test from "node:test";
import assert from "node:assert/strict";
import worker,{ SyncQueue } from "../cloud/musicbox-sync/worker.mjs";
import { metadataEnabled } from "../cloud/musicbox-sync/playlist-metadata-jobs.mjs";

const origin="https://stefanovillaggio8-dot.github.io";
const env={PROFILE_TOKENS:JSON.stringify({Ste:"S".repeat(48),Emanuele:"E".repeat(48)}),
  SPOTIFY_CLIENT_ID:"97b894cf504b412fa96e5a7ced1880c4",SPOTIFY_STE_VAULT_V1:"enabled",SPOTIFY_STE_ENROLLMENT_V1:"enabled",
  SPOTIFY_STE_VAULT_KEY:Buffer.alloc(32,9).toString("base64url")};
const creds=JSON.parse(env.PROFILE_TOKENS);
const fixture=({config=env}={})=>{
  const data=new Map(),storage={get:async k=>data.get(k),put:async(k,v)=>data.set(k,v),delete:async k=>data.delete(k),transaction:fn=>fn(storage)};
  const calls=[];
  const bindings={...config,QUEUE:{idFromName:name=>name,get:name=>({fetch(url,init){
    calls.push({name,command:JSON.parse(init.body)});return new SyncQueue({id:{name},storage},bindings).fetch(new Request(url,init));
  }})}};
  const request=(profile,key,action,fields={},page=origin)=>worker.fetch(new Request("https://queue.example/v1",{
    method:"POST",headers:{origin:page,authorization:"Bearer "+key,"content-type":"application/json"},
    body:JSON.stringify({profile,action,...fields})
  }),bindings);
  return {request,bindings,calls};
};
test("edge authorizes only the paired Ste origin and generates its own private binder",async()=>{
  const t=fixture();
  assert.equal((await t.request("Emanuele",creds.Emanuele,"spotify-ste-status")).status,404);
  assert.equal((await t.request("Ste",creds.Emanuele,"spotify-ste-status")).status,401);
  assert.equal((await t.request("Ste",creds.Ste,"spotify-ste-status",{},"https://wrong.example")).status,403);
  assert.equal(t.calls.length,0);
  const started=await t.request("Ste",creds.Ste,"spotify-ste-start",{binder:"caller-controlled"});
  assert.equal(started.status,200);
  assert.equal(started.headers.get("cache-control"),"no-store");
  assert.match((await started.json()).url,/^https:\/\/accounts\.spotify\.com\/authorize\?/);
  assert.equal(t.calls[0].name,"Ste");
  assert.match(t.calls[0].command.binder,/^[a-f0-9]{64}$/);
  assert.notEqual(t.calls[0].command.binder,"caller-controlled");
});
test("having a local vault does not grant content rights or enable other profiles",async()=>{
  const t=fixture();
  const provider={...t.bindings,PLAYLIST_METADATA_V1:"enabled",PLAYLIST_METADATA_SOURCE:"spotify-web-api-pkce",
    PLAYLIST_METADATA_PROFILES:"Ste,Emanuele",SPOTIFY_PKCE_METADATA_V1:"enabled"};
  assert.equal(metadataEnabled(provider,"Ste"),false);
  provider.SPOTIFY_METADATA_RIGHTS={authorize:async()=>null};
  assert.equal(metadataEnabled(provider,"Ste"),true);
  assert.equal(metadataEnabled(provider,"Emanuele"),false);
  const f=fixture({config:provider});
  const response=await f.request("Ste",creds.Ste,"playlist-metadata-request",{link:"https://open.spotify.com/playlist/1JOQ7UMaCHNy5M2wLpOdzu"});
  assert.equal(response.status,409);
  assert.match((await response.json()).error,/Collega Spotify una volta/);
});

test("disconnect after the metadata response prevents manifest writes and prevents auto-queue",async t=>{
  const { handleSteSpotifyEnrollment }=await import("../cloud/musicbox-sync/spotify-ste-vault.mjs");
  const { playlistMetadataAlarm,playlistMetadataRequest }=await import("../cloud/musicbox-sync/playlist-metadata-jobs.mjs");
  const map=new Map();
  const storage={
    get:async k=>structuredClone(map.get(k)),
    put:async(k,v)=>map.set(k,structuredClone(v)),
    delete:async k=>map.delete(k),
    setAlarm:async()=>{},deleteAlarm:async()=>{},
    transaction:fn=>fn(storage)
  };
  const id="R".repeat(22),link="https://open.spotify.com/playlist/"+id;
  const cfg={...env,SPOTIFY_STE_EXPECTED_ACCOUNT_ID:"fixture-account",PLAYLIST_METADATA_V1:"enabled",PLAYLIST_METADATA_SOURCE:"spotify-web-api-pkce",
    PLAYLIST_METADATA_PROFILES:"Ste",SPOTIFY_PKCE_METADATA_V1:"enabled",
    SPOTIFY_METADATA_RIGHTS:{authorize:async()=>({metadata:true,transfer:true,retention:true,expectedOwnerId:"fixture-owner"})}};
  const binder="a".repeat(64), args={profile:"Ste",env:cfg,storage,binder};
  const started=await handleSteSpotifyEnrollment({...args,action:"spotify-ste-start"});
  const state=new URL(started.data.url).searchParams.get("state");
  const enrolled=await handleSteSpotifyEnrollment({...args,action:"spotify-ste-finish",state,code:"synthetic-code",
    fetcher:async url=> url==="https://accounts.spotify.com/api/token"?
      Response.json({token_type:"Bearer",access_token:"fixture-access",refresh_token:"fixture-refresh",expires_in:3600,scope:"playlist-read-private"}):
      Response.json({account_id:"fixture-account",id:"fixture-public"})
  });
  assert.equal(enrolled.data.state,"linked");
  assert.equal((await playlistMetadataRequest({storage,env:cfg,body:{profile:"Ste",link,action:"playlist-metadata-request",rights:true},
    normalizeLink:()=>({kind:"spotify-playlist",url:link})})).data.ok,true);
  let reads=0;
  t.mock.method(globalThis,"fetch",async href=>{
    const u=new URL(href);
    assert.equal(u.origin,"https://api.spotify.com");reads++;
    if(u.pathname.endsWith("/items"))return Response.json({offset:0,limit:100,total:1,items:[{item:null}],next:null});
    return Response.json({id,type:"playlist",name:"Synthetic fixture",owner:{id:"fixture-owner"},snapshot_id:"fixture-snapshot",items:{total:1},images:[]});
  });
  const blocked=()=>assert.fail("no plan write is permitted after disconnect");
  await playlistMetadataAlarm({storage,env:cfg,planRequest:blocked,digest:async()=>{
    assert.equal(reads,3);
    const disconnected=await handleSteSpotifyEnrollment({...args,action:"spotify-ste-disconnect"});
    assert.equal(disconnected.data.state,"disconnected");
    return "a".repeat(64);
  }});
  await playlistMetadataAlarm({storage,env:cfg,planRequest:blocked,digest:blocked});
  assert.equal(reads,3);
  assert.equal((await storage.get("playlist-metadata-jobs:v1"))[0].error,"spotify-scollegato");
});
