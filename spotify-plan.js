/* Spotify delivers metadata, never audio. YouTube suggestions are links, not sources. */
(function(root,factory){
  const api=factory();
  if(typeof module==="object"&&module.exports)module.exports=api;
  else root.MusicBoxSpotifyPlan=api;
})(globalThis,()=>{
  const ID=/^[A-Za-z0-9]{22}$/;
  function link(value){
    const text=String(value||"").trim();
    const uri=/^spotify:(track|playlist):([A-Za-z0-9]{22})$/.exec(text);
    if(uri)return {kind:uri[1],id:uri[2]};
    let url;try{url=new URL(text)}catch{return null;}
    if(url.protocol!=="https:"||url.hostname!=="open.spotify.com"||url.port||url.username||url.password)return null;
    const m=/^\/(?:intl-[a-z]{2}(?:-[a-z]{2})?\/)?(track|playlist)\/([A-Za-z0-9]{22})\/?$/i.exec(url.pathname);
    return m?{kind:m[1].toLowerCase(),id:m[2]}:null;
  }
  const short=(v,n)=>String(v||"").trim().slice(0,n);
  function cover(url){
    let u;try{u=new URL(url)}catch{return "";}
    return u.protocol==="https:"&&u.hostname==="i.scdn.co"&&!u.port&&!u.username&&!u.password?u.href.slice(0,320):"";
  }
  function row(t,position){
    const title=short(t?.name,180);
    const artists=Array.isArray(t?.artists)?t.artists.slice(0,12).map(a=>short(a?.name,80)).filter(Boolean):[];
    if(!t||t.is_local||t.type==="episode"||!title||!artists.length)
      return {position,unavailable:true};
    const durationMs=Number(t.duration_ms);
    const isrc=short(t.external_ids?.isrc,12).toUpperCase();
    return {position,id:ID.test(t.id||"")?t.id:"",title,artists,album:short(t.album?.name,160),
      cover:cover(t.album?.images?.[0]?.url),durationMs:Number.isInteger(durationMs)&&durationMs>0?durationMs:0,
      isrc:/^[A-Z]{2}[A-Z0-9]{3}[0-9]{7}$/.test(isrc)?isrc:""};
  }
  function nextCursor(value,id,offset){
    let u;try{u=new URL(value)}catch{return null;}
    const raw=u.searchParams.get("offset");
    if(u.origin!=="https://api.spotify.com"||u.pathname!=="/v1/playlists/"+id+"/items"||
       !/^\d{1,5}$/.test(raw||"")||Number(raw)!==offset)return null;
    return "/playlists/"+id+"/items?limit=50&offset="+Number(raw);
  }
  async function load(value,api){
    const ref=link(value);
    if(!ref)throw Error("Incolla un link Spotify di un brano o una playlist.");
    if(ref.kind==="track"){
      const t=await api("/tracks/"+ref.id);
      if(!t)throw Error("Spotify non ha restituito il brano. Controlla l’accesso e riprova.");
      const r=row(t,1);
      return {kind:ref.kind,id:ref.id,title:r.title||"Brano Spotify",total:1,tracks:[r]};
    }
    const meta=await api("/playlists/"+ref.id+"?fields=name,snapshot_id");
    const rows=[];
    let next="/playlists/"+ref.id+"/items?limit=50&offset=0",total=null;
    for(let page=0;next&&page<60;page++){
      const data=await api(next);
      if(!data||!Array.isArray(data.items)||!Number.isInteger(data.total)||
          Number(data.offset??rows.length)!==rows.length||data.total<0)
        throw Error("Spotify non ha restituito tutte le pagine. Controlla di essere proprietario o collaboratore.");
      if(total===null)total=data.total;
      if(total!==data.total)throw Error("La playlist è cambiata durante la lettura. Riprova.");
      if(total>2200)throw Error("Oltre 2.200 voci: dividi la playlist.");
      for(const x of data.items)rows.push(row(x?.item??x?.track,rows.length+1));
      if(rows.length>total)throw Error("Spotify ha restituito righe incoerenti. Riprova.");
      if(!data.next){next="";break;}
      if(!data.items.length||!(next=nextCursor(data.next,ref.id,rows.length)))throw Error("Paginazione Spotify non valida.");
    }
    if(next||rows.length!==total)throw Error("Lettura Spotify incompleta: nessun elenco parziale è stato salvato.");
    if(meta?.snapshot_id){
      const last=await api("/playlists/"+ref.id+"?fields=name,snapshot_id");
      if(!last||last.snapshot_id!==meta.snapshot_id)throw Error("La playlist è cambiata durante la lettura. Riprova.");
    }
    return {kind:ref.kind,id:ref.id,title:short(meta?.name,160)||"Playlist Spotify",total,tracks:rows};
  }
  function youtubeSearch(t){
    const q=[t?.artists?.[0],t?.title,"official audio"].filter(Boolean).join(" ");
    return "https://www.youtube.com/results?search_query="+encodeURIComponent(q);
  }
  // References only. Authoritative position is not implied by Embed display order.
  async function selectPartialPlaylistTracks(preview,{owner,find,recheck,prove,active}){
    if(!owner||preview?.method!=="playlist-embed"||preview.complete!==false||preview.total!==null||
       preview.positionBasis!=="embed-order"||!Array.isArray(preview.tracks)||preview.tracks.length>100||
       preview.trackCount!==preview.tracks.length||preview.tracks.some((r,i)=>!r||r.position!==i+1))
      throw Error("Anteprima Spotify non verificabile.");
    const selected=[],missing=[],proofs=new Map();
    for(const r of preview.tracks){
      if(!active())throw Error("Importazione interrotta.");
      if(r.unavailable||!ID.test(r.id||"")||!Number.isSafeInteger(r.durationMs)||r.durationMs<1000){
        missing.push({position:r.position,reason:"metadati insufficienti"});continue;
      }
      const rows=find(r.id).filter(x=>x.profile===owner);
      const x=rows.length===1?rows[0]:null;
      if(!x||!x.file){missing.push({position:r.position,reason:"nessuna copia esatta in questo profilo"});continue;}
      const k=x.id+"|"+x.file+"|"+r.durationMs;
      if(!proofs.has(k))proofs.set(k,Promise.resolve(prove(x,r.durationMs)));
      if(!await proofs.get(k)){
        missing.push({position:r.position,reason:"versione audio non verificata"});continue;
      }
      if(!active())throw Error("Importazione interrotta.");
      selected.push({position:r.position,id:x.id,file:x.file,spotifyId:r.id});
    }
    if(!active()||selected.some(x=>!recheck(x)))throw Error("Il profilo o la libreria sono cambiati. Riprova.");
    return {selected,missing,observed:preview.tracks.length,total:null,complete:false};
  }
  return {link,row,nextCursor,load,youtubeSearch,selectPartialPlaylistTracks};
});
