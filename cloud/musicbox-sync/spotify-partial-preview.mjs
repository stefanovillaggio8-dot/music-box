// Public Embed preview only: observes rows, not a source snapshot or a grant to download audio.
const ID=/^[A-Za-z0-9]{22}$/;
const LIMIT=2_000_000;
const tidy=(val,len)=>typeof val==="string"?val.normalize("NFC").replace(/[\p{Cc}]/gu," ").replace(/\s+/gu," ").trim().slice(0,len):"";
const key=(title,artist)=>[tidy(title,180),tidy(artist,240)].map(s=>s.toLocaleLowerCase("it")).join("\0");
const ms=v=>Number.isSafeInteger(v)&&v>=1000&&v<=86400000?v:null;
export function parseEmbedPlaylist(html,id){
  if(!ID.test(id)||typeof html!=="string"||html.length>LIMIT)throw Error("Invalid Embed input");
  const matches=[...html.matchAll(/<script\b[^>]*\bid="__NEXT_DATA__"[^>]*>([\s\S]*?)<\/script>/gi)];
  if(matches.length!==1)throw Error("Missing Embed data");
  const e=JSON.parse(matches[0][1])?.props?.pageProps?.state?.data?.entity;
  const title=tidy(e?.name||e?.title,180);
  if(!e||e.id!==id||e.uri!=="spotify:playlist:"+id||!title||!Array.isArray(e.trackList)||e.trackList.length>100)
    throw Error("Unverified Embed identity or limits");
  const tracks=e.trackList.map((raw,i)=>{
    const position=i+1,id=/^spotify:track:([A-Za-z0-9]{22})$/.exec(raw?.uri||"")?.[1];
    const title=tidy(raw?.title,180),artist=tidy(raw?.subtitle,240),durationMs=ms(raw?.duration);
    return id&&title&&artist&&durationMs&&raw.isPlayable!==false
      ?{position,id,title,artists:[artist],durationMs}
      :{position,unavailable:true};
  });
  return {kind:"playlist",id,url:"https://open.spotify.com/playlist/"+id,title,cover:"",
    method:"playlist-embed",trackCount:tracks.length,total:null,complete:false,
    positionBasis:"embed-order",originalPositionVerified:false,tracks};
}

export function reconcilePlaylistSources(preview,copy){
  if(!Array.isArray(preview?.tracks)||preview.tracks.length>100||!Array.isArray(copy)||copy.length>2200)
    throw Error("Invalid comparison input");
  const left=new Map(),right=new Map();
  function add(map,k,v){if(!map.has(k))map.set(k,[]);map.get(k).push(v);}
  for(const a of preview.tracks) if(!a.unavailable&&a.title&&a.artists?.length)
    add(left,key(a.title,a.artists.join(", ")),a);
  copy.forEach((b,i)=>{if(b?.title&&b.artist)add(right,key(b.title,b.artist),{...b,copyPosition:i+1});});
  const corroborated=[],copyOnly=[];
  for(const [k,rows] of right)for(const b of rows){
    const l=left.get(k)||[];
    const a=l[0];
    if(l.length===1&&rows.length===1&&ms(a.durationMs)&&ms(b.durationMs)&&Math.abs(a.durationMs-b.durationMs)<=3500)
      corroborated.push({embedPosition:a.position,copyPosition:b.copyPosition});
    else copyOnly.push({copyPosition:b.copyPosition,originalPosition:null,status:l.length||rows.length>1?"ambiguous":"unplaced"});
  }
  corroborated.sort((a,b)=>a.embedPosition-b.embedPosition);
  const agreesInOrder=corroborated.every((x,i)=>i===0||x.copyPosition>corroborated[i-1].copyPosition);
  return {corroborated,copyOnly:copyOnly.sort((a,b)=>a.copyPosition-b.copyPosition),agreesInOrder,sourceTotal:null};
}

export async function readEmbedPlaylist(id,{fetchImpl=fetch}={}){
  if(!ID.test(id))throw Error("Invalid playlist ID");
  const r=await fetchImpl("https://open.spotify.com/embed/playlist/"+id,{redirect:"manual",credentials:"omit",
    referrerPolicy:"no-referrer",signal:AbortSignal.timeout(6000),headers:{accept:"text/html"}});
  if(!r.ok||!/^text\/html(?:;|$)/i.test(r.headers.get("content-type")||"")||!r.body)
    throw Error("Embed unavailable");
  if(Number(r.headers.get("content-length"))>LIMIT){await r.body.cancel();throw Error("Embed response too large");}
  const reader=r.body.getReader(),decoder=new TextDecoder();
  let length=0,html="";
  try{
    while(true){
      const {value,done}=await reader.read();if(done)break;
      length+=value.byteLength;if(length>LIMIT)throw Error("Embed response too large");
      html+=decoder.decode(value,{stream:true});
    }
    return parseEmbedPlaylist(html+decoder.decode(),id);
  }finally{try{await reader.cancel();}catch{} reader.releaseLock();}
}
