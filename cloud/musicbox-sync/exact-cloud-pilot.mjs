// Optional, explicitly scoped production test. General failover remains unchanged when off.
export const pilotReservationKey="v1:cloud-cron:exact";
export const exactPilotEnabled=env=>env?.LICENSED_CLOUD_EXACT_PILOT_V1==="enabled";
const idPattern=/^[a-f0-9]{40}$/;
const profilePattern=/^[\p{L}\p{N}][\p{L}\p{N} _.-]{0,39}$/u;
export function readExactPilot(env,profile,now){
  if(!exactPilotEnabled(env)||!profilePattern.test(profile||"")||!Number.isSafeInteger(now))return null;
  try{
    const raw=env.LICENSED_CLOUD_EXACT_PILOT;
    if(typeof raw!=="string"||raw.length>384)return null;
    const c=JSON.parse(raw);
    if(!c)return null;
    const keys=Object.keys(c).sort().join(",");
    const publicationReplay=keys==="from,id,previousFrom,previousUntil,profile,rejectedFrom,rejectedOwner,rejectedUntil,until";
    const renewal=publicationReplay||keys==="from,id,previousFrom,previousUntil,profile,until";
    if((!publicationReplay&&raw.length>300)||(!renewal&&keys!=="from,id,profile,until")||c.profile!==profile||
       typeof c.id!=="string"||!idPattern.test(c.id)||!Number.isSafeInteger(c.from)||!Number.isSafeInteger(c.until)||
       c.from<0||now<c.from||now>=c.until||c.until-c.from>30*60000)return null;
    if(renewal&&(!exactRecoveryEnabled(env)||!Number.isSafeInteger(c.previousFrom)||
       !Number.isSafeInteger(c.previousUntil)||c.previousFrom<0||c.previousUntil<=c.previousFrom||
       c.previousUntil>c.from||c.previousUntil-c.previousFrom>30*60000||
       c.from-c.previousUntil>24*60*60000))return null;
    if(publicationReplay&&(env.LICENSED_CLOUD_EXACT_PUBLICATION_RECOVERY_V1!=="enabled"||
       !Number.isSafeInteger(c.rejectedFrom)||!Number.isSafeInteger(c.rejectedUntil)||
       c.rejectedFrom<c.previousUntil||c.rejectedUntil<=c.rejectedFrom||c.rejectedUntil>c.from||
       c.rejectedUntil-c.rejectedFrom>30*60000||!ownerPattern.test(c.rejectedOwner||"")))return null;
    return c;
  }catch{return null;}
}
export function isFreshExactRow(pilot,row,now){
  return !!pilot&&row?.id===pilot.id&&row.planId===pilot.id&&row.kind==="manual-batch"&&row.state==="queued"&&
    row.attempts===0&&Number.isSafeInteger(row.at)&&row.at<=now&&row.nativeFence===true&&!row.batchOrigin;
}
export function pilotReservationOpen(last,pilot,now){
  return !!last&&!!pilot&&last.id===pilot.id&&last.from===pilot.from&&last.until===pilot.until&&
    Number.isSafeInteger(last.tick)&&last.tick%60000===0&&last.tick>=pilot.from&&
    Number.isSafeInteger(last.at)&&last.at>=last.tick&&last.at<=now&&now-last.at<5*60000&&pilot.until-now>=210000;
}

// Optional add-on for the isolated signed launcher. It never grants access
// itself or changes the default one-attempt diagnostic pilot.
export const exactRecoveryEnabled=env=>env?.LICENSED_CLOUD_EXACT_RECOVERY_V1==='enabled';
const ownerPattern=/^[a-f0-9]{64}$/;
const priorEpoch=(pilot,record)=>!!pilot&&!!record&&
  record.from===(pilot.previousFrom??pilot.from)&&record.until===(pilot.previousUntil??pilot.until);
export const originalExactReservation=(pilot,last,tick)=>!!last&&!!pilot&&last.id===pilot.id&&
  priorEpoch(pilot,last)&&last.generation===1&&Number.isSafeInteger(last.tick)&&last.tick<tick;
export const exactRecoveryEpoch=(pilot,row)=>!!pilot&&row?.id===pilot.id&&
  priorEpoch(pilot,row.exactRecovery)&&ownerPattern.test(row.exactRecovery.firstOwner||'');
export const isExactLauncher=principal=>principal?.id==='github-licensed-cloud'&&principal.oidc===true&&
  principal.launcher===true&&principal.launchAttempt==='1'&&ownerPattern.test(principal.owner||'');
export const isExactSecondLease=row=>row?.state==='active'&&row.kind==='manual-batch'&&row.id===row.planId&&
  row.nativeFence===true&&!row.batchOrigin&&row.attempts===2&&row.claimGeneration===2&&
  row.exactRecovery?.resumed===true&&ownerPattern.test(row.exactRecovery.firstOwner||'')&&
  isExactLauncher(row.bootRunner)&&row.bootRunner.owner!==row.exactRecovery.firstOwner;
export function exactClaimGeneration(pilot,row,now,recovery){
  if(pilot?.previousFrom===undefined&&isFreshExactRow(pilot,row,now)&&(!recovery||((row.claimGeneration??0)===0&&row.exactRecovery===undefined)))return 1;
  if(!recovery||!exactRecoveryEpoch(pilot,row)||row.planId!==row.id||row.kind!=='manual-batch'||
     row.nativeFence!==true||row.batchOrigin||row.attempts!==1||row.claimGeneration!==1)return 0;
  if(row.state==='queued'&&row.exactRecovery.retry===true&&Number.isSafeInteger(row.at)&&row.at<=now)return 2;
  if(pilot.previousFrom===undefined&&row.state==='active'&&Number.isSafeInteger(row.until)&&row.until<=now&&typeof row.lease==='string'&&
     isExactLauncher(row.bootRunner)&&row.bootRunner.owner===row.exactRecovery.firstOwner)return 2;
  return 0;
}

export const exactPublicationReplay=pilot=>typeof pilot?.rejectedOwner==="string";
export const exactPublicationRow=(pilot,row)=>exactPublicationReplay(pilot)&&exactRecoveryEpoch(pilot,row)&&
  row.planId===row.id&&row.kind==="manual-batch"&&row.nativeFence===true&&!row.batchOrigin&&
  row.state==="completed"&&row.phase==="publish"&&row.attempts===2&&row.claimGeneration===2&&
  row.exactRecovery.resumed===true&&row.exactRecovery.retry===true&&row.exactRecovery.firstOwner!==pilot.rejectedOwner&&
  !row.exactRecovery.publicationReplay&&!row.lease&&!row.bootRunner&&Number.isSafeInteger(row.finished)&&
  row.finished>=pilot.rejectedFrom&&row.finished<pilot.rejectedUntil;
export const exactPublicationReservation=(pilot,last,now,tick)=>last?.id===pilot.id&&(
  (last.generation===2&&last.from===pilot.rejectedFrom&&last.until===pilot.rejectedUntil&&last.tick<tick)||
  (last.generation===3&&last.from===pilot.from&&last.until===pilot.until&&last.tick<tick&&now-last.at>=5*60000));
export const exactPublicationLease=row=>row?.state==="active"&&row.kind==="manual-batch"&&row.id===row.planId&&
  row.nativeFence===true&&!row.batchOrigin&&row.attempts===3&&row.claimGeneration===3&&
  row.exactRecovery?.publicationReplay===true&&isExactLauncher(row.bootRunner);
