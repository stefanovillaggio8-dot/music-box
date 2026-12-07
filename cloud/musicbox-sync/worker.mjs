const PROFILE=/^[\p{L}\p{N}][\p{L}\p{N} _.-]{0,39}$/u;
const BODY_LIMIT=16000, LEASE_MS=180000, RETRIES=5, LIMIT=40;
const ORIGIN="https://stefanovillaggio8-dot.github.io";
const json=(value,status=200)=>Response.json(value,{status,headers:{
  "cache-control":"no-store","access-control-allow-origin":ORIGIN,
  "access-control-allow-methods":"POST, OPTIONS","access-control-allow-headers":"authorization, content-type","vary":"Origin"
}});
const error=(message,status)=>json({ok:false,error:message},status);
const hex=x=>[...new Uint8Array(x)].map(b=>b.toString(16).padStart(2,"0")).join("");
const hash=async s=>hex(await crypto.subtle.digest("SHA-256",new TextEncoder().encode(s)));
const secretMatch=async(a,b)=>{
  if(typeof b!=="string"||b.length<40||typeof a!=="string"||a.length>256)return false;
  const [x,y]=await Promise.all([hash(a),hash(b)]);let diff=0;
  for(let i=0;i<x.length;i++)diff|=x.charCodeAt(i)^y.charCodeAt(i);
  return diff===0;
};
export function normalizeLink(raw,allowedHosts=[]){
  if(typeof raw!=="string"||raw.length>2048)return null;
  let u;try{u=new URL(raw);}catch{return null;}
  if(u.protocol!=="https:"||u.port||u.username||u.password||u.hash)return null;
  if(u.hostname==="open.spotify.com"){
    const m=/^\/(track|playlist)\/([A-Za-z0-9]{22})\/?$/.exec(u.pathname);
    if(m)return {kind:"spotify-"+m[1],url:"https://open.spotify.com/"+m[1]+"/"+m[2]};
    return null;
  }
  if(!allowedHosts.includes(u.hostname)||!/\.(mp3|wav|flac|ogg|m4a|opus)$/i.test(u.pathname))return null;
  return {kind:"audio",url:u.href};
}
async function smallJSON(req){
  if(!req.body)throw Error();
  const reader=req.body.getReader(), chunks=[];
  let size=0;
  while(true){
    const r=await reader.read();
    if(r.done)break;
    size+=r.value.length;
    if(size>BODY_LIMIT){await reader.cancel();throw Error();}
    chunks.push(r.value);
  }
  return JSON.parse(await new Blob(chunks).text());
}
export default {async fetch(req,env){
  const origin=req.headers.get("origin");
  if(origin&&origin!==ORIGIN)return error("Origine non autorizzata",403);
  const route=new URL(req.url).pathname;
  if(req.method==="OPTIONS")return json({ok:true});
  if(route==="/health"&&req.method==="GET")return json({ok:true,version:1});
  if(route!=="/v1"||req.method!=="POST")return error("Percorso non disponibile",404);
  let b,profiles;
  try{b=await smallJSON(req);profiles=JSON.parse(env.PROFILE_TOKENS||"{}");}catch{return error("Richiesta non valida",400);}
  const profile=b?.profile;
  if(typeof profile!=="string"||!PROFILE.test(profile)||!Object.hasOwn(profiles,profile))return error("Accesso non autorizzato",401);
  const token=req.headers.get("authorization")?.match(/^Bearer (\S+)$/i)?.[1];
  const workerAction=["claim","heartbeat","progress","finish"].includes(b.action);
  if(!await secretMatch(token,workerAction?env.RUNNER_TOKEN:profiles[profile]))return error("Accesso non autorizzato",401);
  if(b.action==="enqueue"){
    if(b.rights!==true)return error("Conferma i diritti sulla copia audio",400);
    const link=normalizeLink(b.link,String(env.AUTHORIZED_AUDIO_HOSTS||"").split(",").map(s=>s.trim()).filter(Boolean));
    if(!link)return error("Link non supportato o sorgente audio non autorizzata",400);
    if(link.kind.startsWith("spotify"))return error("Spotify fornisce metadati, non file audio. Usa l’importazione Spotify o il link di una fonte audio autorizzata.",422);
    b.link=link.url; b.kind=link.kind;
    b.id=(await hash(link.url)).slice(0,40);
    b.title=String(b.title||"").slice(0,160);
  }
  const stub=env.QUEUE.get(env.QUEUE.idFromName(profile));
  return stub.fetch("https://queue.internal/",{method:"POST",body:JSON.stringify(b)});
}};
export class SyncQueue {
  constructor(ctx){this.ctx=ctx;}
  async fetch(req){
    const b=await req.json(),now=Date.now();
    const result=await this.ctx.storage.transaction(async tx=>{
      const state=await tx.get("v1")||{items:[],runnerAt:0,runnerState:"online"};
      const items=state.items;
      const save=async data=>{await tx.put("v1",state);return {data};};
      const i=items.find(r=>r.id===b.id);
      if(b.action==="list")return {data:{ok:true,runner:now-state.runnerAt>90000?"offline":state.runnerState,
        items:items.map(({lease,link,...r})=>r)}};
      if(b.action==="enqueue"){
        if(i)return {data:{ok:true,id:i.id,state:i.state,existing:true}};
        if(items.length>=LIMIT){
          const old=items.findIndex(r=>["completed","cancelled"].includes(r.state));
          if(old<0)return {message:"Coda piena",status:409};
          items.splice(old,1);
        }
        items.push({id:b.id,title:b.title,kind:b.kind,link:b.link,state:"queued",attempts:0,created:now,at:0});
      }else if(b.action==="heartbeat"){
        state.runnerAt=now;
        state.runnerState=b.gaming?"gaming":"online";
      }else if(b.action==="claim"){
        state.runnerAt=now;state.runnerState="online";
        for(const row of items.filter(r=>r.state==="active"&&r.until<=now)){
          row.state=row.attempts<RETRIES?"queued":"error";row.at=now;row.detail="Connessione al PC interrotta";delete row.lease;
        }
        if(items.some(r=>r.state==="active"))return save({ok:true,job:null});
        const row=items.find(r=>r.state==="queued"&&r.at<=now);
        if(!row)return save({ok:true,job:null});
        row.lease=crypto.randomUUID();row.state="active";row.until=now+LEASE_MS;row.attempts++;row.phase="download";
        state.runnerState="busy";
        return save({ok:true,job:{...row}});
      }else{
        if(!i)return {message:"Richiesta non trovata",status:404};
        if(["progress","finish"].includes(b.action)){
          if(i.state!=="active"||i.until<=now||!b.lease||b.lease!==i.lease)return {message:"Invio non più attivo",status:409};
          if(b.action==="progress"){
            i.until=now+LEASE_MS;state.runnerAt=now;state.runnerState="busy";
            if(["download","conversion","publish"].includes(b.phase))i.phase=b.phase;
          }else{
            i.state=b.ok===true?"completed":b.paused===true?"queued":b.retry===true&&i.attempts<RETRIES?"queued":"error";
            if(b.paused===true)i.attempts=Math.max(0,i.attempts-1);
            i.at=now+(i.state==="queued"&&b.paused!==true?Math.min(300000,10000*2**(i.attempts-1)):0);
            i.detail=String(b.detail||"").slice(0,150);i.finished=now;delete i.lease;
            state.runnerAt=now;state.runnerState=b.paused===true?"gaming":"online";
          }
        }else if(b.action==="cancel"){
          if(!["queued","error","paused"].includes(i.state))return {message:"Non puoi annullare un invio in corso o completato",status:409};
          i.state="cancelled";
        }else if(b.action==="pause"&&i.state==="queued")i.state="paused";
        else if(b.action==="retry"&&["error","paused","cancelled"].includes(i.state)){
          i.state="queued";i.at=0;i.attempts=0;i.detail="";
        }else return {message:"Azione non disponibile",status:409};
      }
      return save({ok:true,id:b.id});
    });
    return result.data?json(result.data):error(result.message,result.status);
  }
}
