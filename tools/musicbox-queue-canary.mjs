import {spawnSync} from 'node:child_process';
import assert from 'node:assert/strict';
import {setTimeout as delay} from 'node:timers/promises';
import {smoke} from '../cloud/musicbox-sync/deploy-worker.mjs';
import {normalizeDeployment,WORKER} from './musicbox-canary-core.mjs';
const a='53ddc409-f810-41b4-b34c-21ea1a1379a6', b='7b32068f-9fbe-4eb7-8f57-bb02e866cdca';
const {CLOUDFLARE_API_TOKEN: token,CLOUDFLARE_ACCOUNT_ID: account,GITHUB_REPOSITORY_ID: repo,GITHUB_REF: ref}=process.env;
assert.ok(token&&/^[a-f0-9]{32}$/i.test(account??'')&&repo==='1383642474'&&ref==='refs/heads/main','Missing approved workflow scope');
const url='https://api.cloudflare.com/client/v4/accounts/'+account+'/workers/scripts/'+WORKER+'/deployments';
async function status(){
 const r=await fetch(url,{headers:{authorization:'Bearer '+token},redirect:'error',signal:AbortSignal.timeout(8000)});
 assert.ok(r.ok,'Deployment status failure');
 const data=await r.json();assert.equal(data.success,true);
 return normalizeDeployment(data.result?.deployments?.[0]);
}
const baseline=x=>x.versions.length===1&&x.versions[0].id===a&&x.versions[0].pct===100;
const s=await status();
if(!baseline(s)){
 assert.ok(s.versions.length===2&&s.versions.some(x=>x.id===a&&x.pct===100)&&s.versions.some(x=>x.id===b&&x.pct===0),'Unknown rollout, left intact');
 const env={...process.env,CI:'true',WRANGLER_SEND_METRICS:'false'};
 delete env.PUSH_VAPID_PRIVATE_JWK;
 const r=spawnSync('npx',['--yes','wrangler@4.171.0','rollback',a,'--name',WORKER,'--message','Restore stable queue after 0% diagnostic'],{cwd:'cloud/musicbox-sync',env,encoding:'utf8',timeout:85000});
 if(r.status!==0){console.log(JSON.stringify({phase:'rollback-failed',codes:[...new Set((r.stderr??'').match(/\[code: \d{3,8}\]/g)??[])]}));throw Error('Rollback did not report success');}
 let ok=false;
 for(let i=0;i<8;i++){if(baseline(await status())){ok=true;break;}await delay(2000);}
 assert.ok(ok,'Return to one version not confirmed');
}
await smoke(fetch,{requirePush:true,requireRecap:true});
console.log(JSON.stringify({phase:'baseline-restored',version:a,trafficPercent:100,otherVersions:0}));
