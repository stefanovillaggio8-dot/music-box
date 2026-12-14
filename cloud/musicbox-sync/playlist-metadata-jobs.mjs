// Production integration candidate. Metadata only; no audio acquisition.
// Requires a separately approved and explicitly configured trusted service.
import { makeSteSpotifyVault, steSpotifyVaultEnabled, steSpotifyGrantEpoch } from "./spotify-ste-vault.mjs";

const JOB_KEY="playlist-metadata-jobs:v1", MAX_JOBS=8, MAX_ATTEMPTS=3, LEASE_MS=120000;
export const VERIFIED_PLAYLIST_ORIGIN="spotify-verified";
const TRACK_ID=/^[A-Za-z0-9]{22}$/, PLAN_ID=/^[a-f0-9]{40}$/;
const SOURCE=/^[a-z0-9][a-z0-9-]{0,63}$/;
const canonicalLink=id=>"https://open.spotify.com/playlist/"+id;
const PKCE_SOURCE="spotify-web-api-pkce";
const boundPkceVault=env=>typeof env.SPOTIFY_PKCE_VAULT?.read==="function"&&typeof env.SPOTIFY_PKCE_VAULT?.compareAndSwap==="function";
export const stePkceUsesQueueStorage=(env,profile)=>env.PLAYLIST_METADATA_SOURCE===PKCE_SOURCE&&
  !boundPkceVault(env)&&steSpotifyVaultEnabled(env,profile);
const hasPkceBinding=(env,profile)=>env.SPOTIFY_PKCE_METADATA_V1==="enabled"&&
  /^[a-f0-9]{32}$/i.test(env.SPOTIFY_CLIENT_ID||"")&&
  (boundPkceVault(env)||steSpotifyVaultEnabled(env,profile))&&
  typeof env.SPOTIFY_METADATA_RIGHTS?.authorize==="function";
export function metadataEnabled(env,profile){
  return env?.PLAYLIST_METADATA_V1==="enabled"&&SOURCE.test(env.PLAYLIST_METADATA_SOURCE||"")&&
    typeof profile==="string"&&typeof env.PLAYLIST_METADATA_PROFILES==="string"&&
    env.PLAYLIST_METADATA_PROFILES.split(",").map(s=>s.trim()).includes(profile)&&
    (env.PLAYLIST_METADATA_SOURCE===PKCE_SOURCE?hasPkceBinding(env,profile):typeof env.PLAYLIST_METADATA_PROVIDER?.getVerifiedPlaylist==="function");
}
export async function readConfiguredMetadataPlaylist(env,request,fetcher=fetch,storage){
  if(!metadataEnabled(env,request?.profile))throw Error("Metadata provider not available");
  if(env.PLAYLIST_METADATA_SOURCE!==PKCE_SOURCE)return env.PLAYLIST_METADATA_PROVIDER.getVerifiedPlaylist(request);
  // Lazy imports leave the Windows runner and every other provider independent of this opt-in.
  const [{createSpotifyAuthorizedReader},{createSpotifyPkceTokenSource}]=await Promise.all([
    import("./spotify-authorized-reader.mjs"),import("./spotify-pkce-token-source.mjs")]);
  const profile=request.profile;
  const vault=boundPkceVault(env)?env.SPOTIFY_PKCE_VAULT:profile==="Ste"?makeSteSpotifyVault({storage,env}):null;
  const tokenSource=createSpotifyPkceTokenSource({profile,clientId:env.SPOTIFY_CLIENT_ID,vault,fetcher});
  const reader=createSpotifyAuthorizedReader({profile,tokenSource,
    authorize:input=>env.SPOTIFY_METADATA_RIGHTS.authorize(input),fetcher});
  return reader.getVerifiedPlaylist(request);
}
export function verifiedWindowsEnabled(env,profile){
  let credentials;
  try{credentials=JSON.parse(env.PROFILE_TOKENS||"{}");}catch{return false;}
  const value=credentials?.[profile];
  return typeof value==="string"&&value.length>=40&&!Array.isArray(credentials)&&
    Object.values(credentials).filter(x=>x===value).length===1&&metadataEnabled(env,profile)&&env.VERIFIED_WINDOWS_SPOTIFY_V1==="enabled"&&
    env.NATIVE_PUBLISHER_FENCE_V1==="enabled"&&env.VERIFIED_WINDOWS_PUBLISHER_CONTRACT==="position-fence-v1"&&
    typeof env.VERIFIED_WINDOWS_SPOTIFY_PROFILES==="string"&&
    env.VERIFIED_WINDOWS_SPOTIFY_PROFILES.split(",").map(s=>s.trim()).includes(profile)&&
    typeof env.VERIFIED_WINDOWS_RUNNERS==="string"&&env.VERIFIED_WINDOWS_RUNNERS.trim()!==""&&
    typeof env.PUBLISHER_PROOF?.lookupCommitted==="function"&&env.BOOT_GRANTS_ENABLED==="true";
}
const visible=j=>j?{id:j.id,state:j.state,attempts:j.attempts,total:j.total??null,
  planId:j.state==="ready"?j.planId:null,received:j.received??0,error:j.error??null,metadataOnly:true,audioPublished:false}:null;
const result=(status,error)=>({status,message:error});
function text(v,max){
  if(typeof v!=="string"||!v.trim()||v.trim().length>max||/[\u0000-\u001f\u007f]/.test(v))throw Error("Invalid metadata");
  return v.trim();
}
function cover(v){
  if(!v)return "";
  if(typeof v!=="string"||!/^https:\/\/i\.scdn\.co\/image\/[a-zA-Z0-9]+$/.test(v)||v.length>320)throw Error("Invalid cover");
  return v;
}
export function normalizeVerifiedPlaylist(data,id,source){
  if(!data||data.id!==id||data.kind!=="playlist"||data.source!==source||data.complete!==true||
     !Number.isInteger(data.total)||data.total<1||data.total>2200||!Array.isArray(data.tracks)||
     data.tracks.length!==data.total)throw Error("Incomplete provider result");
  // A local hash or two matching reads does not establish a provider revision.
  // The separately trusted binding must attest the revision and the exact source link.
  if(data.link!==canonicalLink(id)||data.immutableRevisionProven!==true||data.qaOnly===true)
    throw Error("Unverified provider result");
  const snapshotId=text(data.snapshotId,256),title=text(data.title,160);
  const playlistCover=data.coverAuthorized===true?cover(data.cover):"";
  const tracks=data.tracks.map((t,i)=>{
    const position=i+1;
    if(!t||t.position!==position)throw Error("Playlist position mismatch");
    if(t.unavailable===true)return {position,unavailable:true};
    if(!TRACK_ID.test(t.id||"")||!Array.isArray(t.artists)||t.artists.length<1||t.artists.length>12||
       !Number.isInteger(t.durationMs)||t.durationMs<1||t.durationMs>86400000)
      throw Error("Incomplete recording metadata");
    const isrc=t.isrc||"";
    if(typeof isrc!=="string"||(isrc&&!/^[A-Z]{2}[A-Z0-9]{3}[0-9]{7}$/.test(isrc)))throw Error("Invalid ISRC");
    return {position,title:text(t.title,180),artists:t.artists.map(a=>text(a,80)),
      album:text(t.album,160),cover:cover(t.cover),id:t.id,durationMs:t.durationMs,isrc};
  });
  return {source,id,link:canonicalLink(id),snapshotId,title,cover:playlistCover,total:tracks.length,tracks};
}
async function schedule(tx,jobs,time,env={}){
  const due=jobs.flatMap(j=>j.state==="pending"?[j.retryAt]:j.state==="reading"?[j.until]:[]);
  if(due.length){
    const next=Math.max(time+1000,Math.min(...due));
    // Preserve the promptest scheduled lane when the optional Windows outbox is in use.
    if(env.WINDOWS_WAKE_DURABLE_V3==="enabled"){
      const prior=await tx.getAlarm();
      if(prior!==null&&prior<=next)return;
    }
    await tx.setAlarm(next);
  }
}
async function transact(storage,fn){
  return storage.transaction(async tx=>fn(tx,(await tx.get(JOB_KEY))||[]));
}
export async function removePlaylistMetadataJob(tx,planId,time,env){
  const jobs=await tx.get(JOB_KEY);
  if(!jobs?.some(j=>j.planId===planId))return;
  const retained=jobs.filter(j=>j.planId!==planId);
  await tx.put(JOB_KEY,retained);
  await schedule(tx,retained,time,env);
}
export async function playlistMetadataRequest({storage,env,body,normalizeLink,now=Date.now}){
  if(!metadataEnabled(env,body.profile))return result(404,"Importazione metadati non attiva");
  if(body.action==="playlist-metadata-status"){
    if(!TRACK_ID.test(body.id||""))return result(400,"Identificativo non valido");
    return transact(storage,async(tx,jobs)=>{
      const job=jobs.find(j=>j.id===body.id&&j.profile===body.profile);
      return job?{data:{ok:true,job:visible(job)}}:result(404,"Richiesta non trovata");
    });
  }
  if(body.action!=="playlist-metadata-request")return result(404,"Azione non disponibile");
  const ref=normalizeLink(body.link),id=ref?.kind==="spotify-playlist"?ref.url.split("/").pop():"";
  if(!TRACK_ID.test(id))return result(400,"Incolla un link diretto a una playlist Spotify");
  return transact(storage,async(tx,jobs)=>{
    const time=now(),existing=jobs.find(j=>j.id===id&&j.profile===body.profile);
    const local=stePkceUsesQueueStorage(env,body.profile),epoch=local?await steSpotifyGrantEpoch(tx,time):null;
    if(local&&!epoch)return result(409,"Collega Spotify una volta per il profilo Ste.");
    if(existing){
      // A new explicit import rechecks the playlist, not a stale cached ready snapshot.
      // Pending/reading requests still coalesce; the previous immutable plan remains intact.
      const windows=body.rights===true&&verifiedWindowsEnabled(env,body.profile);
      if((local&&existing.grantEpoch!==epoch)||(["ready","error"].includes(existing.state)&&windows)){
        Object.assign(existing,{state:"pending",attempts:0,retryAt:time,received:0,
          total:null,planId:null,error:null,authorizedWindowsImport:windows,...(local?{grantEpoch:epoch}:{})});
        delete existing.lease;delete existing.until;
        await tx.put(JOB_KEY,jobs);
      }
      await schedule(tx,jobs,time,env);
      return {data:{ok:true,job:visible(existing)}};
    }
    if(jobs.length>=MAX_JOBS)return result(409,"Limite richieste raggiunto");
    const job={id,profile:body.profile,state:"pending",attempts:0,retryAt:time,received:0,
      ...(local?{grantEpoch:epoch}:{}),...(body.rights===true&&verifiedWindowsEnabled(env,body.profile)?{authorizedWindowsImport:true}:{})};
    jobs.push(job);await tx.put(JOB_KEY,jobs);await schedule(tx,jobs,time,env);
    return {data:{ok:true,job:visible(job)}};
  });
}
export async function playlistMetadataAlarm({storage,env,planRequest,digest,now=Date.now,leaseId=()=>crypto.randomUUID(),recordWake}){
  const selected=await transact(storage,async(tx,jobs)=>{
    const time=now(), epoch=stePkceUsesQueueStorage(env,"Ste")?await steSpotifyGrantEpoch(tx,time):null;
    for(const j of jobs){
      if(stePkceUsesQueueStorage(env,j.profile)&&["pending","reading"].includes(j.state)&&(!epoch||epoch!==j.grantEpoch)){
        j.state="error";j.error="spotify-scollegato";delete j.lease;delete j.until;continue;
      }
      if(j.state==="reading"&&j.until<=time){
        j.state=j.attempts>=MAX_ATTEMPTS?"error":"pending";
        j.error=j.state==="error"?"tentativi-esauriti":null;j.retryAt=time;
        delete j.lease;delete j.until;
      }
    }
    const job=jobs.find(j=>j.state==="pending"&&j.retryAt<=time&&metadataEnabled(env,j.profile));
    if(job){job.state="reading";job.attempts++;job.lease=leaseId();job.until=time+LEASE_MS;job.error=null;}
    if(jobs.length)await tx.put(JOB_KEY,jobs);
    await schedule(tx,jobs.filter(j=>metadataEnabled(env,j.profile)),time,env);
    return job?{...job}:null;
  });
  if(!selected)return;
  const localGrant=stePkceUsesQueueStorage(env,selected.profile);
  const grantStillActive=async(store,time)=>!localGrant||
    Boolean(selected.grantEpoch&&await steSpotifyGrantEpoch(store,time)===selected.grantEpoch);
  const live=async(tx,jobs,time)=>{
    const j=jobs.find(x=>x.id===selected.id&&x.profile===selected.profile);
    if(!j||j.state!=="reading"||j.lease!==selected.lease||j.until<=time||!metadataEnabled(env,j.profile)||!await grantStillActive(tx,time))
      throw Error("Stale metadata job");
    return j;
  };
  const operation=fn=>transact(storage,async(tx,jobs)=>{
    const time=now(),j=await live(tx,jobs,time);
    const value=await fn(tx,j,time);
    j.until=time+LEASE_MS;
    await tx.put(JOB_KEY,jobs);await schedule(tx,jobs,time,env);return value;
  });
  const call=async(tx,body,time)=>{
    const r=await planRequest(tx,body,time,true);
    if(!r?.data?.ok)throw Error("Existing plan rejected");
    return r.data;
  };
  const checked=(p,id,data)=>{
    if(!p||p.id!==id||p.link!==data.link||p.title!==data.title||p.total!==data.total||
       p.origin!==VERIFIED_PLAYLIST_ORIGIN||p.cover!==data.cover||p.snapshotId!==data.snapshotId||p.source!==data.source||
        (p.verifiedRevision!==undefined&&p.verifiedRevision!==data.verifiedRevision)||
       !Number.isInteger(p.received)||p.received<0||p.received>data.total||
       (p.received!==data.total&&p.received%6!==0)||p.state!==(p.received===data.total?"ready":"receiving"))
      throw Error("Conflicting existing plan");
    return p;
  };
  try{
    // Never call a remote provider while holding a storage transaction.
    const fetchWhileLinked=localGrant?async(url,init)=>{
      if(!await grantStillActive(storage,now()))throw Error("Spotify connection ended");
      return fetch(url,init);
    }:fetch;
    const raw=await readConfiguredMetadataPlaylist(env,{profile:selected.profile,id:selected.id,link:canonicalLink(selected.id)},fetchWhileLinked,storage);
    const data=normalizeVerifiedPlaylist(raw,selected.id,env.PLAYLIST_METADATA_SOURCE);
    const digestValue=await digest(JSON.stringify({version:"playlist-metadata-v1",...data}));
    const planId=typeof digestValue==="string"?digestValue.slice(0,40):"";
    if(!PLAN_ID.test(planId)||!/^[a-f0-9]{64}$/.test(digestValue))throw Error("Invalid plan digest");
    data.verifiedRevision=digestValue;
    const initial=await operation(async(tx,j,time)=>{
      if(j.planId&&j.planId!==planId)throw Error("Playlist revision changed");
      const p=checked((await call(tx,{action:"plan-create",id:planId,origin:VERIFIED_PLAYLIST_ORIGIN,
        title:data.title,link:data.link,total:data.total,cover:data.cover,source:data.source,snapshotId:data.snapshotId,
         verifiedRevision:data.verifiedRevision,verifiedWindowsBatch:verifiedWindowsEnabled(env,j.profile)},time)).plan,planId,data);
      j.planId=planId;j.total=data.total;j.received=p.received;
      return p.received;
    });
    for(let page=0;page<Math.ceil(data.total/6);page++){
      await operation(async(tx,j,time)=>{
        const expected=data.tracks.slice(page*6,page*6+6);
        if(page*6>=initial)
          checked((await call(tx,{action:"plan-write",id:planId,page,tracks:expected},time)).plan,planId,data);
        const read=await call(tx,{action:"plan-read",id:planId,page},time);
        const p=checked(read.plan,planId,data);
        if(JSON.stringify(read.tracks)!==JSON.stringify(expected))throw Error("Stored page mismatch");
        j.received=p.received;
      });
    }
    return await transact(storage,async(tx,jobs)=>{
      const time=now(),j=await live(tx,jobs,time);
      if(j.received!==data.total||j.planId!==planId)throw Error("Incomplete save");
      let wakeProfile;
      if(j.authorizedWindowsImport===true&&verifiedWindowsEnabled(env,j.profile)){
         const queued=await planRequest(tx,{action:"plan-queue-verified-windows",id:planId,
           verifiedRevision:data.verifiedRevision},time,true);
         if(!queued?.data?.ok)j.error=queued?.message||"Conversione non avviata";
         else{
           j.error=null;
           if(!queued.data.existing){
             wakeProfile=j.profile;
             if(recordWake)await recordWake(tx,j.profile,time);
           }
         }
       }else j.error=null;
       j.state="ready";delete j.lease;delete j.until;
      await tx.put(JOB_KEY,jobs);await schedule(tx,jobs,time,env);
      return wakeProfile;
    });
  }catch{
    await transact(storage,async(tx,jobs)=>{
      const time=now();let j;
      try{j=await live(tx,jobs,time);}catch{return;}
      j.state=j.attempts>=MAX_ATTEMPTS?"error":"pending";
      j.error=j.state==="error"?"metadati-non-completati":null;
      j.retryAt=time+Math.min(60000,1000*2**j.attempts);
      delete j.lease;delete j.until;
      await tx.put(JOB_KEY,jobs);await schedule(tx,jobs,time,env);
    });
  }
}
