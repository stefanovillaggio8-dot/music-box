import { DurableObject } from "cloudflare:workers";
import { jwtVerifier, scopedIngress, transactionalLedger } from "./scoped-ingress-prototype.mjs";
export class PublisherLedger extends DurableObject {
 async fetch(req){
  const adapter=scopedIngress({origin:new URL(req.url).origin,verifySignature:jwtVerifier(this.env.FIXTURE_KEY),
   revalidate:g=>this.env.QUEUE_GATE.check(g),ledger:transactionalLedger(this.ctx.storage),
   writeStage:async(_g,bytes)=>{
    if(bytes.toString("utf8")!=="authorized fixture bytes")throw Error("Only dummy fixture bytes allowed");
    return {ok:true,ticket:crypto.randomUUID(),until:Date.now()+300000};
   },
   writeFinish:async()=> {
    const n=await this.ctx.storage.transaction(async tx=>{
      const n=(await tx.get("writes")||0)+1;await tx.put("writes",n);return n;
    });
    return {ok:true,trackId:"b-track-"+n};
   },
  });
  return adapter(req);
 }
}
export default {fetch(req,env){return env.PUBLISHER.getByName("only-staging").fetch(req);}};
