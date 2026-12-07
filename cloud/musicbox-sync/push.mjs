const te=new TextEncoder();
const utf8=value=>te.encode(value);
const join=(...bytes)=>{
  const out=new Uint8Array(bytes.reduce((n,x)=>n+x.length,0));
  let p=0;for(const x of bytes){out.set(x,p);p+=x.length;}
  return out;
};
export function b64url(bytes){
  return btoa(String.fromCharCode(...bytes)).replace(/\+/g,"-").replace(/\//g,"_").replace(/=+$/,"");
}
export function from64(value,length){
  if(typeof value!=="string"||!value.length||value.length>100||!/^[A-Za-z0-9_-]+$/.test(value))throw Error("Invalid key encoding");
  const x=Uint8Array.from(atob(value.replace(/-/g,"+").replace(/_/g,"/")),c=>c.charCodeAt(0));
  if(x.length!==length||b64url(x)!==value)throw Error("Invalid key encoding");
  return x;
}
export function pushEndpoint(raw){
  if(typeof raw!=="string"||raw.length>2048||!/^[\x21-\x7e]+$/.test(raw)||raw.includes("\\"))return null;
  let u;try{u=new URL(raw);}catch{return null;}
  if(u.href!==raw||u.protocol!=="https:"||u.port||u.username||u.password||u.search||u.hash)return null;
  const h=u.hostname,p=u.pathname;
  if((h==="web.push.apple.com"||/^[a-z0-9-]+\.push\.apple\.com$/.test(h))&& /^\/[A-Za-z0-9_~-]{15,1800}$/.test(p))return u;
  if(h==="fcm.googleapis.com"&&/^\/fcm\/send\/[A-Za-z0-9_:.~-]{15,1800}$/.test(p))return u;
  if(h==="updates.push.services.mozilla.com"&&/^\/wpush\/v[12]\/[A-Za-z0-9_~-]{15,1800}$/.test(p))return u;
  return null;
}
export async function readPushSubscription(raw){
  if(!pushEndpoint(raw?.endpoint))return null;
  try{
    const p256dh=raw.keys?.p256dh,auth=raw.keys?.auth;
    await crypto.subtle.importKey("raw",from64(p256dh,65),{name:"ECDH",namedCurve:"P-256"},false,[]);
    from64(auth,16);
    return {endpoint:raw.endpoint,keys:{p256dh,auth}};
  }catch{return null;}
}
export async function pushConfig(env){
  if(env?.MUSICBOX_PUSH_ENABLED!=="true")return null;
  try{
    const jwk=JSON.parse(env.PUSH_VAPID_PRIVATE_JWK);
    const subject=env.PUSH_VAPID_SUBJECT||"";
    if(subject!=="https://stefanovillaggio8-dot.github.io/music-box/" && !/^mailto:[^\s@]+@[^\s@.]+(?:\.[^\s@.]+)+$/.test(subject))return null;
    if(jwk.kty!=="EC"||jwk.crv!=="P-256")return null;
    const publicKey=b64url(join(Uint8Array.of(4),from64(jwk.x,32),from64(jwk.y,32)));
    const signingKey=await crypto.subtle.importKey("jwk",{kty:"EC",crv:"P-256",x:jwk.x,y:jwk.y,d:jwk.d},
      {name:"ECDSA",namedCurve:"P-256"},false,["sign"]);
    return {publicKey,signingKey,sub:env.PUSH_VAPID_SUBJECT};
  }catch{return null;}
}
async function derive(ikm,salt,info,bits){
  const k=await crypto.subtle.importKey("raw",ikm,"HKDF",false,["deriveBits"]);
  return crypto.subtle.deriveBits({name:"HKDF",hash:"SHA-256",salt,info},k,bits);
}
export async function encodePush(sub,payload){
  const plain=utf8(JSON.stringify(payload));
  if(plain.length>1000)throw Error("Push content too large");
  const ua=from64(sub.keys.p256dh,65),auth=from64(sub.keys.auth,16);
  const algo={name:"ECDH",namedCurve:"P-256"};
  const client=await crypto.subtle.importKey("raw",ua,algo,false,[]);
  const pair=await crypto.subtle.generateKey(algo,true,["deriveBits"]);
  const server=new Uint8Array(await crypto.subtle.exportKey("raw",pair.publicKey));
  const shared=await crypto.subtle.deriveBits({...algo,public:client},pair.privateKey,256);
  const ikm=await derive(shared,auth,join(utf8("WebPush: info\0"),ua,server),256);
  const salt=crypto.getRandomValues(new Uint8Array(16));
  const cek=await derive(ikm,salt,utf8("Content-Encoding: aes128gcm\0"),128);
  const nonce=await derive(ikm,salt,utf8("Content-Encoding: nonce\0"),96);
  const key=await crypto.subtle.importKey("raw",cek,"AES-GCM",false,["encrypt"]);
  const encrypted=new Uint8Array(await crypto.subtle.encrypt({name:"AES-GCM",iv:nonce},key,join(plain,Uint8Array.of(2))));
  return join(salt,Uint8Array.of(0,0,16,0,65),server,encrypted);
}
const KINDS=new Set(["ready","completed","action","test"]);
export async function sendPush(sub,kind,config,{fetcher=fetch,now=Date.now()}={}){
  const url=pushEndpoint(sub?.endpoint);
  if(!url||!KINDS.has(kind)||!config)return 0;
  try{
    const jwt=b64url(utf8('{"typ":"JWT","alg":"ES256"}'))+"."+b64url(utf8(JSON.stringify({
      aud:url.origin,exp:Math.floor(now/1000)+3600,sub:config.sub
    })));
    const sig=b64url(new Uint8Array(await crypto.subtle.sign({name:"ECDSA",hash:"SHA-256"},config.signingKey,utf8(jwt))));
    const res=await fetcher(url.href,{method:"POST",redirect:"error",signal:AbortSignal.timeout(5000),headers:{
      "Authorization":"vapid t="+jwt+"."+sig+", k="+config.publicKey,
      "Content-Type":"application/octet-stream","Content-Encoding":"aes128gcm",
      "TTL":"3600","Urgency":"normal","Topic":"musicbox-"+kind
    },body:await encodePush(sub,{v:1,kind})});
    if(res.body)await res.body.cancel().catch(()=>{});
    return res.status;
  }catch{return 0;}
}
