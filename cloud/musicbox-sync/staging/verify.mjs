import {readFile} from "node:fs/promises";
import {createHash} from "node:crypto";
import assert from "node:assert/strict";
import {setTimeout as wait} from "node:timers/promises";
import {bootUploadHeaders} from "../boot-publisher.mjs";
const {queue,publisher,runner}=JSON.parse(await readFile("./fixture.json","utf8"));
const subdomain=process.env.MB_DRILL_WORKERS_SUBDOMAIN;
assert.match(subdomain??"",/^[a-z0-9-]+$/);
assert.match(queue,/^mb-boot-drill-queue-[0-9a-f]{9}$/);
assert.match(publisher,/^mb-boot-drill-pub-[0-9a-f]{9}$/);
const domain="."+subdomain+".workers.dev";
const queueOrigin="https://"+queue+domain,publisherOrigin="https://"+publisher+domain;
const headers={"content-type":"application/json",authorization:"Bearer "+runner};
const call=(path,data,suppliedHeaders=headers)=>fetch(queueOrigin+path,{method:"POST",headers:suppliedHeaders,body:JSON.stringify(data),redirect:"error",signal:AbortSignal.timeout(10000)});
const q=async(profile,action,data)=>{
 const r=await call("/grant",{profile,action,...data}),d=await r.json();
 if(!r.ok)throw Error("grant status "+r.status);
 return d;
};
const pass=[];
const expect=(title,r,status)=>{assert.equal(r.status,status,title);pass.push(title);};
const audio=Buffer.from("authorized fixture bytes");
const digest=createHash("sha256").update(audio).digest("hex");
const fname="Staging sample";
const input=(phase,extras={})=>({phase,position:0,sha256:digest,name:fname,...extras});
const stageBody=JSON.stringify({encoding:"base64",content:audio.toString("base64")});
const request=(phase,auth,body=stageBody,profile="Fixture",title=fname)=>fetch(
  publisherOrigin+"/aggiungi?"+new URLSearchParams({profilo:profile,phase,name:title}),
  {method:"POST",headers:{...auth,"content-type":phase==="stage"?"application/json":"text/plain"},
   body,redirect:"error",signal:AbortSignal.timeout(10000)});
expect("unauthenticated queue rejected",await call("/grant",{},{"content-type":"application/json"}),401);
expect("queue revalidation not public",await call("/check",{}),404);
expect("publisher without grant rejected",await request("stage",{}),403);
let res=await call("/seed",{leaseMs:120000});
expect("seeded independent dummy lease",res,200);
const job=await res.json();
expect("wrong job rejected",await call("/grant",{profile:"Fixture",action:"publish-grant",...job,id:"c".repeat(40),...input("stage")}),409);
expect("wrong profile rejected",await call("/grant",{profile:"Other",action:"publish-grant",...job,...input("stage")}),404);
const stage=await bootUploadHeaders(q,"Fixture",job,input("stage"));
expect("profile mismatch rejected by publisher",await request("stage",stage,stageBody,"Other"),403);
expect("digest mismatch rejected by publisher",await request("stage",stage,JSON.stringify({encoding:"base64",content:"eA=="})),400);
res=await request("stage",stage);
expect("stage through Cloudflare service binding",res,200);
const receipt=await res.json();
const replay=await request("stage",await bootUploadHeaders(q,"Fixture",job,input("stage")));
expect("independently signed replay returns earlier stage",replay,200);
assert.deepEqual(await replay.json(),receipt);
const fin=await bootUploadHeaders(q,"Fixture",job,input("finish",{ticket:receipt.ticket}));
expect("altered stage ticket denied",await request("finish",fin,crypto.randomUUID()),400);
const responses=await Promise.all([request("finish",fin,receipt.ticket),request("finish",fin,receipt.ticket)]);
for(const r of responses){
 assert.ok([200,409].includes(r.status),"no duplicate write");
 if(r.ok)assert.equal((await r.json()).trackId,"b-track-1");
}
assert.ok(responses.some(r=>r.ok));
const finalReplay=await request("finish",fin,receipt.ticket);
expect("finish replay returns stored track once",finalReplay,200);
assert.equal((await finalReplay.json()).trackId,"b-track-1");
expect("seed new lease without touching current users",await call("/seed",{leaseMs:120000}),200);
expect("unexpired signed grant with superseded lease refused",await request("stage",stage),403);
const short=await (await call("/seed",{leaseMs:3000})).json();
const exp=await bootUploadHeaders(q,"Fixture",short,input("stage"));
await wait(3300);
expect("expired signed grant refused",await request("stage",exp),403);
console.log(JSON.stringify({passed:pass.length,checks:pass,fixtureWrites:1}));
