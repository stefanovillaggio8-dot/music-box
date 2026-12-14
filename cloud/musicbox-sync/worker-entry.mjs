import {WorkerEntrypoint} from "cloudflare:workers";
import worker,{checkPublisherGrant,queueReady,steReleaseOn} from "./worker.mjs";
import {exactPilotEnabled,exactRecoveryEnabled} from "./exact-cloud-pilot.mjs";

export {SyncQueue} from "./worker.mjs";
export default {async fetch(req,env,ctx){
  const response=await worker.fetch(req,env,ctx);
  if(new URL(req.url).pathname!=="/health")return response;
  const headers=new Headers(response.headers);
  if(env.MB_AUDIT_VERSION?.id)headers.set("X-MB-Audit-Edge",env.MB_AUDIT_VERSION.id);
  const passive=[env.LICENSED_CLOUD_CRON_GATE_V1,env.LICENSED_CLOUD_CRON_LAUNCHER_V1].every(v=>v==="disabled")&&
    !exactRecoveryEnabled(env)&&!exactPilotEnabled(env);
  headers.set("X-MB-Cron-Gate",passive?"passive":"configured");
  headers.set("X-MB-Release","ste-licensed-cloud-fenced");
  headers.set("X-MB-Ste-Licensed-Cloud",steReleaseOn(env,"Ste")&&!exactPilotEnabled(env)?"enabled":"off");
  return new Response(response.body,{status:response.status,headers});
}};

// The publisher calls this named entrypoint by Service Binding only. No
// corresponding public fetch route or shared service token exists.
export class PublisherGate extends WorkerEntrypoint {
  async check(claims){return checkPublisherGrant(this.env,claims);}
}

// Separate narrow Service Binding. Never reachable from the public fetch handler.
export class CloudCronGate extends WorkerEntrypoint {
  async reserve(tick){return queueReady(this.env,tick);}
}
