import test from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { mkdtemp,readFile,rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { handleSteSpotifyEnrollment,makeSteSpotifyVault } from "../cloud/musicbox-sync/spotify-ste-vault.mjs";
import { readConfiguredMetadataPlaylist } from "../cloud/musicbox-sync/playlist-metadata-jobs.mjs";

function open(file){
  const db=new DatabaseSync(file);
  db.exec("CREATE TABLE IF NOT EXISTS records (key TEXT PRIMARY KEY, payload TEXT NOT NULL)");
  let tail=Promise.resolve();
  const io={get:async k=>{const row=db.prepare("SELECT payload FROM records WHERE key=?").get(k);return row?JSON.parse(row.payload):undefined;},
    put:async(k,v)=>db.prepare("INSERT OR REPLACE INTO records VALUES (?,?)").run(k,JSON.stringify(v)),
    delete:async k=>db.prepare("DELETE FROM records WHERE key=?").run(k),
    transaction(fn){const run=tail.then(async()=>{db.exec("BEGIN IMMEDIATE");try{const val=await fn(io);db.exec("COMMIT");return val;}catch(error){db.exec("ROLLBACK");throw error;}});tail=run.catch(()=>{});return run;}
  };
  return {io,close:()=>db.close()};
}
test("a reopened SQLite vault can rotate the grant and feed the approved playlist reader without reauthorization",async()=>{
  const dir=await mkdtemp(join(tmpdir(),"mb-ste-vault-sqlite-"));
  const file=join(dir,"vault.sqlite"), profile="Ste", account="fixture-account", id="S".repeat(22), link="https://open.spotify.com/playlist/"+id;
  let records=open(file);
  try{
    const opts={SPOTIFY_STE_VAULT_V1:"enabled",SPOTIFY_STE_ENROLLMENT_V1:"enabled",SPOTIFY_STE_VAULT_KEY:Buffer.alloc(32,8).toString("base64url"),
      SPOTIFY_CLIENT_ID:"97b894cf504b412fa96e5a7ced1880c4",SPOTIFY_STE_EXPECTED_ACCOUNT_ID:account,PLAYLIST_METADATA_V1:"enabled",PLAYLIST_METADATA_SOURCE:"spotify-web-api-pkce",
      SPOTIFY_METADATA_V1:"enabled",SPOTIFY_PKCE_METADATA_V1:"enabled",PLAYLIST_METADATA_PROFILES:"Ste",
      SPOTIFY_METADATA_RIGHTS:{authorize:async request=>{
        assert.equal(request.subject,account);assert.equal(request.profile,profile);
        return {metadata:true,transfer:true,retention:true,expectedOwnerId:"fixture-owner"};
      }}};
    let exchangeCount=0, refreshCount=0, spotifyReads=0;
    const fetcher=async (url,params)=>{
      if(url==="https://accounts.spotify.com/api/token"){
        if(params.body.get("grant_type")==="authorization_code"){
          exchangeCount++;
          return Response.json({token_type:"Bearer",access_token:"sqlite-original-access",refresh_token:"sqlite-original-refresh",scope:"playlist-read-private",expires_in:1});
        }
        assert.equal(params.body.get("refresh_token"),"sqlite-original-refresh");refreshCount++;
        return Response.json({access_token:"sqlite-rotated-access",refresh_token:"sqlite-rotated-refresh",scope:"playlist-read-private",expires_in:3600});
      }
      if(url==="https://api.spotify.com/v1/me")return Response.json({account_id:account,id:"public-other-id"});
      const req=new URL(url);
      assert.equal(req.origin,"https://api.spotify.com");
      assert.equal(new Headers(params.headers).get("authorization"),"Bearer sqlite-rotated-access");
      spotifyReads++;
      if(req.pathname.endsWith("/items"))return Response.json({offset:0,limit:100,total:1,items:[{item:null}],next:null});
      return Response.json({id,type:"playlist",name:"Synthetic Spotify playlist",owner:{id:"fixture-owner"},
        snapshot_id:"sqlite-fixture-revision",items:{total:1},images:[]});
    };
    const now=()=>Date.now()-3500,binder="d".repeat(64),base={env:opts,profile,binder,now,fetcher,storage:records.io};
    const started=await handleSteSpotifyEnrollment({...base,action:"spotify-ste-start"});
    assert.equal(started.status,200);
    const state=new URL(started.data.url).searchParams.get("state");
    const result=await handleSteSpotifyEnrollment({...base,action:"spotify-ste-finish",state,code:"syntheticGrant"});
    assert.deepEqual(result,{status:200,data:{ok:true,state:"linked"}});
    records.close();records=null;
    const raw=await readFile(file);
    assert.ok(!raw.includes("sqlite-original-access")&&!raw.includes("sqlite-original-refresh"));
    records=open(file);
    const out=await readConfiguredMetadataPlaylist({...opts,SPOTIFY_STE_ENROLLMENT_V1:"disabled"},{profile,id,link},fetcher,records.io);
    assert.equal(out.complete,true);
    assert.deepEqual(out.tracks,[{position:1,unavailable:true}]);
    assert.deepEqual([exchangeCount,refreshCount,spotifyReads],[1,1,3]);
    const grant=await makeSteSpotifyVault({storage:records.io,env:opts}).read(profile);
    assert.equal(grant.refreshToken,"sqlite-rotated-refresh");
    assert.equal(grant.refreshExpiresAt-grant.issuedAt,180*86400000);
    records.close();records=null;
    assert.ok(!(await readFile(file)).includes("sqlite-rotated-refresh"));
  }finally{records?.close();await rm(dir,{recursive:true,force:true});}
});
