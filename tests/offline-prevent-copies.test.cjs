'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict'),vm=require('node:vm'),fs=require('node:fs');
const path=require('node:path');
const worker=fs.readFileSync(path.join(__dirname,'../sw.js'),'utf8'),app=fs.readFileSync(path.join(__dirname,'../app.js'),'utf8');
const clip=(src,a,b)=>src.slice(src.indexOf(a),src.indexOf(b,src.indexOf(a)+1));
const prefix='spotifynonavraiimieisoldi';
const url=n=>'https://music.test/songs/track-'+n+'.mp3';
const audio=(value,options={})=>new Response(new Uint8Array(options.bytes??8192).fill(value),{status:options.status??200,headers:{
 'Content-Type':'audio/mpeg','Content-Length':String(options.length??8192)}});
function setup(spec,fetch){
 const entries=new Map(Object.entries(spec).map(([name,value])=>[prefix+'-'+name,new Map(Object.entries(value))]));
 const log=[];
 const caches={keys:async()=>[...entries.keys()],async open(name){
  if(!entries.has(name))entries.set(name,new Map());
  const m=entries.get(name);
  return {match:async k=>m.get(k.url??k)?.clone(),async put(k,r){m.set(k.url??k,r);log.push(['put',name,k.url??k])},
   async delete(k){log.push(['delete',name,k.url??k]);return m.delete(k.url??k);}};
 }};
 const c=vm.createContext({caches,fetch,AbortController,Request,Response,Blob,Date,setTimeout,clearTimeout,
  CACHE_PREFIX:prefix,CACHE_BRANI:prefix+'-brani',backgroundOfflineLimit:12,offlineDownloadAllowed:()=>true,
  cacheStreamName:p=>prefix+'-stream-'+p,cachePrefetchName:p=>prefix+'-prefetch-'+p});
 vm.runInContext(clip(worker,'async function matchingOfflineCache(','self.addEventListener("install"')+
  ';this.download=scaricaPerContoMio',c);
 return {caches,log,entries,download:c.download};
}
test('background reuses shared saved audio, moves temporary audio, and never uses another profile',async()=>{
 const calls=[];
 const f=setup({
  brani:{[url(1)]:audio(11),[url(4)]:audio(44,{bytes:4096})},
  'stream-Diego':{[url(2)]:audio(22)},
  'brani-Ste':{[url(3)]:audio(33)}
 },async x=>{calls.push(x.url);return audio(55)});
 await f.download([1,2,3,4].map(url),prefix+'-brani-Diego',new AbortController().signal);
 assert.deepEqual(calls.sort(),[url(3),url(4)]);
 const saved=f.entries.get(prefix+'-brani-Diego');
 assert.equal(saved.has(url(1)),false);
 assert.equal(new Uint8Array(await saved.get(url(2)).arrayBuffer())[0],22);
 assert.equal(f.entries.get(prefix+'-stream-Diego').has(url(2)),false);
 assert.ok(f.log.findIndex(x=>x[0]==='put'&&x[2]===url(2))<f.log.findIndex(x=>x[0]==='delete'&&x[2]===url(2)));
 assert.equal(f.entries.get(prefix+'-brani-Ste').has(url(3)),true);
});
test('foreground refuses incomplete fallback and does not open other profile caches',async()=>{
 const f=setup({brani:{[url(1)]:audio(11),[url(2)]:audio(22,{bytes:4096}),[url(5)]:audio(55,{status:206})},
  'brani-Ste':{[url(3)]:audio(33)}});
 const c=vm.createContext({caches:f.caches});
 vm.runInContext(clip(app,'  async function _copiaAudioEsatta(','  async function _scaricaDaSolaSeServe(')+';this.has=_copiaAudioEsatta;',c);
 const valid=[prefix+'-brani-Diego',prefix+'-brani'];
 assert.equal(await c.has(url(1),valid,{checkBody:true}),true);
 for(const n of [2,3,5])assert.equal(await c.has(url(n),valid,{checkBody:true}),false);
 assert.equal(f.entries.has(prefix+'-brani-Diego'),false);
});
test('automatic stream/prefetch writes recheck after download; unowned prefetch is not promoted to Ste',()=>{
 assert.match(clip(app,'  async function fetchToCache(','  async function _controllaSpazioAvviso('),/alreadySaved && await alreadySaved\(\)[\s\S]+cache\.put/);
 assert.match(clip(worker,'async function cachedMusicResponse(','async function fetchShellWithDeadline('),/matchingOfflineCache\(event\.request\.url[\s\S]+if\(hit\)\{[^}]*return;\}[\s\S]+storeTemporaryStream/);
 assert.match(clip(worker,'async function migrateOfflineSongsAndCleanup(','self.addEventListener("activate"'),/key !== CACHE_PREFIX\+"-prefetch"/);
});
