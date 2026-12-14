import assert from "node:assert/strict";
import {test} from "node:test";
import {
  listenBrainzSteVaultEnabled, listenBrainzSteVaultStatus,
  setListenBrainzSteToken, readListenBrainzSteToken, revokeListenBrainzSteToken,
  listenBrainzSteVaultEpoch
} from "../cloud/musicbox-sync/listenbrainz-ste-vault.mjs";

const key=Buffer.alloc(32,7).toString("base64url"), otherKey=Buffer.alloc(32,8).toString("base64url");
const env={LISTENBRAINZ_STE_VAULT_V1:"enabled",LISTENBRAINZ_STE_VAULT_KEY:key,LISTENBRAINZ_STE_ACCOUNT:"FixtureOwner"};
const scope={profile:"Ste",account:"FixtureOwner"};
const token="synthetic_listenbrainz_fixture_token_12";
const second="synthetic_listenbrainz_fixture_token_34";
const sealedKey="listenbrainz-ste-vault:v1:token", epochKey="listenbrainz-ste-vault:v1:epoch";
const failure=/Deposito ListenBrainz di Ste non disponibile/;
function fakeStorage(){
  const data=new Map();
  let tail=Promise.resolve(),transactions=0;
  const adapter={get:async k=>structuredClone(data.get(k)),put:async(k,v)=>data.set(k,structuredClone(v)),
    delete:async k=>data.delete(k),transaction(fn){
      transactions++;
      const step=tail.then(async()=>{
        const before=structuredClone(data);
        try{return await fn(adapter);}catch(error){data.clear();for(const [k,v] of before)data.set(k,v);throw error;}
      });
      tail=step.catch(()=>{});return step;
    }};
  return {data,adapter,transactions:()=>transactions};
}
test("Ste-specific enablement is default-off, case-exact and demands an independent canonical 32-byte key",async()=>{
  for(const [settings,params] of [
    [{...env,LISTENBRAINZ_STE_VAULT_V1:undefined},scope],
    [{...env,LISTENBRAINZ_STE_VAULT_KEY:undefined},scope],
    [{...env,LISTENBRAINZ_STE_VAULT_KEY:key.slice(0,-1)+"B"},scope],
    [{...env,LISTENBRAINZ_STE_VAULT_KEY:key+"="},scope],
    [{...env,SPOTIFY_STE_VAULT_KEY:key},scope],
    [{...env,LISTENBRAINZ_STE_ACCOUNT:" FixtureOwner"},scope],
    [env,{...scope,account:"fixtureOwner"}],
    [env,{...scope,profile:"Diego"}]
  ]){
    const t=fakeStorage();
    assert.equal(listenBrainzSteVaultEnabled(settings,params.profile,params.account),false);
    await assert.rejects(readListenBrainzSteToken(t.adapter,settings,params),failure);
    await assert.rejects(setListenBrainzSteToken(t.adapter,settings,{...params,token}),failure);
    assert.equal(t.transactions(),0);assert.equal(t.data.size,0);
  }
  assert.equal(listenBrainzSteVaultEnabled(env,"Ste","FixtureOwner"),true);
});
test("synthetic secret is encrypted at rest; status, set and revoke return no plaintext",async()=>{
  const t=fakeStorage();
  assert.deepEqual(await listenBrainzSteVaultStatus(t.adapter,env,scope),{stored:false,epoch:0});
  assert.equal(await readListenBrainzSteToken(t.adapter,env,scope),null);
  const added=await setListenBrainzSteToken(t.adapter,env,{...scope,token,expectedEpoch:0});
  const first=t.data.get(sealedKey);
  assert.deepEqual(added,{epoch:1});assert.equal(await listenBrainzSteVaultEpoch(t.adapter,env,scope),1);
  assert.deepEqual(await listenBrainzSteVaultStatus(t.adapter,env,scope),{stored:true,epoch:1});
  assert.deepEqual(await readListenBrainzSteToken(t.adapter,env,scope),{token,epoch:1});
  assert.deepEqual(await setListenBrainzSteToken(t.adapter,env,{...scope,token,expectedEpoch:1}),{epoch:2});
  const latest=t.data.get(sealedKey);
  assert.notEqual(latest.iv,first.iv);assert.notEqual(latest.ct,first.ct);
  assert.ok(!JSON.stringify([...t.data]).includes(token));
  assert.ok(!JSON.stringify([...t.data]).includes(scope.account));
  assert.deepEqual(await revokeListenBrainzSteToken(t.adapter,env,scope),{epoch:3});
  assert.equal(t.data.has(sealedKey),false);
  assert.equal(await listenBrainzSteVaultEpoch(t.adapter,env,scope),null);
  assert.deepEqual(await listenBrainzSteVaultStatus(t.adapter,env,scope),{stored:false,epoch:3});
  assert.equal(await readListenBrainzSteToken(t.adapter,env,scope),null);
});
test("concurrent enrollments compare epoch; stale external evidence cannot reinstate a revoked or replaced token",async()=>{
  const t=fakeStorage();
  const results=await Promise.allSettled([
    setListenBrainzSteToken(t.adapter,env,{...scope,token,expectedEpoch:0}),
    setListenBrainzSteToken(t.adapter,env,{...scope,token:second,expectedEpoch:0})
  ]);
  assert.equal(results.filter(r=>r.status==="fulfilled").length,1);
  assert.equal(results.find(r=>r.status==="rejected").reason.code,"LISTENBRAINZ_VAULT_EPOCH");
  const prior=await listenBrainzSteVaultStatus(t.adapter,env,scope);
  await revokeListenBrainzSteToken(t.adapter,env,scope);
  await assert.rejects(setListenBrainzSteToken(t.adapter,env,{...scope,token,expectedEpoch:prior.epoch}),
    {code:"LISTENBRAINZ_VAULT_EPOCH"});
  assert.deepEqual(await listenBrainzSteVaultStatus(t.adapter,env,scope),{stored:false,epoch:2});
});
test("old ciphertext, mismatched account/key, ciphertext modification and invalid input fail closed",async()=>{
  const t=fakeStorage();
  await assert.rejects(setListenBrainzSteToken(t.adapter,env,{...scope,token:"short\nHeader: bad"}),failure);
  await setListenBrainzSteToken(t.adapter,env,{...scope,token});
  const first=t.data.get(sealedKey);
  await setListenBrainzSteToken(t.adapter,env,{...scope,token:second});
  const latest=t.data.get(sealedKey);
  await assert.rejects(readListenBrainzSteToken(t.adapter,{...env,LISTENBRAINZ_STE_VAULT_KEY:otherKey},scope),failure);
  const accountCase="fixtureOwner";
  await assert.rejects(readListenBrainzSteToken(t.adapter,{...env,LISTENBRAINZ_STE_ACCOUNT:accountCase},{...scope,account:accountCase}),failure);
  t.data.set(sealedKey,{...first,epoch:latest.epoch});
  await assert.rejects(readListenBrainzSteToken(t.adapter,env,scope),failure);
  t.data.set(sealedKey,{...latest,ct:(latest.ct[0]==="A"?"B":"A")+latest.ct.slice(1)});
  await assert.rejects(listenBrainzSteVaultStatus(t.adapter,env,scope),failure);
  // Revocation must still be possible if ciphertext is corrupted.
  await revokeListenBrainzSteToken(t.adapter,env,scope);
  assert.deepEqual(await listenBrainzSteVaultStatus(t.adapter,env,scope),{stored:false,epoch:3});
  t.data.set(sealedKey,first);
  await assert.rejects(readListenBrainzSteToken(t.adapter,env,scope),failure);
});
test("a backend exception is sanitized and cannot disclose token or storage error detail",async()=>{
  const storage={transaction:async()=>{throw Error("Private "+token)}};
  await assert.rejects(readListenBrainzSteToken(storage,env,scope),e=>failure.test(e.message)&&!e.message.includes(token)&&!e.cause);
});