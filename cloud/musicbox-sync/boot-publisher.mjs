import {createHash} from "node:crypto";
import path from "node:path";
export const BOOT_QUEUE="https://musicbox-sync.stefanovillaggio8.workers.dev";
export const BOOT_PUBLISHER="https://musicbox-dal-telefono.stefanovillaggio8.workers.dev";
export const BOOT_CONTRACT="musicbox-lease-upload-v1";
const allowed=new Set(["endpoint","runnerToken","profiles","minFreeBytes","games"]);
const opaque=(value,min=40,max=512)=>typeof value==="string"&&value.length>=min&&value.length<=max&&/^[A-Za-z0-9._~-]+$/.test(value);
export function bootConfig(raw,appDir){
  if(!raw||typeof raw!=="object"||Array.isArray(raw)||Object.keys(raw).some(key=>!allowed.has(key))||
    raw.endpoint!==BOOT_QUEUE||!opaque(raw.runnerToken)||!path.win32.isAbsolute(appDir))
    throw Error("Configurazione del servizio Music Box non consentita");
  return {...raw,ffmpeg:path.win32.join(appDir,"ffmpeg.exe"),ffprobe:path.win32.join(appDir,"ffprobe.exe"),
    authorizedHosts:["upload.wikimedia.org"]};
}
export function cloudBatchConfig(raw){
  if(process.platform!=="linux"||!raw||typeof raw!=="object"||Array.isArray(raw)||
     Object.keys(raw).some(key=>!["endpoint","runnerToken","profiles","minFreeBytes"].includes(key))||
     raw.endpoint!==BOOT_QUEUE||!opaque(raw.runnerToken)||!Array.isArray(raw.profiles)||raw.profiles.length!==1)
    throw Error("Configurazione cloud del convertitore non consentita");
  return {...raw,ffmpeg:"/usr/bin/ffmpeg",ffprobe:"/usr/bin/ffprobe",authorizedHosts:["upload.wikimedia.org"]};
}
export async function assertBootAvailability(fetcher=fetch,{cloud=false,oidc=false}={}){
  const responses=await Promise.all([BOOT_QUEUE,BOOT_PUBLISHER].map(origin=>fetcher(origin+"/health",{
    redirect:"error",cache:"no-store",signal:AbortSignal.timeout(8000)
  })));
  for(const [index,response] of responses.entries()){
    if(!response.ok)throw Error("Pubblicazione limitata al job non ancora supportata; servizio fermo");
    const caps=await response.json();
    if(caps.scopedRunnerContract!==BOOT_CONTRACT || (cloud&&index===0&&(oidc?caps.licensedCloudOidc:caps.licensedCloudBatch)!=="v1"))
      throw Error("Pubblicazione limitata al job non ancora supportata; servizio fermo");
  }
}
function digest(text){return createHash("sha256").update(text).digest("hex");}
export async function bootUploadHeaders(queue, profile, {id,lease,verifiedRevision}, {phase,position,sha256,name,ticket}){
  if(!/^[a-f0-9]{40}$/.test(id||"")||!opaque(lease,30,120)||!["stage","finish"].includes(phase)||
    !Number.isInteger(position)||position<0||position>2200||!/^[a-f0-9]{64}$/.test(sha256||"")||
    typeof name!=="string"||!name||name.length>140||(phase==="finish"&&!opaque(ticket,16,4000)))
    throw Error("Richiesta limitata di pubblicazione non valida");
  const payload={id,lease,phase,position,sha256,name,...(verifiedRevision?{verifiedRevision}:{}),...(phase==="finish"?{ticketDigest:digest(ticket)}:{})};
  const data=await queue(profile,"publish-grant",payload);
  const now=Date.now();
  if(data?.contract!==BOOT_CONTRACT||!opaque(data.token,40,1800)||!Number.isSafeInteger(data.expires)||
     data.expires<=now||data.expires>now+180000)
    throw Error("Autorizzazione di pubblicazione non verificabile");
  return {"authorization":"Bearer "+data.token,"x-mb-upload-sha256":sha256};
}
