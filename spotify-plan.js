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
  async function selectPartialPlaylistTracks(preview,{owner,find,recheck,prove,active,progress=()=>{}}){
    if(!owner||preview?.method!=="playlist-embed"||preview.complete!==false||preview.total!==null||
       preview.positionBasis!=="embed-order"||!Array.isArray(preview.tracks)||preview.tracks.length>100||
       preview.trackCount!==preview.tracks.length||preview.tracks.some((r,i)=>!r||r.position!==i+1))
      throw Error("Anteprima Spotify non verificabile.");
    const selected=[],missing=[],proofs=new Map();
    const report=(r,state)=>{if(active())progress({position:r.position,state,checked:selected.length+missing.length,observed:preview.tracks.length});};
    for(const r of preview.tracks){
      if(!active())throw Error("Importazione interrotta.");
      if(r.unavailable||!ID.test(r.id||"")||!Number.isSafeInteger(r.durationMs)||r.durationMs<1000){
        missing.push({position:r.position,reason:"metadati insufficienti"});report(r,"missing");continue;
      }
      const rows=find(r.id).filter(x=>x.profile===owner);
      const x=rows.length===1?rows[0]:null;
      if(!x||!x.file){missing.push({position:r.position,reason:"nessuna copia esatta in questo profilo"});report(r,"missing");continue;}
      const k=x.id+"|"+x.file+"|"+r.durationMs;
      if(!proofs.has(k))proofs.set(k,Promise.resolve(prove(x,r.durationMs)));
      if(!await proofs.get(k)){
        missing.push({position:r.position,reason:"versione audio non verificata"});report(r,"missing");continue;
      }
      if(!active())throw Error("Importazione interrotta.");
      selected.push({position:r.position,id:x.id,file:x.file,spotifyId:r.id});report(r,"ready");
    }
    if(!active()||selected.some(x=>!recheck(x)))throw Error("Il profilo o la libreria sono cambiati. Riprova.");
    return {selected,missing,observed:preview.tracks.length,total:null,complete:false};
  }
  function mergePartialLocalPlaylist(playlists,preview,report){
    if(!Array.isArray(playlists)||!ID.test(preview?.id||"")||preview.method!=="playlist-embed"||
        preview.complete!==false||preview.total!==null||preview.positionBasis!=="embed-order"||
        !Array.isArray(preview.tracks)||preview.tracks.length!==report?.observed||preview.tracks.length>100||
        report.complete!==false||report.total!==null||!Array.isArray(report.selected)||!Array.isArray(report.missing))
      throw Error("Selezione parziale non verificabile.");
    const seen=new Set(), signature=preview.tracks.map((r,i)=>{
      if(!r||r.position!==i+1)throw Error("Ordine della sorgente non verificabile.");
      return !r.unavailable&&ID.test(r.id||"")?r.id:null;
    });
    let last=0;
    for(const row of report.selected){
      if(!row||!Number.isInteger(row.position)||row.position<=last||
         signature[row.position-1]!==row.spotifyId||!ID.test(row.spotifyId||"")||
         typeof row.id!=="string"||!row.id||row.id.length>160)
        throw Error("Ordine del riuso non verificabile.");
      seen.add(row.position);last=row.position;
    }
    for(const row of report.missing){
      if(!row||!Number.isInteger(row.position)||row.position<1||row.position>signature.length||seen.has(row.position))
        throw Error("Stato delle posizioni non verificabile.");
      seen.add(row.position);
    }
    if(seen.size!==signature.length)throw Error("Stato delle posizioni incompleto.");
    const id="pl-pc2-partial-spotify-"+preview.id;
    const matches=playlists.filter(x=>String(x?.id||"").startsWith("pl-pc2-partial-")&&x.partialImport?.sourceId===preview.id);
    if(matches.length>1)throw Error("Più selezioni esistenti: nessuna è stata modificata.");
    const old=matches[0];
    const tracks=report.selected.map(x=>x.id);
    const evidence={generation:old?.partialImport?.generation||globalThis.crypto.randomUUID(),sourceId:preview.id,positionBasis:"embed-order",observed:signature.length,total:null,complete:false,
      signature,durations:preview.tracks.map(r=>!r.unavailable&&Number.isSafeInteger(r.durationMs)&&r.durationMs>=1000?r.durationMs:null),
      selected:report.selected.map(x=>({position:x.position,id:x.id})),missing:report.missing};
    if(old){
      const previous=old.partialImport;
      if(!Array.isArray(previous.signature)||previous.signature.length>signature.length||
          previous.signature.some((x,i)=>x!==signature[i]))
        throw Error("L’anteprima è cambiata. La playlist salvata non è stata modificata.");
      if(!Array.isArray(previous.selected)||!Array.isArray(old.tracks)||old.tracks.length!==previous.selected.length||
          old.tracks.some((x,i)=>x!==previous.selected[i]?.id))
        throw Error("La playlist è stata modificata manualmente. Le tue modifiche restano intatte.");
      const indexed=new Map(evidence.selected.map(x=>[x.position,x.id]));
      if(previous.selected.some(x=>indexed.get(x.position)!==x.id))
        throw Error("Una registrazione precedente non è più verificabile o disponibile. Playlist invariata.");
      if(JSON.stringify(previous)===JSON.stringify(evidence))return {mode:"unchanged",playlist:old,playlists,added:0};
      const updated={...old,tracks,partialImport:evidence};
      return {mode:"updated",playlist:updated,playlists:playlists.map(x=>x===old?updated:x),added:tracks.length-old.tracks.length};
    }
    if(!tracks.length)return {mode:"none",playlist:null,playlists,added:0};
    if(playlists.some(x=>x?.id===id))throw Error("Identificativo playlist già utilizzato.");
    const base=short(preview.title,155)+" (parziale)";
    let name=base;
    const names=new Set(playlists.map(x=>String(x?.name||"").trim().toLowerCase()));
    for(let i=2;names.has(name.toLowerCase());i++)name=base+" "+i;
    const playlist={id,name,tracks,partialImport:evidence};
    return {mode:"created",playlist,playlists:[...playlists,playlist],added:tracks.length};
  }
  function partialResumeObservation(playlist,{owner,find}){
    const meta=playlist?.partialImport;
    if(!owner||typeof find!=="function"||!String(playlist?.id||"").startsWith("pl-pc2-partial-")||
       !meta||!/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(meta.generation||"")||!ID.test(meta.sourceId||"")||meta.total!==null||meta.complete!==false||meta.positionBasis!=="embed-order"||
       !Array.isArray(meta.signature)||!Array.isArray(meta.durations)||meta.signature.length!==meta.durations.length||
       meta.signature.length!==meta.observed||meta.observed<1||meta.observed>100||
       !Array.isArray(meta.selected)||!Array.isArray(playlist.tracks)||!Array.isArray(meta.missing)||!meta.missing.length||
       playlist.tracks.length!==meta.selected.length||playlist.tracks.some((id,i)=>id!==meta.selected[i]?.id))return null;
    const tracks=meta.signature.map((id,i)=>ID.test(id||"")&&Number.isSafeInteger(meta.durations[i])&&meta.durations[i]>=1000
      ?{position:i+1,id,durationMs:meta.durations[i]}
      :{position:i+1,unavailable:true});
    const probable=[];
    for(const slot of meta.missing){
      const o=tracks[slot?.position-1];if(!o||o.unavailable)continue;
      const candidates=find(o.id).filter(r=>r?.profile===owner);
      const only=candidates.length===1?candidates[0]:null;
      if(only?.id&&only?.file)probable.push({position:o.position,id:only.id,file:only.file});
    }
    if(!probable.length)return null;
    return {probable,preview:{id:meta.sourceId,title:playlist.name,method:"playlist-embed",total:null,complete:false,
      positionBasis:"embed-order",trackCount:tracks.length,tracks}};
  }
  return {link,row,nextCursor,load,youtubeSearch,selectPartialPlaylistTracks,mergePartialLocalPlaylist,partialResumeObservation};
});
