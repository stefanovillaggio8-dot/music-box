import test from "node:test";
import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {createServer} from "node:http";
import {execFileSync,spawn} from "node:child_process";
import {copyFile,link,mkdir,mkdtemp,readFile,readdir,rename,rm,writeFile} from "node:fs/promises";
import {tmpdir} from "node:os";
import path from "node:path";
import {setTimeout as delay} from "node:timers/promises";
import {fileURLToPath,pathToFileURL} from "node:url";
import worker,{SyncQueue,checkPublisherGrant} from "../cloud/musicbox-sync/worker.mjs";
import {pinnedLicensedSeed,pinnedLicensedSource} from "../cloud/musicbox-sync/licensed-audio-policy.mjs";

const hash=b=>createHash("sha256").update(b).digest("hex");
const key=n=>Buffer.alloc(32,n).toString("base64url");
const qa="QA", paired=key(32), service=key(33), start="https://musicbox-sync.stefanovillaggio8.workers.dev";
const publisher="https://musicbox-dal-telefono.stefanovillaggio8.workers.dev";
const raw="https://raw.githubusercontent.com/stefanovillaggio8-dot/music-box-brani/main/songs/";
const id="Q".repeat(22), canonical="https://open.spotify.com/playlist/"+id, contract="musicbox-lease-upload-v1";
const tracks=["5RTePJhUghQZNhUF9MsI5a","2eTGVZQNS8JTFJbJBeuicV"].map(id=>({id,...pinnedLicensedSeed(id)}));
const known=tracks.map(pinnedLicensedSource);
const fixture=[tracks[0],tracks[1],tracks[0],{unavailable:true}].map((r,i)=>({...r,position:i+1}));

test("verified Windows runner converts two licensed recordings, reads back both and preserves a duplicate and missing position",
  {skip:process.platform!=="win32"||process.env.MBOX_LIVE_LICENSED_WINDOWS!=="1",timeout:120000},async()=>{
  const workspace=await mkdtemp(path.join(tmpdir(),"mb-verified-playlist-windows-"));
  const app=path.join(workspace,"app"),jobs=path.join(workspace,"jobs");
  const config=path.join(workspace,"config.json"),preload=path.join(workspace,"fixture-network.mjs");
  const repo=fileURLToPath(new URL("../cloud/musicbox-sync/",import.meta.url));
  let child, server, stderr="", routeError=null, copied=0, readback=0, workerDO;
  const sourceBytes=new Map(), committed=new Map(), pending=new Map(), rows=new Map();
  let providerCalls=0, claims=0, lostAck=false, retryStored=false, restarted=false, recoveryReads=0;
  let chain=Promise.resolve();
  const storage={transaction(fn){
    const run=chain.then(async()=>{
      const next=structuredClone(rows);
      const result=await fn({get:async k=>structuredClone(next.get(k)),put:async(k,v)=>next.set(k,structuredClone(v)),
        delete:async k=>next.delete(k),setAlarm:async()=>{}});
      rows.clear();for(const [k,v] of next)rows.set(k,v);
      return result;
    });
    chain=run.catch(()=>{});return run;
  }};
  const env={PROFILE_TOKENS:JSON.stringify({QA:paired}),BOOT_GRANTS_ENABLED:"true",BOOT_GRANT_KEY:key(34),
    BOOT_RUNNERS:JSON.stringify({windowsqa:{token:service,profiles:[qa]}}),
    PLAYLIST_METADATA_V1:"enabled",PLAYLIST_METADATA_PROFILES:qa,PLAYLIST_METADATA_SOURCE:"trusted-fixture",
    VERIFIED_WINDOWS_SPOTIFY_V1:"enabled",VERIFIED_WINDOWS_SPOTIFY_PROFILES:qa,VERIFIED_WINDOWS_RUNNERS:"windowsqa",
    NATIVE_PUBLISHER_FENCE_V1:"enabled",VERIFIED_WINDOWS_PUBLISHER_CONTRACT:"position-fence-v1",
    PLAYLIST_METADATA_PROVIDER:{getVerifiedPlaylist:async request=>{
      assert.deepEqual(request,{profile:qa,id,link:canonical});providerCalls++;
      return {...request,kind:"playlist",source:"trusted-fixture",complete:true,immutableRevisionProven:true,
        snapshotId:"qa-source-1",title:"Verified Windows QA",total:fixture.length,tracks:fixture};
    }},
    PUBLISHER_PROOF:{lookupCommitted:async scope=>{
      const c=committed.get(scope.position);
      if(!c)return {state:"missing"};
      if(c.revision!==scope.revision||scope.profile!==qa||c.job!==scope.job)return {state:"pending"};
      const verified=await readFile(path.join(workspace,"published-"+scope.position+".mp3"));
      if(hash(verified)!==c.sha256)return {state:"pending"};
      if(restarted&&scope.position===1)recoveryReads++;
      return {state:"published",profile:qa,job:c.job,position:scope.position,revision:c.revision,trackId:c.trackId,audioVerified:true,catalogVerified:true};
    }}};
  workerDO=new SyncQueue({id:{name:qa},storage},env);
  env.QUEUE={idFromName:name=>name,get(name){
    assert.equal(name,qa);return {fetch:(url,init)=>workerDO.fetch(new Request(url,init))};
  }};
  const ff=process.env.MB_TEST_FFMPEG||execFileSync("where.exe",["ffmpeg.exe"],{windowsHide:true,encoding:"utf8"}).split(/\r?\n/)[0].trim();
  async function pairedCall(action,p={}){
    const r=await worker.fetch(new Request(start+"/v1",{method:"POST",
      headers:{authorization:"Bearer "+paired},body:JSON.stringify({profile:qa,action,...p})}),env);
    const data=await r.json();assert(r.ok,JSON.stringify(data));return data;
  }
  async function serve(u,m,headers,payload){
    if(sourceBytes.has(u.href)){copied++;return new Response(sourceBytes.get(u.href));}
    if(u.origin===start&&u.pathname==="/v1"){
      const args=JSON.parse(payload);
      if(args.action==="claim"){assert.equal(args.verifiedWindowsBatchVersion,1);claims++;}
      const result=await worker.fetch(new Request(u,{method:m,headers,body:payload}),env);
      if(args.action==="finish"&&args.retry===true&&result.ok&&lostAck)retryStored=true;
      return result;
    }
    if(u.origin===start&&u.pathname==="/health")return worker.fetch(new Request(u),env);
    if(u.origin===publisher&&u.pathname==="/health")return Response.json({scopedRunnerContract:contract});
    if(u.origin===publisher&&u.pathname==="/aggiungi"){
      const grant=JSON.parse(Buffer.from(headers.get("authorization").split(".")[1],"base64url"));
      assert.equal(grant.sub,qa);assert.equal(u.searchParams.get("profilo"),qa);
      assert.equal(grant.phase,u.searchParams.get("phase"));assert(await checkPublisherGrant(env,grant));
      const position=grant.position;
      assert(position===1||position===2);
      if(grant.phase==="stage"){
        assert.equal(committed.has(position),false);
        const b=Buffer.from(JSON.parse(payload).content,"base64"),sha256=hash(b);
        assert.equal(sha256,grant.sha256);
        const t="fixture-only-ticket-number-"+position;
        pending.set(position,{job:grant.job,revision:grant.fence.revision,sha256,bytes:b,t,trackId:"b-track-"+(80+position)});
        return Response.json({ok:true,ticket:t,until:Date.now()+40000});
      }
      const c=pending.get(position);assert(c);assert.equal(payload.toString(),c.t);assert.equal(hash(c.t),grant.ticketDigest);
      assert.equal(grant.fence.revision,c.revision);
      const target=path.join(workspace,"published-"+position+".mp3");
      await writeFile(target,c.bytes);
      execFileSync(ff,["-hide_banner","-nostdin","-loglevel","error","-xerror","-i",target,"-map","0:a:0","-f","null","-"],{stdio:"ignore",windowsHide:true});
      committed.set(position,c);
      if(position===1&&!lostAck){lostAck=true;return Response.json({ok:false},{status:503});}
      return Response.json({ok:true,trackId:c.trackId});
    }
    if(u.href.startsWith(raw)){
      const c=[...committed.values()].find(c=>u.pathname.endsWith("/"+c.trackId.replace(/^b-/,"")+".mp3"));
      assert(c);assert.equal(c.sha256,u.searchParams.get("receipt"));readback++;
      return new Response(c.bytes,{headers:{"content-type":"audio/mpeg","content-length":c.bytes.length}});
    }
    throw Error("Unexpected route: "+u.hostname+u.pathname);
  }
  try{
    await mkdir(app);await mkdir(jobs);
    for(const f of (await readdir(repo)).filter(f=>f.endsWith(".mjs")))await copyFile(path.join(repo,f),path.join(app,f));
    await link(ff,path.join(app,"ffmpeg.exe"));await link(path.join(path.dirname(ff),"ffprobe.exe"),path.join(app,"ffprobe.exe"));
    for(const source of known){
      const response=await fetch(source.url,{redirect:"error",signal:AbortSignal.timeout(25000)});
      assert.equal(response.status,200);
      const bytes=Buffer.from(await response.arrayBuffer());
      assert.equal(bytes.length,source.bytes);assert.equal(hash(bytes),source.sha256);
      sourceBytes.set(source.url,bytes);
    }
    server=createServer(async(req,res)=>{
      try{
        const payload=[];for await(const chunk of req)payload.push(chunk);
        const headers=new Headers();
        for(const [k,v] of Object.entries(req.headers))if(typeof v==="string")headers.set(k,v);
        const r=await serve(new URL(headers.get("x-qa-target")),req.method,headers,Buffer.concat(payload));
        const out=Buffer.from(await r.arrayBuffer());
        res.writeHead(r.status,Object.fromEntries(r.headers));res.end(out);
      }catch(e){routeError=e;res.writeHead(500);res.end("{}");}
    });
    await new Promise(resolve=>server.listen(0,"127.0.0.1",resolve));
    const local="http://127.0.0.1:"+server.address().port;
    await writeFile(config,JSON.stringify({endpoint:start,runnerToken:service,profiles:[qa],minFreeBytes:64*1024*1024}));
    const network=`
const request=globalThis.fetch;
globalThis.fetch=(href,options={})=>{
  const headers=new Headers(options.headers);
  headers.set("x-qa-target",String(new URL(href)));
  return request(${JSON.stringify(local)}, {...options,headers});
};
`;
    await writeFile(preload,network);
    const preview=await pairedCall("spotify-preview",{link:canonical});assert.equal(preview.preview.verifiedWindowsBatch,true);
    await pairedCall("playlist-metadata-request",{link:canonical,rights:true});await workerDO.alarm();
    const meta=await pairedCall("playlist-metadata-status",{id});assert.equal(meta.job.state,"ready");
    await writeFile(path.join(jobs,"gaming-status"),Date.now()+":0");
    const launch=()=>{
      child=spawn(process.execPath,["--import",pathToFileURL(preload).href,path.join(app,"runner.mjs"),config,"--windows-service"],
        {stdio:["ignore","ignore","pipe"],windowsHide:true});child.stderr.on("data",b=>{stderr+=b});
    };
    launch();
    let last;
    for(let i=0;i<180;i++){
      if(routeError)throw routeError;
      if(retryStored&&!restarted){
        await new Promise(r=>{child.once("close",r);child.kill();});
        assert.equal(path.dirname(jobs),workspace);
        await rename(jobs,path.join(workspace,"previous-qa-spool"));
        await mkdir(jobs);
        restarted=true;
        await delay(10500);
        await writeFile(path.join(jobs,"gaming-status"),Date.now()+":0");
        launch();
      }
      await writeFile(path.join(jobs,"gaming-status"),Date.now()+":0");
      last=await pairedCall("plan-results",{id:meta.job.planId,page:0});
      if(last.outcomes.every(o=>o.state!=="pending"))break;
      assert.equal(child.exitCode,null,stderr);
      await delay(200);
    }
    assert.deepEqual(last.outcomes.map(o=>[o.position,o.state,o.trackId??null]),[
      [1,"published","b-track-81"],[2,"published","b-track-82"],[3,"published","b-track-81"],[4,"unavailable",null]]);
    assert.equal(providerCalls,1);assert(claims>=2);assert(lostAck&&retryStored&&restarted);
    assert.equal(copied,2);assert.equal(committed.size,2);assert.equal(readback,1);assert(recoveryReads>=1);
  }finally{
    if(child&&child.exitCode===null&&child.signalCode===null)await new Promise(r=>{child.once("close",r);child.kill();});
    if(server?.listening)await new Promise(r=>server.close(r));
    if(path.dirname(path.resolve(workspace))===path.resolve(tmpdir())&&path.basename(workspace).startsWith("mb-verified-playlist-windows-"))
      await rm(workspace,{recursive:true});
  }
});
