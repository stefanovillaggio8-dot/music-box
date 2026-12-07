import {test} from "node:test";
import assert from "node:assert/strict";
import worker,{SyncQueue,normalizeLink} from "../cloud/musicbox-sync/worker.mjs";
const ORIGIN="https://stefanovillaggio8-dot.github.io";
const env={PROFILE_TOKENS:JSON.stringify({Ste:"s".repeat(48),Damiano:"d".repeat(48),Test:"t".repeat(48)}),
  RUNNER_TOKEN:"r".repeat(48),AUTHORIZED_AUDIO_HOSTS:"media.example.com"};
const queues=new Map();
env.QUEUE={idFromName:x=>x,get(name){
  if(!queues.has(name)){
    const map=new Map();
    let tx=Promise.resolve();
    const instance=new SyncQueue({storage:{transaction(work){
      const run=tx.then(()=>work({get:async k=>structuredClone(map.get(k)),put:async(k,v)=>map.set(k,structuredClone(v)),delete:async k=>map.delete(k)}));
      tx=run.catch(()=>{});return run;
    }}});
    queues.set(name,{fetch:(url,init)=>instance.fetch(new Request(url,init))});
  }return queues.get(name);
}};
async function call(action,profile,token,extra={}){
  const res=await worker.fetch(new Request("https://example.test/v1",{method:"POST",
    headers:{origin:ORIGIN,authorization:"Bearer "+token},body:JSON.stringify({profile,action,...extra})
  }),env);
  return [res.status,await res.json()];
}
test("Spotify normalization is metadata only and untrusted audio is rejected",()=>{
  assert.equal(normalizeLink("https://open.spotify.com/playlist/76psMBJ2hckeIVMvENeXez?si=test").kind,"spotify-playlist");
  assert.equal(normalizeLink("https://open.spotify.com/intl-it/playlist/76psMBJ2hckeIVMvENeXez?si=test").url,
    "https://open.spotify.com/playlist/76psMBJ2hckeIVMvENeXez");
  for(const u of ["http://media.example.com/a.mp3","https://user@media.example.com/a.mp3",
    "https://127.0.0.1/a.mp3","https://media.example.com.evil/a.mp3","https://media.example.com/x.php"])
    assert.equal(normalizeLink(u,["media.example.com"]),null);
});
test("Spotify preview requires the profile key and validates provider before fetching",async()=>{
  const link="https://open.spotify.com/playlist/76psMBJ2hckeIVMvENeXez";
  assert.equal((await call("spotify-preview","Ste","r".repeat(48),{link}))[0],401);
  assert.equal((await call("spotify-preview","Damiano","s".repeat(48),{link}))[0],401);
  assert.equal((await call("spotify-preview","Ste","s".repeat(48),{link:"https://open.spotify.com.bad.test/playlist/76psMBJ2hckeIVMvENeXez"}))[0],400);
  const fetch=globalThis.fetch;
  try{
    const calls=[];
    globalThis.fetch=async (url,init)=>{
      const target=new URL(url);calls.push(target);
      assert.equal(init.redirect,"error");
      assert(!init.headers.authorization);
      return Response.json({title:"Anteprima",provider_name:"Spotify",html:"<iframe>not to be returned</iframe>"});
    };
    const [status,data]=await call("spotify-preview","Ste","s".repeat(48),{link:link+"?si=discard"});
    assert.equal(status,200);
    assert.equal(calls.length,1);
    assert.equal(calls[0].origin+calls[0].pathname,"https://open.spotify.com/oembed");
    assert.equal(calls[0].searchParams.get("url"),link);
    assert.equal(data.preview.title,"Anteprima");
    assert.equal(data.preview.complete,false);
    assert.equal(data.preview.total,null);
    assert.equal(data.preview.html,undefined);
    assert.equal(queues.has("Ste"),false);
  }finally{globalThis.fetch=fetch;}
});
test("queue persists with PC offline, dedupes concurrent inserts and isolates profiles",async()=>{
  const args={rights:true,link:"https://media.example.com/a.mp3"};
  assert.equal((await call("enqueue","Ste","s".repeat(48),{...args,rights:false}))[0],400);
  const a=await Promise.all([call("enqueue","Ste","s".repeat(48),args),call("enqueue","Ste","s".repeat(48),args)]);
  assert.equal(a[0][1].id,a[1][1].id);
  const [,q]=await call("list","Ste","s".repeat(48));
  assert.equal(q.runner,"offline");assert.equal(q.items.length,1);assert(!("link" in q.items[0]));
  assert.equal((await call("list","Damiano","s".repeat(48)))[0],401);
  assert.equal((await call("claim","Ste","s".repeat(48)))[0],401);
  const [,other]=await call("list","Damiano","d".repeat(48));
  assert.deepEqual(other.items,[]);
});
test("only one runner owns the job; after interrupted lease a new runner resumes",async()=>{
  const runner="r".repeat(48),profile="Damiano",key="d".repeat(48);
  const now=Date.now(),original=Date.now;
  try{
    Date.now=()=>now;
    const [,en]=await call("enqueue",profile,key,{rights:true,link:"https://media.example.com/b.wav"});
    const claims=await Promise.all([call("claim",profile,runner),call("claim",profile,runner)]);
    const jobs=claims.map(x=>x[1].job).filter(Boolean);assert.equal(jobs.length,1);
    const old=jobs[0];assert.equal(old.id,en.id);
    assert.equal((await call("finish",profile,runner,{id:en.id,lease:"wrong",ok:true}))[0],409);
    Date.now=()=>now+190000;
    const [,x]=await call("claim",profile,runner);assert.notEqual(x.job.lease,old.lease);
    assert.equal((await call("finish",profile,runner,{id:en.id,lease:old.lease,ok:true}))[0],409);
    await call("finish",profile,runner,{id:en.id,lease:x.job.lease,paused:true});
    const [,state]=await call("list",profile,key);assert.equal(state.runner,"gaming");
    const [,r]=await call("claim",profile,runner);
    assert.equal(r.job.attempts,2);
    await call("finish",profile,runner,{id:en.id,lease:r.job.lease,paused:true,storage:true});
    assert.equal((await call("list",profile,key))[1].runner,"storage");
    await call("heartbeat",profile,runner,{storage:true});
    assert.equal((await call("list",profile,key))[1].runner,"storage");
    const [,recovered]=await call("claim",profile,runner);
    assert.equal(recovered.job.attempts,2);
    await call("finish",profile,runner,{id:en.id,lease:recovered.job.lease,ok:true});
    assert.equal((await call("list",profile,key))[1].items[0].state,"completed");
  }finally{Date.now=original;}
});
test("Spotify plans resume chunks without losing order and authorized audio attaches only to own plan",async()=>{
 const id="c".repeat(40),p="Ste",k="s".repeat(48);
 const begin={id,link:"https://open.spotify.com/playlist/76psMBJ2hckeIVMvENeXez",title:"Piano",total:7};
 const track={title:"Prova",artists:["Originale"],durationMs:120000,cover:"https://i.scdn.co/image/res"};
 assert.equal((await call("plan-create",p,k,begin))[0],200);
 assert.equal((await call("plan-write",p,k,{id,page:1,tracks:[track]}))[0],409);
 const first=Array(6).fill(track);
 await call("plan-write",p,k,{id,page:0,tracks:first});
 assert.equal((await call("plan-create",p,k,begin))[1].plan.received,6);
 assert.equal((await call("plan-write",p,k,{id,page:0,tracks:first}))[1].plan.received,6);
 assert.equal((await call("plan-read","Damiano","d".repeat(48),{id,page:0}))[0],404);
 assert.equal((await call("plan-write",p,k,{id,page:1,tracks:[track]}))[1].plan.state,"ready");
 const [,page]=await call("plan-read",p,k,{id,page:1});
 assert.equal(page.tracks[0].position,7);
 const [,added]=await call("enqueue",p,k,{link:"https://media.example.com/mapped.mp3",rights:true,planId:id,position:7});
 assert(added.ok);
 const [,list]=await call("list",p,k);
 assert.equal(list.items.find(x=>x.id===added.id).metadata.durationMs,120000);
 assert.equal((await call("enqueue",p,k,{link:"https://youtube.com/watch?v=example",rights:true,planId:id,position:7}))[0],400);
 assert.equal((await call("batch-queue",p,k,{id,rights:true}))[0],404);
 assert.equal((await call("plan-follow",p,k,{id,enabled:true}))[0],409);
 assert.equal((await call("plan-results",p,k,{id,page:0}))[0],409);
 assert.equal((await call("plan-create",p,k,{id,origin:"manual",total:7}))[0],409);
});

test("user Spotify export without a link preserves order, duplicates and gaps but cannot be sent to a runner",async()=>{
 const id="a".repeat(40),p="Ste",k="s".repeat(48),other="d".repeat(48),runner="r".repeat(48);
 const row={title:"Una voce",artists:["Due","Tre"],id:"a".repeat(22),durationMs:0};
 const init={id,origin:"spotify-export",title:"Playlist esportata",total:3};
 assert.equal((await call("plan-create",p,k,{...init,link:"https://open.spotify.com/track/"+"a".repeat(22)}))[0],400);
 assert.equal((await call("plan-create",p,k,{...init,link:"https://example.test/playlist"}))[0],400);
 assert.equal((await call("plan-create",p,k,init))[1].plan.origin,"spotify-export");
 assert.equal((await call("plan-write",p,k,{id,page:0,tracks:[row,{unavailable:true},row]}))[0],200);
 const [,page]=await call("plan-read",p,k,{id,page:0});
 assert.equal(page.plan.state,"ready");
 assert.equal(page.plan.link,undefined);
 assert.deepEqual(page.tracks.map(({position,title,unavailable,durationMs})=>[position,title,unavailable,durationMs]),
  [[1,"Una voce",undefined,0],[2,undefined,true,undefined],[3,"Una voce",undefined,0]]);
 assert.equal((await call("plan-read","Damiano",other,{id,page:0}))[0],404);
 assert.equal((await call("plan-read",p,runner,{id,page:0}))[0],401);
 assert.equal((await call("plan-create",p,k,{...init,origin:"manual"}))[0],409);
 assert.equal((await call("plan-create",p,k,init))[1].plan.received,3);
 assert.equal((await call("batch-queue",p,k,{id,rights:true}))[0],404);
 assert.equal((await call("enqueue",p,k,{planId:id,position:1,link:"https://media.example.com/export.mp3",rights:true}))[0],400);
 assert.equal((await call("plan-remove",p,k,{id}))[0],200);
});

test("independent batches need explicit rights and preserve ordered receipts across a lease loss",async()=>{
 const id="e".repeat(40),p="Test",key="t".repeat(48),runner="r".repeat(48),other="d".repeat(48);
 const track={title:"Titolo",artists:["Artista"],durationMs:8000,cover:"https://i.scdn.co/image/res",id:"a".repeat(22)};
 const init={id,origin:"manual",title:"Indipendente",total:7};
 assert.equal((await call("plan-create",p,key,{...init,link:"https://open.spotify.com/playlist/"+"a".repeat(22)}))[0],400);
 assert.equal((await call("plan-create",p,key,init))[0],200);
 assert.equal((await call("plan-list",p,key))[1].plans.find(row=>row.id===id).follow,false);
 assert.equal((await call("plan-follow",p,key,{id,enabled:true}))[0],409);
 assert.equal((await call("batch-queue",p,key,{id,rights:true}))[0],404);
 assert.equal((await call("plan-write",p,key,{id,page:0,tracks:Array(6).fill({...track,durationMs:0})}))[0],400);
 assert.equal((await call("plan-write",p,key,{id,page:0,tracks:Array(6).fill(track)}))[0],200);
 assert.equal((await call("plan-write",p,key,{id,page:1,tracks:[{...track,title:"Ultima"}]}))[0],200);
 assert.equal((await call("plan-follow",p,key,{id,enabled:"true"}))[0],400);
 assert.equal((await call("plan-follow",p,runner,{id,enabled:true}))[0],401);
 assert.equal((await call("plan-follow","Damiano",key,{id,enabled:true}))[0],401);
 assert.equal((await call("plan-follow","Damiano",other,{id,enabled:true}))[0],404);
 assert.equal((await call("plan-follow",p,key,{id,enabled:true}))[1].plan.follow,true);
 assert.equal((await call("plan-list",p,key))[1].plans.find(row=>row.id===id).follow,true);
 assert.equal((await call("plan-list","Damiano",other))[1].plans.some(row=>row.id===id),false);
 assert.equal((await call("plan-results","Damiano",other,{id,page:0}))[0],404);
 assert.equal((await call("plan-results",p,runner,{id,page:0}))[0],401);
 assert.equal((await call("plan-results",p,key,{id,page:1}))[0],400);
 assert.deepEqual((await call("plan-results",p,key,{id,page:0}))[1],{ok:true,rows:[],next:null});
 assert.equal((await call("batch-queue",p,key,{id}))[0],400);
 assert.equal((await call("batch-queue","Damiano",other,{id,rights:true}))[0],404);
 const queued=await Promise.all([call("batch-queue",p,key,{id,rights:true}),call("batch-queue",p,key,{id,rights:true})]);
 assert.deepEqual(queued.map(x=>x[1].id),[id,id]);
 const [,listed]=await call("list",p,key);
 assert.equal(listed.items.length,1);assert.equal(listed.items[0].kind,"manual-batch");
 const now=Date.now(),original=Date.now;
 try{
   Date.now=()=>now;
   assert.equal((await call("claim",p,runner))[1].job,null);
   const [,claim]=await call("claim",p,runner,{manualBatchVersion:1});
   assert.equal(claim.job.phase,"discovery");
   const ref={id,lease:claim.job.lease};
   assert.equal((await call("batch-read",p,key,{...ref,page:0}))[0],401);
   const [,page]=await call("batch-read",p,runner,{...ref,page:0});
   assert.equal(page.next,1);assert.deepEqual(page.results,Array(6).fill(null));
   assert.equal(page.tracks[0].origin,"manual");
   assert(!("cover" in page.tracks[0]));assert(!("id" in page.tracks[0]));
   assert.equal((await call("plan-remove",p,key,{id}))[0],409);
   assert.equal((await call("finish",p,runner,{...ref,ok:true}))[0],409);
   const receipt={...ref,position:1,result:{state:"published",trackId:"b-track-42"}};
   assert.equal((await call("batch-result",p,key,receipt))[0],401);
   assert.equal((await call("batch-result",p,runner,{...receipt,position:8}))[0],400);
   assert.equal((await call("batch-result",p,runner,{...receipt,result:{state:"published",trackId:""}}))[0],400);
   assert.equal((await call("batch-result",p,runner,receipt))[1].plan.published,1);
   assert.deepEqual((await call("plan-results",p,key,{id,page:0}))[1],
     {ok:true,rows:[{position:1,trackId:"b-track-42"}],next:null});
   assert.equal((await call("batch-result",p,runner,receipt))[1].plan.published,1);
   assert.equal((await call("batch-result",p,runner,{...receipt,result:{state:"review"}}))[0],409);
   Date.now=()=>now+190000;
   const [,next]=await call("claim",p,runner,{manualBatchVersion:1});
   assert.notEqual(next.job.lease,ref.lease);
   assert.equal((await call("batch-result",p,runner,receipt))[0],409);
   const resumed={id,lease:next.job.lease};
   assert.deepEqual((await call("batch-read",p,runner,{...resumed,page:0}))[1].results[0],
     {state:"published",trackId:"b-track-42",detail:""});
   const attribution={license:"CC-BY-4.0",licenseUrl:"https://creativecommons.org/licenses/by/4.0/",
     sourceUrl:"https://commons.wikimedia.org/wiki/File:Source.ogg",credit:"Alberto; Wikimedia Commons",changes:"Converted to MP3"};
   const licensed={...resumed,position:2,result:{state:"published",trackId:"b-track-43",attribution}};
   for(const changed of [{license:"CC-BY-ND-4.0"},{licenseUrl:"http://creativecommons.org/licenses/by/4.0/"},
     {sourceUrl:"https://commons.wikimedia.org.invalid/wiki/File:Source.ogg"},{credit:" "},
     {sourceUrl:"https://commons.wikimedia.org/wiki/File:Source.ogg?redirect=1"},{changes:""},{credit:"<b>Malformed</b>"}]){
     assert.equal((await call("batch-result",p,runner,{...licensed,result:{...licensed.result,attribution:{...attribution,...changed}}}))[0],400);
   }
   assert.equal((await call("batch-result",p,runner,licensed))[1].plan.published,2);
   assert.equal((await call("batch-result",p,runner,licensed))[1].plan.published,2);
   assert.equal((await call("batch-result",p,runner,{...licensed,result:{...licensed.result,attribution:{...attribution,credit:"Una diversa attribuzione"}}}))[0],409);
   assert.deepEqual((await call("plan-read",p,key,{id,page:0}))[1].results[1].attribution,attribution);
   for(let position=3;position<=7;position++){
     assert.equal((await call("batch-result",p,runner,{...resumed,position,result:{state:"review",detail:"Manca la fonte",
       ...(position===3?{reason:"source"}:{})}}))[0],200);
   }
   assert.equal((await call("finish",p,runner,{...resumed,ok:true}))[0],200);
   const [,last]=await call("plan-read",p,key,{id,page:1});
   assert.equal(last.tracks[0].title,"Ultima");
   assert.equal(last.results[0].state,"review");
   assert.equal(last.plan.published,2);assert.equal(last.plan.review,5);
   assert.equal(last.plan.follow,true);
   assert.equal((await call("plan-follow",p,key,{id,enabled:false}))[1].plan.follow,false);
   assert.equal((await call("plan-list",p,key))[1].plans.find(row=>row.id===id).follow,false);
   assert.deepEqual((await call("plan-read",p,key,{id,page:0}))[1].results[1].attribution,attribution);
   assert.equal((await call("batch-queue",p,key,{id,rights:true}))[1].state,"completed");
   assert.equal((await call("batch-retry-source",p,key,{id,position:1}))[0],409);
   assert.equal((await call("batch-retry-source",p,key,{id,position:4}))[0],409);
   assert.equal((await call("batch-retry-source",p,key,{id,position:3}))[1].plan.review,4);
   const [,after]=await call("plan-read",p,key,{id,page:0});
   assert.equal(after.results[0].trackId,"b-track-42");
   assert.equal(after.results[2],null);
   assert.equal((await call("cancel",p,key,{id}))[0],200);
   assert.equal((await call("plan-remove",p,key,{id}))[0],200);
   assert.equal((await call("plan-read",p,key,{id,page:0}))[0],404);
 }finally{Date.now=original;}
});

test("merged result windows preserve duplicate IDs and positions across sparse 72-track boundaries",async()=>{
 const p="Test",key="t".repeat(48),runner="r".repeat(48),id="f".repeat(40);
 const track={title:"Originale",artists:["Artista"],durationMs:1000};
 assert.equal((await call("plan-create",p,key,{id,origin:"manual",total:73}))[0],200);
 for(let page=0;page<=12;page++)
   assert.equal((await call("plan-write",p,key,{id,page,tracks:Array(page===12?1:6).fill(track)}))[0],200);
 assert.equal((await call("batch-queue",p,key,{id,rights:true}))[0],200);
 const [,claim]=await call("claim",p,runner,{manualBatchVersion:1});
 for(const position of [73,72,1])
   assert.equal((await call("batch-result",p,runner,{id,position,lease:claim.job.lease,
     result:{state:"published",trackId:"b-track-42"}}))[0],200);
 assert.equal((await call("batch-result",p,runner,{id,position:30,lease:claim.job.lease,
   result:{state:"review",reason:"source",detail:"Non presente"}}))[0],200);
 assert.deepEqual((await call("plan-results",p,key,{id,page:0}))[1],{
   ok:true,rows:[{position:1,trackId:"b-track-42"},{position:72,trackId:"b-track-42"}],next:1});
 assert.deepEqual((await call("plan-results",p,key,{id,page:1}))[1],{
   ok:true,rows:[{position:73,trackId:"b-track-42"}],next:null});
 assert.equal((await call("plan-results",p,key,{id,page:2}))[0],400);
 assert.equal((await call("plan-results","Damiano","d".repeat(48),{id,page:1}))[0],404);
});
