import {WorkerEntrypoint} from "cloudflare:workers";
import worker,{checkPublisherGrant} from "./worker.mjs";

export {SyncQueue} from "./worker.mjs";
export default worker;

// The publisher calls this named entrypoint by Service Binding only. No
// corresponding public fetch route or shared service token exists.
export class PublisherGate extends WorkerEntrypoint {
  async check(claims){return checkPublisherGrant(this.env,claims);}
}
