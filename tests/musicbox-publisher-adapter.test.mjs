import test from "node:test";
import assert from "node:assert/strict";
import {createHash,randomBytes,randomUUID} from "node:crypto";
import {issueBootGrant,isCurrentBootGrant} from "../cloud/musicbox-sync/boot-grant.mjs";
import {createScopedPublishHandler,dispatchScopedPublish,PUBLISHER_ORIGIN} from "../cloud/musicbox-sync/publisher-adapter/index.mjs";

const hash=x=>createHash("sha256").update(x).digest("hex");
function setup(){
  const now=Date.now(),profile="Ste",bytes=Buffer.from("synthetic staged audio"),ticket="t".repeat(56);
  const grantEnv={BOOT_GRANTS_ENABLED:"true",BOOT_GRANT_KEY:randomBytes(32).toString("base64url")};
  const context={profile,row:{id:randomBytes(20).toString("hex"),lease:randomUUID(),phase:"publish",state:"active",kind:"audio",until:now+120000}};
  const rows=new Map(),storage={get:k=>rows.get(k),transaction:fn=>fn({get:k=>rows.get(k),put:(k,v)=>rows.set(k,v)})};
  const operations={stage:0,finish:0,probe:0},p={};
  const env={BOOT_PUBLISHER_ENABLED:"true",BOOT_GRANT_KEY:grantEnv.BOOT_GRANT_KEY,
      QUEUE_GATE:{check:grant=>p.disabled?false:isCurrentBootGrant(grantEnv,grant,context,now)},
      BOOT_LEDGER:{getByName:name=>{assert.equal(name,"scoped-publisher-v1");return {fetch:handler};}}};
  const native={
    stage:async command=>{
      operations.stage++;
      assert.deepEqual(command.bytes,bytes);
      assert.match(command.operationId,/^[a-f0-9]{64}$/);
      return {ok:true,ticket,until:now+60000,unrelated:"omit"};
    },
    finish:async command=>{
      operations.finish++;
      assert.equal(command.ticket,ticket);
      p.finishId=command.operationId;
      if(p.loseAck)throw Error("Lost acknowledgement");
      return {ok:true,trackId:"b-track-42",unrelated:"omit"};
    },
    findCommitted:async ({grant,operationId})=>{
      operations.probe++;
      if(!p.proof)return null;
      assert.equal(operationId,p.finishId);
      return {operationId,profile:grant.sub,phase:grant.phase,sha256:grant.sha256,ticketDigest:grant.ticketDigest,
        ...p.proof,receipt:{ok:true,trackId:"b-track-42"}};
    }
  };
  const handler=createScopedPublishHandler({env,storage,native,now:()=>now});
  const request=async (phase,changes={})=>{
    const params={profile,name:"Prova",sha256:hash(bytes),id:context.row.id,lease:context.row.lease,position:0,phase,
     ...(phase==="finish"?{ticketDigest:hash(ticket)}:{})};
    const grant=await issueBootGrant(grantEnv,params,context,now);
    assert.ok(grant.token);
    const url=new URL("/aggiungi",PUBLISHER_ORIGIN);url.search=new URLSearchParams({phase,profilo:profile,name:params.name});
    return new Request(changes.url||url,{method:"POST",
      headers:{authorization:"Bearer "+grant.token,"x-mb-upload-sha256":params.sha256,
        "content-type":phase==="stage"?"application/json":"text/plain",...changes.headers},
      body:phase==="stage"?JSON.stringify({encoding:"base64",content:bytes.toString("base64")}):ticket});
  };
  return {env,operations,p,request};
}
test("a legacy request gets no interception, but denied scoped requests never reach legacy",async()=>{
 const x=setup();
 assert.equal(await dispatchScopedPublish(new Request(PUBLISHER_ORIGIN+"/aggiungi",{method:"POST",headers:{"x-chiave":"legacy-fixture"}}),x.env),null);
 assert.equal((await dispatchScopedPublish(await x.request("stage",{headers:{"x-chiave":"legacy-fixture"}}),x.env)).status,403);
 assert.equal((await dispatchScopedPublish(await x.request("stage",{url:"https://another.invalid/aggiungi"}),x.env)).status,403);
 x.env.BOOT_PUBLISHER_ENABLED="false";
 assert.equal((await dispatchScopedPublish(await x.request("stage"),x.env)).status,503);
 assert.deepEqual(x.operations,{stage:0,finish:0,probe:0});
});
test("a current private lease authorizes exactly one stage and final write; replies are redacted",async()=>{
 const x=setup(),send=async phase=>dispatchScopedPublish(await x.request(phase),x.env);
 x.p.disabled=true;
 assert.equal((await send("stage")).status,403);
 x.p.disabled=false;
 assert.equal((await send("finish")).status,403);
 const staged=await (await send("stage")).json();
 assert.ok(staged.ticket);
 assert.equal(staged.unrelated,undefined);
 assert.deepEqual(await (await send("stage")).json(),staged);
 assert.deepEqual(await (await send("finish")).json(),{ok:true,trackId:"b-track-42"});
 assert.deepEqual(await (await send("finish")).json(),{ok:true,trackId:"b-track-42"});
 assert.deepEqual(x.operations,{stage:1,finish:1,probe:0});
});
test("a lost acknowledgement only probes; exact verified audio and catalog proof allow recovery",async()=>{
 const x=setup(),send=async phase=>dispatchScopedPublish(await x.request(phase),x.env);
 assert.equal((await send("stage")).status,200);
 x.p.loseAck=true;
 assert.equal((await send("finish")).status,503);
 for(const proof of [
   null,{audioVerified:true},{audioVerified:true,catalogVerified:true,ticketDigest:hash("wrong")},
   {audioVerified:true,catalogVerified:true,sha256:hash("wrong")},
   {audioVerified:true,catalogVerified:true,profile:"Diego"},
 ]){
   x.p.proof=proof;
   assert.equal((await send("finish")).status,409);
 }
 x.p.proof={audioVerified:true,catalogVerified:true};
 assert.deepEqual(await (await send("finish")).json(),{ok:true,trackId:"b-track-42"});
 assert.deepEqual(await (await send("finish")).json(),{ok:true,trackId:"b-track-42"});
 assert.deepEqual(x.operations,{stage:1,finish:1,probe:6});
});
