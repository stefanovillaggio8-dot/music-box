// Music Box: private listening rooms for up to eight people. High-entropy invite tokens
// authorize access; the service key never leaves this Edge Function.
const DB = Deno.env.get("SUPABASE_URL")!;
const SECRET = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ||
  JSON.parse(Deno.env.get("SUPABASE_SECRET_KEYS") || "{}").default;
const endpoint = DB + "/rest/v1/musicbox_listening_rooms";
const MAX_PARTICIPANTS = 8;
const common = {"content-type":"application/json","cache-control":"no-store"};
function json(data: unknown,status=200){
  return new Response(JSON.stringify(data),{status,headers:{...common,"Access-Control-Allow-Origin":"*",
    "Access-Control-Allow-Headers":"content-type","Access-Control-Allow-Methods":"POST, OPTIONS"}});
}
function token(){const b=crypto.getRandomValues(new Uint8Array(32));return [...b].map(x=>x.toString(16).padStart(2,"0")).join("");}
async function hash(id:string,t:string){const bytes=new TextEncoder().encode(id+":"+t);const buf=await crypto.subtle.digest("SHA-256",bytes);return [...new Uint8Array(buf)].map(x=>x.toString(16).padStart(2,"0")).join("");}
function validProfile(p:unknown){return String(p||"").trim().slice(0,40);}
function cleanTracks(raw:unknown,contributor:string){
  if(!contributor||!Array.isArray(raw))return [];
  const out:any[]=[],seen=new Set<string>();
  for(const t of raw.slice(0,1200)){
    const f=String(t?.file||"");
    const cloud=/^cloud\/youtube-[A-Za-z0-9_-]{11}\.mp3$/.test(f);
    const pubblico=/^songs\/(?:track-\d+|youtube-[A-Za-z0-9_-]{11})\.mp3$/.test(f);
    if(!pubblico&&!cloud)continue;
    const audioUrl=String(t?.url||"");
    const cloudValido=/^https:\/\/adnteitlhopehllutlua\.supabase\.co\/functions\/v1\/musicbox-import-queue\?action=audio&id=[0-9a-f-]{36}$/i.test(audioUrl);
    if(cloud&&!cloudValido)continue;
    const origin=validProfile(t?.sourceProfile),key=contributor+":"+f;
    if(seen.has(key))continue;seen.add(key);
    out.push({key,file:f,profile:contributor,title:String(t?.title||"Brano").slice(0,150),
      artist:String(t?.artist||"").slice(0,100),...(cloud?{url:audioUrl}:{}),
      ...(origin&&origin!==contributor?{sourceProfile:origin}:{})});
  }
  return out;
}
function randomOrder(items:any[]){
  const list=[...items];
  for(let i=list.length-1;i>0;i--){const b=new Uint32Array(1);crypto.getRandomValues(b);const j=b[0]%(i+1);[list[i],list[j]]=[list[j],list[i]];}
  return list;
}
// Reorder only the upcoming slots that participants can actually play.
// Rotate away from the current library, then take one from each in turn.
function mixUpcoming(items:any[],currentIndex:number,eligible:(track:any)=>boolean,shuffle=false){
  const current=items[currentIndex];
  if(!current)return items;
  const slots:number[]=[];
  for(let offset=1;offset<items.length;offset++){
    const ix=(currentIndex+offset)%items.length;
    if(eligible(items[ix]))slots.push(ix);
  }
  const tracks=slots.map(ix=>items[ix]);
  const buckets=new Map<string,any[]>();
  for(const track of shuffle?randomOrder(tracks):tracks){
    if(!buckets.has(track.profile))buckets.set(track.profile,[]);
    buckets.get(track.profile)!.push(track);
  }
  if(!shuffle&&buckets.size<2)return items;
  const own=buckets.get(current.profile);
  if(own){buckets.delete(current.profile);buckets.set(current.profile,own);}
  const result=[...items];
  let slot=0;
  let active=Array.from(buckets.values(),tracks=>({tracks,index:0}));
  while(active.length){
    active=active.filter(bucket=>{
      result[slots[slot++]]=bucket.tracks[bucket.index++];
      return bucket.index<bucket.tracks.length;
    });
  }
  return result;
}
function merge(a:any[],b:any[]){
  const seen=new Set<string>();return [...a,...b].filter(t=>{if(seen.has(t.key))return false;seen.add(t.key);return true;});
}
// Keep old 2-person rooms working: their original guest lives in guest_profile.
function guestMembers(room:any){
  const existing=Array.isArray(room.participants)?room.participants:[];
  const all=existing.filter((p:any)=>p&&validProfile(p.profile))
    .map((p:any)=>({profile:validProfile(p.profile),
      name:validProfile(p.name)||validProfile(p.profile),
      tracks:Array.isArray(p.tracks)?p.tracks:[],
      tokenHashes:Array.isArray(p.tokenHashes)?p.tokenHashes.filter((h:any)=>typeof h==="string"):[]}));
  const legacy=validProfile(room.guest_profile);
  if(legacy&&legacy!==room.host_profile&&!all.some((p:any)=>p.profile===legacy))
    all.unshift({profile:legacy,name:legacy,tracks:Array.isArray(room.guest_tracks)?room.guest_tracks:[],tokenHashes:[]});
  return all.slice(0,MAX_PARTICIPANTS-1);
}
function profiles(room:any){
  return [room.host_profile,...guestMembers(room).map((p:any)=>p.name||p.profile)];
}
function memberProfiles(room:any){
  return [room.host_profile,...guestMembers(room).map((p:any)=>p.profile)];
}
function uniqueName(profile:string,room:any){
  const names=new Set(profiles(room));
  if(!names.has(profile))return profile;
  for(let i=2;i<MAX_PARTICIPANTS+2;i++){
    const attempt=profile+" #"+i;
    if(!names.has(attempt))return attempt;
  }
  return profile+" #"+crypto.randomUUID().slice(0,4);
}
function roomCatalog(room:any){
  return guestMembers(room).reduce((acc:any[],p:any)=>merge(acc,p.tracks),room.host_tracks||[]);
}
// A room may play an already-shared track after its contributor disconnects.
// Keep that option while the track is still in this room's queue. Search and
// add continue to use roomCatalog: never recover content from a departed profile.
function scopeTracks(room:any){
  const queue=Array.isArray(room.playlist)?room.playlist:[];
  return merge(roomCatalog(room),queue);
}
// Match the contributed library, not a title guess or the metadata origin.
function scopedPredicate(room:any,scope:unknown=room.library_profiles){
  const selected=Array.isArray(scope)?new Set(scope):null;
  const eligible=new Set(scopeTracks(room).filter((t:any)=>!selected||selected.has(t.profile)).map((t:any)=>t.key));
  return (t:any)=>!!t&&eligible.has(t.key);
}
function signature(t:any){
  const name=String(t.title||"").normalize("NFKC").trim().toLocaleLowerCase("it");
  const artist=String(t.artist||"").normalize("NFKC").trim().toLocaleLowerCase("it");
  return name&&artist&&name!=="brano"?name+"\u0000"+artist:"";
}
function ownerIndex(room:any){
  const all=roomCatalog(room),index=new Map<string,Set<string>>();
  for(const t of all){
    const k=signature(t);if(!k)continue;
    if(!index.has(k))index.set(k,new Set());
    index.get(k)!.add(t.profile);
  }
  return index;
}
function withOwners(t:any,index:Map<string,Set<string>>){
  const k=signature(t);
  const accounts=k?[...(index.get(k)||[])]:[];
  if(t.profile&&!accounts.includes(t.profile))accounts.unshift(t.profile);
  return {...t,ownerAccounts:accounts};
}
function journal(room:any,action:string,actor:string,t:any=null,detail=""){
  const old=Array.isArray(room.activity)?room.activity:[];
  const entry={id:crypto.randomUUID(),at:new Date().toISOString(),
    actor:String(actor).slice(0,40),action:String(action).slice(0,30),
    title:String(t?.title||"").slice(0,150),artist:String(t?.artist||"").slice(0,100),
    source:String(t?.sourceProfile||t?.profile||"").slice(0,40),
    ownerAccounts:t?withOwners(t,ownerIndex(room)).ownerAccounts:[],
    detail:String(detail).slice(0,140)};
  return [...old.slice(-79),entry];
}
async function rest(method:string,path:string,body?:unknown,prefer="return=representation"){
  const h:Record<string,string>={...common,apikey:SECRET,Authorization:"Bearer "+SECRET,Prefer:prefer};
  const r=await fetch(endpoint+path,{method,headers:h,body:body===undefined?undefined:JSON.stringify(body)});
  const content=await r.text();let data:any=null;try{data=content?JSON.parse(content):null}catch{}
  if(!r.ok)throw new Error("Database unavailable: "+r.status);
  return data;
}
const AVATAR_PREFIX="data:image/jpeg;base64,";
function validAvatar(photo:unknown):photo is string {
  if(typeof photo!=="string"||!photo.startsWith(AVATAR_PREFIX)||photo.length>7200)return false;
  const encoded=photo.slice(AVATAR_PREFIX.length);
  if(!encoded||encoded.length%4||!/^[A-Za-z0-9+/]+={0,2}$/.test(encoded))return false;
  try {
    const bytes=atob(encoded),n=bytes.length,b=(i:number)=>bytes.charCodeAt(i);
    const u16=(i:number)=>(b(i)<<8)|b(i+1);
    if(n<120||u16(0)!==0xffd8||u16(n-2)!==0xffd9)return false;
    // Inspect only the bounded JPEG headers. Size on disk alone does not bound decoded pixels.
    let p=2;
    while(p+5<n){
      if(b(p++)!==255)return false;
      while(p<n&&b(p)===255)p++;
      const marker=b(p++);
      if(marker===0xda||marker===0xd9)return false;
      const length=u16(p);
      if(length<2||p+length>n-2)return false;
      if(marker===0xc0||marker===0xc1||marker===0xc2){
        if(length<8||b(p+2)!==8)return false;
        const h=u16(p+3),w=u16(p+5);
        return (w===56||w===72)&&h===w;
      }
      p+=length;
    }
    return false;
  } catch{return false;}
}
function roomAvatars(room:any,people=profiles(room)){
  const stored=room.room_avatars;
  const result:Record<string,string>=Object.create(null);
  if(!stored||typeof stored!=="object"||Array.isArray(stored))return result;
  for(const name of people)if(typeof name==="string"&&Object.hasOwn(stored,name)&&validAvatar(stored[name]))result[name]=stored[name];
  return result;
}
function present(room:any) {
  const roster=profiles(room),owners=ownerIndex(room);
  const supported=Object.hasOwn(room,"library_profiles");
  const counts=new Map<string,number>();
  if(supported)for(const track of scopeTracks(room)){
    const name=track?.profile;
    if(typeof name==="string"&&name)counts.set(name,(counts.get(name)||0)+1);
  }
  return {id:room.id,hostProfile:room.host_profile,guestProfile:roster[1]||null,
    participants:roster,participantProfiles:memberProfiles(room),maxParticipants:MAX_PARTICIPANTS,
    joined:roster.length>1,canCloseRoom:true,
    ...(Object.hasOwn(room,"room_avatars")?{canShareAvatar:true,participantAvatars:roomAvatars(room,roster)}:{}),
    ...(supported?{libraryProfiles:room.library_profiles,
      libraryChoices:[...counts.keys()],libraryTrackCounts:Object.fromEntries(counts)}:{}),
    playlist:(room.playlist||[]).map((t:any)=>withOwners(t,owners)),
    activity:(room.activity||[]).slice(-80),
    currentIndex:room.current_index,playing:room.playing,offset:room.offset_seconds,
    startedAt:room.started_at,updatedAt:room.updated_at,revision:room.revision,
    serverNow:new Date().toISOString(),expiresAt:room.expires_at};
}
Deno.serve(async(req)=>{
  if(req.method==="OPTIONS")return json({ok:true});
  if(req.method!=="POST")return json({ok:false,error:"Only POST supported"},405);
  try{
    const input=await req.text();
    if(input.length>210000)return json({ok:false,error:"Request too large"},413);
    const data=JSON.parse(input||"{}"),action=String(data.action||"");
    if(action==="create"){
      const p=validProfile(data.profile),tracks=cleanTracks(data.tracks,p);
      if(!p||!tracks.length)return json({ok:false,error:"Choose a profile with published songs"},400);
      const id=crypto.randomUUID(),host=token(),guest=token(),
        playlist=randomOrder(tracks).map((t:any)=>({...t,addedBy:p}));
      // Se l'host sta gia' ascoltando, salva il suo brano e la sua posizione:
      // l'amico entrera' esattamente in questo ascolto, senza riavviare tutto.
      const initialIndex=Math.max(0,playlist.findIndex(t=>t.key===String(data.currentKey||"")));
      const initialPlaying=!!data.playing&&!!data.currentKey&&playlist[initialIndex]?.key===String(data.currentKey);
      const initialOffset=Math.max(0,Math.min(36000,Number(data.seconds)||0));
      await rest("POST","",{id,host_hash:await hash(id,host),guest_hash:await hash(id,guest),
        host_profile:p,host_tracks:tracks,playlist,
        activity:journal({activity:[]},"create",p),current_index:initialIndex,
        playing:initialPlaying,offset_seconds:initialOffset,
        started_at:initialPlaying?new Date().toISOString():null});
      return json({ok:true,id,hostToken:host,guestToken:guest});
    }
    const id=String(data.id||""),auth=String(data.token||"");
    if(!/^[0-9a-f-]{36}$/i.test(id)||!/^[0-9a-f]{64}$/.test(auth))return json({ok:false,error:"Invalid invitation"},403);
    const rows=await rest("GET","?id=eq."+encodeURIComponent(id)+"&select=*&limit=1");
    const room=rows?.[0];
    if(!room||Date.parse(room.expires_at)<Date.now())return json({ok:false,error:"Room not found or expired"},404);
    const digest=await hash(id,auth),members=guestMembers(room);
    const member=members.find((p:any)=>p.tokenHashes.includes(digest));
    const role=digest===room.host_hash?"host":digest===room.guest_hash?"guest":member?"member":"";
    if(!role)return json({ok:false,error:"Invitation not authorized"},403);
    // A close marker is terminal. Preserve the existing expiry and stored queue.
    // The error wording also ends a session on 6.818 and older clients.
    if(Array.isArray(room.activity)&&room.activity.at(-1)?.action==="close-room"){
      if(action==="close-room"&&role==="host")return json({ok:true,closed:true});
      return json({ok:false,code:"ROOM_CLOSED",error:"Room not found or expired: closed by host"},404);
    }
    if(action==="close-room"){
      if(role!=="host")return json({ok:false,error:"Only the host can close the room"},403);
      const now=new Date().toISOString();
      const elapsed=room.playing&&room.started_at?Math.max(0,(Date.parse(now)-Date.parse(room.started_at))/1000):0;
      const offset=Math.min(36000,Math.max(0,Number(room.offset_seconds)||0)+(Number.isFinite(elapsed)?elapsed:0));
      const edited=await rest("PATCH","?id=eq."+id+"&revision=eq."+room.revision,{
        playing:false,started_at:null,offset_seconds:offset,
        activity:journal(room,"close-room",room.host_profile),
        revision:Number(room.revision)+1,updated_at:now
      });
      if(!edited?.length)return json({ok:false,error:"Room changed, try again"},409);
      return json({ok:true,closed:true});
    }
    // A group invite is an entrance pass, not an active room member token.
    // Preserve the old two-person format only for an already active legacy row.
    const legacyGuest=!!room.guest_profile&&
      (!Array.isArray(room.participants)||!room.participants.length);
    if(role==="guest"&&!legacyGuest&&action!=="join"&&action!=="leave")
      return json({ok:false,error:"Join the room before accessing it"},403);
    const actor=role==="host"?room.host_profile:member?.name||"Ospite";
    if(action==="state"){
      // Gli amici controllano lo stato ogni ~1.8s. Una stanza puo' contenere
      // migliaia di brani: non rispedire l'intera playlist ad ogni richiesta.
      const knownRevision=Number(data.knownRevision);
      if(Number.isFinite(knownRevision)&&knownRevision>0&&knownRevision===Number(room.revision))
        return json({ok:true,unchanged:true,revision:Number(room.revision),
          serverNow:new Date().toISOString()});
      return json({ok:true,role,room:present(room)});
    }
    if(action==="avatar"){
      if(role!=="host"&&role!=="member")return json({ok:false,error:"Join the room before sharing a photo"},403);
      if(!Object.hasOwn(room,"room_avatars"))return json({ok:false,error:"Room photos are not available"},409);
      if(Object.hasOwn(data,"profile")||Object.hasOwn(data,"name")||
           (data.photo!==null&&!validAvatar(data.photo)))return json({ok:false,error:"Invalid room photo"},400);
      // The authorized device seat determines the key. Never accept a name from the payload.
      const avatars=roomAvatars(room);
      if((avatars[actor]||null)===data.photo)return json({ok:true,room:present(room)});
      if(data.photo===null)delete avatars[actor];
      else avatars[actor]=data.photo;
      const edited=await rest("PATCH","?id=eq."+id+"&revision=eq."+room.revision,{
        room_avatars:avatars,revision:Number(room.revision)+1
      });
      if(!edited?.length)return json({ok:false,error:"Room changed, try again"},409);
      return json({ok:true,room:present(edited[0])});
    }
    if(action==="catalog"){
      // Catalogo solo per i due possessori dei token; evita di inviarlo ad
      // ogni polling della posizione audio (e di consumare dati mobili).
      const owners=ownerIndex(room);
      return json({ok:true,catalog:roomCatalog(room).map((t:any)=>withOwners(t,owners))});
    }
    if(action==="host-sync"){
      if(role!=="host")return json({ok:false,error:"Only the host can update waiting playback"},403);
      if(profiles(room).length>1)return json({ok:true,room:present(room)});
      const list=Array.isArray(room.playlist)?room.playlist:[];
      const nextIndex=list.findIndex((t:any)=>t.key===String(data.currentKey||""));
      if(nextIndex<0)return json({ok:true,room:present(room)});
      const nextPlaying=!!data.playing;
      const nextSeconds=Math.max(0,Math.min(36000,Number(data.seconds)||0));
      const edited=await rest("PATCH","?id=eq."+id+"&revision=eq."+room.revision,{
        current_index:nextIndex,playing:nextPlaying,offset_seconds:nextSeconds,
        started_at:nextPlaying?new Date().toISOString():null,
        revision:Number(room.revision)+1,updated_at:new Date().toISOString()
      });
      if(!edited?.length)return json({ok:false,error:"Room changed, try again"},409);
      return json({ok:true,room:present(edited[0])});
    }
    if(action==="join"){
      if(role!=="guest")return json({ok:false,error:"Use the shared invite link to join"},403);
      const profile=validProfile(data.profile),tracks=cleanTracks(data.tracks,profile);
      if(!profile)return json({ok:false,error:"Choose a Music Box profile"},400);
      const supplied=String(data.joinToken||"");
      if(supplied&&(!/^[0-9a-f]{64}$/.test(supplied)||supplied===auth))
        return json({ok:false,error:"Invalid device token"},400);
      const deviceToken=supplied||token(),deviceHash=await hash(id,deviceToken);
      const already=members.find((p:any)=>p.tokenHashes.includes(deviceHash));
      if(already){
        if(already.profile!==profile)return json({ok:false,error:"Device already joined with another profile"},409);
        return json({ok:true,role:"member",memberToken:deviceToken,memberName:already.name,room:present(room)});
      }
      // Several people may use the SAME Music Box profile: seats represent
      // devices, not the number of distinct libraries in the application.
      if(members.length>=MAX_PARTICIPANTS-1)
        return json({ok:false,error:"Room is full (max 8 people)"},409);
      const name=uniqueName(profile,room);
      const guests=[...members,{profile,name,tracks,tokenHashes:[deviceHash]}];
      const oldPlaylist=Array.isArray(room.playlist)?room.playlist:[];
      const oldKeys=new Set(oldPlaylist.map((t:any)=>t.key));
      const allNew=randomOrder(tracks.filter((t:any)=>!oldKeys.has(t.key)))
        .map((t:any)=>({...t,addedBy:name}));
      const merged=[...oldPlaylist,...allNew];
      const scope=Array.isArray(room.library_profiles)?new Set(room.library_profiles):null;
      // Mix new music into the room's upcoming tracks without changing its playback anchor.
      const playlist=allNew.length&&(!scope||scope.has(profile))?
        mixUpcoming(merged,Number(room.current_index),t=>!scope||scope.has(t.profile)):merged;
      const updates={participants:guests,guest_profile:guests[0].profile,
        guest_tracks:guests[0].tracks,playlist,
        activity:journal(room,"join",name),
        revision:Number(room.revision)+1,updated_at:new Date().toISOString()};
      const edited=await rest("PATCH","?id=eq."+id+"&revision=eq."+room.revision,updates);
      if(!edited?.length)return json({ok:false,error:"Room changed, try again"},409);
      return json({ok:true,role:"member",memberToken:deviceToken,memberName:name,
        room:present(edited[0])});
    }
    if(action==="leave"){
      if(role==="guest")return json({ok:true});
      const guests=role==="member"?
        members.filter((p:any)=>!p.tokenHashes.includes(digest)):members;
      const updates:any={activity:journal(room,"leave",actor),
        revision:Number(room.revision)+1,updated_at:new Date().toISOString()};
      if(Object.hasOwn(room,"room_avatars")){
        const avatars=roomAvatars(room);
        if(Object.hasOwn(avatars,actor)){delete avatars[actor];updates.room_avatars=avatars;}
      }
      if(role==="member"){
        updates.participants=guests;
        updates.guest_profile=guests[0]?.profile||null;
        updates.guest_tracks=guests[0]?.tracks||[];
        if(Array.isArray(room.library_profiles)){
          const merged={...room,...updates},items=room.playlist||[];
          const eligible=scopedPredicate(merged);
          if(!eligible(items[room.current_index])){
            const ix=items.findIndex(eligible);
            updates.current_index=ix<0?room.current_index:ix;
            updates.offset_seconds=0;
            updates.playing=ix>=0&&!!room.playing&&profiles(merged).length>1;
            updates.started_at=updates.playing?new Date().toISOString():null;
          }
        }
      }
      const edited=await rest("PATCH","?id=eq."+id+"&revision=eq."+room.revision,updates);
      if(!edited?.length)return json({ok:false,error:"Room changed; resync"},409);
      return json({ok:true,room:present(edited[0])});
    }
    if(action==="control"){
      if(profiles(room).length<2)return json({ok:false,error:"Wait for your friend to join"},409);
      const cmd=String(data.command||""),items=room.playlist||[];
      const eligible=scopedPredicate(room);
      if(cmd==="library-filter"){
        if(role!=="host")return json({ok:false,error:"Only the host can choose room libraries"},403);
        if(!Object.hasOwn(room,"library_profiles"))return json({ok:false,error:"Library filtering is not available"},409);
        if(Number(data.expectedRevision)!==Number(room.revision))
          return json({ok:false,error:"Queue changed; resync"},409);
        const wanted=data.profiles;
        const contributors=new Set(scopeTracks(room).map((t:any)=>t.profile));
        if(wanted!==null&&(!Array.isArray(wanted)||!wanted.length||wanted.length>MAX_PARTICIPANTS||
           wanted.some((p:any)=>typeof p!=="string"||!contributors.has(p))))
          return json({ok:false,error:"Choose libraries contributed to this room"},400);
        const scope=wanted===null?null:[...new Set(wanted)];
        const inScope=scopedPredicate(room,scope);
        let list=items;
        const unchanged=inScope(items[room.current_index]);
        let ix=unchanged?Number(room.current_index):items.findIndex(inScope);
        if(ix<0){
          const added=roomCatalog(room).filter(inScope).map((t:any)=>({...t,addedBy:actor}));
          if(!added.length)return json({ok:false,error:"No playable song in these libraries"},409);
          ix=list.length;
          list=[...list,...added];
        }
        const prior=room.library_profiles;
        const sameScope=scope===prior||(Array.isArray(scope)&&Array.isArray(prior)&&
          scope.length===prior.length&&scope.every(p=>prior.includes(p)));
        if(!sameScope)list=mixUpcoming(list,ix,inScope);
        const edited=await rest("PATCH","?id=eq."+id+"&revision=eq."+room.revision,{
          library_profiles:scope,playlist:list,current_index:ix,
          ...(!unchanged?{offset_seconds:0,started_at:room.playing?new Date().toISOString():null}:{}),
          activity:journal(room,"library-filter",actor,null,scope?scope.join(", "):"Tutte"),
          revision:Number(room.revision)+1,updated_at:new Date().toISOString()
        });
        if(!edited?.length)return json({ok:false,error:"Queue changed; resync"},409);
        return json({ok:true,room:present(edited[0])});
      }
      if(!items.length)return json({ok:false,error:"Room queue is empty"},409);
      const scoped=Array.isArray(room.library_profiles);
      if(scoped&&cmd!=="pause"&&!items.some(eligible))
        return json({ok:false,error:"No playable song in these libraries"},409);
      let index=Math.max(0,Math.min(items.length-1,Number(room.current_index)||0));
      let playing=!!room.playing,offset=Math.max(0,Number(room.offset_seconds)||0);
      const elapsed=playing&&room.started_at?Math.max(0,(Date.now()-Date.parse(room.started_at))/1000):0;
      offset+=elapsed;
      if(cmd==="queue-add"||cmd==="queue-remove"||cmd==="queue-move"){
        if(Number(data.expectedRevision)!==Number(room.revision))
          return json({ok:false,error:"Queue changed; resync"},409);
        const active=items[index];
        const upcoming=[...items.slice(index+1),...items.slice(0,index)];
        const key=String(data.key||"");
        let candidateForActivity=upcoming.find((t:any)=>t.key===key)||null;
        if(cmd==="queue-add"){
          const catalog=roomCatalog(room);
          const candidate=catalog.find((t:any)=>t.key===key);
          if(!candidate||(scoped&&!eligible(candidate)))return json({ok:false,error:"Song is not in the selected libraries"},400);
          candidateForActivity=candidate;
          if(candidate.key===active.key)return json({ok:true,room:present(room)});
          const old=upcoming.findIndex((t:any)=>t.key===key);
          if(old>=0)upcoming.splice(old,1);
          const target=data.position==="next"?0:upcoming.length;
          upcoming.splice(target,0,{...candidate,addedBy:actor});
        }else{
          const ix=upcoming.findIndex((t:any)=>t.key===key);
          if(ix<0)return json({ok:false,error:"Cannot change the current song"},400);
          if(scoped&&!eligible(upcoming[ix]))return json({ok:false,error:"Song is not in the selected libraries"},400);
          if(cmd==="queue-remove")upcoming.splice(ix,1);
          else{
            const delta=Number(data.delta);
            if(delta!==1&&delta!==-1)return json({ok:false,error:"Invalid queue movement"},400);
            let dest=ix+delta;
            // A filtered queue displays only eligible tracks; swap with the
            // next visible item while leaving other libraries in their slots.
            while(scoped&&dest>=0&&dest<upcoming.length&&!eligible(upcoming[dest]))dest+=delta;
            if(dest<0||dest>=upcoming.length)return json({ok:true,room:present(room)});
            [upcoming[ix],upcoming[dest]]=[upcoming[dest],upcoming[ix]];
          }
        }
        const edited=await rest("PATCH","?id=eq."+id+"&revision=eq."+room.revision,{
          playlist:[active,...upcoming],current_index:0,
          activity:journal(room,cmd,actor,candidateForActivity,cmd==="queue-add"?String(data.position||"end"):""),
          offset_seconds:offset,started_at:playing?new Date().toISOString():null,
          revision:Number(room.revision)+1,updated_at:new Date().toISOString()
        });
        if(!edited?.length)return json({ok:false,error:"Queue changed; resync"},409);
        return json({ok:true,room:present(edited[0])});
      }
      /* Due telefoni possono arrivare alla fine del brano quasi nello
         stesso istante: applica Next una sola volta per revisione. */
      if((cmd==="next"||cmd==="previous"||cmd==="select")&&
         Number(data.expectedRevision)!==Number(room.revision))
        return json({ok:false,error:"Song already changed; resync"},409);
      if(cmd==="select") {
        const requested=Number(data.index);
        if(!Number.isInteger(requested)||requested<0||requested>=items.length)
          return json({ok:false,error:"Invalid track index"},400);
        if(scoped&&!eligible(items[requested]))return json({ok:false,error:"Song is not in the selected libraries"},400);
        index=requested;offset=0;playing=true;
      }
      else if(cmd==="next"||cmd==="previous"){
        const dir=cmd==="next"?1:-1;
        for(let i=1;i<=items.length;i++){
          const ix=(index+i*dir+items.length)%items.length;
          if(!scoped||eligible(items[ix])){index=ix;break;}
        }
        offset=0;playing=true;
      }
      else if(cmd==="play"){
        if(scoped&&!eligible(items[index])){index=items.findIndex(eligible);offset=0;}
        playing=true;
      }
      else if(cmd==="pause") playing=false;
      else if(cmd==="seek") offset=Math.max(0,Math.min(36000,Number(data.seconds)||0));
      else if(cmd==="reshuffle") {
        if(Number(data.expectedRevision)!==Number(room.revision))
          return json({ok:false,error:"Queue changed; resync"},409);
        // Il rimescolamento NON ferma la canzone che entrambi ascoltano.
        const shuffled=mixUpcoming(items,index,eligible,true);
        const edited=await rest("PATCH","?id=eq."+id+"&revision=eq."+room.revision,
          {playlist:shuffled,
           activity:journal(room,"reshuffle",actor),
           revision:Number(room.revision)+1,updated_at:new Date().toISOString()});
        if(!edited?.length)return json({ok:false,error:"Queue changed; resync"},409);
        return json({ok:true,room:present(edited[0])});
      }else return json({ok:false,error:"Unknown command"},400);
      const edited=await rest("PATCH","?id=eq."+id+"&revision=eq."+room.revision,
        {current_index:index,playing,offset_seconds:offset,
         activity:journal(room,cmd,actor,items[index],cmd==="seek"?String(Math.round(offset)):""),
         started_at:playing?new Date().toISOString():null,
         revision:Number(room.revision)+1,updated_at:new Date().toISOString()});
      if(!edited?.length)return json({ok:false,error:"Room changed, try again"},409);
      return json({ok:true,room:present(edited[0])});
    }
    return json({ok:false,error:"Unknown action"},400);
  }catch(err){return json({ok:false,error:String(err instanceof Error?err.message:err).slice(0,180)},500);}
});
