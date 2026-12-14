import test from "node:test";
import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {execFileSync,spawn} from "node:child_process";
import {copyFile,link,mkdir,mkdtemp,readFile,readdir,rm,writeFile} from "node:fs/promises";
import {tmpdir} from "node:os";
import path from "node:path";
import {setTimeout as delay} from "node:timers/promises";
import {fileURLToPath,pathToFileURL} from "node:url";

const sha=(algo,bytes)=>createHash(algo).update(bytes).digest("hex");
const queue="https://musicbox-sync.stefanovillaggio8.workers.dev";
const publisher="https://musicbox-dal-telefono.stefanovillaggio8.workers.dev";
const asset="https://upload.wikimedia.org/wikipedia/commons/a/a0/MusicBox-QA-test.wav";
const profile="MusicBox QA",id="b".repeat(40);
const runnerToken="synthetic-windows-qa-token-not-a-real-credential";
const bootContract="musicbox-lease-upload-v1";
const track={title:"Music Box QA original",artists:["Music Box QA"],durationMs:1500};

async function writeJSON(file,value){await writeFile(file,JSON.stringify(value));}

test("Windows service runner defers Spotify completion until it can read back the MP3; retry never uploads it again",
  {skip:process.platform!=="win32",timeout:35000}, async ()=>{
  const dir=await mkdtemp(path.join(tmpdir(),"mb-spotify-win-readback-"));
  const app=path.join(dir,"app"),jobs=path.join(dir,"jobs"),config=path.join(dir,"config.json");
  const source=path.join(dir,"source.wav"),bytesFile=path.join(dir,"publisher.mp3");
  const stageFile=path.join(dir,"staged"),finishFile=path.join(dir,"published"),net=path.join(dir,"network.mjs");
  const repo=fileURLToPath(new URL("../cloud/musicbox-sync/",import.meta.url));
  const tools=process.env.MB_TEST_FFMPEG||"ffmpeg.exe";
  let child;
  async function stop(){
    if(child&&child.exitCode===null&&child.signalCode===null)await new Promise(r=>{child.once("close",r);child.kill();});
  }
  async function run(pass){
    const final=path.join(dir,"state-"+pass+".json");
    child=spawn(process.execPath,["--import",pathToFileURL(net).href,path.join(app,"runner.mjs"),config,"--windows-service"],
      {windowsHide:true,env:{...process.env,MBOX_READBACK_FIXTURE:JSON.stringify({pass,final,source,bytesFile,stageFile,finishFile,
        id,profile,track,runnerToken,queue,publisher,asset,bootContract})},stdio:["ignore","ignore","pipe"]});
    let stderr="";child.stderr.on("data",b=>{stderr+=b;});
    for(let i=0;i<130;i++){
      await writeFile(path.join(jobs,"gaming-status"),Date.now()+":0");
      try {const result=JSON.parse(await readFile(final,"utf8")); await stop(); return result;} catch{}
      if(child.exitCode!==null)break;
      await delay(80);
    }
    throw Error(stderr||"Windows fixture did not settle on pass "+pass);
  }
  try{
    await mkdir(app);await mkdir(jobs);
    for(const f of (await readdir(repo)).filter(f=>f.endsWith(".mjs")))await copyFile(path.join(repo,f),path.join(app,f));
    // Stage only hard links to the already installed test binaries, never replace them or read the live service folder.
    const ff=path.isAbsolute(tools)?tools:execFileSync("where.exe",[tools],{windowsHide:true,encoding:"utf8"}).split(/\r?\n/)[0].trim();
    const probe=path.join(path.dirname(ff),"ffprobe.exe");
    await link(ff,path.join(app,"ffmpeg.exe"));
    await link(probe,path.join(app,"ffprobe.exe"));
    execFileSync(ff,["-hide_banner","-nostdin","-loglevel","error","-f","lavfi","-i","sine=frequency=523:sample_rate=44100:duration=1.5",source],
      {windowsHide:true,stdio:"ignore"});
    const original=await readFile(source);
    await writeJSON(config,{endpoint:queue,runnerToken,profiles:[profile],minFreeBytes:64*1024*1024});
    await writeJSON(path.join(jobs,sha("sha256",profile).slice(0,16)+"-"+id+"-1.lookup.json"),{status:"ready",authorized:{
      license:"CC0-1.0",licenseUrl:"https://creativecommons.org/publicdomain/zero/1.0/",credit:"",confidence:100,
      sourceUrl:"https://commons.wikimedia.org/wiki/File:MusicBox-QA-test.wav",url:asset,sha1:sha("sha1",original)}});
    const preload=String.raw`
import assert from "node:assert/strict";
import fs from "node:fs";
import {createHash} from "node:crypto";
const f=JSON.parse(process.env.MBOX_READBACK_FIXTURE);
const digest=b=>createHash("sha256").update(b).digest("hex");
const job={id:f.id,kind:"manual-batch",batchOrigin:"spotify-embed",lease:"isolated-windows-spotify-lease-001"};
const calls=[],results=[];
globalThis.fetch=async (href,o={})=>{
  const u=new URL(href);
  if(u.pathname==="/health"&&[f.queue,f.publisher].includes(u.origin))return Response.json({scopedRunnerContract:f.bootContract});
  if(u.href===f.asset){
    assert.equal(f.pass,1,"accepted MP3 must not fetch the original again");
    calls.push("original");
    return new Response(fs.readFileSync(f.source));
  }
  if(u.origin===f.queue&&u.pathname==="/v1"){
    assert.equal(o.headers.authorization,"Bearer "+f.runnerToken);
    const v=JSON.parse(o.body); assert.equal(v.profile,f.profile);
    assert.equal(v.nativeFenceVersion,1);
    if(v.action==="claim"){assert.equal(v.spotifyEmbedBatchVersion,1);return Response.json({ok:true,job});}
    if(v.action==="batch-read")return Response.json({ok:true,plan:{origin:"spotify-embed",total:3},
      tracks:[{...f.track,position:1},{...f.track,position:2},{...f.track,position:3,title:"Unavailable",unavailable:true}],
      results:[null,null,null],next:null});
    if(v.action==="publish-grant"){assert.equal(v.position,1);assert.equal(f.pass,1);calls.push("grant-"+v.phase);return Response.json({ok:true,contract:f.bootContract,token:"synthetic-scoped-grant-never-sent-to-live-origin",expires:Date.now()+20000});}
    if(v.action==="batch-result")results.push({position:v.position,...v.result});
    if(v.action==="finish")fs.writeFileSync(f.final,JSON.stringify({v,calls,results}));
    return Response.json({ok:true});
  }
  if(u.origin===f.publisher&&u.pathname==="/aggiungi"){
    assert.equal(f.pass,1,"retry must not stage or finish again");
    assert.equal(u.searchParams.get("profilo"),f.profile);
    if(u.searchParams.get("phase")==="stage"){
      assert.equal(fs.existsSync(f.stageFile),false);
      const bytes=Buffer.from(JSON.parse(o.body).content,"base64");
      assert.equal(o.headers["x-mb-upload-sha256"],digest(bytes));
      fs.writeFileSync(f.stageFile,"one stage");fs.writeFileSync(f.bytesFile,bytes);calls.push("stage");
      return Response.json({ok:true,ticket:"synthetic-ticket-for-qa",until:Date.now()+20000});
    }
    assert.equal(o.body,"synthetic-ticket-for-qa");
    assert.equal(fs.existsSync(f.finishFile),false);
    fs.writeFileSync(f.finishFile,"one finish");calls.push("publish");return Response.json({ok:true,trackId:"b-track-42"});
  }
  if(u.origin==="https://raw.githubusercontent.com"&&u.pathname.endsWith("/track-42.mp3")){
    const bytes=fs.readFileSync(f.bytesFile);
    assert.equal(u.searchParams.get("receipt"),digest(bytes));
    calls.push("readback");
    return f.pass===1?new Response(null,{status:404}):new Response(bytes,{headers:{"content-type":"audio/mpeg","content-length":bytes.length}});
  }
  assert.fail("Blocked unrecognised fixture request: "+u.hostname+u.pathname);
};
`
    await writeFile(net,preload);
    const first=await run(1);
    assert.equal(first.v.ok,false,"publisher acceptance alone must not finish the Spotify import");
    assert.equal(first.v.retry,true);
    assert.deepEqual(first.calls,["original","grant-stage","stage","grant-finish","publish","readback"]);
    assert.deepEqual(first.results,[]);
    const second=await run(2);
    assert.equal(second.v.ok,true);
    assert.deepEqual(second.calls,["readback"]);
    assert.deepEqual(second.results.map(x=>[x.position,x.state,x.trackId||null]),
      [[1,"published","b-track-42"],[2,"published","b-track-42"],[3,"review",null]]);
    assert.match(second.v.detail,/2 disponibili · 1 da rivedere/);
    execFileSync(ff,["-hide_banner","-nostdin","-loglevel","error","-xerror","-i",bytesFile,"-map","0:a:0","-f","null","-"],
      {windowsHide:true,stdio:"ignore"});
  }finally{
    await stop();
    if(path.dirname(path.resolve(dir))===path.resolve(tmpdir())&&path.basename(dir).startsWith("mb-spotify-win-readback-"))
      await rm(dir,{recursive:true});
  }
});
