// Optional, explicitly scoped production test. General failover remains unchanged when off.
export const pilotReservationKey="v1:cloud-cron:exact";
export const exactPilotEnabled=env=>env?.LICENSED_CLOUD_EXACT_PILOT_V1==="enabled";
const idPattern=/^[a-f0-9]{40}$/;
const profilePattern=/^[\p{L}\p{N}][\p{L}\p{N} _.-]{0,39}$/u;
export function readExactPilot(env,profile,now){
  if(!exactPilotEnabled(env)||!profilePattern.test(profile||"")||!Number.isSafeInteger(now))return null;
  try{
    const raw=env.LICENSED_CLOUD_EXACT_PILOT;
    if(typeof raw!=="string"||raw.length>300)return null;
    const c=JSON.parse(raw);
    if(!c||Object.keys(c).sort().join(",")!=="from,id,profile,until"||c.profile!==profile||
       typeof c.id!=="string"||!idPattern.test(c.id)||!Number.isSafeInteger(c.from)||!Number.isSafeInteger(c.until)||
       c.from<0||now<c.from||now>=c.until||c.until-c.from>30*60000)return null;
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
