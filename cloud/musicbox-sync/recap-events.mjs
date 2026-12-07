export const EVENTS_ACTION="recap-events-v1";
const ID=/^[a-f0-9]{32}$/, TRACK=/^[a-zA-Z0-9_.:%~-]{1,72}$/;
const MAX_DEVICES=12, MAX_EVENTS=900, MAX_BATCH=48, MAX_MS=6*3600000;
const index="recap-events:v1:index";
const revoked="recap-events:v1:revoked";
const shardIds=[0,1,2,3],shard=id=>parseInt(id[0],16)%shardIds.length;
const key=(month,id,shard)=>"recap-events:v1:"+month+":"+id+":"+shard;
const err=(message,status)=>({message,status});
function validMonth(month,now){
  if(typeof month!=="string"||!/^\d{4}-(0[1-9]|1[0-2])$/.test(month))return false;
  const min=new Date(now-12*3600000).getUTCFullYear()-1;
  const max=new Date(now+14*3600000).toISOString().slice(0,7);
  return month>=min+"-01"&&month<=max;
}
export function normalizeEventsRequest(body,now){
  if(body?.action!==EVENTS_ACTION||typeof body.install!=="string"||
     !ID.test(body.install)||Object.keys(body).some(k=>!["action","profile","operation","month","install","events","includeRemote"].includes(k)))return null;
  if(body.operation==="delete")return body.month===undefined&&body.events===undefined&&body.includeRemote===undefined?
    {action:EVENTS_ACTION,operation:"delete",install:body.install}:null;
  if(body.operation!=="sync"||!validMonth(body.month,now)||
     !Array.isArray(body.events)||body.events.length>MAX_BATCH||
     (body.includeRemote!==undefined&&typeof body.includeRemote!=="boolean"))return null;
  const seen=new Set(),events=[];
  for(const event of body.events){
    if(!Array.isArray(event)||event.length!==3) return null;
    const [id,track,ms]=event;
    if(typeof id!=="string"||!id.startsWith(body.install+":")||!ID.test(id.slice(33))||seen.has(id)||typeof track!=="string"||!TRACK.test(track)||
       !Number.isSafeInteger(ms)||ms<1||ms>MAX_MS)return null;
    seen.add(id);events.push([id.slice(33),track,ms]);
  }
  return {action:EVENTS_ACTION,operation:"sync",install:body.install,month:body.month,events,includeRemote:body.includeRemote!==false};
}
export async function eventsRequest(tx,b,now){
  const months=await tx.get(index)||{},tomb=await tx.get(revoked)||{};
  const floor=(new Date(now-12*3600000).getUTCFullYear()-1)+"-01";
  let changed=false;
  for(const [month,slots] of Object.entries(months)){
    if(month>=floor)continue;
    for(const device of slots)for(const sid of shardIds)await tx.delete(key(month,device,sid));
    delete months[month];changed=true;
  }
  if(b.operation==="delete"){
    if(!Object.hasOwn(tomb,b.install)&&Object.keys(tomb).length>=256)
      return err("Limite revoche Recap raggiunto",409);
    for(const [month,slots] of Object.entries(months)){
      if(!slots.includes(b.install))continue;
      months[month]=slots.filter(id=>id!==b.install);
      if(!months[month].length)delete months[month];
      for(const sid of shardIds)await tx.delete(key(month,b.install,sid));
      changed=true;
    }
    tomb[b.install]=true;
    if(changed)await tx.put(index,months);
    await tx.put(revoked,tomb);
    return {data:{ok:true}};
  }
  if(Object.hasOwn(tomb,b.install))return err("Sincronizzazione del dispositivo disattivata",409);
  const slots=months[b.month]||[],byShard=new Map(),acks=[],full=[],capacity=[];
  for(const event of b.events){
    const sid=shard(event[0]);
    if(!byShard.has(sid))byShard.set(sid,[]);
    byShard.get(sid).push(event);
  }
  // Existing legitimate updates never get blocked by a new event hitting the
  // capacity limit. Validate conflicts before writing any shard.
  const writes=[];
  for(const [sid,events] of byShard){
    const k=key(b.month,b.install,sid),own=await tx.get(k)||{};
    let count=Object.keys(own).length,written=false;
    for(const [id,track,ms] of events){
      const pre=own[id];
      if(pre&&pre[0]!==track)return err("Conflitto identificativo Recap",409);
      if(!pre&&count>=MAX_EVENTS){full.push(id);continue;}
      if(!pre&&!slots.includes(b.install)&&slots.length>=MAX_DEVICES){capacity.push(id);continue;}
      if(!pre)count++;
      if(!pre||ms>pre[1]){own[id]=[track,ms];written=true;}
      acks.push(id);
    }
    if(written)writes.push([k,own]);
  }
  if(writes.length&&!slots.includes(b.install)){
    slots.push(b.install);months[b.month]=slots;changed=true;
  }
  for(const [k,own] of writes)await tx.put(k,own);
  if(changed)await tx.put(index,months);
  if(!b.includeRemote)return {data:{ok:true,acks,full,capacity}};
  const peer=(await Promise.all(slots.filter(id=>id!==b.install).flatMap(id=>
    shardIds.map(sid=>tx.get(key(b.month,id,sid)))))).filter(Boolean);
  const remote=new Map();
  for(const events of peer)for(const [track,ms] of Object.values(events)){
    const row=remote.get(track)||[0,0];row[0]++;row[1]+=ms;remote.set(track,row);
  }
  return {data:{ok:true,acks,full,capacity,remote:[...remote].map(([track,[n,ms]])=>[track,n,ms])}};
}
