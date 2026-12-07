import {createHash,createHmac,timingSafeEqual} from "node:crypto";
const maxAudio=25*1024*1024;
const maxWire=4*Math.ceil(maxAudio/3)+1024;
const sha=x=>createHash("sha256").update(x).digest("hex");
export function jwtVerifier(secret){
  const key=Buffer.from(secret||"","base64url");
  if(key.length!==32||key.toString("base64url")!==secret)throw Error("Invalid signing key");
  return async token=>{
    const segments=token.split(".");
    if(segments.length!==3||segments.some(x=>!/^[A-Za-z0-9_-]+$/.test(x)))throw Error("Malformed credential");
    const [header,payload,signature]=segments;
    const parse=x=>{
      const b=Buffer.from(x,"base64url");
      if(b.toString("base64url")!==x)throw Error("Malformed credential");
      return JSON.parse(b.toString("utf8"));
    };
    const meta=parse(header);
    if(meta?.alg!=="HS256"||meta?.typ!=="JWT"||Object.keys(meta).length!==2)throw Error("Algorithm denied");
    const mac=createHmac("sha256",key).update(header+"."+payload).digest("base64url");
    if(!exact(mac,signature))throw Error("Bad signature");
    return parse(payload);
  };
}
const response=(status,errore)=>Response.json({ok:false,errore},{status});
const exact=(a,b)=>typeof a==="string"&&typeof b==="string"&&Buffer.byteLength(a)===Buffer.byteLength(b)&&timingSafeEqual(Buffer.from(a),Buffer.from(b));
async function bounded(body,cap){
  if(!body)throw Error("body");
  const reader=body.getReader(), chunks=[];
  let n=0;
  try {
    for(;;){
      const {done,value}=await reader.read();
      if(done)break;
      n+=value.length;
      if(n>cap){await reader.cancel();throw Error("size");}
      chunks.push(Buffer.from(value));
    }
  } finally {reader.releaseLock();}
  return Buffer.concat(chunks,n);
}
function jobKey({sub,job,position,phase}){return sha(JSON.stringify([sub,job,position,phase]));}
function validateGrant(x,issuer,audience,now){
  return x&&x.v===1&&x.iss===issuer&&x.aud===audience&&
    typeof x.sub==="string"&&/^[\p{L}\p{N} _.-]{1,40}$/u.test(x.sub)&&
    /^[a-f0-9]{40}$/.test(x.job||"")&&/^[a-f0-9]{64}$/.test(x.leaseHash||"")&&
    Number.isInteger(x.position)&&x.position>=0&&x.position<=2200&&["stage","finish"].includes(x.phase)&&
    typeof x.name==="string"&&x.name.length>0&&x.name.length<=140&&!/[\x00-\x1f\x7f]/.test(x.name)&&
    /^[a-f0-9]{64}$/.test(x.sha256||"")&&/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(x.jti||"")&&
    Number.isSafeInteger(x.iat)&&Number.isSafeInteger(x.exp)&&x.iat<=Math.floor(now/1000)+3&&x.exp>Math.floor(now/1000)&&
    x.exp>x.iat&&x.exp-x.iat<=120&&(x.phase==="stage"?x.ticketDigest===undefined:/^[a-f0-9]{64}$/.test(x.ticketDigest||""));
}
export function scopedIngress({issuer="musicbox-sync",audience="musicbox-dal-telefono",origin,verifySignature,revalidate,ledger,writeStage,writeFinish,recover,now=Date.now}){
  if(typeof issuer!=="string"||!issuer||typeof audience!=="string"||!audience||typeof origin!=="string"||!/^https:\/\//.test(origin)||
     [verifySignature,revalidate,ledger?.begin,ledger?.complete,ledger?.matchesStage,writeStage,writeFinish,recover].some(fn=>typeof fn!=="function"))
    throw TypeError("Missing security dependency");
  return async request=>{
    const url=new URL(request.url);
    if(request.method!=="POST"||url.origin!==origin||url.pathname!=="/aggiungi"||
      [...url.searchParams.keys()].some(k=>!["phase","profilo","name"].includes(k))||
      ["phase","profilo","name"].some(k=>url.searchParams.getAll(k).length!==1)||
      request.headers.has("x-chiave"))return response(403,"Operazione non autorizzata");
    const auth=/^Bearer ([A-Za-z0-9._~-]{40,1800})$/.exec(request.headers.get("authorization")||"");
    let grant;
    try{if(auth)grant=await verifySignature(auth[1]);}catch{}
    if(!validateGrant(grant,issuer,audience,now())||
      !exact(url.searchParams.get("profilo"),grant.sub)||!exact(url.searchParams.get("name"),grant.name)||
      !exact(url.searchParams.get("phase"),grant.phase)||!exact(request.headers.get("x-mb-upload-sha256"),grant.sha256))
      return response(403,"Autorizzazione non valida");
    let bound;
    try{
      const type=request.headers.get("content-type");
      if(grant.phase==="stage"){
        if(type!=="application/json")return response(415,"Formato non valido");
        const data=JSON.parse((await bounded(request.body,maxWire)).toString("utf8"));
        if(!data||Object.keys(data).sort().join(",")!=="content,encoding"||data.encoding!=="base64"||
          typeof data.content!=="string"||data.content.length>maxWire||
          !/^[A-Za-z0-9+/]+={0,2}$/.test(data.content))throw Error("encoding");
        bound=Buffer.from(data.content,"base64");
        if(!bound.length||bound.length>=maxAudio||bound.toString("base64")!==data.content||!exact(sha(bound),grant.sha256))throw Error("digest");
      }else{
        if(type!=="text/plain")return response(415,"Formato non valido");
        bound=(await bounded(request.body,4000)).toString("utf8");
        if(!/^[A-Za-z0-9._~-]{16,4000}$/.test(bound)||!exact(sha(bound),grant.ticketDigest))throw Error("digest");
      }
    }catch{return response(400,"Contenuto non corrispondente");}
    try {
      if(await revalidate(grant)!==true||!validateGrant(grant,issuer,audience,now()))return response(403,"Lease non attiva");
      const key=jobKey(grant);
      const fingerprint=sha(JSON.stringify([grant.sha256,grant.name,grant.ticketDigest??null]));
      if(grant.phase==="finish"&&await ledger.matchesStage(jobKey({...grant,phase:"stage"}),grant.ticketDigest,grant.sha256)!==true)
        return response(403,"Ricevuta di stage non corrispondente");
      const claim=await ledger.begin({key,fingerprint,jti:grant.jti,sha256:grant.sha256});
      if(claim?.state==="replay")return Response.json(claim.reply);
      let reply;
      if(claim?.state==="pending"){
        // Pending never invokes native write methods. Only independently verified
        // full completion may convert an uncertain attempt into a success.
        reply=await recover(grant,bound,key);
        if(!reply)return response(409,"Invio in verifica o non corrispondente");
        if(await revalidate(grant)!==true||!validateGrant(grant,issuer,audience,now()))
          return response(403,"Lease non attiva");
      }else if(claim?.state==="owned"){
        if(await revalidate(grant)!==true||!validateGrant(grant,issuer,audience,now()))
          return response(403,"Lease non attiva");
        reply=grant.phase==="stage"?await writeStage(grant,bound,key):await writeFinish(grant,bound,key);
      }else return response(409,"Invio in verifica o non corrispondente");
      if(reply?.ok!==true||
        (grant.phase==="stage"&&(!/^[A-Za-z0-9._~-]{16,4000}$/.test(reply.ticket||"")||!Number.isSafeInteger(reply.until)||reply.until<=now()))||
        (grant.phase==="finish"&&!/^b-track-[1-9]\d{0,9}$/.test(reply.trackId||"")))throw Error("unexpected writer response");
      // Persist only the protocol receipt, not any native response headers or metadata.
      const fixed=grant.phase==="stage"?{ok:true,ticket:reply.ticket,until:reply.until}:{ok:true,trackId:reply.trackId};
      await ledger.complete({key,fingerprint,reply:fixed,stageTicketDigest:grant.phase==="stage"?sha(fixed.ticket):null});
      return Response.json(fixed);
    }catch{return response(503,"Invio non confermato; verifica prima di riprovare");}
  };
}
export function transactionalLedger(storage,now=Date.now){
 if(typeof storage?.transaction!=="function"||typeof storage?.get!=="function")throw TypeError("Durable ledger required");
 return {
  async begin({key,fingerprint,jti,sha256}){
   return storage.transaction(async tx=>{
    const slot="job:"+key, nonce="grant:"+jti;
    const owner=await tx.get(nonce);
    if(owner&&(owner.key!==key||owner.fingerprint!==fingerprint))return {state:"conflict"};
    const row=await tx.get(slot);
    if(row){
      if(row.fingerprint!==fingerprint)return {state:"conflict"};
      if(row.reply?.ticket&&row.reply.until<=now())return {state:"expired-stage"};
      if(row.reply){if(!owner)await tx.put(nonce,{key,fingerprint});return {state:"replay",reply:row.reply};}
      return {state:"pending"};
    }
    await tx.put(nonce,{key,fingerprint});
    await tx.put(slot,{fingerprint,sha256,state:"pending"});
    return {state:"owned"};
   });
  },
  async complete({key,fingerprint,reply,stageTicketDigest}){
   return storage.transaction(async tx=>{
    const slot="job:"+key;
    const row=await tx.get(slot);
    if(row?.fingerprint!==fingerprint)throw Error("Lease ledger inconsistent");
    if(row.state==="written"&&JSON.stringify(row.reply)===JSON.stringify(reply))return;
    if(row.state!=="pending")throw Error("Lease ledger inconsistent");
    await tx.put(slot,{...row,reply,stageTicketDigest,state:"written"});
   });
  },
  async matchesStage(key,ticketDigest,sha256){
   const row=await storage.get("job:"+key);
   return row?.state==="written"&&row.stageTicketDigest===ticketDigest&&row.sha256===sha256&&row.reply.until>now();
  },
 };
}
