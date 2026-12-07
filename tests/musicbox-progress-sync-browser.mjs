import {createServer} from "node:http";
import {createRequire} from "node:module";
import {readFile} from "node:fs/promises";
import path from "node:path";
import {fileURLToPath} from "node:url";
import assert from "node:assert/strict";
import worker,{SyncQueue} from "../cloud/musicbox-sync/worker.mjs";
const {chromium}=createRequire(import.meta.url)("playwright");
const root=path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const source=await readFile(path.join(root,"app.js"),"utf8");
const profile="Ste",key="s".repeat(48),runner="r".repeat(48),id="7".repeat(40);
const publicOrigin="https://stefanovillaggio8-dot.github.io";
const env={PROFILE_TOKENS:JSON.stringify({Ste:key,Damiano:"d".repeat(48)}),RUNNER_TOKEN:runner};
const queues=new Map();
env.QUEUE={idFromName:x=>x,get(name){
 if(!queues.has(name)){
  const map=new Map();let tx=Promise.resolve();
  const instance=new SyncQueue({storage:{transaction(work){
   const run=tx.then(()=>work({get:async k=>structuredClone(map.get(k)),
    put:async(k,v)=>map.set(k,structuredClone(v)),delete:async k=>map.delete(k)}));
   tx=run.catch(()=>{});return run;
  }}});
  queues.set(name,{fetch:(url,init)=>instance.fetch(new Request(url,init))});
 }
 return queues.get(name);
}};
async function call(action,params={},token=key){
 const res=await worker.fetch(new Request("https://sync.example.test/v1",{method:"POST",
  headers:{origin:publicOrigin,authorization:"Bearer "+token},
  body:JSON.stringify({profile,action,...params})}),env);
 const data=await res.json();assert.equal(res.status,200,JSON.stringify(data));return data;
}
const entries=[
 {title:"Test alpha",artist:"Originale",file:"songs/track-987654321.mp3",profile},
 {title:"Test beta",artist:"Originale",file:"songs/track-987654322.mp3",profile},
 {title:"Test gamma",artist:"Originale",file:"songs/track-987654323.mp3",profile:"Damiano"}
];
const tid=i=>"b-track-"+(987654321+i);
const listed=new Set();
let planLists=0,failures=0,foreignHead=0,broken=false;
const types={".html":"text/html",".css":"text/css",".js":"application/javascript",".json":"application/json"};
const server=createServer(async(req,res)=>{
 try{
  const u=new URL(req.url,"http://127.0.0.1");
  if(u.pathname==="/v1"){
   let body="";for await(const chunk of req)body+=chunk;
   const args=JSON.parse(body);
   if(args.action==="plan-list"||args.action==="list"&&args.includePlans===true)planLists++;
   if(broken){failures++;res.writeHead(503,{"content-type":"application/json"}).end('{"ok":false}');return;}
   const out=await worker.fetch(new Request("https://sync.example.test/v1",{method:"POST",
     headers:{origin:publicOrigin,authorization:req.headers.authorization},body}),env);
   res.writeHead(out.status,{"content-type":"application/json"}).end(await out.text());return;
  }
  const rel=u.pathname==="/"?"index.html":u.pathname.replace(/^\//,""),f=path.resolve(root,rel);
  if(!f.startsWith(root+path.sep)){res.writeHead(404).end();return;}
  const bytes=rel==="app.js"?source.replace('const _pcSyncBase="https://musicbox-sync.stefanovillaggio8.workers.dev";','const _pcSyncBase=location.origin;'):await readFile(f);
  res.writeHead(200,{"content-type":types[path.extname(f)]||"application/octet-stream"}).end(bytes);
 }catch{res.writeHead(404).end();}
});
function catalog(){
 const rows=[...listed].map(i=>{const x=entries[i];return `\n{ title: "${x.title}", file: "${x.file}", artist: "${x.artist}", profile: "${x.profile}" },`;}).join("");
 return source.replace("const BUILTIN = [","const BUILTIN = ["+rows);
}
await new Promise(r=>server.listen(0,"127.0.0.1",r));
const origin="http://127.0.0.1:"+server.address().port, plist="pl-pc2-"+id;
const browsers=[];
try{
 const manifest={id,origin:"manual",title:"Test sync progressivo",total:3};
 await call("plan-create",manifest);
 await call("plan-write",{id,page:0,tracks:entries.map(x=>({title:x.title,artists:[x.artist],durationMs:8000}))});
 await call("plan-follow",{id,enabled:true});
 await call("batch-queue",{id,rights:true});
 const {job}=await call("claim",{manualBatchVersion:1},runner);
 const publish=async i=>{
  listed.add(i);
  await call("batch-result",{id,lease:job.lease,position:i+1,result:{state:"published",trackId:tid(i)}},runner);
 };
 const workers=await Promise.all([0,1].map(async i=>{
  const b=await chromium.launch({headless:true,...(process.env.MB_TEST_EDGE?{channel:"msedge"}:{})});browsers.push(b);
  const c=await b.newContext({serviceWorkers:"block",viewport:{width:i?390:1100,height:840}});
  await c.addInitScript(({key})=>{
   if(!localStorage.getItem("mb.pcSync.v1.Ste")){
    localStorage.setItem("mb.pcSync.v1.Ste",JSON.stringify(key));
    localStorage.setItem("mb.state",JSON.stringify({Ste:{playlists:[{id:"fixture-local",name:"Da conservare",tracks:["b-track-42"]}]} }));
   }
   const real=window.setInterval.bind(window);
   window.setInterval=(cb,ms,...a)=>real(cb,ms===65000?600:ms,...a);
  },{key});
  await c.route("**/*",route=>{
   const u=new URL(route.request().url());
   if(u.origin===origin)return route.continue();
   if(u.origin==="https://raw.githubusercontent.com"&&u.pathname.endsWith("/music-box/main/app.js"))
    return route.fulfill({status:200,body:catalog(),headers:{"content-type":"application/javascript","access-control-allow-origin":"*"}});
   if(u.origin==="https://raw.githubusercontent.com"&&route.request().method()==="HEAD"&&entries.some(x=>u.pathname.endsWith("/"+x.file))){
    if(u.pathname.endsWith("/"+entries[2].file))foreignHead++;
    return route.fulfill({status:200,headers:{"content-type":"audio/mpeg","content-length":"123","access-control-allow-origin":"*"}});
   }
   return route.abort();
  });
  const p=await c.newPage();await p.goto(origin+"/",{waitUntil:"domcontentloaded"});
  return {c,p};
 }));
 const observed=async (p,want)=>{
  await p.waitForFunction(({plist,want})=>{
   const p=JSON.parse(localStorage.getItem("mb.state")||"{}").Ste?.playlists||[];
   return p.some(x=>x.id==="fixture-local"&&x.name==="Da conservare"&&x.tracks.join(",")==="b-track-42")&&JSON.stringify(p.find(x=>x.id===plist)?.tracks)===JSON.stringify(want);
  },{plist,want},{timeout:20000});
 };
 const atLeast=async (counter,n)=>{
  const deadline=Date.now()+10000;
  while(counter()<n&&Date.now()<deadline)await new Promise(r=>setTimeout(r,100));
  assert.ok(counter()>=n,"expected background polls did not run");
 };
 await publish(1);
 await Promise.all(workers.map(({p})=>observed(p,[tid(1)])));
 // Cloud loses upstream while both apps are open; neither discards its playable subset.
 const before=planLists;broken=true;
 await publish(0);
 await Promise.all(workers.map(({p})=>p.waitForFunction(()=>navigator.onLine)));
 await atLeast(()=>planLists,before+2);
 assert.ok(failures>=2);
 await Promise.all(workers.map(({p})=>observed(p,[tid(1)])));
 // Device B loses its network; A recovers first.
 await workers[1].c.setOffline(true);
 await workers[1].p.waitForFunction(()=>navigator.onLine===false);
 broken=false;
 await observed(workers[0].p,[tid(0),tid(1)]);
 await observed(workers[1].p,[tid(1)]);
 await workers[1].c.setOffline(false);
 await observed(workers[1].p,[tid(0),tid(1)]);
 // A published row owned by another profile must not enter either playlist.
 await publish(2);
 const checks=planLists;
 await atLeast(()=>planLists,checks+2);
 await Promise.all(workers.map(({p})=>observed(p,[tid(0),tid(1)])));
 assert.equal(foreignHead,0);
 await workers[1].p.reload({waitUntil:"domcontentloaded"});
 await observed(workers[1].p,[tid(0),tid(1)]);
 console.log("PASS: two independent Chromium processes, real production code + isolated Worker logic: progressive ordering, HTTP 503, offline/online, foreign-profile filtering, reload and existing playlist preservation.");
}finally{
 await Promise.all(browsers.map(b=>b.close()));await new Promise(r=>server.close(r));
}
