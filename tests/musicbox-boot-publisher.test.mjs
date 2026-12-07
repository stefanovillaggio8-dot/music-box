import test from "node:test";
import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {assertBootAvailability,bootConfig,bootUploadHeaders,BOOT_CONTRACT,BOOT_PUBLISHER,BOOT_QUEUE} from "../cloud/musicbox-sync/boot-publisher.mjs";
const cfg={endpoint:BOOT_QUEUE,runnerToken:"r".repeat(43),profiles:["Ste"]};
const job={id:"a".repeat(40),lease:"b".repeat(36)};
const base={position:1,sha256:"c".repeat(64),name:"Brano di prova"};
test("boot config rejects publisher keys, untrusted executable/source overrides and arbitrary queue origins",()=>{
  for(const entry of [{publishKey:"x"},{authorizedHosts:["evil.invalid"]},{ffmpeg:"evil.exe"},
    {endpoint:"https://musicbox-sync.attacker.workers.dev"},{convertWhileGaming:true},{youtubeDataApiKey:"x"}])
    assert.throws(()=>bootConfig({...cfg,...entry},"C:\\Program Files\\Music Box Sync"),/non consentita/);
  const x=bootConfig(cfg,"C:\\Program Files\\Music Box Sync");
  assert(!("publishKey" in x));
  assert.equal(x.ffmpeg,"C:\\Program Files\\Music Box Sync\\ffmpeg.exe");
  assert.deepEqual(x.authorizedHosts,["upload.wikimedia.org"]);
});
test("startup reads only known health endpoints and both must support the lease protocol",async()=>{
  const results=[];
  await assertBootAvailability(async(url,init)=>{
    assert.equal(init.redirect,"error");assert(!init.headers);results.push(url);
    return Response.json({scopedRunnerContract:BOOT_CONTRACT});
  });
  assert.deepEqual(results,[BOOT_QUEUE+"/health",BOOT_PUBLISHER+"/health"]);
  await assert.rejects(assertBootAvailability(async url=>Response.json({scopedRunnerContract:url.startsWith(BOOT_QUEUE)?BOOT_CONTRACT:null})),/servizio fermo/);
});
test("each phase exchanges an exact-job grant without sending a broad key or stage ticket to the queue",async()=>{
  const ticket="s".repeat(40), calls=[];
  const request=async(...args)=>{calls.push(args);return {contract:BOOT_CONTRACT,token:"g".repeat(45),expires:Date.now()+60000};};
  const stage=await bootUploadHeaders(request,"Ste",job,{...base,phase:"stage"});
  const finish=await bootUploadHeaders(request,"Ste",job,{...base,phase:"finish",ticket});
  assert.deepEqual(calls,[
    ["Ste","publish-grant",{...job,...base,phase:"stage"}],
    ["Ste","publish-grant",{...job,...base,phase:"finish",ticketDigest:createHash("sha256").update(ticket).digest("hex")}]
  ]);
  assert.deepEqual(stage,finish);
  assert(!("x-chiave" in stage));
  assert.equal(stage.authorization,"Bearer "+"g".repeat(45));
});
test("missing, expired and oversized grants never yield publisher headers",async()=>{
  for(const expires of [1,Date.now()+1800010,undefined]){
    await assert.rejects(bootUploadHeaders(async()=>({contract:BOOT_CONTRACT,token:"g".repeat(45),expires}),"Ste",job,{...base,phase:"stage"}),/non verificabile/);
  }
  await assert.rejects(bootUploadHeaders(async()=>{throw Error("must not call queue")},"Ste",job,{...base,phase:"finish"}),/non valida/);
});

test("accepts a realistic signed grant but still bounds the authorization header",async()=>{
  for(const [length,allowed] of [[900,true],[1801,false]]){
    const give=async()=>({contract:BOOT_CONTRACT,token:"g".repeat(length),expires:Date.now()+60000});
    const result=bootUploadHeaders(give,"Ste",job,{...base,phase:"stage"});
    if(allowed)assert.equal((await result).authorization.length,907);
    else await assert.rejects(result,/non verificabile/);
  }
});
