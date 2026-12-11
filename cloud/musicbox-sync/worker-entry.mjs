import {WorkerEntrypoint} from "cloudflare:workers";
import worker,{checkPublisherGrant,queueReady} from "./worker.mjs";

export {SyncQueue} from "./worker.mjs";
export default worker;

// The publisher calls this named entrypoint by Service Binding only. No
// corresponding public fetch route or shared service token exists.
export class PublisherGate extends WorkerEntrypoint {
  async check(claims){return checkPublisherGrant(this.env,claims);}
}

// Separate narrow Service Binding. Never reachable from the public fetch handler.
export class CloudCronGate extends WorkerEntrypoint {
  async reserve(tick){return queueReady(this.env,tick);}
}
