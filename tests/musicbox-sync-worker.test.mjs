import {test} from "node:test";
import assert from "node:assert/strict";
import worker,{SyncQueue,normalizeLink} from "../cloud/musicbox-sync/worker.mjs";
const ORIGIN="https://stefanovillaggio8-dot.github.io";
const env={PROFILE_TOKENS:JSON.stringify({Ste:"s".repeat(48),Damiano:"d".repeat(48),Test:"t".repeat(48),EmbedFixture:"e".repeat(48),EmbedOther:"o".repeat(48)}),
  RUNNER_TOKEN:"r".repeat(48),AUTHORIZED_AUDIO_HOSTS:"media.example.com"};
const queues=new Map(), doReads=[];
env.QUEUE={idFromName:x=>x,get(name){
  if(!queues.has(name)){
    const map=new Map();
    let tx=Promise.resolve();
    const instance=new SyncQueue({storage:{transaction(work){
      const run=tx.then(()=>work({get:async k=>structuredClone(map.get(k)),put:async(k,v)=>map.set(k,structuredClone(v)),delete:async k=>map.delete(k)}));
      tx=run.catch(()=>{});return run;
    }}});
    queues.set(name,{fetch:(url,init)=>{doReads.push([name,JSON.parse(init.body).action]);return instance.fetch(new Request(url,init));}});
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
      assert.equal(init.redirect,"manual");
      assert(!init.headers.authorization);
      if(target.pathname.includes("/embed/playlist/"))return new Response("",{status:404});
      return Response.json({title:"Anteprima",provider_name:"Spotify",html:"<iframe>not to be returned</iframe>"});
    };
    const [status,data]=await call("spotify-preview","Ste","s".repeat(48),{link:link+"?si=discard"});
    assert.equal(status,200);
    assert.equal(calls.length,2);
    assert.equal(calls[0].href,link.replace("/playlist/","/embed/playlist/"));
    assert.equal(calls[1].origin+calls[1].pathname,"https://open.spotify.com/oembed");
    assert.equal(calls[1].searchParams.get("url"),link);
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

test("Web Push is off without valid secrets; endpoints cannot redirect or select arbitrary hosts", async () => {
  const {pushConfig,pushEndpoint}=await import("../cloud/musicbox-sync/push.mjs");
  const shared="a".repeat(36), apple="https://web.push.apple.com/"+shared;
  assert.equal(pushEndpoint(apple)?.href,apple);
  assert(pushEndpoint("https://fcm.googleapis.com/fcm/send/foo:"+shared));
  for (const endpoint of [
    "https://127.0.0.1/"+shared, "http://web.push.apple.com/"+shared,
    "https://web.push.apple.com.evil.example/"+shared,"https://web.push.apple.com@evil.example/"+shared,
    apple+"?redirect=https://localhost",apple+"#private",apple+"/path",
    "https://web.push.apple.com:444/"+shared,"https://web.push.apple.com/%2f"+shared
  ]) assert.equal(pushEndpoint(endpoint),null,endpoint);
  assert.equal(await pushConfig({MUSICBOX_PUSH_ENABLED:"true"}),null);
  assert.deepEqual(await call("push-status","Test","t".repeat(48)),[200,{ok:true,enabled:false,publicKey:""}]);
  assert.equal((await call("push-subscribe","Test","t".repeat(48)))[0],503);
  assert.equal((await call("push-test","Test","t".repeat(48),{endpoint:apple}))[0],503);
  assert.equal((await call("push-unsubscribe","Test","t".repeat(48),{endpoint:apple}))[0],200);
});
test("Web Push encrypts and signs a privacy-safe payload verifiable with independent Node crypto", async () => {
  const {createECDH,hkdfSync,createDecipheriv,createPublicKey,verify}=await import("node:crypto");
  const {pushConfig,sendPush,readPushSubscription}=await import("../cloud/musicbox-sync/push.mjs");
  const signing=await crypto.subtle.generateKey({name:"ECDSA",namedCurve:"P-256"},true,["sign","verify"]);
  const privateJwk=await crypto.subtle.exportKey("jwk",signing.privateKey);
  const config=await pushConfig({MUSICBOX_PUSH_ENABLED:"true",PUSH_VAPID_SUBJECT:"mailto:dev@example.org",
    PUSH_VAPID_PRIVATE_JWK:JSON.stringify(privateJwk)});
  const client=createECDH("prime256v1"), clientPublic=client.generateKeys(), auth=Buffer.alloc(16,87);
  const endpoint="https://web.push.apple.com/"+"x".repeat(40);
  const sub={endpoint,keys:{auth:auth.toString("base64url"),p256dh:clientPublic.toString("base64url")}};
  assert.deepEqual(await readPushSubscription(sub),sub);
  assert.equal(await readPushSubscription({...sub,keys:{...sub.keys,p256dh:Buffer.alloc(65,4).toString("base64url")}}),null);
  const status=await sendPush(sub,"ready",config,{fetcher:async(url,request)=>{
    assert.equal(url,endpoint);
    assert.equal(request.redirect,"error");
    assert.equal(request.headers["Content-Encoding"],"aes128gcm");
    const [,jwt,pub]=/^vapid t=(\S+), k=(\S+)$/.exec(request.headers.Authorization);
    assert.equal(pub,config.publicKey);
    const [header,data,sig]=jwt.split(".");
    const {aud,sub,exp}=JSON.parse(Buffer.from(data,"base64url"));
    assert.equal(aud,"https://web.push.apple.com");assert.equal(sub,"mailto:dev@example.org");
    assert(exp>Math.floor(Date.now()/1000));
    const key=createPublicKey({format:"jwk",key:{kty:"EC",crv:"P-256",x:privateJwk.x,y:privateJwk.y}});
    assert(verify("sha256",Buffer.from(header+"."+data),{key,dsaEncoding:"ieee-p1363"},Buffer.from(sig,"base64url")));
    const body=Buffer.from(request.body);
    assert.equal(body.readUInt32BE(16),4096);assert.equal(body[20],65);
    const salt=body.subarray(0,16), server=body.subarray(21,86), common=client.computeSecret(server);
    const ikm=hkdfSync("sha256",common,auth,Buffer.concat([Buffer.from("WebPush: info\0"),clientPublic,server]),32);
    const cek=hkdfSync("sha256",ikm,salt,"Content-Encoding: aes128gcm\0",16);
    const nonce=hkdfSync("sha256",ikm,salt,"Content-Encoding: nonce\0",12);
    const cipher=createDecipheriv("aes-128-gcm",cek,nonce);
    cipher.setAuthTag(body.subarray(-16));
    const plain=Buffer.concat([cipher.update(body.subarray(86,-16)),cipher.final()]);
    assert.equal(plain.at(-1),2);
    assert.deepEqual(JSON.parse(plain.subarray(0,-1).toString()),{v:1,kind:"ready"});
    return new Response(null,{status:201});
  }});
  assert.equal(status,201);
});
test("Web Push subscribes per profile, sends only after trusted final result and prunes expired endpoints", async () => {
  const signing=await crypto.subtle.generateKey({name:"ECDSA",namedCurve:"P-256"},true,["sign","verify"]);
  const temporaryEnv={...env, MUSICBOX_PUSH_ENABLED:"true",PUSH_VAPID_SUBJECT:"mailto:dev@example.org",
    PUSH_VAPID_PRIVATE_JWK:JSON.stringify(await crypto.subtle.exportKey("jwk",signing.privateKey))};
  const users=new Map(), background=[];
  temporaryEnv.QUEUE={idFromName:x=>x,get(name){
    if(!users.has(name)){
      const map=new Map();
      const queue=new SyncQueue({waitUntil(p){background.push(p);},storage:{transaction(fn){
        return fn({get:async k=>structuredClone(map.get(k)),put:async(k,v)=>map.set(k,structuredClone(v))});
      }}},temporaryEnv);
      users.set(name,{map,fetch:(url,init)=>queue.fetch(new Request(url,init))});
    }
    return users.get(name);
  }};
  const request=async (action,profile,token,extra={})=>{
    const res=await worker.fetch(new Request("https://example.test/v1",{method:"POST",
      headers:{authorization:"Bearer "+token},body:JSON.stringify({profile,action,...extra})}),temporaryEnv);
    return [res.status,await res.json()];
  };
  const b64=bytes=>Buffer.from(bytes).toString("base64url");
  const client=await crypto.subtle.generateKey({name:"ECDH",namedCurve:"P-256"},true,["deriveBits"]);
  const sub={endpoint:"https://web.push.apple.com/"+"x".repeat(40),
    keys:{p256dh:b64(await crypto.subtle.exportKey("raw",client.publicKey)),auth:b64(crypto.getRandomValues(new Uint8Array(16)))}};
  const s="s".repeat(48),d="d".repeat(48),r="r".repeat(48);
  assert.equal((await request("push-subscribe","Damiano",s,{subscription:sub}))[0],401);
  assert.equal((await request("push-subscribe","Ste",s,{subscription:sub}))[0],200);
  assert.equal((await request("push-subscribe","Ste",s,{subscription:sub}))[0],200);
  const sibling={...sub,endpoint:"https://web.push.apple.com/"+"y".repeat(40)};
  assert.equal((await request("push-subscribe","Ste",s,{subscription:sibling}))[0],200);
  const original=globalThis.fetch, calls=[], realNow=Date.now;
  try {
    let now=Date.now(), providerStatus=201;
    Date.now=()=>now;
    globalThis.fetch=async (url,init)=>{
      calls.push(url);assert.equal(init.redirect,"error");
      assert.equal(init.headers.Topic,"musicbox-test");
      assert.equal(init.headers["Content-Encoding"],"aes128gcm");
      return new Response(null,{status:providerStatus});
    };
    assert.equal((await request("push-test","Damiano",s,{endpoint:sub.endpoint}))[0],401);
    assert.equal((await request("push-test","Ste",r,{endpoint:sub.endpoint}))[0],401);
    assert.equal((await request("push-test","Damiano",d,{endpoint:sub.endpoint}))[0],404);
    assert.equal((await request("push-test","Ste",s,{endpoint:sub.endpoint+"z"}))[0],404);
    assert.equal((await request("push-test","Ste",s,{endpoint:"https://127.0.0.1/"+"x".repeat(40)}))[0],400);
    assert.deepEqual(calls,[]);
    assert.deepEqual(await request("push-test","Ste",s,{endpoint:sub.endpoint,data:{profile:"private"},kind:"ready"}),
      [200,{ok:true,accepted:true}]);
    assert.deepEqual(calls,[sub.endpoint]);
    assert.equal((await request("push-test","Ste",s,{endpoint:sibling.endpoint}))[0],429);
    assert.equal((await request("push-unsubscribe","Ste",s,{endpoint:sub.endpoint}))[0],200);
    assert.equal((await request("push-subscribe","Ste",s,{subscription:sub}))[0],200);
    assert.equal((await request("push-test","Ste",s,{endpoint:sub.endpoint}))[0],429);
    now+=60001;providerStatus=500;
    assert.equal((await request("push-test","Ste",s,{endpoint:sub.endpoint}))[0],502);
    assert.equal((await request("push-test","Ste",s,{endpoint:sub.endpoint}))[0],429);
    now+=60001;providerStatus=410;
    assert.equal((await request("push-test","Ste",s,{endpoint:sibling.endpoint}))[0],404);
    assert.equal((await request("push-test","Ste",s,{endpoint:sibling.endpoint}))[0],404);
    assert.deepEqual(calls,[sub.endpoint,sub.endpoint,sibling.endpoint]);
    assert.equal(background.length,0);
    calls.length=0;
  }finally{globalThis.fetch=original;Date.now=realNow;}
  try{
    globalThis.fetch=async (url,init)=>{calls.push(url);assert.equal(init.redirect,"error");return new Response(null,{status:410});};
    const run=async (profile,key)=>{
      const [,en]=await request("enqueue",profile,key,{rights:true,link:"https://media.example.com/test.mp3"});
      const [,lease]=await request("claim",profile,r);
      assert.equal((await request("finish",profile,key,{id:en.id,lease:lease.job.lease,ok:true}))[0],401);
      assert.equal((await request("finish",profile,r,{id:en.id,lease:"wrong",ok:true}))[0],409);
      const [status,data]=await request("finish",profile,r,{id:en.id,lease:lease.job.lease,ok:true});
      assert.equal(status,200);assert.deepEqual(data,{ok:true,id:en.id});
    };
    await run("Damiano",d);assert.equal(background.length,0);
    await run("Ste",s);assert.equal(background.length,1);
    await Promise.all(background);
    assert.deepEqual(calls,[sub.endpoint]);
    assert.deepEqual(users.get("Ste").map.get("push:v1").subscriptions,[]);

    // Delay the provider while the iPhone explicitly renews its registration.
    // Even when the browser reuses the same URL and crypto keys, a stale
    // provider reply must not silently disable the newly renewed notices.
    assert.equal((await request("push-subscribe","Ste",s,{subscription:sub}))[0],200);
    const registration=()=>users.get("Ste").map.get("push:v1").subscriptions[0]?.generation;
    const before=registration();
    const now=Date.now();
    Date.now=()=>now+90001;
    let entered,release;
    const started=new Promise(resolve=>{entered=resolve;}), gate=new Promise(resolve=>{release=resolve;});
    globalThis.fetch=async (url,init)=>{
      assert.equal(url,sub.endpoint);
      assert.equal(init.headers.Topic,"musicbox-completed");
      entered();
      await gate;
      return new Response(null,{status:410});
    };
    try{
      const [,en]=await request("enqueue","Ste",s,{rights:true,link:"https://media.example.com/one-more.mp3"});
      const [,lease]=await request("claim","Ste",r);
      assert.equal((await request("finish","Ste",r,{id:en.id,lease:lease.job.lease,ok:true}))[0],200);
      await started;
      assert.equal((await request("push-subscribe","Ste",s,{subscription:sub}))[0],200);
      assert.notEqual(registration(),before);
    }finally{release();Date.now=realNow;}
    const renewed=registration();
    await Promise.all(background);
    assert.ok(renewed);
    assert.equal(registration(),renewed);
    globalThis.fetch=async ()=>new Response(null,{status:201});
    Date.now=()=>now+240001;
    try{assert.deepEqual(await request("push-test","Ste",s,{endpoint:sub.endpoint}),[200,{ok:true,accepted:true}]);}
    finally{Date.now=realNow;}
  }finally{globalThis.fetch=original;}
});
test("short preflight lifetime for the existing app route never caches data or broadens access",async()=>{
 const options=(origin,path="/v1",method="POST")=>worker.fetch(new Request("https://example.test"+path,{method:"OPTIONS",
  headers:{origin,"access-control-request-method":method,"access-control-request-headers":"authorization, content-type"}}),env);
 const ok=await options(ORIGIN);
 assert.equal(ok.status,200);assert.equal(ok.headers.get("access-control-max-age"),"300");
 assert.equal(ok.headers.get("cache-control"),"no-store");
 assert.equal(ok.headers.get("access-control-allow-origin"),ORIGIN);
 assert.equal((await options("https://unrelated.example")).status,403);
 assert.equal((await options(ORIGIN,"/health")).headers.get("access-control-max-age"),null);
 assert.equal((await options(ORIGIN,"/v1","PUT")).headers.get("access-control-max-age"),null);
 const noToken=await worker.fetch(new Request("https://example.test/v1",{method:"POST",headers:{origin:ORIGIN},
  body:JSON.stringify({profile:"Ste",action:"list"})}),env);
 assert.equal(noToken.status,401);assert.equal(noToken.headers.get("access-control-max-age"),null);
});

test("Recap coarse aggregates are gated, isolated, monotone under stale updates, and revocable",async()=>{
  const action="recap-rhythm-v1", ste="s".repeat(48), damiano="d".repeat(48);
  const a="a".repeat(32),b="b".repeat(32),year=new Date().getUTCFullYear();
  const sync=(profile,token,install,days)=>call(action,profile,token,{operation:"sync",year,install,days});
  assert.equal((await sync("Ste",ste,a,{}))[0],404);
  env.RECAP_RHYTHM_V1="enabled";
  try{
    assert.equal((await sync("Damiano",ste,a,{}))[0],401);
    assert.equal((await sync("Ste",env.RUNNER_TOKEN,a,{}))[0],401);
    assert.equal((await sync("Ste",ste,a,{"01-01":[1,0,0,0]}))[0],400);
    assert.equal((await sync("Ste",ste,a,{"04-31":[1,0,0,0]}))[0],400);
    assert.equal((await sync("Ste",ste,a,{"02-01":[1,0,-1,0]}))[0],400);
    assert.equal((await call(action,"Ste",ste,{operation:"sync",year,install:a,days:{},track:"private"}))[0],400);
    await Promise.all([sync("Ste",ste,a,{"01-02":[2,1,0,2]}),sync("Ste",ste,b,{"01-02":[1,0,2,0]})]);
    const [status,data]=await sync("Ste",ste,a,{"01-02":[1,0,0,2]});
    assert.equal(status,200);
    assert.deepEqual(data,{ok:true,days:{"01-02":[3,1,2,2]},own:{"01-02":[2,1,0,2]}});
    assert.deepEqual((await sync("Damiano",damiano,a,{}))[1].days,{});
    assert.equal((await call(action,"Ste",ste,{operation:"delete",install:a}))[0],200);
    assert.equal((await sync("Ste",ste,a,{"01-02":[2,1,0,2]}))[0],409);
    assert.deepEqual((await sync("Ste",ste,b,{}))[1].days,{"01-02":[1,0,2,0]});
  }finally{delete env.RECAP_RHYTHM_V1;}
});
test("optional combined list matches both legacy reads, with one authorized Durable Object call",async()=>{
  const ste="s".repeat(48),damiano="d".repeat(48),runner="r".repeat(48);
  const title="Independent combined snapshot fixture",id="e".repeat(40);
  assert.equal((await call("plan-create","Ste",ste,{origin:"manual",id,title,total:1}))[0],200);
  const base=doReads.length;
  const [a,plain]=await call("list","Ste",ste);
  const [b,plans]=await call("plan-list","Ste",ste);
  assert.deepEqual([a,b],[200,200]);assert.equal(doReads.length-base,2);
  assert.equal(Object.hasOwn(plain,"plans"),false);assert(plans.plans.some(p=>p.id===id));
  const result=await call("list","Ste",ste,{includePlans:true});
  assert.equal(doReads.length-base,3);assert.deepEqual(result,[200,{...plain,plans:plans.plans}]);
  assert(result[1].items.every(i=>!Object.hasOwn(i,"lease")&&!Object.hasOwn(i,"link")&&!Object.hasOwn(i,"bootRunner")));
  assert.equal((await call("list","Damiano",ste,{includePlans:true}))[0],401);
  assert.equal((await call("list","Ste",runner,{includePlans:true}))[0],401);
  assert.equal(doReads.length-base,3);
  const [,other]=await call("list","Damiano",damiano,{includePlans:true});
  assert(!other.plans.some(p=>p.id===id));
});

test("Spotify Embed jobs preserve ordered receipts and require the upgraded licensed runner",async()=>{
  const id="19".repeat(20),profile="EmbedFixture",key="e".repeat(48),runner="r".repeat(48);
  const link="https://open.spotify.com/playlist/76psMBJ2hckeIVMvENeXez";
  const request={id,link,total:3,title:"Embed staging",origin:"spotify-embed"};
  assert.equal((await call("plan-create",profile,key,{...request,total:100}))[0],400);
  assert.equal((await call("plan-create",profile,key,request))[0],200);
  const track={title:"Native CC0",artists:["Original author"],durationMs:8000,id:"4cOdK2wGLETKBW3PvgPWqT"};
  assert.equal((await call("plan-write",profile,key,{id,page:0,tracks:[track,{unavailable:true},track]}))[0],200);
  assert.equal((await call("batch-queue",profile,key,{id,rights:false}))[0],400);
  assert.equal((await call("batch-queue",profile,key,{id,rights:true}))[0],200);
  assert.equal((await call("batch-queue",profile,key,{id,rights:true}))[1].existing,true);
  assert.equal((await call("claim",profile,runner,{manualBatchVersion:1}))[1].job,null);
  assert.equal((await call("claim","EmbedOther",runner,{manualBatchVersion:1,spotifyEmbedBatchVersion:1}))[1].job?.id===id,false);
  const [,claim]=await call("claim",profile,runner,{manualBatchVersion:1,spotifyEmbedBatchVersion:1});
  assert.equal(claim.job.batchOrigin,"spotify-embed");
  const arg={id,lease:claim.job.lease};
  const [,batch]=await call("batch-read",profile,runner,{...arg,page:0});
  assert.equal(batch.plan.origin,"spotify-embed");assert(batch.plan.follow);
  assert.deepEqual(batch.tracks.map(t=>t.position),[1,2,3]);assert(batch.tracks[1].unavailable);
  assert.equal((await call("batch-result",profile,runner,{...arg,position:3,result:{state:"published",trackId:"b-track-42"}}))[0],200);
  assert.deepEqual((await call("plan-results",profile,key,{id,page:0}))[1].rows,[{position:3,trackId:"b-track-42"}]);
  assert.equal((await call("batch-result",profile,runner,{...arg,position:2,result:{state:"review"}}))[0],200);
  assert.equal((await call("batch-result",profile,runner,{...arg,position:1,result:{state:"published",trackId:"b-track-42"}}))[0],200);
  assert.deepEqual((await call("plan-results",profile,key,{id,page:0}))[1].rows,[{position:1,trackId:"b-track-42"},{position:3,trackId:"b-track-42"}]);
  assert.equal((await call("plan-results","EmbedOther","o".repeat(48),{id,page:0}))[0],404);
  assert.equal((await call("finish",profile,runner,{...arg,ok:true}))[0],200);
});
