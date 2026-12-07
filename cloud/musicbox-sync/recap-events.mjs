export const EVENTS_ACTION="recap-events-v1";
const ID=/^[a-f0-9]{32}$/, TRACK=/^[a-zA-Z0-9_.:%~-]{1,72}$/;
const MAX_DEVICES=12, MAX_EVENTS=950, MAX_BATCH=48, MAX_MS=6*3600000;
const index="recap-events:v1:index";
const revoked="recap-events:v1:revoked";
const key=(month,id)=>"recap-events:v1:"+month+":"+id;
const err=(message,status)=>({message,status});
function validMonth(month,now){
  if(typeof month!=="string"||!/^\d{4}-(0[1-9]|1[0-2])$/.test(month))return false;
  const min=new Date(now-12*3600000).getUTCFullYear()-1;
  const max=new Date(now+14*3600000).toISOString().slice(0,7);
  return month>=min+"-01"&&month<=max;
}
export function normalizeEventsRequest(body,now){
  if(body?.action!==EVENTS_ACTION||typeof body.install!=="string"||
     !ID.test(body.install)||Object.keys(body).some(k=>!["action","profile","operation","month","install","events"].includes(k)))return null;
  if(body.operation==="delete")return body.month===undefined&&body.events===undefined?
    {action:EVENTS_ACTION,operation:"delete",install:body.install}:null;
  if(body.operation!=="sync"||!validMonth(body.month,now)||
     !Array.isArray(body.events)||body.events.length>MAX_BATCH)return null;
  const seen=new Set(),events=[];
  for(const event of body.events){
    if(!Array.isArray(event)||event.length!==3) return null;
    const [id,track,ms]=event;
    if(typeof id!=="string"||!id.startsWith(body.install+":")||!ID.test(id.slice(33))||seen.has(id)||typeof track!=="string"||!TRACK.test(track)||
       !Number.isSafeInteger(ms)||ms<1||ms>MAX_MS)return null;
    seen.add(id);events.push([id.slice(33),track,ms]);
  }
  return {action:EVENTS_ACTION,operation:"sync",install:body.install,month:body.month,events};
}
export async function eventsRequest(tx,b,now){
  const months=await tx.get(index)||{},tomb=await tx.get(revoked)||{};
  const floor=(new Date(now-12*3600000).getUTCFullYear()-1)+"-01";
  let changed=false;
  for(const [month,slots] of Object.entries(months)){
    if(month>=floor)continue;
    for(const device of slots)await tx.delete(key(month,device));
    delete months[month];changed=true;
  }
  if(b.operation==="delete"){
    if(!Object.hasOwn(tomb,b.install)&&Object.keys(tomb).length>=256)
      return err("Limite revoche Recap raggiunto",409);
    for(const [month,slots] of Object.entries(months)){
      if(!slots.includes(b.install))continue;
      months[month]=slots.filter(id=>id!==b.install);
      if(!months[month].length)delete months[month];
      await tx.delete(key(month,b.install));changed=true;
    }
    tomb[b.install]=true;
    if(changed)await tx.put(index,months);
    await tx.put(revoked,tomb);
    return {data:{ok:true}};
  }
  if(Object.hasOwn(tomb,b.install))return err("Sincronizzazione del dispositivo disattivata",409);
  const slots=months[b.month]||[],k=key(b.month,b.install);
  const own=b.events.length?await tx.get(k)||{}:{};
  let written=false,count=Object.keys(own).length;
  for(const [id,track,ms] of b.events){
    const pre=own[id];
    if(pre&&pre[0]!==track)return err("Conflitto identificativo Recap",409);
    if(!pre&&++count>MAX_EVENTS)return err("Limite mensile dispositivo Recap raggiunto",409);
    if(!pre||ms>pre[1]){own[id]=[track,ms];written=true;}
  }
  if(written){
    if(!slots.includes(b.install)){
      if(slots.length>=MAX_DEVICES)return err("Limite dispositivi Recap raggiunto",409);
      slots.push(b.install);months[b.month]=slots;changed=true;
    }
    await tx.put(k,own);
  }
  if(changed)await tx.put(index,months);
  const peer=(await Promise.all(slots.filter(id=>id!==b.install).map(id=>tx.get(key(b.month,id))))).filter(Boolean);
  const remote=new Map();
  for(const events of peer)for(const [track,ms] of Object.values(events)){
    const row=remote.get(track)||[0,0];row[0]++;row[1]+=ms;remote.set(track,row);
  }
  return {data:{ok:true,remote:[...remote].map(([track,[n,ms]])=>[track,n,ms])}};
}
