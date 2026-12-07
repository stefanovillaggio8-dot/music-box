"use strict";

const BASE="https://open.spotify.com";
const SPOTIFY_REDIRECT_MODE="manual";
const THUMB_HOSTS=new Set(["i.scdn.co","mosaic.scdn.co","image-cdn-ak.spotifycdn.com","image-cdn-fa.spotifycdn.com"]);
const ID=/^[A-Za-z0-9]{22}$/;
const tokens=new WeakMap();
const trim=(x,size)=>typeof x==="string"?x.trim().slice(0,size):"";

export class SpotifyPublicError extends Error {
  constructor(message,status){super(message);this.name="SpotifyPublicError";this.status=status;}
}

function normalize(ref){
  const raw=typeof ref==="string"?ref:ref?.url;
  if(typeof raw!=="string"||raw.length>2048)throw new SpotifyPublicError("Link Spotify non valido.",400);
  let match=/^spotify:(track|playlist):([A-Za-z0-9]{22})$/i.exec(raw.trim());
  if(!match){
    let url;
    try{url=new URL(raw.trim());}catch{}
    if(url?.origin===BASE&&!url.username&&!url.password)
      match=/^\/(?:intl-[a-z-]+\/)?(track|playlist)\/([A-Za-z0-9]{22})\/?$/.exec(url.pathname);
  }
  if(!match)throw new SpotifyPublicError("Incolla un link diretto a un brano o a una playlist Spotify.",400);
  const kind=match[1].toLowerCase(),id=match[2];
  return {kind,id,url:BASE+"/"+kind+"/"+id};
}

function coverURL(input){
  if(typeof input!=="string"||input.length>900)return "";
  try{
    const url=new URL(input);
    if(url.protocol==="https:"&&THUMB_HOSTS.has(url.hostname)&&!url.username&&!url.password&&!url.port&&!url.hash)
      return url.href;
  }catch{}
  return "";
}

// Workers only supports manual/follow. Never follow a Spotify redirect.
// The non-2xx response handling below still rejects all redirects.
async function request(fetchImpl,url,options={}){
  let res;
  try{
    res=await fetchImpl(url,{...options,redirect:SPOTIFY_REDIRECT_MODE,signal:AbortSignal.timeout(6000),
      headers:{accept:"application/json",...options.headers}});
  }catch{
    throw new SpotifyPublicError("Spotify non è raggiungibile. Riprova tra poco.",503);
  }
  if(!res.ok){
    if(res.status===404)throw new SpotifyPublicError("Spotify non mostra un'anteprima pubblica per questo link.",404);
    if(res.status===429)throw new SpotifyPublicError("Spotify ha limitato le richieste. Riprova tra poco.",429);
    throw new SpotifyPublicError("Anteprima Spotify non disponibile.",503);
  }
  try{return await res.json();}
  catch{throw new SpotifyPublicError("Risposta di Spotify non riconosciuta.",502);}
}

function credentials(env){
  const id=typeof env?.SPOTIFY_CLIENT_ID==="string"?env.SPOTIFY_CLIENT_ID.trim():"";
  const secret=typeof env?.SPOTIFY_CLIENT_SECRET==="string"?env.SPOTIFY_CLIENT_SECRET.trim():"";
  return /^[\x21-\x7e]{8,160}$/.test(id)&&!id.includes(":")&&/^[\x21-\x7e]{8,256}$/.test(secret)?{id,secret}:null;
}

async function serverToken(env,auth,fetchImpl){
  let cached=tokens.get(env);
  if(cached?.fetchImpl===fetchImpl&&cached.expires>Date.now()+30000)return cached.promise;
  cached={fetchImpl,expires:Date.now()+60000,promise:null};
  cached.promise=request(fetchImpl,"https://accounts.spotify.com/api/token",{
    method:"POST",headers:{authorization:"Basic "+btoa(auth.id+":"+auth.secret),"content-type":"application/x-www-form-urlencoded"},
    body:"grant_type=client_credentials"
  }).then(value=>{
    if(typeof value?.access_token!=="string"||!/^[A-Za-z0-9._~+\/-]{20,3000}={0,2}$/.test(value.access_token)||
       !Number.isFinite(value.expires_in)||value.expires_in<1)
      throw new SpotifyPublicError("Token Spotify del servizio non disponibile.",503);
    cached.expires=Date.now()+Math.min(value.expires_in,3600)*1000;
    return value.access_token;
  }).catch(error=>{
    if(tokens.get(env)===cached)tokens.delete(env);
    throw error;
  });
  tokens.set(env,cached);
  return cached.promise;
}


const EMBED_CAP=100;
const EMBED_MAX_BYTES=2*1024*1024;

async function embedPlaylist(item,fetchImpl){
  // Read only the public playlist page. Never forward cookies, client headers,
  // authentication, or the preloaded audio URLs.
  const response=await fetchImpl(BASE+"/embed/playlist/"+item.id,{
    redirect:SPOTIFY_REDIRECT_MODE,credentials:"omit",signal:AbortSignal.timeout(6000),
    headers:{accept:"text/html"}
  });
  if(!response.ok||!/^text\/html\b/i.test(response.headers.get("content-type")||"")||
    Number(response.headers.get("content-length"))>EMBED_MAX_BYTES||!response.body)return null;
  const reader=response.body.getReader(),decoder=new TextDecoder();
  let html="",bytes=0;
  try{
    while(true){
      const {done,value}=await reader.read();
      if(done)break;
      bytes+=value.byteLength;
      if(bytes>EMBED_MAX_BYTES){await reader.cancel();return null;}
      html+=decoder.decode(value,{stream:true});
    }
    html+=decoder.decode();
  }finally{reader.releaseLock();}
  const scripts=html.matchAll(/<script\b(?=[^>]*\sid=["']__NEXT_DATA__["'])(?=[^>]*\stype=["']application\/json["'])[^>]*>([\s\S]*?)<\/script\s*>/gi);
  const match=scripts.next();
  if(match.done||!scripts.next().done)return null;
  const doc=JSON.parse(match.value[1]);
  const e=doc?.props?.pageProps?.state?.data?.entity;
  if(e?.type!=="playlist"||e.uri!=="spotify:playlist:"+item.id||!Array.isArray(e.trackList))return null;
  const title=trim(e.title||e.name,160);
  if(!title||!e.trackList.length)return null;
  const cover=coverURL(e.coverArt?.sources?.[0]?.url);
  const tracks=e.trackList.slice(0,EMBED_CAP).map((t,index)=>{
    const position=index+1,id=/^spotify:track:([A-Za-z0-9]{22})$/.exec(t?.uri||"")?.[1];
    const title=trim(t?.title,180),artist=trim(t?.subtitle,80);
    if(!id||t?.entityType!=="track"||!title||!artist||typeof t.isPlayable!=="boolean"||
      !Number.isSafeInteger(t.duration)||t.duration<250||t.duration>86400000)return {position,unavailable:true};
    // An artist field is already formatted display text. Splitting on commas
    // would corrupt artist names such as "Tyler, The Creator".
    return {position,id,title,artists:[artist],durationMs:t.duration,url:BASE+"/track/"+id,
      ...(t.isPlayable?{}:{unavailable:true})};
  });
  // Spotify's Embed has no reliable total or supported continuation here.
  const capped=e.trackList.length>=EMBED_CAP;
  return {...item,title,cover,complete:!capped,total:null,trackCount:tracks.length,
    tracks,method:"playlist-embed",reason:capped?"embed-list-capped":null};
}

/** Public playlist metadata or official oEmbed fallback; never returns audio. */
export async function readPublicSpotify(ref,env={},options={}){
  const item=normalize(ref),fetchImpl=options.fetchImpl||fetch;
  if(item.kind==="playlist"){
    try{
      const data=await embedPlaylist(item,fetchImpl);
      if(data)return data;
    }catch{/* Preserve the official preview and file route on network/schema changes. */}
  }
  const auth=item.kind==="track"?credentials(env):null;
  let authFailed=false;
  if(auth){
    try{
      const token=await serverToken(env,auth,fetchImpl);
      const track=await request(fetchImpl,"https://api.spotify.com/v1/tracks/"+item.id,{
        headers:{authorization:"Bearer "+token}});
      const title=trim(track?.name,180);
      const artists=Array.isArray(track?.artists)?track.artists.slice(0,12).map(a=>trim(a?.name,80)).filter(Boolean):[];
      const durationMs=track?.duration_ms;
      if(track?.id!==item.id||track.type!=="track"||!title||!artists.length||
         !Number.isSafeInteger(durationMs)||durationMs<250||durationMs>86400000)
        throw new SpotifyPublicError("Scheda Spotify incompleta.",502);
      const cover=coverURL(track.album?.images?.[0]?.url);
      const isrc=trim(track.external_ids?.isrc,20).toUpperCase();
      const row={position:1,id:item.id,title,artists,album:trim(track.album?.name,160),durationMs,cover,
        isrc:/^[A-Z]{2}[A-Z0-9]{3}[0-9]{7}$/.test(isrc)?isrc:"",url:item.url};
      return {...item,title,cover,complete:true,total:1,tracks:[row],method:"web-api",reason:null};
    }catch{authFailed=true;}
  }
  const endpoint=new URL(BASE+"/oembed");
  endpoint.searchParams.set("url",item.url);
  const data=await request(fetchImpl,endpoint.href);
  const title=trim(data?.title,180),cover=coverURL(data?.thumbnail_url);
  if(!ID.test(item.id)||!title||data?.provider_name!=="Spotify")
    throw new SpotifyPublicError("Risposta di Spotify non riconosciuta.",502);
  return {...item,title,cover,complete:false,total:null,tracks:[],method:"oembed",
    reason:item.kind==="playlist"?"playlist-items-not-public":authFailed?"track-details-unavailable":"track-details-not-configured"};
}
