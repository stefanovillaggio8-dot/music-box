import { setPriority } from "node:os";
import { createHash, randomUUID } from "node:crypto";
import { mkdir, readFile, writeFile, rename, stat, statfs, unlink } from "node:fs/promises";
import { spawn, execFile } from "node:child_process";
import { setTimeout as sleep } from "node:timers/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { normalizeLink } from "./worker.mjs";
import { commonsRecordingContradicts, discoverSources } from "./discovery.mjs";
import { officialIncompetechProof, pinnedLicensedSource, pinnedLicensedProof } from "./licensed-audio-policy.mjs";
import { assertPublishedBytes } from "./published-readback.mjs";

const exec=promisify(execFile), MAX=25*1024*1024;
const pub="https://musicbox-dal-telefono.stefanovillaggio8.workers.dev";
const file=process.argv[2];
if(!file)throw Error("Fornisci il percorso del file di configurazione locale");
const mode=process.argv[3]||"interactive";
if(!["interactive","--windows-service","--cloud-once","--cloud-oidc-once"].includes(mode))throw Error("Modalità del convertitore non valida");
const oidc=mode==="--cloud-oidc-once";
const cloud=mode==="--cloud-once"||oidc;
const identity=oidc?await import("./github-cloud-runner.mjs"):null;
const boot=mode!=="interactive"?await import("./boot-publisher.mjs"):null;
const raw=oidc?null:JSON.parse((await readFile(file,"utf8")).replace(/^\ufeff/,""));
const config=oidc?identity.runnerConfig(process.env,boot.BOOT_QUEUE):cloud?boot.cloudBatchConfig(raw):boot?boot.bootConfig(raw,path.dirname(fileURLToPath(import.meta.url))):raw;
const root=path.dirname(path.resolve(file));
const jobsDir=path.join(root,"jobs");
const minFreeBytes=config.minFreeBytes??512*1024*1024;
if(!Number.isSafeInteger(minFreeBytes)||minFreeBytes<64*1024*1024)
  throw Error("minFreeBytes deve essere un numero di byte intero (almeno 64 MiB)");
const endpoint=new URL(config.endpoint);
if(endpoint.protocol!=="https:"||endpoint.username||endpoint.password||endpoint.port||
   !/^musicbox-sync\.[a-z0-9-]+\.workers\.dev$/.test(endpoint.hostname))throw Error("URL coda non valido");
if(!Array.isArray(config.profiles)||!config.profiles.length||config.profiles.length>15||
 config.profiles.some(x=>typeof x!=="string"||!/^[\p{L}\p{N} _.-]{1,40}$/u.test(x)))throw Error("Profili non validi");
if((!oidc&&!config.runnerToken)||(!boot&&!config.publishKey))throw Error("Mancano le chiavi del servizio");
if(boot)await boot.assertBootAvailability(fetch,{cloud,oidc});
const runnerToken=oidc?identity.githubTokenReader(process.env):async()=>config.runnerToken;
await mkdir(jobsDir,{recursive:true});
try{setPriority(0,10)}catch{}
const fail=(msg,retry=false)=>Object.assign(Error(msg),{retry});
const storageMessage="Spazio libero insufficiente o non verificabile sul disco del convertitore.";
const diskStop=()=>Object.assign(Error(storageMessage),{code:"ENOSPC"});
async function hasSpace(budget=0){
  try{
    const disk=await statfs(jobsDir,{bigint:true});
    return disk.bsize>0n&&disk.bavail>=0n&&disk.bavail*disk.bsize>=BigInt(minFreeBytes)+BigInt(budget);
  }catch{return false;} // Never claim or start temporary writes without a measurable user-available budget.
}
async function requireSpace(remaining=0){if(!await hasSpace(remaining))throw diskStop();}
function sha(data){return createHash("sha256").update(data).digest("hex");}
async function q(profile,action,payload={}){
  const res=await fetch(new URL("/v1",endpoint),{method:"POST",headers:{
    "content-type":"application/json",authorization:"Bearer "+await runnerToken()
  },body:JSON.stringify({profile,action,...payload,
    ...(cloud?{cloudBatch:oidc?"oidc-v1":"v1"}:boot&&process.platform==="win32"?{nativeFenceVersion:1}:{})
  }),signal:AbortSignal.timeout(14000),redirect:"error"});
  let data;
  try{data=await res.json();}
  catch(error){
    if(!(error instanceof SyntaxError))throw error;
    if(res.ok)throw fail("Ricevuta coda non verificabile",true);
  }
  if(!res.ok||!data?.ok)throw fail("Coda HTTP "+res.status,res.status>=500||[408,429].includes(res.status));
  return data;
}
const watchGaming=process.platform==="win32"&&config.convertWhileGaming!==true;
let gamingProbe=null;
function gaming(){
  if(!watchGaming)return false;
  // Share one process-list probe between phase checks and both watchdogs.
  return gamingProbe??=(detectGaming().finally(()=>{gamingProbe=null;}));
}
async function detectGaming(){
  const names=(config.games||["VALORANT-Win64-Shipping.exe","FortniteClient-Win64-Shipping.exe","RocketLeague.exe","cs2.exe","r5apex.exe"]).map(x=>String(x).toLowerCase());
  try{
    if(boot){
      // SCM host captures a native process snapshot in Session 0.
      let note={at:Date.now(),state:"unreadable"},block=true;
      try{
        const raw=await readFile(path.join(jobsDir,"gaming-status"),"utf8");
        const match=/^(\d{13}):([012])$/.exec(raw.trim());
        const age=match?Date.now()-Number(match[1]):null;
        note={at:Date.now(),state:match?match[2]:"malformed",age};
        block=!match||age< -1000||age>12000||match[2]!=="0";
      }catch(e){note.error=e.code||"read";}
      await writeFile(path.join(jobsDir,"gaming-runner-check.json"),JSON.stringify(note)).catch(()=>{});
      return block;
    }
    const {stdout}=await exec("tasklist.exe",["/fo","csv","/nh"],{windowsHide:true,timeout:6000});
    return stdout.split(/\r?\n/).some(x=>names.includes((/^"([^"]+)"/.exec(x)?.[1]||"").toLowerCase()));
  }catch{return true;} // When game detection is unavailable don't compete for resources.
}
async function readAudio(url,signal,proof,allowNative){
  if(!(allowNative&&pinnedLicensedProof({...proof,url}))&&!(oidc&&officialIncompetechProof({...proof,url}))&&(!normalizeLink(url,config.authorizedHosts||[])||normalizeLink(url,config.authorizedHosts||[]).kind!=="audio"))throw fail("Sorgente non approvata");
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
  const args=["-v","error","-select_streams","a:0","-show_entries",oidc?"stream=codec_name,sample_rate,channels,bit_rate:format=duration,bit_rate":"stream=codec_name:format=duration","-of","json"];
  const proof=boot?file+".musicbox-probe.json":"";
  try{
    if(boot){
      // A child running under the restricted service need not use stdio pipes.
      await new Promise((resolve,reject)=>{
        const child=spawn(probe,[...args,"-o",proof,file],{windowsHide:true,stdio:"ignore",signal,timeout:12000});
        child.once("error",reject);
        child.once("close",c=>c===0?resolve():reject(fail("Verifica del codec non riuscita")));
      });
      if((await stat(proof)).size>32768)throw fail("Risposta verifica troppo grande");
      report=JSON.parse(await readFile(proof,"utf8"));
    }else{
      const {stdout}=await exec(probe,[...args,file],{windowsHide:true,timeout:12000,signal});
      report=JSON.parse(stdout);
    }
  }catch(error){if(signal.aborted)throw error;throw fail("Non riesco a verificare il file MP3");}
  finally{if(proof)await unlink(proof).catch(()=>{});}
  const duration=Number(report.format?.duration)*1000;
  if(report.streams?.[0]?.codec_name!=="mp3"||!Number.isFinite(duration)||duration<250)
    throw fail("Audio mancante, illeggibile o troppo breve");
  if(expectedMs>0&&Math.abs(duration-expectedMs)>Math.max(2000,Math.min(6000,expectedMs*.035)))
    throw fail("Durata diversa da quella attesa. Verifica che il link sia della versione giusta.");
  if(oidc){
    const stream=report.streams?.[0],channels=Number(stream?.channels),rate=Number(stream?.sample_rate);
    const bitrate=Number(stream?.bit_rate||report.format?.bit_rate);
    if(![1,2].includes(channels)||![32000,44100,48000].includes(rate)||
       !Number.isFinite(bitrate)||bitrate<(channels===2?64000:48000))
      throw Object.assign(fail("Qualità audio insufficiente o non verificabile: non pubblicato"),{code:"QUALITY"});
  }
  return duration;
}
async function downloadAndPublish(profile,job){
  if(!/^[a-f0-9]{40}$/.test(job.id))throw fail("Identificativo non valido");
  if(cloud&&(job.kind!=="manual-batch"||job.batchOrigin))throw fail("Lotto non indipendente: il convertitore cloud non lo elabora.");
  // Keep the installed service compatible with jobs from the legacy queue.
  const nativeJob=cloud||[1,2].includes(job.recoverReceiptVersion);
  const fenced=job.recoverReceiptVersion===2;
  const verified=job.batchOrigin==="spotify-verified";
  const windowsService=mode==="--windows-service"&&process.platform==="win32";
  if(verified&&(!windowsService||!fenced||!/^[a-f0-9]{64}$/.test(job.verifiedRevision||"")))
    throw fail("Lotto Spotify verificato riservato al servizio Windows");
  const verifySpotifyAudio=oidc||(windowsService&&(verified||job.batchOrigin==="spotify-embed"));
  const base=path.join(jobsDir,sha(profile).slice(0,16)+"-"+job.id);
  const ctl=new AbortController();
  let paused="", lost=false, checking=false, checkingGame=false, active=true, phase="download";
  const budget=cloud?setTimeout(()=>{
    if(active&&!ctl.signal.aborted){paused="cloud";ctl.abort();}
  },210000):null;
  const pauseForGame=async ()=>{
    if(await gaming()&&active&&!ctl.signal.aborted){paused="gaming";ctl.abort();}
  };
  const update=()=>q(profile,"progress",{id:job.id,lease:job.lease,phase});
  const changePhase=async next=>{
    ctl.signal.throwIfAborted();phase=next;await update();ctl.signal.throwIfAborted();
  };
  const timer=setInterval(async ()=>{
    if(checking)return;
    checking=true;
    try{
      if(!active||ctl.signal.aborted)return;
      if(!await hasSpace()){if(active&&!ctl.signal.aborted){paused="storage";ctl.abort();}}
      else if(active&&!ctl.signal.aborted)await update();
    }
    catch{if(active&&!ctl.signal.aborted){lost=true;ctl.abort();}}finally{checking=false;}
  },15000);
  // A slow cloud progress request must not delay detection of a newly opened game.
  const gameTimer=watchGaming?setInterval(async ()=>{
    if(!active||ctl.signal.aborted||checkingGame)return;
    checkingGame=true;
    try{await pauseForGame();}finally{checkingGame=false;}
  },4000):null;
  async function publishTrack(prefix,link,title,m={},position=0,receiptOnly=false){
    const audio=prefix+".mp3",part=prefix+".partial.mp3",source=prefix+".source",receipt=prefix+".receipt.json",stageFile=prefix+".ticket.json";
    const cleanup=()=>Promise.all([audio,source,receipt,receipt+".tmp",stageFile].map(f=>unlink(f).catch(()=>{})));
    try{
    // A durable publisher receipt is sufficient to reconcile the queue; the
    // temporary audio is not required again after a crash. If the atomic rename
    // was interrupted we can still recover the complete flushed receipt.
    const usableReceipt=value=>validReceipt(value)&&(!fenced||value.trackId!=="");
    const oldReceipt=await readJSON(receipt);
    const pendingReceipt=usableReceipt(oldReceipt)?null:await readJSON(receipt+".tmp");
    if(usableReceipt(oldReceipt)||usableReceipt(pendingReceipt)){
      const delivery=pendingReceipt||oldReceipt;
      if(verifySpotifyAudio)await assertPublishedBytes(delivery.trackId,delivery.sha256,{signal:ctl.signal});
      return {delivery,cleanup};
    }
    // A cached source that predates recording checks may belong to a
    // different version. Don't start or resume its upload; only an already
    // accepted durable receipt may be reconciled.
    if(receiptOnly)throw fail("Il file indica una versione diversa da quella richiesta.");
    await Promise.all([part,source+".tmp",receipt+".tmp",stageFile+".tmp"].map(f=>unlink(f).catch(()=>{})));
    if(!(await stat(audio).catch(()=>null))?.size){
      if(!(await stat(source).catch(()=>null))?.size){
        await requireSpace(2*MAX);
        const body=await readAudio(link,ctl.signal,m,nativeJob);
        if((m.sha1&&createHash("sha1").update(body).digest("hex")!==m.sha1)||(nativeJob&&m.sha256&&(body.length!==m.bytes||sha(body)!==m.sha256)))
          throw fail("Il file non coincide con la revisione autorizzata.",true);
        if(ctl.signal.aborted)throw fail("Invio sospeso",true);
        await requireSpace(body.length+MAX);
        await writeFile(source+".tmp",body,{flush:true});await rename(source+".tmp",source);
      }
      const original=(m.sha1||nativeJob&&m.sha256)?await readFile(source):null;
      if((m.sha1&&createHash("sha1").update(original).digest("hex")!==m.sha1)||(nativeJob&&m.sha256&&(original.length!==m.bytes||sha(original)!==m.sha256))){
        await unlink(source).catch(()=>{});
        throw fail("Il file temporaneo non coincide con la fonte autorizzata.",true);
      }
      await requireSpace(MAX);
      await changePhase("conversion");
      const notice=m.licenseUrl?[
        m.credit?"Attribution: "+m.credit:"", "License: "+m.licenseUrl, "Source: "+m.sourceUrl,"Changes: "+(nativeJob&&m.changes||"Converted to MP3")
      ].filter(Boolean).join(" | "):m.sourceUrl?"Fonte autorizzata: "+m.sourceUrl:undefined;
      const labels={title:m.title||title||"",artist:m.artists?.join(", "),album:m.album,ISRC:m.isrc,
        track:m.position&&m.total?m.position+"/"+m.total:undefined,copyright:m.license,
        comment:notice};
      const tags=Object.entries(labels).filter(([,v])=>v).flatMap(([k,v])=>["-metadata",k+"="+v]);
      const common=["-nostdin","-hide_banner","-loglevel","error","-y","-protocol_whitelist","file,pipe",
        "-format_whitelist","mp3,wav,flac,ogg,mov,aac","-i",source,"-map","0:a:0",
        ...(nativeJob&&m.licenseUrl?["-vn","-map_metadata","-1"]:["-map","0:v?","-c:v","mjpeg"]),"-threads","1","-id3v2_version","3",...tags];
      try{await verifyMp3(source,0,ctl.signal);await ffmpeg([...common,"-c:a","copy",part],ctl.signal);}
      catch(error){
        if(ctl.signal.aborted||error?.code==="QUALITY")throw error;
        await ffmpeg([...common,"-c:a","libmp3lame","-q:a","2",part],ctl.signal);
      }
      await verifyMp3(part,m.durationMs,ctl.signal);
      if(verifySpotifyAudio)await ffmpeg(["-hide_banner","-nostdin","-loglevel","error","-xerror","-i",part,"-map","0:a:0","-f","null","-"],ctl.signal);
      const n=(await stat(part)).size;if(n<512||n>=MAX)throw fail("MP3 vuoto o troppo grande");
      await rename(part,audio);
    }
    await changePhase("publish");
    await requireSpace(64*1024); // leave room for the durable acceptance receipt
      const data=await readFile(audio);
      const url=new URL("/aggiungi",pub);
      url.searchParams.set("profilo",profile);
      const safe=title||decodeURIComponent(new URL(link).pathname.split("/").pop()).replace(/\.[^.]+$/,"");
      url.searchParams.set("name",safe.slice(0,140));
      const sha256=sha(data);
      const call=async (step,body,type)=>{
        url.searchParams.set("phase",step);
        const headers=boot?await boot.bootUploadHeaders(q,profile,job,{phase:step,position,sha256,name:safe.slice(0,140),ticket:step==="finish"?body:undefined}):{"x-chiave":config.publishKey};
        ctl.signal.throwIfAborted();
        const res=await fetch(url,{method:"POST",headers:{...headers,"content-type":type},body,
          signal:AbortSignal.any([ctl.signal,AbortSignal.timeout(120000)]),redirect:"error"});
        const reply=await res.json().catch(()=>null);
        // A fenced finish may have committed even if its response body was lost.
        if(fenced&&step==="finish"&&res.ok&&
           (reply?.ok!==true||typeof reply.trackId!=="string"||!/^b-track-[1-9]\d{0,9}$/.test(reply.trackId)))
          throw fail("Ricevuta del publisher non verificabile",true);
        if(!res.ok||!reply?.ok)throw Object.assign(fail("Pubblicazione HTTP "+res.status,
          reply?.stageExpired||res.status>=500||[408,429].includes(res.status)),{expired:reply?.stageExpired===true});
        return reply;
      };
      let staged=await readJSON(stageFile);
      if(!staged?.ticket||!(Number(staged.until)>Date.now()+1000)){
        staged=await call("stage",JSON.stringify({encoding:"base64",content:data.toString("base64")}),"application/json");
        if(!staged.ticket)throw fail("Ricevuta mancante",true);
        if(Number(staged.until)>Date.now())await saveJSON(stageFile,{ticket:staged.ticket,until:staged.until});
      }
      let reply;
      try{reply=await call("finish",staged.ticket,"text/plain");}
      catch(error){if(error.expired)await unlink(stageFile).catch(()=>{});throw error;}
      const numeric=/^[1-9]\d{0,9}$/.test(String(reply.numero||""))?String(reply.numero):"";
      const trackId=/^b-track-[1-9]\d{0,9}$/.test(String(reply.trackId||""))?String(reply.trackId):numeric?"b-track-"+numeric:"";
      const delivery={sha256:sha(data),accepted:Date.now(),trackId};
      await saveJSON(receipt,delivery);
      if(verifySpotifyAudio)await assertPublishedBytes(delivery.trackId,delivery.sha256,{signal:ctl.signal});
      return {delivery,cleanup};
    }finally{
      // Do not unlink receipt.tmp until the queue accepted the outcome. A
      // complete flushed temp receipt alone can prove acceptance on restart.
      await Promise.all([part,source+".tmp",stageFile+".tmp"].map(f=>unlink(f).catch(()=>{})));
    }
  }
  try{
    if(await gaming()){paused="gaming";return;}
    if(job.kind==="manual-batch"){
      let published=0, review=0, positions=0, reused=0, verifiedTotal=0;
      const reusePath=base+".reused.json";
      const completed=await readJSON(reusePath)||{};
      const payload={id:job.id,lease:job.lease,...(verified?{verifiedRevision:job.verifiedRevision}:{})};
      for(let page=0;page!==null;){
        const batch=await q(profile,"batch-read",{...payload,page});
        if(batch.plan?.origin!==(verified?"spotify-verified":job.batchOrigin==="spotify-embed"?"spotify-embed":"manual")||!Array.isArray(batch.tracks)||!Array.isArray(batch.results)||
            batch.tracks.length!==batch.results.length||!batch.tracks.length)throw fail("Lista indipendente non valida");
        if(verified){
          const p=batch.plan;
          if(p.verifiedWindowsBatch!==true||p.verifiedRevision!==job.verifiedRevision||p.state!=="ready"||
             !Number.isInteger(p.total)||p.total<1||p.total>2200||p.received!==p.total||
             verifiedTotal&&p.total!==verifiedTotal||batch.tracks.length!==Math.min(6,p.total-page*6))throw fail("Revisione Spotify non coincidente");
          verifiedTotal=p.total;
        }
        for(const [idx,track] of batch.tracks.entries()){
          ctl.signal.throwIfAborted();
          if(++positions>2200||track.position!==page*6+idx+1)throw fail("Posizione di coda non valida");
          const prefix=base+"-"+track.position, lookupFile=prefix+".lookup.json";
          let result=batch.results[idx];
          if(verified&&result?.state==="published"&&result.audioVerified!==true)throw fail("Ricevuta Spotify senza verifica audio",true);
          const identity=sha(JSON.stringify([track.title,track.artists,track.durationMs,track.album||"",track.isrc||"",...(nativeJob?[track.id||""]:[])]));
          // The queue is authoritative after restarting on an empty disk. Seed the
          // map from its existing receipts so a later repeat never republishes.
          if(nativeJob&&result?.state==="published"&&/^b-track-[1-9]\d{0,9}$/.test(result.trackId||"")){
            completed[identity]={position:track.position,result};
          }
          // Exact repeated metadata in this same profile/batch denotes the same
          // recording after a unique licensed match. Keep both playlist positions,
          // but never send a second MP3 with a different positional ID3 tag.
          const prior=completed[identity];
          if(!result&&prior?.position<track.position&&/^b-track-[1-9]\d{0,9}$/.test(prior.result?.trackId||"")){
            result={...prior.result,detail:"Riutilizzato il file già pubblicato per la stessa registrazione."};
            await q(profile,"batch-result",{...payload,position:track.position,result:verified?{...result,reusePosition:prior.position}:result});
            reused++;
          }
          // Only a recording with pinned publication rights may reach the publisher or reserve its fence.
          const spotifySource=verified&&track.id&&!track.unavailable?pinnedLicensedSource(track,{verified:true}):null;
          if(!result&&verified&&!spotifySource){
            result={state:"review",reason:"source",detail:track.unavailable?"Posizione Spotify non disponibile.":"Nessuna fonte verificata e autorizzata per questa posizione."};
            await q(profile,"batch-result",{...payload,position:track.position,result});
          }
          // A replacement worker needs no local file/ticket to reconcile a committed receipt.
          if(!result&&[1,2].includes(job.recoverReceiptVersion)){
            ctl.signal.throwIfAborted();
            const recovered=await q(profile,"publisher-recover",{...payload,position:track.position});
            if(recovered.state==="published"&&recovered.result?.state==="published"&&
               /^b-track-[1-9]\d{0,9}$/.test(recovered.result.trackId||"")&&
               (!verified||recovered.result.audioVerified===true)&&
               (job.recoverReceiptVersion===2||/^[a-f0-9]{64}$/.test(recovered.sha256||""))){
              result=recovered.result;
              completed[identity]={position:track.position,result};
            }else if(recovered.state!=="missing")throw fail("Pubblicazione precedente in verifica. Nessun nuovo download.",true);
          }
          if(!result&&(track.unavailable||!Number.isSafeInteger(track.durationMs)||track.durationMs<250)){
            result={state:"review",detail:"Metadati insufficienti: nessun audio scaricato."};
            await q(profile,"batch-result",{...payload,position:track.position,result});
          }
          if(!result){
            if(await gaming()){paused="gaming";return;}
            await requireSpace(64*1024); // discovery checkpoint; audio budget tested at the write boundaries
            await changePhase("discovery");
            const pinned=verified?spotifySource:nativeJob?pinnedLicensedSource(track):null;
            let found=pinned?{status:"ready",authorized:pinned}:await readJSON(lookupFile);
            if(!found){
              const youtubeKey=typeof config.youtubeDataApiKey==="string"&&/^AIza[A-Za-z0-9_-]{35}$/.test(config.youtubeDataApiKey)
                ?config.youtubeDataApiKey:undefined;
              const lookup=await discoverSources({title:track.title,artists:track.artists,durationMs:track.durationMs,album:track.album,isrc:track.isrc,origin:batch.plan.origin},
                {includeVideoHints:Boolean(youtubeKey),youtubeKey,reviewVideoOnly:true,videoFallback:true,
                  includeOfficialCatalog:oidc,signal:ctl.signal});
              ctl.signal.throwIfAborted();
              if(["unavailable","error","limited","rate-limited","retry"].includes(oidc?lookup.status:lookup.commons?.status))
                throw fail("Catalogo delle fonti temporaneamente non disponibile",true);
              found={status:lookup.status,authorized:lookup.authorized,
                videoHint:lookup.youtube.status==="matched",catalogueHint:lookup.catalogue?.status==="candidate"};
              await requireSpace(64*1024);
              await saveJSON(lookupFile,found);
            }
            if(found.status==="ready"&&found.authorized){
              const source=found.authorized;
              let finished;
              try{
                const by=/^CC-BY-(3\.0|4\.0)$/.exec(source.license||"");
                const expected=by?"https://creativecommons.org/licenses/by/"+by[1]+"/":"https://creativecommons.org/publicdomain/zero/1.0/";
                const official=oidc&&officialIncompetechProof(source);
                const curated=!!pinned&&pinnedLicensedProof(source,{spotifyId:pinned.spotifyId});
                if(!curated&&!official&&(!/^[a-f0-9]{40}$/i.test(source.sha1||"")||
                   (by?source.licenseUrl!==expected||typeof source.credit!=="string"||!source.credit.trim()||
                     source.credit.length>500||/[\u0000-\u001f\u007f<>]/.test(source.credit):source.license!=="CC0-1.0")||
                   !/^https:\/\/commons\.wikimedia\.org\/wiki\/File:[^?#]+$/.test(source.sourceUrl||"")))
                  throw fail("Licenza, attribuzione o revisione non verificata");
                const receiptOnly=!curated&&!official&&commonsRecordingContradicts(track,source);
                const attribution={license:source.license,licenseUrl:expected,sourceUrl:source.sourceUrl,
                  credit:source.credit||"",changes:curated?source.changes:"Converted to MP3"};
                finished=await publishTrack(prefix,source.url,track.artists.join(", ")+" - "+track.title,
                  {...track,total:batch.plan.total,...attribution,isrc:nativeJob?source.isrc||track.isrc:track.isrc,
                    ...(curated?{provider:source.provider,bytes:source.bytes,sha256:source.sha256}:official?{}:{sha1:source.sha1.toLowerCase()})},track.position,receiptOnly);
                if(verified){
                  const confirmed=await q(profile,"publisher-recover",{...payload,position:track.position});
                  if(confirmed.state!=="published"||confirmed.result?.state!=="published"||confirmed.result.audioVerified!==true||
                     confirmed.result.trackId!==finished.delivery.trackId)throw fail("Ricevuta Spotify in attesa di verifica",true);
                  result=confirmed.result;
                }else if(finished.delivery.trackId)result={state:"published",trackId:finished.delivery.trackId,
                  detail:"Fonte "+source.license+" · affidabilità "+source.confidence+"/100 · accettato",attribution};
              }catch(e){
                if(ctl.signal.aborted||e.retry!==false)throw e;
                result={state:"review",detail:e.message};
              }
              if(finished&&!result)result={state:"review",detail:"Audio accettato, ma il servizio non ha restituito un ID verificabile."};
              if(result.state==="published"){
                completed[identity]={position:track.position,result};
                await saveJSON(reusePath,completed);
              }
              if(!verified||result.state!=="published")await q(profile,"batch-result",{...payload,position:track.position,result});
              if(finished)await finished.cleanup();
            }else{
              result={state:"review",reason:"source",detail:found.status==="ambiguous"?
                "Più corrispondenze autorizzate: serve una verifica.":
                found.catalogueHint===true?"Scheda dell’autore trovata; il file esatto non è verificato per la pubblicazione.":
                found.videoHint===true?"Video corrispondente trovato; nessun file audio verificato per la pubblicazione.":
                "Nessuna registrazione corrispondente con permesso di pubblicazione."};
              await q(profile,"batch-result",{...payload,position:track.position,result});
            }
            await unlink(lookupFile).catch(()=>{});
          }
          if(result.state==="published")published++;else review++;
        }
        if(batch.next!==null&&batch.next!==page+1)throw fail("Paginazione coda non valida");
        page=batch.next;
      }
      if(verified&&positions!==verifiedTotal)throw fail("Paginazione Spotify incompleta");
      await q(profile,"finish",{...payload,ok:true,detail:published+" disponibili · "+review+" da rivedere"+(reused?" · "+reused+" duplicati evitati":"")});
      await Promise.all([reusePath,reusePath+".tmp"].map(f=>unlink(f).catch(()=>{})));
      reportCloudOutcome(review>0?"review":"published");
      notify(published,review);
    }else{
      const done=await publishTrack(base,job.link,job.title,job.metadata);
      await q(profile,"finish",{id:job.id,lease:job.lease,ok:true,detail:"Accettato dal servizio; verifica la sincronizzazione nella libreria."});
      await done.cleanup();
      notify(1,0);
    }
  }catch(e){
    if(e?.code==="ENOSPC")paused="storage";
    if(!paused&&!lost){
      const retry=e.retry===true||e.name==="TimeoutError"||e.name==="TypeError";
      const acknowledged=await q(profile,"finish",{id:job.id,lease:job.lease,ok:false,
        retry,detail:e.retry!==undefined?e.message:"Errore durante "+phase}).catch(()=>null);
      // The queue may already have exhausted its retry budget. Don't claim a requeue.
      reportCloudOutcome(acknowledged?(retry?"retry-requested":"failure-recorded"):"settlement-unconfirmed");
    }else if(lost)reportCloudOutcome("settlement-unconfirmed");
  }finally{
    active=false;
    clearInterval(timer);
    clearInterval(gameTimer);
    clearTimeout(budget);
    if(paused&&!lost){
      const acknowledged=await q(profile,"finish",{id:job.id,lease:job.lease,paused:true,
        ...(paused==="storage"?{storage:true,detail:storageMessage}:paused==="cloud"?{cloudYield:true,detail:"Prosegue alla prossima esecuzione cloud."}:{})}).catch(()=>null);
      reportCloudOutcome(acknowledged?"paused":"settlement-unconfirmed");
    }
  }
  return paused;
}
function reportCloudOutcome(outcome){
  if(!oidc)return;
  console.log("Music Box cloud outcome:",outcome);
  if(outcome==="failure-recorded"||outcome==="settlement-unconfirmed")process.exitCode=1;
}
async function readJSON(file){return readFile(file,"utf8").then(JSON.parse).catch(()=>null);}
function validReceipt(value){
  return value&&/^[a-f0-9]{64}$/.test(value.sha256||"")&&Number.isSafeInteger(value.accepted)&&value.accepted>0&&
    (value.trackId===""||/^b-track-[1-9]\d{0,9}$/.test(value.trackId||""));
}
async function saveJSON(file,value){await writeFile(file+".tmp",JSON.stringify(value),{flush:true});await rename(file+".tmp",file);}
function notify(published,review){
  if(boot)return; // A service in session 0 must never launch a user notification script.
  if(process.platform!=="win32"||config.notifyOnCompletion!==true)return;
  exec("powershell.exe",["-NoProfile","-NonInteractive","-File",path.join(root,"notify-windows.ps1"),
    "-Published",String(published),"-Review",String(review)],{windowsHide:true,timeout:12000}).catch(()=>{});
}
if(cloud){
  const profile=config.profiles[0];
  if(!await hasSpace(64*1024))throw Error(storageMessage);
  const {job}=await q(profile,"claim",{manualBatchVersion:1,nativeFenceVersion:1});
  if(job)await downloadAndPublish(profile,job); else if(oidc)console.log("Authenticated cloud runner; no eligible job.");
}
// Optional no-op signal: the socket cannot claim work, publish, or report readiness.
function windowsWakeHints(){
  if(mode!=="--windows-service"||process.platform!=="win32"||
     process.env.MUSICBOX_WINDOWS_WAKE_HINTS!=="1"||typeof WebSocket!=="function")return null;
  const durable=process.env.MUSICBOX_WINDOWS_WAKE_DURABLE_V3==="1";
  const protocol=durable?"musicbox.runner.wake.v3":"musicbox.runner.wake.v1", received=new Map(),connected=new Map();
  const idleOptIn=durable&&process.env.MUSICBOX_WINDOWS_WAKE_IDLE_CHECK_V3==="1"&&config.profiles.length===1;
  const demandOptIn=durable&&process.env.MUSICBOX_WINDOWS_WAKE_DEMAND_V1==="1"&&config.profiles.length===1;
  let idleRequest=null;
  const validEvent=/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
  const acknowledge=entry=>{
    if(entry.ws.readyState===1)try{
      entry.ws.send(JSON.stringify({type:"ack",version:3,event:entry.event}));
    }catch{}
  };
  let pending=false,interrupt=null;
  const wake=()=>{pending=true;interrupt?.();};

  for(const profile of new Set(config.profiles)){
    const url=new URL("/v1/windows-wake",endpoint);
    url.protocol="wss:";
    url.searchParams.set("profile",profile);
    let failures=0;
    function connect(){
      let ws;
      try{
        // Native Node WebSocket rejects redirects; use only the already-validated boot origin.
        ws=new WebSocket(url,{protocols:[protocol],headers:{authorization:"Bearer "+config.runnerToken}});
      }catch{return;} // Older native runtime without headers: leave ordinary polling alone.
      let retired=false,openedAt=null;
      function retire(){
        if(retired)return;
        retired=true;clearTimeout(handshake);
        if(received.get(profile)?.ws===ws)received.delete(profile);
        if(connected.get(profile)===ws)connected.delete(profile);
        if(idleRequest?.ws===ws)idleRequest.finish(false);
        if(openedAt!==null&&performance.now()-openedAt>=35000)failures=0;
        try{ws.close();}catch{}
        // 404/denial/offline are all optional/unavailable. No fast reconnect loop.
        const backoff=Math.min(900000,35000*2**Math.min(failures++,5));
        setTimeout(connect,backoff+Math.floor(Math.random()*5000)).unref();
      }
      const handshake=setTimeout(retire,10000);
      handshake.unref();
      ws.addEventListener("open",()=>{
        if(retired)return;
        if(ws.protocol!==protocol){retire();return;}
        clearTimeout(handshake);openedAt=performance.now();connected.set(profile,ws);wake();
      },{once:true});
      ws.addEventListener("message",event=>{
        if(retired||openedAt===null||typeof event.data!=="string"||event.data.length>96)return;
        if(event.data==="mb:wake:demand:idle"&&idleRequest?.ws===ws&&idleRequest.demand){
          idleRequest.finish(true);return;
        }
        try{
          const hint=JSON.parse(event.data);
          if(hint?.type==="idle-result"&&hint.version===3&&Object.keys(hint).length===4&&
             idleRequest?.ws===ws&&hint.event===idleRequest.event&&typeof hint.idle==="boolean"){
            idleRequest.finish(hint.idle);return;
          }
          if(hint?.type!=="wake")return;
          if(idleRequest?.ws===ws)idleRequest.abandon();
          if(!durable&&hint.version===1&&Object.keys(hint).length===2){wake();return;}
          if(!durable||hint.version!==3||Object.keys(hint).length!==3||
             typeof hint.event!=="string"||!validEvent.test(hint.event))return;
          const previous=received.get(profile);
          if(previous?.event===hint.event&&previous.ws===ws){
            if(previous.accepted)acknowledge(previous);
            else if(!previous.inFlight)wake();
            return;
          }
          received.set(profile,{event:hint.event,ws,inFlight:false,accepted:false});wake();
        }catch{}
      });
      ws.addEventListener("error",retire,{once:true});
      ws.addEventListener("close",retire,{once:true});
    }
    connect();
  }
  return {
    canCheckIdle(profile,demand){return (demand?demandOptIn:idleOptIn)&&connected.get(profile)?.readyState===1;},
    demandOptIn,
    inspectIdle(profile,demand){
      const ws=connected.get(profile);
      if(!(demand?demandOptIn:idleOptIn)||ws?.readyState!==1||pending)return Promise.resolve(false);
      return new Promise(resolve=>{
        const event=randomUUID();
        const timer=setTimeout(abandon,2000);
        function abandon(){
          // A static runtime response carries no nonce. Retire on timeout
          // or interruption so a reply can never qualify another check.
          if(demand){
            if(connected.get(profile)===ws)connected.delete(profile);
            try{ws.close();}catch{}
          }
          finish(false);
        }
        function finish(ok){
          clearTimeout(timer);
          idleRequest=null;resolve(ok);
        }
        idleRequest={event,ws,finish,abandon,demand};
        try{ws.send(demand?"mb:wake:demand:ping":JSON.stringify({type:"check-idle",version:3,event}));}catch{abandon();}
      });
    },
    checkReceipt(profile){
      const entry=received.get(profile);
      if(!entry||entry.accepted)return null;
      entry.inFlight=true;
      return ok=>{
        entry.inFlight=false;
        if(!ok||received.get(profile)!==entry)return;
        entry.accepted=true;acknowledge(entry);
      };
    },
    clear(){pending=false;},
    wait(ms){
      return new Promise(resolve=>{
        let canWake=false;
        const original=setTimeout(()=>done(false),ms);
        // Coalesce bursts/initial opens without enabling a claim flood.
        const floor=setTimeout(()=>{canWake=true;interrupt();},2000);
        interrupt=()=>{if(canWake&&pending)done(true);};
        function done(event){
          clearTimeout(original);clearTimeout(floor);
          pending=false;interrupt=null;resolve(event);
        }
      });
    }
  };
}
const wakeHints=windowsWakeHints();
let next=0,lastGamingHeartbeat=0,idleSupported=false,demandSupported=false,probeIdleNext=false,demandPermitSince=0;
runnerCycle: while(!cloud){
  let wait=35000,wakeEligible=true,demandProbeStarted=null;
  const tryIdle=probeIdleNext;
  probeIdleNext=false;
  try{
    const paused=await gaming()?"gaming":!await hasSpace(64*1024)?"storage":"";
    if(paused){wakeEligible=false;idleSupported=false;demandSupported=false;}
    if(paused==="gaming"){
      // Probe for exit sooner; preserve roughly the old heartbeat rate.
      wait=6000;
      if(Date.now()-lastGamingHeartbeat>=35000){
        lastGamingHeartbeat=Date.now();
        await Promise.all(config.profiles.map(profile=>q(profile,"heartbeat",{gaming:true}).catch(()=>{})));
      }
    }else{
      lastGamingHeartbeat=0;
      for(let i=0;i<config.profiles.length;i++){
        const profile=config.profiles[(next+i)%config.profiles.length];
        if(paused){await q(profile,"heartbeat",{[paused]:true}).catch(()=>{});continue;}
        if(tryIdle&&(idleSupported||demandSupported&&performance.now()-demandPermitSince<900000)&&!paused){
          const probeStart=demandSupported?performance.now():null;
          if(await wakeHints?.inspectIdle(profile,demandSupported)){
            demandProbeStarted=probeStart;
            break;
          }
          // Re-run gaming/disk checks before the authoritative fallback.
          // probeIdleNext is already false, so this cannot repeat the socket delay.
          continue runnerCycle;
        }
        const checked=wakeHints?.checkReceipt(profile);
        const {job,claimFailed,windowsIdleCheckV3,windowsDemandV1}=await q(profile,"claim",{manualBatchVersion:1,nativeFenceVersion:1,spotifyEmbedBatchVersion:1,
           ...(wakeHints?.demandOptIn?{windowsWakeDemandV1:1}:{}),
           ...(mode==="--windows-service"&&process.platform==="win32"?{verifiedWindowsBatchVersion:1}:{})}).catch(()=>{wakeEligible=false;return {job:null,claimFailed:true};});
        checked?.(!claimFailed);
        idleSupported=windowsIdleCheckV3===true&&!job&&!claimFailed;
        demandSupported=windowsDemandV1===true&&!job&&!claimFailed;
        if(demandSupported)demandPermitSince=performance.now();
        if(job){next=(next+i+1)%config.profiles.length;if(await downloadAndPublish(profile,job)==="gaming")wait=6000;break;}
      }
    }
  }catch{wakeEligible=false;}
  if(wakeHints&&wakeEligible&&wait===35000){
    const tryIdle=(idleSupported||demandSupported&&performance.now()-demandPermitSince<900000)&&wakeHints.canCheckIdle(config.profiles[0],demandSupported);
    // Spend at most two seconds on a socket reply within the original 35s interval.
    // Start this early after every successful check, not just the first one.
    const elapsed=demandProbeStarted===null?0:performance.now()-demandProbeStarted;
    const woke=await wakeHints.wait(tryIdle?Math.max(0,33000-elapsed):wait);
    probeIdleNext=tryIdle&&!woke;
  }
  else{
    wakeHints?.clear();
    await sleep(wait);
    wakeHints?.clear();
  }
}
