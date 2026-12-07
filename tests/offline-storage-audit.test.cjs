'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict'),vm=require('node:vm'),fs=require('node:fs');
const source=fs.readFileSync(require('node:path').join(__dirname,'../offline-storage-audit.js'),'utf8');
function api(){const c={Blob,TextEncoder,URL,Map,JSON,Number,setTimeout};vm.createContext(c);vm.runInContext(source,c);return c.MusicBoxStorageAudit;}
test('storage report counts scoped payloads without downloading bodies or claiming unknown sizes',async()=>{
 const a=api(),prefix='spotifynonavraiimieisoldi',names=[prefix+'-brani-Diego',prefix+'-prefetch-Diego','unrelated-app'];let opens=0;
 const url='https://raw.githubusercontent.com/example/song.mp3?secret=never-export';
 const cacheStorage={keys:async()=>names,open:async name=>{opens++;return {keys:async()=>[{url},{url:'https://site/dj-deep-analysis.json'}],match:async r=>({status:200,type:'basic',headers:{get:k=>k==='content-length'&&r.url===url?'5000000':null},blob:()=>{throw Error('No body reads permitted')}})}}};
 const r=await a.inspect({cacheStorage,profile:'Diego',storage:{estimate:async()=>({usage:999999999,quota:1e10})}});
 assert.equal(opens,2);assert.equal(r.caches[0].groups.audio.declaredBytes,5000000);
 assert.equal(r.caches[0].groups.musicalAnalysis.unknownSizeEntries,1);
 assert.equal(r.sameRequestCopies.length,2);assert.equal(r.sameRequestCopies[0].byteIdentityVerified,false);
 assert.equal(r.estimate.originWide,true);assert.equal(r.unattributedCacheCount,1);
 assert.equal(JSON.stringify(r).includes('never-export'),false);
});
test('Blob payload and textual metadata remain separate; hidden-page abort does no mutation',async()=>{
 const a=api(),r=a.payload({blob:new Blob(['hello']),lyrics:'canzone'});assert.equal(r.blobBytes,5);assert.ok(r.metadataUtf8Bytes>5);
 await assert.rejects(a.inspect({signal:{aborted:true},cacheStorage:{keys:async()=>['spotifynonavraiimieisoldi-brani-Diego'],open(){throw Error('Must not open')}}}),/cancelled/);
});
function cleanupFixture(contents){
 const prefix='spotifynonavraiimieisoldi-';
 const tracks=Object.fromEntries(Object.entries(contents).map(([name,value])=>[prefix+name,new Map(Object.entries(value))]));
 const deletes=[];
 const response=(r)=>r?new Response(r.body,{status:r.status??200,headers:{
  'Content-Type':r.type??'audio/mpeg','Content-Length':String(r.length??r.body.length),...r.headers
 }}):undefined;
 const storage={keys:async()=>Object.keys(tracks),async open(name){
  assert.ok(tracks[name],'does not create new caches');
  const data=tracks[name];
  return {keys:async()=>Array.from(data.keys(),url=>({url})),
   match:async key=>response(data.get(key.url??key)),delete:async key=>{deletes.push([name,key.url??key]);return data.delete(key.url??key)}};
 }};
 return {prefix,tracks,deletes,storage};
}
const audio=(value,n=8192)=>({body:new Uint8Array(n).fill(value)});
const url=(n)=>'https://tracks.test/songs/track-'+n+'.mp3';
test('remove only exact identical copies, keeping unique tracks and protected fallback across profiles',async()=>{
 const f=cleanupFixture({
  'brani':{[url(1)]:audio(1),[url(3)]:audio(3),[url(6)]:audio(6),[url(9)]:audio(9)},
  'brani-Diego':{[url(1)]:audio(1),[url(2)]:audio(2),[url(3)]:audio(33),[url(4)]:audio(4),
    [url(6)]:{...audio(6),status:206},[url(9)+'?query=other']:audio(9)},
  'stream-Diego':{[url(1)]:audio(1),[url(2)]:audio(2),[url(3)]:audio(32),[url(5)]:audio(5),[url(7)]:audio(7)},
  'prefetch-Diego':{[url(4)]:audio(4),[url(8)]:audio(8)},
  'prefetch':{[url(1)]:audio(1),[url(7)]:audio(7)},
  'brani-Ste':{[url(1)]:audio(1),[url(7)]:audio(7)},
  'stream-Ste':{[url(1)]:audio(1)}});
 const r=await api().removeVerifiedCopies({cacheStorage:f.storage,profile:'Diego'});
 assert.equal(r.files,4);
 assert.equal(r.bytes,4*8192);
 assert.deepEqual(f.deletes.map(([name,key])=>[name.slice(f.prefix.length),key]),[
  ['stream-Diego',url(1)],['stream-Diego',url(2)],['prefetch-Diego',url(4)],['prefetch',url(1)]]);
 for(const [name,n] of [['brani',1],['brani-Diego',1],['brani-Diego',2],['brani-Diego',3],['brani-Diego',4],
     ['stream-Diego',5],['stream-Diego',7],['prefetch',7],['prefetch-Diego',8],['brani-Ste',1],['stream-Ste',1]])
  assert.equal(f.tracks[f.prefix+name].has(url(n)),true);
 assert.equal((await api().removeVerifiedCopies({cacheStorage:f.storage,profile:'Diego'})).files,0);
 // Use the real service-worker lookup with the post-cleanup cache map.
 const worker=fs.readFileSync(require('node:path').join(__dirname,'../sw.js'),'utf8');
 const start=worker.indexOf('async function findCachedMusic('),end=worker.indexOf('/* Se il brano e',start);
 assert.ok(start>=0&&end>start);
 const find=vm.runInNewContext(worker.slice(start,end)+';findCachedMusic',{
  caches:f.storage,Request,URL,CACHE_BRANI:f.prefix+'brani',CACHE:f.prefix+'v-test',
  cacheBraniName:p=>f.prefix+'brani-'+p,cachePrefetchName:p=>f.prefix+'prefetch-'+p,cacheStreamName:p=>f.prefix+'stream-'+p});
 assert.equal(new Uint8Array(await (await find(url(1),'Diego')).arrayBuffer())[0],1);
 assert.equal(new Uint8Array(await (await find(url(2),'Diego')).arrayBuffer())[0],2);
});
test('bail out on incorrect size, partial response, variant or cancellation',async()=>{
 const f=cleanupFixture({
  brani:{[url(1)]:audio(1),[url(2)]:audio(2),[url(3)]:audio(3),[url(4)]:audio(4),[url(5)]:audio(5)},
  'stream-Diego':{[url(1)]:{...audio(1,4096),length:8192},[url(2)]:{...audio(2),headers:{vary:'Range'}},
   [url(3)]:{...audio(3),headers:{'content-range':'bytes 0-8191/8192'}},[url(4)]:{...audio(4),type:'text/html'},
   [url(5)]:audio(5)}});
 const a=api();
 assert.equal((await a.removeVerifiedCopies({cacheStorage:f.storage,profile:'Diego',cancelled:()=>true})).files,0);
 assert.equal(f.deletes.length,0);
 assert.equal((await a.removeVerifiedCopies({cacheStorage:f.storage,profile:'Diego'})).files,1);
 assert.deepEqual(f.deletes,[[f.prefix+'stream-Diego',url(5)]]);
});

test('read-only report separates protected profile downloads, stream and shared fallback',async()=>{
 const f=cleanupFixture({
  'brani':{[url(1)]:audio(1),[url(4)]:audio(4)},
  'brani-Ste':{[url(2)]:audio(2),[url(4)]:audio(44)},
  'stream-Ste':{[url(1)]:audio(1),[url(2)]:audio(2),[url(3)]:audio(3)},
  'prefetch-Ste':{[url(4)]:audio(4)},
  'brani-Damiano':{[url(3)]:audio(3)},
  'prefetch-Damiano':{[url(1)]:audio(1)},
  'prefetch':{[url(1)]:audio(1)}
 });
 const before=await api().inspect({profile:'Ste',cacheStorage:f.storage,verifyCopies:true});
 assert.equal(before.scopeBreakdown.sharedOfflineProtected.declaredBytes,16384);
 assert.equal(before.scopeBreakdown.profileDownloadsProtected.declaredBytes,16384);
 assert.equal(before.scopeBreakdown.otherProfilesProtected.entries,2);
 assert.equal(before.scopeBreakdown.profileTemporary.entries,4);
 assert.equal(before.verifiedCopies.files,4);
 assert.equal(before.verifiedCopies.bytes,32768);
 assert.deepEqual(JSON.parse(JSON.stringify(before.verifiedCopies.bySource)),{
  profileTemporary:{files:3,bytes:24576},sharedPrefetch:{files:1,bytes:8192},
  profileDownloadsProtected:{files:0,bytes:0}
 });
 assert.equal(before.verifiedCopies.readOnly,true);
 assert.equal(before.verifiedCopies.budgetExhausted,false);
 assert.equal(f.deletes.length,0);
 const removed=await api().removeVerifiedCopies({profile:'Ste',cacheStorage:f.storage});
 const after=await api().inspect({profile:'Ste',cacheStorage:f.storage,verifyCopies:true});
 assert.equal(removed.bytes,before.verifiedCopies.bytes);
 assert.equal(after.verifiedCopies.bytes,0);
 assert.equal(f.tracks[f.prefix+'stream-Ste'].has(url(3)),true);
 assert.equal(f.tracks[f.prefix+'prefetch-Damiano'].has(url(1)),true);
 assert.equal(f.tracks[f.prefix+'brani-Ste'].size,2);
});

test('preview is explicitly bounded, kept separate from cleanup and aborts without writing',async()=>{
 const rows=Object.fromEntries(Array.from({length:121},(_,i)=>[url(i),audio(7)]));
 const f=cleanupFixture({'brani-Ste':rows,'stream-Ste':rows});
 const checked=await api().previewVerifiedCopies({profile:'Ste',cacheStorage:f.storage});
 assert.equal(checked.checked,120);
 assert.equal(checked.files,120);
 assert.equal(checked.budgetExhausted,true);
 assert.equal(f.deletes.length,0);
 assert.equal((await api().previewVerifiedCopies({profile:'Ste',cacheStorage:f.storage,cancelled:()=>true})).files,0);
 assert.equal(f.deletes.length,0);
});
test('visual summary totals exact profile audio only and treats shared fallback separately',()=>{
 const p='spotifynonavraiimieisoldi';
 const groups=(entries,declaredBytes,unknownSizeEntries)=>({audio:{entries,declaredBytes,unknownSizeEntries},lyrics:{entries:30,declaredBytes:900000}});
 const report={profile:'Diego',cacheStorageAvailable:true,caches:[
  {name:p+'-brani-Diego',groups:groups(2,1200,1)},
  {name:p+'-stream-Diego',groups:groups(1,800,0)},
  {name:p+'-prefetch-Diego',groups:groups(2,700,1)},
  {name:p+'-brani-Ste',groups:groups(3,4000,0)},
  {name:p+'-brani-Diego-extra',groups:groups(1,10000,0)},
  {name:p+'-brani',groups:groups(4,2400,0)},
  {name:p+'-prefetch',groups:groups(2,7000,1)},
 ]};
 const a=api();
 assert.equal(a.audioSummary(report,'Ste'),null);
 assert.deepEqual(JSON.parse(JSON.stringify(a.audioSummary(report,'Diego'))),{
  downloads:{entries:2,bytes:1200,unknown:1},
  temporary:{entries:3,bytes:1500,unknown:1},
  shared:{entries:4,bytes:2400,unknown:0},
  sharedTemporary:{entries:2,bytes:7000,unknown:1}
 });
});

test('profiles report aged temporary stream and prefetch separately, with no body reads or deletion',async()=>{
 const p='spotifynonavraiimieisoldi',day=86400000,now=100*day;
 const row=(n,age,{status=200,method='GET',type='basic',length='8192',headers={}}={})=>{
  const request={url:url(n)+'?private=do-not-show',method,headers:new Headers()};
  const response={type,status,headers:new Headers({
   'content-type':'audio/mpeg',...(length!=null?{'content-length':length}:{}),
   ...(age==null?{}:{'x-scaricato':String(now-age)}),...headers}),
   blob(){assert.fail('metadata-only report must not read audio')},
   arrayBuffer(){assert.fail('metadata-only report must not read audio')}
  };
  return [request,response];
 };
 const names={
  [p+'-stream-Ste']:[row(1,7*day),row(2,7*day-1),row(3,8*day,{status:206}),
   row(4,null),row(5,-day),row(6,8*day,{type:'opaque',length:null}),
   row(7,8*day,{method:'HEAD'}),row(8,8*day,{headers:{vary:'Range'}})],
  [p+'-prefetch-Ste']:[row(9,8*day)],
  [p+'-brani-Ste']:[row(10,8*day)],
  [p+'-stream-Diego']:[row(11,10*day)],
  [p+'-prefetch']:[row(12,10*day)],
  [p+'-brani']:[row(13,10*day)]
 };
 const cacheStorage={keys:async()=>Object.keys(names),async open(name){
  const map=new Map(names[name]);return {keys:async()=>Array.from(map.keys()),
   match:async key=>map.get(key),delete(){assert.fail('read-only report must not delete entries')}};
 }};
 const a=api(),r=await a.inspect({profile:'Ste',cacheStorage,now});
 assert.equal(r.temporaryAudio.staleAfterDays,7);
 const plain=(part)=>JSON.parse(JSON.stringify(part));
 assert.deepEqual(plain(r.temporaryAudio.stream),{
  stale:{entries:1,bytes:8192,unknown:0},recent:{entries:1,bytes:8192,unknown:0},
  unverified:{entries:6,bytes:40960,unknown:1}
 });
 assert.deepEqual(plain(r.temporaryAudio.prefetch.stale),{entries:1,bytes:8192,unknown:0});
 assert.equal(JSON.stringify(r).includes('do-not-show'),false);
 const d=await a.inspect({profile:'Diego',cacheStorage,now});
 assert.deepEqual(plain(d.temporaryAudio.stream.stale),{entries:1,bytes:8192,unknown:0});
 assert.deepEqual(plain(d.temporaryAudio.prefetch.stale),{entries:0,bytes:0,unknown:0});
});

test("inventory releases every response body without reading it or assigning compressed bytes to disk",async()=>{
 const names=['spotifynonavraiimieisoldi-brani-Ste','spotifynonavraiimieisoldi-stream-Diego'];
 let cancelled=0,opened=0,lookups=0;
 const read=(n)=>({status:200,type:"basic",bodyUsed:false,
  headers:{get:(k)=>({"content-length":n===2?"1e3":"19000","content-encoding":n===1?"br":"identity","content-type":"audio/mpeg"})[k]},
  body:{cancel:async()=>cancelled++},blob(){assert.fail("no inventory body read")}});
 const cacheStorage={keys:async()=>names,open:async()=>{opened++;
  return {keys:async()=>[1,2,3].map(n=>({url:url(n),n})),match:async k=>{lookups++;return read(k.n);}};
 }};
 for(const name of ["Ste","Diego"]){
  const report=await api().inspect({cacheStorage,profile:name});
  assert.equal(report.caches[0].groups.audio.declaredBytes,19000);
  assert.equal(report.caches[0].groups.audio.unknownSizeEntries,2);
 }
 assert.equal(opened,4);assert.equal(cancelled,lookups);assert.equal(cancelled,12);
});
