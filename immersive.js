/* Music Box · Immersive Mode. Visual-only overlay; never owns/replaces audio. */
(function(){
"use strict";
const $=id=>document.getElementById(id), api=()=>window.MusicBoxBridge;
let opened=false,lastId="",lastProfile="",lastLyrics=null,lastLyricsId="",lastLine=-1,anim=0,lyricAnimation=0,gestureY=null,focusBefore=null,lockBefore=false,lastLyricsRefreshAt=0;
let lastLyricsSignature="",lyricRows=[],lyricTimed=false,lastLyricScrollAt=0;
// The document may enter the back/forward cache before visibility changes.
let pageAway=false;
let lyricPointer=null,suppressLyricTapUntil=0;
const fmt=n=>{const value=Number(n);const s=Number.isFinite(value)?Math.max(0,Math.floor(value)):0;return Math.floor(s/60)+":"+String(s%60).padStart(2,"0")};
function safeCover(t){
 const value=t?.cover;
 if(typeof value!=="string"||!value.trim())return "";
 try{
  const uri=new URL(value,document.baseURI);
  if(uri.protocol==="https:"||uri.protocol==="http:"||uri.protocol==="blob:"||uri.protocol==="data:")return uri.href;
 }catch(e){}
 return "";
}
// The atmosphere follows the track identity without reading artwork pixels,
// touching the audio pipeline, or requesting a second decoder on iOS.
function atmosphereForTrack(id,title,artist){
 const root=$("immersivePanel");if(!root)return;
 const key=String(id||"")+"|"+String(title||"")+"|"+String(artist||"");
 let hash=2166136261;
 for(let i=0;i<key.length;i++)hash=Math.imul(hash^key.charCodeAt(i),16777619)>>>0;
 // A restrained set of cinematic hues; the real artwork remains the background.
 const palette=[206,224,248,267,290,319,348,176];
 const hue=palette[hash%palette.length];
 root.style.setProperty("--im-hue",String(hue));
 root.style.setProperty("--im-hue-alt",String((hue+56)%360));
 root.classList.remove("im-track-enter");
 // Restart a short entrance animation only when the actual recording changes.
 // This is one layout read per track change, never per audio frame.
 void root.offsetWidth;
 root.classList.add("im-track-enter");
}

 // Each entry binds a short visual to one published recording.
 // Record the permission URL in evidence for third-party clips.
 const reviewedCanvasCatalog=Object.freeze({});
 const musicBoxClips=Object.freeze({
  "b-track-2":{file:"songs/track-2.mp3",title:"QUANTO FORTE TI PENSAVO",artist:"Madame",url:"immersive-loops/quanto-forte-ti-pensavo.mp4?v=1"},
  "b-track-160":{file:"songs/track-160.mp3",title:"Per una notte insieme",artist:"Modà",url:"immersive-loops/per-una-notte-insieme.mp4?v=1"},
  "b-track-7":{file:"songs/track-7.mp3",title:"Star Shopping",artist:"Lil Peep",url:"immersive-loops/star-shopping.mp4?v=1"},
  "b-track-34":{file:"songs/track-34.mp3",title:"Eva",artist:"Kid Yugi, Tedua & Junior K",url:"immersive-loops/eva.mp4?v=11",portrait:"immersive-loops/eva-ritratto.mp4?v=1",framing:"eva"}
 });
 // Original 16:9 visuals, keyed by the exact published audio or YouTube
 // recording. A title/artist label can be corrected without losing the
 // visual when a cloud recording moves into the published MP3 catalog.
 const steWidescreenLoops=Object.freeze({
  "b-track-30":"sintetico-notturno"
 });
 const steCloudLoops=Object.freeze({
  "7NRQgnsKl9Q":"non-e-mai-abbastanza",
  "KDoTQrQ2Fhs":"lost-on-you",
  "deOUAFZP_Kk":"favola-live",
  "T17CP3bU7Ds":"una-direzione-giusta",
  "wHblJtYzqus":"senza-armi",
  "Osxwh-qQLu4":"alta-marea",
  "k4V3Mo61fJM":"fix-you",
  "75qIYkMUGVE":"white-keys"
 });
 function newSteCanvasFor(track){
  if(!api()?.canUsePersonalCanvas?.(track))return null;
  let slug=null;
  if(Object.hasOwn(steWidescreenLoops,track.id)&&track.file==="songs/track-30.mp3"&&
     track.title==="Sintetico"&&track.artist==="Kid Yugi")slug=steWidescreenLoops[track.id];
  const cloud=/^yt-([A-Za-z0-9_-]{11})$/.exec(track.id);
  const published=/^b-youtube-([A-Za-z0-9_-]{11})$/.exec(track.id);
  if(cloud&&track.source==="cloud-audio"&&track.file==="cloud/youtube-"+cloud[1]+".mp3"&&Object.hasOwn(steCloudLoops,cloud[1]))
   slug=steCloudLoops[cloud[1]];
  if(published&&track.file==="songs/youtube-"+published[1]+".mp3"&&Object.hasOwn(steCloudLoops,published[1]))
   slug=steCloudLoops[published[1]];
  return slug?{url:new URL("immersive-loops/"+slug+".mp4?v=1",document.baseURI).href,musicBox:true,framing:"widescreen"}:null;
 }
 let canvasSource=null,songAnimation=null,canvasEnabled=false,canvasRequest=null,canvasLoadStarted=0,canvasWaitingForLocal=0;
 let localCanvasUrl=null,canvasRevision=0,localCanvasKey=null,canvasImportKey=null,publishedCanvasSource=null;
 function personalCanvasKey(track){
  if(!api()?.canUsePersonalCanvas?.(track))return null;
  return "Ste:"+track.id;
 }
 function currentPersonalCanvasKey(){
  const b=api(),id=b?.currentId?.();
  return opened?personalCanvasKey(b?.allTracks?.().find(track=>track.id===id)):null;
 }
 async function localCanvasFile(key,file){
  // Read the file while the picker grant is active. WebKit may refuse to
  // copy a picker-backed File into IndexedDB even after metadata decoding.
  const bytes=file?await file.arrayBuffer():null;
  return new Promise((resolve,reject)=>{
   const open=indexedDB.open("musicbox-local-canvases",1);
   open.onupgradeneeded=()=>open.result.createObjectStore("clips");
   open.onerror=()=>reject(open.error);
   open.onsuccess=()=>{
    const db=open.result;
    const tx=db.transaction("clips",file?"readwrite":"readonly"),store=tx.objectStore("clips");
    const req=file?store.put(bytes,key):store.get(key);
    tx.oncomplete=()=>{
     db.close();
     const value=req.result;
     resolve(value instanceof ArrayBuffer?new Blob([value],{type:"video/mp4"}):value);
    };
    tx.onabort=()=>{db.close();reject(tx.error)};
   };
  });
 }
 function hasCanvasDuration(video){
  return Number.isFinite(video.duration)&&video.duration>=3&&video.duration<=8.05;
 }
 function isHorizontalCanvas(video){
  return video.videoHeight>0&&Math.abs(video.videoWidth/video.videoHeight-16/9)<.02;
 }
 function verifyLocalCanvas(file){
  return new Promise(resolve=>{
   const probe=document.createElement("video"),url=URL.createObjectURL(file);
   const finish=valid=>{
    clearTimeout(timeout);
    probe.onloadedmetadata=probe.onerror=null;
    probe.removeAttribute("src");
    probe.load();
    URL.revokeObjectURL(url);
    resolve(valid);
   };
   const timeout=setTimeout(()=>finish(false),12000);
   probe.onloadedmetadata=()=>finish(hasCanvasDuration(probe)&&isHorizontalCanvas(probe));
   probe.onerror=()=>finish(false);
   probe.preload="metadata";
   probe.src=url;
  });
 }
 function releaseLocalCanvas(){
  if(localCanvasUrl)URL.revokeObjectURL(localCanvasUrl);
  localCanvasUrl=null;
 }
 function wantsCanvasMotion(){
  return !window.matchMedia?.("(prefers-reduced-motion: reduce)")?.matches&&!navigator.connection?.saveData;
 }
 function showLocalCanvas(file){
  stopCanvas();
  releaseLocalCanvas();
  localCanvasUrl=URL.createObjectURL(file);
  canvasSource={url:localCanvasUrl,musicBox:true,framing:"personal"};
  canvasEnabled=wantsCanvasMotion();
  renderCanvasButton();
  updateCanvas(api()?.audio?.());
 }
 function canvasAssignments(files,currentKey){
  const available=new Map((api()?.allTracks?.()??[]).map(track=>[track.id,track]));
  const assignments=new Map();
  for(const file of files){
   const trackId=/\[([^\[\]]+)\]\.mp4$/i.exec(file.name)?.[1];
   const key=trackId?personalCanvasKey(available.get(trackId)):files.length===1?currentKey:null;
   if(key&&!assignments.has(key))assignments.set(key,file);
  }
  return assignments;
 }
 async function importLocalCanvas(event){
  const input=event.currentTarget,files=Array.from(input.files??[]),button=$("imVideoImport");
  const key=canvasImportKey;
  canvasImportKey=null;
  input.value="";
  if(!files.length||!button||button.disabled||!key||currentPersonalCanvasKey()!==key)return;
  const assignments=canvasAssignments(files,key);
  let saved=0,storageError=false;
  button.disabled=true;
  try{
   for(const [trackKey,file] of assignments){
    if(!/\.mp4$/i.test(file.name)||!await verifyLocalCanvas(file))continue;
    await localCanvasFile(trackKey,file);
    ++saved;
    if(currentPersonalCanvasKey()===trackKey){
     ++canvasRevision;
     showLocalCanvas(file);
    }
   }
  }catch(e){storageError=true}
  finally{button.disabled=false}
  if(api()?.profile?.()!=="Ste")return;
  if(files.length>1){
   api()?.toast?.(`Canvas salvati su questo dispositivo: ${saved} di ${files.length}.`);
  }else if(saved){
   api()?.toast?.("Canvas salvato su questo dispositivo.");
  }else if(storageError){
   api()?.toast?.("Non riesco a salvare il Canvas su questo dispositivo.");
  }else{
   api()?.toast?.("Scegli un MP4 orizzontale 16:9 da 3 a 8 secondi per un brano di Ste.");
  }
 }
 function canvasFor(track){
  if(api()?.profile?.()!=="Ste"||!track?.id)return null;
  const musicBox=Object.hasOwn(musicBoxClips,track.id);
  if(!musicBox&&!Object.hasOwn(reviewedCanvasCatalog,track.id))return newSteCanvasFor(track);
  const entry=(musicBox?musicBoxClips:reviewedCanvasCatalog)[track.id];
  if(entry.file!==track.file||entry.artist!==track.artist||entry.title!==track.title)return null;
  if(!musicBox&&(!["spotify-canvas","official-loop","official-excerpt"].includes(entry.kind)||!entry.evidence))return null;
  try{
   const url=new URL(entry.url,document.baseURI);
   if(url.username||url.password||!/\.(mp4|m4v|webm)$/i.test(url.pathname))return null;
   if(musicBox&&url.origin!==location.origin)return null;
   const portrait=musicBox&&entry.portrait?new URL(entry.portrait,document.baseURI).href:null;
   return url.protocol==="https:"||(url.protocol==="http:"&&url.origin===location.origin)?{url:url.href,musicBox,framing:entry.framing,portrait}:null;
  }catch(_){return null}
 }
 function stopCanvas(){
  $("immersivePanel")?.classList.remove("im-video-live");
  window.MusicBoxImmersiveAnimation?.stop($("imSongAnimation"));
  const label=$("imAnimationLabel");
  if(label){label.hidden=true;label.textContent="Animazione Music Box"}
  canvasRequest=null;
  canvasLoadStarted=0;
  const video=$("imVideo");
  if(!video?.hasAttribute("src"))return;
  video.pause();
  video.removeAttribute("src");
  video.removeAttribute("data-music-box-clip");
  video.load();
  video.hidden=true;
 }
 function renderCanvasButton(){
  const button=$("imVideoToggle");
  if(!button)return;
  button.hidden=!canvasSource&&!songAnimation;
  button.setAttribute("aria-pressed",String(canvasEnabled));
  button.textContent=canvasEnabled?"Copertina":"Animazione";
  const importer=$("imVideoImport");
  if(importer){
   importer.hidden=!localCanvasKey;
   importer.textContent=localCanvasUrl?"Cambia Canvas":"Aggiungi Canvas";
  }
 }
 function configureCanvas(track){
  const revision=++canvasRevision;
  stopCanvas();
  releaseLocalCanvas();
  canvasSource=publishedCanvasSource=canvasFor(track);
  const key=localCanvasKey=personalCanvasKey(track);
  // A newer widescreen clip must not start a network load while we look
  // for its personal override. A late offline error could otherwise
  // replace a valid IndexedDB Blob that has just been attached.
  canvasWaitingForLocal=key&&(publishedCanvasSource?.framing==="widescreen"||publishedCanvasSource?.portrait)?revision:0;
  songAnimation=window.MusicBoxImmersiveAnimation?.find(track,api()?.profile?.())??null;
  canvasEnabled=!!(canvasSource||songAnimation)&&wantsCanvasMotion();
  renderCanvasButton();
  if(key){
   localCanvasFile(key).catch(()=>null).then(file=>{
    if(canvasWaitingForLocal===revision)canvasWaitingForLocal=0;
    if(canvasRevision===revision&&currentPersonalCanvasKey()===key&&file instanceof Blob)showLocalCanvas(file);
   });
  }
 }
 function failCanvas(){
  canvasSource=localCanvasUrl?publishedCanvasSource:null;
  canvasEnabled=!!(canvasSource||songAnimation)&&canvasEnabled;
  stopCanvas();
  releaseLocalCanvas();
  renderCanvasButton();
 }
 function audioNeedsBuffer(audio){
  return audio.seeking||audio.readyState<HTMLMediaElement.HAVE_FUTURE_DATA;
 }
 function updateCanvas(audio){
  if(!opened||!canvasEnabled||canvasWaitingForLocal)return;
  const stage=$("imSongAnimation");
  if(pageAway||document.hidden||window.MusicBoxRoom?.isActive?.()||!audio||audio.paused||audio.ended){
   if(canvasLoadStarted||stage&&!stage.hidden)stopCanvas();
   return;
  }
  const needsBuffer=audioNeedsBuffer(audio);
  window.MusicBoxImmersiveAnimation?.setSuspended?.(stage,needsBuffer);
  if(needsBuffer){
   // Leave the last visual frame in place while playback refills its buffer.
   if(canvasLoadStarted){
    canvasLoadStarted=Date.now();
    canvasRequest=null;
    $("imVideo")?.pause();
   }
   return;
  }
  if(!canvasSource){
   if(!songAnimation||!stage?.hidden)return;
   if(!window.MusicBoxImmersiveAnimation?.start(stage,songAnimation)){
    songAnimation=null;canvasEnabled=false;renderCanvasButton();return;
   }
   $("immersivePanel")?.classList.add("im-video-live");
   $("imAnimationLabel").hidden=false;
   return;
  }
  const video=$("imVideo");
  if(!video)return;
  // Choose only one encode. Rotate to the other without touching the audio.
  const portrait=canvasSource.portrait&&matchMedia("(max-width:850px) and (orientation:portrait)").matches;
  const sourceUrl=portrait?canvasSource.portrait:canvasSource.url;
  if(canvasLoadStarted&&video.getAttribute("src")!==sourceUrl)stopCanvas();
  if(!canvasLoadStarted){
   canvasLoadStarted=Date.now();
   video.muted=true;
   video.defaultMuted=true;
   video.hidden=false;
   if(canvasSource.musicBox)video.dataset.musicBoxClip=portrait?"eva-portrait":canvasSource.framing||"";
   video.src=sourceUrl;
   video.load();
  }
  if(video.error){failCanvas();return}
  if(video.readyState<1){
   if(Date.now()-canvasLoadStarted>12000)failCanvas();
   return;
  }
  if(!hasCanvasDuration(video)||(localCanvasUrl&&!isHorizontalCanvas(video))){failCanvas();return}
  const panel=$("immersivePanel");
  if(video.readyState>=2&&!video.paused&&!video.seeking){
   panel?.classList.add("im-video-live");
   const label=$("imAnimationLabel");
   label.textContent=localCanvasUrl?"Canvas personale":"Animazione Music Box";
   label.hidden=!canvasSource.musicBox;
  }else if(!panel?.classList.contains("im-video-live")&&Date.now()-canvasLoadStarted>12000){
   failCanvas();
   return;
  }
  if((video.paused||video.ended)&&!canvasRequest){
   // Restart a finished clip once. WebKit can repeatedly seek with the native loop flag.
   if(video.ended)video.currentTime=0;
   const request=video.play();
   canvasRequest=request;
   request.then(()=>{
    if(canvasRequest===request)canvasRequest=null;
   },()=>{
    if(canvasRequest===request)failCanvas();
   });
  }
 }
 function toggleCanvas(){
  if(!opened||!canvasSource&&!songAnimation)return;
  canvasEnabled=!canvasEnabled;
  if(canvasEnabled)updateCanvas(api()?.audio?.());
  else stopCanvas();
  renderCanvasButton();
 }
 function closeSyncControls(){
 const panel=$("imSyncPanel"),button=$("imSyncToggle");
 if(panel)panel.hidden=true;
 button?.setAttribute("aria-expanded","false");
}
function updateSyncValue(){
 const id=api()?.currentId?.();
 const value=Number(api()?.lyricsDelay?.(id));
 const seconds=Number.isFinite(value)?value:0;
 const label=$("imSyncValue");
 if(label)label.textContent=(seconds>0?"+":"")+seconds.toFixed(1).replace(".",",")+" s";
}
function changeSyncDelay(amount){
 if(!opened||!lyricTimed)return;
 const bridge=api(),id=bridge?.currentId?.();
 if(!id||String(id)!==String(lastLyricsId))return;
 const current=Number(bridge?.lyricsDelay?.(id));
 const previous=Number.isFinite(current)?current:0;
 const value=Math.max(-8,Math.min(8,Math.round((previous+amount)*10)/10));
 if(bridge?.setLyricsDelay?.(id,value)!==true)return;
 updateSyncValue();
 // Refresh the position of the phrase using the corrected media clock.
 renderLyrics(false);
}
function toggleSyncControls(){
 if(!opened||!lyricTimed||$("imSyncToggle")?.hidden)return;
 const panel=$("imSyncPanel"),button=$("imSyncToggle");
 if(!panel||!button)return;
 const show=panel.hidden;
 panel.hidden=!show;
 button.setAttribute("aria-expanded",String(show));
 if(show)updateSyncValue();
}
function fillCurrent(){
 const b=api(),id=b?.currentId?.(),t=b?.allTracks?.()?.find(x=>x.id===id);
 if(!opened)return;
 const title=t?.title||"Nessuna traccia",artist=t?.artist||"Music Box",img=safeCover(t);
 $("imTitle").textContent=title;
 $("imArtist").textContent=artist;
 $("imCover").style.backgroundImage=img?"url("+JSON.stringify(img)+")":"";
 $("imBackdrop").style.backgroundImage=img?"url("+JSON.stringify(img)+")":"";
 $("imCover").classList.toggle("im-no-cover",!img);
 $("imCover").setAttribute("aria-label",img?"Copertina di "+title:"Copertina non disponibile per "+title);
 $("imBackdrop").classList.toggle("im-no-cover",!img);
 atmosphereForTrack(id,title,artist);
 configureCanvas(t);
 closeSyncControls();
 lastLyricsId="";
 lastLyrics=null;
 lastLine=-1;
 lastLyricsSignature="";lyricRows=[];lyricTimed=false;lastLyricScrollAt=0;
 lyricPointer=null;suppressLyricTapUntil=0;
 $("imKaraoke").textContent="";
 $("imKaraoke").classList.remove("has-lines");
 renderLyrics(true);
}
function renderLyrics(force){
 const b=api(),id=b?.currentId?.(),karaoke=$("imKaraoke");
 if(!opened||!id||!karaoke)return;
 if(lastLyricsId!==id||force){
  const incoming=b?.lyricsData?.()||null;
  // A deferred lyric-provider callback can still expose the previous
  // recording during DJ handoff. Never show that text on the new song.
  const next=incoming?.id!=null&&String(incoming.id)!==String(id)?
   null:incoming;
  const signature=JSON.stringify([next?.text||"",next?.synced||[]]);
  if(lastLyricsId!==id||signature!==lastLyricsSignature){
   lastLyrics=next;lastLyricsId=id;lastLyricsSignature=signature;lastLine=-1;
   // ASR-corrected starts may reorder adjacent LRC lines; the binary-like
   // media-clock scan below must always receive chronological cues.
   const synced=Array.isArray(next?.synced)?
    next.synced.filter(row=>Number.isFinite(Number(row?.t))&&String(row?.text||"").trim())
     .sort((a,b)=>Number(a.t)-Number(b.t)):[];
   lyricTimed=synced.length>=3;
   const plain=String(next?.text||"").trim();
   let plainRows=plain.split(/\r?\n/).map(line=>line.trim()).filter(Boolean);
   // Untimed text has no timestamps. Reflow a large paragraph into rows.
   if(!lyricTimed&&plainRows.length<2&&plain.length>110){
    plainRows=[];let row="";
    for(const word of plain.split(/\s+/)){
     if(row&&row.length+word.length+1>58){plainRows.push(row);row=""}
     row+=(row?" ":"")+word;
    }
    if(row)plainRows.push(row);
   }
   lyricRows=(lyricTimed?synced.map(row=>({text:String(row.text).trim(),t:Number(row.t),
      ...(row.end!=null&&Number.isFinite(Number(row.end))?{end:Number(row.end)}:{}),
      ...(Array.isArray(row.words)?{words:row.words}:{}),
      ...(row.partialAudio?{partialAudio:true,acousticSpans:row.acousticSpans}:{}),
      ...(row.sourceT!=null&&Number.isFinite(Number(row.sourceT))?{sourceT:Number(row.sourceT)}:{}),
      ...(row.estimated?{estimated:true}:{})})):
    plainRows.map(text=>({text}))).slice(0,500);
   window.MusicBoxImmersiveAnimation?.describeLyrics?.(songAnimation,lyricRows);
   if(!lyricRows.length)lyricRows=[{text:"Musica, luci e atmosfera."}];
   const fragment=document.createDocumentFragment();
   for(let i=0;i<lyricRows.length;i++){
    const data=lyricRows[i],row=document.createElement("p");
    row.className="im-line";
    data._elements=[]; // Display full phrases, never estimated word progress.
    row.textContent=data.text;
    // Only timed cues can seek; never guess locations from plain lyrics.
    if(lyricTimed&&Number.isFinite(data.t)&&data.t>=0){
     row.classList.add("im-seekable");
     // Real DOM supplies dataset/attributes; older lyric test doubles
     // expose only text and classList. Keep those simulations compatible.
     if(row.dataset)row.dataset.seekIndex=String(i);
     else row.setAttribute?.("data-seek-index",String(i));
     row.tabIndex=0;
     row.setAttribute?.("role","button");
     row.setAttribute?.("aria-label","Vai a "+fmt(data.t)+": "+data.text);
     row.title="Vai a "+fmt(data.t);
    }
    fragment.appendChild(row);
   }
   karaoke.replaceChildren(fragment);
   karaoke.classList.toggle("has-lines",!!next?.text||lyricTimed);
   karaoke.classList.toggle("approximate",!lyricTimed);
   const status=$("imLyricModeLabel");
   if(status)status.textContent=lyricTimed?
     "SINCRONIZZATO PER FRASI":next?.text?"TESTO NON SINCRONIZZATO":"SOLO MUSICA";
   const syncButton=$("imSyncToggle");
   if(syncButton)syncButton.hidden=!lyricTimed;
   if(!lyricTimed)closeSyncControls();
   else updateSyncValue();
   karaoke.scrollTop=0;
  }
  lastLyricsRefreshAt=Date.now();
 }
 const audio=b?.audio?.(),time=Math.max(0,Number(audio?.currentTime)||0);
 // LRC timestamps are line onsets. Never highlight before the onset:
 // an adjustable positive delay makes the lyrics enter later, not earlier.
 const delay=Number(b?.lyricsDelay?.(id));
 const adjusted=time-(Number.isFinite(delay)?delay:0);
 let index=lyricTimed?-1:0;
 if(lyricTimed){
  for(let i=0;i<lyricRows.length;i++){
   if(lyricRows[i].t<=adjusted)index=i;
   else break;
  }
 }else if(lyricRows.length>1){
  // Plain text follows approximate playback progress, NOT fake LRC timings.
  const duration=Number(audio?.duration)||0;
  if(duration>1){
   const progress=Math.min(1,Math.max(0,(time-3)/Math.max(1,duration-9)));
   index=Math.min(lyricRows.length-1,Math.floor(progress*lyricRows.length));
  }
 }
 if(lyricTimed&&index===lyricRows.length-1){
  const last=lyricRows[index],lastWord=last.words?.[last.words.length-1];
  const wordEnd=Number(lastWord?.end);
  const phraseEnd=Number(last.end);
  const measuredExpiry=Number.isFinite(phraseEnd)&&phraseEnd>=last.t?
    phraseEnd+2.5:Number.isFinite(wordEnd)&&wordEnd>=last.t?
    wordEnd+2.5:last.t+9;
  const partialEnd=Math.max(-Infinity,...(last.acousticSpans||[]).map(w=>Number(w.end)).filter(Number.isFinite));
  const expiry=Math.max(measuredExpiry,partialEnd+2.5);
  // A missing final LRC line must NOT leave an unrelated phrase
  // brightly active throughout a long instrumental outro.
  if(adjusted>expiry)index=lyricRows.length;
 }
 // A verified phrase can finish well before the next lyric cue.
 // During instrumental gaps clear its highlight without advancing to a
 // future line or marking unsung verses as already performed.
 // Never guess the end from unverified LRC line-start timestamps.
 if(lyricTimed&&index>=0&&index<lyricRows.length-1){
  const row=lyricRows[index],next=lyricRows[index+1];
  const end=row.end!=null?Number(row.end):
   row.estimated!==true&&row.words?.length?
    Number(row.words[row.words.length-1]?.end):NaN;
  const nextAt=Number(next.t);
  if(Number.isFinite(end)&&end>=row.t&&Number.isFinite(nextAt)&&
     nextAt-end>4&&adjusted>end+1.5){
   if(lastLine>=0&&lastLine<karaoke.children.length)
    karaoke.children[lastLine].classList.remove("active");
   lastLine=-1;
   return;
  }
 }
 if(index===lastLine){
  if(index>=0&&index<lyricRows.length)
   window.MusicBoxWordKaraoke?.paintWords(
    lyricRows[index],lyricRows[index]._elements,adjusted);
  return;
 }
 // Only the changed passage needs DOM class updates. Toggling all 500
 // rows at every sung line caused layout/style stalls on GPU-busy desktops.
 const previous=lastLine;
 lastLine=index;
 const lines=karaoke.children;
 if(previous>=0&&previous<lines.length)
  lines[previous].classList.remove("active");
 if(index>=0&&index<lines.length)
  lines[index].classList.add("active");
 if(index>previous){
  for(let i=Math.max(0,previous);i<index;i++)lines[i]?.classList.add("past");
 }else if(index<previous){
  for(let i=Math.max(0,index);i<previous;i++)lines[i]?.classList.remove("past");
 }
 const active=lines[index];
 if(active){
  window.MusicBoxWordKaraoke?.paintWords(
   lyricRows[index],lyricRows[index]._elements,adjusted);
  const top=Math.max(0,active.offsetTop-(karaoke.clientHeight-active.offsetHeight)/2);
  // A user seek can jump dozens of verses: cancel the previous smooth
  // animation instead of forcing Safari to finish it before showing lyrics.
  // Closely spaced rap/fast lyrics can change lines faster than Safari's
  // smooth-scroll animation finishes. Repeated animations then queue up,
  // appearing to freeze or lag despite correct media-clock timestamps.
  const now=performance.now();
  const rapid=lastLyricScrollAt>0&&now-lastLyricScrollAt<450;
  lastLyricScrollAt=now;
  const reducedMotion=window.matchMedia?.("(prefers-reduced-motion: reduce)")?.matches===true;
  const jumped=Math.abs(index-previous)>3||audio?.seeking||rapid||reducedMotion;
  if(jumped){
   karaoke.style.scrollBehavior="auto";
   karaoke.scrollTop=top;
   karaoke.style.removeProperty("scroll-behavior");
  }else{
   try{karaoke.scrollTo({top,behavior:"smooth"})}
   catch(_){karaoke.scrollTop=top}
  }
 }
}
function visualsCanPaint(){return opened&&!pageAway&&!document.hidden}
function cancelVisualWork(){
 if(anim)clearTimeout(anim);
 anim=0;
 if(lyricAnimation)cancelAnimationFrame(lyricAnimation);
 lyricAnimation=0;
}
function suspendVisuals(){
 if(!opened)return;
 cancelVisualWork();
 $("immersivePanel")?.classList.add("im-away");
 // Stops only the muted Canvas video and the scene renderer, never audio.
 stopCanvas();
}
function resumeVisuals(){
 if(!visualsCanPaint())return;
 $("immersivePanel")?.classList.remove("im-away");
 if(!anim)paint();
}
function visualText(id,value){
 const node=$(id);
 if(node.textContent!==value)node.textContent=value;
}
// Advance LRC lines at media-clock precision without repainting the player.
function precisionLyrics(){
 lyricAnimation=0;
 if(!visualsCanPaint())return;
 const a=api()?.audio?.();
 if(!a||a.paused||a.ended||audioNeedsBuffer(a))return;
 renderLyrics(false);
 lyricAnimation=requestAnimationFrame(precisionLyrics);
}
function paint(){
 anim=0;
 if(!visualsCanPaint())return;
 const b=api(),a=b?.audio?.(),id=b?.currentId?.()||"",profile=b?.profile?.()||"";
 if(id!==lastId||profile!==lastProfile){lastId=id;lastProfile=profile;fillCurrent()}
 const length=Number.isFinite(a?.duration)?Math.max(0,Number(a.duration)):0;
 const position=Number.isFinite(a?.currentTime)?Math.max(0,Number(a.currentTime)):0;
 const seek=$("imSeek");
 if(!seek.matches(":active")&&document.activeElement!==seek){
  const value=length?String(Math.min(1000,Math.round(position/length*1000))):"0";
  if(seek.value!==value)seek.value=value;
 }
 const progress=(Math.max(0,Math.min(1000,Number(seek.value)||0))/10)+"%";
 if(seek.style.getPropertyValue("--im-progress")!==progress)seek.style.setProperty("--im-progress",progress);
 visualText("imCurrent",fmt(position));
 visualText("imDuration",fmt(length));
 const room=window.MusicBoxRoom;
 const paused=room?.isActive?.()&&typeof room.shouldPlay==="function"
  ? !room.shouldPlay():!a||a.paused;
 const toggle=$("imToggle");
 // SVGElement.hidden is not reliably reflected as the HTML hidden
 // attribute (notably on Safari/WebKit). Set real attributes so the
 // stylesheet's svg[hidden] rule actually hides the inactive symbol.
 const playIcon=toggle.querySelector(".im-play-icon");
 const pauseIcon=toggle.querySelector(".im-pause-icon");
 if(paused){
  playIcon.removeAttribute("hidden");
  pauseIcon.setAttribute("hidden","");
 }else{
  playIcon.setAttribute("hidden","");
  pauseIcon.removeAttribute("hidden");
 }
 toggle.setAttribute("aria-label",paused?"Riprendi":"Metti in pausa");
 toggle.setAttribute("aria-pressed",String(!paused));
 $("immersivePanel").classList.toggle("im-paused",paused);
 if(!$("imSyncPanel")?.hidden)updateSyncValue();
 visualText("imState",room?.isActive?.()?"ASCOLTO CONDIVISO":"ORA IN RIPRODUZIONE");
 $("imVisualizer").classList.toggle("im-stopped",!a||a.paused);
 updateCanvas(a);
 if(Date.now()-lastLyricsRefreshAt>1800)renderLyrics(true);
 else renderLyrics(false);
 if(!lyricAnimation&&a&&!a.paused&&!a.ended&&!audioNeedsBuffer(a))
   lyricAnimation=requestAnimationFrame(precisionLyrics);
 anim=window.setTimeout(paint,120);
}
function open(){
 if(opened||!api()?.audio?.())return;
 const root=$("immersivePanel");if(!root)return;
 focusBefore=document.activeElement;
 opened=true;lastId="";lastProfile="";lastLyricsId="";
 closeSyncControls();
 root.classList.remove("im-focus");
 $("imFocusToggle").setAttribute("aria-pressed","false");
 $("imFocusToggle").innerHTML='Focus testo <span aria-hidden="true">⤢</span>';
 lockBefore=document.body.classList.contains("no-scroll");
 root.hidden=false;
 document.body.classList.add("no-scroll");
 $("btnImmersive")?.setAttribute("aria-expanded","true");
 if(visualsCanPaint())resumeVisuals();else suspendVisuals();
 $("imClose").focus({preventScroll:true});
}
function close(){
 if(!opened)return;
 opened=false;
 ++canvasRevision;
 stopCanvas();releaseLocalCanvas();canvasSource=null;publishedCanvasSource=null;
 localCanvasKey=null;canvasImportKey=null;canvasWaitingForLocal=0;songAnimation=null;canvasEnabled=false;renderCanvasButton();
 closeSyncControls();
 lyricPointer=null;suppressLyricTapUntil=0;
 cancelVisualWork();
 $("immersivePanel").hidden=true;
 $("btnImmersive")?.setAttribute("aria-expanded","false");
 if(!lockBefore)document.body.classList.remove("no-scroll");
 try{focusBefore?.focus?.({preventScroll:true})}catch(e){}
}
function toggle(){opened?close():open()}
function toggleFocus(){
 if(!opened)return;
 const enabled=$("immersivePanel").classList.toggle("im-focus"),button=$("imFocusToggle");
 button.setAttribute("aria-pressed",String(enabled));
 button.setAttribute("aria-label",enabled?"Riduci il testo":"Ingrandisci il testo");
 button.innerHTML=enabled?'Mostra copertina <span aria-hidden="true">⤡</span>':
  'Focus testo <span aria-hidden="true">⤢</span>';
 lastLine=-1;renderLyrics(false);
}
function seekToPhrase(target){
 if(!opened||!lyricTimed)return;
 const karaoke=$("imKaraoke"),line=target?.closest?.(".im-line[data-seek-index]");
 if(!line||line.parentElement!==karaoke)return;
 const index=Number(line.dataset.seekIndex),id=api()?.currentId?.();
 if(!Number.isSafeInteger(index)||index<0||index>=lyricRows.length||
    String(id)!==String(lastLyricsId))return; // Handoff or stale text.
 const cue=lyricRows[index],b=api(),a=b?.audio?.();
 const start=Number(cue?.t),duration=Number(a?.duration);
 if(!a||!Number.isFinite(start)||start<0||!Number.isFinite(duration)||duration<=0)return;
 // Positive lyric delay means a phrase is shown later than the raw LRC onset.
 const delay=Number(b?.lyricsDelay?.(id));
 const seconds=Math.max(0,Math.min(duration,start+(Number.isFinite(delay)?delay:0)));
 const room=window.MusicBoxRoom;
 if(room?.isActive?.())room.control("seek",{seconds});
 else{try{a.currentTime=seconds}catch(e){return}}
 // Keep the same paused/playing state. Room seeks become visible when
 // the room's authoritative media clock catches up.
 $("imCurrent").textContent=fmt(seconds);
 if(!room?.isActive?.())renderLyrics(false);
}
function seekTo(){
 const b=api(),a=b?.audio?.();if(!a||!Number.isFinite(a.duration)||a.duration<=0)return;
 const seconds=Math.min(a.duration,Math.max(0,Number($("imSeek").value)/1000*a.duration));
 if(window.MusicBoxRoom?.isActive?.())window.MusicBoxRoom.control("seek",{seconds});
 else {try{a.currentTime=seconds}catch(e){}}
 $("imCurrent").textContent=fmt(seconds);
}
function togglePlayback(){
 const b=api();
 if(window.MusicBoxRoom?.isActive?.()){
  const desired=window.MusicBoxRoom.shouldPlay?.();
  window.MusicBoxRoom.control(desired?"pause":"play");
 }else b?.togglePlayback?.();
}
function goNext(){const b=api();if(window.MusicBoxRoom?.isActive?.())window.MusicBoxRoom.control("next");else b?.next?.()}
function goBack(){const b=api();if(window.MusicBoxRoom?.isActive?.())window.MusicBoxRoom.control("previous");else b?.previous?.()}
function textPanel(){
 close();
 const button=$("btnLyrics");
 if(button&&!button.hidden)button.click();
 else api()?.toast?.("Il testo di questa canzone non è ancora disponibile.");
}
function start(){
 $("btnImmersive")?.addEventListener("click",toggle);
 $("imClose")?.addEventListener("click",close);
 $("imToggle")?.addEventListener("click",togglePlayback);
 $("imPrev")?.addEventListener("click",goBack);
 $("imNext")?.addEventListener("click",goNext);
 $("imLyrics")?.addEventListener("click",textPanel);
 $("imFocusToggle")?.addEventListener("click",toggleFocus);
 $("imSyncToggle")?.addEventListener("click",toggleSyncControls);
 $("imVideoToggle")?.addEventListener("click",toggleCanvas);
 $("imVideoImport")?.addEventListener("click",()=>{
  canvasImportKey=currentPersonalCanvasKey();
  if(canvasImportKey)$("imVideoFile")?.click();
 });
 $("imVideoFile")?.addEventListener("change",importLocalCanvas);
 $("imVideo")?.addEventListener("ended",()=>updateCanvas(api()?.audio?.()));
 document.addEventListener("visibilitychange",()=>{
  if(document.hidden)suspendVisuals();
  else resumeVisuals();
 });
 window.addEventListener("pagehide",()=>{pageAway=true;suspendVisuals()});
 window.addEventListener("pageshow",()=>{pageAway=false;resumeVisuals()});
 $("imSyncEarlier")?.addEventListener("click",()=>changeSyncDelay(-.2));
 $("imSyncLater")?.addEventListener("click",()=>changeSyncDelay(.2));
 $("imSyncReset")?.addEventListener("click",()=>{
  if(!opened||!lyricTimed)return;
  const id=api()?.currentId?.();
  if(id&&String(id)===String(lastLyricsId)&&api()?.setLyricsDelay?.(id,0)===true){
   updateSyncValue();renderLyrics(false);
  }
 });
 $("imSeek")?.addEventListener("change",seekTo);
 const karaoke=$("imKaraoke");
 // Use event delegation because lyric rows are replaced when the track changes.
 // Pointer movement protects manual scrolling from becoming accidental seeks.
 karaoke?.addEventListener("pointerdown",e=>{
  if(!e.target?.closest?.(".im-seekable")||e.button!==0)return;
  lyricPointer={x:e.clientX,y:e.clientY,scroll:karaoke.scrollTop};
 });
 karaoke?.addEventListener("pointermove",e=>{
  if(lyricPointer&&(Math.abs(e.clientX-lyricPointer.x)>12||
      Math.abs(e.clientY-lyricPointer.y)>12))
   suppressLyricTapUntil=performance.now()+600;
 },{passive:true});
 karaoke?.addEventListener("pointerup",e=>{
  if(lyricPointer&&(Math.abs(e.clientX-lyricPointer.x)>12||
      Math.abs(e.clientY-lyricPointer.y)>12||
      Math.abs(karaoke.scrollTop-lyricPointer.scroll)>12))
   suppressLyricTapUntil=performance.now()+600;
  lyricPointer=null;
 });
 karaoke?.addEventListener("pointercancel",()=>{
  lyricPointer=null;suppressLyricTapUntil=performance.now()+600;
 });
 // Safari may issue touch events even when pointer events are coalesced.
 let touchStart=null;
 karaoke?.addEventListener("touchstart",e=>{
  const t=e.touches?.[0];
  touchStart=t?{x:t.clientX,y:t.clientY,scroll:karaoke.scrollTop}:null;
 },{passive:true});
 karaoke?.addEventListener("touchmove",e=>{
  const t=e.touches?.[0];
  if(touchStart&&(Math.abs(t.clientX-touchStart.x)>12||
      Math.abs(t.clientY-touchStart.y)>12||
      Math.abs(karaoke.scrollTop-touchStart.scroll)>12))
   suppressLyricTapUntil=performance.now()+600;
 },{passive:true});
 karaoke?.addEventListener("touchend",e=>{
  const t=e.changedTouches?.[0];
  if(t&&touchStart&&(Math.abs(t.clientX-touchStart.x)>12||
      Math.abs(t.clientY-touchStart.y)>12||
      Math.abs(karaoke.scrollTop-touchStart.scroll)>12))
   suppressLyricTapUntil=performance.now()+600;
  touchStart=null;
 },{passive:true});
 karaoke?.addEventListener("touchcancel",()=>{
  touchStart=null;suppressLyricTapUntil=performance.now()+600;
 },{passive:true});
 karaoke?.addEventListener("click",e=>{
  if(performance.now()<suppressLyricTapUntil)return;
  seekToPhrase(e.target);
 });
 karaoke?.addEventListener("keydown",e=>{
  if(e.key!=="Enter"&&e.key!==" ")return;
  if(!e.target?.matches?.(".im-seekable"))return;
  e.preventDefault();
  seekToPhrase(e.target);
 });
 $("imSeek")?.addEventListener("input",()=>{
  const a=api()?.audio?.(),seek=$("imSeek");
  $("imCurrent").textContent=fmt((Number(a?.duration)||0)*Number(seek.value)/1000);
  seek.style.setProperty("--im-progress",(Number(seek.value)/10)+"%");
 });
 const root=$("immersivePanel");
 root?.addEventListener("pointerdown",e=>{if(e.target===root)close()});
 // A swipe inside karaoke must SCROLL the lyrics, not dismiss the player.
 root?.addEventListener("touchstart",e=>{
  const target=e.target;
  const dismissible=target===root||target.closest?.(".im-head");
  gestureY=dismissible?e.touches?.[0]?.clientY??null:null;
 },{passive:true});
 root?.addEventListener("touchend",e=>{
  if(gestureY!=null&&e.changedTouches?.[0]?.clientY-gestureY>140)close();
  gestureY=null;
 },{passive:true});
 document.addEventListener("keydown",e=>{
  if(e.key==="Escape"&&opened){
   e.preventDefault();
   if(!$("imSyncPanel")?.hidden)closeSyncControls();
   else close();
  }
 });
 window.addEventListener("popstate",()=>{if(opened)close()});
 const btn=$("btnImmersive");
 if(btn){btn.hidden=false;btn.disabled=false;btn.setAttribute("aria-expanded","false")}
}
window.MusicBoxImmersive={open,close,isOpen:()=>opened};
if(document.readyState==="loading")document.addEventListener("DOMContentLoaded",start,{once:true});else start();
})();
