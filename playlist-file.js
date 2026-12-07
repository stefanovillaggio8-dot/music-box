"use strict";
((root,factory)=>{
  const api=factory();
  if(typeof module==="object"&&module.exports)module.exports=api;
  else root.MusicBoxPlaylistFile=api;
})(globalThis,()=>{
  const MAX_ROWS=2200, MAX_CHARS=5*1024*1024;
  const txt=(value,max)=>typeof value==="string"?value.trim().slice(0,max):"";
  const idPattern=/^[A-Za-z0-9]{22}$/;
  function spotifyRef(value,kind){
    if(typeof value!=="string")return "";
    const prefix="spotify:"+kind+":";
    if(value.startsWith(prefix)&&idPattern.test(value.slice(prefix.length)))return value.slice(prefix.length);
    try{
      const u=new URL(value);
      if(u.origin!=="https://open.spotify.com"||u.username||u.password)return "";
      const v=new RegExp("^/(?:intl-[a-z-]+/)?"+kind+"/([A-Za-z0-9]{22})/?$","i").exec(u.pathname);
      return v?.[1]||"";
    }catch{return "";}
  }
  const norm=s=>s.toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g,"").replace(/[^a-z0-9]/g,"");
  function duration(value){
    if(value==null||value==="")return 0;
    const raw=String(value).trim();
    const clock=/^(\d{1,3}):([0-5]\d)(?:\.([0-9]{1,3}))?$/.exec(raw);
    const out=clock?Math.round((Number(clock[1])*60+Number(clock[2])+Number("0."+(clock[3]||0)))*1000):
      /^\d+$/.test(raw)?Number(raw):0;
    return Number.isSafeInteger(out)&&out>=250&&out<=86400000?out:0;
  }
  function track(source,i,spotify){
    const t=source?.track||source?.item||source;
    if(spotify&&(!t||source?.track===null||source?.episode||source?.localTrack||t.type==="episode"||t.unavailable))
      return {unavailable:true};
    const title=txt(t?.title??t?.trackName??t?.name,180);
    const a=t?.artists??t?.artistName??t?.artist;
    const artists=(Array.isArray(a)?a:typeof a==="string"?[a]:[]).slice(0,12)
      .map(x=>txt(typeof x==="object"?x?.name:x,80)).filter(Boolean);
    if(!title||!artists.length){
      if(spotify)return {unavailable:true};
      throw new Error("Riga "+(i+1)+": mancano titolo o artista.");
    }
    const durationMs=duration(t.durationMs??t.duration_ms??t.duration);
    const ref=spotifyRef(t.trackUri??t.uri??t.url??t.external_urls?.spotify,"track");
    const id=ref||(spotify&&idPattern.test(t.id||"")?t.id:"");
    const album=txt(typeof t.album==="object"?t.album?.name:t.album??t.albumName,160);
    const isrc=txt(t.isrc??t.external_ids?.isrc,12).toUpperCase();
    return {title,artists,durationMs,...(spotify&&album?{album}:{}),
      ...(spotify&&id?{id}:{}),...(spotify&&/^[A-Z]{2}[A-Z0-9]{3}[0-9]{7}$/.test(isrc)?{isrc}:{})};
  }
  function spotifyRow(input){
    const t=input?.track||input?.item||input;
    return Boolean(t&&(t.origin==="spotify"||t.spotifyId||t.external_urls?.spotify||
      /^spotify:/i.test(t.trackUri??t.uri??"")||spotifyRef(t.url,"track")||spotifyRef(t.link,"track")||
      (typeof t.href==="string"&&/^https:\/\/api\.spotify\.com\//i.test(t.href))));
  }
  function pack(title,rows,spotify,ref){
    if(!Array.isArray(rows)||(!spotify&&!rows.length)||rows.length>MAX_ROWS)throw new Error("Ogni elenco può contenere al massimo 2200 voci e gli elenchi indipendenti non possono essere vuoti.");
    return {title:txt(title,160)||"Playlist importata",tracks:rows.map((r,i)=>track(r,i,spotify)),
      ...(ref?{spotifyLink:"https://open.spotify.com/playlist/"+ref}:{})};
  }
  function parseJSON(data,filename){
    if(!data||typeof data!=="object")throw new Error("Formato JSON non riconosciuto.");
    const snapshot=Array.isArray(data.playlists)?data.playlists:null;
    const rows=Array.isArray(data)?data:Array.isArray(data.tracks)?data.tracks:
      Array.isArray(data.items)?data.items:Array.isArray(data.tracks?.items)?data.tracks.items:null;
    if(!snapshot&&!rows)throw new Error("Non è un elenco playlist. Per Spotify scegli Playlist1.json, non la cronologia.");
    if(snapshot&&(!snapshot.length||snapshot.length>100||snapshot.some(p=>!Array.isArray(p?.items)&&!Array.isArray(p?.tracks))))
      throw new Error("Formato delle playlist non riconosciuto.");
    const refOf=p=>spotifyRef(p?.playlistUri??p?.uri??p?.spotifyLink??p?.external_urls?.spotify??p?.url,"playlist");
    const spotify=Boolean(snapshot||data.origin==="spotify"||refOf(data)||/^playlist\d*\.json$/i.test(filename)||
      (rows&&rows.some(spotifyRow)));
    if(!snapshot&&data.origin&&data.origin!=="manual"&&data.origin!=="spotify")
      throw new Error("Origine dell’elenco non riconosciuta.");
    if(snapshot&&snapshot.reduce((sum,p)=>sum+(p.items??p.tracks).length,0)>MAX_ROWS*10)
      throw new Error("Troppe voci nello stesso file.");
    return {origin:spotify?"spotify":"manual",playlists:snapshot?
      snapshot.map(p=>pack(p.name??p.title,p.items??p.tracks,true,refOf(p))):
      [pack(data.title??data.name??filename.replace(/\.[^.]+$/,""),rows,spotify,refOf(data))]};
  }
  function csvRows(s,delimiter){
    const out=[];let row=[], value="",state=0;
    const append=()=>{row.push(value);value="";state=0;if(row.length>120)throw new Error("Troppe colonne.");};
    const line=()=>{append();if(row.some(v=>v.trim()))out.push(row);row=[];if(out.length>MAX_ROWS+1)throw new Error("Troppe righe.");};
    for(let i=0;i<s.length;i++){
      const c=s[i];
      if(state===1){if(c==='"'){if(s[i+1]==='"'){value+='"';i++;}else state=2;}else value+=c;continue;}
      if(c===delimiter){append();continue;}
      if(c==="\r"||c==="\n"){if(c==="\r"&&s[i+1]==="\n")i++;line();continue;}
      if(state===2){if(c===" ")continue;throw new Error("Virgolette non valide.");}
      if(c==='"'){if(value)throw new Error("Virgolette non valide.");state=1;}else value+=c;
    }
    if(state===1)throw new Error("Virgolette non chiuse.");
    if(value||row.length||state)line();
    return out;
  }
  function parseTable(s,filename){
    const aliases={
      title:["title","trackname","track","song","songname","titolo","brano"],
      artist:["artist","artists","artistname","artistnames","artista","artisti"],
      duration:["durationms","trackdurationms","duratams","duration","durata","length"],
      seconds:["durationseconds","durationsec","duratasecondi","seconds"],
      link:["trackuri","uri","trackurl","spotifyurl","spotifyuri","trackid","spotifyid","link"],
      album:["album","albumname"],isrc:["isrc"],playlist:["playlist","playlistname","nomeplaylist"]
    };
    let rows,head,cols,lastError;
    for(const delim of (/\.tsv$/i.test(filename)?["\t",";",","]:[",",";","\t"])){
      try{
        const test=csvRows(s,delim),header=test[0]?.map(norm)||[];
        const mapped=Object.fromEntries(Object.entries(aliases).map(([k,a])=>[k,header.findIndex(x=>a.includes(x))]));
        if(mapped.title>=0&&mapped.artist>=0){rows=test;head=header;cols=mapped;break;}
      }catch(e){lastError=e;}
    }
    if(!rows)throw lastError||new Error("Nel CSV/TSV servono le colonne Titolo e Artista.");
    if(rows.length<2)throw new Error("Non ci sono brani nel file.");
    const withRef=rows.slice(1).some(r=>/^spotify:/i.test(r[cols.link]||"")||
      spotifyRef(r[cols.link],"track")||spotifyRef(r[cols.link],"playlist"));
    const spotify=Boolean(withRef||head.some(x=>x.startsWith("spotify"))||
      (head.includes("trackuri")&&head.includes("artistnames"))||/spotify/i.test(filename));
    const groups=new Map();
    for(const [i,row] of rows.slice(1).entries()){
      if(row.length!==head.length)throw new Error("Riga "+(i+2)+": numero di colonne errato.");
      const name=txt(row[cols.playlist],160)||filename.replace(/\.[^.]+$/,"")||"Playlist importata";
      if(!groups.has(name))groups.set(name,[]);
      const seconds=row[cols.seconds];
      const field=cols.duration>=0?String(row[cols.duration]||"").trim():"";
      const dur=cols.seconds>=0&&/^\d+(?:\.\d+)?$/.test(seconds||"")?Math.round(Number(seconds)*1000):
        /ms$/.test(head[cols.duration]||"")||field.includes(":")?field:undefined;
      groups.get(name).push({title:row[cols.title],artist:row[cols.artist],duration:dur,uri:row[cols.link],id:row[cols.link],
        album:row[cols.album],isrc:row[cols.isrc]});
      if(groups.size>100)throw new Error("Troppe playlist nello stesso file.");
    }
    return {origin:spotify?"spotify":"manual",playlists:[...groups].map(([n,r])=>pack(n,r,spotify,""))};
  }
  function parse(text,{filename=""}={}){
    if(typeof text!=="string"||text.length>MAX_CHARS)throw new Error("File troppo grande (massimo 5 MB).");
    const s=text.replace(/^\uFEFF/,"").trim();
    if(!s)throw new Error("Il file è vuoto.");
    if(/^[\[{]/.test(s)||/\.json$/i.test(filename)){
      let data;
      try{data=JSON.parse(s);}catch{throw new Error("Il file JSON non è valido.");}
      return parseJSON(data,filename);
    }
    return parseTable(s,filename);
  }
  return {parse};
});
