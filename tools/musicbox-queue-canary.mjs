// Protected workflow_dispatch only. This rollout never enqueues an import,
// activates Cron, exercises user data, or modifies a secret.
import {spawnSync} from 'node:child_process';
import {cp,mkdtemp,readFile,writeFile,rm} from 'node:fs/promises';
import {join,resolve} from 'node:path';
import {uploadedVersion} from '../cloud/musicbox-sync/deploy-worker.mjs';
import {BASE,WORKER,normalizeDeployment,inspectAtZero,retryVersionCheck} from './musicbox-canary-core.mjs';
const expectedOld='de7fe586-ffeb-4f58-8f11-dceb081e6af9';
const releaseTag='exact-oidc-recovery-off';
const c=process.env;
const fail=code=>Object.assign(new Error(code),{safe:true});
if(c.GITHUB_REPOSITORY_ID!=='1383642474'||c.GITHUB_REPOSITORY!=='stefanovillaggio8-dot/music-box'||
   c.GITHUB_REF!=='refs/heads/main'||c.GITHUB_EVENT_NAME!=='workflow_dispatch'||
   !/^[a-f0-9]{32}$/i.test(c.CLOUDFLARE_ACCOUNT_ID||'')||!c.CLOUDFLARE_API_TOKEN||!c.RUNNER_TEMP)
 throw fail('missing-protected-release-scope');
const temp=c.RUNNER_TEMP;
const folder=await mkdtemp(join(temp,'mb-single-release-'));
const cwd=join(folder,'musicbox-sync'),uploadLog=join(folder,'upload.jsonl'),out=join(temp,'musicbox-zero-percent-report.jsonl');
const timeline=[];
const report=x=>{timeline.push(x);console.log(JSON.stringify(x));};
async function prepare(){
 await cp(resolve('cloud/musicbox-sync'),cwd,{recursive:true});
 const configPath=join(cwd,'wrangler.toml');
 const manifest=await readFile(configPath,'utf8');
 if(!/^name\s*=\s*"musicbox-sync"$/m.test(manifest)||!/class_name = "SyncQueue"/.test(manifest)||
    !/service = "musicbox-dal-telefono"/.test(manifest)||!/^entrypoint = "PublisherProofGate"$/m.test(manifest)||
    /^\s*\[version_metadata\]|^\s*LICENSED_CLOUD_EXACT_RECOVERY_V1\s*=|^\s*LICENSED_CLOUD_EXACT_PILOT_V1\s*=/m.test(manifest))
  throw fail('unexpected-production-bindings-or-gates');
 for(const name of ['LICENSED_CLOUD_CRON_GATE_V1','LICENSED_CLOUD_CRON_LAUNCHER_V1']){
  if(!manifest.includes(name+' = "disabled"'))throw fail('cron-not-passive');
 }
 await writeFile(configPath,manifest+'\n[version_metadata]\nbinding = "MB_AUDIT_VERSION"\n');
 const entry=join(cwd,'worker-entry.mjs'),code=await readFile(entry,'utf8'),target='export default worker;';
 if(code.split(target).length!==2)throw fail('unexpected-worker-entrypoint');
 await writeFile(entry,code.replace(target,`export default {async fetch(req,env,ctx){
  const response=await worker.fetch(req,env,ctx);
  if(new URL(req.url).pathname!=="/health")return response;
  const headers=new Headers(response.headers);
  if(env.MB_AUDIT_VERSION?.id)headers.set("X-MB-Audit-Edge",env.MB_AUDIT_VERSION.id);
  const disabled=[env.LICENSED_CLOUD_CRON_GATE_V1,env.LICENSED_CLOUD_CRON_LAUNCHER_V1].every(v=>v==="disabled") &&
    env.LICENSED_CLOUD_EXACT_RECOVERY_V1!=="enabled" && env.LICENSED_CLOUD_EXACT_PILOT_V1!=="enabled";
  headers.set("X-MB-Cron-Gate",disabled?"passive":"configured");
  headers.set("X-MB-Release","${releaseTag}");
  return new Response(response.body,{status:response.status,headers});
 }};`));
}
function wrangler(mode,args){
 const env={...c,CI:'true',WRANGLER_SEND_METRICS:'false',CLOUDFLARE_LOAD_DEV_VARS_FROM_DOT_ENV:'false'};
 delete env.PUSH_VAPID_PRIVATE_JWK;delete env.WRANGLER_OUTPUT_FILE_PATH;
 if(mode==='upload')env.WRANGLER_OUTPUT_FILE_PATH=uploadLog;
 const r=spawnSync('npx',['--yes','wrangler@4.171.0',...args],{cwd,env,encoding:'utf8',timeout:85000,maxBuffer:900000});
 if(r.status!==0){
  const codes=[...new Set((r.stderr??'').match(/\[code: \d{3,8}\]/g)??[])].slice(0,5);
  report({phase:'wrangler-failed',mode,status:r.status,codes});throw fail('wrangler-'+mode);
 }
}
async function status(){
 const u='https://api.cloudflare.com/client/v4/accounts/'+c.CLOUDFLARE_ACCOUNT_ID+'/workers/scripts/'+WORKER+'/deployments';
 const r=await fetch(u,{method:'GET',headers:{authorization:'Bearer '+c.CLOUDFLARE_API_TOKEN},redirect:'error',signal:AbortSignal.timeout(8000)});
 if(!r.ok)throw fail('deployment-status-http-'+r.status);
 const b=await r.json();if(b.success!==true)throw fail('deployment-status-response');
 return normalizeDeployment(b.result?.deployments?.[0]);
}
async function verifyHealth(mode,version){
 const headers=mode==='at-zero'?{'Cloudflare-Workers-Version-Overrides':WORKER+'="'+version+'"'}:{};
 const r=await fetch(BASE+'/health',{headers,redirect:'error',signal:AbortSignal.timeout(8000),cache:'no-store'});
 const got=r.headers.get('x-mb-audit-edge'),gate=r.headers.get('x-mb-cron-gate'),feature=r.headers.get('x-mb-release');
 if(got!==version){await r.body?.cancel().catch(()=>{});throw fail('edge-not-propagated');}
 const b=await r.json().catch(()=>({}));
 const health={mode,phase:'health',status:r.status,gate,edge:got,contract:b.scopedRunnerContract,cloud:b.licensedCloudOidc,push:b.push,recap:b.recapCredentialIsolation};
 report(health);
 if(!r.ok||b.ok!==true||b.version!==1||b.scopedRunnerContract!=='musicbox-lease-upload-v1'||b.licensedCloudOidc!=='v1'||
    b.push!==true||b.recapCredentialIsolation!==true||gate!=='passive'||(mode!=='baseline'&&feature!==releaseTag))throw fail('passive-health-contract');
}
const health=(mode,id)=>retryVersionCheck(()=>verifyHealth(mode,id),{allowed:['edge-not-propagated'],attempts:12});
try{
 await prepare();
 await inspectAtZero({expectedOld,status,upload:async()=>{
  // Inherit existing bindings, including encrypted dashboard values. No secrets-file or secret write.
  wrangler('upload',['versions','upload','--name',WORKER,'--keep-vars','--strict','--message','Passive exact OIDC recovery; import disabled']);
  return uploadedVersion(await readFile(uploadLog,'utf8'));
 },split:(old,candidate)=>wrangler('split',['versions','deploy',old+'@100%',candidate+'@0%','--name',WORKER,'--message','Exact recovery 0% checkpoint','-y']),
 restore:old=>wrangler('restore',['rollback',old,'--name',WORKER,'--message','Automatic rollback: passive health check']),
 promote:candidate=>wrangler('promote',['versions','deploy',candidate+'@100%','--name',WORKER,'--message','Passive OIDC recovery; launcher off','-y']),
 probeActive:()=>health('baseline',expectedOld),probeCanary:candidate=>health('at-zero',candidate),probeLive:candidate=>health('promoted',candidate),report});
}catch(e){report({phase:'release-stop',code:e?.safe===true?e.message:'pipeline-rejected'});process.exitCode=1;}
finally{
 await writeFile(out,timeline.map(x=>JSON.stringify(x)).join('\n')+'\n',{mode:0o600});await rm(folder,{recursive:true,force:true});
}
