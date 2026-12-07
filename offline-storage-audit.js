/* Read-only inventory and separate opt-in duplicate cleanup. Neither path
   downloads audio. Payload sizes are not exact physical disk usage. */
(function(root){
'use strict';
const prefix='spotifynonavraiimieisoldi';
const category=(url,mime='')=>{
 let path='',audio=false;try{const u=new URL(url);path=u.pathname;audio=u.searchParams.get('action')==='audio';}catch(_){}
 if(audio||/^audio\//i.test(mime)||/\.mp3$/i.test(path))return 'audio';
 if(/dj-.*\.json$/i.test(path))return 'musicalAnalysis';
 if(/\.(onnx|bin)$/i.test(path))return 'models';
 if(/\.(png|jpe?g|webp|avif|svg)$/i.test(path))return 'coversAndImages';
 if(/lyric|karaoke/i.test(path))return 'lyrics';
 return 'shellAndMetadata';
};
function payload(value){
 let blobs=0;
 const text=JSON.stringify(value,(_,v)=>{
  if(typeof Blob!=='undefined'&&v instanceof Blob){blobs+=v.size;return '[Blob payload counted separately]';}
  return v;
 });
 return {blobBytes:blobs,metadataUtf8Bytes:new TextEncoder().encode(text||'').length};
}
function cacheRole(name,profile){
 if(name===prefix+'-brani')return 'sharedOfflineProtected';
 if(name===prefix+'-prefetch')return 'sharedPrefetch';
 if(profile&&name===prefix+'-brani-'+profile)return 'profileDownloadsProtected';
 if(profile&&(name===prefix+'-stream-'+profile||name===prefix+'-prefetch-'+profile))return 'profileTemporary';
 if(['-brani-','-stream-','-prefetch-'].some(key=>name.startsWith(prefix+key)))return 'otherProfilesProtected';
 if(name===prefix+'-info'||/^spotifynonavraiimieisoldi-v\d+$/.test(name))return 'appShellProtected';
 if(name===prefix+'-dj-index')return 'musicalAnalysis';
 return 'otherMusicBoxData';
}
// Mirror the worker's seven-day age window as a diagnostic only. This is
// the write timestamp, not last playback, and metadata does not prove a
// complete body or that the worker will delete an entry.
const TEMP_AUDIO_TTL=7*24*60*60*1000;
const audioCount=()=>({entries:0,bytes:0,unknown:0});
const ageBuckets=()=>({stale:audioCount(),recent:audioCount(),unverified:audioCount()});
function addTemporaryAge(buckets,request,response,declared,now){
 const size=request.method==='GET'&&!request.headers?.has('range')&&
  typeof response?.headers?.has==='function'?fullAudioLength(response):0;
 const raw=response?.headers?.get('x-scaricato')||'';
 const stamp=/^\d+$/.test(raw)?Number(raw):0;
 const known=!!size&&Number.isSafeInteger(stamp)&&stamp>0&&stamp<=now;
 const row=buckets[!known?'unverified':now-stamp>=TEMP_AUDIO_TTL?'stale':'recent'];
 row.entries++;
 if(response?.type!=='opaque'&&Number.isSafeInteger(declared)&&declared>=0)row.bytes+=declared;
 else row.unknown++;
}
function declaredPayloadBytes(response){
 if(!response||response.type==="opaque"||response.type==="opaqueredirect")return NaN;
 const encoding=(response.headers?.get("content-encoding")||"").trim();
 const raw=(response.headers?.get("content-length")||"").trim();
 if(encoding&&!/^identity$/i.test(encoding)||!/^\d+$/.test(raw))return NaN;
 const bytes=Number(raw);
 return Number.isSafeInteger(bytes)?bytes:NaN;
}
function releaseInventoryBody(response){
 try{if(response?.body&&!response.bodyUsed)void response.body.cancel().catch(()=>{});}catch(_){}
}
async function inspect({db,cacheStorage=root.caches,storage=root.navigator?.storage,signal,profile,verifyCopies=false,now=Date.now()}={}){
 const cancelled=()=>{if(signal?.aborted)throw Error('Storage inventory cancelled');};
 const report={version:1,profile:String(profile||''),origin:root.location?.origin||'',readOnly:true,
  databaseAvailable:!!db,cacheStorageAvailable:!!cacheStorage,
  scope:'Music Box-prefixed CacheStorage and supplied musicbox database; shared HTTP cache and other sites are not attributable.',
  sizes:'Cache identity-encoded Content-Length (compressed bodies are not estimated) and IndexedDB Blob sizes/UTF-8 metadata; NOT exact physical disk usage.',
  estimate:null,caches:[],databases:[],sameRequestCopies:[],unattributedCacheCount:0,
  scopeBreakdown:{},verifiedCopies:null,temporaryAudio:profile&&cacheStorage?{
   stream:ageBuckets(),prefetch:ageBuckets(),staleAfterDays:7,
   meaning:'Current profile only. Stale means the cached audio write is at least seven days old and the response headers pass conservative checks. It does not prove the file is unused, intact or safe to remove. Bytes are declared payload, not measured disk savings.'
  }:null};
 try{const e=await storage?.estimate?.();if(e)report.estimate={usage:e.usage,quota:e.quota,originWide:true,approximate:true};}catch(_){}
 const requests=new Map();let visited=0;
 for(const name of cacheStorage?await cacheStorage.keys():[]){
  cancelled();if(name!==prefix&&!name.startsWith(prefix+'-')){report.unattributedCacheCount++;continue;}
  const cache=await cacheStorage.open(name),groups={};
  const temp=report.temporaryAudio&&(name===prefix+'-stream-'+profile?report.temporaryAudio.stream:
   name===prefix+'-prefetch-'+profile?report.temporaryAudio.prefetch:null);
  for(const request of await cache.keys()){
   cancelled();const response=await cache.match(request),kind=category(request.url,response?.headers.get('content-type')||'');
   const group=groups[kind]??={entries:0,declaredBytes:0,unknownSizeEntries:0};group.entries++;
   const n=declaredPayloadBytes(response);
   if(response?.type!=='opaque'&&Number.isSafeInteger(n)&&n>=0)group.declaredBytes+=n;else group.unknownSizeEntries++;
   if(temp&&kind==='audio')addTemporaryAge(temp,request,response,n,now);
   releaseInventoryBody(response);
   // Exact request URL only; identical URLs do not prove identical bytes.
   // URLs, lyrics and credentials never appear in the exported report.
   const prior=requests.get(request.url)||[];prior.push(name);requests.set(request.url,prior);
   if(++visited%32===0){await new Promise(r=>setTimeout(r,0));cancelled();}
  }
  const role=cacheRole(name,profile);
  report.caches.push({name,groups,role});
  const summary=report.scopeBreakdown[role]??={caches:0,entries:0,declaredBytes:0,unknownSizeEntries:0};
  summary.caches++;
  for(const group of Object.values(groups)){
   summary.entries+=group.entries;summary.declaredBytes+=group.declaredBytes;summary.unknownSizeEntries+=group.unknownSizeEntries;
  }
 }
 for(const copies of requests.values())if(copies.length>1)report.sameRequestCopies.push({caches:copies,byteIdentityVerified:false});
 if(db)for(const name of Array.from(db.objectStoreNames)){
  cancelled();const summary={name,records:0,blobBytes:0,metadataUtf8Bytes:0};
  await new Promise((resolve,reject)=>{
   const tx=db.transaction(name,'readonly'),request=tx.objectStore(name).openCursor();
   request.onsuccess=()=>{try{
    cancelled();const cursor=request.result;if(!cursor)return;
    const p=payload(cursor.value);summary.records++;summary.blobBytes+=p.blobBytes;summary.metadataUtf8Bytes+=p.metadataUtf8Bytes;cursor.continue();
   }catch(error){reject(error);}};
   tx.oncomplete=resolve;tx.onerror=()=>reject(tx.error||Error('Read-only database scan failed'));tx.onabort=()=>reject(Error('Read-only database scan aborted'));
  });report.databases.push(summary);
 }
 if(verifyCopies&&profile&&cacheStorage){
  report.verifiedCopies=await previewVerifiedCopies({cacheStorage,profile,cancelled:()=>Boolean(signal?.aborted)});
 }
 cancelled();return report;
}
// Only exact URL + full readable equal bytes qualify. Neither a shared track
// ID, matching Content-Length alone, nor a cross-profile cache is proof.
function fullAudioLength(response){
 if(!response||response.status!==200||response.type==='opaque'||response.redirected)return 0;
 const h=response.headers;
 if(h.has('content-range')||h.has('vary')||h.has('content-encoding'))return 0;
 const kind=(h.get('content-type')||'').split(';')[0].trim().toLowerCase();
 if(!/^audio\//.test(kind)&&kind!=='application/octet-stream')return 0;
 const raw=h.get('content-length');
 const size=raw&&/^\d+$/.test(raw)?Number(raw):0;
 return Number.isSafeInteger(size)&&size>=4096&&size<=40*1024*1024?size:0;
}
async function equivalentAudio(first,second,cancelled){
 const size=fullAudioLength(first);
 if(!size||size!==fullAudioLength(second))return 0;
 const [a,b]=await Promise.all([first.blob(),second.blob()]);
 if(a.size!==size||b.size!==size)return 0;
 // Compare in bounded chunks to avoid allocating whole MP3 arrays on iOS.
 const chunk=256*1024;
 for(let off=0;off<size;off+=chunk){
  if(cancelled())return 0;
  const [x,y]=(await Promise.all([a.slice(off,off+chunk).arrayBuffer(),b.slice(off,off+chunk).arrayBuffer()])).map(buf=>new Uint8Array(buf));
  if(x.length!==y.length||!x.every((v,i)=>v===y[i]))return 0;
 }
 return size;
}
async function visitVerifiedCopies({cacheStorage=root.caches,profile,cancelled=()=>false,onProgress=()=>{}}={},remove){
 const out={files:0,bytes:0,checked:0,interrupted:false};
 let comparedBytes=0;
 const budget=128*1024*1024,maxChecks=120;
 const stopped=()=>cancelled()||out.budgetExhausted===true;
 if(!remove)Object.assign(out,{readOnly:true,budgetExhausted:false,maxCheckedEntries:maxChecks,maxComparedPayloadBytes:budget,
  bySource:{profileTemporary:{files:0,bytes:0},sharedPrefetch:{files:0,bytes:0},
   profileDownloadsProtected:{files:0,bytes:0}},
  sizes:'Exact equal cached audio payload bytes (before browser storage/block overhead); not measured disk savings.'});
 if(!profile||typeof profile!=='string'||!cacheStorage||cancelled())return out;
 const names=new Set(await cacheStorage.keys()),open=name=>names.has(name)?cacheStorage.open(name):null;
 const saved=await open(prefix+'-brani-'+profile);
 // The service worker AND offline ready list already use the legacy cache as
 // a durable fallback for every profile. Keep it intact (it may be the only
 // copy for another profile). A byte-identical copy in the current profile
 // can be reported when identical, but is never removed by cache cleanup.
 const legacy=await open(prefix+'-brani');
 const temporary=await Promise.all([open(prefix+'-stream-'+profile),open(prefix+'-prefetch-'+profile)]);
 async function compareAndDelete(source,retainedCaches,sourceRole){
  if(!source||!retainedCaches.some(Boolean)||stopped())return;
  for(const key of await source.keys()){
   if(stopped())return;
   if(key.headers?.has('range')||category(key.url)!=='audio')continue;
   try{
    const original=await source.match(key);
    const length=fullAudioLength(original);
    if(!length)continue;
    if(!remove&&out.checked>=maxChecks){out.budgetExhausted=true;return;}
    for(const retained of retainedCaches){
     if(!retained||stopped())continue;
     // Lookup as playback does, with a plain exact URL.
     const other=await retained.match(key.url);
     if(fullAudioLength(other)!==length)continue;
     if(!remove){
      if(comparedBytes+length*2>budget){out.budgetExhausted=true;return;}
      comparedBytes+=length*2;
     }
     const size=await equivalentAudio(original.clone(),other,cancelled);
     if(!size||cancelled())continue;
     if(!remove||await source.delete(key)){
      out.files++;out.bytes+=size;
      if(out.bySource){out.bySource[sourceRole].files++;out.bySource[sourceRole].bytes+=size;}
     }
     break;
    }
   }catch(_){/* If validation fails, keep the entry. */}
   out.checked++;
   if(out.checked%8===0){onProgress(out.checked,out.bytes);await new Promise(r=>setTimeout(r,0));}
  }
 }
 for(const source of temporary)await compareAndDelete(source,[saved,legacy],'profileTemporary');
 // A legacy prefetch entry is safe to remove only if the shared fallback
 // retains identical audio. Never use a private profile as its sole copy.
 await compareAndDelete(await open(prefix+"-prefetch"),[legacy],'sharedPrefetch');
 if(!remove)await compareAndDelete(saved,[legacy],'profileDownloadsProtected');
 out.interrupted=cancelled();
 return out;
}
function previewVerifiedCopies(options){return visitVerifiedCopies(options,false);}
function removeVerifiedCopies(options){return visitVerifiedCopies(options,true);}
function audioSummary(report,profile){
 if(!report?.cacheStorageAvailable||!profile||report.profile!==profile||!Array.isArray(report.caches))return null;
 const totals={downloads:{entries:0,bytes:0,unknown:0},temporary:{entries:0,bytes:0,unknown:0},
  shared:{entries:0,bytes:0,unknown:0}, sharedTemporary:{entries:0,bytes:0,unknown:0}};
 const add=(to,item)=>{
  for(const [key,input] of [['entries','entries'],['bytes','declaredBytes'],['unknown','unknownSizeEntries']]){
   const n=item?.[input];if(Number.isSafeInteger(n)&&n>=0)to[key]+=n;
  }
 };
 for(const row of report.caches){
  const name=row?.name;
  if(name===prefix+'-brani-'+profile)add(totals.downloads,row.groups?.audio);
  else if(name===prefix+'-stream-'+profile||name===prefix+'-prefetch-'+profile)add(totals.temporary,row.groups?.audio);
  else if(name===prefix+'-brani')add(totals.shared,row.groups?.audio);
  else if(name===prefix+'-prefetch')add(totals.sharedTemporary,row.groups?.audio);
 }
 return totals;
}
root.MusicBoxStorageAudit={inspect,payload,category,previewVerifiedCopies,removeVerifiedCopies,audioSummary};
})(typeof window!=='undefined'?window:globalThis);
