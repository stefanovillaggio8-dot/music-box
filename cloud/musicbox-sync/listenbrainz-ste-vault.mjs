// Internal to the existing, profile-bound Ste Durable Object. The caller must
// already authenticate the paired device and verify the external account before
// set. Never serialize the result of readListenBrainzSteToken to HTTP or logs.
const PROFILE="Ste", NAMESPACE="listenbrainz-ste-vault:v1";
const RECORD=NAMESPACE+":token", EPOCH=NAMESPACE+":epoch";
const UNAVAILABLE="Deposito ListenBrainz di Ste non disponibile";
const encoder=new TextEncoder(), decoder=new TextDecoder("utf-8",{fatal:true});
const keyPattern=/^[A-Za-z0-9_-]{42}[AEIMQUYcgkosw048]$/u;
const tokenPattern=/^[A-Za-z0-9._~-]{16,256}$/u;
const accountPattern=/^[^\p{Cc}\p{Cf}\p{Cs}\/\\]{1,120}$/u;
const err=()=>new Error(UNAVAILABLE);
class EpochConflict extends Error {
  constructor(){super("Il collegamento ListenBrainz di Ste è cambiato.");this.code="LISTENBRAINZ_VAULT_EPOCH";}
}
const object=value=>value!==null&&typeof value==="object"&&!Array.isArray(value);
const shape=(value,keys)=>object(value)&&Object.keys(value).sort().join(",")===keys;
const tokenOk=value=>typeof value==="string"&&tokenPattern.test(value);
const accountOk=value=>typeof value==="string"&&accountPattern.test(value)&&value.trim()===value&&
  value!=="."&&value!=="..";
const b64=bytes=>btoa(String.fromCharCode(...bytes)).replace(/=/gu,"").replace(/\+/gu,"-").replace(/\//gu,"_");
const from64=value=>Uint8Array.from(atob(value.replace(/-/gu,"+").replace(/_/gu,"/").padEnd(Math.ceil(value.length/4)*4,"=")),c=>c.charCodeAt(0));
function decode(value,pattern){
  if(typeof value!=="string"||!pattern.test(value))throw err();
  const bytes=from64(value);
  if(b64(bytes)!==value)throw err();
  return bytes;
}
export function listenBrainzSteVaultEnabled(env,profile=PROFILE,account=env?.LISTENBRAINZ_STE_ACCOUNT){
  const key=env?.LISTENBRAINZ_STE_VAULT_KEY;
  return profile===PROFILE&&env?.LISTENBRAINZ_STE_VAULT_V1==="enabled"&&accountOk(account)&&
    env.LISTENBRAINZ_STE_ACCOUNT===account&&typeof key==="string"&&keyPattern.test(key)&&
    key!==env.SPOTIFY_STE_VAULT_KEY&&key!==env.RUNNER_TOKEN;
}
function checkScope(env,scope){
  if(typeof scope?.profile!=="string"||typeof scope.account!=="string"||
     !listenBrainzSteVaultEnabled(env,scope.profile,scope.account))throw err();
  return scope.account;
}
async function symmetricKey(env){
  return crypto.subtle.importKey("raw",decode(env.LISTENBRAINZ_STE_VAULT_KEY,keyPattern),"AES-GCM",false,["encrypt","decrypt"]);
}
const aad=(account,epoch)=>encoder.encode(JSON.stringify([NAMESPACE,PROFILE,account,epoch]));
const emptyEpoch=Object.freeze({v:1,epoch:0,active:false});
function parseEpoch(value){
  if(value===undefined)return emptyEpoch;
  if(!shape(value,"active,epoch,v")||value.v!==1||!Number.isSafeInteger(value.epoch)||value.epoch<1||
     typeof value.active!=="boolean")throw err();
  return value;
}
function nextEpoch(marker){
  if(marker.epoch===Number.MAX_SAFE_INTEGER)throw err();
  return marker.epoch+1;
}
async function snapshot(tx){
  const marker=parseEpoch(await tx.get(EPOCH)), record=await tx.get(RECORD);
  if(marker.active){
    if(!shape(record,"ct,epoch,iv,v")||record.v!==1||record.epoch!==marker.epoch)throw err();
  }else if(record!==undefined)throw err();
  return {marker,record};
}
async function open(record,key,account){
  const iv=decode(record.iv,/^[A-Za-z0-9_-]{16}$/u);
  const bytes=decode(record.ct,/^[A-Za-z0-9_-]{43,363}$/u);
  const plain=await crypto.subtle.decrypt({name:"AES-GCM",iv,additionalData:aad(account,record.epoch),tagLength:128},key,bytes);
  const token=decoder.decode(plain);
  if(!tokenOk(token))throw err();
  return token;
}
async function seal(token,key,account,epoch){
  const iv=crypto.getRandomValues(new Uint8Array(12));
  const result=await crypto.subtle.encrypt({name:"AES-GCM",iv,additionalData:aad(account,epoch),tagLength:128},key,encoder.encode(token));
  return {v:1,epoch,iv:b64(iv),ct:b64(new Uint8Array(result))};
}
async function guarded(fn){
  try{return await fn();}catch(error){if(error instanceof EpochConflict)throw error;throw err();}
}
// Read the revocation/generation barrier within the same caller-owned
// transaction used to accept metadata; compare with the epoch from the read
// before committing any provider response. This helper never opens a nested tx.
export async function listenBrainzSteVaultEpoch(tx,env,scope){
  return guarded(async()=>{
    checkScope(env,scope);
    const {marker}=await snapshot(tx);
    return marker.active?marker.epoch:null;
  });
}
export async function listenBrainzSteVaultStatus(storage,env,scope){
  return guarded(async()=>{
    const account=checkScope(env,scope),key=await symmetricKey(env);
    return storage.transaction(async tx=>{
      const {marker,record}=await snapshot(tx);
      if(marker.active)await open(record,key,account);
      return {stored:marker.active,epoch:marker.epoch};
    });
  });
}
export async function setListenBrainzSteToken(storage,env,scope){
  return guarded(async()=>{
    const account=checkScope(env,scope),{token,expectedEpoch}=scope;
    if(!tokenOk(token)||expectedEpoch!==undefined&&(!Number.isSafeInteger(expectedEpoch)||expectedEpoch<0))throw err();
    const key=await symmetricKey(env);
    return storage.transaction(async tx=>{
      const {marker}=await snapshot(tx);
      if(expectedEpoch!==undefined&&marker.epoch!==expectedEpoch)throw new EpochConflict();
      const epoch=nextEpoch(marker);
      await tx.put(RECORD,await seal(token,key,account,epoch));
      await tx.put(EPOCH,{v:1,epoch,active:true});
      return {epoch};
    });
  });
}
export async function readListenBrainzSteToken(storage,env,scope){
  return guarded(async()=>{
    const account=checkScope(env,scope),key=await symmetricKey(env);
    return storage.transaction(async tx=>{
      const {marker,record}=await snapshot(tx);
      return marker.active?{token:await open(record,key,account),epoch:marker.epoch}:null;
    });
  });
}
export async function revokeListenBrainzSteToken(storage,env,scope){
  return guarded(async()=>{
    checkScope(env,scope);
    return storage.transaction(async tx=>{
      // No decryption is required to remove corrupted or no longer readable
      // ciphertext, but retain the trustworthy monotonic generation marker.
      const epoch=nextEpoch(parseEpoch(await tx.get(EPOCH)));
      await tx.delete(RECORD);
      await tx.put(EPOCH,{v:1,epoch,active:false});
      return {epoch};
    });
  });
}