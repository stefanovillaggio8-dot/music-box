export const RHYTHM_ACTION="recap-rhythm-v1";
const ID=/^[a-f0-9]{32}$/;
const DAY=/^\d{2}-\d{2}$/;
const KEEP=365, MAX_DEVICE=12, MAX_PER_BIN=1440;
const index="recap-rhythm:v1:index";
const revoked="recap-rhythm:v1:revoked";
const key=(year,id)=>"recap-rhythm:v1:"+year+":"+id;
const fail=(message,status)=>({message,status});
function validDay(year,day){
  if(!DAY.test(day)||day==="01-01")return false;
  const [m,d]=day.split("-").map(Number),x=new Date(Date.UTC(year,m-1,d));
  return m===x.getUTCMonth()+1&&d===x.getUTCDate();
}
function parseRows(year,days){
  if(!days||typeof days!=="object"||Array.isArray(days))return null;
  const entries=Object.entries(days);
  if(entries.length>KEEP)return null;
  const out={};
  for(const [day,bins] of entries){
    if(!validDay(year,day)||!Array.isArray(bins)||bins.length!==4||
       bins.some(n=>!Number.isSafeInteger(n)||n<0||n>MAX_PER_BIN))return null;
    if(bins.some(Boolean))out[day]=bins;
  }
  return out;
}
export function normalizeRhythmRequest(body,now){
  if(!body||body.action!==RHYTHM_ACTION||!["sync","delete"].includes(body.operation)||
    typeof body.install!=="string"||!ID.test(body.install)||
    Object.keys(body).some(k=>!["action","profile","operation","year","install","days"].includes(k)))return null;
  if(body.operation==="delete")return body.year===undefined&&body.days===undefined?
    {action:RHYTHM_ACTION,operation:"delete",install:body.install}:null;
  // Accept the immediately previous year and allow January to start in UTC+14.
  const ceiling=new Date(now+14*3600000).getUTCFullYear();
  const floor=new Date(now-12*3600000).getUTCFullYear()-1;
  if(!Number.isSafeInteger(body.year)||body.year<floor||body.year>ceiling)return null;
  const days=parseRows(body.year,body.days);
  return days&&{action:RHYTHM_ACTION,operation:"sync",year:body.year,install:body.install,days};
}
export function joinRhythmSnapshot(a,b){
  const out={...a};
  for(const [day,bins] of Object.entries(b))out[day]=bins.map((n,i)=>Math.max(n,a[day]?.[i]||0));
  return out;
}
function sumRhythmSnapshots(snapshots){
  const out={};
  for(const days of snapshots)for(const [day,bins] of Object.entries(days))
    out[day]=bins.map((n,i)=>n+(out[day]?.[i]||0));
  return out;
}
export async function rhythmRequest(tx,b,now){
  const records=await tx.get(index)||{};
  const floor=new Date(now-12*3600000).getUTCFullYear()-1;
  const tomb=await tx.get(revoked)||{};
  let changed=false;
  for(const [id,year] of Object.entries(tomb)){
    if(year<floor){delete tomb[id];changed=true;}
  }
  if(changed)await tx.put(revoked,tomb);
  changed=false;
  for(const [year,slots] of Object.entries(records)){
    if(Number(year)>=floor)continue;
    for(const id of slots)await tx.delete(key(year,id));
    delete records[year];changed=true;
  }
  if(b.operation==="delete"){
    let removed=false;
    for(const [year,slots] of Object.entries(records)){
      if(!slots.includes(b.install))continue;
      records[year]=slots.filter(id=>id!==b.install);
      await tx.delete(key(year,b.install));changed=true;removed=true;
    }
    if(changed)await tx.put(index,records);
    if(!Object.hasOwn(tomb,b.install)&&(removed||Object.keys(tomb).length<MAX_DEVICE*10)){
      tomb[b.install]=new Date(now+14*3600000).getUTCFullYear();
      await tx.put(revoked,tomb);
    }
    return {data:{ok:true}};
  }
  if(Object.hasOwn(tomb,b.install))return fail("Sincronizzazione del dispositivo disattivata",409);
  const slots=records[b.year]||[];
  const previous=await tx.get(key(b.year,b.install))||{};
  const own=joinRhythmSnapshot(previous,b.days);
  if(!slots.includes(b.install)&&Object.keys(own).length){
    if(Object.keys(tomb).length>=MAX_DEVICE*10||slots.length>=MAX_DEVICE)return fail("Limite dispositivi Recap raggiunto",409);
    slots.push(b.install);records[b.year]=slots;changed=true;
  }
  if(Object.keys(b.days).some(day=>own[day].some((n,i)=>n!==(previous[day]?.[i]||0))))
    await tx.put(key(b.year,b.install),own);
  if(changed)await tx.put(index,records);
  const snapshots=await Promise.all(slots.map(id=>id===b.install?own:tx.get(key(b.year,id))));
  return {data:{ok:true,days:sumRhythmSnapshots(snapshots.map(x=>x||{})),own}};
}
