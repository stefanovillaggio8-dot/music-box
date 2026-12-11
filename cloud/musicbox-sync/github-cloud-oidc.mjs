const issuer="https://token.actions.githubusercontent.com";
const owner="stefanovillaggio8-dot", ownerId="329139919", repositoryId="1383642474", ref="refs/heads/main";
const repo=owner+"/music-box";
export const OIDC=Object.freeze({
  issuer, keys:issuer+"/.well-known/jwks", audience:"musicbox-licensed-cloud-v1",
  environment:"musicbox-licensed-cloud", subject:"repo:"+owner+"@"+ownerId+"/music-box@"+repositoryId+":environment:musicbox-licensed-cloud", workflow:repo+"/.github/workflows/musicbox-licensed-cloud.yml@"+ref
});
const githubId=/^[1-9]\d{0,19}$/;
const sha=/^[a-f0-9]{40}$/;
const profileName=/^[\p{L}\p{N}][\p{L}\p{N} _.-]{0,39}$/u;
const kidName=/^[A-Za-z0-9_.-]{1,90}$/;
const launcherRepo=owner+"/musicbox-cloud-launcher";
const launcherWorkflow=launcherRepo+"/.github/workflows/convert-one.yml@"+ref;
export function isolatedLauncherIdentity(env){
  if(env?.LICENSED_CLOUD_CRON_LAUNCHER_V1!=="enabled"||env?.LICENSED_CLOUD_CRON_GATE_V1!=="enabled")return undefined;
  const cfg={repositoryId:env.LICENSED_CLOUD_CRON_REPO_ID,actorId:env.LICENSED_CLOUD_CRON_ACTOR_ID,
    workflowSha:env.LICENSED_CLOUD_CRON_WORKFLOW_SHA};
  return validLauncher(cfg)?cfg:undefined;
}
function validLauncher(cfg){
  return cfg&&githubId.test(cfg.repositoryId||"")&&!["1383642474","1408830062"].includes(cfg.repositoryId)&&
    githubId.test(cfg.actorId||"")&&cfg.actorId!==ownerId&&sha.test(cfg.workflowSha||"");
}
const decoder=new TextDecoder("utf-8",{fatal:true});
let cached=null;
function bytes(s){
  if(typeof s!=="string"||!s.length||!/^[A-Za-z0-9_-]+$/.test(s)||s.length%4===1)throw Error("Invalid encoding");
  const raw=atob(s.replaceAll("-","+").replaceAll("_","/")+"=".repeat((4-s.length%4)%4));
  return Uint8Array.from(raw,c=>c.charCodeAt(0));
}
export function cloudOidcProfile(env,profiles){
  try{
    const p=env?.LICENSED_CLOUD_GITHUB_PROFILE;
    const k=env?.BOOT_GRANT_KEY;
    return env?.BOOT_GRANTS_ENABLED==="true"&&env?.LICENSED_CLOUD_OIDC_V1==="enabled"&&env?.INDEPENDENT_TRACK_PROFILES===p&&profileName.test(p||"")&&
      !!profiles&&Object.hasOwn(profiles,p)&&typeof profiles[p]==="string"&&profiles[p].length>0&&
      typeof k==="string"&&k.length===43&&bytes(k).length===32?p:"";
  }catch{return "";}
}
async function loadKeys(fetchImpl){
  const res=await fetchImpl(OIDC.keys,{redirect:"manual",cache:"no-store",signal:AbortSignal.timeout(4500)});
  if(!res.ok||!res.body)throw Error("OIDC key service unavailable");
  const reader=res.body.getReader(), d=new TextDecoder(), max=20000;
  let got=0,out="";
  try{
    for(;;){
      const step=await reader.read();
      if(step.done)break;
      if((got+=step.value.byteLength)>max){await reader.cancel();throw Error("Oversized OIDC keys");}
      out+=d.decode(step.value,{stream:true});
    }
    out+=d.decode();
  }finally{reader.releaseLock();}
  const doc=JSON.parse(out);
  if(!Array.isArray(doc.keys)||!doc.keys.length||doc.keys.length>16)throw Error("Invalid key set");
  const result=new Map();
  for(const entry of doc.keys){
    if(entry?.kty!=="RSA"||!kidName.test(entry.kid||"")||entry.use&&entry.use!=="sig"||
      entry.alg&&entry.alg!=="RS256"||result.has(entry.kid)||typeof entry.n!=="string"||
      entry.n.length<340||entry.n.length>690||entry.e!=="AQAB")continue;
    const key=await crypto.subtle.importKey("jwk",{kty:"RSA",n:entry.n,e:entry.e,alg:"RS256",ext:true},
      {name:"RSASSA-PKCS1-v1_5",hash:"SHA-256"},false,["verify"]);
    result.set(entry.kid,key);
  }
  return result;
}
async function trustedKeys(fetchImpl){
  if(cached?.fetchImpl===fetchImpl&&cached.until>Date.now())return cached.promise;
  const entry={fetchImpl,until:Date.now()+5*60000,promise:null};
  entry.promise=loadKeys(fetchImpl).catch(e=>{if(cached===entry)cached=null;throw e;});
  cached=entry;return entry.promise;
}
export async function verifyCloudRun(token,{now=Math.floor(Date.now()/1000),fetchImpl=fetch,allowScheduled=false,launcher}={}){
  try{
    if(typeof token!=="string"||token.length>9000)return null;
    const parts=token.split(".");
    if(parts.length!==3)return null;
    const [header,body,mac]=parts;
    const h=JSON.parse(decoder.decode(bytes(header))),c=JSON.parse(decoder.decode(bytes(body)));
    if(h.alg!=="RS256"||!kidName.test(h.kid||"")||c.iss!==issuer||c.aud!==OIDC.audience||
       c.repository_owner!==owner||c.repository_owner_id!==ownerId||c.ref!==ref||c.ref_type!=="branch"||
       !sha.test(c.sha||"")||c.workflow_sha!==c.sha||
       c.repository_visibility!=="public"||c.runner_environment!=="github-hosted"||
       c.environment!==OIDC.environment||
       !githubId.test(c.run_id||"")||!githubId.test(c.run_attempt||"")||
       ![c.iat,c.nbf,c.exp].every(Number.isSafeInteger)||c.iat>now+10||c.nbf>now+10||
       c.exp<=now||c.exp<=c.iat||c.exp-c.iat>600||c.nbf>c.exp)return null;
    const original=c.repository===repo&&c.repository_id===repositoryId&&c.workflow_ref===OIDC.workflow&&
       (!c.job_workflow_ref||c.job_workflow_ref===OIDC.workflow)&&c.sub===OIDC.subject&&
       (c.event_name==="workflow_dispatch"||(allowScheduled===true&&c.event_name==="schedule"));
    const isolated=validLauncher(launcher)&&c.repository===launcherRepo&&c.repository_id===launcher.repositoryId&&
       c.actor_id===launcher.actorId&&c.workflow_ref===launcherWorkflow&&
       (!c.job_workflow_ref||c.job_workflow_ref===launcherWorkflow)&&c.workflow_sha===launcher.workflowSha&&
       c.event_name==="workflow_dispatch"&&
       c.sub==="repo:"+owner+"@"+ownerId+"/musicbox-cloud-launcher@"+launcher.repositoryId+":environment:"+OIDC.environment;
    if(!original&&!isolated)return null;
    const key=(await trustedKeys(fetchImpl)).get(h.kid);
    if(!key||!await crypto.subtle.verify("RSASSA-PKCS1-v1_5",key,bytes(mac),new TextEncoder().encode(header+"."+body)))
      return null;
    return {runId:c.run_id,attempt:c.run_attempt,until:c.exp*1000,launcher:!!isolated};
  }catch{return null;}
}
