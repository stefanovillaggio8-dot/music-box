import {officialIncompetechProof,pinnedLicensedSource,pinnedLicensedProof,pinnedLicensedSeed} from "./licensed-audio-policy.mjs";
import {cloudOidcProfile,verifyCloudRun,isolatedLauncherIdentity} from "./github-cloud-oidc.mjs";
import {exactPilotEnabled,readExactPilot,pilotReservationKey,pilotReservationOpen,originalExactReservation,exactRecoveryEnabled,exactRecoveryEpoch,exactClaimGeneration,isExactLauncher,isExactSecondLease,exactPublicationReplay,exactPublicationRow,exactPublicationReservation,exactPublicationLease} from "./exact-cloud-pilot.mjs";
import {EVENTS_ACTION,normalizeEventsRequest,eventsRequest} from "./recap-events.mjs";
import {RHYTHM_ACTION,normalizeRhythmRequest,rhythmRequest} from "./recap-rhythm.mjs";
import {readPublicSpotify,SpotifyPublicError} from "./spotify-public.mjs";
import {metadataEnabled,verifiedWindowsEnabled,playlistMetadataRequest,playlistMetadataAlarm,removePlaylistMetadataJob,stePkceUsesQueueStorage,VERIFIED_PLAYLIST_ORIGIN} from "./playlist-metadata-jobs.mjs";

import {STE_SPOTIFY_ENROLLMENT_ACTIONS,steSpotifyVaultEnabled,handleSteSpotifyEnrollment,steSpotifyGrantReady} from "./spotify-ste-vault.mjs";

import {BOOT_GRANT_CONTRACT,readBootRunners,issueBootGrant,isCurrentBootGrant} from "./boot-grant.mjs";

import {pushConfig,pushEndpoint,readPushSubscription,sendPush} from "./push.mjs";

const PUSH_KEY="push:v1", PUSH_LIMIT=6, PUSH_INTERVAL=30000, PUSH_TEST_INTERVAL=60000;
// A pending send can outlive a re-registration on the same endpoint. Only
// discard the exact registration that triggered the provider's 404/410.
const samePushRegistration=(a,b)=>a.endpoint===b.endpoint&&a.key===b.key&&
  a.generation===b.generation&&a.keys?.p256dh===b.keys?.p256dh&&a.keys?.auth===b.keys?.auth;
const PROFILE=/^[\p{L}\p{N}][\p{L}\p{N} _.-]{0,39}$/u;
const BODY_LIMIT=16000, LEASE_MS=180000, RETRIES=5, LIMIT=40;
const WINDOWS_READY_MS=90_000;
const windowsRecentlyReady=(pc,now)=>pc?.ready===true&&Number.isSafeInteger(pc.at)&&pc.at<=now&&now-pc.at<WINDOWS_READY_MS;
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
    const m=/^\/(?:intl-[a-z]{2}(?:-[a-z]{2})?\/)?(track|playlist)\/([A-Za-z0-9]{22})\/?$/.exec(u.pathname);
    if(m)return {kind:"spotify-"+m[1],url:"https://open.spotify.com/"+m[1]+"/"+m[2]};
    return null;
  }
  if(!allowedHosts.includes(u.hostname)||!/\.(mp3|wav|flac|ogg|m4a|opus)$/i.test(u.pathname))return null;
  return {kind:"audio",url:u.href};
}
const planID=/^[0-9a-f]{40}$/;
const planKey=id=>"plan:"+id;
const rowKey=(id,n)=>planKey(id)+":p:"+n;
const resultKey=(id,n)=>planKey(id)+":r:"+n;
const independentKey=id=>"independent-track:"+id;
const fenceEnabled=env=>env.NATIVE_PUBLISHER_FENCE_V1==="enabled";
const legacyProofFixture=()=>false;
const independentLinksEnabled=(env,profile)=>env.INDEPENDENT_TRACK_LINK_V1==="enabled"&&
  typeof profile==="string"&&PROFILE.test(profile)&&
  typeof env.INDEPENDENT_TRACK_PROFILES==="string"&&env.INDEPENDENT_TRACK_PROFILES.split(",").map(x=>x.trim()).includes(profile)&&
  (fenceEnabled(env)||legacyProofFixture(env))&&typeof env.PUBLISHER_PROOF?.lookupCommitted==="function";
async function independentAutostartRevision(env,profile,spotifyId,seed){
  if(env.INDEPENDENT_TRACK_AUTOSTART_V1!=="enabled"||
     typeof env.INDEPENDENT_TRACK_AUTOSTART_PROFILES!=="string"||
     env.INDEPENDENT_TRACK_AUTOSTART_PROFILES.trim()!=="Ste"||profile!=="Ste"||!seed)return "";
  const source=pinnedLicensedSource({...seed,id:spotifyId});
  if(!source||source.license!=="CC-BY-4.0"||!pinnedLicensedProof(source,{spotifyId})||
     !/^[a-f0-9]{64}$/.test(source.sha256)||!Number.isSafeInteger(source.bytes)||source.bytes<1)
    return "";
  // This is a revision guard, not a new token or replacement for paired auth.
  const credential=profileTokens(env)[profile];
  return hash(JSON.stringify(["independent-autostart-v1",profile,await hash(credential),spotifyId,
    seed,source.url,source.sha256,source.bytes,source.license,source.licenseUrl,source.sourceUrl,source.credit,source.changes]));
}
async function fencedRevision(plan,track){
  if(plan?.state!=="ready")return null;
  const verified=plan.origin===VERIFIED_PLAYLIST_ORIGIN;
  if(verified?!verifiedPlan(plan,plan.verifiedRevision):plan.independentTrack!==true||plan.origin!=="manual")return null;
  const source=pinnedLicensedSource(track,{verified});
  if(!source||!pinnedLicensedProof(source)||(verified&&track.id!==source.spotifyId))return null;
  return {revision:await hash(JSON.stringify([...(verified?["verified-windows-position-v1",plan.verifiedRevision,plan.snapshotId]:["native-fence-v1"]),plan.id,plan.created,plan.total,track.position,
    track.title,track.artists,track.durationMs,track.album,track.isrc||"",source.provider,source.spotifyId,
    source.url,source.sha256,source.bytes,source.license,source.licenseUrl,source.sourceUrl,source.credit,source.changes])),
    attribution:{license:source.license,licenseUrl:source.licenseUrl,sourceUrl:source.sourceUrl,credit:source.credit,changes:source.changes}};
}
const RESULT_PAGES_PER_READ=12;
const short=(v,n)=>typeof v==="string"?v.trim().slice(0,n):"";
const attributionLicenses=new Map([
  ["CC0-1.0","https://creativecommons.org/publicdomain/zero/1.0/"],
  ["CC-BY-3.0","https://creativecommons.org/licenses/by/3.0/"],
  ["CC-BY-4.0","https://creativecommons.org/licenses/by/4.0/"],
]);
function validateAttribution(data,track,{verified=false}={}){
  if(!data||typeof data!=="object"||Array.isArray(data)||!attributionLicenses.has(data.license)||
     attributionLicenses.get(data.license)!==data.licenseUrl||
     typeof data.sourceUrl!=="string"||data.sourceUrl.length>2048||
     typeof data.credit!=="string"||data.credit.length>500||/[\u0000-\u001f\u007f<>]/.test(data.credit))return null;
  const credit=data.credit.trim();
  if(data.license!=="CC0-1.0"&&!credit)return null;
  let url,filename;
  try{
    url=new URL(data.sourceUrl);
    filename=decodeURIComponent(url.pathname.slice("/wiki/File:".length));
  }catch{return null;}
  const attribution={license:data.license,licenseUrl:data.licenseUrl,sourceUrl:url.href,credit,changes:data.changes};
  if(pinnedLicensedProof(data,{receipt:true})){
    const source=pinnedLicensedSource(track,{verified});
    return source&&pinnedLicensedProof(data,{receipt:true,spotifyId:source.spotifyId})?attribution:null;
  }
  if(data.changes!=="Converted to MP3")return null;
  if(officialIncompetechProof(data))return attribution;
  if(url.origin!=="https://commons.wikimedia.org"||url.username||url.password||url.search||url.hash||
     !url.pathname.startsWith("/wiki/File:")||!filename||/[\u0000-\u001f\u007f/\\]/.test(filename)||
     !/\.(?:mp3|wav|flac|ogg|m4a|opus)$/i.test(filename))return null;
  return {license:data.license,licenseUrl:data.licenseUrl,sourceUrl:url.href,credit,changes:data.changes};
}
function cleanTrack(t,position){
  const artists=Array.isArray(t?.artists)?t.artists.slice(0,12).map(x=>short(x,80)).filter(Boolean):[];
  if(!t||t.unavailable||!short(t.title,180)||!artists.length)return {position,unavailable:true};
  const isrc=short(t.isrc,12).toUpperCase();
  const cover=/^https:\/\/i\.scdn\.co\/image\/[a-zA-Z0-9]+$/.test(t.cover||"")?t.cover:"";
  return {position,title:short(t.title,180),artists,album:short(t.album,160),cover,
    id:/^[A-Za-z0-9]{22}$/.test(t.id||"")?t.id:"",
    durationMs:Number.isInteger(t.durationMs)&&t.durationMs>0&&t.durationMs<=86400000?t.durationMs:0,
    isrc:/^[A-Z]{2}[A-Z0-9]{3}[0-9]{7}$/.test(isrc)?isrc:""};
}
function cleanManualTrack(t,position){
  if(!t||t.unavailable||!Number.isInteger(t.durationMs)||t.durationMs<=0||t.durationMs>86400000)return null;
  const {title,artists,album,durationMs,isrc}=cleanTrack(t,position);
  if(!title||!artists.length)return null;
  return {position,title,artists,album,durationMs,isrc,origin:"manual"};
}
const verifiedPlan=(plan,revision)=>plan?.origin===VERIFIED_PLAYLIST_ORIGIN&&plan.verifiedWindowsBatch===true&&
  /^[a-f0-9]{64}$/.test(revision||"")&&plan.verifiedRevision===revision;
const isLicensedPlan=plan=>["manual","spotify-embed"].includes(plan?.origin)||verifiedPlan(plan,plan?.verifiedRevision);
const recordingIdentity=track=>track?.id&&!track.unavailable?JSON.stringify([track.id,track.title,track.artists,track.album,track.durationMs,track.isrc]):null;
const batchIdentity=plan=>plan.origin==="spotify-embed"?{batchOrigin:plan.origin}:
  verifiedPlan(plan,plan.verifiedRevision)?{batchOrigin:plan.origin,verifiedRevision:plan.verifiedRevision,nativeFence:true}:{};
async function readPlanPage(tx,saved,page){
  if(!Number.isInteger(page)||page<0||page>=Math.ceil(saved.total/6))return {message:"Pagina non valida",status:400};
  const tracks=(await tx.get(rowKey(saved.id,page)))||[];
  const stored=isLicensedPlan(saved)?(await tx.get(resultKey(saved.id,page))||[]):null;
  return {data:{ok:true,plan:saved,tracks,next:(page+1)*6<saved.received?page+1:null,
    ...(stored?{results:tracks.map((_,i)=>stored[i]||null)}:{})}};
}
async function replacePlan(tx,saved,index){
  await tx.put(planKey(saved.id),saved);
  await tx.put("plan-index",index.map(x=>x.id===saved.id?saved:x));
}
// Shared by completion and recovery: same idempotency and separate transaction window.
async function retainBatchReceipt(tx,state,job,plan,position,receipt,now){
  const page=Math.floor((position-1)/6),offset=(position-1)%6;
  const previous=await tx.get(resultKey(plan.id,page))||[];
  const prior=previous[offset];
  if(prior){
    if(prior.state===receipt.state&&prior.trackId===receipt.trackId&&
       (!receipt.attribution||JSON.stringify(prior.attribution)===JSON.stringify(receipt.attribution)))
      return {data:{ok:true,id:job.id,plan,existing:true}};
    return {message:"È già stato registrato un esito diverso",status:409};
  }
  const results=Array.from({length:Math.min(6,plan.total-page*6)},(_,j)=>j===offset?receipt:previous[j]||null);
  await tx.put(resultKey(plan.id,page),results);
  if(plan.independentTrack===true&&receipt.state==="published"){
    await tx.put(independentKey(plan.id),{trackId:receipt.trackId});
  }
  const updated={...plan,[receipt.state]:plan[receipt.state]+1};
  await replacePlan(tx,updated,(await tx.get("plan-index"))||[]);
  job.until=now+LEASE_MS;state.runnerAt=now;state.runnerState="busy";
  await tx.put("v1",state);
  return {data:{ok:true,id:job.id,plan:updated}};
}
const publicPlans=index=>index.map(p=>isLicensedPlan(p)?{...p,follow:p.follow===true}:p);
async function planRequest(tx,b,now,fromMetadataAlarm=false,env){
  const index=(await tx.get("plan-index"))||[];
  const valid=typeof b.id==="string"&&planID.test(b.id);
  if(b.action==="plan-list")
    return {data:{ok:true,plans:publicPlans(index)}};
  if(!valid)return {message:"Piano non valido",status:400};
  let saved=await tx.get(planKey(b.id));
  if(b.action==="plan-create"){
    const origin=b.origin??"spotify",manual=origin==="manual",embed=origin==="spotify-embed",spotifyExport=origin==="spotify-export";
    const verified=origin===VERIFIED_PLAYLIST_ORIGIN;
    if(verified&&(!fromMetadataAlarm||!/^[a-f0-9]{64}$/.test(b.verifiedRevision||"")))
       return {message:"Origine riservata al lettore verificato",status:400};
    const ref=b.link==null?null:normalizeLink(b.link);
    const badLink=manual?b.link!=null:spotifyExport?b.link!=null&&ref?.kind!=="spotify-playlist":(embed||verified)?ref?.kind!=="spotify-playlist":!ref?.kind.startsWith("spotify");
    if(!["manual","spotify","spotify-export","spotify-embed",VERIFIED_PLAYLIST_ORIGIN].includes(origin)||badLink||
      !Number.isInteger(b.total)||b.total<(manual||embed||verified?1:0)||b.total>(embed?99:2200))
      return {message:"Metadati del piano non validi",status:400};
    if(saved){
      if((saved.origin??"spotify")!==origin||saved.total!==b.total||saved.link!==ref?.url||
         (verified&&saved.verifiedRevision!==undefined&&saved.verifiedRevision!==b.verifiedRevision))
        return {message:"Identificativo del piano già usato",status:409};
      return {data:{ok:true,plan:saved}};
    }
    if(index.length>=8)return {message:"Hai già otto piani. Rimuovine uno.",status:409};
    saved={id:b.id,title:short(b.title,160)||(manual?"Playlist indipendente":spotifyExport?"Export Spotify":"Spotify"),
      ...(manual||embed?{origin,published:0,review:0,follow:false,...(embed?{link:ref.url}:{})}:spotifyExport?{origin,...(ref?{link:ref.url}:{})}:{link:ref.url}),
      ...(verified?{origin,cover:b.cover,coverAuthorized:Boolean(b.cover),source:b.source,snapshotId:b.snapshotId,verifiedRevision:b.verifiedRevision,
         ...(b.verifiedWindowsBatch===true?{verifiedWindowsBatch:true,published:0,review:0,follow:false}:{})}:{}),
      total:b.total,created:now,received:0,state:b.total?"receiving":"ready"};
    await tx.put(planKey(b.id),saved);
    await tx.put("plan-index",[saved,...index]);
    return {data:{ok:true,plan:saved}};
  }
  if(!saved)return {message:"Piano non trovato",status:404};
  if(b.action==="plan-queue-verified-windows"){
    if(!fromMetadataAlarm||!verifiedPlan(saved,b.verifiedRevision)||saved.state!=="ready")
      return {message:"Piano verificato non eseguibile",status:409};
    const state=await tx.get("v1")||{items:[],runnerAt:0,runnerState:"online"};
    if(state.items.some(i=>i.id===saved.id))return {data:{ok:true,existing:true}};
    if(state.items.length>=LIMIT)return {message:"Coda piena",status:409};
    state.items.push({id:saved.id,planId:saved.id,title:saved.title,kind:"manual-batch",...batchIdentity(saved),state:"queued",attempts:0,created:now,at:0});
    await tx.put("v1",state);
    if(!saved.follow)await replacePlan(tx,{...saved,follow:true},index);
    return {data:{ok:true}};
  }
  if(b.action==="plan-follow"){
    if(typeof b.enabled!=="boolean")return {message:"Indica se seguire gli aggiornamenti",status:400};
    if(!isLicensedPlan(saved)||saved.state!=="ready")
      return {message:"Aggiornamento disponibile solo su un piano indipendente pronto",status:409};
    if(saved.follow!==b.enabled){
      saved={...saved,follow:b.enabled};
      await replacePlan(tx,saved,index);
    }
    return {data:{ok:true,plan:saved}};
  }
  if(b.action==="plan-results"){
    if(!isLicensedPlan(saved))return {message:"Esiti disponibili solo per i piani indipendenti",status:409};
    const windows=Math.ceil(saved.total/(6*RESULT_PAGES_PER_READ));
    if(!Number.isInteger(b.page)||b.page<0||b.page>=windows)
      return {message:"Pagina non valida",status:400};
    const first=b.page*RESULT_PAGES_PER_READ,length=Math.min(RESULT_PAGES_PER_READ,Math.ceil(saved.total/6)-first);
    const results=await Promise.all(Array.from({length},(_,i)=>tx.get(resultKey(saved.id,first+i))));
    const verified=verifiedPlan(saved,saved.verifiedRevision);
     const rows=[],outcomes=[],enhanced=saved.independentTrack===true||verified;
    for(let i=0;i<results.length;i++){
      const start=(first+i)*6;
      for(let j=0;j<Math.min(6,saved.total-start);j++){
        const position=start+j+1,receipt=results[i]?.[j];
        if(receipt?.state==="published"){
          rows.push({position,trackId:receipt.trackId});
          if(enhanced)outcomes.push({position,state:"published",trackId:receipt.trackId,...(verified?{audioVerified:receipt.audioVerified===true}:{})});
        }else if(enhanced&&receipt?.state==="review"){
          outcomes.push({position,state:receipt.reason==="source"?"unavailable":"review",detail:short(receipt.detail,150)});
        }else if(enhanced){
          outcomes.push({position,state:"pending"});
        }
      }
    }
    return {data:{ok:true,rows,...(enhanced?{outcomes,total:saved.total}:{}),...(verified?{verifiedRevision:saved.verifiedRevision}:{}),next:b.page+1<windows?b.page+1:null}};
  }
  if(b.action==="plan-remove"){
    if(isLicensedPlan(saved)){
      const state=await tx.get("v1"), job=state?.items.find(i=>i.kind==="manual-batch"&&i.planId===b.id);
      if(job&&!["cancelled","completed","error"].includes(job.state))return {message:"Annulla prima il lotto",status:409};
      if(job){
        state.items=state.items.filter(i=>i!==job);
        await tx.put("v1",state);
      }
    }
    if(saved.origin===VERIFIED_PLAYLIST_ORIGIN)await removePlaylistMetadataJob(tx,saved.id,now,env);
    for(let n=0;n<Math.ceil(saved.received/6);n++){
      await tx.delete(rowKey(b.id,n));
      if(isLicensedPlan(saved))await tx.delete(resultKey(b.id,n));
    }
    await tx.delete(planKey(b.id));await tx.put("plan-index",index.filter(x=>x.id!==b.id));
    return {data:{ok:true}};
  }
  if(b.action==="plan-read")return readPlanPage(tx,saved,b.page);
  if(b.action==="plan-write"){
    if(saved.origin===VERIFIED_PLAYLIST_ORIGIN&&!fromMetadataAlarm)
      return {message:"Elenco verificato in sola lettura",status:403};
    if(!Number.isInteger(b.page)||b.page<0||b.page>=Math.ceil(saved.total/6)||
      !Array.isArray(b.tracks)||b.tracks.length!==Math.min(6,saved.total-b.page*6))
      return {message:"Pagina non valida",status:400};
    if(b.page*6<saved.received)return {data:{ok:true,plan:saved}};
    if(b.page*6!==saved.received)return {message:"Salva prima le pagine precedenti",status:409};
    const tracks=b.tracks.map((t,i)=>(saved.origin==="manual"?cleanManualTrack:cleanTrack)(t,b.page*6+i+1));
    if(tracks.some(t=>!t))return {message:"Servono titolo, artista e durata di ogni traccia",status:400};
    await tx.put(rowKey(b.id,b.page),tracks);
    saved={...saved,received:saved.received+b.tracks.length};
    if(saved.received===saved.total)saved.state="ready";
    await replacePlan(tx,saved,index);
    return {data:{ok:true,plan:saved}};
  }
  return {message:"Azione non disponibile",status:409};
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
function profileTokens(env) {
  const values=JSON.parse(env.PROFILE_TOKENS||"{}");
  if(!values||typeof values!=="object"||Array.isArray(values))throw Error("Invalid profile configuration");
  return values;
}
function independentRecapProfile(profiles,profile) {
  const credential=profiles[profile];
  return typeof credential==="string"&&credential.length>=40&&
    Object.values(profiles).filter(value=>value===credential).length===1;
}
const recapProfiles=["Ste","Damiano","Diego","Emanuele","Thomas"];
function bootLeaseOwner(id,token){return hash(id+":"+token);}
const runnerActions=new Set(["claim","heartbeat","progress","finish","batch-read","batch-result","publish-grant","publisher-recover"]);
const allowedVerifiedRunner=(env,principal)=>!!principal&&!principal.oidc&&!cloudRunnerIds(env).has(principal.id)&&
  typeof env.VERIFIED_WINDOWS_RUNNERS==="string"&&
  env.VERIFIED_WINDOWS_RUNNERS.split(",").map(x=>x.trim()).includes(principal.id);
const bootDirectSource=link=>normalizeLink(link,["upload.wikimedia.org"])?.kind==="audio";

// This is called by the separately exported named WorkerEntrypoint, never by HTTP.
export async function checkPublisherGrant(env,claims){
  try{
    const profiles=profileTokens(env),profile=claims?.sub;
    if(typeof profile!=="string"||!PROFILE.test(profile)||!Object.hasOwn(profiles,profile)||
      (!readBootRunners(env,profiles)&&!cloudOidcProfile(env,profiles))||typeof claims.job!=="string"||!planID.test(claims.job))return false;
    const stub=env.QUEUE.get(env.QUEUE.idFromName(profile));
    const reply=await stub.fetch("https://queue.internal/",{method:"POST",
      body:JSON.stringify({action:"boot-revalidate",id:claims.job,profile,claims})});
    return reply.ok&&(await reply.json())?.valid===true;
  }catch{return false;}
}
export const steReleaseOn=(env,profile)=>profile==="Ste"&&env.LICENSED_CLOUD_STE_RELEASE_V1==="enabled";
const steCronSlot="v1:cloud-cron:last";
const steReservationOpen=(r,now)=>!!r&&/^[a-f0-9]{40}$/.test(r.id||"")&&!r.claimed&&
  Number.isSafeInteger(r.tick)&&Number.isSafeInteger(r.at)&&r.tick%60000===0&&r.tick<=r.at&&r.at<=now&&now-r.at<5*60000;
async function steQualifiedSingle(tx,row,plan){
  if(row?.kind!=="manual-batch"||row.nativeFence!==true||row.batchOrigin||row.id!==row.planId||
     plan?.id!==row.id||plan.origin!=="manual"||plan.state!=="ready"||plan.independentTrack!==true||
     plan.total!==1||plan.received!==1||plan.review!==0)return false;
  const [tracks,marker,results]=await Promise.all([
    tx.get(rowKey(row.id,0)),tx.get(independentKey(row.id)),tx.get(resultKey(row.id,0))
  ]);
  if(!Array.isArray(tracks)||tracks.length!==1||tracks[0]?.position!==1||!marker||Array.isArray(marker))return false;
  const source=pinnedLicensedSource(tracks[0]);
  if(!source||!pinnedLicensedProof(source)||(await hash("musicbox-independent-track/v1:"+source.spotifyId)).slice(0,40)!==row.id)
    return false;
  const keys=Object.keys(marker).join(","), receipt=results?.[0];
  if(keys==="status"&&marker.status==="waiting")return plan.published===0&&!receipt;
  return keys==="trackId"&&/^b-track-[1-9]\d{0,9}$/.test(marker.trackId||"")&&plan.published===1&&
    receipt?.state==="published"&&receipt.trackId===marker.trackId&&
    pinnedLicensedProof(receipt.attribution,{receipt:true,spotifyId:source.spotifyId});
}
const cloudRunnerIds=env=>new Set(String(env.LICENSED_CLOUD_BATCH_RUNNERS||"").split(",").map(id=>id.trim()).filter(Boolean));
const WINDOWS_WAKE_PATH="/v1/windows-wake", WINDOWS_WAKE_PROTOCOL="musicbox.runner.wake.v1";
const WINDOWS_WAKE_DURABLE="musicbox.runner.wake.v3", WINDOWS_WAKE_OUTBOX="windows-wake-outbox-v3";
const DEMAND_PING="mb:wake:demand:ping", DEMAND_IDLE="mb:wake:demand:idle";
const DEMAND_RECENT_PULSE_MS=42000, DEMAND_OFFER_MS=2000;
const WINDOWS_WAKE_RETRY_MS=7000, WINDOWS_WAKE_RETRIES=3;
const WINDOWS_WAKE_EVENT=/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
const WINDOWS_WAKE_TAG="windows-wake-v1", WINDOWS_WAKE_LIMIT=12;
const WINDOWS_WAKE_MESSAGE=JSON.stringify({type:"wake",version:1});
const windowsWakeMutations=new Set(["enqueue","independent-track-queue","batch-queue","batch-retry-source","retry","finish"]);
function windowsWakeRunners(env,profile){
  if(env.WINDOWS_WAKE_HINTS_V1!=="enabled"||typeof env.WINDOWS_WAKE_RUNNERS!=="string"||
     env.WINDOWS_WAKE_RUNNERS.length>500||!PROFILE.test(profile||""))return [];
  try{
    const profiles=profileTokens(env),runners=readBootRunners(env,profiles);
    if(!runners||!Object.hasOwn(profiles,profile))return [];
    const allowed=new Set(env.WINDOWS_WAKE_RUNNERS.split(",").map(x=>x.trim()).filter(Boolean));
    const cloud=cloudRunnerIds(env);
    return Object.entries(runners).filter(([id,r])=>allowed.has(id)&&!cloud.has(id)&&r.profiles.includes(profile));
  }catch{return [];}
}
async function windowsWakeHandshake(req,env,url){
  if(env.WINDOWS_WAKE_HINTS_V1!=="enabled")return {response:error("Percorso non disponibile",404)};
  if(req.headers.has("origin"))return {response:error("Origine non autorizzata",403)};
  if(req.method!=="GET"||req.headers.get("upgrade")?.toLowerCase()!=="websocket")return {response:error("Aggiornamento WebSocket richiesto",426)};
  const protocol=req.headers.get("sec-websocket-protocol");
  if(protocol!==WINDOWS_WAKE_PROTOCOL&&
     !(protocol===WINDOWS_WAKE_DURABLE&&env.WINDOWS_WAKE_DURABLE_V3==="enabled"))
    return {response:error("Protocollo non disponibile",400)};
  const profile=url.searchParams.get("profile");
  if(url.searchParams.size!==1||!PROFILE.test(profile||""))return {response:error("Richiesta non valida",400)};
  const token=req.headers.get("authorization")?.match(/^Bearer (\S+)$/i)?.[1];
  const runners=windowsWakeRunners(env,profile);
  const matches=await Promise.all(runners.map(([,r])=>secretMatch(token,r.token)));
  const found=runners[matches.indexOf(true)];
  if(!found)return {response:error("Accesso non autorizzato",401)};
  // A receipt acknowledges a profile's one coalesced outbox. Do not opt
  // multiple runners for that profile in until the receipt can be per runner.
  if(protocol===WINDOWS_WAKE_DURABLE&&runners.length!==1)return {response:error("Risveglio richiede un solo convertitore",409)};
  return {profile,runner:found[0],entry:found[1],protocol};
}
// Only the internal Service Binding may request a wake for the configured native queue.
export async function queueReady(env,tick){
  if(env.LICENSED_CLOUD_CRON_GATE_V1!=="enabled"||!isolatedLauncherIdentity(env))return {ready:false};
  const profile=cloudOidcProfile(env,profileTokens(env));
  if(!profile||!fenceEnabled(env)||typeof env.PUBLISHER_PROOF?.lookupCommitted!=="function")return {ready:false};
  const scheduledSte=!exactPilotEnabled(env);
  if(scheduledSte){
    if(!steReleaseOn(env,profile))return {ready:false};
    let publisherReady=false;
    try{publisherReady=await env.PUBLISHER_PROOF.licensedSteReady()===true;}catch{}
    if(!publisherReady){console.info("Music Box Ste schedule: publisher not ready");return {ready:false};}
  }
  const pilot=readExactPilot(env,profile,Date.now());
  if(exactPublicationReplay(pilot)){
    try{if(await env.PUBLISHER_PROOF.publicationReplayReady({profile,job:pilot.id})!==true)return {ready:false};}
    catch{return {ready:false};}
  }
  const stub=env.QUEUE.get(env.QUEUE.idFromName(profile));
  const reserve=async(windowsOfferRetry=null)=>{
    const reply=await stub.fetch("https://queue.internal/",{method:"POST",
      body:JSON.stringify({action:"cron-reserve",profile,tick,...(windowsOfferRetry?{windowsOfferRetry}:{})})});
    if(!reply.ok)throw Error("Music Box scheduling gate unavailable");
    return reply.json();
  };
  let reply=await reserve();
  if(scheduledSte&&env.WINDOWS_WAKE_DEMAND_V1==="enabled"&&Number.isInteger(reply?.windowsOfferMs)&&
     reply.windowsOfferMs>0&&reply.windowsOfferMs<=DEMAND_OFFER_MS&&planID.test(reply.windowsOfferJob||"")&&
     WINDOWS_WAKE_EVENT.test(reply.windowsOfferEvent||"")){
    // Leave the DO and the storage transaction free for the PC to claim.
    await new Promise(resolve=>setTimeout(resolve,reply.windowsOfferMs));
    reply=await reserve({job:reply.windowsOfferJob,event:reply.windowsOfferEvent});
  }
  const ready=reply?.ready===true;
  if(scheduledSte)console.info(ready?"Music Box Ste schedule: reserved":"Music Box Ste schedule: checked, no eligible reservation");
  return {ready};
}
export default {async fetch(req,env){
  const origin=req.headers.get("origin");
  if(origin&&origin!==ORIGIN)return error("Origine non autorizzata",403);
  const url=new URL(req.url),route=url.pathname;
  if(route===WINDOWS_WAKE_PATH){
    const handshake=await windowsWakeHandshake(req,env,url);
    if(handshake.response)return handshake.response;
    const stub=env.QUEUE.get(env.QUEUE.idFromName(handshake.profile));
    return stub.fetch(req);
  }
  if(req.method==="OPTIONS"){
    const response=json({ok:true});
    // Browsers may remember the permission to preflight, not the data
    // or authorization: the POST still validates origin and bearer.
    if(origin===ORIGIN&&route==="/v1"&&req.headers.get("access-control-request-method")==="POST")
      response.headers.set("access-control-max-age","300");
    return response;
  }
  if(route==="/health"&&req.method==="GET"){
    let boot=false,cloudBatch=false,cloudOidc=false,recapCredentialIsolation=false;
    try{
      const profiles=profileTokens(env);
      const runners=readBootRunners(env,profiles);
      cloudOidc=!!cloudOidcProfile(env,profiles);
      boot=!!runners||cloudOidc;
      cloudBatch=!!runners&&Object.entries(runners).some(([id,entry])=>entry.profiles.length===1&&cloudRunnerIds(env).has(id));
      recapCredentialIsolation=recapProfiles.every(profile=>independentRecapProfile(profiles,profile));
    }catch{}
    return json({ok:true,version:1,push:Boolean(await pushConfig(env)),recapRhythmEnabled:env.RECAP_RHYTHM_V1==="enabled",recapEventsEnabled:env.RECAP_EVENTS_V1==="enabled",recapCredentialIsolation,...(boot?{scopedRunnerContract:BOOT_GRANT_CONTRACT}:{}),...(cloudBatch?{licensedCloudBatch:"v1"}:{}),...(cloudOidc?{licensedCloudOidc:"v1"}:{})});
  }
  if(route!=="/v1"||req.method!=="POST")return error("Percorso non disponibile",404);
  let b,profiles;
  try{b=await smallJSON(req);profiles=profileTokens(env);}catch{return error("Richiesta non valida",400);}
  const profile=b?.profile;
  const token=req.headers.get("authorization")?.match(/^Bearer (\S+)$/i)?.[1];
  // Deployment probe credentials never authenticate a real profile or another action.
  if(profile==="__recap_probe_a"||profile==="__recap_probe_b"){
    const now=Date.now(), until=Number(env.RECAP_PROBE_UNTIL);
    if(b.action!==EVENTS_ACTION||env.RECAP_EVENTS_V1!=="enabled"||
       !Number.isSafeInteger(until)||until<=now||until-now>20*60000||
       !await secretMatch(token,env.RECAP_PROBE_TOKEN))return error("Accesso non autorizzato",401);
    const command=normalizeEventsRequest(b,now);
    if(!command)return error("Dati Recap non validi",400);
    // A real profile cannot start with "_". Only this deployment can address its fixture.
    const scope=profile+":"+await hash(env.RECAP_PROBE_TOKEN);
    const stub=env.QUEUE.get(env.QUEUE.idFromName(scope));
    return stub.fetch("https://queue.internal/",{method:"POST",body:JSON.stringify(command)});
  }
  if(typeof profile!=="string"||!PROFILE.test(profile)||!Object.hasOwn(profiles,profile))return error("Accesso non autorizzato",401);
  if(typeof b.action!=="string"||["boot-revalidate","cron-reserve"].includes(b.action))return error("Percorso non disponibile",404);
  // Never trust a principal supplied by the requester.
  delete b.bootRunner;
  const requireCloud=b.cloudBatch==="v1";
  const requireOidc=b.cloudBatch==="oidc-v1";
  delete b.cloudBatch;
  delete b.cloudOnly;
  delete b.cloudOidc;

  if(requireOidc){
    const configured=cloudOidcProfile(env,profiles);
    if(!configured||profile!==configured||!runnerActions.has(b.action))return error("Conversione cloud non attiva per questo profilo",403);
    const principal=await verifyCloudRun(token,{allowScheduled:env.LICENSED_CLOUD_OIDC_SCHEDULE_V1==="enabled",launcher:isolatedLauncherIdentity(env)});
    if(!principal)return error("Identità GitHub del convertitore non verificabile",401);
    b.cloudOnly=true;
    b.cloudOidc=true;
    b.bootRunner={id:"github-licensed-cloud",owner:await hash("gh-licensed-cloud/v1/"+profile+"/"+principal.runId+"/"+principal.attempt),
      oidc:true,validUntil:principal.until,launcher:principal.launcher===true,launchAttempt:principal.attempt};
  }else if(runnerActions.has(b.action)){
    const legacy=b.action!=="publish-grant"&&await secretMatch(token,env.RUNNER_TOKEN);
    if(!legacy){
      const runners=readBootRunners(env,profiles);
      const candidates=runners?Object.entries(runners).filter(([,entry])=>entry.profiles.includes(profile)):[];
      const matches=await Promise.all(candidates.map(([,entry])=>secretMatch(token,entry.token)));
      const principal=candidates[matches.indexOf(true)];
      if(!principal)return error("Accesso non autorizzato",401);
      const [id,entry]=principal;
      b.bootRunner={id,owner:await bootLeaseOwner(id,entry.token)};
      if(entry.profiles.length===1&&cloudRunnerIds(env).has(id))b.cloudOnly=true;
    }
    if(requireCloud&&!b.cloudOnly)return error("Convertitore cloud non abilitato per questo profilo",403);
  }else if(!await secretMatch(token,profiles[profile]))return error("Accesso non autorizzato",401);
  if(b.action===EVENTS_ACTION){
    if(env.RECAP_EVENTS_V1!=="enabled")return error("Sincronizzazione Recap completa non attiva",404);
    if(!independentRecapProfile(profiles,profile))return error("Credenziali indipendenti richieste per il Recap",403);
    const command=normalizeEventsRequest(b,Date.now());
    if(!command)return error("Dati Recap non validi",400);
    const stub=env.QUEUE.get(env.QUEUE.idFromName(profile));
    return stub.fetch("https://queue.internal/",{method:"POST",body:JSON.stringify(command)});
  }
  if(b.action===RHYTHM_ACTION){
    if(env.RECAP_RHYTHM_V1!=="enabled")return error("Sincronizzazione Recap non attiva",404);
    const command=normalizeRhythmRequest(b,Date.now());
    if(!command)return error("Dati Recap non validi",400);
    const stub=env.QUEUE.get(env.QUEUE.idFromName(profile));
    return stub.fetch("https://queue.internal/",{method:"POST",body:JSON.stringify(command)});
  }
  if(b.action==="push-status"){
    const cfg=await pushConfig(env);
    return json({ok:true,enabled:!!cfg,publicKey:cfg?.publicKey||""});
  }
  if(b.action==="push-subscribe"){
    const cfg=await pushConfig(env);
    if(!cfg)return error("Notifiche push non configurate",503);
    const subscription=await readPushSubscription(b.subscription);
    if(!subscription)return error("Iscrizione push non valida o browser non supportato",400);
    b.subscription={...subscription,key:cfg.publicKey};
  }
  if((b.action==="push-unsubscribe"||b.action==="push-test")&&!pushEndpoint(b.endpoint))return error("Iscrizione push non valida",400);
  if(STE_SPOTIFY_ENROLLMENT_ACTIONS.has(b.action)){
    // This lane is separate from bearer capabilities for the Windows runner.
    if(origin!==ORIGIN||!steSpotifyVaultEnabled(env,profile))return error("Collegamento Spotify di Ste non attivo",404);
    if(!independentRecapProfile(profiles,profile))return error("Credenziali indipendenti richieste",403);
    const stub=env.QUEUE.get(env.QUEUE.idFromName(profile));
    return stub.fetch("https://queue.internal/",{method:"POST",body:JSON.stringify({
      action:b.action,profile,binder:await hash("musicbox:ste-oauth:v1:"+token),state:b.state,code:b.code,ticket:b.ticket
    })});
  }
  if(b.action==="independent-track-preview"){
    if(!independentLinksEnabled(env,profile)||!independentRecapProfile(profiles,profile))return error("Collegamento indipendente non attivo",404);
    const ref=normalizeLink(b.link);
    const id=ref?.kind==="spotify-track"?ref.url.split("/").pop():"";
    const seed=pinnedLicensedSeed(id);
    if(!id)return error("Incolla un link diretto a un brano Spotify.",400);
    if(!seed)return json({ok:true,preview:{trackId:id,sourceStatus:"unavailable"}});
    const autoRevision=await independentAutostartRevision(env,profile,id,seed);
    return json({ok:true,preview:{recording:{...seed,id,position:1},license:"CC BY 4.0",origin:"artist",
      ...(autoRevision?{autoAllowed:true,autoRevision}:{})}});
  }
  if(["playlist-metadata-request","playlist-metadata-status"].includes(b.action)){
    if(!metadataEnabled(env,profile))return error("Importazione metadati non attiva",404);
    if(!independentRecapProfile(profiles,profile))return error("Credenziali indipendenti richieste",403);
    const stub=env.QUEUE.get(env.QUEUE.idFromName(profile));
    return stub.fetch("https://queue.internal/",{method:"POST",body:JSON.stringify({action:b.action,profile,link:b.link,id:b.id,rights:b.rights===true&&verifiedWindowsEnabled(env,profile)})});
  }
  if(b.action==="spotify-preview"){
    const link=normalizeLink(b.link);
    if(!link?.kind.startsWith("spotify-"))return error("Incolla un link di un brano o di una playlist Spotify",400);
    if(link.kind==="spotify-playlist"&&metadataEnabled(env,profile)&&independentRecapProfile(profiles,profile))
      return json({ok:true,preview:{kind:"playlist",url:link.url,title:"Playlist Spotify",cover:"",
        complete:false,total:null,tracks:[],method:"verified-queue",playlistMetadataAuto:true,
         ...(verifiedWindowsEnabled(env,profile)?{verifiedWindowsBatch:true}:{})}});
    try{
      return json({ok:true,preview:await readPublicSpotify(link.url,env)});
    }
    catch(e){
      if(e instanceof SpotifyPublicError&&[400,404,429,502,503,504].includes(e.status))return error(e.message,e.status);
      return error("Anteprima Spotify momentaneamente non disponibile",502);
    }
  }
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
  constructor(ctx,env){this.ctx=ctx;this.env=env;this.demandEpoch=0;}
  async acceptWindowsWake(req,url){
    const handshake=await windowsWakeHandshake(req,this.env,url);
    if(handshake.response)return handshake.response;
    const {profile,runner,entry,protocol}=handshake;
    if(this.ctx.id?.toString()!==this.env.QUEUE.idFromName(profile).toString())
      return error("Profilo non autorizzato",403);
    if(typeof this.ctx.acceptWebSocket!=="function")return error("Risveglio Windows non disponibile",503);
    const owner=await bootLeaseOwner(runner,entry.token);
    const tag=WINDOWS_WAKE_TAG+":"+runner;
    const existing=this.ctx.getWebSockets(tag);
    if(existing.length||this.ctx.getWebSockets(WINDOWS_WAKE_TAG).length>=WINDOWS_WAKE_LIMIT)
      return error("Troppe connessioni Windows",429);
    const [client,server]=Object.values(new WebSocketPair());
    this.ctx.acceptWebSocket(server,[WINDOWS_WAKE_TAG,tag]);
    server.serializeAttachment({profile,runner,owner,protocol});
    if(protocol===WINDOWS_WAKE_DURABLE)
      this.ctx.waitUntil(this.notifyWindowsWake(profile,{only:server}).catch(()=>{}));
    return new Response(null,{status:101,webSocket:client,headers:{"sec-websocket-protocol":protocol,"cache-control":"no-store"}});
  }
  async webSocketMessage(ws,message){
    const session=ws.deserializeAttachment();
    let ack;
    // A runtime auto-response intercepts this only while the queue is certified
    // empty. If it reaches JS, say nothing: the runner falls back to HTTP.
    if(message===DEMAND_PING&&session?.protocol===WINDOWS_WAKE_DURABLE&&this.demandConfigured(session.profile))return;
    if(session?.protocol===WINDOWS_WAKE_DURABLE&&this.env?.WINDOWS_WAKE_DURABLE_V3==="enabled"&&
       typeof message==="string"&&message.length<=96){
      try{ack=JSON.parse(message);}catch{}
      if(ack?.type==="check-idle"&&ack.version===3&&typeof ack.event==="string"&&WINDOWS_WAKE_EVENT.test(ack.event)&&
         Object.keys(ack).length===3&&await this.windowsWakeSessionIsCurrent(session,session.profile)&&
         this.windowsIdleCheckAllowed(session.profile,session.runner)){
        const idle=await this.ctx.storage.transaction(async tx=>{
          const state=await tx.get("v1");
          if(!state||state.runnerState!=="online"||
             state.items.some(row=>row.state==="queued"||row.state==="active"))return false;
          // Same readiness markers as a native HTTP claim. No lease, retry,
          // pending transition, or privileged work is processed here.
          const now=Date.now();
          state.runnerAt=now;state.windowsPresence={at:now,ready:true};
          if(fenceEnabled(this.env))state.nativeWindowsPresence={at:now,ready:true};
          await tx.put("v1",state);
          return true;
        });
        if(ws.readyState===1)try{ws.send(JSON.stringify({type:"idle-result",version:3,event:ack.event,idle}));}catch{}
        return;
      }
      if(ack?.type==="ack"&&ack.version===3&&typeof ack.event==="string"&&WINDOWS_WAKE_EVENT.test(ack.event)&&
         Object.keys(ack).length===3&&await this.windowsWakeSessionIsCurrent(session,session.profile)){
        // A receipt can acknowledge only the exact pending generation. It is not a lease
        // or a presence update and can never authorize or change a job.
        await this.ctx.storage.transaction(async tx=>{
          const pending=await tx.get(WINDOWS_WAKE_OUTBOX);
          if(pending?.profile===session.profile&&pending.event===ack.event)await tx.delete(WINDOWS_WAKE_OUTBOX);
        });
        return;
      }
    }
    if(ws.readyState===1)try{ws.close(1008,"Hints only");}catch{}
  }
  webSocketClose(ws,code){
    if(ws.readyState!==3&&code!==1006)try{ws.close();}catch{}
  }
  webSocketError(ws){
    if(ws.readyState===1)try{ws.close(1011,"Connection closed");}catch{}
  }
  windowsIdleCheckAllowed(profile,runner){
    if(this.env?.WINDOWS_WAKE_IDLE_CHECK_V3!=="enabled"||this.env?.WINDOWS_WAKE_DURABLE_V3!=="enabled")return false;
    const allowed=windowsWakeRunners(this.env,profile);
    return allowed.length===1&&allowed[0][0]===runner;
  }
  demandConfigured(profile){
    return this.env?.WINDOWS_WAKE_DEMAND_V1==="enabled"&&this.env?.WINDOWS_WAKE_DURABLE_V3==="enabled"&&
      windowsWakeRunners(this.env,profile).length===1;
  }
  demandSocket(profile,owner){
    const runner=windowsWakeRunners(this.env,profile)[0]?.[0];
    if(!owner||!runner)return null;
    return (this.ctx.getWebSockets?.(WINDOWS_WAKE_TAG+":"+runner)||[]).find(ws=>{
      const s=ws.deserializeAttachment();
      return ws.readyState===1&&s?.protocol===WINDOWS_WAKE_DURABLE&&s.profile===profile&&s.owner===owner;
    })??null;
  }
  async demandPulseIsRecent(profile,owner,now){
    const socket=this.demandSocket(profile,owner);
    if(!socket||!await this.windowsWakeSessionIsCurrent(socket.deserializeAttachment(),profile))return false;
    const at=this.ctx.getWebSocketAutoResponseTimestamp?.(socket)?.getTime();
    return Number.isFinite(at)&&at<=now&&now-at<DEMAND_RECENT_PULSE_MS;
  }
  invalidateDemand(profile){
    const pair=this.ctx.getWebSocketAutoResponse?.();
    if(!this.demandConfigured(profile)&&pair?.getRequest?.()!==DEMAND_PING)return;
    this.demandEpoch++;
    this.ctx.setWebSocketAutoResponse?.();
  }
  async certifyDemandEmpty({profile,owner,epoch}){
    if(!this.demandConfigured(profile)||typeof this.ctx.blockConcurrencyWhile!=="function")return;
    await this.ctx.blockConcurrencyWhile(async()=>{
      const state=await this.ctx.storage.get("v1");
      if(this.demandEpoch!==epoch||state?.windowsDemandOwner!==owner||
         state.items.some(r=>r.state==="queued"||r.state==="active")||!this.demandSocket(profile,owner))return;
      this.ctx.setWebSocketAutoResponse(new WebSocketRequestResponsePair(DEMAND_PING,DEMAND_IDLE));
    });
  }
  async windowsWakeSessionIsCurrent(session,profile,runners=new Map(windowsWakeRunners(this.env,profile))){
    const runner=runners.get(session?.runner);
    return session?.profile===profile&&runner&&
      (session.protocol!==WINDOWS_WAKE_DURABLE||runners.size===1&&this.env?.WINDOWS_WAKE_DURABLE_V3==="enabled")&&
      session.owner===await bootLeaseOwner(session.runner,runner.token);
  }
  async recordWindowsWake(tx,profile,now){
    if(this.env?.WINDOWS_WAKE_DURABLE_V3!=="enabled"||windowsWakeRunners(this.env,profile).length!==1)return;
    this.invalidateDemand(profile);
    const pending={profile,event:crypto.randomUUID(),attempt:0,due:now+WINDOWS_WAKE_RETRY_MS,
      ...(this.demandConfigured(profile)?{created:now}:{})};
    await tx.put(WINDOWS_WAKE_OUTBOX,pending);
    const prior=await tx.getAlarm();
    if(prior===null||prior>pending.due)await tx.setAlarm(pending.due);
  }
  async notifyWindowsWake(profile,{only=null,retry=false}={}){
    if(this.env?.WINDOWS_WAKE_HINTS_V1!=="enabled"||typeof this.ctx.getWebSockets!=="function")return;
    const sockets=only?[only]:this.ctx.getWebSockets(WINDOWS_WAKE_TAG);
    if(!sockets.length)return;
    const runners=new Map(windowsWakeRunners(this.env,profile)),valid=[];
    for(const ws of sockets){
      try{
        const session=ws.deserializeAttachment();
        if(await this.windowsWakeSessionIsCurrent(session,profile,runners))valid.push([ws,session.protocol]);
        else if(ws.readyState===1)ws.close(1008,"Scope changed");
      }catch{}
    }
    if(!valid.length)return;
    const durable=this.env?.WINDOWS_WAKE_DURABLE_V3==="enabled"&&valid.some(([,protocol])=>protocol===WINDOWS_WAKE_DURABLE);
    const pending=durable?await this.ctx.storage.get(WINDOWS_WAKE_OUTBOX):null;
    // The transaction has returned; await the disk flush before network I/O.
    await this.ctx.storage.sync();
    for(const [ws,protocol] of valid)if(ws.readyState===1)try{
      if(protocol===WINDOWS_WAKE_DURABLE){
        if(pending?.profile===profile)ws.send(JSON.stringify({type:"wake",version:3,event:pending.event}));
      }else if(!retry&&!only)ws.send(WINDOWS_WAKE_MESSAGE);
    }catch{}
  }
  async retryWindowsWake(now){
    if(this.env?.WINDOWS_WAKE_DURABLE_V3!=="enabled"||this.env?.WINDOWS_WAKE_HINTS_V1!=="enabled")return;
    const sockets=(this.ctx.getWebSockets?.(WINDOWS_WAKE_TAG)||[]).some(ws=>
      ws.readyState===1&&ws.deserializeAttachment()?.protocol===WINDOWS_WAKE_DURABLE);
    const pending=await this.ctx.storage.transaction(async tx=>{
      const row=await tx.get(WINDOWS_WAKE_OUTBOX);
      if(!row||!Number.isSafeInteger(row.due))return null;
      if(row.due>now){
        const prior=await tx.getAlarm();
        if(prior===null||prior>row.due)await tx.setAlarm(row.due);
        return null;
      }
      const attempt=row.attempt+1;
      const due=sockets&&attempt<WINDOWS_WAKE_RETRIES?now+WINDOWS_WAKE_RETRY_MS:null;
      await tx.put(WINDOWS_WAKE_OUTBOX,{...row,attempt,due});
      if(due!==null){
        const prior=await tx.getAlarm();
        if(prior===null||prior>due)await tx.setAlarm(due);
      }
      return sockets?row:null;
    });
    if(pending)await this.notifyWindowsWake(pending.profile,{retry:true});
  }
  scheduleWindowsWake(profile){
    if(this.env?.WINDOWS_WAKE_HINTS_V1==="enabled"&&typeof this.ctx.waitUntil==="function")
      this.ctx.waitUntil(this.notifyWindowsWake(profile).catch(()=>{}));
  }
  async recoverPublisher(b){
    const proof=this.env.PUBLISHER_PROOF;
    if(typeof proof?.lookupCommitted!=="function")return error("Recupero pubblicazione non attivo",404);
    if(!planID.test(b.id||"")||!Number.isInteger(b.position)||b.position<1||b.position>2200||
       typeof b.lease!=="string"||!PROFILE.test(b.profile||"")||
       (this.ctx.id?.name&&this.ctx.id.name!==b.profile))return error("Richiesta non valida",400);
    const snapshot=async(tx,now)=>{
      const state=await tx.get("v1"),job=state?.items.find(i=>i.id===b.id);
      const verified=job?.batchOrigin===VERIFIED_PLAYLIST_ORIGIN;
       if(job?.kind!=="manual-batch"||(job.batchOrigin&&!verified)||job.state!=="active"||job.until<=now||job.lease!==b.lease||
         (job.bootRunner?.owner||"")!==(b.bootRunner?.owner||"")||
         (job.bootRunner?.oidc&&job.bootRunner.validUntil<=now))return null;
      const plan=await tx.get(planKey(job.planId));
      if(plan?.id!==b.id||plan.state!=="ready"||b.position>plan.total||
         (verified?(!verifiedWindowsEnabled(this.env,b.profile)||!verifiedPlan(plan,b.verifiedRevision)||job.verifiedRevision!==b.verifiedRevision||
           !allowedVerifiedRunner(this.env,job.bootRunner)||!allowedVerifiedRunner(this.env,b.bootRunner)||b.cloudOnly):plan.origin!=="manual"))return null;
      const page=Math.floor((b.position-1)/6),offset=(b.position-1)%6;
      const track=(await tx.get(rowKey(plan.id,page)))?.[offset];
      const existing=(await tx.get(resultKey(plan.id,page)))?.[offset];
      if(!track||track.position!==b.position)return null;
      const fenced=job.nativeFence===true;
      const approved=fenced?await fencedRevision(plan,track):null;
      if(fenced&&(!fenceEnabled(this.env)||!approved||!Number.isSafeInteger(job.claimGeneration)||job.claimGeneration<1))return null;
      if(!fenced&&!legacyProofFixture(this.env))return null;
      const revision=approved?.revision??await hash(JSON.stringify([plan.id,plan.created,plan.total,track.title,track.artists,track.durationMs,
        track.album||"",track.isrc||"",track.id||""]));
      const scope={profile:b.profile,job:b.id,position:b.position,revision};
      const privateScope=fenced?{...scope,generation:job.claimGeneration,leaseHash:await hash(job.lease)}:scope;
      return {scope,privateScope,approved,state,job,plan,track,existing,verified};
    };
    const observed=(await this.ctx.storage.transaction(async tx=>{
      const s=await snapshot(tx,Date.now());return s&&!s.existing?{scope:s.scope,privateScope:s.privateScope,approved:s.approved,track:s.track,independent:s.plan.independentTrack,verified:s.verified}:null;
    }));
    if(!observed)return error("Invio non più attivo",409);
    const {scope,track}=observed;
    // Never call a remote publisher or read bytes while holding the queue transaction.
    let evidence;
    try{evidence=await proof.lookupCommitted(observed.privateScope);}catch{return error("Ricevuta del publisher non verificabile",503);}
    let receipt;
    if(evidence?.state==="published"){
      const matches=Object.entries(scope).every(([key,value])=>evidence[key]===value);
      const attribution=validateAttribution(observed.approved?.attribution??evidence.attribution,track,{verified:observed.verified});
      if(!matches||!attribution||(observed.independent===true&&!pinnedLicensedProof(attribution,{receipt:true}))||
         evidence.audioVerified!==true||evidence.catalogVerified!==true||
         (!observed.approved&&!/^[a-f0-9]{64}$/.test(evidence.sha256||""))||!/^b-track-[1-9]\d{0,9}$/.test(evidence.trackId||""))
        return error("Ricevuta del publisher non verificabile",503);
      receipt={state:"published",trackId:evidence.trackId,attribution,detail:"Pubblicazione già verificata. Nessuna seconda conversione.",
        ...(observed.verified?{audioVerified:true}:{})};
    }else if(!["missing","pending"].includes(evidence?.state))return error("Ricevuta del publisher non verificabile",503);
    const result=await this.ctx.storage.transaction(async tx=>{
      const now=Date.now(),s=await snapshot(tx,now);
      if(!s||s.existing||s.scope.revision!==scope.revision)return {status:409,message:"Invio non più attivo"};
      if(!receipt)return {data:{ok:true,state:evidence.state}};
      const saved=await retainBatchReceipt(tx,s.state,s.job,s.plan,b.position,receipt,now);
      return saved.data?{data:{ok:true,state:"published",result:receipt,...(!observed.approved?{sha256:evidence.sha256}:{})}}:saved;
    });
    return result.data?json(result.data):error(result.message,result.status);
  }
  async alarm(){
    // Both lanes share the object's single alarm. Always run the existing
    // metadata lane, even when there is no Windows event or it has failed.
    try{await this.retryWindowsWake(Date.now());}
    finally{
      const profile=await playlistMetadataAlarm({storage:this.ctx.storage,env:this.env,planRequest,digest:hash,
        recordWake:(tx,profile,now)=>this.recordWindowsWake(tx,profile,now)});
      if(profile)this.scheduleWindowsWake(profile);
    }
  }
  async fetch(req){
    const url=new URL(req.url);
    if(url.pathname===WINDOWS_WAKE_PATH)return this.acceptWindowsWake(req,url);
    const b=await req.json(),now=Date.now();
    if(STE_SPOTIFY_ENROLLMENT_ACTIONS.has(b.action)){
      if(this.ctx.id?.name&&this.ctx.id.name!==b.profile)return error("Profilo non autorizzato",403);
      const r=await handleSteSpotifyEnrollment({...b,storage:this.ctx.storage,env:this.env});
      return r.data?json(r.data):error(r.message,r.status);
    }
    if(["playlist-metadata-request","playlist-metadata-status"].includes(b.action)){
      if(this.ctx.id?.name&&this.ctx.id.name!==b.profile)return error("Profilo non autorizzato",403);
      if(b.action==="playlist-metadata-request"&&stePkceUsesQueueStorage(this.env,b.profile)&&
         !await steSpotifyGrantReady({storage:this.ctx.storage,env:this.env}))
        return error("Collega Spotify una volta per il profilo Ste.",409);
      const r=await playlistMetadataRequest({storage:this.ctx.storage,env:this.env,body:b,normalizeLink});
      return r.data?json(r.data):error(r.message,r.status);
    }
    if(b.action==="publisher-recover")return this.recoverPublisher(b);
    const cfg=b.action==="finish"||b.action==="push-test"?await pushConfig(this.env):null;
    if(b.action==="push-test")return this.testPush(b.endpoint,cfg,now);
    const result=await this.ctx.storage.transaction(async tx=>{
      if(b.action===RHYTHM_ACTION)return rhythmRequest(tx,b,now);
      if(b.action===EVENTS_ACTION)return eventsRequest(tx,b,now);
      if(b.action==="push-subscribe"||b.action==="push-unsubscribe"){
        const record=await tx.get(PUSH_KEY)||{subscriptions:[],at:{}};
        if(b.action==="push-subscribe"){
          const incoming=b.subscription;
          const sameKey=record.subscriptions.filter(s=>s.key===incoming.key&&s.endpoint!==incoming.endpoint);
          if(sameKey.length>=PUSH_LIMIT)return {message:"Limite dispositivi con avvisi raggiunto",status:409};
          record.subscriptions=[...sameKey,{...incoming,generation:crypto.randomUUID()}];
        }else record.subscriptions=record.subscriptions.filter(s=>s.endpoint!==b.endpoint);
        await tx.put(PUSH_KEY,record);
        return {data:{ok:true}};
      }
      let pushKind="";
      if(typeof b.action==="string"&&b.action.startsWith("plan-"))return planRequest(tx,b,now,false,this.env);
      const state=await tx.get("v1")||{items:[],runnerAt:0,runnerState:"online"};
      const items=state.items;
      const demandEnabled=this.demandConfigured(b.profile);
      const demandOwner=demandEnabled?state.windowsDemandOwner:null;
      const pilotMode=exactPilotEnabled(this.env);
      const pilot=(pilotMode&&isolatedLauncherIdentity(this.env)&&cloudOidcProfile(this.env,profileTokens(this.env))===b.profile&&
        (!this.ctx.id?.name||this.ctx.id.name===b.profile))?readExactPilot(this.env,b.profile,now):null;
      const recovery=!!pilot&&exactRecoveryEnabled(this.env);
      const publicationReplay=recovery&&exactPublicationReplay(pilot);
      const replayKey=id=>planKey(id)+":publication-replay-v1";
      const publicationReview=async row=>{
        if(!publicationReplay||!exactPublicationRow(pilot,row)||await tx.get(replayKey(row.id)))return null;
        const marker=await tx.get(independentKey(row.id));
        if(!marker||typeof marker!=="object"||Object.keys(marker).join(",")!=="status"||marker.status!=="waiting")return null;
        const plan=await tx.get(planKey(row.id));
        if(plan?.id!==row.id||plan.total!==1||plan.received!==1||plan.published!==0||plan.review!==1||
           plan.origin!=="manual"||plan.state!=="ready"||plan.independentTrack!==true||plan.created!==row.created)return null;
        const result=(await tx.get(resultKey(row.id,0)))?.[0];
        if(!result||Object.keys(result).sort().join(",")!=="detail,state"||result.state!=="review"||
           result.detail!=="Pubblicazione HTTP 403")return null;
        const track=(await tx.get(rowKey(row.id,0)))?.[0];
        // Preserve the single recording already authorized by the exact pilot; no expansion.
        const spotifyId="1YegteVYwNgUU3s702praI";
        if(track?.position!==1||(track.id&&track.id!==spotifyId)||pinnedLicensedSource(track)?.spotifyId!==spotifyId||
           (await hash("musicbox-independent-track/v1:"+spotifyId)).slice(0,40)!==row.id||
           !await fencedRevision(plan,track))return null;
        return {plan,result};
      };
      const restorePrePublishReview=async row=>{
        if(!exactPublicationLease(row)||row.phase==="publish")return;
        const archive=await tx.get(replayKey(row.id)),plan=await tx.get(planKey(row.id));
        if(!archive?.result||plan?.published!==0||plan?.review!==0||(await tx.get(resultKey(row.id,0)))?.[0])return;
        await tx.put(resultKey(row.id,0),[archive.result]);
        await replacePlan(tx,{...plan,review:1},await tx.get("plan-index")||[]);
      };
      if(recovery&&b.id===pilot.id&&["retry","batch-retry-source"].includes(b.action))
        return {message:"Il lavoro ha già una finestra di ripresa riservata",status:409};
      const settleExpiredSecond=async()=>{
        const expired=items.filter(row=>(isExactSecondLease(row)||exactPublicationLease(row))&&Number.isSafeInteger(row.until)&&row.until<=now);
        for(const row of expired){
          await restorePrePublishReview(row);
          row.state="error";row.at=now;row.finished=now;
          row.detail="Tentativo cloud scaduto; verifica l'eventuale ricevuta prima di riprovare.";
          delete row.lease;delete row.bootRunner;
        }
        if(expired.length)await tx.put("v1",state);
      };
      if(b.action==="cron-reserve"){
        if(this.env.LICENSED_CLOUD_CRON_GATE_V1!=="enabled"||!isolatedLauncherIdentity(this.env)||
           cloudOidcProfile(this.env,profileTokens(this.env))!==b.profile||
           (this.ctx.id?.name&&this.ctx.id.name!==b.profile)||
           !fenceEnabled(this.env)||typeof this.env.PUBLISHER_PROOF?.lookupCommitted!=="function"||
           !Number.isSafeInteger(b.tick)||b.tick%60000!==0||b.tick>now||now-b.tick>5*60000)
          return {data:{ready:false}};
        await settleExpiredSecond();
        if(items.some(r=>r.state==="active"&&!(r.until<=now))||
           (pilotMode?(!pilot||b.tick<pilot.from||pilot.until-now<210000):(!steReleaseOn(this.env,b.profile)||!demandOwner&&windowsRecentlyReady(state.nativeWindowsPresence,now))))
          return {data:{ready:false}};
        for(const row of items){
          const replay=await publicationReview(row);
          const generation=replay?3:publicationReplay?0:pilotMode?exactClaimGeneration(pilot,row,now,recovery):0;
          if((pilotMode&&!generation)||
             row.nativeFence!==true||row.kind!=="manual-batch"||row.batchOrigin||
             (!replay&&!((row.state==="queued"&&row.at<=now)||(row.state==="active"&&row.until<=now&&row.attempts<RETRIES))))continue;
          const plan=await tx.get(planKey(row.planId));
          if(plan?.id!==row.planId||plan.origin!=="manual"||plan.state!=="ready"||plan.independentTrack!==true)continue;
          if(pilotMode?plan.total!==1:!await steQualifiedSingle(tx,row,plan))continue;
          // Retain the same production slot and one-use reservation semantics.
          const slot=pilotMode?pilotReservationKey:steCronSlot;
          const last=await tx.get(slot);
          if(pilotMode?(generation===3?!exactPublicationReservation(pilot,last,now,b.tick):
             generation===2?!originalExactReservation(pilot,last,b.tick):last?.id===pilot.id):last&&(last.tick>=b.tick||now-last.at<8*60000))
            return {data:{ready:false}};
          if(!pilotMode&&demandOwner){
            if(b.windowsOfferRetry&&b.windowsOfferRetry.job!==row.id)return {data:{ready:false}};
            if(await this.demandPulseIsRecent(b.profile,demandOwner,now)){
              const offer=await tx.get(WINDOWS_WAKE_OUTBOX);
              const pendingOffer=offer?.profile===b.profile&&WINDOWS_WAKE_EVENT.test(offer.event||"")&&
                Number.isSafeInteger(offer.created)&&offer.created<=now&&now-offer.created<DEMAND_RECENT_PULSE_MS;
              if(pendingOffer&&b.windowsOfferRetry?.event!==offer.event){
                // If work changed while we waited, don't apply consent for an old generation.
                if(b.windowsOfferRetry)return {data:{ready:false}};
                return {data:{ready:false,windowsOfferMs:DEMAND_OFFER_MS,windowsOfferJob:row.id,
                  windowsOfferEvent:offer.event},demandOffer:true};
              }
            }
          }
          await tx.put(slot,{tick:b.tick,at:now,...(pilotMode?{id:pilot.id,from:pilot.from,until:pilot.until}:{id:row.id}),
            ...(recovery?{generation}:{})});
          return {data:{ready:true}};
        }
        return {data:{ready:false}};
      }
      const save=async data=>{
        if(items.some(row=>row.state==="queued"||row.state==="active"))this.invalidateDemand(b.profile);
        await tx.put("v1",state);
        const wake=this.env?.WINDOWS_WAKE_HINTS_V1==="enabled"&&windowsWakeMutations.has(b.action)&&
          items.some(row=>row.state==="queued"&&row.at<=now)&&!items.some(row=>row.state==="active"&&row.until>now);
        if(wake)await this.recordWindowsWake(tx,b.profile,now);
        return wake?{data,wake:true}:{data};
      };
      // cloudOnly is set by the authenticated ingress, not by a client payload.
      const noteWindows=ready=>{
        if(b.cloudOnly)return;
        state.windowsPresence={at:now,ready};
        if(b.bootRunner&&b.nativeFenceVersion===1&&fenceEnabled(this.env))
          state.nativeWindowsPresence={at:now,ready};
      };
      const i=items.find(r=>r.id===b.id);
      const makeRoom=()=>{
        if(items.length<LIMIT)return true;
        const old=items.findIndex(r=>["completed","cancelled"].includes(r.state));
        if(old<0)return false;
        items.splice(old,1);
        return true;
      };
      const hasLease=()=>i?.state==="active"&&i.until>now&&typeof b.lease==="string"&&b.lease===i.lease&&
        (i.bootRunner?.owner||"")===(b.bootRunner?.owner||"");
      if(b.action==="publish-grant"||b.action==="boot-revalidate"){
        const revalidate=b.action==="boot-revalidate";
        if(!revalidate&&(!b.bootRunner||!hasLease()))return {message:"Invio non più attivo",status:409};
        const principal=i?.bootRunner;
        if(i?.exactRecovery?.publicationReplay===true&&(!publicationReplay||pilot.id!==i.id||!exactPublicationLease(i)))
          return revalidate?{data:{valid:false}}:{message:"Finestra di pubblicazione chiusa",status:409};
        if(!principal||i.kind==="audio"&&!bootDirectSource(i.link)){
          return revalidate?{data:{valid:false}}:{message:"Invio non più attivo",status:409};
        }
        if(principal.oidc){
          if(cloudOidcProfile(this.env,profileTokens(this.env))!==b.profile||
             !Number.isSafeInteger(principal.validUntil)||principal.validUntil<=now)
            return revalidate?{data:{valid:false}}:{message:"Identità del convertitore scaduta",status:409};
        }else if(revalidate){
          const runners=readBootRunners(this.env,profileTokens(this.env));
          const current=runners&&Object.hasOwn(runners,principal.id)?runners[principal.id]:null;
          if(!current?.profiles.includes(b.profile)||await bootLeaseOwner(principal.id,current.token)!==principal.owner)
            return {data:{valid:false}};
        }
        const position=revalidate?b.claims?.position:b.position;
        const plan=i.kind==="manual-batch"?await tx.get(planKey(i.planId)):null;
        let positionPending=false;
        if(plan&&Number.isInteger(position)&&position>=1&&position<=plan.total){
          const receipts=await tx.get(resultKey(i.planId,Math.floor((position-1)/6)));
          positionPending=!receipts?.[(position-1)%6];
        }
        let fence;
        if(i.nativeFence===true){
          const track=positionPending?(await tx.get(rowKey(plan.id,Math.floor((position-1)/6))))?.[(position-1)%6]:null;
          const approved=fenceEnabled(this.env)&&await fencedRevision(plan,track);
          if(!approved||!Number.isSafeInteger(i.claimGeneration)||i.claimGeneration<1)
            return revalidate?{data:{valid:false}}:{message:"Fonte non verificata",status:409};
          fence={revision:approved.revision,generation:i.claimGeneration,leaseHash:await hash(i.lease)};
        }
        const verifiedWindowsAllowed=i.batchOrigin===VERIFIED_PLAYLIST_ORIGIN&&verifiedWindowsEnabled(this.env,b.profile)&&
           allowedVerifiedRunner(this.env,principal)&&
           (revalidate||b.verifiedRevision===i.verifiedRevision);
         const context={profile:b.profile,verifiedWindowsAllowed,
           row:principal.oidc?{...i,until:Math.min(i.until,principal.validUntil)}:i,plan,positionPending,fence};
        if(revalidate)return {data:{valid:await isCurrentBootGrant(this.env,b.claims,context,now)}};
        const grant=await issueBootGrant(this.env,b,context,now);
        return grant.ok?{data:grant}:{message:"Autorizzazione di pubblicazione non disponibile",status:grant.status};
      }
      if(b.action==="list"){
        const liveDemand=demandOwner&&await this.demandPulseIsRecent(b.profile,demandOwner,now)&&
          !items.some(row=>row.state==="queued"||row.state==="active");
        const queue={ok:true,runner:liveDemand?"online":now-state.runnerAt>90000?"offline":state.runnerState,
          items:items.map(({lease,link,bootRunner,exactRecovery,...r})=>r)};
        // The same authorized profile/transaction supplies both read-only views.
        if(b.includePlans===true)queue.plans=publicPlans((await tx.get("plan-index"))||[]);
        return {data:queue};
      }
      if(b.action==="independent-track-queue"){
        if(!independentLinksEnabled(this.env,b.profile)||(this.ctx.id?.name&&this.ctx.id.name!==b.profile)||!independentRecapProfile(profileTokens(this.env),b.profile))
          return {message:"Collegamento indipendente non attivo",status:404};
        const auto=Object.hasOwn(b,"autoStart")||Object.hasOwn(b,"autoRevision");
        if(auto&&(b.autoStart!==true||typeof b.autoRevision!=="string"||!/^[a-f0-9]{64}$/.test(b.autoRevision)||Object.hasOwn(b,"rights")))
          return {message:"Autorizzazione automatica non valida",status:400};
        if(!auto&&b.rights!==true)return {message:"Conferma i diritti sulla copia audio",status:400};
        const link=normalizeLink(b.link);
        const spotifyId=link?.kind==="spotify-track"?link.url.split("/").pop():"";
        const seed=pinnedLicensedSeed(spotifyId);
        if(!seed)return {message:"Non c’è una fonte verificata per questo brano indipendente.",status:422};
        if(auto&&(b.link!==link.url||b.autoRevision!==await independentAutostartRevision(this.env,b.profile,spotifyId,seed)))
          return {message:"Importazione automatica non autorizzata per questo brano",status:403};
        const id=(await hash("musicbox-independent-track/v1:"+spotifyId)).slice(0,40);
        const stored=await tx.get(independentKey(id));
        if(stored?.trackId)return {data:{ok:true,id,state:"completed",trackId:stored.trackId,existing:true}};
        const current=items.find(r=>r.id===id);
        const plan=await tx.get(planKey(id));
        if(current&&plan?.independentTrack===true&&current.kind==="manual-batch"&&current.planId===id)
          return {data:{ok:true,id,state:current.state,existing:true}};
        // A stopped or deleted request with unproven publication is not a new job.
        // Leave recovery to the existing journal rather than producing a duplicate.
        if(stored||plan||current)return {message:"Una richiesta precedente per questa registrazione è ancora da verificare.",status:409};
        const index=(await tx.get("plan-index"))||[];
        if(index.length>=8||!makeRoom())return {message:"Coda o piani pieni",status:409};
        const row=cleanManualTrack(seed,1);
        const ready={id,title:row.title,origin:"manual",state:"ready",total:1,received:1,created:now,published:0,review:0,follow:this.env.INDEPENDENT_TRACK_FOLLOW_V1==="enabled",independentTrack:true};
        await tx.put(independentKey(id),{status:"waiting"});
        await tx.put(planKey(id),ready);
        await tx.put(rowKey(id,0),[row]);
        await tx.put("plan-index",[ready,...index]);
        items.push({id,planId:id,kind:"manual-batch",title:row.title,state:"queued",attempts:0,created:now,at:0,
          ...(fenceEnabled(this.env)?{nativeFence:true}:{})});
        return save({ok:true,id,state:"queued"});
      }else if(b.action==="enqueue"){
        let metadata;
        if(b.planId||b.position){
          if(!planID.test(b.planId||"")||!Number.isInteger(b.position)||b.position<1)return {message:"Traccia Spotify non valida",status:400};
          const plan=await tx.get(planKey(b.planId));
          const rows=await tx.get(rowKey(b.planId,Math.floor((b.position-1)/6)));
          const track=rows?.[(b.position-1)%6];
          if((plan?.origin??"spotify")!=="spotify"||plan?.state!=="ready"||!track?.title)
            return {message:"Traccia Spotify non disponibile per l’associazione",status:400};
          metadata=track;b.title=track.artists.join(", ")+" - "+track.title;
        }
        if(i)return {data:{ok:true,id:i.id,state:i.state,existing:true}};
        if(!makeRoom())return {message:"Coda piena",status:409};
        items.push({id:b.id,title:b.title,kind:b.kind,link:b.link,state:"queued",attempts:0,created:now,at:0,...(metadata?{metadata,planId:b.planId}:{} )});
      }else if(b.action==="batch-queue"){
        if(typeof b.id!=="string"||!planID.test(b.id)||b.rights!==true)
          return {message:"Piano non valido o diritti non confermati",status:400};
        const plan=await tx.get(planKey(b.id));
        if(!isLicensedPlan(plan)||plan.state!=="ready")return {message:"Piano indipendente non disponibile",status:404};
         if(plan.origin===VERIFIED_PLAYLIST_ORIGIN&&(!verifiedWindowsEnabled(this.env,b.profile)||!verifiedPlan(plan,b.verifiedRevision)))
           return {message:"Revisione verificata non disponibile per questo profilo",status:409};
         if(i){
          if(i.kind!=="manual-batch"||i.planId!==b.id)return {message:"Identificativo già usato",status:409};
          return {data:{ok:true,id:i.id,state:i.state,existing:true}};
        }
        if(plan.published+plan.review===plan.total)return {data:{ok:true,id:b.id,state:"completed",existing:true}};
        if(!makeRoom())return {message:"Coda piena",status:409};
        if((plan.origin==="spotify-embed"||plan.origin===VERIFIED_PLAYLIST_ORIGIN)&&!plan.follow)await replacePlan(tx,{...plan,follow:true},(await tx.get("plan-index"))||[]);
        items.push({id:b.id,planId:b.id,title:plan.title,kind:"manual-batch",...batchIdentity(plan),state:"queued",attempts:0,created:now,at:0});
         return save({ok:true,id:b.id,state:"queued"});
      }else if(b.action==="batch-retry-source"){
        const plan=planID.test(b.id||"")?await tx.get(planKey(b.id)):null;
        if(!isLicensedPlan(plan)||plan.state!=="ready"||plan.origin===VERIFIED_PLAYLIST_ORIGIN||!Number.isInteger(b.position)||b.position<1||b.position>plan.total||
           i&&(i.kind!=="manual-batch"||!["completed","error","cancelled","queued"].includes(i.state)))
          return {message:"Ricerca non riattivabile in questo momento",status:409};
        const page=Math.floor((b.position-1)/6),offset=(b.position-1)%6;
        const receipts=await tx.get(resultKey(b.id,page))||[];
        const previous=receipts[offset];
        if(previous?.state!=="review"||previous.reason!=="source")
          return {message:"Non è una traccia in attesa di una sorgente",status:409};
        if(!i&&!makeRoom())return {message:"Coda piena",status:409};
        receipts[offset]=null;
        await tx.put(resultKey(b.id,page),receipts);
        const refreshed={...plan,review:Math.max(0,plan.review-1)};
        await replacePlan(tx,refreshed,(await tx.get("plan-index"))||[]);
        if(i){i.state="queued";i.at=0;i.attempts=0;i.detail="";}
        else items.push({id:b.id,planId:b.id,title:plan.title,kind:"manual-batch",...(plan.origin==="spotify-embed"?{batchOrigin:plan.origin}:{}),state:"queued",attempts:0,created:now,at:0});
        return save({ok:true,id:b.id,plan:refreshed});
      }else if(b.action==="batch-read"||b.action==="batch-result"){
        if(i?.kind!=="manual-batch"||!hasLease())return {message:"Lotto non più attivo",status:409};
        const plan=await tx.get(planKey(i.planId));
        if(!isLicensedPlan(plan)||plan.state!=="ready")return {message:"Piano indipendente non disponibile",status:404};
        const verified=plan.origin===VERIFIED_PLAYLIST_ORIGIN;
         if(verified&&(!verifiedWindowsEnabled(this.env,b.profile)||!verifiedPlan(plan,b.verifiedRevision)||i.verifiedRevision!==b.verifiedRevision||
           !allowedVerifiedRunner(this.env,b.bootRunner)||b.cloudOnly))return {message:"Revisione verificata non disponibile",status:409};
         if(b.action==="batch-read")return readPlanPage(tx,plan,b.page);
        if(!Number.isInteger(b.position)||b.position<1||b.position>plan.total||
          !["published","review"].includes(b.result?.state))return {message:"Esito non valido",status:400};
        const trackId=b.result.trackId;
         if(verified&&b.result.state==="published"){
           const prior=b.result.reusePosition;
           if(!Number.isInteger(prior)||prior<1||prior>=b.position)return {message:"Serve ricevuta verificata del publisher",status:409};
           const oldPage=Math.floor((prior-1)/6),oldOffset=(prior-1)%6;
           const previous=(await tx.get(resultKey(plan.id,oldPage)))?.[oldOffset];
           const oldTrack=(await tx.get(rowKey(plan.id,oldPage)))?.[oldOffset];
           const thisTrack=(await tx.get(rowKey(plan.id,Math.floor((b.position-1)/6))))?.[(b.position-1)%6];
           const identity=recordingIdentity(thisTrack);
           if(!previous||previous.state!=="published"||previous.audioVerified!==true||previous.trackId!==trackId||!identity||identity!==recordingIdentity(oldTrack))
             return {message:"Riuso non verificato per questa posizione",status:409};
           return retainBatchReceipt(tx,state,i,plan,b.position,{...previous,detail:"Riutilizzato lo stesso MP3 verificato."},now);
         }
         if(b.result.state==="published"&&(typeof trackId!=="string"||!/^b-track-[1-9]\d{0,9}$/.test(trackId)))
          return {message:"Identificativo del brano non valido",status:400};
        const sourceTrack=b.result.attribution===undefined?null:
          (await tx.get(rowKey(plan.id,Math.floor((b.position-1)/6))))?.[(b.position-1)%6];
        const attribution=b.result.attribution===undefined?undefined:validateAttribution(b.result.attribution,sourceTrack);
        if((b.result.attribution!==undefined&&(!attribution||b.result.state!=="published"))||
           (plan.independentTrack===true&&b.result.state==="published"&&!pinnedLicensedProof(attribution,{receipt:true})))
          return {message:"Attribuzione audio non valida",status:400};
        const receipt={state:b.result.state,detail:short(b.result.detail,150),
          ...(b.result.state==="published"?{trackId}:{} ),...(attribution?{attribution}:{}),
          ...(b.result.state==="review"&&b.result.reason==="source"?{reason:"source"}:{})};
        return retainBatchReceipt(tx,state,i,plan,b.position,receipt,now);
      }else if(b.action==="heartbeat"){
        state.runnerAt=now;
        state.runnerState=b.storage===true?"storage":b.gaming?"gaming":"online";
        noteWindows(b.storage!==true&&!b.gaming);
      }else if(b.action==="claim"){
        const isolated=b.cloudOidc===true&&b.bootRunner?.launcher===true;
        const pilotClaim=pilotMode&&isolated;
        const steClaim=!pilotMode&&(isolated||(b.cloudOidc===true&&steReleaseOn(this.env,b.profile)));
        const general=steClaim?await tx.get(steCronSlot):null;
        if(steClaim&&(!steReleaseOn(this.env,b.profile)||!isolatedLauncherIdentity(this.env)||
           !isExactLauncher(b.bootRunner)||!steReservationOpen(general,now)))
          return {data:{ok:true,job:null}};
        await settleExpiredSecond();
        const reservation=pilotClaim?await tx.get(pilotReservationKey):null;
        if(pilotClaim&&(!pilot||b.bootRunner?.launchAttempt!=="1"||!pilotReservationOpen(reservation,pilot,now)||
           (recovery&&(!isExactLauncher(b.bootRunner)||!(publicationReplay?[3]:[1,2]).includes(reservation.generation))))){
          return {data:{ok:true,job:null}};
        }
        const nativeClient=!b.cloudOnly&&!b.cloudOidc&&b.bootRunner&&b.nativeFenceVersion===1&&
          windowsWakeRunners(this.env,b.profile)[0]?.[0]===b.bootRunner.id;
        if(!pilotMode&&demandEnabled&&nativeClient&&b.windowsWakeDemandV1===1&&
           typeof this.ctx.setWebSocketAutoResponse==="function"&&typeof WebSocketRequestResponsePair==="function"&&
           this.demandSocket(b.profile,b.bootRunner.owner)&&!items.some(row=>row.state==="queued"||row.state==="active")){
          const owner=b.bootRunner.owner;
          if(state.windowsDemandOwner!==owner){
            state.windowsDemandOwner=owner;
            await tx.put("v1",state);
          }
          return {data:{ok:true,job:null,windowsDemandV1:true},armDemand:{profile:b.profile,owner,epoch:this.demandEpoch}};
        }
        if(demandOwner&&!b.cloudOnly&&!b.cloudOidc&&(!nativeClient||b.windowsWakeDemandV1!==1)){
          delete state.windowsDemandOwner;
          this.invalidateDemand(b.profile);
        }
        noteWindows(true);
        // A hosted poll cannot mark the Windows service online or mutate a legacy batch.
        if(!b.cloudOidc){state.runnerAt=now;state.runnerState="online";}
        const expired=pilotClaim?[]:items.filter(r=>r.state==="active"&&r.until<=now&&(!b.cloudOidc||r.nativeFence===true)&&
          (!steClaim||r.id===general.id)&&!(recovery&&r.id===pilot.id));
        for(const row of expired){
          row.state=row.attempts<RETRIES?"queued":"error";row.at=now;row.detail="Connessione al PC interrotta";delete row.lease;delete row.bootRunner;
        }
        const idle=async (more={})=>{
          const idleOverSocket=!b.cloudOnly&&!b.cloudOidc&&b.bootRunner&&b.nativeFenceVersion===1&&
            state.runnerState==="online"&&!items.some(row=>row.state==="queued"||row.state==="active")&&
            this.windowsIdleCheckAllowed(b.profile,b.bootRunner.id);
          const data={ok:true,job:null,...more,...(idleOverSocket?{windowsIdleCheckV3:true}:{})};
          return b.cloudOidc&&!expired.length?{data}:save(data);
        };
        if(items.some(r=>r.state==="active"&&(!b.cloudOidc||!(r.until<=now))&&
           !(recovery&&r.id===pilot.id&&Number.isSafeInteger(r.until)&&r.until<=now)))return idle();
        const pc=b.cloudOidc?state.nativeWindowsPresence:state.windowsPresence;
        // The demand experiment is only for the existing fenced scheduled
        // Ste lane. Generic hosted runners keep the legacy arbitration.
        if(b.cloudOnly&&!pilotClaim&&!(steClaim&&demandOwner)&&windowsRecentlyReady(pc,now))
          return idle({deferred:"windows-ready"});
        const generation=recovery?reservation?.generation:1;
        const replayRow=pilotClaim&&generation===3?items.find(r=>r.id===pilot.id):null;
        const replay=replayRow&&b.bootRunner.owner!==pilot.rejectedOwner&&b.bootRunner.owner!==replayRow.exactRecovery?.firstOwner?
          await publicationReview(replayRow):null;
        const row=items.find(r=>(pilotClaim?(generation===3?!!replay&&r===replayRow:
          exactClaimGeneration(pilot,r,now,recovery)===generation&&(generation!==2||r.exactRecovery.firstOwner!==b.bootRunner.owner)):
          r.id!==pilot?.id&&r.state==="queued"&&r.at<=now&&(!steClaim||r.id===general.id))&&
          (r.kind!=="manual-batch"||b.manualBatchVersion===1)&&
          (!r.nativeFence||(!!b.bootRunner&&b.nativeFenceVersion===1&&fenceEnabled(this.env)&&
            typeof this.env.PUBLISHER_PROOF?.lookupCommitted==="function"))&&
          (r.batchOrigin!=="spotify-embed"||b.spotifyEmbedBatchVersion===1)&&
           (r.batchOrigin!==VERIFIED_PLAYLIST_ORIGIN||b.verifiedWindowsBatchVersion===1&&allowedVerifiedRunner(this.env,b.bootRunner)&&!b.cloudOnly&&
            verifiedWindowsEnabled(this.env,b.profile))&&
          (!b.cloudOnly||r.kind==="manual-batch"&&!r.batchOrigin)&&
          (!b.cloudOidc||r.nativeFence===true)&&
          (!b.bootRunner||r.kind==="manual-batch"||r.kind==="audio"&&bootDirectSource(r.link)));
        if(!row)return idle();
        if(steClaim){
          if(!await steQualifiedSingle(tx,row,await tx.get(planKey(row.planId))))return idle();
          await tx.put(steCronSlot,{...general,claimed:true});
        }
        if(pilotClaim&&recovery&&generation===1)row.exactRecovery={from:pilot.from,until:pilot.until,firstOwner:b.bootRunner.owner};
        else if(pilotClaim&&recovery&&generation===2)row.exactRecovery.resumed=true;
        else if(pilotClaim&&replay&&generation===3){
          await tx.put(replayKey(row.id),{result:replay.result,finished:row.finished,detail:row.detail,
            generation:row.claimGeneration,priorWindow:{from:pilot.rejectedFrom,until:pilot.rejectedUntil}});
          await tx.put(resultKey(row.id,0),[null]);
          await replacePlan(tx,{...replay.plan,review:0},await tx.get("plan-index")||[]);
          row.exactRecovery.publicationReplay=true;
        }
        row.lease=crypto.randomUUID();row.state="active";row.until=now+LEASE_MS;row.attempts++;row.phase=row.kind==="manual-batch"?"discovery":"download";
        state.runnerAt=now;state.runnerState="busy";
        if(b.bootRunner)row.bootRunner=b.bootRunner;
        const claimVerified=row.batchOrigin===VERIFIED_PLAYLIST_ORIGIN;
         const claimedPlan=row.kind==="manual-batch"&&(!row.batchOrigin||claimVerified)?await tx.get(planKey(row.planId)):null;
        if(row.nativeFence===true){
          if((claimVerified?!verifiedPlan(claimedPlan,row.verifiedRevision)||claimedPlan.state!=="ready":claimedPlan?.independentTrack!==true)||
              !fenceEnabled(this.env)||(pilotClaim&&(claimedPlan.id!==row.id||
             claimedPlan.origin!=="manual"||claimedPlan.state!=="ready"||claimedPlan.total!==1)))
            return {message:"Fonte non verificata",status:409};
          row.claimGeneration=(row.claimGeneration||0)+1;
        }
        const {bootRunner,nativeFence,claimGeneration,exactRecovery,...job}=row;
        if(nativeFence)job.recoverReceiptVersion=2;
        else if(job.kind==="manual-batch"&&!job.batchOrigin&&legacyProofFixture(this.env)&&typeof this.env.PUBLISHER_PROOF?.lookupCommitted==="function")
          job.recoverReceiptVersion=1;
        return save({ok:true,job});
      }else{
        if(!i)return {message:"Richiesta non trovata",status:404};
        if(["progress","finish"].includes(b.action)){
          if(!hasLease())return {message:"Invio non più attivo",status:409};
          if(b.action==="progress"){
            i.until=now+LEASE_MS;state.runnerAt=now;state.runnerState="busy";
            noteWindows(true);
            if(["discovery","download","conversion","publish"].includes(b.phase))i.phase=b.phase;
          }else{
            let review=0;
            if(b.ok===true&&i.kind==="manual-batch"){
              const plan=await tx.get(planKey(i.planId));
              if(!plan||plan.published+plan.review!==plan.total)
                return {message:"Il lotto contiene ancora tracce senza esito",status:409};
              review=plan.review;
            }
            if(b.ok!==true)await restorePrePublishReview(i);
            const scopedRetry=isExactSecondLease(i)||exactPublicationLease(i)||(recovery&&exactRecoveryEpoch(pilot,i)&&isExactLauncher(i.bootRunner));
            const firstRetry=scopedRetry&&i.attempts===1&&i.claimGeneration===1&&
              i.bootRunner.owner===i.exactRecovery.firstOwner&&b.ok===false&&b.retry===true&&b.paused!==true;
            if(firstRetry)i.exactRecovery.retry=true;
            i.state=scopedRetry?(b.ok===true?"completed":firstRetry?"queued":"error"):
              b.ok===true?"completed":b.paused===true?"queued":b.retry===true&&i.attempts<RETRIES?"queued":"error";
            if(i.state==="completed")pushKind=i.kind==="manual-batch"?(review>0?"action":"ready"):"completed";
            if(i.state==="error")pushKind="action";
            if(b.paused===true&&!scopedRetry)i.attempts=Math.max(0,i.attempts-1);
            i.at=now+(i.state==="queued"&&b.paused!==true?Math.min(300000,10000*2**(i.attempts-1)):0);
            i.detail=String(b.detail||"").slice(0,150);i.finished=now;delete i.lease;delete i.bootRunner;
            noteWindows(b.paused!==true);
            state.runnerAt=now;state.runnerState=b.paused===true?(b.storage===true?"storage":b.cloudOnly&&b.cloudYield===true?"online":"gaming"):"online";
          }
        }else if(b.action==="cancel"){
          if(!["queued","error","paused"].includes(i.state))return {message:"Non puoi annullare un invio in corso o completato",status:409};
          i.state="cancelled";
        }else if(b.action==="pause"&&i.state==="queued")i.state="paused";
        else if(b.action==="retry"&&i.exactRecovery?.publicationReplay!==true&&["error","paused","cancelled"].includes(i.state)){
          i.state="queued";i.at=0;i.attempts=0;i.detail="";
        }else return {message:"Azione non disponibile",status:409};
      }
      const response=await save({ok:true,id:b.id});
      if(cfg&&pushKind){
        const record=await tx.get(PUSH_KEY);
        const recipients=record?.subscriptions.filter(s=>s.key===cfg.publicKey)||[];
        if(recipients.length&&now-(record.at[pushKind]||0)>=PUSH_INTERVAL){
          record.at[pushKind]=now;
          await tx.put(PUSH_KEY,record);
          response.push={kind:pushKind,recipients};
        }
      }
      return response;
    });
    if(result.armDemand)await this.certifyDemandEmpty(result.armDemand);
    if(result.demandOffer&&typeof this.ctx.waitUntil==="function")
      this.ctx.waitUntil(this.notifyWindowsWake(b.profile,{retry:true}).catch(()=>{}));
    if(result.wake)this.scheduleWindowsWake(b.profile);
    if(cfg&&result.push&&this.ctx.waitUntil)
      this.ctx.waitUntil(this.deliverPush(result.push,cfg).catch(()=>{}));
    return result.data?json(result.data):error(result.message,result.status);
  }
  async testPush(endpoint,cfg,now){
    if(!cfg)return error("Notifiche push non configurate",503);
    // Reserve the per-profile cooldown transactionally before external I/O.
    // Attempts consume the same budget on every device, even after re-subscription.
    const result=await this.ctx.storage.transaction(async tx=>{
      const record=await tx.get(PUSH_KEY);
      const sub=record?.subscriptions.find(s=>s.endpoint===endpoint&&s.key===cfg.publicKey);
      if(!sub)return {status:404};
      const last=record.at?.test;
      if(Number.isFinite(last)&&now-last<PUSH_TEST_INTERVAL)return {status:429};
      record.at={...record.at,test:now};
      await tx.put(PUSH_KEY,record);
      return {sub};
    });
    if(result.status===404)return error("Attiva le notifiche su questo dispositivo prima della prova",404);
    if(result.status===429)return error("Aspetta un minuto prima di riprovare",429);
    const status=await sendPush(result.sub,"test",cfg);
    if(status===404||status===410){
      await this.ctx.storage.transaction(async tx=>{
        const record=await tx.get(PUSH_KEY);
        if(!record)return;
        const old=result.sub;
        record.subscriptions=record.subscriptions.filter(s=>!samePushRegistration(s,old));
        await tx.put(PUSH_KEY,record);
      });
      return error("Iscrizione scaduta: riattiva le notifiche su questo dispositivo",404);
    }
    if(status<200||status>=300)return error("Il servizio notifiche non ha accettato la prova",502);
    return json({ok:true,accepted:true});
  }
  async deliverPush({kind,recipients},cfg){
    const stale=(await Promise.all(recipients.map(async sub=>{
      const status=await sendPush(sub,kind,cfg);
      return status===404||status===410?sub:null;
    }))).filter(Boolean);
    if(!stale.length)return;
    await this.ctx.storage.transaction(async tx=>{
      const record=await tx.get(PUSH_KEY);
      if(!record)return;
      record.subscriptions=record.subscriptions.filter(s=>!stale.some(old=>samePushRegistration(s,old)));
      await tx.put(PUSH_KEY,record);
    });
  }
}
