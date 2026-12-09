/* Music Box · ascolto condiviso. Questo modulo non legge password o dati palestra.
 * Ogni stanza dura 12 ore e richiede un invito con token crittografico. */
(function(){
"use strict";
const ENDPOINT="https://adnteitlhopehllutlua.supabase.co/functions/v1/musicbox-listen-together";
const $=id=>document.getElementById(id);
const bridge=()=>window.MusicBoxBridge;
let creds=null,room=null,invitation=null,inviteUrl="",refreshingSession=-1,localPlay=false,lastRevision=0;
// Invalidate late network replies whenever the user exits.
let roomSessionGeneration=0;
let inviteStatus="",filterKey="",filterPending=false,rosterKey="",roomReturnFocus=null,avatarRun=null;
let connection="idle",serverClock=null,roomNotice="",closePrompt=false,closingRun=null,rememberPhotoDraft=false;
const closedNotice="Il creatore ha chiuso la stanza per tutti.";
const isClosed=e=>e?.code==="ROOM_CLOSED";
const invitePattern=/^#musicbox-room=([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\.([0-9a-f]{64})$/i;
const pendingInviteKey="mb.stanza.invite.v2";
const matchesScope=item=>!Array.isArray(room?.libraryProfiles)||
  room.libraryProfiles.includes(item?.profile)&&(room.libraryChoices||[]).includes(item?.profile);
function explainRoomError(e){
 if(isClosed(e))return closedNotice;
 const s=String(e?.message||"");
 if(/not found or expired/i.test(s))return "L’invito è scaduto o la stanza non esiste più. Chiedi un nuovo link a chi l’ha creata.";
 if(/not authorized|invalid invitation|shared invite/i.test(s))return "Link non valido per questa stanza. Chiedi a chi l’ha creata di copiarlo di nuovo.";
 if(/request too large/i.test(s))return "La libreria è troppo grande per questo invito. Nessun brano è stato modificato.";
 if(/room is full/i.test(s))return "Stanza piena (8 persone). Puoi riprovare quando si libera un posto.";
 if(/room changed|queue changed/i.test(s))return "La stanza è cambiata nel frattempo. Riprova.";
 if(/no playable song/i.test(s))return "Nessun brano disponibile nelle librerie selezionate.";
 if(e?.name==="TimeoutError")return "La stanza non risponde. Il link è ancora qui: riprova.";
 if(e instanceof TypeError)return "Connessione alla stanza non riuscita. Controlla internet e riprova.";
 return s||"Connessione non riuscita.";
}
let applying=new Set(),applyRun=null,suppressEventsUntil=0,attachedAudio=null,needsGesture=false;
let stalledPlayback=null;
const roomMediaDeadline=7000;
const roomPollMs=1800,roomDuoPollMs=850,roomResumeWindowMs=20000;
let roomStateBackoffUntil=0;
let commandChain=Promise.resolve(),commandsQueued=0;
// L'ultimo comando Play/Pausa prevale immediatamente sul polling.
let pendingPlayback=null,playbackSequence=0;
// When both state objects are null, optional-chained ids would both be
// undefined: undefined===undefined must NEVER try pendingPlayback.playing.
// This was aborting draw() halfway through room departure.
const shouldPlay=()=>Boolean(pendingPlayback&&creds&&pendingPlayback.id===creds.id)?
  Boolean(pendingPlayback.playing):Boolean(room?.playing);
const suppress=()=>{suppressEventsUntil=Date.now()+650;};
// I comandi intenzionali non devono essere bloccati dalla breve protezione
// contro gli eventi echo (play/seek) prodotti dal server.
const isApplying=()=>applying.size>0;
const isRemoteEvent=()=>isApplying()||Date.now()<suppressEventsUntil;
function beginRoomPlayback(){
 const activeSet=applying,claim={};activeSet.add(claim);
 return ()=>activeSet.delete(claim);
}
function text(el,msg){if(el&&el.textContent!==msg)el.textContent=msg;}
function status(msg){text($("stanzaStato"),msg);}
function roomTime(){
 if(!serverClock||serverClock.id!==creds?.id)return Date.now();
 return serverClock.server+Math.max(0,performance.now()-serverClock.at);
}
function observeRoomClock(id,value,sent,received){
 const server=Date.parse(value),at=(sent+received)/2;
 if(!id||!Number.isFinite(server))return;
 // The midpoint of a delayed older poll can be newer than the midpoint of
 // the command it predates. Order clock samples by request start instead.
 if(serverClock?.id===id&&(sent<serverClock.sent||
    sent===serverClock.sent&&server<=serverClock.server))return;
 // Estima il tempo di server al punto medio della richiesta; da qui
 // avanza con il tempo monotono, anche se il dispositivo cambia orario.
 serverClock={id,server,at,sent};
}
function tell(msg){if(bridge()?.toast)bridge().toast(msg);else status(msg);}
function available(){
 const app=bridge();if(!app)return [];
 const profile=app.profile();
 // The room uses the profile's actual library, not the current search or playlist.
 // Older app versions may still expose only the old bridge during a PWA update.
 const list=app.roomLibrary?.()||app.playable?.()||[];
 return list.filter(t=>{
   if(!t||!t.url)return false;
   const f=String(t.file||"");
   if(/^songs\/(?:track-\d+|youtube-[A-Za-z0-9_-]{11})\.mp3$/.test(f))return true;
   return /^cloud\/youtube-[A-Za-z0-9_-]{11}\.mp3$/.test(f) &&
     /^https:\/\/adnteitlhopehllutlua\.supabase\.co\/functions\/v1\/musicbox-import-queue\?action=audio&id=[0-9a-f-]{36}$/i.test(String(t.url));
  }).map(t=>{
   const original=String(t.copiedFrom||t.profile||"");
   return {profile,file:t.file,title:t.title,artist:t.artist||"",
     ...(original&&original!==profile?{sourceProfile:original}:{}),
     ...(t.source==="cloud-audio"?{url:t.url}:{})};
  });
}
async function request(body,keepalive=false){
 const simple=keepalive||body.action==="state";
 const abort=new AbortController(),sent=performance.now(),session=roomSessionGeneration;
 const timer=setTimeout(()=>abort.abort(new DOMException("La stanza non risponde","TimeoutError")),12000);
 try{
 // The Edge Function parses JSON from text too. A small simple POST avoids
 // waiting for a CORS preflight after iOS stops the last playing decoder.
 const res=await fetch(ENDPOINT,{method:"POST",cache:"no-store",signal:abort.signal,
  ...(keepalive?{keepalive:true}:{}),
  headers:{"Content-Type":simple?"text/plain;charset=UTF-8":"application/json"},body:JSON.stringify(body)});
 if(body.action==="state"){
  const throttled=res.status===429||res.status===402;
  if(throttled||res.status===503||res.status===546)
   roomStateBackoffUntil=Math.max(roomStateBackoffUntil,performance.now()+(throttled?30000:8000));
 }
 let result;try{result=await res.json()}catch(e){throw Error("Il cloud non risponde correttamente")}
 if(!res.ok||!result.ok){
  const error=Error(String(result.error||"Connessione non riuscita"));
  if(result.code==="ROOM_CLOSED")error.code=result.code;
  throw error;
 }
 const id=body.id||result.id;
 if(session===roomSessionGeneration&&id&&
    (id===creds?.id||id===invitation?.id||body.action==="create"))
  observeRoomClock(id,result.room?.serverNow||result.serverNow,sent,performance.now());
 return result;
 }finally{clearTimeout(timer)}
}
function save(){try{localStorage.setItem("mb.stanza.v1",creds?JSON.stringify(creds):"")}catch(e){}}
function roomTrack(item){return "stanza-"+String(item.key||item.file||"").replace(/[^a-zA-Z0-9_-]/g,"_");}
function registerTracks(){
 if(!room?.playlist)return;
 const app=bridge(),tracks=app?.allTracks();if(!tracks)return;
 // Evita O(braniStanza × braniLibreria) ad ogni polling: con 2000 brani
 // il vecchio tracks.some() ripeteva milioni di confronti.
 const known=new Map(tracks.map(t=>[t.id,t]));
 for(const item of room.playlist){
  const file=String(item.file||"");
  const cloud=/^cloud\/youtube-[A-Za-z0-9_-]{11}\.mp3$/.test(file);
  if(!cloud&&!/^songs\/(?:track-\d+|youtube-[A-Za-z0-9_-]{11})\.mp3$/.test(file))continue;
  if(cloud&&!/^https:\/\/adnteitlhopehllutlua\.supabase\.co\/functions\/v1\/musicbox-import-queue\?action=audio&id=[0-9a-f-]{36}$/i.test(String(item.url||"")))continue;
  const id=roomTrack(item);
  if(known.has(id)){
   const track=known.get(id);
   if(track?.source==="stanza-condivisa"){
    track.addedBy=String(item.addedBy||item.profile||"");
    track.sourceProfile=String(item.sourceProfile||"");
    track.ownerAccounts=Array.isArray(item.ownerAccounts)?item.ownerAccounts:[item.profile];
   }
   continue;
  }
  known.set(id,null);
  tracks.push({id,file:item.file,profile:item.profile||app.profile(),title:String(item.title||"Brano"),
   artist:String(item.artist||""),addedBy:String(item.addedBy||item.profile||""),sourceProfile:String(item.sourceProfile||""),
   ownerAccounts:Array.isArray(item.ownerAccounts)?item.ownerAccounts:[item.profile],
   url:cloud?item.url:app.urlForFile(item.file),
   source:"stanza-condivisa",builtin:true,gradient:"linear-gradient(150deg,#623cbd,#1f2135)"});
 }
}
function selected(){
 if(!room||!room.joined||!Array.isArray(room.playlist))return null;
 return room.playlist[Number(room.currentIndex)||0]||null;
}
function sameProfile(){
 if(!creds||!room)return true;
 const expected=creds.profile||(creds.role==="host"?room.hostProfile:room.guestProfile);
 const roster=Array.isArray(room.participants)?room.participants:[];
 const profiles=Array.isArray(room.participantProfiles)?room.participantProfiles:[];
 const present=!roster.length||(creds.memberName?
   roster.includes(creds.memberName):profiles.length?profiles.includes(expected):true);
 return present&&(!expected||String(expected)===String(bridge()?.profile()||""));
}

/* Coda collaborativa della stanza: usa sempre le chiavi autorizzate dal server. */
let catalog=[],catalogFor="",catalogBusy=false,drawnRevision=-1;
function nextItems(){
 if(!room?.joined||!room.playlist?.length)return [];
 const i=Number(room.currentIndex)||0;
 return [...room.playlist.slice(i+1),...room.playlist.slice(0,i)].filter(matchesScope);
}
function snapshot(songs){
 const app=bridge(),a=app?.audio(),t=app?.allTracks()?.find(t=>t.id===app.currentId());
 const isSource=!!t&&t.source!=="stanza-condivisa"&&
  (songs||room?.playlist||[]).some(x=>x.file===t.file&&x.profile===app.profile());
 return {currentKey:isSource?String(app.profile())+":"+String(t.file):"",
  playing:!!a&&!a.paused&&!a.ended,seconds:Math.max(0,Number(a?.currentTime)||0)};
}
async function hostSync(){
 if(creds?.role!=="host"||room?.joined)return;
 const activeId=creds.id,activeToken=creds.token;
 const x=snapshot(),t=room?.playlist?.[Number(room.currentIndex)||0];
 if(!x.currentKey||!room.playlist.some(t=>t.key===x.currentKey))return;
 const at=(Number(room.offset)||0)+(room.playing&&room.startedAt?
   Math.max(0,(roomTime()-Date.parse(room.startedAt))/1000):0);
 if(t?.key===x.currentKey&&!!room.playing===x.playing&&Math.abs(at-x.seconds)<3.5)return;
 try{
  const res=await request({action:"host-sync",id:creds.id,token:creds.token,...x});
  if(creds?.id===activeId&&creds?.token===activeToken&&room?.id===activeId&&
      res.room&&Number(res.room.revision)>=Number(room.revision)){
   room=res.room;lastRevision=0;
  }
 }catch(e){if(!/Room changed/.test(e.message))console.warn("Stanza:",e.message)}
}
async function fetchCatalog(){
 if(!creds||!room?.joined)return;
 const session=roomSessionGeneration;
 const marker=creds.id+":"+(room.participants||[room.hostProfile,room.guestProfile]).join("|");
 if(catalogFor===marker||catalogBusy)return;
 catalogBusy=true;
 try{
  const result=await request({action:"catalog",id:creds.id,token:creds.token});
  if(session!==roomSessionGeneration||!creds||!room?.joined||
      creds.id+":"+(room.participants||[room.hostProfile,room.guestProfile]).join("|")!==marker)return;
  catalog=Array.isArray(result.catalog)?result.catalog:[];
  catalogFor=marker;drawnRevision=-1;draw();
 }catch(e){if(session===roomSessionGeneration)status("Catalogo stanza: "+e.message)}
 finally{if(session===roomSessionGeneration)catalogBusy=false}
}
function findKey(id){
 const item=room?.playlist?.find(t=>roomTrack(t)===id);
 if(item)return item.key;
 const t=bridge()?.allTracks()?.find(t=>t.id===id);
 if(!t)return "";
 const key=String(t.profile||bridge().profile())+":"+String(t.file||"");
 const owned=String(bridge().profile())+":"+String(t.file||"");
 const row=[...catalog,...(room?.playlist||[])].find(x=>(x.key===key||x.key===owned)&&matchesScope(x));
 return row?.key||"";
}
function enqueue(id,front=false){
 if(!isActive())return false;
 const key=findKey(id);
 if(!key){tell("Questo brano non è nel catalogo della stanza.");return true;}
 control("queue-add",{key,position:front?"next":"end"});return true;
}
function queueAction(id,action){
 if(!isActive())return false;
 const key=findKey(id);if(!key)return false;
 if(action==="remove")control("queue-remove",{key});
 if(action==="up"||action==="down")control("queue-move",{key,delta:action==="up"?-1:1});
 return true;
}
function button(label,description,fn){
 const el=document.createElement("button");el.type="button";el.textContent=label;
 el.title=description;el.setAttribute("aria-label",description);el.addEventListener("click",fn);
 return el;
}
function ownerLabel(t){
 const accounts=[...new Set((Array.isArray(t.ownerAccounts)?t.ownerAccounts:[])
   .concat(t.profile||[]).map(x=>String(x||"").trim()).filter(Boolean))];
 const source=String(t.sourceProfile||"");
 const current=String(t.profile||"");
 const also=accounts.filter(x=>x!==current);
 return "Libreria: "+(current||"non indicata")+(also.length?" · Anche in: "+also.join(", "):"")+
  (source&&source!==current?" · Origine: "+source:"");
}
function songRow(t,actions,number){
 const row=document.createElement("div");row.className="stanza-queue-row";
 const info=document.createElement("span");info.className="stanza-song";
 const title=document.createElement("strong");title.textContent=(number?number+". ":"")+(t.title||"Brano");
 const meta=document.createElement("small");
 meta.textContent=[t.artist,ownerLabel(t),t.addedBy?"Aggiunta da "+t.addedBy:""].filter(Boolean).join(" · ");
 info.append(title,meta);row.append(info,actions);return row;
}
function activityText(event){
 const act=String(event.action||"");
 const name=String(event.actor||"Partecipante");
 const track=event.title?(' “'+event.title+'”'):"";
 const verbs={
  create:"ha creato la stanza",join:"è entrato nella stanza",
  leave:"è uscito dalla stanza",play:"ha premuto Play",
  pause:"ha messo in Pausa",next:"è passato alla successiva",
  previous:"è tornato alla precedente",seek:"ha spostato la riproduzione",
  reshuffle:"ha rimescolato la coda",select:"ha scelto il brano"+track,
  "queue-add":"ha aggiunto in coda"+track,
  "queue-remove":"ha rimosso dalla coda"+track,
  "queue-move":"ha spostato nella coda"+track,
  "library-filter":"ha scelto le librerie: "+String(event.detail||"Tutte")
 };
 const isSongAction=["queue-add","queue-remove","queue-move","select","next","previous"].includes(act);
 const owners=Array.isArray(event.ownerAccounts)?event.ownerAccounts.filter(Boolean):[];
 const origin=event.source?String(event.source):"";
 const details=isSongAction&&event.title?
  " · Origine: "+(origin||"non indicata")+
  (owners.length?" · Account: "+owners.join(", "):""):"";
 return name+" "+(verbs[act]||"ha eseguito "+act)+details;
}
function renderActivity(){
 const root=$("stanzaActivityList");if(!root)return;
 root.replaceChildren();
 const items=Array.isArray(room?.activity)?room.activity:[];
 if(!items.length){root.textContent="Le azioni recenti del gruppo appariranno qui.";return;}
 for(const ev of [...items].reverse().slice(0,30)){
  const row=document.createElement("div");row.className="stanza-activity-item";
  const line=document.createElement("span");line.textContent=activityText(ev);
  const time=document.createElement("time");
  const parsed=Date.parse(ev.at);
  time.textContent=Number.isFinite(parsed)?new Date(parsed).toLocaleTimeString("it-IT",{hour:"2-digit",minute:"2-digit"}):"";
  if(ev.at)time.dateTime=ev.at;
  row.append(line,time);root.append(row);
 }
}
function searchSongs(){
 const container=$("stanzaRisultati");if(!container||!room?.joined)return;
 container.replaceChildren();
 const term=String($("stanzaCercaBrano")?.value||"").trim().toLocaleLowerCase("it");
 if(!term){container.textContent="Cerca un brano nelle librerie del gruppo per aggiungerlo alla coda.";return;}
 const matches=catalog.filter(t=>matchesScope(t)&&[t.title,t.artist,t.profile,t.addedBy,...(t.ownerAccounts||[])].join(" ").toLocaleLowerCase("it").includes(term));
 for(const t of matches.slice(0,14)){
  const actions=document.createElement("span");actions.className="stanza-queue-actions";
  actions.append(button("Dopo","Aggiungi dopo questo brano",()=>control("queue-add",{key:t.key,position:"next"})),
   button("+ Coda","Aggiungi in fondo alla coda",()=>control("queue-add",{key:t.key,position:"end"})));
  container.append(songRow(t,actions));
 }
 if(!matches.length)container.textContent=catalogBusy?"Sto caricando le librerie...":"Nessun risultato nella stanza.";
 if(matches.length>14){const hint=document.createElement("p");hint.className="stanza-hint";
  hint.textContent="Altri risultati: rendi la ricerca più specifica.";container.append(hint);}
}
function clearRoomPanels(){
 for(const id of ["stanzaCodaLista","stanzaRisultati","stanzaActivityList"])
   $(id)?.replaceChildren();
 const search=$("stanzaCercaBrano");if(search)search.value="";
 const queue=$("stanzaQueueArea");if(queue)queue.hidden=true;
 const activity=$("stanzaActivity");if(activity)activity.hidden=true;
 const library=$("stanzaLibrerie");if(library)library.hidden=true;
 drawnRevision=-1;
}
function drawSharedQueue(){
 const area=$("stanzaQueueArea");if(!area)return;
 const active=isActive();
 area.hidden=!active;
 const activity=$("stanzaActivity");
 if(activity)activity.hidden=!active;
 if(!active){clearRoomPanels();return;}
 drawLibraries();
 if($("stanzaPanel")?.hidden)return;
 if(drawnRevision===Number(room.revision))return;
 drawnRevision=Number(room.revision);
 const list=$("stanzaCodaLista");if(!list)return;list.replaceChildren();
 const now=selected();
 if(now&&matchesScope(now)){
  const el=document.createElement("div"),title=document.createElement("strong"),sub=document.createElement("small");
  const wave=document.createElement("span");
  el.className="stanza-now";wave.className="stanza-wave";wave.setAttribute("aria-hidden","true");
  for(let i=0;i<3;i++)wave.append(document.createElement("i"));
  title.textContent=now.title;
  sub.textContent=[now.artist||now.profile,ownerLabel(now),now.addedBy?"Aggiunta da "+now.addedBy:""].filter(Boolean).join(" · ");
  const copy=document.createElement("span"),tag=document.createElement("span");
  copy.className="stanza-now-copy";tag.className="stanza-now-tag";tag.textContent="Brano della stanza";
  copy.append(tag,title,sub);el.append(wave,copy);list.append(el);
 }
 const next=nextItems();
 for(const [i,t] of next.slice(0,18).entries()){
  const actions=document.createElement("span");actions.className="stanza-queue-actions";
  const up=button("↑","Sposta prima",()=>control("queue-move",{key:t.key,delta:-1}));
  const down=button("↓","Sposta dopo",()=>control("queue-move",{key:t.key,delta:1}));
  up.disabled=i===0;down.disabled=i===next.length-1;
  actions.append(up,down,button("×","Rimuovi dalla coda",()=>control("queue-remove",{key:t.key})));
  list.append(songRow(t,actions,i+1));
 }
 if(next.length>18){const info=document.createElement("p");info.className="stanza-hint";
  info.textContent="Mostrati 18 brani su "+next.length+" in attesa.";list.append(info);}
 searchSongs();
 renderActivity();
}

function upcoming(limit=10){
 if(!creds||!room?.joined||!room.playlist?.length)return [];
 registerTracks();
 const out=[];
 for(const item of nextItems().slice(0,limit)){
  const t=bridge()?.allTracks()?.find(t=>t.id===roomTrack(item));
  if(t)out.push(t);
 }
 return out;
}
function readInvite(hash){
 const found=String(hash).match(invitePattern);
 return found?{id:found[1].toLowerCase(),token:found[2].toLowerCase()}:null;
}
function savedSession(){
 try{
  const c=JSON.parse(localStorage.getItem("mb.stanza.v1")||"null");
  return readInvite("#musicbox-room="+c?.id+"."+c?.token)?c:null;
 }catch(e){return null}
}
function persistInvite(){
 try{if(invitation)sessionStorage.setItem(pendingInviteKey,JSON.stringify(invitation));
  else sessionStorage.removeItem(pendingInviteKey)}catch(e){}
}
function restoreInvite(){
 try{
  const p=JSON.parse(sessionStorage.getItem(pendingInviteKey)||"null");
  if(readInvite("#musicbox-room="+p?.id+"."+p?.token))return p;
 }catch(e){}
 return null;
}
function clearInvite(){
 invitation=null;inviteStatus="";persistInvite();
 if(readInvite(location.hash))history.replaceState(history.state,"",location.pathname+location.search);
 const box=$("stanzaLinkInput");if(box)box.value="";
}
function acceptInvite(next){
 if(invitation?.id!==next.id||invitation?.token!==next.token){
  const stored=restoreInvite();
  invitation=stored?.id===next.id&&stored.token===next.token?stored:next;
 }
 inviteStatus="";roomNotice="";persistInvite();
}
function readUrlInvite(){
 const next=readInvite(location.hash);
 if(!next)return false;
 const saved=savedSession();
 if(creds&&creds.id!==next.id){
  tell("Sei già in un’altra stanza. Esci prima di usare il nuovo invito.");return true;
 }
 if(creds?.id===next.id||(saved?.id===next.id&&(!saved.profile||saved.profile===bridge()?.profile()))){
  creds=creds||saved;
  if(creds.role==="host"&&/^[0-9a-f]{64}$/i.test(creds.guestToken||""))
   inviteUrl=location.origin+location.pathname+"#musicbox-room="+creds.id+"."+creds.guestToken;
  clearInvite();
  setTimeout(refresh,100);
 }else acceptInvite(next);
 open();return true;
}
const AVATAR_PREFIX="data:image/jpeg;base64,";
function validPhotoValue(value){
 return typeof value==="string"&&value.length<=7200&&value.startsWith(AVATAR_PREFIX)&&
  /^[A-Za-z0-9+/]+={0,2}$/.test(value.slice(AVATAR_PREFIX.length))?value:"";
}
function avatarFor(name){
 const map=room?.participantAvatars;
 return validPhotoValue(map&&Object.hasOwn(map,name)?map[name]:"");
}
const photoKey=profile=>"mb.stanza.foto-consentita.v1:"+profile;
function rememberedPhoto(profile){
 try{return profile?validPhotoValue(localStorage.getItem(photoKey(profile))):"";}catch(e){return "";}
}
function saveRememberedPhoto(profile,photo){
 if(!profile)return false;
 try{
  if(photo)localStorage.setItem(photoKey(profile),photo);
  else localStorage.removeItem(photoKey(profile));
  return true;
 }catch(e){return false;}
}
const canUseRoomPhoto=()=>!!creds&&room?.canShareAvatar===true&&sameProfile()&&
  (creds.role==="host"||(creds.role==="member"&&!!creds.memberName));
const ownRoomPhoto=()=>avatarFor(creds?.role==="host"?room?.hostProfile:creds?.memberName);
function paintAvatar(node,src){
 if(!node||node._roomAvatar===src)return;
 node._roomAvatar=src;
 node.querySelector("img")?.remove();
 if(!src)return;
 const img=document.createElement("img");
 img.alt="";img.decoding="async";img.draggable=false;
 img.addEventListener("error",()=>img.remove(),{once:true});
 img.src=src;node.append(img);
}
function avatar(name,variant){
 const initial=document.createElement("span");
 initial.className="stanza-avatar "+variant;initial.setAttribute("aria-hidden","true");
 const clean=String(name||"").trim().normalize("NFC");
 const chars=Array.from(clean);
 initial.textContent=chars[0]?.toLocaleUpperCase("it")||"•";
 const color=Array.from(clean.toLocaleLowerCase("it")).reduce((n,c)=>(n*31+c.codePointAt(0))%5,0);
 initial.dataset.tint=String(color);
 return initial;
}
function drawLibraryDraft(){
 if(creds?.role!=="host")return;
 const checks=[...$("stanzaScelteLibrerie").querySelectorAll("input:checked")].map(x=>x.value);
 const selected=room?.libraryProfiles;
 const dirty=Array.isArray(selected)?
   selected.length!==checks.length||checks.some(name=>!selected.includes(name)):checks.length>0;
 const hint=$("stanzaFiltroModifiche");
 text(hint,dirty?"Scelta non ancora applicata al gruppo.":"Scegli una o più librerie, poi applica al gruppo.");
 if(hint)hint.dataset.dirty=String(dirty);
 $("stanzaApplicaLibrerie").disabled=filterPending||!dirty||!checks.length;
 $("stanzaTutteLibrerie").disabled=filterPending||!Array.isArray(selected);
}
function drawLibraries(){
 const field=$("stanzaLibrerie"),label=$("stanzaFiltroStato"),box=$("stanzaScelteLibrerie");
 if(!field||!label||!box)return;
 const supported=Array.isArray(room?.libraryChoices);
 const host=creds?.role==="host";
 field.hidden=!supported||!isActive();
 if(field.hidden)return;
 const names=[...new Set(room.libraryChoices)];
 const scope=room.libraryProfiles;
 const bucket=Array.isArray(scope)?scope:null;
 const unavailable=bucket&&!bucket.some(x=>names.includes(x));
 text(label,bucket?(bucket.length===1?"Solo "+bucket[0]:bucket.join(", "))+
   (unavailable?" · Nessun brano disponibile; scegli un’altra libreria.":""):
   "Tutte le librerie della stanza");
 const countMap=room.libraryTrackCounts;
 const precise=!!countMap&&typeof countMap==="object"&&!Array.isArray(countMap);
 const fallback=new Map();
 if(!precise)for(const item of room.playlist||[]){
  if(!fallback.has(item.profile))fallback.set(item.profile,new Set());
  fallback.get(item.profile).add(item.key);
 }
 const countFor=name=>{
  const n=precise&&Object.hasOwn(countMap,name)?Number(countMap[name]):fallback.get(name)?.size||0;
  return Number.isSafeInteger(n)&&n>=0?n:0;
 };
 const chosen=names.filter(name=>!bucket||bucket.includes(name));
 const tracks=chosen.reduce((n,name)=>n+countFor(name),0);
 const trackLabel=n=>n+(n===1?" brano":" brani");
 text($("stanzaFiltroTotale"),chosen.length+(chosen.length===1?" libreria":" librerie")+" · "+
   trackLabel(tracks)+(precise?"":" in coda"));
 const tools=$("stanzaLibrerieComandi");if(tools)tools.hidden=!host;
 const key=JSON.stringify([names,bucket,host]);
 if(filterKey!==key){
  filterKey=key;box.replaceChildren();
  for(const name of names){
   const el=document.createElement(host?"label":"div");
   el.className="stanza-library-option";
   el.dataset.library=name;el.dataset.applied=String(!bucket||bucket.includes(name));
   const caption=document.createElement("span"),displayName=document.createElement("strong"),n=document.createElement("small");
   caption.className="stanza-library-caption";displayName.className="stanza-library-name";displayName.textContent=name;
   n.className="stanza-library-count";caption.append(displayName,n);
   el.append(avatar(name,"stanza-library-avatar"),caption);
   if(host){
    const cb=document.createElement("input");cb.type="checkbox";cb.value=name;cb.checked=!!bucket?.includes(name);
    cb.addEventListener("change",drawLibraryDraft);
    el.append(cb);
   }
   box.append(el);
  }
 }
 // Counts and photos can change independently of the choices. Update it without
 // replacing checkboxes, stealing keyboard focus or clearing a draft.
 for(const row of box.children){
  paintAvatar(row.querySelector(".stanza-avatar"),avatarFor(row.dataset.library));
  text(row.querySelector(".stanza-library-count"),trackLabel(countFor(row.dataset.library))+(precise?"":" in coda"));
 }
 drawLibraryDraft();
}
async function setLibraries(all){
 if(filterPending||creds?.role!=="host"||!Array.isArray(room?.libraryChoices))return;
 const profiles=all?null:[...$("stanzaScelteLibrerie").querySelectorAll("input:checked")].map(x=>x.value);
 if(!all&&!profiles.length){tell("Seleziona almeno una libreria o premi Tutte.");return;}
 filterPending=true;drawLibraries();
 try{await control("library-filter",{profiles});}
 finally{filterPending=false;drawLibraries();}
}
function drawRoster(names){
 const list=$("stanzaPersone");if(!list)return;
 list.hidden=!names.length;
 const nextKey=JSON.stringify(names);
 if(nextKey!==rosterKey){
  rosterKey=nextKey;
  list.replaceChildren();
  for(const [index,name] of names.entries()){
   const entry=document.createElement("li"),who=document.createElement("span");
   who.textContent=name+(index===0?" · Creatore":"");
   entry.append(avatar(name,"stanza-roster-avatar"),who);list.append(entry);
  }
 }
 for(const [i,name] of names.entries())paintAvatar(list.children[i]?.querySelector(".stanza-avatar"),avatarFor(name));
}
function drawPhotoTools(){
 const tools=$("stanzaFotoComandi"),memory=$("stanzaFotoMemoria");
 if(!tools)return;
 const allowed=canUseRoomPhoto();
 const stored=!!rememberedPhoto(bridge()?.profile());
 tools.hidden=!allowed;
 if(memory)memory.hidden=allowed||!stored;
 if(!allowed)return;
 const has=!!ownRoomPhoto();
 const add=$("stanzaAggiungiFoto"),remove=$("stanzaTogliFoto"),remember=$("stanzaRicordaFoto");
 add.disabled=remove.disabled=!!avatarRun;
 remove.hidden=!has;
 if(remember){remember.disabled=!!avatarRun;remember.checked=stored||rememberPhotoDraft;}
 text(add,has?"Cambia la mia foto":"Condividi la mia foto");
}
function setPhotoPreference(value){
 const profile=bridge()?.profile();
 if(!profile||avatarRun||!canUseRoomPhoto()&&value)return;
 rememberPhotoDraft=!!value;
 if(!value||ownRoomPhoto()){
  if(!saveRememberedPhoto(profile,value?ownRoomPhoto():null)){
   rememberPhotoDraft=false;tell("Non riesco a modificare il ricordo della foto su questo dispositivo.");
  }
 }
 drawPhotoTools();
}
async function resizeRoomPhoto(file){
 if(!file?.size||file.size>18*1024*1024)throw Error("Scegli una foto da meno di 18 MB.");
 const url=URL.createObjectURL(file);
 try{
  const image=new Image();
  await new Promise((ok,no)=>{
   image.onload=ok;image.onerror=()=>no(Error("Foto non leggibile. Prova con JPG, PNG o WebP."));
   image.src=url;
  });
  const w=image.naturalWidth,h=image.naturalHeight,side=Math.min(w,h);
  if(!side||w*h>50e6)throw Error("La foto è troppo grande. Prova con una versione più piccola.");
  const canvas=document.createElement("canvas");
  for(const size of [72,56]){
   canvas.width=canvas.height=size;
   const ctx=canvas.getContext("2d");
   if(!ctx)break;
   ctx.fillStyle="#3c2955";ctx.fillRect(0,0,size,size);
   ctx.drawImage(image,(w-side)*.5,(h-side)*.5,side,side,0,0,size,size);
   const encoded=canvas.toDataURL("image/jpeg",.76);
   if(encoded.startsWith(AVATAR_PREFIX)&&encoded.length<=7200)return encoded;
  }
  throw Error("Non riesco a preparare questa foto.");
 }finally{URL.revokeObjectURL(url);}
}
async function setRoomPhoto(file,{automatic=false}={}){
 if(avatarRun||!canUseRoomPhoto())return;
 const session=roomSessionGeneration,{id,token,profile}=creds;
 const current=()=>session===roomSessionGeneration&&id===creds?.id&&token===creds?.token&&sameProfile();
 const remember=!automatic&&!!file&&(rememberPhotoDraft||!!rememberedPhoto(profile));
 if(!file&&!automatic){rememberPhotoDraft=false;saveRememberedPhoto(profile,null);}
 const run={};avatarRun=run;drawPhotoTools();
 try{
  const photo=automatic?rememberedPhoto(profile):(file?await resizeRoomPhoto(file):null);
  if(!current()||automatic&&(!photo||ownRoomPhoto()))return;
  const payload={action:"avatar",id,token,photo};
  let res;
  try{res=await request(payload);}
  catch(e){if(!current()||!/Room changed/.test(e.message))throw e;res=await request(payload);}
  if(!current())return;
  if(res.room&&Number(res.room.revision)>=Number(room.revision)){room=res.room;draw();}
  if(remember&&(rememberPhotoDraft||rememberedPhoto(profile))){
   rememberPhotoDraft=false;
   if(!saveRememberedPhoto(profile,photo)){tell("Foto condivisa qui, ma non salvata su questo dispositivo.");return;}
  }
  if(!automatic)tell(photo?(rememberedPhoto(profile)===photo?"Foto condivisa qui e ricordata su questo dispositivo.":"Foto condivisa solo in questa stanza."):"Foto rimossa dalla stanza.");
 }catch(e){if(current()&&!automatic)tell(explainRoomError(e));}
 finally{if(avatarRun===run){avatarRun=null;drawPhotoTools();}}
}
function restoreOwnRoomPhoto(){
 if($("stanzaRicordaFoto")&&canUseRoomPhoto()&&rememberedPhoto(creds.profile)&&!ownRoomPhoto())void setRoomPhoto(null,{automatic:true});
}
function drawCloseRoom(){
 const button=$("stanzaTermina"),confirm=$("stanzaChiusura");
 const canClose=!!button&&!!confirm&&creds?.role==="host"&&room?.canCloseRoom===true&&sameProfile();
 const legacyExit=!!creds&&!canClose;
 $("stanzaEsci").hidden=!legacyExit;
 const topExit=$("stanzaEsciTop");if(topExit)topExit.hidden=!legacyExit;
 if(button){button.hidden=!canClose;button.disabled=!!closingRun;}
 if(confirm)confirm.hidden=!canClose||!closePrompt;
 for(const id of ["stanzaAnnullaChiusura","stanzaConfermaChiusura"]){
  const el=$(id);if(el)el.disabled=!!closingRun;
 }
}
function toggleClosePrompt(opened){
 if(closingRun)return;
 if(opened&&!(creds?.role==="host"&&room?.canCloseRoom===true&&sameProfile()))return;
 closePrompt=opened;drawCloseRoom();
 $(opened?"stanzaAnnullaChiusura":"stanzaTermina")?.focus();
}
function pauseClosedRoomAudio(){
 const app=bridge();
 const id=app?.currentId?.();
 if(!room?.joined||!id?.startsWith("stanza-")||!room.playlist?.some(t=>roomTrack(t)===id))return;
 suppress();
 app.setRoomPlaybackIntent?.(false);
 try{app.audio()?.pause()}catch(e){}
}
function finishClosedRoom(message){
 pauseClosedRoomAudio();
 resetRoomLocally();
 roomNotice=message;draw();
 tell(message);
}
async function confirmRoomClosure(){
 if(!closePrompt||closingRun||creds?.role!=="host"||room?.canCloseRoom!==true||!sameProfile())return;
 const session=roomSessionGeneration,{id,token}=creds;
 const current=()=>session===roomSessionGeneration&&id===creds?.id&&token===creds?.token;
 const run={};closingRun=run;drawCloseRoom();
 const payload={action:"close-room",id,token};
 try{
  let res;
  try{res=await request(payload);}
  catch(e){if(!current()||!/Room changed/.test(e.message))throw e;res=await request(payload);}
  if(current()&&res.closed===true){
   finishClosedRoom("Hai chiuso la stanza per tutti.");
   if(!$("stanzaPanel").hidden)$("stanzaCrea")?.focus();
  }
 }catch(e){
  if(current()){
   if(isClosed(e))finishClosedRoom("Hai chiuso la stanza per tutti.");
   else tell(explainRoomError(e));
  }
 }finally{if(closingRun===run){closingRun=null;drawCloseRoom();}}
}
function draw(){
 const panel=$("stanzaPanel");if(!panel)return;
 const active=!!creds,joined=isActive(),playing=joined&&shouldPlay();
 panel.dataset.connection=active?connection:"idle";
 panel.dataset.playing=String(playing);
 $("stanzaCrea").hidden=active||!!invitation;
 $("stanzaEntra").hidden=active||!invitation;
 const linkTools=$("stanzaLinkTools");if(linkTools)linkTools.hidden=active||!!invitation;
 const clear=$("stanzaAnnullaInvito");if(clear)clear.hidden=active||!invitation;
 $("stanzaCopia").hidden=!active||!inviteUrl;
 drawCloseRoom();
 const closeBtn=$("stanzaClose");
 if(closeBtn){
  closeBtn.title=active?"Chiudi il pannello (resti nella stanza)":"Chiudi il pannello";
  closeBtn.setAttribute("aria-label",closeBtn.title);
 }
 $("stanzaAscolta").hidden=!joined||!needsGesture;
 text($("stanzaPlay"),playing?"Metti in pausa per tutti":"Riprendi per tutti");
 for(const id of ["stanzaPlay","stanzaNext","stanzaRimescola"])
  $(id).hidden=!joined;
 const people=active?(room?.participants||[room?.hostProfile,room?.guestProfile].filter(Boolean)):[];
 const count=Array.isArray(people)?people.length:0;
 const limit=Number(room?.maxParticipants)||8;
 const activity=$("stanzaActivity");if(activity)activity.hidden=!joined;
 text($("stanzaFase"),active?(connection==="offline"?"Connessione interrotta":joined?
   playing?"In ascolto":"In pausa":"In attesa"):(invitation?"Invito ricevuto":"Ascolta con i tuoi amici"));
 text($("stanzaInfo"),invitation&&!active?
   "Stai entrando come "+(bridge()?.profile()||"profilo non selezionato")+". Contribuisci con gli MP3 pubblicati della tua libreria, se presenti. Puoi partecipare anche senza aggiungerne.":
   active?"Stanza di gruppo · "+count+"/"+limit+" posti. Lo stesso link funziona per più amici.":
   "Crea una stanza privata o apri un invito. Chi partecipa può contribuire alla coda.");
 drawRoster(Array.isArray(people)?people:[]);drawPhotoTools();
 if(active)status(connection==="offline"?"Connessione non disponibile. Appena torna, la stanza si risincronizza.":
   joined?count+" partecipanti · "+(room.playlist?.filter(matchesScope).length||0)+" brani · "+
   (needsGesture?"tocca Attiva audio una volta sul dispositivo":"sincronizzazione automatica attiva"):
   "Stanza creata, in attesa del secondo partecipante.");
 else if(invitation)status(inviteStatus||"Controlla il profilo attivo, poi premi Entra.");
 else status(roomNotice||"La sessione parte solo quando premi Crea.");
 drawSharedQueue();
}
function open(){
 const el=$("stanzaPanel");if(!el)return;
 const opening=el.hidden;
 if(opening)roomReturnFocus=document.activeElement;
 el.hidden=false;drawnRevision=-1;bridge()?.syncScroll?.();draw();
 if(opening)$("stanzaTitolo")?.focus({preventScroll:true});
}
function close(){
 if(!$("stanzaPanel"))return;
 closePrompt=false;
 $("stanzaPanel").hidden=true;bridge()?.syncScroll?.();
 const next=[roomReturnFocus,$("btnAscoltoCondiviso"),$("btnAltro"),$("btnPlay")].find(el=>el?.getClientRects().length);
 next?.focus({preventScroll:true});roomReturnFocus=null;
}
function roomKeys(event){
 if(event.key==="Escape"){event.preventDefault();event.stopPropagation();if(closePrompt)toggleClosePrompt(false);else close();return;}
 if(event.key!=="Tab")return;
 const controls=[...$("stanzaPanel").querySelectorAll('button:not(:disabled),input:not(:disabled),a[href]')]
   .filter(el=>el.getClientRects().length);
 if(!controls.length){event.preventDefault();return;}
 const index=controls.indexOf(document.activeElement);
 if(index<0||(event.shiftKey&&index===0)||(!event.shiftKey&&index===controls.length-1)){
  event.preventDefault();controls[event.shiftKey?controls.length-1:0].focus();
 }
}
async function create(){
 const sessionGeneration=roomSessionGeneration,profile=bridge()?.profile();
 const songs=available();
 if(!songs.length){tell("Questa libreria non contiene MP3 online da condividere");return;}
 const btn=$("stanzaCrea");btn.disabled=true;
 try{
  const result=await request({action:"create",profile,tracks:songs,...snapshot(songs)});
  if(sessionGeneration!==roomSessionGeneration)return;
  creds={id:result.id,token:result.hostToken,guestToken:result.guestToken,
    role:"host",profile};
  roomNotice="";
  inviteUrl=location.origin+location.pathname+"#musicbox-room="+result.id+"."+result.guestToken;
  invitation=null;localPlay=true;needsGesture=false;catalog=[];catalogFor="";drawnRevision=-1;save();await refresh();
  if(creds?.id===result.id){restoreOwnRoomPhoto();tell("Stanza creata: copia il link e invialo al tuo amico.");}
 }catch(e){tell("Stanza: "+e.message)}
 finally{btn.disabled=false;draw()}
}
async function join(){
 if(!invitation||creds)return;
 const sessionGeneration=roomSessionGeneration;
 const profile=bridge()?.profile();
 if(!profile){inviteStatus="Scegli un profilo Music Box prima di entrare.";draw();return;}
 const start=invitation;
 const b=$("stanzaEntra");if(b.disabled)return;
 b.disabled=true;inviteStatus="Sto entrando…";draw();
 const isCurrent=()=>sessionGeneration===roomSessionGeneration&&invitation===start;
 try{
  if(start.joinProfile!==profile||!/^[0-9a-f]{64}$/.test(start.joinToken||"")){
   start.joinProfile=profile;
   start.joinToken=[...crypto.getRandomValues(new Uint8Array(32))].map(x=>x.toString(16).padStart(2,"0")).join("");
   persistInvite();
  }
  const payload={action:"join",id:start.id,token:start.token,profile,tracks:available(),joinToken:start.joinToken};
  let result;
  for(let attempt=0;attempt<3;attempt++){
   if(!isCurrent())return;
   try{result=await request(payload);break;}
   catch(e){
    if(attempt===2||!/Room changed/i.test(e.message))throw e;
    await new Promise(resolve=>setTimeout(resolve,200*(attempt+1)));
   }
  }
  if(!isCurrent()||profile!==bridge()?.profile()){
   if(result?.memberToken)await request({action:"leave",id:start.id,token:result.memberToken}).catch(()=>{});
   if(isCurrent())inviteStatus="Il profilo è cambiato. Premi Entra per continuare con quello attivo.";
   return;
  }
  creds={id:start.id,token:result.memberToken||start.token,
    role:result.memberToken?"member":"guest",profile,
    memberName:result.memberName||profile};
  room=result.room;
  clearInvite();localPlay=true;needsGesture=false;catalog=[];catalogFor="";drawnRevision=-1;save();lastRevision=0;
  await refresh();
  if(creds?.id===start.id){restoreOwnRoomPhoto();tell("Sei nel gruppo ("+(room?.participants?.length||2)+"/8)! Coda e musica sincronizzate.");}
 }catch(e){if(isCurrent())inviteStatus=explainRoomError(e);}
 finally{b.disabled=false;draw()}
}
function reportPlaybackFailure(){
 if(!shouldPlay())return;
 needsGesture=true;draw();
 status("Il browser ha bloccato l'avvio audio: tocca Attiva audio una sola volta.");
}
function attachAudio(){
 const a=bridge()?.audio();
 if(!a||a===attachedAudio)return;
 attachedAudio=a;
 // A slow source may become playable after the room's local wait expires.
 // Retry only on that decoder's readiness, not on every state poll.
 a.addEventListener("canplay",()=>{
  if(stalledPlayback?.audio!==a||a!==bridge()?.audio())return;
  stalledPlayback=null;
  void applyLatest();
 });
 a.addEventListener("play",()=>{
  if(a!==bridge()?.audio()||!isActive()||!room?.joined)return;
  // Il retry locale non deve annullare la pausa dell'intera stanza.
  if(!shouldPlay()){
   suppress();bridge()?.setRoomPlaybackIntent?.(false);
   try{a.pause()}catch(e){}
   return;
  }
  if(isRemoteEvent())return;
  needsGesture=false;
 });
 a.addEventListener("pause",()=>{
  if(a!==bridge()?.audio()||!isActive()||isRemoteEvent()||document.hidden||a._mbCambioBrano||a.ended||
     a.seeking||navigator.audioSession?.state==="interrupted")return;
  if(shouldPlay())control("pause");
 });
 a.addEventListener("seeked",()=>{
  if(a!==bridge()?.audio()||!isActive()||isRemoteEvent()||!room?.joined||!a.seekable?.length)return;
  if(shouldPlay()||room.offset>0)control("seek",{seconds:Math.max(0,a.currentTime||0)});
 });
}
function applyLatest(){
 if(!creds||!room?.joined)return Promise.resolve();
 const session=roomSessionGeneration;
 if(applyRun?.session===session){
  const run=applyRun,waiting=run.waiting,t=selected();
  run.pending=true;
  // A new track or Pause no longer has to wait on the old native decoder.
  if(waiting&&(!t||!matchesScope(t)||waiting.id!==roomTrack(t)||waiting.want!==shouldPlay()))
   waiting.cancel();
  return run.promise;
 }
 const run={session,pending:true,promise:null,waiting:null};applyRun=run;
 // Acknowledgements and polling feed one local renderer per room. A new
 // session can proceed without waiting on the old room's media promise.
 run.promise=Promise.resolve().then(async()=>{
  try{
   while(applyRun===run&&roomSessionGeneration===session&&run.pending){
    run.pending=false;
    try{await apply(run);}
    catch(e){if(session===roomSessionGeneration)reportPlaybackFailure();}
   }
  }finally{if(applyRun===run)applyRun=null;}
 });
 return run.promise;
}
async function waitForRoomMedia(run,app,id,want,start){
 let finish;
 const result=new Promise(resolve=>{finish=resolve;});
 const waiting={id,want,cancel:()=>finish("superseded")};
 run.waiting=waiting;
 const timeout=setTimeout(()=>finish("timeout"),roomMediaDeadline);
 let a;
 try{
  const request=start();
  a=app.audio();attachAudio();
  // Consume the old native result even if the room stopped waiting for it.
  Promise.resolve(request).then(()=>finish("ready"),()=>finish("failed"));
  const outcome=await result;
  if(run.session!==roomSessionGeneration)return "superseded";
  if(outcome==="superseded"&&a&&a===app.audio()){
   suppress();try{a.pause()}catch(e){}
  }else if(outcome==="timeout"&&want&&a&&a===app.audio()&&app.currentId()===id){
   if(!a.paused&&a.readyState>=3)return "ready";
   stalledPlayback={id,audio:a};reportPlaybackFailure();
  }
  return outcome;
 }finally{clearTimeout(timeout);if(run.waiting===waiting)run.waiting=null;}
}
async function apply(run){
 if(!creds||!room?.joined)return;
 registerTracks();
 const t=selected(),app=bridge();if(!app)return;
 if(!t||!matchesScope(t)){
  suppress();app.setRoomPlaybackIntent?.(false);
  try{app.audio()?.pause()}catch(e){}
  return;
 }
 const id=roomTrack(t),session=roomSessionGeneration;
 const isCurrent=()=>session===roomSessionGeneration&&room?.joined&&
  roomTrack(selected()||{})===id&&matchesScope(selected());
 const secondsAt=()=>{
  if(pendingPlayback?.id===creds?.id&&!pendingPlayback.playing)
   return pendingPlayback.seconds;
  let seconds=Math.max(0,Number(room.offset)||0);
  if(shouldPlay()&&room.startedAt)
   seconds+=Math.max(0,(roomTime()-Date.parse(room.startedAt))/1000);
  return seconds;
 };
 let changed=false;
 const endPlayback=beginRoomPlayback();
 try{
  const want=shouldPlay();
  if(stalledPlayback?.id!==id||stalledPlayback?.audio!==app.audio()||!want)stalledPlayback=null;
  app.setRoomPlaybackIntent?.(want);
  if(stalledPlayback?.id===id)return;
  if(app.currentId()!==id){
   suppress();changed=true;
   const loaded=await waitForRoomMedia(run,app,id,want,()=>app.play(id,want,secondsAt()));
   if(loaded!=="ready"){
    if(loaded==="failed"&&isCurrent())reportPlaybackFailure();
    return;
   }
  }
  if(!isCurrent()||want!==shouldPlay())return;
  const a=app.audio();attachAudio();if(!a)return;
  if(a.readyState>=1){
   if(Math.abs((a.currentTime||0)-secondsAt())>2.3){
    suppress();changed=true;
    try{a.currentTime=secondsAt()}catch(e){}
   }
  }else if(a._mbRoomMetadataSeekFor!==id){
   a._mbRoomMetadataSeekFor=id;
   a.addEventListener("loadedmetadata",()=>{
    a._mbRoomMetadataSeekFor="";
    if(!isCurrent()||app.currentId()!==id)return;
    suppress();
    try{a.currentTime=secondsAt()}catch(e){}
   },{once:true});
  }
  if(!want&&!a.paused){suppress();changed=true;a.pause()}
  else if(want&&a.paused){
   suppress();changed=true;
   try{
    const started=await waitForRoomMedia(run,app,id,want,()=>app.playCurrent());
    if(started!=="ready"){
     if(started==="failed"&&isCurrent())reportPlaybackFailure();
     return;
    }
    // Alcuni player gestiscono internamente NotAllowedError.
    if(!isCurrent()||!shouldPlay())return;
    if(a.paused)setTimeout(()=>{if(isCurrent()&&shouldPlay()&&app.audio()===a&&a.paused)reportPlaybackFailure()},800);
    else needsGesture=false;
   }catch(e){if(isCurrent())reportPlaybackFailure();}
  }else if(want&&!a.paused)needsGesture=false;
 }finally{endPlayback();if(session===roomSessionGeneration){if(changed)suppress();draw();}}
}

async function refresh(){
 const session=roomSessionGeneration;
 if(!creds||refreshingSession===session)return;
 const activeId=creds.id,activeToken=creds.token;
 const stillHere=()=>session===roomSessionGeneration&&creds?.id===activeId&&creds?.token===activeToken;
 refreshingSession=session;
 try{
  // Risposta leggera quando la coda non e' cambiata: niente megabyte inutili.
  const response=await request({action:"state",id:activeId,token:activeToken,
    knownRevision:room?.id===activeId?Number(room.revision)||0:0});
  if(!stillHere())return;
  connection="online";
  if(!response.unchanged){
   if(!response.room)return;
   // Una risposta di polling vecchia non puo' annullare un comando recente.
   if(room&&room.id===activeId&&Number(response.room.revision)<Number(room.revision))return;
   room=response.room;
  }
  if(!room||room.id!==activeId)return;
  if(!sameProfile()){
   leave();
   tell("Account cambiato: sei uscito dalla stanza per non mischiare gli ascolti.");
   return;
  }
  registerTracks();attachAudio();
  if(!room.joined)await hostSync();
  if(!stillHere()||!sameProfile())return;
  if(lastRevision!==room.revision){lastRevision=room.revision;bridge()?.refreshQueue();}
  // Only network state reception owns the polling lock. A frozen media
  // promise or catalog request must not stop subsequent room updates.
  void applyLatest();
  if(room.joined)void fetchCatalog();
  if(stillHere()&&$("stanzaPanel")?.hidden===false)draw();
 }catch(e){
  if(!stillHere())return;
  if(isClosed(e)){
   finishClosedRoom(creds?.role==="host"?"Hai chiuso la stanza per tutti.":closedNotice);
  }else if(/Room not found or expired|Invitation not authorized/i.test(String(e.message||""))){
   // Il token personale puo' essere stato revocato dopo l'uscita;
   // non inviare un'altra notifica di leave con quel token.
   resetRoomLocally();
   status("Stanza scaduta (12 ore). Creane una nuova e manda un nuovo invito.");
  }else if(e instanceof TypeError||e?.name==="TimeoutError"||navigator.onLine===false){
   connection="offline";draw();
  }else if($("stanzaPanel")?.hidden===false)status("Connessione: "+e.message);
 }finally{if(refreshingSession===session)refreshingSession=-1}
}
function control(command,extra,{fromSystem=false}={}){
 if(!creds||!room?.joined)return Promise.resolve();
 const session=roomSessionGeneration,activeId=creds.id,activeToken=creds.token;
 const stillHere=()=>session===roomSessionGeneration&&creds?.id===activeId&&creds?.token===activeToken;
 const isPlayback=command==="pause"||command==="play";
 const backgroundSystem=fromSystem&&isPlayback;
 const want=command==="play",a=isPlayback?bridge()?.audio():null;
 let seq=0;
 if(isPlayback){
  seq=++playbackSequence;
  pendingPlayback={id:activeId,seq,playing:want,
   seconds:Math.max(0,Number(a?.currentTime)||Number(room.offset)||0)};
 }
 const action=async()=>{
  if(!stillHere()||!room?.joined)return;
  if(!sameProfile()){leave();return;}
  try{
   const payload={action:"control",command,id:activeId,token:activeToken,
     expectedRevision:room.revision,...(extra||{})};
   let response;
   try{response=await request(payload,backgroundSystem)}
   catch(e){
    const retryQueue=(command.startsWith("queue-")||command==="library-filter")&&/Queue changed/.test(e.message);
    const retrySystem=backgroundSystem&&pendingPlayback?.seq===seq&&/Room changed/.test(e.message);
    if(!retryQueue&&!retrySystem)throw e;
    const state=await request({action:"state",id:activeId,token:activeToken},retrySystem);
    if(!stillHere()||!state.room||retrySystem&&pendingPlayback?.seq!==seq)return;
    if(Number(state.room.revision)>=Number(room.revision))room=state.room;
    payload.expectedRevision=room.revision;response=await request(payload,backgroundSystem);
   }
   if(!stillHere())return;
   if(response.room&&(!room||Number(response.room.revision)>=Number(room.revision))){
    room=response.room;lastRevision=0;drawnRevision=-1;
    bridge()?.refreshQueue();draw();
   }
   // L'ACK precedente non deve interrompere il comando piu' recente.
   if(isPlayback&&pendingPlayback?.id===activeId&&pendingPlayback.seq===seq){
    pendingPlayback=null;
    bridge()?.setRoomPlaybackIntent?.(Boolean(room?.playing));
   }
   return "ack";
  }catch(e){
   if(!stillHere())return;
   if(isPlayback&&pendingPlayback?.id===activeId&&pendingPlayback.seq===seq){
    pendingPlayback=null;
    bridge()?.setRoomPlaybackIntent?.(Boolean(room?.playing));
   }
   if(isClosed(e)){finishClosedRoom(closedNotice);return;}
   tell("Sincronizzazione: "+explainRoomError(e));
   return "retry-state";
  }
 };
 // Send explicit system controls on the same event stack, before changing
 // the native player: iOS may suspend JavaScript once the audio stops.
 // Preserve order if a previous local mutation is still awaiting its ACK.
 const runNow=backgroundSystem&&commandsQueued===0;
 commandsQueued++;
 const delivery=runNow?action():commandChain.then(action,action);
 const release=()=>{if(stillHere())commandsQueued--;};
 commandChain=delivery.then(release,release);
 if(isPlayback&&stillHere()){
  bridge()?.setRoomPlaybackIntent?.(want);
  suppress();
  if(!want){
   if(a&&!a.paused)try{a.pause()}catch(e){}
  }else if(a?.paused&&bridge()?.currentId?.()===roomTrack(selected()||{})){
   // Play nello stesso gesto: necessario per Safari iOS.
   Promise.resolve(bridge()?.playCurrent?.()).catch(()=>{});
  }
  draw();
 }
 // A slow local media load or a stale poll must not block new commands.
 return delivery.then(async result=>{
  if(!stillHere()||!result)return;
  if(result==="ack"){
   void applyLatest();
   if(backgroundSystem&&document.hidden)return;
  }
  if(stillHere())await refresh();
 });
}
function listen(){
 if(!room?.joined)return;
 const app=bridge(),t=selected();if(!app||!t)return;
 // Il play() locale avviene durante il gesto dell'utente, prima di qualsiasi
 // richiesta asincrona. Safari iOS può rifiutare un play solo dopo la rete.
 needsGesture=false;
 const session=roomSessionGeneration,endPlayback=beginRoomPlayback();
 const id=roomTrack(t),wasPlaying=shouldPlay();
 if(!wasPlaying)control("play");
 const elapsed=(Number(room.offset)||0)+(room.playing&&room.startedAt?
   Math.max(0,(roomTime()-Date.parse(room.startedAt))/1000):0);
 // Se il brano e' gia' caricato, non ricominciare da 0:00.
 const action=Promise.resolve(app.currentId()===id?
   (wasPlaying?app.playCurrent():null):app.play(id,true,elapsed));
 const timeout=setTimeout(()=>{
  endPlayback();
  if(session===roomSessionGeneration&&app.currentId()===id)reportPlaybackFailure();
 },roomMediaDeadline);
 action.then(()=>{
  const a=app.audio();
  if(session===roomSessionGeneration&&app.currentId()===id&&a?.paused)reportPlaybackFailure();
 }).catch(()=>{if(session===roomSessionGeneration&&app.currentId()===id)reportPlaybackFailure()}).finally(()=>{
  clearTimeout(timeout);endPlayback();if(session===roomSessionGeneration){suppress();draw();}
 });
 draw();
}
function interceptTrack(id){
 if(!isActive()||isApplying())return false;
 const list=room.playlist||[];
 let index=list.findIndex(t=>roomTrack(t)===id);
 if(index<0){
  // Cliccare un brano nella libreria normale deve scegliere anche il brano
  // equivalente della stanza, non essere rifiutato perché l'id è sintetico.
  const track=bridge()?.allTracks()?.find(t=>t.id===id);
  if(track){
   index=list.findIndex(t=>String(t.file)===String(track.file)&&
    String(t.profile)===String(track.profile));
   if(index<0)index=list.findIndex(t=>String(t.file)===String(track.file));
  }
 }
 if(index<0||!matchesScope(list[index])){tell("Questo brano non è nelle librerie selezionate.");return true;}
 control("select",{index});return true;
}

function resetRoomLocally(){
 roomSessionGeneration++;commandChain=Promise.resolve();commandsQueued=0;avatarRun=null;
 applying=new Set();applyRun?.waiting?.cancel();applyRun=null;stalledPlayback=null;
 closingRun=null;closePrompt=false;roomNotice="";rememberPhotoDraft=false;
 creds=null;room=null;clearInvite();inviteUrl="";filterKey="";
 localPlay=false;needsGesture=false;lastRevision=0;connection="idle";serverClock=null;
 pendingPlayback=null;playbackSequence++;
 catalog=[];catalogFor="";catalogBusy=false;drawnRevision=-1;
 // A deleted session must never keep an old playlist or activity rendered.
 $("stanzaScelteLibrerie")?.replaceChildren();
 clearRoomPanels();save();bridge()?.refreshQueue();draw();
}
function leave(){
 if(creds?.token&&room?.id){
  const req={action:"leave",id:creds.id,token:creds.token};
  request(req).catch(e=>{
   if(/Room changed/.test(String(e.message||"")))request(req).catch(()=>{});
  });
 }
 resetRoomLocally();
 tell("Sei uscito dalla stanza. Ora ascolti per conto tuo.");
}
function isActive(){return !!(creds&&room?.joined)}
function playPause(){
 if(!isActive())return;
 control(shouldPlay()?"pause":"play");
}
function start(){
 if(!$("btnAscoltoCondiviso"))return;
 $("btnAscoltoCondiviso").addEventListener("click",()=>{bridge()?.closeOther?.();open()});
 $("stanzaClose").addEventListener("click",close);
 $("stanzaPanel").addEventListener("click",e=>{if(e.target===$("stanzaPanel"))close()});
 $("stanzaPanel").addEventListener("keydown",roomKeys);
 $("stanzaCrea").addEventListener("click",create);
 $("stanzaEntra").addEventListener("click",join);
 $("stanzaCopia").addEventListener("click",async()=>{
  if(!inviteUrl)return;
  try{await navigator.clipboard.writeText(inviteUrl);tell("Invito copiato")}
  catch(e){window.prompt("Copia questo link",inviteUrl)}
 });
 $("stanzaAscolta").textContent="▶ Attiva audio sul dispositivo";
 $("stanzaAscolta").addEventListener("click",listen);
 $("stanzaPlay").addEventListener("click",playPause);
 $("stanzaNext").addEventListener("click",()=>control("next"));
 $("stanzaRimescola").addEventListener("click",()=>control("reshuffle"));
  $("stanzaCercaBrano")?.addEventListener("input",searchSongs);
  $("stanzaEsci").addEventListener("click",leave);
  $("stanzaEsciTop")?.addEventListener("click",leave);
  $("stanzaTermina")?.addEventListener("click",()=>toggleClosePrompt(true));
  $("stanzaAnnullaChiusura")?.addEventListener("click",()=>toggleClosePrompt(false));
  $("stanzaConfermaChiusura")?.addEventListener("click",confirmRoomClosure);
  $("stanzaRicordaFoto")?.addEventListener("change",e=>setPhotoPreference(e.target.checked));
  $("stanzaDimenticaFoto")?.addEventListener("click",()=>setPhotoPreference(false));
  $("stanzaApplicaLibrerie")?.addEventListener("click",()=>setLibraries(false));
  $("stanzaTutteLibrerie")?.addEventListener("click",()=>setLibraries(true));
  $("stanzaAggiungiFoto")?.addEventListener("click",()=>$("stanzaFileFoto")?.click());
  $("stanzaFileFoto")?.addEventListener("change",e=>{
   const file=e.target.files?.[0];e.target.value="";
   if(file)setRoomPhoto(file);
  });
  $("stanzaTogliFoto")?.addEventListener("click",()=>setRoomPhoto(null));
  $("stanzaAnnullaInvito")?.addEventListener("click",()=>{clearInvite();draw();});
  const useLink=()=>{
   const value=$("stanzaLinkInput")?.value||"";
   if(!joinFromLink(value))status("Incolla un link di Ascolta insieme di Music Box.");
  };
  $("stanzaUsaLink")?.addEventListener("click",useLink);
  $("stanzaLinkInput")?.addEventListener("keydown",e=>{if(e.key==="Enter"){e.preventDefault();useLink()}});
  window.addEventListener("hashchange",readUrlInvite);
 // Capture intercetta i controlli principali mentre la stanza e' aperta,
 // per impedire che partano due canzoni diverse sui due dispositivi.
 for(const [id,cmd] of [["btnNext","next"],["btnPrev","previous"],
   ["btnShuffle","reshuffle"],["btnCasuale","reshuffle"]]){
  $(id).addEventListener("click",e=>{
   if(!isActive())return;
   e.preventDefault();e.stopImmediatePropagation();control(cmd);
  },true);
 }
 $("btnPlay").addEventListener("click",e=>{
  if(!isActive())return;
  e.preventDefault();e.stopImmediatePropagation();
  playPause();
 },true);
 if(!readUrlInvite()){
  const saved=savedSession();
  if(saved){
   creds=saved;
   if(saved.role==="host"&&/^[0-9a-f]{64}$/i.test(saved.guestToken||""))
    inviteUrl=location.origin+location.pathname+"#musicbox-room="+saved.id+"."+saved.guestToken;
   setTimeout(refresh,500);
  }else if((invitation=restoreInvite()))open();
 }
 // Accelerate the common two-listener case only while audio is playing
 // or briefly after Pause if foreground, so Resume can arrive quickly too.
 // A hidden paused, ended or autoplay-blocked tab still makes no requests.
 const poll=()=>{
  const a=creds?bridge()?.audio():null;
  const audible=!!(creds&&shouldPlay()&&a&&!a.paused&&!a.ended);
  const online=navigator.onLine!==false;
  const backoff=Math.max(0,roomStateBackoffUntil-performance.now());
  if(creds&&online&&(!document.hidden||audible)&&!backoff)void refresh();
  const pausedFor=roomTime()-Date.parse(room?.updatedAt||"");
  const readyForResume=!document.hidden&&!shouldPlay()&&pausedFor>=-2000&&pausedFor<roomResumeWindowMs;
  const fast=online&&connection==="online"&&room?.participants?.length===2&&(audible||readyForResume);
  setTimeout(poll,Math.max(fast?roomDuoPollMs:roomPollMs,backoff));
 };
 setTimeout(poll,roomPollMs);
 document.addEventListener("visibilitychange",()=>{if(!document.hidden&&creds)refresh()});
 window.addEventListener("offline",()=>{if(creds){connection="offline";draw()}});
 window.addEventListener("online",()=>{if(creds){stalledPlayback=null;refresh()}});
 draw();
}
// Share the existing room only after the host approves a specific request.
function joinFromLink(link){
 if(creds)return false;
 let url;try{url=new URL(String(link).trim(),location.href)}catch(e){return false}
 if(url.origin!==location.origin)return false;
 const next=readInvite(url.hash);
 if(!next)return false;
 acceptInvite(next);open();return true;
}
function getInviteLink(){return creds?.role==="host"&&inviteUrl?inviteUrl:"";}
window.MusicBoxRoom={open,isActive,isApplying,interceptTrack,upcoming,control,refresh,leave,enqueue,queueAction,
 shouldPlay,hasSession:()=>!!creds,remainingCount:()=>nextItems().length,getInviteLink,joinFromLink};
if(document.readyState==="loading")document.addEventListener("DOMContentLoaded",start,{once:true});
else start();
})();