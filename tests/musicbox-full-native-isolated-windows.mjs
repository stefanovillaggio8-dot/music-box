import assert from "node:assert/strict";
import {createHash,randomBytes} from "node:crypto";
import {createServer} from "node:http";
import {execFileSync,spawn} from "node:child_process";
import {copyFile,link,mkdir,mkdtemp,readFile,readdir,rm,writeFile} from "node:fs/promises";
import {tmpdir} from "node:os";
import {join,dirname,resolve,basename} from "node:path";
import {pathToFileURL} from "node:url";
import {setTimeout as delay} from "node:timers/promises";

const [miniflareFile,publisherFile,storeFile,sourceFile,ffmpeg,mode="normal"]=process.argv.slice(2);
assert(process.platform==="win32"&&[miniflareFile,publisherFile,storeFile,sourceFile,ffmpeg].every(Boolean),
  "Windows: pass exact local Miniflare, exported publisher/store, original Carefree MP3 and FFmpeg");
const hash=(b,alg="sha256")=>createHash(alg).update(b).digest("hex");
const pubDigest="7ca5e3775ec348025806fbe1132ed1185ecb5b6e1f54664077d068fd0b82c707";
const storeDigest="79aaaad4d4b21baea16eb90b857434e488037e2a82b478df1c6294039ca6e76b";
assert.equal(hash(await readFile(publisherFile)),pubDigest);
assert.equal(hash(await readFile(storeFile)),storeDigest);
const original=await readFile(sourceFile);
assert.equal(original.length,6566713);
assert.equal(hash(original),"8433b770a630d9b1594fd484442c677907ece899a4d149954cd2e74fd733e311");
assert(["normal","drop-finish-ack"].includes(mode),"unknown isolated QA mode");
const dropFinishAck=mode==="drop-finish-ack";
const {Miniflare}=await import(pathToFileURL(resolve(miniflareFile)).href);
const id="MBQA4CarefreeFixture01", canonical="https://open.spotify.com/playlist/"+id;
const recordingId="3DaGnKmAAmyZGIbC0KjmxT", source="qa-carefree-local-v1";
const mediaSource="https://incompetech.com/music/royalty-free/mp3-royaltyfree/Carefree.mp3";
const track={position:1,id:recordingId,title:"Carefree",artists:["Kevin MacLeod"],album:"Calming",durationMs:205140,isrc:"USUAN1400037"};
// These are dispatch keys used only by the loopback transport or a mocked GitHub request.
// No production credentials are used, and no global fetch is made by this harness.
const queueOrigin="https://musicbox-sync.stefanovillaggio8.workers.dev";
const pubOrigin="https://musicbox-dal-telefono.stefanovillaggio8.workers.dev";
const site="stefanovillaggio8-dot/music-box", media="stefanovillaggio8-dot/music-box-brani";
const scopedRaw="https://raw.githubusercontent.com/"+media+"/main/songs/track-2.mp3";
const key=()=>randomBytes(32).toString("base64url"), profile="Ste";
const paired=key(), runnerKey=key(), boot=key(), ticketKey=key(), loopbackKey=key();
const scratch=await mkdtemp(join(tmpdir(),"mb-full-native-qa-"));
const workerDir=resolve("cloud/musicbox-sync"), sourceApp=join(scratch,"runner"), jobs=join(scratch,"jobs");
const siteRepo=join(scratch,"git-catalog"), mediaRepo=join(scratch,"git-audio");
const labels={audioBlobs:0,audioTrees:0,audioCommits:0,audioRefs:0,catalogCommits:0,githubReads:0,nativeStages:0,nativeFinishes:0,rawReads:0,claims:0,providerSources:0};
let mf, server, child, failure, publishedDigest=null, finishedPayload, acknowledgedLoss=false;
let recoverRequests=0;
const errlog=[];
function git(dir,args,input){
  assert([siteRepo,mediaRepo].includes(dir)&&dirname(dir)===scratch);
  return execFileSync("git.exe",["-C",dir,"-c","core.hooksPath="+join(scratch,"empty-hooks"),"-c","commit.gpgsign=false","-c","user.name=Music Box QA only","-c","user.email=qa@invalid.example",...args],
    {input,maxBuffer:16000000,timeout:15000,windowsHide:true,stdio:["pipe","pipe","pipe"]});
}
const txt=(d,a,i)=>git(d,a,i).toString().trim();
const ref=d=>txt(d,["rev-parse","refs/heads/main"]);
const object=(d,bytes)=>txt(d,["hash-object","-w","--stdin"],bytes);
const update=(d,tree,parent,msg)=>txt(d,["commit-tree",tree,"-p",parent,"-m",msg]);
const repoOf=new Map([[site,siteRepo],[media,mediaRepo]]);
const tempKey="fixture-transport-only-not-a-credential";
const initialCatalog='const BUILTIN = [\n    { file: "songs/track-1.mp3", profile: "FixtureAnchor" },\n];\n';
const json=Response.json.bind(Response);
const paths=new Map();
async function gitApi(request){
  const u=new URL(request.url), method=request.method;
  try{
    assert.equal(u.origin,"https://api.github.com");
    assert.equal(request.headers.get("authorization"),"Bearer "+tempKey);
    const m=/^\/repos\/([^/]+\/[^/]+)(\/.*)$/.exec(u.pathname);
    assert(m&&repoOf.has(m[1]),"Git transport rejected target");
    const dir=repoOf.get(m[1]), route=m[2], old=ref(dir);
    if(method==="GET")labels.githubReads++;
    if(method==="GET"&&route==="/git/ref/heads/main")return json({object:{sha:old}});
    if(method==="GET"&&route==="/git/trees/"+old){
      const treeSha=txt(dir,["rev-parse",old+"^{tree}"]);
      const rows=dir===siteRepo?[{path:"app.js",type:"blob",sha:txt(dir,["rev-parse",old+":app.js"])}]:
        [...paths].map(([path,sha])=>({path,type:"blob",sha}));
      return json({sha:treeSha,tree:rows,truncated:false});
    }
    const blobPath=/^\/git\/blobs\/([a-f0-9]{40})$/.exec(route);
    if(method==="GET"&&blobPath){
      if(dir===mediaRepo)assert([...paths.values()].includes(blobPath[1])||labels.audioBlobs===1);
      return new Response(git(dir,["cat-file","blob",blobPath[1]]));
    }
    if(method==="POST"&&route==="/git/blobs"&&dir===mediaRepo){
      const b=await request.json();assert.equal(b.encoding,"base64");
      const bytes=Buffer.from(b.content,"base64");assert(bytes.length>2000000);
      assert.equal(hash(bytes),publishedDigest);
      labels.audioBlobs++;return json({sha:object(dir,bytes)},{status:201});
    }
    if(method==="POST"&&route==="/git/trees"&&dir===mediaRepo){
      const b=await request.json();
      assert.equal(b.base_tree,txt(dir,["rev-parse",old+"^{tree}"]));assert.equal(b.tree.length,1);
      const item=b.tree[0];assert.equal(item.path,"songs/track-2.mp3");assert.equal(item.mode,"100644");
      assert.equal(hash(git(dir,["cat-file","blob",item.sha])),publishedDigest);
      git(dir,["read-tree",b.base_tree]);git(dir,["update-index","--add","--cacheinfo",item.mode+","+item.sha+","+item.path]);
      paths.set(item.path,item.sha);labels.audioTrees++;
      return json({sha:txt(dir,["write-tree"])},{status:201});
    }
    if(method==="POST"&&route==="/git/commits"&&dir===mediaRepo){
      const b=await request.json();assert.deepEqual(b.parents,[old]);assert.equal(b.tree,txt(dir,["write-tree"]));
      labels.audioCommits++;return json({sha:update(dir,b.tree,old,"QA native media")},{status:201});
    }
    if(method==="PATCH"&&route==="/git/refs/heads/main"&&dir===mediaRepo){
      const b=await request.json();assert.equal(b.force,false);
      assert.equal(txt(dir,["rev-parse",b.sha+"^"]),old);git(dir,["update-ref","refs/heads/main",b.sha,old]);
      labels.audioRefs++;return json({object:{sha:ref(dir)}});
    }
    if(method==="PUT"&&route==="/contents/app.js"&&dir===siteRepo){
      const b=await request.json();assert.equal(b.branch,"main");assert.equal(b.sha,txt(dir,["rev-parse",old+":app.js"]));
      const bytes=Buffer.from(b.content,"base64");assert(bytes.includes(Buffer.from('title: "Carefree", file: "songs/track-2.mp3"')));
      assert(bytes.includes(Buffer.from('profile: "FixtureAnchor"')));
      const sha=object(dir,bytes);
      git(dir,["read-tree",old]);git(dir,["update-index","--add","--cacheinfo","100644,"+sha+",app.js"]);
      const commit=update(dir,txt(dir,["write-tree"]),old,"QA native catalog");
      git(dir,["update-ref","refs/heads/main",commit,old]);labels.catalogCommits++;
      return json({content:{sha}});
    }
    throw Error("Unexpected fake Git transport request: "+method+" "+route);
  }catch(e){failure??=e;return json({isolatedFailure:true},{status:451});}
}
function noOutbound(){failure??=Error("An unexpected external Worker request was denied");return new Response(null,{status:451});}
const bindings={PROFILE_TOKENS:JSON.stringify({Ste:paired}),BOOT_GRANTS_ENABLED:"true",BOOT_GRANT_KEY:boot,
  BOOT_RUNNERS:JSON.stringify({windowsqa:{token:runnerKey,profiles:[profile]}}),PLAYLIST_METADATA_V1:"enabled",
  PLAYLIST_METADATA_PROFILES:profile,PLAYLIST_METADATA_SOURCE:source,VERIFIED_WINDOWS_SPOTIFY_V1:"enabled",
  VERIFIED_WINDOWS_SPOTIFY_PROFILES:profile,VERIFIED_WINDOWS_RUNNERS:"windowsqa",NATIVE_PUBLISHER_FENCE_V1:"enabled",
  VERIFIED_WINDOWS_PUBLISHER_CONTRACT:"position-fence-v1"};
const fixtureManifest={profile,id,link:canonical,kind:"playlist",source,complete:true,immutableRevisionProven:true,
  snapshotId:"qa-carefree-local-1",title:"Music Box QA Carefree",total:1,tracks:[track]};
const fixtureCode='import {WorkerEntrypoint} from "cloudflare:workers";\n'+
  'export class Fixture extends WorkerEntrypoint {async getVerifiedPlaylist(q){const f='+JSON.stringify(fixtureManifest)+
  ';if(q.profile!==f.profile||q.id!==f.id||q.link!==f.link)throw Error("Non-QA request");return f;}}\n'+
  'export default {fetch(){return new Response(null,{status:404});}};';
try{
  for(const path of [sourceApp,jobs,siteRepo,mediaRepo,join(scratch,"empty-hooks")])await mkdir(path);
  for(const f of (await readdir(workerDir)).filter(f=>f.endsWith(".mjs")))await copyFile(join(workerDir,f),join(sourceApp,f));
  for(const f of [ffmpeg,join(dirname(ffmpeg),"ffprobe.exe")]){
    try{await link(f,join(sourceApp,basename(f)));}catch{await copyFile(f,join(sourceApp,basename(f)));}
  }
  for(const [dir,leaf,data] of [[siteRepo,"app.js",initialCatalog],[mediaRepo,"README.txt","Fixture-only Git media repo.\n"]]){
    git(dir,["init","--initial-branch=main"]);await writeFile(join(dir,leaf),data);
    git(dir,["add","--",leaf]);git(dir,["commit","-m","fixture anchor"]);
  }
  const oldSite=ref(siteRepo), oldMedia=ref(mediaRepo);
  const localPublisher=join(scratch,"publisher.mjs"),localStore=join(scratch,"publisher-store.mjs");
  // Load original digests untouched; the local entry wrappers expose only the
  // production RPC entrypoints, not utility exports that old workerd treats as handlers.
  await copyFile(publisherFile,join(scratch,"publisher-exported.mjs"));
  await copyFile(storeFile,join(scratch,"publisher-store-exported.mjs"));
  await writeFile(localPublisher,'export {default,PublisherProofGate} from "./publisher-exported.mjs";');
  await writeFile(localStore,'export {default,PublisherStoreGate,PublisherStoreSQLite} from "./publisher-store-exported.mjs";');
  mf=new Miniflare({cf:false,port:0,durableObjectsPersist:join(scratch,"sqlite-resources"),workers:[
    {name:"queue",modules:true,modulesRoot:workerDir,scriptPath:join(workerDir,"worker-entry.mjs"),
      compatibilityDate:"2026-11-01",durableObjects:{QUEUE:{className:"SyncQueue",useSQLite:true}},
      serviceBindings:{PLAYLIST_METADATA_PROVIDER:{name:"metadata",entrypoint:"Fixture"},PUBLISHER_PROOF:{name:"publisher",entrypoint:"PublisherProofGate"}},
      bindings,outboundService:noOutbound},
    {name:"metadata",modules:true,script:fixtureCode,compatibilityDate:"2026-11-01",outboundService:noOutbound},
    {name:"publisher",modules:true,modulesRoot:scratch,scriptPath:localPublisher,compatibilityDate:"2026-11-01",
      compatibilityFlags:["nodejs_compat"],serviceBindings:{QUEUE_GATE:{name:"queue",entrypoint:"PublisherGate"},BOOT_STORE:{name:"publisher-store",entrypoint:"PublisherStoreGate"}},
      bindings:{BOOT_PUBLISHER_ENABLED:"true",BOOT_GRANT_KEY:boot,SCOPED_TICKET_KEY:ticketKey,CHIAVE:"isolated-unused-shared-key",
        LICENSED_CLOUD_STE_RELEASE_V1:"enabled",PUBLISHER_PROOF_NATIVE_V1:"enabled",BOOT_PUBLISHER_HEALTH_VERIFIED:"true",
        REPO_AUDIO:media,REPO_SITO:site,GH_TOKEN:tempKey},outboundService:gitApi},
    {name:"publisher-store",modules:true,modulesRoot:scratch,scriptPath:localStore,compatibilityDate:"2026-11-01",compatibilityFlags:["nodejs_compat"],
      durableObjects:{PUBLISHER_STORE:{className:"PublisherStoreSQLite",useSQLite:true}},outboundService:noOutbound}
  ]});
  const queue=await mf.getWorker("queue"), pub=await mf.getWorker("publisher");
  async function route(u,method,headers,body){
    const init=method==="GET"||method==="HEAD"?{method,headers}:{method,headers,body};
    if(u.href===mediaSource&&method==="GET"){labels.providerSources++;return new Response(original,{headers:{"content-length":original.length}});}
    if(u.origin===queueOrigin&&(u.pathname==="/v1"||u.pathname==="/health")){
      if(u.pathname==="/v1"&&method==="POST"){
        const p=JSON.parse(body);
        if(p.action==="claim"){assert.equal(p.verifiedWindowsBatchVersion,1);labels.claims++;}
        if(p.action==="finish"&&p.ok===true)finishedPayload=p;
        if(p.action==="publisher-recover")recoverRequests++;
      }
      return queue.fetch(u.href,init);
    }
    if(u.origin===pubOrigin&&u.pathname==="/health")return pub.fetch(u.href,init);
    if(u.origin===pubOrigin&&u.pathname==="/aggiungi"&&method==="POST"){
      assert.equal(u.searchParams.get("profilo"),profile);
      if(u.searchParams.get("phase")==="stage"){
        labels.nativeStages++;publishedDigest=headers.get("x-mb-upload-sha256");assert(/^[a-f0-9]{64}$/.test(publishedDigest));
      }else if(u.searchParams.get("phase")==="finish"){labels.nativeFinishes++;}
      else throw Error("Unexpected publisher phase");
      const reply=await pub.fetch(u.href,init);
      if(dropFinishAck&&!acknowledgedLoss&&u.searchParams.get("phase")==="finish"&&reply.ok){
        assert.equal((await reply.json()).trackId,"b-track-2");
        assert.equal(labels.audioRefs,1);
        acknowledgedLoss=true;
        return json({ok:false,fixture:"finish committed, acknowledgement lost"},{status:503});
      }
      return reply;
    }
    if(u.origin+u.pathname===scopedRaw&&method==="GET"){
      labels.rawReads++;const bytes=git(mediaRepo,["show","main:songs/track-2.mp3"]);assert.equal(hash(bytes),publishedDigest);
      return new Response(bytes,{headers:{"content-type":"audio/mpeg","content-length":bytes.length}});
    }
    throw Error("Loopback denied: "+method+" "+u.origin+u.pathname);
  }
  server=createServer(async(req,res)=>{
    try{
      if(req.headers["x-qa-bridge"]!==loopbackKey){res.writeHead(401);res.end("{}");return;}
      const payload=[];for await(const chunk of req)payload.push(chunk);
      const headers=new Headers();
      for(const [k,v] of Object.entries(req.headers))if(typeof v==="string"&&k!=="x-qa-target"&&k!=="x-qa-bridge"&&k!=="host"&&k!=="connection")headers.set(k,v);
      const r=await route(new URL(req.headers["x-qa-target"]),req.method,headers,Buffer.concat(payload));
      const out=Buffer.from(await r.arrayBuffer());
      res.writeHead(r.status,Object.fromEntries(r.headers));res.end(out);
    }catch(e){failure??=e;res.writeHead(500);res.end("{}");}
  });
  await new Promise(resolve=>server.listen(0,"127.0.0.1",resolve));
  const local="http://127.0.0.1:"+server.address().port, config=join(scratch,"config.json"), preload=join(scratch,"loopback-only.mjs");
  await writeFile(config,JSON.stringify({endpoint:queueOrigin,runnerToken:runnerKey,profiles:[profile],minFreeBytes:64*1024*1024}));
  await writeFile(preload,'const localFetch=globalThis.fetch; globalThis.fetch=(href,options={})=>{const headers=new Headers(options.headers);headers.set("x-qa-target",String(new URL(href)));headers.set("x-qa-bridge",'+JSON.stringify(loopbackKey)+');return localFetch('+JSON.stringify(local)+',{...options,headers});};');
  assert.equal((await fetch(local)).status,401);
  const pairedCall=async(action,fields={})=>{
    const r=await queue.fetch(queueOrigin+"/v1",{method:"POST",headers:{authorization:"Bearer "+paired},body:JSON.stringify({profile,action,...fields})});
    const result=await r.json();assert(r.ok,JSON.stringify({action,...result}));return result;
  };
  assert.equal((await pairedCall("spotify-preview",{link:canonical})).preview.verifiedWindowsBatch,true);
  await pairedCall("playlist-metadata-request",{link:canonical,rights:true});
  let ready;
  for(let i=0;i<60;i++){
    if(failure)throw failure;
    const {job}=await pairedCall("playlist-metadata-status",{id});
    assert.notEqual(job.state,"error",JSON.stringify(job));
    if(job.state==="ready"){ready=job;break;}
    await delay(250);
  }
  assert(ready&&ready.received===1,"real queue alarm did not finish");
  await writeFile(join(jobs,"gaming-status"),Date.now()+":0");
  child=spawn(process.execPath,["--import",pathToFileURL(preload).href,join(sourceApp,"runner.mjs"),config,"--windows-service"],
    {stdio:["ignore","ignore","pipe"],windowsHide:true});
  child.stderr.on("data",b=>errlog.push(b));
  let outcome;
  for(let i=0;i<180;i++){
    if(failure)throw failure;
    await writeFile(join(jobs,"gaming-status"),Date.now()+":0");
    const plans=await pairedCall("plan-results",{id:ready.planId,page:0});
    outcome=plans.outcomes[0];
    if(outcome?.state==="review")throw Error("Runner put Carefree in review: "+JSON.stringify(outcome));
    if(outcome?.state==="published"&&finishedPayload)break;
    assert.equal(child.exitCode,null,"temporary runner exited before completion: "+Buffer.concat(errlog).toString().slice(-800));
    await delay(250);
  }
  assert.equal(outcome?.state,"published");assert.equal(outcome?.trackId,"b-track-2");assert.equal(outcome?.audioVerified,true);assert(finishedPayload);
  assert.notEqual(ref(siteRepo),oldSite);assert.notEqual(ref(mediaRepo),oldMedia);
  assert.deepEqual([labels.audioBlobs,labels.audioTrees,labels.audioCommits,labels.audioRefs,labels.catalogCommits],[1,1,1,1,1]);
  assert.equal(labels.nativeStages,1);assert.equal(labels.nativeFinishes,1);assert.equal(labels.providerSources,1);
  if(dropFinishAck){assert(acknowledgedLoss);assert(recoverRequests>=2);assert(labels.claims>=2);}
  else assert(labels.rawReads>=1);
  const bytes=git(mediaRepo,["show","main:songs/track-2.mp3"]);
  assert.equal(hash(bytes),publishedDigest);
  const decoded=spawn(ffmpeg,["-hide_banner","-nostdin","-loglevel","error","-xerror","-f","mp3","-i","pipe:0","-map","0:a:0","-f","null","-"],
     {stdio:["pipe","ignore","pipe"],windowsHide:true});
  decoded.stdin.end(bytes);
  const dec=await new Promise((ok,fail)=>{decoded.on("error",fail);decoded.on("exit",ok);});
  assert.equal(dec,0);
  assert(!failure);
  const localSqlite=(await readdir(join(scratch,"sqlite-resources"),{recursive:true})).filter(f=>/\.sqlite$/.test(f));
  assert(localSqlite.length>=2,"expected independent SQLite for queue and publisher store");
  console.log(JSON.stringify({proof:"actual Workerd queue, actual Windows service-mode runner, actual exported native publisher and publisher store, SQLite and real local Git since stage, FFmpeg decode; Spotify metadata and GitHub transport simulated",
    productionWrites:0,windowsServiceModified:false,originalBytes:original.length,publishedBytes:bytes.length,publishedSha256:publishedDigest,dropFinishAck,acknowledgedLoss,recoverRequests,
    outcome:outcome.state,id:outcome.trackId,decoded:true,audioVerified:true,sqliteFiles:localSqlite.length,labels}));
}finally{
  if(child&&child.exitCode===null&&child.signalCode===null)await new Promise(r=>{child.once("close",r);child.kill();});
  if(server?.listening)await new Promise(r=>server.close(r));
  await mf?.dispose();
  assert.equal(dirname(resolve(scratch)),resolve(tmpdir())); assert(basename(scratch).startsWith("mb-full-native-qa-"));
  await rm(scratch,{recursive:true,force:true});
}
