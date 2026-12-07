import { DurableObject, WorkerEntrypoint } from "cloudflare:workers";
import { issueBootGrant, isCurrentBootGrant } from "../boot-grant.mjs";
const ctx=(env)=>env.STATE.getByName("only-staging");
export class LeaseGate extends DurableObject {
 async seed(leaseMs){
  if (![3000,120000].includes(leaseMs)) return null;
  const row={id:"a".repeat(40),state:"active",phase:"publish",kind:"audio",lease:crypto.randomUUID(),until:Date.now()+leaseMs};
  await this.ctx.storage.put("row",row);
  return {id:row.id,lease:row.lease};
 }
 async grant(body){
  return issueBootGrant(this.env,body,{profile:"Fixture",row:await this.ctx.storage.get("row")});
 }
 async check(claims){
  return isCurrentBootGrant(this.env,claims,{profile:"Fixture",row:await this.ctx.storage.get("row")});
 }
}
export class PublisherGate extends WorkerEntrypoint {
 async check(claims){return ctx(this.env).check(claims);}
}
export default {async fetch(req,env){
 const p=new URL(req.url).pathname;
 if(req.method!=="POST"||req.headers.get("authorization")!=="Bearer "+env.FIXTURE_RUNNER) return new Response(null,{status:401});
 try {
  const b=await req.json();
  if(p==="/seed"){
    const out=await ctx(env).seed(b.leaseMs);
    return Response.json(out,{status:out?200:400});
  }
  if(p==="/grant"&&b.profile==="Fixture"&&b.action==="publish-grant"){
   const out=await ctx(env).grant(b);
   return Response.json(out,{status:out.status||200});
  }
  return new Response(null,{status:404});
 }catch{return new Response(null,{status:400});}
}};
