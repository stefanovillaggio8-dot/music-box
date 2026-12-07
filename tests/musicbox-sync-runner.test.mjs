import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdir, mkdtemp, writeFile, rm, readFile } from "node:fs/promises";
import { spawn, execFileSync } from "node:child_process";
import path from "node:path";
import { tmpdir } from "node:os";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath, pathToFileURL } from "node:url";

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
