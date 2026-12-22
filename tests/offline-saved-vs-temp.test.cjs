"use strict";
const test=require("node:test"),assert=require("node:assert/strict"),fs=require("node:fs"),path=require("node:path");
const app=fs.readFileSync(path.join(__dirname,"..","app.js"),"utf8");
function excerpt(source,start,end){const a=source.indexOf(start),b=source.indexOf(end,a+start.length);assert(a>=0&&b>a,"missing "+start);return source.slice(a,b);}
test("offline panel distinguishes manually saved from temporary stream MP3s",async()=>{
 const section=excerpt(app,"  async function _elencoOfflineDelProfilo(", "  async function refreshCachedSongs()");
 const mock={
  "spotifynonavraiimieisoldi-brani-Ste":["https://x.test/songs/track-5.mp3"],
  "spotifynonavraiimieisoldi-stream-Ste":["https://x.test/songs/track-6.mp3"]
 };
 const fake={keys:async()=>Object.keys(mock),open:async name=>({keys:async()=>mock[name].map(url=>({url}))})};
 const load=new Function("caches","URL",
  "const CACHE_PREFIX='spotifynonavraiimieisoldi',profile='Ste';"+
  "const window={caches},location={href:'https://x.test/'};"+
  "const cacheBraniName=()=>CACHE_PREFIX+'-brani-Ste',cacheStreamName=()=>CACHE_PREFIX+'-stream-Ste';"+
  "const _eUrlAudioOffline=u=>u.endsWith('.mp3');"+
  "const _chiaveFileOffline=u=>u.split('/').at(-1);"+
  section+"return _elencoOfflineDelProfilo;")(fake,URL);
 const all=await load(),manual=await load(true);
 assert(all.has("https://x.test/songs/track-5.mp3"));
 assert(all.has("https://x.test/songs/track-6.mp3"));
 assert(manual.has("https://x.test/songs/track-5.mp3"));
 assert(!manual.has("https://x.test/songs/track-6.mp3"));
 const panel=excerpt(app,"  async function scanOffline() {","  /* Ste: \"nelle canzoni nuove");
 assert(panel.includes("const savedOffline = await _elencoOfflineDelProfilo(true,owner)"));
 assert(panel.includes("const available=await _elencoOfflineDelProfilo(false,owner)"));
 assert(panel.includes('state: saved ? "ok" : "todo"'));
});
test("move a complete temporary MP3 only after its byte-exact protected copy commits",async()=>{
 const code=excerpt(app,"  async function _promuoviCachePerOffline(","  function _offlinePronto(");
 const sample=new Uint8Array(6000).fill(42),url="https://x.test/song.mp3";
 const order=[];
 const cache={
  match:async()=>new Response(sample,{status:200,headers:{"Content-Type":"audio/mpeg","Content-Length":"6000"}}),
  delete:async k=>{order.push(["remove temp",k]);return true}
 };
 let stored=null;
 const dest={put:async(k,res)=>{stored={k,res};order.push(["protected stored",k])}};
 const promote=new Function("streams","Response","Date",
  "const streamCache=async()=>streams;"+code+"return _promuoviCachePerOffline;")(cache,Response,Date);
 assert.equal(await promote(dest,url,"Ste"),true);
 assert.deepEqual(order,[["protected stored",url],["remove temp",url]]);
 assert.deepEqual(new Uint8Array(await stored.res.arrayBuffer()),sample);
 assert.equal(stored.res.headers.get("X-Scaricato")!==null,true);
 order.length=0;
 const quotaFailure={put:async()=>{throw new Error("storage full")}};
 assert.equal(await promote(quotaFailure,url,"Ste"),false);
 assert.deepEqual(order,[],"never remove the source when the protected write fails");
 cache.delete=async()=>{throw new Error("temporary cleanup unavailable")};
 assert.equal(await promote(dest,url,"Ste"),true,"failure to clear a temp copy does not undo a protected save");
});
test("never promote partial HTTP 206, HTML, or incomplete MP3s",async()=>{
 const code=excerpt(app,"  async function _promuoviCachePerOffline(","  function _offlinePronto(");
 let writes=0;
 const dest={put:async()=>{writes++}};
 let res=null;
 const streams={match:async()=>res};
 const promote=new Function("streams","Response","Date",
  "const streamCache=async()=>streams;"+code+"return _promuoviCachePerOffline;")(streams,Response,Date);
 res=new Response(new Uint8Array(6000),{status:206,headers:{"Content-Type":"audio/mpeg"}});
 assert.equal(await promote(dest,"https://x.test/s","Ste"),false);
 res=new Response(new Uint8Array(6000),{status:200,headers:{"Content-Type":"text/html"}});
 assert.equal(await promote(dest,"https://x.test/s","Ste"),false);
 res=new Response(new Uint8Array(2000),{status:200,headers:{"Content-Type":"audio/mpeg"}});
 assert.equal(await promote(dest,"https://x.test/s","Ste"),false);
 assert.equal(writes,0);
});
test("manual queue pins temporary tracks and never runs third worker",()=>{
 const section=excerpt(app,"  async function downloadAllOffline(","  async function _resumeOfflineDownloads()");
 assert(section.includes('r.state==="todo"'),"temporary entries must not be skipped");
 assert(section.includes("const concurrency=2"),"keep two parallel downloads");
 assert(section.includes("cacheTrack(rows[i],cache,owner)"),"pin in selected account cache");
});
test("service worker update no longer force reloads an active iPhone playlist",()=>{
 const section=excerpt(app,"navigator.serviceWorker.addEventListener(\"controllerchange\"","navigator.serviceWorker.register(\"sw.js\"");
 assert(!section.includes("window.location.reload()"),"controller change must not reload the running player");
 const manual=excerpt(app,"  async function _aggiornaMusicBoxDaVersione() {","  let offlineBusy = false;");
 assert(/\b(?:window\.)?location\.assign\(url\.href\)/.test(manual),"manual version button still updates on demand");
});

test("prefetched complete MP3 is promoted into the correct profile offline cache",async()=>{
 const code=excerpt(app,"  async function _promuoviCachePerOffline(","  function _offlinePronto(");
 const sample=new Uint8Array(8000).fill(31);
 const names=[];
 const prefetch={match:async()=>new Response(sample,{status:200,headers:{"Content-Type":"audio/mpeg","Content-Length":"8000"}})};
 const dest={saved:null,put:async function(url,res){this.saved={url,res}}};
 const promote=new Function("prefetch","Response",
  "const CACHE_PREFIX='spotifynonavraiimieisoldi';"+
  "const streamCache=async()=>({match:async()=>null});"+
  "const caches={open:async name=>{if(name!=='spotifynonavraiimieisoldi-prefetch-Diego')throw Error('wrong profile');return prefetch}};"+
  code+"return _promuoviCachePerOffline;")(prefetch,Response);
 assert.equal(await promote(dest,"https://example.com/music.mp3","Diego"),true);
 assert.equal(dest.saved.url,"https://example.com/music.mp3");
 assert.equal((await dest.saved.res.blob()).size,8000);
});
test("legacy prefetch refuses partial HTTP 206 even if 6000 bytes exist",async()=>{
 const code=excerpt(app,"  async function _promuoviCachePerOffline(","  function _offlinePronto(");
 let writes=0;
 const prefetch={match:async()=>new Response(new Uint8Array(6000),{status:206,headers:{"Content-Type":"audio/mpeg"}})};
 const promote=new Function("prefetch","Response",
  "const CACHE_PREFIX='spotifynonavraiimieisoldi';"+
  "const streamCache=async()=>({match:async()=>null});"+
  "const caches={open:async()=>prefetch};"+
  code+"return _promuoviCachePerOffline;")(prefetch,Response);
 assert.equal(await promote({put:async()=>writes++},"https://example.com/song.mp3","Ste"),false);
 assert.equal(writes,0);
});
test("prefetch and single-song downloads reject HTTP 206 instead of saving partial audio",async()=>{
 const code=excerpt(app,"  async function fetchToCache(","  async function _controllaSpazioAvviso()");
 let writes=0;
 const cache={put:async()=>{writes++}};
 const run=new Function("fetch","Response","Blob",code+"return fetchToCache;");
 const partial=run(async()=>new Response(new Uint8Array(8000),{
   status:206,headers:{"Content-Type":"audio/mpeg"}}),Response,Blob);
 await assert.rejects(partial("https://example.com/audio.mp3",cache,null),/HTTP 206/);
 assert.equal(writes,0);
 const complete=run(async()=>new Response(new Uint8Array(8000),{
   status:200,headers:{"Content-Type":"audio/mpeg","Content-Length":"8000"}}),Response,Blob);
 assert.equal(await complete("https://example.com/audio.mp3",cache,null),8000);
 assert.equal(writes,1);
});
test("Safari repeat seek uses recent cached Blob before touching CacheStorage again",async()=>{
 const sw=require("node:fs").readFileSync(path.join(__dirname,"..","sw.js"),"utf8");
 const code=excerpt(sw,"let _rangeBlobMemo=null;","let _ultimaRivalidazione")+
  excerpt(sw,"async function cachedMusicResponse(event) {",'self.addEventListener("fetch"');
 const stats={lookups:0};
 const load=new Function("stats","Response","Blob","Headers",`
   const profileForEvent=async()=> "Ste";
   const findCachedMusic=async()=>{stats.lookups++;return new Response(new Uint8Array(12000),{
     status:200,headers:{"Content-Type":"audio/mpeg"}})};
   const _rivalidaBrano=async()=>{};
   `+code+"return cachedMusicResponse;");
 const serve=load(stats,Response,Blob,Headers);
 const url="https://example.com/songs/track-1.mp3";
 const request=range=>({request:{url,headers:new Headers({Range:range}),destination:"audio"},
   waitUntil:()=>{}});
 const first=await serve(request("bytes=0-1023"));
 const next=await serve(request("bytes=6000-6999"));
 assert.equal(first.status,206);
 assert.equal(next.status,206);
 assert.equal(next.headers.get("Content-Range"),"bytes 6000-6999/12000");
 assert.equal(stats.lookups,1);
});

test("offline MP3s are fully validated before protected cache writes",async()=>{
 const code=excerpt(app,"  async function cacheTrack(","  /* Ste: \"quando premo seleziona");
 const build=fetchMock=>{
  const cache={
   saved:null,deletes:0,
   match:async()=>null,
   put:async function(url,response){
    const bytes=new Uint8Array(await response.arrayBuffer());
    this.saved={url,bytes,headers:response.headers};
   },
   delete:async function(url){this.saved=null;this.deletes++;return true;}
  };
  let promotions=0;
  const run=new Function("fetch","cache","countPromotion",
   "const profile='Ste',offlineAbort=null,offlineStopRequested=false;"+
   "const _promuoviCachePerOffline=async()=>{countPromotion();return false};"+
   "const CACHE_PREFIX='fixture',cacheBraniName=p=>p,_copiaAudioEsatta=async()=>false;"+
   "const _offlinePronto=row=>{row.state='ok';row.label='pronta'};"+
   "const _offlineRicordaErrore=()=>{};"+
   "const fmtBytes=x=>String(x);"+
   code+"return (row,options)=>cacheTrack(row,cache,'Ste',options);")(fetchMock,cache,()=>promotions++);
  return {cache,run,get promotions(){return promotions}};

 };
 const complete=build(async()=>new Response(new Uint8Array(8192).fill(27),{
  status:200,headers:{"Content-Type":"audio/mpeg","Content-Length":"8192"}}));
 const good={track:{url:"https://example.com/good.mp3"},state:"todo",el:null};
 await complete.run(good);
 assert.equal(good.state,"ok");
 assert.equal(complete.cache.saved.bytes.byteLength,8192);
 assert.equal(complete.cache.saved.headers.get("X-Scaricato")!==null,true);
 assert.equal(complete.cache.deletes,0);
 assert.equal(complete.promotions,1);
 await complete.run({track:{url:"https://example.com/temporary.mp3"},state:"todo"},{protectedSave:false});
 assert.equal(complete.promotions,1,"auto-stream cache writes must not trigger promotion or self-deletion");
 const broken=build(async()=>new Response(new Uint8Array(4096).fill(27),{
  status:200,headers:{"Content-Type":"audio/mpeg","Content-Length":"8192"}}));
 const bad={track:{url:"https://example.com/partial.mp3"},state:"todo",el:null};
 await broken.run(bad);
 assert.equal(bad.state,"err","incomplete HTTP 200 must fail closed");
 assert.equal(broken.cache.saved,null,"partial file must never reach the cache");
 assert.equal(broken.cache.deletes,0,"partial files are rejected before cache.put");
 const ranged=build(async()=>new Response(new Uint8Array(8192),{
  status:206,headers:{"Content-Type":"audio/mpeg"}}));
 const row={track:{url:"https://example.com/206.mp3"},state:"todo",el:null};
 await ranged.run(row);
 assert.equal(row.state,"err");
 assert.equal(ranged.cache.saved,null);
});

test("queued relative URLs survive reopening and a changed MP3 host",async()=>{
 const code=excerpt(app,"  function _offlineQueueKey(","  // The worker can keep going outside this page");
 const batch=excerpt(app,"  async function downloadAllOffline(","  function _copiaProblemiOffline(");
 const reconnect=excerpt(app,'  let offlineReconnectOwner = "";', "  // Failure details survive");
 const identity=excerpt(app,"  function _chiaveFileOffline(","  /* La lista e' di un profilo");
 const invoke=new Function("db","data","calls",`
  const profile="Ste", document={baseURI:"https://site.test/app/"},
    location={href:document.baseURI},navigator={},window={};
  const LS={get:(k,d)=>db[k]??d,set:(k,v)=>db[k]=v};
  let offlineBusy=false,offlineAbort=null,offlineStopRequested=false,offlinePreparing=false,offlineBackgroundOwner="";
  const toast=()=>{},ui={}; const $=id=>ui[id]??={};
  const appCache=async()=>({}),scanOffline=async()=>data;
  const cacheTrack=async row=>{calls.push(row.track.url);row.state="ok"};
  `+reconnect+code+identity+batch+"return {_pendingOfflineUrls,downloadAllOffline};");
 const db={
  "mb.codaOffline.v2.Ste":JSON.stringify({urls:["songs/track-1.mp3","https://site.test/app/songs/track-8.mp3"]}),
  "mb.codaOffline.v2.Diego":JSON.stringify({urls:["songs/track-200.mp3"]})
 },calls=[],data=[];
 const queue=invoke(db,data,calls);
 assert.deepEqual(queue._pendingOfflineUrls("Ste"),["https://site.test/app/songs/track-1.mp3","https://site.test/app/songs/track-8.mp3"]);
 await queue.downloadAllOffline(queue._pendingOfflineUrls("Ste"));
 assert.equal(queue._pendingOfflineUrls("Ste").length,2,"do not erase the queue before the library loads");
 data.push({state:"todo",track:{url:"https://new.test/songs/track-1.mp3"}});
 await queue.downloadAllOffline(queue._pendingOfflineUrls("Ste"));
 assert.deepEqual(calls,["https://new.test/songs/track-1.mp3"]);
 assert.deepEqual(queue._pendingOfflineUrls("Ste"),["https://site.test/app/songs/track-8.mp3"]);
 assert.deepEqual(queue._pendingOfflineUrls("Diego"),["https://site.test/app/songs/track-200.mp3"]);
});

test("visibility handoff passes the persisted batch to the worker before aborting the page",()=>{
 const code=excerpt(app,"  // The worker can keep going outside this page","  /* Le canzoni offline");
 const record=[];
 const handoff=new Function("record",`
   let profile="Ste",offlineBackgroundOwner="",offlineBusy=true,offlinePreparing=false,offlineStopRequested=false;
   const pending=Array.from({length:16},(_,i)=>'https://site.test/songs/track-'+i+'.mp3');
   const _pendingOfflineUrls=p=>p==="Ste"?pending:[];
   const offlineAbort={abort:()=>record.push("foreground stopped")};
   const navigator={serviceWorker:{controller:{postMessage(msg){record.push(msg)}}}};
   const ui={}; const $=()=>ui;
   `+code+"return _workerOfflineBatch;")(record);
 handoff("Diego");
 handoff("Ste");
 handoff("Ste");
 assert.equal(record.length,2,"pagehide and visibilitychange do not submit twice");
 assert.equal(record[0].type,"SCARICA");
 assert.equal(record[0].url.length,12);
 assert.equal(record[1],"foreground stopped");
});
