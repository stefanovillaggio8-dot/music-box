import {pathToFileURL} from "node:url";
const expected="f5d13160-6f12-4b25-b9c9-27c8db665d2e";
const uuid=/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;
export async function inspect({account,token,cronToken,fetcher=fetch}){
  if(!/^[a-f0-9]{32}$/i.test(account||"")||!token||!cronToken||token===cronToken)throw Error("protected_credentials_unavailable");
  const home="https://api.cloudflare.com/client/v4/accounts/"+account+"/workers/";
  const paths=["workers/musicbox-sync/versions/latest","scripts/musicbox-sync/deployments","scripts/musicbox-cloud-cron/schedules","scripts/musicbox-cloud-cron/deployments","workers/musicbox-sync"];
  async function get(path,credential){
    let r;
    try{r=await fetcher(home+path,{method:"GET",redirect:"error",signal:AbortSignal.timeout(8000),
      headers:{authorization:"Bearer "+credential,accept:"application/json"}});}
    catch{return {status:0,codes:[]};}
    let body;
    try{body=await r.json();}catch{return {status:r.status,codes:[]};}
    return {status:r.status,codes:Array.isArray(body?.errors)?body.errors.map(e=>e?.code).filter(Number.isInteger):[],
      data:r.ok&&body?.success===true?body.result:undefined};
  }
  const [fresh,deploy,cron,launcher,queueSettings]=await Promise.all(paths.map((path,index)=>get(path,(index===2||index===3)?cronToken:token)));
  const active=deploy.data?.deployments?.[0], singleton=Array.isArray(active?.versions)&&active.versions.length===1&&active.versions[0].percentage===100;
  const activeId=singleton&&uuid.test(active.versions[0].version_id)?active.versions[0].version_id:null;
  const latestId=uuid.test(fresh.data?.id||"")?fresh.data.id:null;
  const scheduleList=Array.isArray(cron.data)?cron.data:cron.data?.schedules;
  const cronExpressions=Array.isArray(scheduleList)?scheduleList.map(x=>typeof x?.cron==="string"?x.cron.trim().replace(/\s+/g," "):""):[];
  const cronPreserved=cronExpressions.length===1&&cronExpressions[0]==="2-59/10 * * * *";
  const launch=launcher.data?.deployments?.[0]?.versions;
  const launcherPinned=Array.isArray(launch)&&launch.length===1&&launch[0].percentage===100&&
    launcher.data?.deployments?.[0]?.id==="63169cf6-e923-4d6a-ab2f-77ed7c8cce9a"&&
    launch[0].version_id==="665d6e2a-dde8-47ad-bd2a-bb738004e4ac";

  return {latestStatus:fresh.status,deploymentsStatus:deploy.status,schedulesStatus:cron.status,
    latestCodes:fresh.codes,deploymentsCodes:deploy.codes,schedulesCodes:cron.codes,
    oneHundredPercent:Boolean(singleton),latestEqualsActive:Boolean(activeId&&activeId===latestId),
    pinnedBaselineActive:activeId===expected&&active?.id==="3b7377fc-2fe1-4e1d-ae49-69f310a88fa9",cronKnownPresent:cronPreserved,cronExpressions,launcherPinned,launcherStatus:launcher.status,queueSettingsStatus:queueSettings.status,stableWorkersDev:typeof queueSettings.data?.subdomain?.enabled==="boolean"?queueSettings.data.subdomain.enabled:null,versionPreviewsDisabled:queueSettings.data?.subdomain?.previews_enabled===false};
}
if(process.argv[1]&&pathToFileURL(process.argv[1]).href===import.meta.url){
  try{
    const out=await inspect({account:process.env.CLOUDFLARE_ACCOUNT_ID,token:process.env.CLOUDFLARE_API_TOKEN,cronToken:process.env.CLOUDFLARE_CRON_READ_TOKEN});
    console.log(JSON.stringify(out));
    if(!out.latestEqualsActive||!out.pinnedBaselineActive||!out.cronKnownPresent||!out.launcherPinned)process.exitCode=1;
  }catch(e){console.error(e.message==="protected_credentials_unavailable"?e.message:"preflight_incomplete");process.exitCode=1;}
}
