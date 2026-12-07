import { setPriority } from "node:os";
import { createHash } from "node:crypto";
import { mkdir, readFile, writeFile, rename, stat, unlink } from "node:fs/promises";
import { spawn, execFile } from "node:child_process";
import { setTimeout as sleep } from "node:timers/promises";
import path from "node:path";
import { promisify } from "node:util";
import { normalizeLink } from "./worker.mjs";

const exec=promisify(execFile), MAX=25*1024*1024;
const pub="https://musicbox-dal-telefono.stefanovillaggio8.workers.dev";
const file=process.argv[2];
if(!file)throw Error("Fornisci il percorso del file di configurazione locale");
const config=JSON.parse((await readFile(file,"utf8")).replace(/^\ufeff/,""));
const root=path.dirname(path.resolve(file));
const endpoint=new URL(config.endpoint);
if(endpoint.protocol!=="https:"||endpoint.username||endpoint.password||endpoint.port||
   !/^musicbox-sync\.[a-z0-9-]+\.workers\.dev$/.test(endpoint.hostname))throw Error("URL coda non valido");
if(!Array.isArray(config.profiles)||!config.profiles.length||config.profiles.length>15||
 config.profiles.some(x=>typeof x!=="string"||!/^[\p{L}\p{N} _.-]{1,40}$/u.test(x)))throw Error("Profili non validi");
if(!config.runnerToken||!config.publishKey)throw Error("Mancano le chiavi del servizio");
await mkdir(path.join(root,"jobs"),{recursive:true});
try{setPriority(0,10)}catch{}
const fail=(msg,retry=false)=>Object.assign(Error(msg),{retry});
function sha(data){return createHash("sha256").update(data).digest("hex");}
async function q(profile,action,payload={}){
  const res=await fetch(new URL("/v1",endpoint),{method:"POST",headers:{
    "content-type":"application/json",authorization:"Bearer "+config.runnerToken
  },body:JSON.stringify({profile,action,...payload}),signal:AbortSignal.timeout(14000),redirect:"error"});
  const data=await res.json();
  if(!res.ok||!data?.ok)throw fail("Coda HTTP "+res.status,res.status>=500||res.status===429);
  return data;
}
async function gaming(){
  if(process.platform!=="win32"||config.convertWhileGaming===true)return false;
  try{
    const {stdout}=await exec("tasklist.exe",["/fo","csv","/nh"],{windowsHide:true,timeout:6000});
    const names=(config.games||["VALORANT-Win64-Shipping.exe","FortniteClient-Win64-Shipping.exe","RocketLeague.exe","cs2.exe","r5apex.exe"]).map(x=>x.toLowerCase());
    return stdout.split(/\r?\n/).some(x=>names.includes((/^"([^"]+)"/.exec(x)?.[1]||"").toLowerCase()));
  }catch{return true;} // When game detection is unavailable don't compete for resources.
}
async function readAudio(url,signal){
  if(!normalizeLink(url,config.authorizedHosts||[])||normalizeLink(url,config.authorizedHosts||[]).kind!=="audio")throw fail("Sorgente non approvata");
  const res=await fetch(url,{signal:AbortSignal.any([signal,AbortSignal.timeout(60000)]),redirect:"error"});
  if(!res.ok)throw fail("Sorgente HTTP "+res.status,res.status>=500||res.status===429);
  if(!res.body||Number(res.headers.get("content-length"))>MAX)throw fail("File oltre 25 MB");
  const stream=res.body.getReader(), chunks=[];
  let size=0;
  while(true){
    const c=await stream.read();if(c.done)break;
    size+=c.value.length;if(size>MAX){await stream.cancel();throw fail("File oltre 25 MB");}
    chunks.push(c.value);
  }
  if(!size)throw fail("File audio vuoto");
  return Buffer.concat(chunks,size);
}
async function ffmpeg(args,signal){
  await new Promise((resolve,reject)=>{
    const child=spawn(config.ffmpeg||"ffmpeg",args,{windowsHide:true,stdio:"ignore",signal,timeout:120000});
    child.once("error",reject);child.once("close",c=>c===0?resolve():reject(fail("Conversione MP3 non riuscita")));
  });
}
async function verifyMp3(file,expectedMs,signal){
  const ff=String(config.ffmpeg||"ffmpeg");
  const probe=config.ffprobe||(path.isAbsolute(ff)?path.join(path.dirname(ff),process.platform==="win32"?"ffprobe.exe":"ffprobe"):"ffprobe");
  let report;
  try{
    const {stdout}=await exec(probe,["-v","error","-select_streams","a:0","-show_entries","stream=codec_name:format=duration",
      "-of","json",file],{windowsHide:true,timeout:12000,signal});
    report=JSON.parse(stdout);
  }catch(error){if(signal.aborted)throw error;throw fail("Non riesco a verificare il file MP3");}
  const duration=Number(report.format?.duration)*1000;
  if(report.streams?.[0]?.codec_name!=="mp3"||!Number.isFinite(duration)||duration<250)
    throw fail("Audio mancante, illeggibile o troppo breve");
  if(expectedMs>0&&Math.abs(duration-expectedMs)>Math.max(2000,Math.min(6000,expectedMs*.035)))
    throw fail("Durata diversa da Spotify. Verifica che il link sia della versione giusta.");
  return duration;
}
async function downloadAndPublish(profile,job){
  if(!/^[a-f0-9]{40}$/.test(job.id))throw fail("Identificativo non valido");
  const base=path.join(root,"jobs",sha(profile).slice(0,16)+"-"+job.id);
  const audio=base+".mp3",part=base+".partial.mp3",source=base+".source",receipt=base+".receipt.json";
  const ctl=new AbortController();
  let paused=false, lost=false, checking=false, phase="download";
  const update=()=>q(profile,"progress",{id:job.id,lease:job.lease,phase});
  const timer=setInterval(async ()=>{
    if(checking)return;
    checking=true;
    try{if(await gaming()){paused=true;ctl.abort();}else await update();}
    catch{lost=true;ctl.abort();}finally{checking=false;}
  },15000);
  try{
    if(await gaming()){paused=true;return;}
    if(!(await stat(audio).catch(()=>null))?.size){
      if(!(await stat(source).catch(()=>null))?.size){
        const body=await readAudio(job.link,ctl.signal);
        if(ctl.signal.aborted)throw fail("Invio sospeso",true);
        await writeFile(source+".tmp",body);await rename(source+".tmp",source);
      }
      phase="conversion";await update();
      const m=job.metadata||{};
      const labels={title:m.title||job.title||"",artist:m.artists?.join(", "),album:m.album,ISRC:m.isrc};
      const tags=Object.entries(labels).filter(([,v])=>v).flatMap(([k,v])=>["-metadata",k+"="+v]);
      const common=["-nostdin","-hide_banner","-loglevel","error","-y","-protocol_whitelist","file,pipe",
        "-format_whitelist","mp3,wav,flac,ogg,mov,aac","-i",source,"-map","0:a:0","-map","0:v?",
        "-c:v","mjpeg","-id3v2_version","3",...tags];
      try{await verifyMp3(source,0,ctl.signal);await ffmpeg([...common,"-c:a","copy",part],ctl.signal);}
      catch(error){
        if(ctl.signal.aborted)throw error;
        await ffmpeg([...common,"-c:a","libmp3lame","-q:a","2",part],ctl.signal);
      }
      await verifyMp3(part,m.durationMs,ctl.signal);
      const n=(await stat(part)).size;if(n<512||n>=MAX)throw fail("MP3 vuoto o troppo grande");
      await rename(part,audio);
    }
    phase="publish";await update();
    if(ctl.signal.aborted)throw fail("Invio sospeso",true);
    if(!(await stat(receipt).catch(()=>null))?.size){
      const data=await readFile(audio);
      const url=new URL("/aggiungi",pub);
      url.searchParams.set("profilo",profile);
      const safe=job.title||decodeURIComponent(new URL(job.link).pathname.split("/").pop()).replace(/\.[^.]+$/,"");
      url.searchParams.set("name",safe.slice(0,140));
      const headers={"x-chiave":config.publishKey,"content-type":"application/json"};
      const call=async (step,body,type)=>{
        url.searchParams.set("phase",step);
        const res=await fetch(url,{method:"POST",headers:{...headers,"content-type":type},body,
          signal:AbortSignal.any([ctl.signal,AbortSignal.timeout(120000)]),redirect:"error"});
        const reply=await res.json().catch(()=>null);
        if(!res.ok||!reply?.ok)throw fail("Pubblicazione HTTP "+res.status,reply?.stageExpired||res.status>=500||[408,429].includes(res.status));
        return reply;
      };
      const staged=await call("stage",JSON.stringify({encoding:"base64",content:data.toString("base64")}),"application/json");
      if(!staged.ticket)throw fail("Ricevuta mancante",true);
      await call("finish",staged.ticket,"text/plain");
      await writeFile(receipt+".tmp",JSON.stringify({sha256:sha(data),accepted:Date.now()}));await rename(receipt+".tmp",receipt);
    }
    await q(profile,"finish",{id:job.id,lease:job.lease,ok:true,detail:"Accettato dal servizio; verifica la sincronizzazione nella libreria."});
    await Promise.all([audio,source,receipt].map(f=>unlink(f).catch(()=>{})));
  }catch(e){
    if(!paused&&!lost)await q(profile,"finish",{id:job.id,lease:job.lease,ok:false,
      retry:e.retry===true||e.name==="TimeoutError"||e.name==="TypeError",detail:e.retry!==undefined?e.message:"Errore durante "+phase}).catch(()=>{});
  }finally{
    clearInterval(timer);
    if(paused&&!lost)await q(profile,"finish",{id:job.id,lease:job.lease,paused:true}).catch(()=>{});
    await Promise.all([part,source+".tmp",receipt+".tmp"].map(f=>unlink(f).catch(()=>{})));
  }
}
let next=0;
while(true){
  try{
    const paused=await gaming();
    for(let i=0;i<config.profiles.length;i++){
      const profile=config.profiles[(next+i)%config.profiles.length];
      if(paused){await q(profile,"heartbeat",{gaming:true}).catch(()=>{});continue;}
      const {job}=await q(profile,"claim").catch(()=>({job:null}));
      if(job){next=(next+i+1)%config.profiles.length;await downloadAndPublish(profile,job);break;}
    }
  }catch{}
  await sleep(35000);
}
