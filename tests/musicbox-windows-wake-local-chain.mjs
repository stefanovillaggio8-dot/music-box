// Linux Workerd + the Windows service-mode runner's real claim/transcode code.
// This is NOT a native Windows service, production publisher, or Cloudflare billing test.
import assert from "node:assert/strict";
import {createServer as http} from "node:http";
import {createServer as net} from "node:net";
import {randomBytes} from "node:crypto";
import {copyFile,readFile,writeFile,mkdir,mkdtemp,readdir,rm} from "node:fs/promises";
import {spawn,execFileSync} from "node:child_process";
import {once} from "node:events";
import {tmpdir} from "node:os";
import {join,resolve,dirname,basename} from "node:path";
import {pathToFileURL} from "node:url";
import {setTimeout as delay} from "node:timers/promises";
const bin=process.env.WORKERD_BIN;
const idleMode=process.env.MUSICBOX_QA_IDLE, demand=idleMode==="demand", idleBench=idleMode==="legacy"||idleMode==="v3"||demand, durable=idleMode==="v3"||demand;
if(process.platform!=="linux"||!bin)throw Error("Linux: set WORKERD_BIN to the verified local binary");
const contract="musicbox-lease-upload-v1",queueHost="musicbox-sync.stefanovillaggio8.workers.dev";
const pubHost="musicbox-dal-telefono.stefanovillaggio8.workers.dev";
const tmp=await mkdtemp(join(tmpdir(),"mb-window-event-chain-"));
const boot=()=>randomBytes(32).toString("base64url");
const runner=boot(),paired=boot(),grant=boot(),bridge=boot(),profile="Ste";
const workerDir=join(tmp,"worker"),clientDir=join(tmp,"runner");let runtime,child,proxy;
const tone=execFileSync("ffmpeg",["-nostdin","-hide_banner","-loglevel","error","-f","lavfi","-i","sine=frequency=360:duration=1.1","-c:a","pcm_s16le","-f","wav","pipe:1"]);
let metric=null;
const freePort=async()=>{
  const s=net();await new Promise(r=>s.listen(0,"127.0.0.1",r));const p=s.address().port;await new Promise(r=>s.close(r));return p;
};
const contents=async (req,max=3000000)=>{
  const chunks=[];let n=0;for await(const s of req){n+=s.length;if(n>max)throw Error("fixture max input");chunks.push(s);}return Buffer.concat(chunks);
};
const ready=async (fn,ms=9000)=>{
  const limit=performance.now()+ms;let last;
  while(performance.now()<limit){
    try{const r=await fn();if(r)return r;}catch(e){last=e;}
    await delay(25);
  }
  throw Error("isolated deadline: "+String(last??"no event")+" / "+JSON.stringify(metric)+" / "+logs.slice(-1800));
};
let logs="";
const observe=(ch)=>{ch.stderr?.on("data",s=>{logs=(logs+s).slice(-6000);});};
const stop=async ch=>{if(ch&&ch.exitCode===null&&ch.signalCode===null){const x=once(ch,"exit");ch.kill("SIGKILL");await x;}};
const port=await freePort(),origin="http://127.0.0.1:"+port;
async function request(action,payload={}){
  const r=await fetch(origin+"/v1",{method:"POST",headers:{authorization:"Bearer "+paired,"content-type":"application/json"},
    body:JSON.stringify({profile,action,...payload})});
  const data=await r.json();assert(r.ok&&data.ok,JSON.stringify(data));return data;
}
const staged=()=>metric.stages===1&&metric.finishes===1;
try{
  await mkdir(workerDir);await mkdir(clientDir);
  for(const name of (await readdir("cloud/musicbox-sync")).filter(x=>x.endsWith(".mjs"))){
    await copyFile(resolve("cloud/musicbox-sync",name),join(workerDir,name));
    await copyFile(resolve("cloud/musicbox-sync",name),join(clientDir,name));
  }
  const bootFile=join(clientDir,"boot-publisher.mjs");
  const bootSource=await readFile(bootFile,"utf8");
  // Only test path mapping in the copy: runner source and all job processing
  // are unchanged; Windows game-state input is supplied as a fixture file.
  const compat='ffmpeg:path.win32.join(appDir,"ffmpeg.exe"),ffprobe:path.win32.join(appDir,"ffprobe.exe"),';
  assert(bootSource.includes(compat));
  await writeFile(bootFile,bootSource.replace(compat,'ffmpeg:"/usr/bin/ffmpeg",ffprobe:"/usr/bin/ffprobe",'));
  const fixtureEdge=[
    'import edge,{SyncQueue} from "./worker-entry.mjs";',
    'export class FixtureQueue extends SyncQueue {',
    'constructor(ctx,env){super(ctx,env);this.instance=crypto.randomUUID();}',
    'async fetch(request){if(new URL(request.url).pathname==="/__qa_state"){const saved=await this.ctx.storage.get("v1");return Response.json({instance:this.instance,sockets:this.ctx.getWebSockets().filter(s=>s.readyState===1).length,at:saved?.runnerAt??null,demand:saved?.windowsDemandOwner!==undefined});}return super.fetch(request);}',
    '}',
    'export default {fetch(request,env,ctx){if(new URL(request.url).pathname==="/__qa_state")return env.QUEUE.getByName("Ste").fetch("https://queue.internal/__qa_state");return edge.fetch(request,env,ctx);}};',
  ].join("\n");
  await writeFile(join(workerDir,"fixture-edge.mjs"),fixtureEdge);
  await writeFile(join(workerDir,"local.json"),JSON.stringify({name:"musicbox-wake-phase4-local",main:"fixture-edge.mjs",no_bundle:true,
    compatibility_date:"2026-11-01",workers_dev:false,durable_objects:{bindings:[{name:"QUEUE",class_name:"FixtureQueue"}]},
    migrations:[{tag:"v1",new_sqlite_classes:["FixtureQueue"]}],
    vars:{PROFILE_TOKENS:JSON.stringify({Ste:paired}),BOOT_GRANTS_ENABLED:"true",BOOT_GRANT_KEY:grant,
      BOOT_RUNNERS:JSON.stringify({windowsqa:{token:runner,profiles:[profile]}}),NATIVE_PUBLISHER_FENCE_V1:"enabled",
      AUTHORIZED_AUDIO_HOSTS:"upload.wikimedia.org",WINDOWS_WAKE_HINTS_V1:"enabled",WINDOWS_WAKE_DURABLE_V3:durable?"enabled":"disabled",WINDOWS_WAKE_IDLE_CHECK_V3:durable&&!demand?"enabled":"disabled",WINDOWS_WAKE_DEMAND_V1:demand?"enabled":"disabled",WINDOWS_WAKE_RUNNERS:"windowsqa"}}));
  runtime=spawn(resolve(bin),["serve","local.json","-s","http=127.0.0.1:"+port,"--data-dir",join(tmp,"do-sqlite")],{cwd:workerDir,stdio:["ignore","ignore","pipe"]});observe(runtime);
  await ready(async()=>{const r=await fetch(origin+"/health");return r.ok&&(await r.json()).scopedRunnerContract===contract;});
  proxy=http(async(req,res)=>{
    const reply=(status,data)=>{res.writeHead(status,{"content-type":"application/json"}).end(JSON.stringify(data));};
    try{
      assert.equal(req.headers["x-qa-runner-bridge"],bridge);
      const u=new URL(req.headers["x-qa-target"]);
      if(u.host===queueHost){
        const body=req.method==="POST"?await contents(req):undefined;
        const p=body?JSON.parse(body):null;
        const r=await fetch(origin+u.pathname,{method:req.method,headers:{
          ...(req.headers.authorization?{authorization:req.headers.authorization}:{}),
          ...(body?{"content-type":"application/json"}:{})},body});
        const data=await r.json();
        if(p?.action==="claim"&&metric){
          if(!metric.initial)metric.initial=performance.now();
          if(data.job&&!metric.claim){metric.claim=performance.now();metric.claimId=data.job.id;}
          metric.claims++;
        }
        return reply(r.status,data);
      }
      if(u.host===pubHost&&u.pathname==="/health")return reply(200,{scopedRunnerContract:contract});
      if(u.host==="upload.wikimedia.org"&&/^\/wikipedia\/commons\/a\/ab\/musicbox-qa-qa[01]\.wav$/.test(u.pathname)&&req.method==="GET"){
        res.writeHead(200,{"content-type":"audio/wav"}).end(tone);return;
      }
      if(u.host===pubHost&&u.pathname==="/aggiungi"&&req.method==="POST"){
        const sig=req.headers.authorization?.replace(/^Bearer /,"")?.split(".");
        assert.equal(sig?.length,3);const claims=JSON.parse(Buffer.from(sig[1],"base64url"));
        const phase=u.searchParams.get("phase");
        assert.equal(claims.job,metric.claimId);assert.equal(claims.sub,profile);assert.equal(claims.phase,phase);
        const body=await contents(req);
        if(phase==="stage"){
          const mp3=Buffer.from(JSON.parse(body).content,"base64");
          assert(mp3.length>512);
          execFileSync("ffmpeg",["-nostdin","-hide_banner","-loglevel","error","-xerror","-f","mp3","-i","pipe:0","-f","null","-"],{input:mp3});
          metric.stages++;metric.bytes=mp3.length;
          return reply(200,{ok:true,ticket:"fixture-accepted-stage-only",until:Date.now()+60000});
        }
        assert.equal(body.toString(),"fixture-accepted-stage-only");
        metric.finishes++;return reply(200,{ok:true,trackId:"b-track-42"});
      }
      throw Error("No non-fixture traffic allowed");
    }catch(error){logs+=String(error);reply(451,{ok:false});}
  });
  await new Promise(r=>proxy.listen(0,"127.0.0.1",r));
  const local="http://127.0.0.1:"+proxy.address().port,preload=join(tmp,"preload.mjs");
  const route=JSON.stringify({bridge,local,port,queueHost,pubHost});
  await writeFile(preload,'const F='+route+';\n'+[
    'Object.defineProperty(process,"platform",{value:"win32"});',
    'const ownFetch=globalThis.fetch;',
    'globalThis.fetch=(href,options={})=>{const u=new URL(href);if(![F.queueHost,F.pubHost,"upload.wikimedia.org"].includes(u.hostname))throw Error("no outbound");const headers=new Headers(options.headers);headers.set("x-qa-target",u.href);headers.set("x-qa-runner-bridge",F.bridge);return ownFetch(F.local,{...options,headers});};',
    'const Native=globalThis.WebSocket; globalThis.WebSocket=class extends Native {constructor(href,options){const u=new URL(href);if(u.hostname!==F.queueHost||u.pathname!=="/v1/windows-wake")throw Error("not fixture socket"); super("ws://127.0.0.1:"+F.port+u.pathname+u.search,options);} send(data){if(data==="mb:wake:demand:ping"||data.startsWith("{")&&JSON.parse(data).type==="check-idle")console.error("QA_IDLE_CHECK");return super.send(data);}};',
  ].join("\n"));
  const summary=[];
  for(const [index,wake] of (idleBench?[[durable?1:0,durable]]:[[0,false],[1,true]])){
    const dir=join(tmp,"scenario-"+index);await mkdir(join(dir,"jobs"),{recursive:true});
    const config=join(dir,"config.json"),game=join(dir,"jobs","gaming-status");
    await writeFile(config,JSON.stringify({endpoint:"https://"+queueHost,profiles:[profile],runnerToken:runner,minFreeBytes:64*1024*1024}));
    const stamp=()=>writeFile(game,Date.now()+":0").catch(()=>{});
    await stamp();const timer=setInterval(stamp,2000);
    metric={wake,claims:0,stages:0,finishes:0};
    try{
      const env={...process.env,MUSICBOX_WINDOWS_WAKE_HINTS:wake?"1":"0",MUSICBOX_WINDOWS_WAKE_DURABLE_V3:durable?"1":"0",MUSICBOX_WINDOWS_WAKE_IDLE_CHECK_V3:durable&&!demand?"1":"0",MUSICBOX_WINDOWS_WAKE_DEMAND_V1:demand?"1":"0"};
      child=spawn(process.execPath,["--import",pathToFileURL(preload).href,join(clientDir,"runner.mjs"),config,"--windows-service"],{cwd:dir,env,stdio:["ignore","ignore","pipe"]});observe(child);
      await ready(()=>metric.initial);
      // A settled initial/connection check makes the comparison about real idle
      // wake, not about one scenario believing startup is the enqueue signal.
      await delay(900);
      if(wake){
        const state=()=>fetch(origin+"/__qa_state").then(r=>r.json());
        const connected=await ready(async()=>{const s=await state();return s.sockets>0&&s;},6000);
        await delay(11500);
        const after=await state();
        assert.equal(after.sockets,connected.sockets,"socket must survive hibernation in the actual queue class");
        assert.notEqual(after.instance,connected.instance,"native Workerd did not reconstruct the queue instance");
        metric.hibernated=true;
      }
      if(idleBench){
        const state=()=>fetch(origin+"/__qa_state").then(r=>r.json());
        const initial=await state();
        if(demand)assert.equal(initial.demand,true);
        const initialClaims=metric.claims,idleStart=performance.now();
        await delay(110000);
        const final=await state();
        if(demand)assert.equal(final.at,initial.at,"demand must not refresh idle presence");
        else assert.notEqual(final.at,initial.at,"baseline refreshes idle presence");
        const claims=metric.claims-initialClaims,idleFrames=logs.split("QA_IDLE_CHECK").length-1;
        console.log("idle benchmark "+JSON.stringify({mode:idleMode,elapsedMs:Math.round(performance.now()-idleStart),claims,idleFrames,presenceChanged:initial.at!==final.at}));
        assert.equal(claims,durable?0:3);
        assert.equal(idleFrames,durable?3:0);
      }
      const start=performance.now();
      const queued=await request("enqueue",{link:"https://upload.wikimedia.org/wikipedia/commons/a/ab/musicbox-qa-qa"+index+".wav",title:"Generated QA tone",rights:true});
      const completed=await ready(async()=>{const v=await request("list");return v.items.find(x=>x.id===queued.id&&x.state==="completed");},wake?12000:46000);
      assert.equal(completed.id,metric.claimId);assert(staged());
      const replay=await request("enqueue",{link:"https://upload.wikimedia.org/wikipedia/commons/a/ab/musicbox-qa-qa"+index+".wav",title:"Generated QA tone",rights:true});
      assert.equal(replay.id,completed.id);assert.equal(replay.state,"completed");assert.equal(replay.existing,true);assert(staged());
      summary.push({wakeEnabled:wake,claimMs:Math.round(metric.claim-start),completionMs:Math.round(performance.now()-start),...Object.fromEntries(["claims","stages","finishes","bytes","hibernated"].map(k=>[k,metric[k]]))});
      console.log("fixture scenario "+JSON.stringify(summary.at(-1)));
    }finally{clearInterval(timer);await stop(child);}
  }
  if(!idleBench){assert(summary[0].claimMs>20000);assert(summary[1].claimMs<10000);assert(summary[1].claimMs<summary[0].claimMs);}
  console.log(JSON.stringify({summary,realWorkerd:true,realFfmpeg:true,isolatedTestSignal:true,windowsServiceModeOnLinux:true,syntheticPublisher:true,production:false},null,2));
}finally{
  await stop(child);await stop(runtime);
  if(proxy?.listening){proxy.closeAllConnections();await new Promise(r=>proxy.close(r));}
  assert.equal(dirname(resolve(tmp)),resolve(tmpdir()));assert(basename(tmp).startsWith("mb-window-event-chain-"));
  await rm(tmp,{recursive:true,force:true});
}
