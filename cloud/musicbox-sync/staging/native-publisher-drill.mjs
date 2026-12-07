import { spawnSync } from "node:child_process";
import assert from "node:assert/strict";
import { readFile,mkdtemp,writeFile,rm,realpath,rmdir } from "node:fs/promises";
import { randomBytes,createHash } from "node:crypto";
import { join,resolve } from "node:path";
import { tmpdir } from "node:os";
import { bootUploadHeaders } from "../boot-publisher.mjs";
import { issueBootGrant,isCurrentBootGrant } from "../boot-grant.mjs";
import { jwtVerifier,scopedIngress,transactionalLedger } from "./scoped-ingress-prototype.mjs";
if(process.env.MB_NATIVE_STAGE_RUN!=="YES-STAGING-ONLY")throw Error("Explicit staging opt-in required");
const source=await realpath(process.env.MB_NATIVE_PUBLISHER_SOURCE||"");
assert.ok(source.toLowerCase().startsWith(resolve(process.env.LOCALAPPDATA,"MusicBox").toLowerCase()+"\\"));
assert.match(source,/publisher-source-private-[0-9a-f]{32}\\publisher-source\.raw$/i);
const dump=await readFile(source,"utf8");
const nativeJs=dump.slice(dump.indexOf("/* Music Box Cloudflare Worker"),dump.indexOf("//# sourceMappingURL="));
assert.ok(nativeJs.includes('publishRevision:"catalog-blob-resume-7"')&&nativeJs.includes('if(phase==="stage")return preparaAudioTelefono'));
let native;
try { ({default:native}=await import("data:text/javascript;base64,"+Buffer.from(nativeJs).toString("base64"))); }
catch { throw Error("Recovered native bundle could not be loaded."); }
const account="stefanovillaggio8-dot",repo=account+"/music-box";
const run=randomBytes(5).toString("hex");
const stageBranches={site:"mb-native-drill-site-"+run,audio:"mb-native-drill-audio-"+run};
const git="https://api.github.com/repos/"+repo;
const token=spawnSync("gh",["auth","token","--hostname","github.com"],{encoding:"utf8",timeout:10000});
assert.equal(token.status,0,"GitHub CLI authorization unavailable");
const secret=token.stdout.trim();assert.ok(secret.length>20);
const rawFetch=globalThis.fetch;
const auth={authorization:"Bearer "+secret,accept:"application/vnd.github+json","user-agent":"MusicBox-native-staging-verification","content-type":"application/json"};
const scratch=await mkdtemp(join(tmpdir(),"mb-native-"));
const created=[];
const privateKey=randomBytes(32).toString("base64url"), nativeKey=randomBytes(32).toString("base64url");
const env={BOOT_GRANTS_ENABLED:"true",BOOT_GRANT_KEY:privateKey};
const nativeEnv={GH_TOKEN:secret,CHIAVE:nativeKey,REPO_SITO:"fixture.invalid/site",REPO_AUDIO:"fixture.invalid/audio"};
const digest=x=>createHash("sha256").update(x).digest("hex");
const gh=async(path,method="GET",input)=>{
 const r=await rawFetch(git+path,{method,headers:auth,body:input?JSON.stringify(input):undefined,redirect:"error",signal:AbortSignal.timeout(15000)});
 if(!r.ok)throw Error(method+" "+path+" HTTP "+r.status);
 return r.status===204?null:await r.json();
};
const virtual="https://api.github.com/repos/fixture.invalid/";
const writeCounter={catalog:0,file:0,blob:0};
const fault=process.env.MB_NATIVE_STAGE_FAULT==="LOSE-AUDIO-ACK";
let lostAudioAck=false;
async function guardFetch(url, options={}) {
 const u=new URL(String(url));
 const m=/^\/repos\/fixture\.invalid\/(site|audio)(\/.*)$/.exec(u.pathname);
 if(!u.href.startsWith(virtual)||!m||u.username||u.password||u.hash)throw Error("Not permitted: unexpected upstream endpoint");
 const role=m[1],method=(options.method||"GET").toUpperCase(),route=m[2];
 const validReads=method==="GET"&&/^\/git\/(?:ref\/heads\/main|trees\/[a-f0-9]{40}|blobs\/[a-f0-9]{40})$/.test(route)&&(!u.search||(/^\/git\/trees\//.test(route)&&u.search==="?recursive=1"));
 const validWrites=(!u.search)&&(
   (role==="audio"&&method==="POST"&&/^\/git\/(blobs|trees|commits)$/.test(route))||
   (role==="audio"&&method==="PATCH"&&route==="/git/refs/heads/main")||
   (role==="site"&&method==="PUT"&&route==="/contents/app.js"));
 if(!validReads&&!validWrites)throw Error("Not permitted: unexpected stage operation");
 let body=options.body;
 if(method==="PUT"){
  const parsed=JSON.parse(body);
  assert.equal(parsed.branch,"main");assert.match(parsed.sha,/^[a-f0-9]{40}$/);
  parsed.branch=stageBranches[role];body=JSON.stringify(parsed);
 }
 if(method==="PATCH"){assert.equal(JSON.parse(body).force,false);writeCounter.file++;}
 if(method==="PUT")writeCounter.catalog++;
 if(method==="POST"&&route==="/git/blobs")writeCounter.blob++;
 const redirected=git+route.replace(/\/heads\/main$/, "/heads/"+stageBranches[role])+u.search;
 const reply=await rawFetch(redirected,{...options,body,redirect:"error"});
 if(fault&&role==="audio"&&method==="PATCH"&&reply.ok&&!lostAudioAck){
  lostAudioAck=true;
  await reply.body?.cancel().catch(()=>{});
  throw Error("Intentional staging failure: lost successful audio ref acknowledgement");
 }
 return reply;
}
async function seed(){
 const app='const BUILTIN = [\n  { title: "Existing fixture", file: "songs/track-1.mp3", artist: "Fixture", profile: "Other" },\n];\n';
 for(const [role,file,text] of [["site","app.js",app],["audio","README.md","# Isolated Music Box fixture\n"]]){
  const blob=await gh("/git/blobs","POST",{content:Buffer.from(text).toString("base64"),encoding:"base64"});
  const tree=await gh("/git/trees","POST",{tree:[{path:file,mode:"100644",type:"blob",sha:blob.sha}]});
  const commit=await gh("/git/commits","POST",{message:"Isolated Music Box staging fixture",tree:tree.sha,parents:[]});
  const name=stageBranches[role]; await gh("/git/refs","POST",{ref:"refs/heads/"+name,sha:commit.sha});
  created.push(name);
 }
 return app;
}
const ff=(args)=>{
 const r=spawnSync("ffmpeg",["-nostdin","-hide_banner","-loglevel","error",...args],{encoding:"utf8",timeout:20000,windowsHide:true});
 assert.equal(r.status,0,"FFmpeg failed ("+(r.status??"not launched")+")");
};
try {
 const app=await seed();
 const beforeMain=await gh("/git/ref/heads/main");
 const pathname=join(scratch,"fixture.mp3");
 ff(["-f","lavfi","-i","sine=frequency=547:duration=1.35","-metadata","title=Music Box native staging tone","-metadata","artist=Music Box test","-c:a","libmp3lame","-q:a","4",pathname]);
 const bytes=await readFile(pathname), sha256=digest(bytes), profile="Fixture", name="Music Box test - Native staging tone";
 const now=Date.now(),job={id:randomBytes(20).toString("hex"),lease:crypto.randomUUID()};
 const ctx={profile,row:{...job,kind:"audio",state:"active",phase:"publish",until:now+120000}};
 const rows=new Map();
 const storage={get:k=>rows.get(k),transaction:fn=>fn({get:k=>rows.get(k),put:(k,v)=>rows.set(k,v)})};
 const origin="https://publisher-test.example";
 const api=async (phase,body)=>{
  const query=new URLSearchParams({profilo:profile,phase,name});
  const payloadType=phase==="stage"?"application/json":"text/plain";
  const request=new Request(origin+"/aggiungi?"+query,{method:"POST",
   headers:{"x-chiave":nativeKey,"content-type":payloadType,"content-length":String(Buffer.byteLength(body))},body});
  const response=await native.fetch(request,nativeEnv);
  assert.equal(response.status,200,phase+" native status");
  return response.json();
 };
 const ingress=scopedIngress({origin,verifySignature:jwtVerifier(privateKey),ledger:transactionalLedger(storage),
   revalidate:g=>isCurrentBootGrant(env,g,ctx),
   writeStage:(_g,b)=>api("stage",JSON.stringify({encoding:"base64",content:b.toString("base64")})),
   writeFinish:(_g,t)=>api("finish",t).then(x=>({...x,trackId:"b-track-"+x.numero}))});
 const queue=(p,a,args)=>{
   assert.equal(p,profile);assert.equal(a,"publish-grant");return issueBootGrant(env,args,ctx);
 };
 const dispatch=async(phase,ticket)=> {
   const query=new URLSearchParams({profilo:profile,phase,name});
   const headers=await bootUploadHeaders(queue,profile,job,{phase,position:0,sha256,name,...(ticket?{ticket}:{})});
   return ingress(new Request(origin+"/aggiungi?"+query,{method:"POST",headers:{...headers,"content-type":phase==="stage"?"application/json":"text/plain"},
    body:phase==="stage"?JSON.stringify({encoding:"base64",content:bytes.toString("base64")}):ticket}));
 };
 globalThis.fetch=guardFetch;
 const stage=await dispatch("stage");assert.equal(stage.status,200);
 const s=await stage.json();
 const stageReplay=await dispatch("stage");
 assert.equal(stageReplay.status,200);assert.deepEqual(await stageReplay.json(),s);
 let f;
 const finish=await dispatch("finish",s.ticket);
 if(fault) {
  assert.equal(finish.status,503);assert.equal(lostAudioAck,true);
  assert.deepEqual(writeCounter,{catalog:0,file:1,blob:1});
  assert.equal((await dispatch("finish",s.ticket)).status,409,"Do not blindly repeat an uncertain ledger write");
  const partiallyWritten=await gh("/contents/songs/track-2.mp3?ref="+stageBranches.audio);
  assert.equal(digest(Buffer.from(partiallyWritten.content,"base64")),sha256);
  const oldCatalog=await gh("/contents/app.js?ref="+stageBranches.site);
  assert.equal(Buffer.from(oldCatalog.content,"base64").toString(),app);
  // Operator-side recovery, after inspecting the exact persisted state;
  // production must wire durable reconciliation instead of making this a public path.
  const recovered=await api("finish",s.ticket);
  assert.equal(recovered.duplicate,false);
  f={...recovered,trackId:"b-track-"+recovered.numero};
 }else{
  assert.equal(finish.status,200);
  f=await finish.json();
  const replay=await dispatch("finish",s.ticket);assert.equal(replay.status,200);
  assert.deepEqual(await replay.json(),f);
 }
 assert.equal(f.trackId,"b-track-2");
 // The native handler also independently resolves replay if ledger unavailable.
 const nativeReplay=await api("finish",s.ticket);assert.equal(nativeReplay.duplicate,true);
 assert.equal(nativeReplay.numero,f.numero);
 assert.deepEqual(writeCounter,{catalog:1,file:1,blob:1});
 const read=async(role,path)=>Buffer.from((await gh("/contents/"+path+"?ref="+stageBranches[role])).content,"base64");
 const stored=await read("audio","songs/track-2.mp3");assert.equal(digest(stored),sha256);
 const gitBlob=(await gh("/contents/songs/track-2.mp3?ref="+stageBranches.audio)).sha;
 assert.equal(gitBlob,createHash("sha1").update("blob "+bytes.length+"\0").update(bytes).digest("hex"));
 const catalog=(await read("site","app.js")).toString();assert.ok(catalog.includes(app.split("\n")[1]));assert.equal(catalog.match(/track-2\.mp3/g)?.length,1);
 assert.match(catalog,/title: "Native staging tone", file: "songs\/track-2\.mp3", artist: "Music Box test", profile: "Fixture"/);
 const finalAudio=join(scratch,"readback.mp3");await writeFile(finalAudio,stored);ff(["-xerror","-i",finalAudio,"-f","null","-"]);
 assert.equal((await gh("/git/ref/heads/main")).object.sha,beforeMain.object.sha,"main must not move during the drill");
 console.log(JSON.stringify({native:"catalog-blob-resume-7 in Node",audioBytes:stored.length,sha256,stageGitBlobs:1,audioCommits:1,catalogWrites:1,idempotentReplay:true,mp3Decode:true,mainUnchanged:true,lostAudioAcknowledgementRecoveredInStaging:fault}));
}finally{
 globalThis.fetch=rawFetch;
 for(const name of created){
  try{
   await gh("/git/refs/heads/"+name,"DELETE");
   const probe=await rawFetch(git+"/git/ref/heads/"+name,{headers:auth,redirect:"error",signal:AbortSignal.timeout(10000)});
   assert.equal(probe.status,404);
   console.log("Verified deleted "+name);
  }catch{console.error("Could not verify removal of exact staging ref "+name);process.exitCode=1;}
 }
 // Scratch directory belongs to this run. Remove only the two exact known fixture paths.
 await rm(join(scratch,"fixture.mp3"),{force:true});
 await rm(join(scratch,"readback.mp3"),{force:true});
 await rmdir(scratch);
}
