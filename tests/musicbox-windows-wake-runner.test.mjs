import {test} from "node:test";
import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {spawn} from "node:child_process";
import {once} from "node:events";
import {mkdtemp,mkdir,rm,writeFile} from "node:fs/promises";
import {createServer} from "node:http";
import {tmpdir} from "node:os";
import {dirname,join} from "node:path";
import {setTimeout as delay} from "node:timers/promises";
import {fileURLToPath,pathToFileURL} from "node:url";

const runner=fileURLToPath(new URL("../cloud/musicbox-sync/runner.mjs",import.meta.url));
const origin="https://musicbox-sync.stefanovillaggio8.workers.dev";
const protocol="musicbox.runner.wake.v1", profile="Fixture 1", token="test-only-credential-"+("x".repeat(32));
const hint=JSON.stringify({type:"wake",version:1});
const frame=value=>Buffer.concat([Buffer.from([0x81,Buffer.byteLength(value)]),Buffer.from(value)]);
const quiet=160, poll=1350, gamePoll=410;

async function fixture(t,{optIn=true,transport="native",gaming=false,diskFull=false,failClaims=false,durable=false,idleCheck=false}={}){
  const wireProtocol=durable?"musicbox.runner.wake.v3":protocol;
  let failNext=false, dropIdle=false;
  const dir=await mkdtemp(join(tmpdir(),"mb-runner-wake-"));
  await mkdir(join(dir,"jobs"));
  await writeFile(join(dir,"jobs","gaming-status"),Date.now()+":"+(gaming?"1":"0"));
  const events=[],sockets=new Set();let active=0,peak=0,child,err="",wireError,holdMs=0,wakeSocket;
  const server=createServer(async(req,res)=>{
    try{
      assert.equal(req.url,"/fixture");
      const chunks=[];for await(const chunk of req)chunks.push(chunk);
      const target=req.headers["x-qa-target"],body=Buffer.concat(chunks).toString();
      if(target.endsWith("/health")){
        assert.ok([origin+"/health","https://musicbox-dal-telefono.stefanovillaggio8.workers.dev/health"].includes(target));
        return res.end(JSON.stringify({scopedRunnerContract:"musicbox-lease-upload-v1"}));
      }
      assert.equal(target,origin+"/v1");assert.equal(req.headers.authorization,"Bearer "+token);
      const value=JSON.parse(body);
      assert.equal(value.profile,profile);assert.equal(value.nativeFenceVersion,1);
      events.push({value,at:performance.now()});
      active++;peak=Math.max(active,peak);
      if(holdMs)await delay(holdMs);
      active--;
      res.statusCode=(failClaims||failNext)&&value.action==="claim"?503:200;
      if(res.statusCode===503)failNext=false;
      res.end(JSON.stringify({ok:res.statusCode===200,job:null,...(idleCheck&&res.statusCode===200?{windowsIdleCheckV3:true}:{})}));
    }catch(error){wireError??=error;res.writeHead(500).end();}
  });
  server.on("connection",socket=>{
    sockets.add(socket);socket.on("close",()=>sockets.delete(socket));
    socket.on("error",error=>{if(error.code!=="ECONNRESET")wireError??=error;});
  });
  server.on("upgrade",(req,socket)=>{
    try{
      events.push({upgrade:req.url,at:performance.now()});
      assert.equal(new URL(req.url,"http://127.0.0.1").pathname,"/v1/windows-wake");
      assert.deepEqual([...new URL(req.url,"http://127.0.0.1").searchParams],[["profile",profile]]);
      assert.equal(req.headers.authorization,"Bearer "+token);
      assert.equal(req.headers["sec-websocket-protocol"],wireProtocol);
      assert.equal(req.headers.origin,undefined);
      if(transport==="redirect"){socket.end("HTTP/1.1 302 Found\r\nLocation: /forbidden\r\nConnection: close\r\nContent-Length: 0\r\n\r\n");return;}
      if(transport==="404"){socket.end("HTTP/1.1 404 Not Found\r\nConnection: close\r\nContent-Length: 0\r\n\r\n");return;}
      const accept=createHash("sha1").update(req.headers["sec-websocket-key"]+"258EAFA5-E914-47DA-95CA-C5AB0DC85B11").digest("base64");
      socket.write("HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: "+accept+"\r\nSec-WebSocket-Protocol: "+wireProtocol+"\r\n\r\n");
      wakeSocket=socket;
      if(durable){
        let pending=Buffer.alloc(0);
        socket.on("data",chunk=>{
          pending=Buffer.concat([pending,chunk]);
          while(pending.length>=6){
            const opcode=pending[0]&15,n=pending[1]&127;
            if(n>=126||!(pending[1]&128))return socket.destroy();
            if(pending.length<n+6)return;
            const key=pending.subarray(2,6), decoded=Buffer.from(pending.subarray(6,n+6));
            for(let i=0;i<n;i++)decoded[i]^=key[i%4];
            pending=pending.subarray(n+6);
            if(opcode===1){
              const value=JSON.parse(decoded.toString());
              if(value.type==="check-idle"){
                events.push({idle:value,at:performance.now()});
                if(!dropIdle)socket.write(frame(JSON.stringify({type:"idle-result",version:3,event:value.event,idle:true})));
              }else events.push({receipt:value,at:performance.now()});
            }
            else if(opcode===8){socket.end(Buffer.from([0x88,0]));return;}
          }
        });
      }
    }catch(error){wireError??=error;socket.destroy();}
  });
  await new Promise(resolve=>server.listen(0,"127.0.0.1",resolve));
  t.after(async()=>{
    if(child&&child.exitCode===null&&child.signalCode===null){const exited=once(child,"exit");child.kill();await exited;}
    for(const socket of sockets)socket.destroy();
    await new Promise(resolve=>server.close(resolve));
    await rm(dir,{recursive:true,force:true});
    if(wireError)throw wireError;
  });
  const url="http://127.0.0.1:"+server.address().port;
  const config=join(dir,"config.json"),preload=join(dir,"preload.mjs");
  const env={...process.env};delete env.MUSICBOX_WINDOWS_WAKE_HINTS;delete env.MUSICBOX_WINDOWS_WAKE_DURABLE_V3;delete env.MUSICBOX_WINDOWS_WAKE_IDLE_CHECK_V3;
  if(idleCheck)env.MUSICBOX_WINDOWS_WAKE_IDLE_CHECK_V3="1";
  if(durable)env.MUSICBOX_WINDOWS_WAKE_DURABLE_V3="1";
  if(optIn)env.MUSICBOX_WINDOWS_WAKE_HINTS="1";
  await writeFile(config,JSON.stringify({endpoint:origin,runnerToken:token,profiles:[profile],minFreeBytes:64*1024*1024}));
  await writeFile(preload,`
    import assert from "node:assert/strict";
    import fs from "node:fs";
    import path from "node:path";
    import timers from "node:timers/promises";
    import {syncBuiltinESMExports} from "node:module";
    // Run the real service entrypoint with no SCM installation and no external network.
    const windowsPath=path.win32.isAbsolute;
    path.win32.isAbsolute=p=>p===${JSON.stringify(dirname(runner))}||windowsPath(p);
    Object.defineProperty(process,"platform",{value:"win32"});
    if(${diskFull})fs.promises.statfs=async()=>({bsize:4096n,bavail:0n});
    const compress=n=>n===35000?${poll}:n===33000?1210:n===6000?${gamePoll}:n===2000?30:n;
    const sleep=timers.setTimeout,timeout=globalThis.setTimeout;
    timers.setTimeout=(n,...args)=>sleep(compress(n),...args);
    globalThis.setTimeout=(callback,n,...args)=>timeout(callback,compress(n),...args);
    syncBuiltinESMExports();
    const realFetch=globalThis.fetch;
    globalThis.fetch=(href,options={})=>{
      const headers=new Headers(options.headers);
      headers.set("x-qa-target",String(new URL(href)));
      return realFetch(${JSON.stringify(url+"/fixture")},{...options,headers});
    };
    const RealWS=globalThis.WebSocket;
    if(${JSON.stringify(transport)}==="unavailable")globalThis.WebSocket=undefined;
    else if(${JSON.stringify(transport)}==="unsupported-options")globalThis.WebSocket=function(){throw new TypeError("fixture");};
    else globalThis.WebSocket=class extends RealWS{
      constructor(url,options){
        const u=new URL(url);
        assert.equal(u.origin,${JSON.stringify(origin.replace("https:","wss:"))});
        assert.equal(u.username+u.password,"");assert.equal(u.port,"");assert.equal(u.hash,"");
        super(${JSON.stringify(url.replace("http:","ws:"))}+u.pathname+u.search,options);
      }
    };
  `);
  child=spawn(process.execPath,["--import",pathToFileURL(preload).href,runner,config,"--windows-service"],{env,stdio:["ignore","ignore","pipe"]});
  child.stderr.on("data",b=>err+=b);
  assert.notEqual(child.pid,undefined);
  return {
    items:action=>events.filter(e=>e.value?.action===action),upgrades:()=>events.filter(e=>e.upgrade),
    wait:async test=>{
      const stop=performance.now()+4000;
      while(performance.now()<stop){if(wireError)throw wireError;if(test())return;assert.equal(child.exitCode,null,err);await delay(10);}
      assert.ok(test(),"runner did not reach phase: "+JSON.stringify(events));
    },
    send(value=hint,n=1){assert.ok(wakeSocket&&!wakeSocket.destroyed);for(let i=0;i<n;i++)wakeSocket.write(frame(value));},
    hold(ms){holdMs=ms;},maxInFlight:()=>peak,receipts:()=>events.filter(e=>e.receipt),failNext(){failNext=true;},inspect:()=>events.filter(e=>e.idle),dropIdle(){dropIdle=true;}
  };
}

test("default off: same boot-scoped claim and regular fallback with no upgrade",async t=>{
  const f=await fixture(t,{optIn:false});
  await f.wait(()=>f.items("claim").length===2);
  assert.equal(f.upgrades().length,0);
  assert.ok(f.items("claim")[1].at-f.items("claim")[0].at>=poll-100);
  assert.deepEqual(f.items("claim")[0].value,{profile,action:"claim",manualBatchVersion:1,nativeFenceVersion:1,spotifyEmbedBatchVersion:1,verifiedWindowsBatchVersion:1});
});

test("real loopback WebSocket: open and validated hint wake one unchanged claim loop",async t=>{
  const f=await fixture(t);
  await f.wait(()=>f.upgrades().length===1&&f.items("claim").length===2);
  assert.ok(f.items("claim")[1].at-f.items("claim")[0].at<poll-200);
  f.send('{"type":"wake","version":1,"id":"must-not-be-used"}');
  f.send('{"type":"wake","version":2}');
  await delay(quiet);
  assert.equal(f.items("claim").length,2);
  f.hold(180);
  f.send(hint,12);
  await f.wait(()=>f.items("claim").length===3);
  assert.ok(f.items("claim")[2].at-f.items("claim")[1].at<poll-200);
  f.send(hint,12);
  await f.wait(()=>f.items("claim").length===4);
  f.hold(0);
  await delay(quiet);
  assert.equal(f.items("claim").length,4);
  assert.equal(f.maxInFlight(),1);
});

for(const transport of ["404","redirect","unavailable","unsupported-options"]){
  test(transport+" never replaces ordinary polling or transfers the bearer",async t=>{
    const f=await fixture(t,{transport});
    await f.wait(()=>f.items("claim").length===2);
    assert.ok(f.items("claim")[1].at-f.items("claim")[0].at>=poll-100);
    assert.equal(f.upgrades().length,["404","redirect"].includes(transport)?1:0);
  });
}

for(const inhibit of ["gaming","diskFull","failClaims"]){
  test(inhibit+" prevents event wake from bypassing the existing wait",async t=>{
    const f=await fixture(t,{[inhibit]:true});
    const action=inhibit==="failClaims"?"claim":"heartbeat";
    await f.wait(()=>f.upgrades().length===1&&f.items(action).length===1);
    f.send(hint,12);await delay(quiet);f.send(hint,12);
    assert.equal(f.items(action).length,1);
    if(inhibit!=="gaming")await f.wait(()=>f.items(action).length===2);
    if(inhibit!=="gaming")assert.ok(f.items(action)[1].at-f.items(action)[0].at>=poll-100);
    if(inhibit!=="failClaims")assert.equal(f.items("claim").length,0);
  });
}

test("v3 runner ACKs after HTTP succeeds, not on first delivery or after a failed claim",async t=>{
  const f=await fixture(t,{durable:true});
  await f.wait(()=>f.items("claim").length===2);
  const event="12345678-abcd-4987-abcd-123456789012";
  const msg=JSON.stringify({type:"wake",version:3,event});
  f.failNext();f.send(msg);
  await f.wait(()=>f.items("claim").length===3);
  assert.equal(f.receipts().length,0);
  f.send(msg);
  await f.wait(()=>f.items("claim").length===4&&f.receipts().length>=1);
  assert.deepEqual(f.receipts()[0].receipt,{type:"ack",version:3,event});
  f.send(msg,2);
  await f.wait(()=>f.receipts().length>=3);
  await delay(quiet);
  assert.equal(f.items("claim").length,4,"duplicate transport delivery must not cause another claim");
});

test("v3 idle suppresses HTTP, but silent socket return goes back to the original deadline",async t=>{
  const f=await fixture(t,{durable:true,idleCheck:true});
  await f.wait(()=>f.items("claim").length===2&&f.inspect().length===1);
  assert.equal(f.items("claim").length,2);
  f.dropIdle();
  await f.wait(()=>f.inspect().length===2&&f.items("claim").length===3);
  const elapsed=f.items("claim")[2].at-f.inspect()[1].at;
  assert.ok(elapsed<=400,"HTTP fallback exceeded the small socket budget "+elapsed);
});
