import test from "node:test";
import assert from "node:assert/strict";
import { makeSteSpotifyVault, handleSteSpotifyEnrollment, STE_SPOTIFY_REDIRECT } from "../cloud/musicbox-sync/spotify-ste-vault.mjs";

const client="97b894cf504b412fa96e5a7ced1880c4";
const key=Buffer.alloc(32,7).toString("base64url");
const binder="b".repeat(64), another="a".repeat(64);
const code="syntheticAuthorizationCode";
const fixtures={access_token:"test-access-token",refresh_token:"test-refresh-token",token_type:"Bearer",expires_in:3600,scope:"playlist-read-private"};
const makeStorage=()=>{
  const values=new Map();
  let tail=Promise.resolve();
  const api={get:async k=>structuredClone(values.get(k)),put:async(k,v)=>values.set(k,structuredClone(v)),
    delete:async k=>values.delete(k),transaction(fn){const next=tail.then(()=>fn(api));tail=next.catch(()=>{});return next;}};
  return {api,values};
};
const env={SPOTIFY_STE_VAULT_V1:"enabled",SPOTIFY_STE_ENROLLMENT_V1:"enabled",SPOTIFY_STE_VAULT_KEY:key,SPOTIFY_CLIENT_ID:client};
function setup(extra={}){
  const {api,values}=makeStorage();let time=1770000000000;
  let account="expected_spotify_account";
  const urls=[];
  const fetcher=async (url,init)=>{
    urls.push({url,init});
    if(url==="https://accounts.spotify.com/api/token")return Response.json(fixtures);
    if(url==="https://api.spotify.com/v1/me")return Response.json({account_id:account,id:"public-profile-id",display_name:"Ste fixture"});
    throw Error("Unexpected request");
  };
  const effective={...env,...extra}, params={storage:api,env:effective,now:()=>time,fetcher};
  return { call:(action,body={})=>handleSteSpotifyEnrollment({...params,action,profile:"Ste",binder,...body}),params,urls,values,
    vault:()=>makeSteSpotifyVault(params),advance:ms=>{time+=ms},setAccount:v=>{account=v} };
}
test("consent persists a sealed grant and does not send the verifier or either token to the browser",async()=>{
  const t=setup();
  const start=await t.call("spotify-ste-start");
  assert.equal(start.status,200);
  const u=new URL(start.data.url);
  assert.equal(u.origin,"https://accounts.spotify.com");
  assert.equal(u.searchParams.get("redirect_uri"),STE_SPOTIFY_REDIRECT);
  assert.equal(u.searchParams.get("scope"),"playlist-read-private");
  assert.equal(u.searchParams.get("code_challenge_method"),"S256");
  const state=u.searchParams.get("state");
  assert.match(state,/^mbste1\.[A-Za-z0-9_-]{43}$/);
  assert.equal(t.urls.length,0);
  assert.equal((await t.call("spotify-ste-finish",{state,code,binder:another})).status,401);
  const results=await Promise.all([t.call("spotify-ste-finish",{state,code}),t.call("spotify-ste-finish",{state,code})]);
  assert.deepEqual(results.map(x=>x.status).sort(),[200,401]);
  assert.equal(t.urls.length,2);
  const candidate=results.find(r=>r.status===200).data;
  assert.equal(candidate.state,"confirm-account");
  assert.match(candidate.label,/Ste fixture/);
  assert.equal(await t.vault().read("Ste"),null);
  const confirmed=await t.call("spotify-ste-confirm",{state,ticket:candidate.ticket});
  assert.equal(confirmed.data.state,"linked");
  assert.equal((await t.call("spotify-ste-confirm",{state,ticket:candidate.ticket})).status,401);
  const sent=t.urls[0].init.body;
  assert.equal(sent.get("redirect_uri"),STE_SPOTIFY_REDIRECT);
  const verifier=sent.get("code_verifier");
  assert.ok(verifier.length>42&&!state.includes(verifier));
  const checked=Buffer.from(await crypto.subtle.digest("SHA-256",new TextEncoder().encode(verifier))).toString("base64url");
  assert.equal(checked,u.searchParams.get("code_challenge"));
  const persisted=JSON.stringify([...t.values]);const response=JSON.stringify(results);
  for(const secret of [fixtures.access_token,fixtures.refresh_token,verifier])assert.ok(!persisted.includes(secret)&&!response.includes(secret));
  const recovered=await t.vault().read("Ste");
  assert.equal(recovered.subject,"expected_spotify_account");
  assert.equal(recovered.refreshToken,fixtures.refresh_token);
  assert.equal(await t.vault().read("Emanuele"),null);
  const expected=({profile,clientId,subject,grantId,revision,issuedAt,refreshExpiresAt})=>({profile,clientId,subject,grantId,revision,issuedAt,refreshExpiresAt});
  assert.equal(await t.vault().compareAndSwap("Ste",expected(recovered),{...recovered,accessToken:"rotation-test"}),true);
  assert.equal(await t.vault().compareAndSwap("Ste",expected(recovered),recovered),false);
  assert.equal((await t.vault().read("Ste")).accessToken,"rotation-test");
  const disconnected=await t.call("spotify-ste-disconnect");
  assert.equal(disconnected.status,200);
  assert.equal(await t.vault().read("Ste"),null);
  t.setAccount("wrong_spotify_account");
  const next=await t.call("spotify-ste-start");
  const newState=new URL(next.data.url).searchParams.get("state");
  assert.equal((await t.call("spotify-ste-finish",{state:newState,code})).status,403);
  assert.equal(await t.vault().read("Ste"),null);
});
test("no exchange on wrong profile, expired callback, or disabled configuration; reject a different subject when configured",async()=>{
  const t=setup({SPOTIFY_STE_EXPECTED_ACCOUNT_ID:"expected_spotify_account"});
  assert.equal((await t.call("spotify-ste-start",{profile:"Emanuele"})).status,404);
  const start=await t.call("spotify-ste-start");
  const state=new URL(start.data.url).searchParams.get("state");
  t.advance(6*60000);
  assert.equal((await t.call("spotify-ste-finish",{state,code})).status,401);
  assert.equal(t.urls.length,0);
  const second=await t.call("spotify-ste-start");
  t.setAccount("wrong_spotify_account");
  assert.equal((await t.call("spotify-ste-finish",{state:new URL(second.data.url).searchParams.get("state"),code})).status,403);
  assert.equal(await t.vault().read("Ste"),null);
  assert.equal((await setup({SPOTIFY_STE_VAULT_V1:"disabled"}).call("spotify-ste-start")).status,404);
});
