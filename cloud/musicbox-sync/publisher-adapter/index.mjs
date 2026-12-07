import {jwtVerifier,scopedIngress,transactionalLedger} from "./scoped-ingress.mjs";

export const PUBLISHER_ORIGIN="https://musicbox-dal-telefono.stefanovillaggio8.workers.dev";
export const SCOPED_CONTRACT="musicbox-lease-upload-v1";
const disabled=()=>Response.json({ok:false,errore:"Pubblicazione limitata non disponibile"},{status:503});

function configured(env){
  return env?.BOOT_PUBLISHER_ENABLED==="true"&&typeof env.BOOT_LEDGER?.getByName==="function"&&
    typeof env.QUEUE_GATE?.check==="function"&&typeof env.BOOT_GRANT_KEY==="string"&&
    /^[A-Za-z0-9_-]{43}$/.test(env.BOOT_GRANT_KEY);
}

/** Invoke at the very top of the original /aggiungi handler, before legacy x-chiave handling.
 *  Return null ONLY for legacy requests with no Authorization header. An offered
 *  scoped credential must never reach the legacy handler, even while disabled. */
export async function dispatchScopedPublish(request,env){
  const url=new URL(request.url);
  if(url.pathname!=="/aggiungi"||!request.headers.has("authorization"))return null;
  if(url.origin!==PUBLISHER_ORIGIN||request.method!=="POST"||request.headers.has("x-chiave"))
    return Response.json({ok:false,errore:"Operazione non autorizzata"},{status:403});
  if(!configured(env))return disabled();
  try{return await env.BOOT_LEDGER.getByName("scoped-publisher-v1").fetch(request);}
  catch{return disabled();}
}

/** Call inside the one dedicated publisher Durable Object. Native operations must
 *  live in the existing publisher bundle and never pass a legacy key over HTTP. */
export function createScopedPublishHandler({env,storage,native,now=Date.now}){
  if(typeof native?.stage!=="function"||typeof native?.finish!=="function"||
     typeof native?.findCommitted!=="function")throw TypeError("Native publisher operations required");
  const ledger=transactionalLedger(storage,now);
  return async request=>{
    if(!configured(env))return disabled();
    let handler;
    try{
      handler=scopedIngress({origin:PUBLISHER_ORIGIN,verifySignature:jwtVerifier(env.BOOT_GRANT_KEY),
        now,ledger,revalidate:grant=>env.QUEUE_GATE.check(grant),
        writeStage:(grant,bytes,operationId)=>native.stage({grant,bytes,operationId}),
        writeFinish:(grant,ticket,operationId)=>native.finish({grant,ticket,operationId}),
        recover:async(grant,input,operationId)=>{
          const proof=await native.findCommitted({grant,input,operationId});
          if(!proof||proof.operationId!==operationId||proof.profile!==grant.sub||
             proof.sha256!==grant.sha256||proof.phase!==grant.phase)return null;
          if(grant.phase==="stage"&&proof.stageBlobVerified===true)
            return proof.receipt;
          if(grant.phase==="finish"&&proof.audioVerified===true&&proof.catalogVerified===true&&
             proof.ticketDigest===grant.ticketDigest)return proof.receipt;
          return null;
        }});
    }catch{return disabled();}
    return handler(request);
  };
}
