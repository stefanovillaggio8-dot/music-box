import { test } from "node:test";
import { createHash } from "node:crypto";
import assert from "node:assert/strict";
import { mkdir, mkdtemp, writeFile, rm, readFile, readdir, rename, unlink } from "node:fs/promises";
import { spawn, execFileSync } from "node:child_process";
import path from "node:path";
import { tmpdir } from "node:os";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath, pathToFileURL } from "node:url";

for(const fixture of ["unavailable","filled-after-claim"]){
  test("runner pauses on disk status "+fixture+" without fetching or publishing audio",async ()=>{
    const dir=await mkdtemp(path.join(tmpdir(),"mb-runner-check-"));
    const childPath=fileURLToPath(new URL("../cloud/musicbox-sync/runner.mjs",import.meta.url));
    const setup=path.join(dir,"disk.mjs"),config=path.join(dir,"config.json"),result=path.join(dir,"state.json");
    let child;
    try{
      await writeFile(config,JSON.stringify({endpoint:"https://musicbox-sync.test.workers.dev",profiles:["Fixture"],
        runnerToken:"fixture",publishKey:"fixture",authorizedHosts:["media.example.test"],convertWhileGaming:true,
        minFreeBytes:64*1024*1024}));
      const pre=fixture==="unavailable";
      await writeFile(setup,`
        import fs from "node:fs";
        import { syncBuiltinESMExports } from "node:module";
        import assert from "node:assert/strict";
        let reads=0,calls=[];
        fs.promises.statfs=async (_p,options)=>{
          assert.equal(options.bigint,true);
          if(${pre})throw Object.assign(Error("test"),{code:"EIO"});
          return {bsize:4096n,bavail:++reads===1?16640n:0n};
        };
        syncBuiltinESMExports();
        globalThis.fetch=async (href,o={})=>{
          assert.equal(new URL(href).hostname,"musicbox-sync.test.workers.dev");
          const v=JSON.parse(o.body); assert.equal(v.profile,"Fixture");
          calls.push(v.action);
          if(v.action==="claim")return Response.json({ok:true,job:{id:"a".repeat(40),lease:"fixture",
            link:"https://media.example.test/authorized.wav",title:"Fixture"}});
          fs.writeFileSync(${JSON.stringify(result)},JSON.stringify({v,calls,reads}));
          return Response.json({ok:true});
        };
      `);
      child=spawn(process.execPath,["--import",pathToFileURL(setup).href,childPath,config],
        {windowsHide:true,stdio:["ignore","ignore","pipe"]});
      let errs="",out;
      child.stderr.on("data",x=>errs+=x);
      for(let i=0;i<80;i++){
        try{out=JSON.parse(await readFile(result,"utf8"));break;}catch{}
        if(child.exitCode!==null)break;
        await sleep(100);
      }
      assert(out,errs||"Disk status not reported");
      assert.deepEqual(out.calls,pre?["heartbeat"]:["claim","finish"]);
      assert.equal(out.v.storage,true);
      if(!pre){
        assert.equal(out.v.paused,true);
        assert.equal(out.v.lease,"fixture");
        assert.match(out.v.detail,/Spazio libero insufficiente/);
      }
      assert.deepEqual(await readdir(path.join(dir,"jobs")),[]);
    }finally{
      if(child?.exitCode===null)await new Promise(r=>{child.once("close",r);child.kill();});
      if(path.dirname(path.resolve(dir))===path.resolve(tmpdir())&&path.basename(dir).startsWith("mb-runner-check-"))await rm(dir,{recursive:true,force:true});
    }
  });
}

test("Windows runner converts an original fixture with FFmpeg, publishes for the exact profile",async t=>{
  let ffmpeg=process.env.MB_TEST_FFMPEG||"ffmpeg";
  try{execFileSync(ffmpeg,["-version"],{stdio:"ignore",windowsHide:true});}
  catch{return t.skip("FFmpeg non disponibile");}
  const dir=await mkdtemp(path.join(tmpdir(),"mb-runner-check-"));
  const childPath=fileURLToPath(new URL("../cloud/musicbox-sync/runner.mjs",import.meta.url));
  const setup=path.join(dir,"fake-network.mjs"),config=path.join(dir,"config.json"),result=path.join(dir,"result.json");
  const source=path.join(dir,"original.wav");
  const profile="Damiano",id="b".repeat(40);
  let child;
  try{
    execFileSync(ffmpeg,["-hide_banner","-loglevel","error","-f","lavfi","-i","sine=frequency=440:duration=1",source],{windowsHide:true});
    await writeFile(config,JSON.stringify({endpoint:"https://musicbox-sync.test.workers.dev",profiles:[profile],
      runnerToken:"fixture",publishKey:"fixture",authorizedHosts:["media.example.test"],convertWhileGaming:true,ffmpeg}));
    await writeFile(setup,`
      import fs from "node:fs";
      import assert from "node:assert/strict";
      const root=${JSON.stringify(dir)};
      const filepath=${JSON.stringify(source)};
      let calls=[],published=false;
      globalThis.fetch=async (href,o={})=>{
        const url=new URL(href);
        if(url.hostname==="musicbox-sync.test.workers.dev"){
          const v=JSON.parse(o.body); assert.equal(v.profile,"Damiano");
          calls.push(v.action+":"+String(v.phase||""));
          if(v.action==="claim")return Response.json({ok:true,job:{id:${JSON.stringify(id)},lease:"fixture",link:"https://media.example.test/authorized.wav",title:"Originale di prova"}});
          if(v.action==="finish"){
            fs.writeFileSync(${JSON.stringify(result)},JSON.stringify({ok:v.ok,published,calls,detail:v.detail}));
          }
          return Response.json({ok:true});
        }
        if(url.hostname==="media.example.test")return new Response(fs.readFileSync(filepath));
        assert.equal(url.hostname,"musicbox-dal-telefono.stefanovillaggio8.workers.dev");
        assert.equal(url.searchParams.get("profilo"),"Damiano");
        assert.equal(o.redirect,"error");
        if(url.searchParams.get("phase")==="stage"){
          const bytes=Buffer.from(JSON.parse(o.body).content,"base64");
          assert(bytes.length>1000);
          assert.equal(bytes.subarray(0,3).toString(),"ID3");
          assert(bytes.includes(Buffer.from("Originale di prova")));
          calls.push("stage");
          return Response.json({ok:true,ticket:"fixture-ticket"});
        }
        assert.equal(o.body,"fixture-ticket");
        calls.push("publish");published=true;
        return Response.json({ok:true});
      };
    `);
    child=spawn(process.execPath,["--import",pathToFileURL(setup).href,childPath,config],{windowsHide:true,stdio:["ignore","ignore","pipe"]});
    let stderr="";child.stderr.on("data",x=>stderr+=x);
    const stop=Date.now()+14000;
    let r;
    while(Date.now()<stop){
      try{r=JSON.parse(await readFile(result,"utf8"));break;}catch{}
      if(child.exitCode!==null)break;
      await sleep(100);
    }
    assert(r,stderr||"Il runner non ha completato la prova");
    assert.equal(r.ok,true,JSON.stringify(r));
    assert.equal(r.published,true);
    assert.deepEqual(r.calls,["claim:","progress:conversion","progress:publish","stage","publish","finish:"]);
  }finally{
    if(child&&child.exitCode===null){await new Promise(r=>{child.once("close",r);child.kill();});}
    if(path.dirname(path.resolve(dir))===path.resolve(tmpdir())&&path.basename(dir).startsWith("mb-runner-check-"))await rm(dir,{recursive:true,force:true});
  }
});

test("live licensed discovery plus native MP3 conversion resumes without resending the accepted file",{
  skip:process.env.MB_LIVE_COMMONS!=="1"
},async ()=>{
  const dir=await mkdtemp(path.join(tmpdir(),"mb-runner-check-"));
  const runner=fileURLToPath(new URL("../cloud/musicbox-sync/runner.mjs",import.meta.url));
  const settings=path.join(dir,"config.json"),preload=path.join(dir,"network.mjs");
  const checkpoint=path.join(dir,"checkpoint"),done=path.join(dir,"done.json"),payload=path.join(dir,"result.mp3");
  const ffmpeg=process.env.MB_TEST_FFMPEG||"ffmpeg";
  const isBY=process.env.MB_LIVE_BY==="1";
  const embed=process.env.MB_LIVE_EMBED==="1";
  const fixture=isBY?{position:1,title:"Wiki tune",artists:["ABAL1412"],durationMs:9577}:
    {position:1,title:"Comma",artists:["PierreLa"],durationMs:8000};
  const next=async (file,child)=>{
    for(let i=0;i<320;i++){
      const state=await readFile(file,"utf8").catch(()=>null);
      if(state!==null)return state;
      if(child.exitCode!==null)break;
      await sleep(100);
    }
    throw Error("Batch checkpoint not found");
  };
  let child;
  const stop=async()=>{if(child?.exitCode===null)await new Promise(r=>{child.once("close",r);child.kill();});};
  try{
    await writeFile(settings,JSON.stringify({endpoint:"https://musicbox-sync.test.workers.dev",profiles:["Fixture"],
      runnerToken:"fixture",publishKey:"fixture",authorizedHosts:["upload.wikimedia.org"],convertWhileGaming:true,ffmpeg}));
    await writeFile(preload,`
      import fs from "node:fs";
      import assert from "node:assert/strict";
      const original=globalThis.fetch;
      const real=["commons.wikimedia.org","upload.wikimedia.org"];
      const p=process.env.MB_BATCH_PASS, job={id:"a".repeat(40),kind:"manual-batch",lease:"fixture", ...(${embed}?{batchOrigin:"spotify-embed"}:{})};
      const rows=[];
      globalThis.fetch=async (href,o={})=>{
        const url=new URL(href);
        if(real.includes(url.hostname)){assert.equal(p,"1");return original(href,o);}
        if(url.hostname==="musicbox-sync.test.workers.dev"){
          const v=JSON.parse(o.body); assert.equal(v.profile,"Fixture");
          if(v.action==="claim"){assert.equal(v.spotifyEmbedBatchVersion,1);return Response.json({ok:true,job});}
          if(v.action==="batch-read")return Response.json({ok:true,
            plan:{origin:${JSON.stringify(embed?"spotify-embed":"manual")},total:2},tracks:[${JSON.stringify(fixture)},${JSON.stringify({...fixture,position:2})}],
            results:[null,null],next:null});
          if(v.action==="batch-result"){
            if(p==="1")return Response.json({ok:false},{status:503});
            rows.push({position:v.position,...v.result});assert.equal(v.result.trackId,"b-track-42");
          }
          if(v.action==="finish"){
            if(p==="1"){assert.equal(v.retry,true);fs.writeFileSync(${JSON.stringify(checkpoint)},"interrupted");}
            else fs.writeFileSync(${JSON.stringify(done)},JSON.stringify({row:rows[0],rows,ok:v.ok}));
          }
          return Response.json({ok:true});
        }
        assert.equal(url.hostname,"musicbox-dal-telefono.stefanovillaggio8.workers.dev");
        assert.equal(p,"1");
        if(url.searchParams.get("phase")==="stage"){
          fs.writeFileSync(${JSON.stringify(payload)},Buffer.from(JSON.parse(o.body).content,"base64"));
          return Response.json({ok:true,ticket:"fixture-ticket",until:Date.now()+10000});
        }
        assert.equal(o.body,"fixture-ticket");
        return Response.json({ok:true,numero:42});
      };
    `);
    const start=pass=>spawn(process.execPath,["--import",pathToFileURL(preload).href,runner,settings],
      {windowsHide:true,env:{...process.env,MB_BATCH_PASS:String(pass)},stdio:"ignore"});
    child=start(1);
    await next(checkpoint,child);
    await stop();
    // Power-loss recovery: the complete receipt reached disk, but its final
    // rename and the temporary audio were not available after restart.
    const jobs=path.join(dir,"jobs"),names=await readdir(jobs);
    const receipt=names.find(x=>x.endsWith(".receipt.json"));
    assert(receipt);
    await rename(path.join(jobs,receipt),path.join(jobs,receipt+".tmp"));
    for(const name of names.filter(x=>x.endsWith(".source")||x.endsWith(".mp3")))
      await unlink(path.join(jobs,name));
    child=start(2);
    const outcome=JSON.parse(await next(done,child));
    assert.equal(outcome.ok,true);
    assert.equal(outcome.row.state,"published");
    assert.deepEqual(outcome.rows.map(x=>x.position),[1,2]);
    assert.match(outcome.rows[1].detail,/Riutilizzato/);
    const probe=path.isAbsolute(ffmpeg)?path.join(path.dirname(ffmpeg),process.platform==="win32"?"ffprobe.exe":"ffprobe"):"ffprobe";
    const audio=JSON.parse(execFileSync(probe,["-v","error","-show_entries","format=duration:format_tags=title,artist,copyright,comment",
      "-of","json",payload],{windowsHide:true,encoding:"utf8"})).format;
    assert(Math.abs(Number(audio.duration)-fixture.durationMs/1000)<.2);
    assert.equal(audio.tags.title,fixture.title);
    assert.equal(audio.tags.artist,fixture.artists[0]);
    assert.equal(audio.tags.copyright,isBY?"CC-BY-4.0":"CC0-1.0");
    assert.equal(outcome.row.attribution.license,audio.tags.copyright);
    assert(audio.tags.comment.includes(outcome.row.attribution.licenseUrl));
    assert(audio.tags.comment.includes(outcome.row.attribution.sourceUrl));
    assert(audio.tags.comment.includes("Converted to MP3"));
    if(isBY)assert(audio.tags.comment.includes(outcome.row.attribution.credit));
  }finally{
    await stop();
    if(path.dirname(path.resolve(dir))===path.resolve(tmpdir())&&path.basename(dir).startsWith("mb-runner-check-"))await rm(dir,{recursive:true,force:true});
  }
});

test("runner aborts its in-flight download on game launch and resumes claims after game exit",async ()=>{
  const dir=await mkdtemp(path.join(tmpdir(),"mb-runner-check-"));
  const childPath=fileURLToPath(new URL("../cloud/musicbox-sync/runner.mjs",import.meta.url));
  const setup=path.join(dir,"gaming.mjs"), config=path.join(dir,"config.json"), result=path.join(dir,"state.json");
  let child;
  try{
    await writeFile(config,JSON.stringify({endpoint:"https://musicbox-sync.test.workers.dev",profiles:["Fixture"],
      runnerToken:"fixture",publishKey:"fixture",authorizedHosts:["media.example.test"]}));
    await writeFile(setup,`
      import fs from "node:fs";
      import cp from "node:child_process";
      import timers from "node:timers/promises";
      import { syncBuiltinESMExports } from "node:module";
      import assert from "node:assert/strict";
      Object.defineProperty(process,"platform",{value:"win32"});
      let game=false, claims=0, calls=[], failures=[];
      const tick=globalThis.setInterval,delay=timers.setTimeout;
      globalThis.setInterval=(cb,ms)=>tick(cb,ms===4000?50:ms);
      timers.setTimeout=(ms,...args)=>delay(ms===6000?60:ms,...args);
      cp.execFile=(program,args,opts,cb)=>{
        assert.equal(program,"tasklist.exe");
        // Exercise the real promisified tasklist parser without opening a game.
        queueMicrotask(()=>cb(null, game ? '"RocketLeague.exe","42","Console","1","42 K"' : '"node.exe","43","Console","1","42 K"'));
      };
      const execImpl=cp.execFile;
      const custom=Symbol.for("nodejs.util.promisify.custom");
      execImpl[custom]=(...args)=>new Promise((resolve,reject)=>execImpl(...args,(error,stdout)=>error?reject(error):resolve({stdout})));
      syncBuiltinESMExports();
      globalThis.fetch=async (href,o={})=>{
        const url=new URL(href);
        if(url.hostname==="media.example.test"){
          calls.push("download");
          game=true;
          return new Promise((resolve,reject)=>o.signal.addEventListener("abort",()=>reject(o.signal.reason),{once:true}));
        }
        assert.equal(url.hostname,"musicbox-sync.test.workers.dev");
        const v=JSON.parse(o.body); calls.push(v.action);
        if(v.action==="finish"){
          assert.equal(v.paused,true);
          assert.equal(v.storage,undefined);
          failures.push(v);
        }
        if(v.action==="heartbeat"){
          assert.equal(v.gaming,true);
          game=false;
        }
        if(v.action==="claim"){
          if(++claims===1)return Response.json({ok:true,job:{id:"a".repeat(40),lease:"fixture",
            link:"https://media.example.test/test.wav",title:"Fixture"}});
          fs.writeFileSync(${JSON.stringify(result)},JSON.stringify({calls,failures}));
        }
        return Response.json({ok:true});
      };
    `);
    child=spawn(process.execPath,["--import",pathToFileURL(setup).href,childPath,config],
      {windowsHide:true,stdio:["ignore","ignore","pipe"]});
    let errors="",state;
    child.stderr.on("data",x=>errors+=x);
    for(let i=0;i<60;i++){
      try{state=JSON.parse(await readFile(result,"utf8"));break;}catch{}
      if(child.exitCode!==null)break;
      await sleep(100);
    }
    assert(state,errors||"No resumed claim");
    assert.deepEqual(state.calls.filter(x=>x!=="progress"),["claim","download","finish","heartbeat","claim"]);
    assert.equal(state.failures.length,1);
  }finally{
    if(child?.exitCode===null)await new Promise(r=>{child.once("close",r);child.kill();});
    if(path.dirname(path.resolve(dir))===path.resolve(tmpdir())&&path.basename(dir).startsWith("mb-runner-check-"))await rm(dir,{recursive:true,force:true});
  }
});


for(const accepted of [false,true]){
  test('legacy discovery cache with derivative source '+(accepted?'only reconciles its durable receipt':'never starts a fresh upload'),async()=>{
    const dir=await mkdtemp(path.join(tmpdir(),'mb-runner-check-'));
    const runner=fileURLToPath(new URL('../cloud/musicbox-sync/runner.mjs',import.meta.url));
    const settings=path.join(dir,'config.json'),preload=path.join(dir,'network.mjs');
    const done=path.join(dir,'done.json'),profile='Fixture',id='a'.repeat(40);
    const jobs=path.join(dir,'jobs'),prefix=path.join(jobs,createHash('sha256').update(profile).digest('hex').slice(0,16)+'-'+id+'-1');
    let child;
    try{
      await mkdir(jobs);
      await writeFile(prefix+'.lookup.json',JSON.stringify({status:'ready',authorized:{
        license:'CC0-1.0',licenseUrl:'https://creativecommons.org/publicdomain/zero/1.0/',credit:'',
        sourceUrl:'https://commons.wikimedia.org/wiki/File:Aria_Blu.ogg',
        url:'https://upload.wikimedia.org/wikipedia/commons/c/c2/Aria_Blu_(reaction_video).ogg',
        sha1:'c'.repeat(40),confidence:100
      }}));
      await writeFile(prefix+'.mp3','old partial work with unknown provenance');
      // A flushed local receipt was already accepted by the existing publisher.
      if(accepted)await writeFile(prefix+'.receipt.json.tmp',JSON.stringify({sha256:'f'.repeat(64),accepted:42,trackId:'b-track-42'}));
      await writeFile(settings,JSON.stringify({endpoint:'https://musicbox-sync.test.workers.dev',profiles:[profile],
        runnerToken:'fixture',publishKey:'fixture',authorizedHosts:['upload.wikimedia.org'],convertWhileGaming:true,minFreeBytes:64*1024*1024}));
      await writeFile(preload,`
        import fs from "node:fs";
        let once=false,result,nonQueue=[];
        globalThis.fetch=async (href,o={})=>{
          const url=new URL(href);
          if(url.hostname!=="musicbox-sync.test.workers.dev"){
            nonQueue.push(url.hostname);return Response.json({ok:false},{status:403});
          }
          const v=JSON.parse(o.body);
          if(v.action==="claim"){const job=once?null:{id:${JSON.stringify(id)},lease:"fixture",kind:"manual-batch"};once=true;return Response.json({ok:true,job});}
          if(v.action==="batch-read")return Response.json({ok:true,plan:{origin:"manual",total:1},
            tracks:[{position:1,title:"Aria Blu",artists:["Giulia"],durationMs:210000}],results:[null],next:null});
          if(v.action==="batch-result")result=v.result;
          if(v.action==="finish")fs.writeFileSync(${JSON.stringify(done)},JSON.stringify({ok:v.ok,result,nonQueue}));
          return Response.json({ok:true});
        };
      `);
      child=spawn(process.execPath,['--import',pathToFileURL(preload).href,runner,settings],{windowsHide:true,stdio:'ignore'});
      let outcome;
      for(let i=0;i<80;i++){
        const raw=await readFile(done,'utf8').catch(()=>null);
        if(raw){outcome=JSON.parse(raw);break;}
        if(child.exitCode!==null)break;
        await sleep(100);
      }
      assert(outcome,'job did not settle');
      assert.deepEqual(outcome.nonQueue,[]);
      assert.equal(outcome.ok,true);
      assert.equal(outcome.result.state,accepted?'published':'review');
      if(accepted)assert.equal(outcome.result.trackId,'b-track-42');
      else assert.match(outcome.result.detail,/versione diversa/);
    }finally{
      if(child?.exitCode===null)await new Promise(r=>{child.once('close',r);child.kill();});
      if(path.dirname(path.resolve(dir))===path.resolve(tmpdir())&&path.basename(dir).startsWith('mb-runner-check-'))
        await rm(dir,{recursive:true,force:true});
    }
  });
}

test('video identification in the actual runner never fetches media or publishes without a licensed file',async()=>{
  const dir=await mkdtemp(path.join(tmpdir(),'mb-runner-check-'));
  const runner=fileURLToPath(new URL('../cloud/musicbox-sync/runner.mjs',import.meta.url));
  const settings=path.join(dir,'config.json'),preload=path.join(dir,'network.mjs');
  const done=path.join(dir,'done.json'),profile='Fixture',id='d'.repeat(40);
  let child;
  try{
    await writeFile(settings,JSON.stringify({endpoint:'https://musicbox-sync.test.workers.dev',profiles:[profile],
      runnerToken:'fixture',publishKey:'fixture',authorizedHosts:['upload.wikimedia.org'],convertWhileGaming:true,
      minFreeBytes:64*1024*1024,youtubeDataApiKey:'AIza'+'V'.repeat(35)}));
    await writeFile(preload,`
      import fs from "node:fs";
      import assert from "node:assert/strict";
      const nonQueue=[];
      let once=false,result;
      globalThis.fetch=async (href,o={})=>{
        const url=new URL(href);
        if(url.hostname==="commons.wikimedia.org"){
          nonQueue.push(url.hostname);
          assert.equal(o.headers?.["X-Goog-Api-Key"],undefined);
          return Response.json({query:{pages:[]}});
        }
        if(url.hostname==="youtube.googleapis.com"){
          assert.equal(o.headers["X-Goog-Api-Key"],"AIza"+"V".repeat(35));
          assert.equal(o.redirect,"error");
          assert.equal(url.searchParams.has("key"),false);
          nonQueue.push(url.pathname);
          if(url.pathname.endsWith("/search"))return Response.json({items:[{id:{videoId:"aaaaaaaaaaa"}}]});
          return Response.json({items:[{id:"aaaaaaaaaaa",snippet:{title:"Aria Blu",
            channelTitle:"Giulia - Topic",liveBroadcastContent:"none"},
            status:{privacyStatus:"public"},contentDetails:{duration:"PT3M30S"}}]});
        }
        if(url.hostname!=="musicbox-sync.test.workers.dev"){
          nonQueue.push("unexpected-media-or-publisher");
          throw Error("No media or publisher request is allowed by this fixture");
        }
        const v=JSON.parse(o.body);
        assert.equal(v.profile,${JSON.stringify(profile)});
        if(v.action==="claim"){const job=once?null:{id:${JSON.stringify(id)},lease:"fixture",kind:"manual-batch"};once=true;return Response.json({ok:true,job});}
        if(v.action==="batch-read")return Response.json({ok:true,plan:{origin:"manual",total:1},
          tracks:[{position:1,title:"Aria Blu",artists:["Giulia"],durationMs:210000}],results:[null],next:null});
        if(v.action==="batch-result")result=v.result;
        if(v.action==="finish")fs.writeFileSync(${JSON.stringify(done)},JSON.stringify({ok:v.ok,result,nonQueue}));
        return Response.json({ok:true});
      };
    `);
    child=spawn(process.execPath,['--import',pathToFileURL(preload).href,runner,settings],{windowsHide:true,stdio:'ignore'});
    let outcome;
    for(let i=0;i<80;i++){
      const raw=await readFile(done,'utf8').catch(()=>null);
      if(raw){outcome=JSON.parse(raw);break;}
      if(child.exitCode!==null)break;
      await sleep(100);
    }
    assert(outcome,'job did not settle');
    assert.deepEqual(outcome.nonQueue,['commons.wikimedia.org','commons.wikimedia.org','/youtube/v3/search','/youtube/v3/videos']);
    assert.equal(outcome.ok,true);
    assert.deepEqual(outcome.result,{state:'review',reason:'source',detail:'Video corrispondente trovato; nessun file audio verificato per la pubblicazione.'});
    assert.doesNotMatch(JSON.stringify(outcome.result),/youtube|AIza|aaaaaaaaaaa/i);
  }finally{
    if(child?.exitCode===null)await new Promise(r=>{child.once('close',r);child.kill();});
    if(path.dirname(path.resolve(dir))===path.resolve(tmpdir())&&path.basename(dir).startsWith('mb-runner-check-'))
      await rm(dir,{recursive:true,force:true});
  }
});
