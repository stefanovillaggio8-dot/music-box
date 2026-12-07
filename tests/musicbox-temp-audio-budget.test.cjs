"use strict";
const test=require("node:test"),assert=require("node:assert/strict"),fs=require("node:fs"),vm=require("node:vm");
const code=fs.readFileSync(require("node:path").join(__dirname,"..","sw.js"),"utf8");
const start=code.indexOf("const TEMP_AUDIO_LIMITS="),end=code.indexOf("async function scaricaPerContoMio",start);
const PREFIX="spotifynonavraiimieisoldi",name=x=>PREFIX+"-"+x;
const url=n=>"https://music.test/songs/track-"+n+".mp3";
const T=Date.now(),hour=60*60*1000,mb=1024*1024;
function response(size,stamp,headers={},status=200){
 return new Response(new Uint8Array(4096),{status,headers:{
  "Content-Type":"audio/mpeg",...(size===null?{}:{"Content-Length":String(size)}),
  ...(stamp===null?{}:{"X-Scaricato":String(stamp)}),...headers
 }});
}
function setup(spec={}) {
 const maps=new Map(Object.entries(spec).map(([label,rows])=>[name(label),new Map(rows)]));
 const opens=[],writes=[],removed=[],cancelled=[],backgroundOfflineJobs=new Map(),self={navigator:{onLine:true}};
 const caches={keys:async()=>[...maps.keys()],open:async k=>{
  opens.push(k);
  if(!maps.has(k))maps.set(k,new Map());
  const m=maps.get(k);
  return {keys:async()=>[...m.keys()].map(x=>new Request(x)),match:async q=>{
    const ref=m.get(q.url||q);
    if(!ref)return;
    const copy=ref.clone();
    return {status:copy.status,type:copy.type,headers:copy.headers,bodyUsed:false,
      body:{cancel:()=>{cancelled.push(q.url||q);return copy.body.cancel();}}};
   },
   delete:async q=>{removed.push([k,q.url]);return m.delete(q.url);},
   put:async(k,r)=>{const data=await r.arrayBuffer();writes.push(k.url);m.set(k.url,new Response(data,{status:r.status,headers:r.headers}));} };
 }};
 const ctx=vm.createContext({caches,self,backgroundOfflineJobs,Request,Response,Headers,
  cacheStreamName:p=>name("stream-"+p),cachePrefetchName:p=>name("prefetch-"+p),
  offlineDownloadAllowed:x=>x.startsWith("https://music.test/songs/")&&x.endsWith(".mp3")});
 vm.runInContext(code.slice(start,end)+";this.trim=trimTemporaryAudioProfile;this.put=storeTemporaryStream;",ctx);
 return {trim:ctx.trim,put:ctx.put,removed,writes,opens,maps,backgroundOfflineJobs,self,cancelled};
}
test("a profile stream cap drops the oldest verified temporary copy only; all durable and other-profile caches stay closed",async()=>{
 const x=setup({
  "stream-Diego":[[url(1),response(40*mb,T-2*hour)],[url(2),response(40*mb,T-hour)],[url(3),response(20*mb,T-1000)]],
  "stream-Ste":[[url(1),response(40*mb,T-200*hour)]],"brani-Diego":[[url(1),response(40*mb,T-200*hour)]],
  brani:[[url(5),response(40*mb,T-200*hour)]],prefetch:[[url(6),response(40*mb,T-200*hour)]]
 });
 const result=await x.trim("Diego","stream",{reserve:15*mb,now:T});
 assert.equal(result.room,true);
 assert.deepEqual(x.removed,[[name("stream-Diego"),url(1)]]);
 assert.deepEqual(x.cancelled,[url(1),url(2),url(3),url(1)]);
 assert.ok(x.opens.every(k=>k===name("stream-Diego")));
 assert.equal(x.maps.get(name("stream-Ste")).size,1);
 assert.equal(x.maps.get(name("brani-Diego")).size,1);
 assert.equal(x.maps.get(name("brani")).size,1);
 assert.equal(x.maps.get(name("prefetch")).size,1);
});
test("prefetch TTL protects active, unknown-age, invalid and unknown-sized entries",async()=>{
 const x=setup({"prefetch-Diego":[
  [url(1),response(8*mb,T-8*24*hour)],[url(2),response(8*mb,T-8*24*hour)],
  [url(3),response(8*mb,null)],[url(4),response(null,T-8*24*hour)],
  [url(5),response(8*mb,T-8*24*hour,{"Content-Range":"bytes 0-5/24"})]
 ]});
 const r=await x.trim("Diego","prefetch",{now:T,protect:url(2)});
 assert.equal(r.room,false);
 assert.deepEqual(x.removed,[[name("prefetch-Diego"),url(1)]]);
 for(const n of [2,3,4,5])assert.equal(x.maps.get(name("prefetch-Diego")).has(url(n)),true);
});
test("offline, background downloads and unknown profile never start deletion",async()=>{
 const x=setup({"prefetch-Diego":[[url(1),response(8*mb,T-8*24*hour)]]});
 x.self.navigator.onLine=false;await x.trim("Diego","prefetch",{now:T});
 x.self.navigator.onLine=true;x.backgroundOfflineJobs.set("other",{});await x.trim("Diego","prefetch",{now:T});
 x.backgroundOfflineJobs.clear();
 for(const user of ["",null,"../Diego"," Diego"]){await x.trim(user,"prefetch",{now:T});}
 assert.deepEqual(x.opens,[]);assert.deepEqual(x.removed,[]);
});
test("serialized cache writes cannot collectively exceed the optional budget",async()=>{
 const x=setup();
 const a=response(35*mb,null),b=response(35*mb,null),c=response(35*mb,null);
 await Promise.all([[url(1),a],[url(2),b],[url(3),c]].map(([u,r])=>x.put("Diego",u,r)));
 assert.deepEqual(x.writes,[url(1),url(2)]);
 assert.ok(x.maps.get(name("stream-Diego")).get(url(1)).headers.get("X-Scaricato"));
 assert.deepEqual(x.removed,[]);
});
test("forestall unbounded writes, keeping a partially scanned cache, unknown sizes and partial bodies intact",async()=>{
 const x=setup({"stream-Diego":Array.from({length:97},(_,i)=>[url(i+1),response(4096,null)])});
 await x.put("Diego",url(99),response(4096,null));
 await x.put("Diego",url(100),response(null,null));
 await x.put("Diego",url(101),response(4096,null,{},206));
 await x.put("Diego",url(102),response(4096,null,{"Content-Encoding":"gzip"}));
 assert.deepEqual(x.writes,[]);assert.deepEqual(x.removed,[]);
 assert.equal(x.maps.get(name("stream-Diego")).size,97);
});
test("activation never clears every profile prefetch cache, and maintenance is bound to the calling tab",()=>{
 const a=code.slice(code.indexOf('self.addEventListener("activate"'),code.indexOf("const CORE_EXT"));
 assert.doesNotMatch(a,/cachePrefetchName|prefetch-.*delete/);
 assert.match(code,/tipo==="TEMP_AUDIO_TIDY"&&event\.source\?\.id[\s\S]*?profileForEvent\(event\)\.then\(name=>maybeTrimTemporaryAudio\(name\)\)/);
});
test("bounded scans reach expired entries after 96 legacy rows, without treating a partial scan as budget",async()=>{
 const x=setup({"stream-Diego":[
  ...Array.from({length:96},(_,i)=>[url(i+1),response(4096,null)]),
  [url(97),response(35*mb,T-hour)],
  [url(98),response(35*mb,T-hour)],
  [url(99),response(35*mb,T-hour)],
  [url(100),response(8*mb,T-8*24*hour)]
 ],"brani-Diego":[[url(100),response(8*mb,T-8*24*hour)]]});
 assert.equal((await x.trim("Diego","stream",{now:T})).room,false);
 assert.equal(x.cancelled.length,96);assert.deepEqual(x.removed,[]);
 assert.equal((await x.trim("Diego","stream",{now:T})).room,false);
 assert.deepEqual(x.removed,[[name("stream-Diego"),url(100)]]);
 assert.ok(x.maps.get(name("stream-Diego")).has(url(97)));
 assert.ok(x.maps.get(name("brani-Diego")).has(url(100)));
 assert.ok(x.opens.every(k=>k===name("stream-Diego")));
});
