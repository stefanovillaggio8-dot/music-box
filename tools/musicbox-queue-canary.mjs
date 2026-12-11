
import {spawnSync} from 'node:child_process';
import {randomBytes} from 'node:crypto';
import {cp,mkdtemp,readFile,writeFile,rm} from 'node:fs/promises';
import {join,resolve} from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';
import {uploadedVersion,smoke} from '../cloud/musicbox-sync/deploy-worker.mjs';
import {recapProductionSmoke} from '../cloud/musicbox-sync/recap-production-smoke.mjs';
import {BASE,PAGES,WORKER,normalizeDeployment,inspectAtZero,retryVersionCheck} from './musicbox-canary-core.mjs';

const expectedOld='6858b398-c4a2-48a6-86bf-dd0c37230cf7';
const {CLOUDFLARE_API_TOKEN:token,CLOUDFLARE_ACCOUNT_ID:account,GITHUB_REPOSITORY_ID:repo,GITHUB_REF:ref,RUNNER_TEMP:temp,PUSH_VAPID_PRIVATE_JWK:push}=process.env;
const fail=code=>Object.assign(new Error(code),{safe:true});
if(repo!=='1383642474'||ref!=='refs/heads/main'||!/^[a-f0-9]{32}$/i.test(account??'')||!token||!push||!temp)throw fail('missing-scoped-ci');
const out=join(temp,'musicbox-zero-percent-report.jsonl');
const timeline=[];
const emit=x=>{timeline.push(x);console.log(JSON.stringify(x));};
const folder=await mkdtemp(join(temp,'mb-exact-queue-diag-'));
const cwd=join(folder,'worker');
const secretPath=join(folder,'secrets.json');
const uploadLog=join(folder,'upload.jsonl');
const recapToken=randomBytes(32).toString('hex');
function exact(s,a,b){
 if(s.indexOf(a)<0||s.indexOf(a)!==s.lastIndexOf(a))throw fail('unexpected-worker-source');
 return s.replace(a,()=>b);
}
async function prepare(){
 await cp(resolve('cloud/musicbox-sync'),cwd,{recursive:true});
 const manifest=join(cwd,'wrangler.toml');
 const config=await readFile(manifest,'utf8');
 for(const flag of ['LICENSED_CLOUD_CRON_GATE_V1','LICENSED_CLOUD_CRON_LAUNCHER_V1']){
  if(!config.includes(flag+' = "disabled"'))throw fail('cron-not-passive');
 }
 for(const key of ['INDEPENDENT_TRACK_LINK_V1','INDEPENDENT_TRACK_AUTOSTART_V1','INDEPENDENT_TRACK_FOLLOW_V1','LICENSED_CLOUD_OIDC_SCHEDULE_V1']){
  if(!config.includes(key+' = "enabled"'))throw fail('public-single-track-gate-missing');
 }
 if(!config.includes('INDEPENDENT_TRACK_AUTOSTART_PROFILES = "Ste"'))throw fail('public-autostart-not-scoped');
 for(const key of ['NATIVE_PUBLISHER_FENCE_V1','LICENSED_CLOUD_OIDC_V1'])if(!config.includes(key+' = "enabled"'))throw fail('missing-scoped-cloud-config');
 if(!config.includes('LICENSED_CLOUD_GITHUB_PROFILE = "Ste"')||!config.includes('INDEPENDENT_TRACK_PROFILES = "Ste"'))throw fail('scope-mismatch');
 if(!config.includes('LICENSED_CLOUD_BATCH_RUNNERS = ""')||config.includes('[version_metadata]'))throw fail('unexpected-passive-config');
 await writeFile(manifest,config+'\n[version_metadata]\nbinding = "MB_AUDIT_VERSION"\n');
 const entry=join(cwd,'worker-entry.mjs');
 const edge=exact(await readFile(entry,'utf8'),'export default worker;',[
  'export default {async fetch(req,env,ctx){',
  '  const reply=await worker.fetch(req,env,ctx);',
  '  const headers=new Headers(reply.headers);',
  '  if(env.MB_AUDIT_VERSION?.id)headers.set("X-MB-Audit-Edge",env.MB_AUDIT_VERSION.id);',
  '  if(new URL(req.url).pathname==="/health")headers.set("X-MB-Cron-Gate",env.LICENSED_CLOUD_CRON_GATE_V1==="disabled"&&env.LICENSED_CLOUD_CRON_LAUNCHER_V1==="disabled"?"passive":"unexpected");',
  '  return new Response(reply.body,{status:reply.status,headers});',
  '}};'
 ].join('\n'));
 await writeFile(entry,edge);
 const file=join(cwd,'worker.mjs');
 let src=await readFile(file,'utf8');
 src=exact(src,'const scope=profile+":"+await hash(env.RECAP_PROBE_TOKEN);','command.mbDeploySynthetic=true;\n    const hop=req.headers.get("X-MB-Audit-Phase")||"";\n    const lane=/^(?:cutover|zero)-(?:[0-9]|1[0-7])$/.test(hop)?hop:"zero";\n    const scope=profile+":"+await hash(env.RECAP_PROBE_TOKEN+":"+lane);');
 src=exact(src,'    return result.data?json(result.data):error(result.message,result.status);\n  }\n  async testPush',[
  '    const reply=result.data?json(result.data):error(result.message,result.status);',
  '    if(b.mbDeploySynthetic===true&&b.action===EVENTS_ACTION&&this.env.MB_AUDIT_VERSION?.id)',
  '      reply.headers.set("X-MB-Audit-DO",this.env.MB_AUDIT_VERSION.id);',
  '    return reply;',
  '  }',
  '  async testPush'
 ].join('\n'));
 await writeFile(file,src);
 await writeFile(secretPath,JSON.stringify({MUSICBOX_PUSH_ENABLED:'true',PUSH_VAPID_PRIVATE_JWK:push,PUSH_VAPID_SUBJECT:PAGES+'/music-box/',RECAP_PROBE_TOKEN:recapToken,RECAP_PROBE_UNTIL:String(Date.now()+18*60*1000)}),{mode:0o600,flag:'wx'});
}
function wrangler(mode,args){
 const env={...process.env,CI:'true',WRANGLER_SEND_METRICS:'false'};
 delete env.PUSH_VAPID_PRIVATE_JWK;delete env.WRANGLER_OUTPUT_FILE_PATH;
 if(mode==='upload')env.WRANGLER_OUTPUT_FILE_PATH=uploadLog;
 const r=spawnSync('npx',['--yes','wrangler@4.171.0',...args],{cwd,env,encoding:'utf8',timeout:85000,maxBuffer:900000});
 if(r.status!==0){
  const codes=[...new Set((r.stderr??'').match(/\[code: \d{3,8}\]/g)??[])].slice(0,5);
  emit({phase:'wrangler-failed',mode,status:r.status,codes});
  throw fail('wrangler-'+mode);
 }
}
async function status(){
 const u='https://api.cloudflare.com/client/v4/accounts/'+account+'/workers/scripts/'+WORKER+'/deployments';
 const r=await fetch(u,{method:'GET',headers:{authorization:'Bearer '+token},redirect:'error',signal:AbortSignal.timeout(8000)});
 if(!r.ok)throw fail('deployment-status-http-'+r.status);
 const b=await r.json();
 if(b.success!==true)throw fail('deployment-status-response');
 return normalizeDeployment(b.result?.deployments?.[0]);
}
function timed(mode,expected,phase,attempt=0){
 return async(url,opt={})=>{
  if(new URL(url).origin!==BASE)throw fail('unexpected-diagnostic-host');
  const headers=new Headers(opt.headers);
  if(expected&&mode==='override')headers.set('Cloudflare-Workers-Version-Overrides',WORKER+'="'+expected+'"');
  if((mode==='promoted'||mode==='override')&&phase==='recap')headers.set('X-MB-Audit-Phase',(mode==='promoted'?'cutover-':'zero-')+attempt);
  const t=Date.now();
  let r;
  try {r=await fetch(url,{...opt,headers});}
  catch(e){emit({phase,mode,outcome:e?.name==='TimeoutError'?'timeout':'transport',ms:Date.now()-t});throw fail(phase+'-transport');}
  const edge=r.headers.get('x-mb-audit-edge'),object=r.headers.get('x-mb-audit-do');
  const raw={phase,mode,route:new URL(url).pathname,status:r.status,edge:edge===expected&&!!expected?'candidate':edge?'other':'unmarked',object:object===expected&&!!expected?'candidate':object?'other':'unmarked',ms:Date.now()-t};
  if(raw.route==='/health'){
   raw.cronGate=r.headers.get('x-mb-cron-gate');
   try{const h=await r.clone().json();raw.boot=h.scopedRunnerContract==='musicbox-lease-upload-v1';raw.push=h.push===true;raw.recap=h.recapEventsEnabled===true&&h.recapCredentialIsolation===true;raw.cloud=!!(h.licensedCloudOidc||h.licensedCloudBatch);}catch{}
  } else if(phase==='recap') {
   try{const b=JSON.parse(opt.body);raw.op=b.operation==='delete'?'cleanup':'sync';}catch{}
  }
  emit(raw);
  if((expected&&edge!==expected)||(!expected&&edge)){
   await r.body?.cancel().catch(()=>{});
   throw fail(mode+'-edge-version-mismatch');
  }
  if(raw.route==='/health'&&mode!=='baseline'&&raw.cronGate!=='passive')throw fail('cron-passive-health-mismatch');
  if(raw.route==='/health'&&(raw.boot!==true||raw.push!==true||raw.recap!==true||raw.cloud!==true)){
   await r.body?.cancel().catch(()=>{});
   throw fail(mode+'-health-contract');
  }
  return r;
 };
}
try{
 await prepare();
 const active=()=>retryVersionCheck(()=>smoke(timed('baseline',expectedOld,'smoke'),{requirePush:true,requireRecap:true}),{allowed:['baseline-edge-version-mismatch'],attempts:8});
 await inspectAtZero({expectedOld,status,upload:async()=>{
  wrangler('upload',['versions','upload','--name',WORKER,'--keep-vars','--strict','--secrets-file',secretPath,'--message','Passive queue, 0% diagnostic']);
  return uploadedVersion(await readFile(uploadLog,'utf8'));
 },split:(old,candidate)=>wrangler('split',['versions','deploy',old+'@100%',candidate+'@0%','--name',WORKER,'--message','Queue probe: original at 100%, candidate at 0%','-y']),
 restore:old=>wrangler('restore',['rollback',old,'--name',WORKER,'--message','Rollback passive queue after failed release checks']),
 promote:candidate=>wrangler('promote',['versions','deploy',candidate+'@100%','--name',WORKER,'--message','Passive Cron entrypoint; launcher remains disabled','-y']),
 probeActive:active,
 probeCanary:async candidate=>{
  await retryVersionCheck(async attempt=>{
   await smoke(timed('override',candidate,'smoke'),{requirePush:true,requireRecap:true});
   const from=timeline.length;
   await recapProductionSmoke(BASE,PAGES,recapToken,timed('override',candidate,'recap',attempt));
   const calls=timeline.slice(from).filter(x=>x.phase==='recap');
   emit({phase:'candidate-recap-result',attempt,calls:calls.length,candidateDO:calls.filter(x=>x.object==='candidate').length});
  },{allowed:['override-edge-version-mismatch'],attempts:12});
 },
 probeLive:async candidate=>{
  await retryVersionCheck(async attempt=>{
   await smoke(timed('promoted',candidate,'smoke'),{requirePush:true,requireRecap:true});
   const from=timeline.length;
   await recapProductionSmoke(BASE,PAGES,recapToken,timed('promoted',candidate,'recap',attempt));
   const seen=timeline.slice(from).filter(x=>x.phase==='recap');
   const exactDO=seen.length>0&&seen.every(x=>x.object==='candidate');
   emit({phase:'promoted-recap-result',attempt,calls:seen.length,candidateDO:seen.filter(x=>x.object==='candidate').length});
   if(!exactDO)throw fail('promoted-durable-object-version-not-confirmed');
  },{allowed:['promoted-edge-version-mismatch','promoted-durable-object-version-not-confirmed']});
 },
 report:emit});
}catch(e){
 emit({phase:'diagnostic-stop',code:e?.safe===true?e.message:'stock-smoke-or-probe-rejected'});
 process.exitCode=1;
}finally{
 await writeFile(out,timeline.map(x=>JSON.stringify(x)).join('\n')+'\n',{mode:0o600});
 await rm(folder,{recursive:true,force:true});
}
