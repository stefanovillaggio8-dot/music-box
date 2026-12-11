import {OIDC} from "./github-cloud-oidc.mjs";
const name=/^[\p{L}\p{N}][\p{L}\p{N} _.-]{0,39}$/u;
export function runnerConfig(env,bootQueue){
 const profile=env?.MUSICBOX_CLOUD_PROFILE;
 if(!name.test(profile||"")||env.GITHUB_ACTIONS!=="true"||env.GITHUB_REF!=="refs/heads/main"||
    env.GITHUB_REPOSITORY!=="stefanovillaggio8-dot/music-box")throw Error("Esecuzione cloud fuori dalla configurazione approvata");
 const candidate=env.MUSICBOX_YOUTUBE_METADATA_API_KEY;
 const youtubeDataApiKey=typeof candidate==="string"&&/^AIza[A-Za-z0-9_-]{35}$/.test(candidate)?candidate:null;
 return {endpoint:bootQueue,profiles:[profile],authorizedHosts:["upload.wikimedia.org"],ffmpeg:"/usr/bin/ffmpeg",ffprobe:"/usr/bin/ffprobe",
   ...(youtubeDataApiKey?{youtubeDataApiKey}:{})};
}
export function githubTokenReader(env,fetchImpl=fetch){
 let u;
 try{u=new URL(env.ACTIONS_ID_TOKEN_REQUEST_URL);}catch{}
 const host=u?.hostname||"", envelope=env.ACTIONS_ID_TOKEN_REQUEST_TOKEN;
 if(u?.protocol!=="https:"||u.port||u.username||u.password||u.hash||
    !/^(?:[a-z0-9-]+\.)*actions\.githubusercontent\.com$/.test(host)||
    typeof envelope!=="string"||envelope.length<20||envelope.length>20000||
    !/^[\x21-\x7e]+$/.test(envelope))throw Error("Identità temporanea GitHub non disponibile");
 u.searchParams.set("audience",OIDC.audience);
 let next=null;
 return async()=>{
  if(next)return next;
  next=fetchImpl(u.href,{redirect:"error",cache:"no-store",headers:{authorization:"Bearer "+envelope},signal:AbortSignal.timeout(8000)})
    .then(async r=>{
     if(!r.ok)throw Error("GitHub non ha rilasciato l'identità temporanea");
     const body=await r.json();
     if(!/^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/.test(body?.value||"")||body.value.length>9000)
      throw Error("Identità temporanea GitHub non valida");
     return body.value;
    }).catch(e=>{next=null;throw e;});
  return next;
 };
}
