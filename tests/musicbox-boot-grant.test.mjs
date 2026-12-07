import test from "node:test";
import assert from "node:assert/strict";
import {createHash,createHmac} from "node:crypto";
import {issueBootGrant,isCurrentBootGrant} from "../cloud/musicbox-sync/boot-grant.mjs";
const now=1830000000123;
const raw=Buffer.alloc(32,23);
const env={BOOT_GRANTS_ENABLED:"true",BOOT_GRANT_KEY:raw.toString("base64url")};
const id="a".repeat(40), lease="81dae7b3-2fe2-4214-9aef-2a36f8f2f25c";
const stage={id,lease,phase:"stage",position:0,sha256:"b".repeat(64),name:"Banda - Brano.mp3"};
const row={id,lease,state:"active",phase:"publish",kind:"audio",until:now+180000};
const context={profile:"Damiano",row};
function decode(s){return JSON.parse(Buffer.from(s,"base64url").toString("utf8"));}
test("explicit valid config and the authenticated active lease are mandatory",async()=>{
  for(const e of [{},{...env,BOOT_GRANTS_ENABLED:true},{...env,BOOT_GRANT_KEY:"bad"}])
    assert.deepEqual(await issueBootGrant(e,stage,context,now),{ok:false,status:503});
  for(const r of [{...row,state:"completed"},{...row,phase:"download"},{...row,id:"c".repeat(40)},{...row,until:now},{...row,lease:"71dae7b3-2fe2-4214-9aef-2a36f8f2f25c"}])
    assert.equal((await issueBootGrant(env,stage,{...context,row:r},now)).ok,false);
  assert.equal((await issueBootGrant(env,{...stage,position:1},context,now)).ok,false);
  assert.equal((await issueBootGrant(env,{...stage,name:"../test.mp3"},context,now)).ok,false);
  assert.equal((await issueBootGrant(env,{...stage,ticketDigest:"c".repeat(64)},context,now)).ok,false);
});
test("a stage grant has fixed issuer and audience and binds hash and exact job without leak",async()=>{
  const issued=await issueBootGrant(env,stage,context,now);
  assert.equal(issued.contract,"musicbox-lease-upload-v1");
  const [head,body,sig]=issued.token.split(".");
  assert.deepEqual(decode(head),{alg:"HS256",typ:"JWT"});
  assert.equal(sig,createHmac("sha256",raw).update(head+"."+body).digest("base64url"));
  assert.deepEqual({...decode(body),jti:"uuid"},{
    v:1,iss:"musicbox-sync",aud:"musicbox-dal-telefono",iat:Math.floor(now/1000),
    exp:Math.floor(now/1000)+120,jti:"uuid",sub:"Damiano",job:id,
    leaseHash:createHash("sha256").update(lease).digest("hex"),phase:"stage",position:0,sha256:stage.sha256,name:stage.name
  });
  assert.equal(decode(body).lease,undefined);
  assert.equal(issued.expires,decode(body).exp*1000);
  assert.equal(await isCurrentBootGrant(env,decode(body),context,now),true);
  assert.equal(await isCurrentBootGrant(env,{...decode(body),sub:"Diego"},context,now),false);
  assert.equal(await isCurrentBootGrant(env,{...decode(body),aud:"another-worker"},context,now),false);
  assert.equal(await isCurrentBootGrant(env,decode(body),context,issued.expires),false);
  assert.equal(await isCurrentBootGrant(env,decode(body),{...context,row:{...row,phase:"conversion"}},now),false);
  assert.equal(await isCurrentBootGrant(env,decode(body),{...context,row:{...row,lease:"71dae7b3-2fe2-4214-9aef-2a36f8f2f25c"}},now),false);
});
test("finish requires a ticket hash and an unpublished exact batch position",async()=>{
  const ctx={profile:"Ste",row:{...row,kind:"manual-batch",planId:id,until:now+25000},
    plan:{id,origin:"manual",state:"ready",total:3},positionPending:true};
  const b={...stage,phase:"finish",position:3,ticketDigest:"d".repeat(64)};
  const issued=await issueBootGrant(env,b,ctx,now);
  assert.equal(issued.ok,true);
  const claims=decode(issued.token.split(".")[1]);
  assert.equal(claims.ticketDigest,b.ticketDigest);
  assert.equal(issued.expires,Math.floor(ctx.row.until/1000)*1000);
  for(const invalid of [{...ctx,positionPending:false},{...ctx,plan:{...ctx.plan,origin:"spotify-export"}},{...ctx,plan:{...ctx.plan,total:2}}]){
    assert.equal((await issueBootGrant(env,b,invalid,now)).ok,false);
    assert.equal(await isCurrentBootGrant(env,claims,invalid,now),false);
  }
  assert.equal((await issueBootGrant(env,{...b,ticketDigest:undefined},ctx,now)).ok,false);
});
