const encoder=new TextEncoder();
export const BOOT_GRANT_CONTRACT="musicbox-lease-upload-v1";
const ISSUER="musicbox-sync";
const AUDIENCE="musicbox-dal-telefono";
const MAX_AGE_SECONDS=120;
const profilePattern=/^[\p{L}\p{N}][\p{L}\p{N} _.-]{0,39}$/u;
const uuid=/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
const hex40=/^[a-f0-9]{40}$/;
const hex64=/^[a-f0-9]{64}$/;
function b64url(bytes) {
  return btoa(String.fromCharCode(...bytes)).replace(/=/g,"").replace(/\+/g,"-").replace(/\//g,"_");
}
function decodeKey(value) {
  if(typeof value!=="string"||!/^[A-Za-z0-9_-]{43}$/.test(value))return null;
  try {
    const bytes=Uint8Array.from(atob(value.replace(/-/g,"+").replace(/_/g,"/")+"="),c=>c.charCodeAt(0));
    return bytes.length===32&&b64url(bytes)===value?bytes:null;
  }catch{return null;}
}
async function sha256(value) {
  return [...new Uint8Array(await crypto.subtle.digest("SHA-256",encoder.encode(value)))].map(n=>n.toString(16).padStart(2,"0")).join("");
}
// Key material and per-PC credentials are provisioned independently.
export function readBootRunners(env,profiles) {
  if(env?.BOOT_GRANTS_ENABLED!=="true"||!decodeKey(env.BOOT_GRANT_KEY)||
    typeof env.BOOT_RUNNERS!=="string"||env.BOOT_RUNNERS.length>12000||
    !profiles||typeof profiles!=="object"||Array.isArray(profiles))return null;
  try {
    const raw=JSON.parse(env.BOOT_RUNNERS);
    if(!raw||typeof raw!=="object"||Array.isArray(raw))return null;
    const entries=Object.entries(raw);
    if(!entries.length||entries.length>12)return null;
    const found=new Set([env.RUNNER_TOKEN,...Object.values(profiles)]);
    if(found.has(env.BOOT_GRANT_KEY))return null;
    found.add(env.BOOT_GRANT_KEY);
    for(const [id,entry] of entries){
      if(!/^[a-z0-9][a-z0-9-]{0,39}$/.test(id)||!entry||Object.keys(entry).length!==2||
        !decodeKey(entry.token)||found.has(entry.token)||
        !Array.isArray(entry.profiles)||!entry.profiles.length||
        new Set(entry.profiles).size!==entry.profiles.length||
        !entry.profiles.every(name=>typeof name==="string"&&profilePattern.test(name)&&Object.hasOwn(profiles,name)))return null;
      found.add(entry.token);
    }
    return raw;
  }catch{return null;}
}
function denied(status=409) {
  return {ok:false,status};
}
function validBinding(b) {
  return typeof b?.job==="string"&&hex40.test(b.job)&&
    (b.phase==="stage"||b.phase==="finish")&&Number.isInteger(b.position)&&b.position>=0&&b.position<=2200&&
    typeof b.sha256==="string"&&hex64.test(b.sha256)&&
    typeof b.name==="string"&&b.name.length>0&&b.name.length<=140&&b.name.trim()===b.name&&
    !/[\x00-\x1f\x7f/\\]/.test(b.name)&&
    (b.phase==="finish"?typeof b.ticketDigest==="string"&&hex64.test(b.ticketDigest):b.ticketDigest===undefined);
}
function jobAllows(b,{profile,row,plan,positionPending,fence,verifiedWindowsAllowed},now) {
  if(typeof profile!=="string"||!profilePattern.test(profile)||row?.id!==b.job||
     row.state!=="active"||row.phase!=="publish"||typeof row.lease!=="string"||!uuid.test(row.lease)||
     !Number.isSafeInteger(row.until)||row.until<=now)return false;
  if(row.kind==="audio")return b.position===0;
  return row.kind==="manual-batch"&&row.planId===b.job&&plan?.id===row.planId&&
    (plan.origin==="manual"||plan.origin==="spotify-embed"&&row.batchOrigin==="spotify-embed"||
      plan.origin==="spotify-verified"&&row.batchOrigin==="spotify-verified"&&verifiedWindowsAllowed===true&&
      plan.verifiedWindowsBatch===true&&typeof plan.verifiedRevision==="string"&&hex64.test(plan.verifiedRevision)&&
      row.verifiedRevision===plan.verifiedRevision&&row.nativeFence===true&&!!fence)&&plan.state==="ready"&&Number.isInteger(plan.total)&&
    b.position>=1&&b.position<=plan.total&&positionPending===true;
}
/** Call only after runner authentication in the named profile's durable transaction.
 * context is server-owned; never pass request JSON as context. */
export async function issueBootGrant(env,request,context,now=Date.now()) {
  const keyBytes=env?.BOOT_GRANTS_ENABLED==="true"&&decodeKey(env.BOOT_GRANT_KEY);
  if(!keyBytes)return denied(503);
  const values={job:request?.id,phase:request?.phase,position:request?.position,
    sha256:request?.sha256,name:request?.name,ticketDigest:request?.ticketDigest};
  if(!validBinding(values)||typeof request.lease!=="string"||!uuid.test(request.lease))return denied(400);
  if(!jobAllows(values,context,now)||request.lease!==context.row.lease)return denied();
  const iat=Math.floor(now/1000);
  const exp=Math.min(iat+MAX_AGE_SECONDS,Math.floor(context.row.until/1000));
  if(exp<=iat)return denied();
  const {job,phase,position,sha256:contentDigest,name,ticketDigest}=values;
  const claims={v:1,iss:ISSUER,aud:AUDIENCE,iat,exp,jti:crypto.randomUUID(),
    sub:context.profile,job,leaseHash:await sha256(request.lease),phase,position,sha256:contentDigest,name,
    ...(phase==="finish"?{ticketDigest}:{}),...(context.fence?{fence:context.fence}:{})};
  const key=await crypto.subtle.importKey("raw",keyBytes,{name:"HMAC",hash:"SHA-256"},false,["sign"]);
  const body=b64url(encoder.encode(JSON.stringify({alg:"HS256",typ:"JWT"})))+"."+
    b64url(encoder.encode(JSON.stringify(claims)));
  const sig=await crypto.subtle.sign("HMAC",key,encoder.encode(body));
  return {ok:true,contract:BOOT_GRANT_CONTRACT,token:body+"."+b64url(new Uint8Array(sig)),expires:exp*1000};
}
/** A service-to-service endpoint must authenticate separately and the publisher must
 * verify the signature before supplying the claims. Never expose this to runners. */
export async function isCurrentBootGrant(env,claims,context,now=Date.now()) {
  if(env?.BOOT_GRANTS_ENABLED!=="true"||!decodeKey(env.BOOT_GRANT_KEY)||!validBinding(claims)||
    claims.v!==1||claims.iss!==ISSUER||claims.aud!==AUDIENCE||claims.sub!==context.profile||
    typeof claims.jti!=="string"||!uuid.test(claims.jti)||typeof claims.leaseHash!=="string"||!hex64.test(claims.leaseHash)||
    !Number.isSafeInteger(claims.iat)||!Number.isSafeInteger(claims.exp)||
    claims.iat>Math.floor(now/1000)||claims.exp*1000<=now||claims.exp-claims.iat>MAX_AGE_SECONDS||
    !jobAllows(claims,context,now)||context.row.until<claims.exp*1000)return false;
  if(context.fence){
    if(!claims.fence||claims.fence.revision!==context.fence.revision||
       claims.fence.generation!==context.fence.generation||claims.fence.leaseHash!==context.fence.leaseHash)return false;
  }else if(claims.fence!==undefined)return false;
  return claims.leaseHash===await sha256(context.row.lease);
}
