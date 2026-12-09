"use strict";
const assert=require("node:assert/strict"),test=require("node:test");
const fs=require("node:fs"),vm=require("node:vm"),path=require("node:path");
const read=file=>fs.readFileSync(path.join(__dirname,"..",file),"utf8");
const baseline=read("sw.js");
const currentVersion=JSON.parse(read("versione.json")).versione;
const [major,minor]=currentVersion.split(".");
const nextVersion=major+"."+(Number(minor)+1);
const oldStamp=currentVersion.replace(".",""),newStamp=nextVersion.replace(".","");
const htmlCurrent=read("index.html");
const htmlNext=htmlCurrent.replaceAll("v="+oldStamp,"v="+newStamp);
const origin="https://musicbox.fixture",scope=origin+"/music-box/";
const appCurrent=/<script src="(app\.js\?[^"]+)"/.exec(htmlCurrent)?.[1].replaceAll("&amp;","&");
assert.ok(appCurrent?.includes("v="+oldStamp));
const appNext=appCurrent.replace("v="+oldStamp,"v="+newStamp);
function fixture({source=baseline,installed=true,networkHtml=htmlNext,scriptVersion=currentVersion,networkVersion=503}={}){
 const signals=new Map(),storage=new Map(),mutations=[],requests=[];
 const self={location:{origin},registration:{scope},navigator:{onLine:true},clients:{claim:async()=>{}},
  addEventListener:(type,fn)=>signals.set(type,fn)};
 const asURL=x=>typeof x==="string"?new URL(x,scope).href:x.url;
 const mediaName="spotifynonavraiimieisoldi-brani-Ste",offlineTrack=scope+"songs/track-1.mp3";
 storage.set(mediaName,new Map([[offlineTrack,new Response("synthetic manually saved audio")]]));
 let fetchedCode=scriptVersion;
 async function network(req){
  const u=new URL(asURL(req));requests.push(u.href);
  if(u.pathname===new URL("index.html",scope).pathname||u.pathname===new URL(scope).pathname)
   return new Response(networkHtml,{headers:{"Content-Type":"text/html"}});
  if(u.pathname.endsWith("/app.js"))return networkVersion===200?
   new Response('const APP_VERSION = "'+fetchedCode+'";') :
   new Response("temporarily unavailable",{status:networkVersion});
  if(u.searchParams.get("v")==="unvisited-offline-variant")
   return new Response("temporarily unavailable",{status:networkVersion});
  return new Response("fixture resource");
 }
 const caches={
  keys:async()=>[...storage.keys()],
  open:async name=>{
   if(!storage.has(name))storage.set(name,new Map());
   const rows=storage.get(name);
   return {
    add:async key=>{const response=await network(key);if(!response.ok)throw Error("unavailable");rows.set(asURL(key),response.clone());},
    match:async(req,opt={})=>{
     const u=asURL(req);
     if(!opt.ignoreSearch)return rows.get(u)?.clone();
     const path=new URL(u).pathname;
     return [...rows].find(([k])=>new URL(k).pathname===path)?.[1].clone();
    },
    put:async(k,val)=>{mutations.push([name,asURL(k)]);rows.set(asURL(k),val.clone());},
    delete:async req=>rows.delete(asURL(req)),keys:async()=>[...rows.keys()].map(x=>new Request(x))
   };
  },
  match:async(...args)=>{for(const n of storage.keys()){const r=await(await caches.open(n)).match(...args);if(r)return r;}},
  delete:async n=>storage.delete(n)
 };
 const globals={self,caches,URL,Request,Response,Headers,AbortController,DOMException,setTimeout,clearTimeout,console,fetch:network};
 const ctx=vm.createContext(globals);
 vm.runInContext(source+"\nglobalThis.testInfo={CACHE,OFFLINE_SHELL};",ctx);
 const {CACHE,OFFLINE_SHELL}=ctx.testInfo;
 if(installed){
  const rows=new Map(OFFLINE_SHELL.map(f=>[asURL(f),new Response("cached exact resource")]));
  rows.set(scope+"index.html",new Response(htmlCurrent));
  rows.set(scope,new Response(htmlCurrent));
  rows.set(scope+appCurrent,new Response('const APP_VERSION = "'+currentVersion+'";'));
  storage.set(CACHE,rows);
 }
 async function handle(request){
  let result,finished;
  signals.get("fetch")({request,respondWith:p=>{result=p},waitUntil:p=>{finished=p}});
  const r=await result;await finished;return {status:r.status,text:await r.text()};
 }
 return {requests,mutations,handle,
  navigate:()=>handle({url:scope+"index.html?forza=1",mode:"navigate",method:"GET",destination:"document"}),
  install:()=>{let p;signals.get("install")({waitUntil:x=>{p=x}});return p;},
  cachedEntry:async()=>await (await (await caches.open(CACHE)).match(scope+"index.html"))?.text(),
  savedAudio:async()=>await (await (await caches.open(mediaName)).match(offlineTrack))?.text()};
}
test("a current worker retains a coherent old shell while the next script returns 503",async()=>{
 const x=fixture();
 const unavailable=await x.handle(new Request(scope+appNext));
 assert.ok([503,504].includes(unavailable.status),"next script is unavailable and must never be replaced with current JS");
 const open=await x.navigate();
 assert.equal(open.status,200);
 assert.ok(open.text===htmlCurrent,"a working old release is better than next-release HTML with an unavailable script");
 assert.equal(await x.cachedEntry(),htmlCurrent);
 assert.deepEqual(x.mutations,[],"never poison the current app shell or write audio data");
 assert.equal((await x.handle(new Request(scope+appCurrent))).status,200);
 assert.equal(await x.savedAudio(),"synthetic manually saved audio");
});
test("a worker cannot install next-release HTML even if every fetch reports HTTP 200",async()=>{
 const x=fixture({installed:false,networkHtml:htmlNext,networkVersion:200,scriptVersion:currentVersion});
 await assert.rejects(x.install(),/shell offline|App offline/);
 assert.equal(await x.savedAudio(),"synthetic manually saved audio");
});
test("a worker cannot install when the current asset URL actually serves an old app binary",async()=>{
 const x=fixture({installed:false,networkHtml:htmlCurrent,networkVersion:200,scriptVersion:major+"."+(Number(minor)-1)});
 await assert.rejects(x.install(),/shell offline|App offline/);
});
test("a complete matching new worker installs and serves its own release",async()=>{
 const source=baseline.replaceAll("v="+oldStamp,"v="+newStamp).replace("-v"+oldStamp,"-v"+newStamp);
 const x=fixture({source,installed:false,networkHtml:htmlNext,networkVersion:200,scriptVersion:nextVersion});
 await x.install();
 const open=await x.navigate();
 assert.equal(open.status,200);
 assert.equal(open.text,htmlNext);
 assert.equal((await x.handle(new Request(scope+appNext))).status,200);
 assert.equal(await x.savedAudio(),"synthetic manually saved audio");
});
test("an online current release recovers when its shell cache was evicted",async()=>{
 const x=fixture({installed:false,networkHtml:htmlCurrent,networkVersion:200,scriptVersion:currentVersion});
 const open=await x.navigate();
 assert.ok(open.text===htmlCurrent,"a working current release can rebuild only its web shell after cache eviction");
 assert.equal((await x.handle(new Request(scope+appCurrent))).status,200);
 assert.equal(await x.savedAudio(),"synthetic manually saved audio");
});

test("an unversioned legacy CSS alias falls back to cached CSS on HTTP 503",async()=>{
 const x=fixture();
 const css=await x.handle(new Request(scope+"style.css?v=unvisited-offline-variant"));
 assert.equal(css.status,200);
 assert.equal(css.text,"cached exact resource");
});
test("a legacy alias still reports a real 404 instead of hiding it",async()=>{
 const x=fixture({networkVersion:404});
 const css=await x.handle(new Request(scope+"style.css?v=unvisited-offline-variant"));
 assert.equal(css.status,404);
});
