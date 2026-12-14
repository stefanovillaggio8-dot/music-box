// Private to the existing Ste Durable Object. Never call it with browser storage,
// and never serialize the private credential record or Spotify responses to HTTP.
export const STE_SPOTIFY_REDIRECT="https://stefanovillaggio8-dot.github.io/music-box/";
export const STE_SPOTIFY_ENROLLMENT_ACTIONS=new Set(["spotify-ste-status","spotify-ste-start","spotify-ste-finish","spotify-ste-confirm","spotify-ste-cancel","spotify-ste-disconnect"]);
const PROFILE="Ste", CLIENT="97b894cf504b412fa96e5a7ced1880c4", SCOPE="playlist-read-private";
const AUTH="https://accounts.spotify.com/authorize", TOKEN="https://accounts.spotify.com/api/token", ME="https://api.spotify.com/v1/me";
const STORE="spotify-ste-vault:v1:grant", PENDING="spotify-ste-vault:v1:pending";
const PIN="spotify-ste-vault:v1:pin", EPOCH="spotify-ste-vault:v1:epoch";
const TTL=5*60*1000, GRANT_TTL=180*24*60*60*1000;
const encoder=new TextEncoder(), decoder=new TextDecoder("utf-8",{fatal:true});
const b64=bytes=>btoa(String.fromCharCode(...bytes)).replace(/=/gu,"").replace(/\+/gu,"-").replace(/\//gu,"_");
const from64=value=>Uint8Array.from(atob(value.replace(/-/gu,"+").replace(/_/gu,"/").padEnd(Math.ceil(value.length/4)*4,"=")),c=>c.charCodeAt(0));
const random=(size=32)=>b64(crypto.getRandomValues(new Uint8Array(size)));
const ticketPattern=/^[A-Za-z0-9_-]{42}[AEIMQUYcgkosw048]$/u;
const digest=async value=>b64(new Uint8Array(await crypto.subtle.digest("SHA-256",encoder.encode(value))));
const opaque=value=>typeof value==="string"&&/^[A-Za-z0-9._~+/=-]{1,4096}$/u.test(value);
const subject=value=>typeof value==="string"&&/^[A-Za-z0-9._~-]{1,160}$/u.test(value);
const isState=value=>typeof value==="string"&&/^mbste1\.[A-Za-z0-9_-]{43}$/u.test(value);
const isBinder=value=>typeof value==="string"&&/^[a-f0-9]{64}$/u.test(value);
const grantFields=["profile","clientId","subject","grantId","issuedAt","refreshExpiresAt"];
const ok=(fields={})=>({status:200,data:{ok:true,...fields}});
const fail=(status,message)=>({status,message});

export function steSpotifyVaultEnabled(env,profile){
  return profile===PROFILE&&env?.SPOTIFY_STE_VAULT_V1==="enabled"&&env.SPOTIFY_CLIENT_ID===CLIENT&&
    typeof env.SPOTIFY_STE_VAULT_KEY==="string"&&ticketPattern.test(env.SPOTIFY_STE_VAULT_KEY)&&
    (env.SPOTIFY_STE_EXPECTED_ACCOUNT_ID===undefined||env.SPOTIFY_STE_EXPECTED_ACCOUNT_ID===""||subject(env.SPOTIFY_STE_EXPECTED_ACCOUNT_ID));
}
function cryptoBox(key){
  const imported=crypto.subtle.importKey("raw",from64(key),"AES-GCM",false,["encrypt","decrypt"]);
  const aad=name=>encoder.encode(JSON.stringify([name,PROFILE,CLIENT]));
  return {
    async open(name,raw){
      if(raw===undefined||raw===null)return null;
      if(raw.v!==1||typeof raw.iv!=="string"||!/^[A-Za-z0-9_-]{16}$/u.test(raw.iv)||
         typeof raw.ct!=="string"||!/^[A-Za-z0-9_-]{22,32000}$/u.test(raw.ct))throw Error("Invalid encrypted record");
      const plain=await crypto.subtle.decrypt({name:"AES-GCM",iv:from64(raw.iv),additionalData:aad(name)},await imported,from64(raw.ct));
      return JSON.parse(decoder.decode(plain));
    },
    async seal(name,value){
      const iv=crypto.getRandomValues(new Uint8Array(12));
      const ct=await crypto.subtle.encrypt({name:"AES-GCM",iv,additionalData:aad(name)},await imported,encoder.encode(JSON.stringify(value)));
      return {v:1,iv:b64(iv),ct:b64(new Uint8Array(ct))};
    },
    async read(tx,name){return this.open(name,await tx.get(name));},
    async put(tx,name,value){await tx.put(name,await this.seal(name,value));}
  };
}
export function makeSteSpotifyVault({storage,env}={}){
  if(!steSpotifyVaultEnabled(env,PROFILE)||!storage?.transaction)return null;
  const box=cryptoBox(env.SPOTIFY_STE_VAULT_KEY);
  const allow=record=>record?.profile===PROFILE&&record.clientId===CLIENT&&subject(record.subject)&&
    (!env.SPOTIFY_STE_EXPECTED_ACCOUNT_ID||env.SPOTIFY_STE_EXPECTED_ACCOUNT_ID===record.subject);
  return Object.freeze({
    async read(profile){
      if(profile!==PROFILE)return null;
      const record=await box.read(storage,STORE);
      return allow(record)?record:null;
    },
    async compareAndSwap(profile,expected,next){
      if(profile!==PROFILE||!allow(next)||!expected)return false;
      return storage.transaction(async tx=>{
        const current=await box.read(tx,STORE);
        if(!allow(current)||!Number.isSafeInteger(current.revision)||current.revision<0||
           current.revision>=Number.MAX_SAFE_INTEGER||current.revision!==expected.revision||
           !grantFields.every(k=>current[k]===expected[k]&&expected[k]===next[k]))return false;
        await box.put(tx,STORE,{...next,revision:current.revision+1});
        if(next.disabled===true)await tx.delete(EPOCH);
        return true;
      });
    }
  });
}
function active(grant,now){
  return grant&&grant.disabled!==true&&Number.isSafeInteger(grant.refreshExpiresAt)&&grant.refreshExpiresAt>now&&opaque(grant.refreshToken);
}
export async function steSpotifyGrantReady({storage,env,now=Date.now}={}){
  try{
    const grant=await makeSteSpotifyVault({storage,env})?.read(PROFILE);
    return Boolean(active(grant,now())&&grant.scopes?.length===1&&grant.scopes[0]===SCOPE);
  }catch{return false;}
}
// An opaque, per-grant barrier (no identity or token) lets queue transactions
// reject writes that race with a disconnect, revoke, or hard expiry.
export async function steSpotifyGrantEpoch(storage,now){
  const gate=await storage.get(EPOCH);
  return subject(gate?.id)&&Number.isSafeInteger(gate.until)&&gate.until>now?gate.id:null;
}
async function installGrant(tx,box,remote,clock){
  const id=random(), expiry=clock+GRANT_TTL;
  await box.put(tx,PIN,{subject:remote.account});
  await box.put(tx,STORE,{profile:PROFILE,clientId:CLIENT,subject:remote.account,grantId:id,revision:0,issuedAt:clock,
    refreshExpiresAt:expiry,accessExpiresAt:Math.min(expiry,clock+remote.accessSeconds*1000),
    accessToken:remote.access,refreshToken:remote.refresh,scopes:[SCOPE],refreshLease:null});
  await tx.put(EPOCH,{id,until:expiry});
}
const sameResponse=(r,url)=>r?.status===200&&!r.redirected&&(!r.url||r.url===url);
async function exchange(fetcher,code,verifier){
  try{
    const options={cache:"no-store",redirect:"manual",credentials:"omit",referrerPolicy:"no-referrer"};
    const r=await fetcher(TOKEN,{...options,method:"POST",signal:AbortSignal.timeout(6000),
      headers:{accept:"application/json","content-type":"application/x-www-form-urlencoded"},
      body:new URLSearchParams({client_id:CLIENT,grant_type:"authorization_code",code,redirect_uri:STE_SPOTIFY_REDIRECT,code_verifier:verifier})});
    if(!sameResponse(r,TOKEN))return {error:502};
    const token=await r.json();
    if(!opaque(token?.access_token)||!opaque(token?.refresh_token)||String(token.token_type).toLowerCase()!=="bearer"||
       !Number.isInteger(token.expires_in)||token.expires_in<1||token.expires_in>3600||token.scope!==SCOPE)return {error:403};
    const me=await fetcher(ME,{...options,signal:AbortSignal.timeout(6000),
      headers:{accept:"application/json",authorization:"Bearer "+token.access_token}});
    if(!sameResponse(me,ME))return {error:403};
    const identity=await me.json();
    if(!subject(identity?.account_id))return {error:403};
    const label=typeof identity.display_name==="string"?identity.display_name.replace(/[\p{Cc}\p{Cf}]/gu,"").trim().slice(0,100):"";
    const publicId=subject(identity.id)?identity.id:"";
    return {account:identity.account_id,access:token.access_token,refresh:token.refresh_token,accessSeconds:token.expires_in,
      label:label&&publicId?label+" ("+publicId+")":label||publicId};
  }catch{return {error:502};}
}

// Only the Worker can call this after its paired Ste bearer, fixed HTTPS origin,
// and action have been validated. The binder is the Worker-generated digest of
// the current pairing credential (not the credential itself).
export async function handleSteSpotifyEnrollment({storage,env,profile,binder,action,state,code,ticket,now=Date.now,fetcher=fetch}={}){
  if(!steSpotifyVaultEnabled(env,profile)||!STE_SPOTIFY_ENROLLMENT_ACTIONS.has(action)||!storage?.transaction)return fail(404,"Collegamento Spotify di Ste non attivo");
  if(!isBinder(binder))return fail(401,"Accesso non autorizzato");
  try{
    const box=cryptoBox(env.SPOTIFY_STE_VAULT_KEY),startTime=now();
    if(action==="spotify-ste-disconnect"){
      await storage.transaction(async tx=>{await tx.delete(PENDING);await tx.delete(STORE);await tx.delete(EPOCH);});
      return ok({state:"disconnected"});
    }
    if(action==="spotify-ste-status"){
      const grant=await box.read(storage,STORE);
      const connected=active(grant,startTime)&&(!env.SPOTIFY_STE_EXPECTED_ACCOUNT_ID||env.SPOTIFY_STE_EXPECTED_ACCOUNT_ID===grant.subject);
      return ok({state:connected?"linked":grant?"expired":"unlinked",canEnroll:env.SPOTIFY_STE_ENROLLMENT_V1==="enabled"});
    }
    if(action==="spotify-ste-cancel"){
      if(!isState(state))return fail(401,"Ritorno Spotify non valido o scaduto");
      await storage.transaction(async tx=>{
        const pending=await box.read(tx,PENDING);
        if(pending?.state===state&&pending.binder===binder)await tx.delete(PENDING);
      });
      return ok({state:"cancelled"});
    }
    if(env.SPOTIFY_STE_ENROLLMENT_V1!=="enabled")return fail(404,"Collegamento Spotify di Ste non attivo");
    if(action==="spotify-ste-start"){
      const nonce="mbste1."+random(),verifier=random(48);
      const challenge=b64(new Uint8Array(await crypto.subtle.digest("SHA-256",encoder.encode(verifier))));
      const prepared=await storage.transaction(async tx=>{
        const grant=await box.read(tx,STORE);
        if(active(grant,startTime))return false;
        const pending=await box.read(tx,PENDING);
        if(pending?.until>startTime)return false;
        await box.put(tx,PENDING,{state:nonce,binder,verifier,until:startTime+TTL,claim:null});
        return true;
      });
      if(!prepared)return fail(409,"Profilo già collegato o collegamento in corso");
      const url=new URL(AUTH);
      url.search=new URLSearchParams({client_id:CLIENT,response_type:"code",redirect_uri:STE_SPOTIFY_REDIRECT,
        scope:SCOPE,state:nonce,code_challenge:challenge,code_challenge_method:"S256",show_dialog:"true"}).toString();
      return ok({url:url.href});
    }
    if(action==="spotify-ste-confirm"){
      if(!isState(state)||typeof ticket!=="string"||!ticketPattern.test(ticket))return fail(401,"Conferma account non valida o scaduta");
      const ticketHash=await digest(ticket);
      return await storage.transaction(async tx=>{
        const pending=await box.read(tx,PENDING),clock=now();
        if(pending?.state!==state||pending.binder!==binder||pending.until<=clock||pending.ticketHash!==ticketHash||!pending.sealed)
          return fail(401,"Conferma account non valida o scaduta");
        const remote=await cryptoBox(ticket).open(PENDING,pending.sealed);
        const pin=await box.read(tx,PIN), wanted=env.SPOTIFY_STE_EXPECTED_ACCOUNT_ID||pin?.subject;
        await tx.delete(PENDING);
        if(!subject(remote?.account)||(wanted&&wanted!==remote.account))return fail(403,"Questo account Spotify non corrisponde al profilo Ste");
        await installGrant(tx,box,remote,clock);
        return ok({state:"linked"});
      });
    }
    if(!isState(state)||!opaque(code))return fail(401,"Ritorno Spotify non valido o scaduto");
    const claim=random();
    const reserved=await storage.transaction(async tx=>{
      const pending=await box.read(tx,PENDING);
      if(!pending||pending.state!==state||pending.binder!==binder||pending.claim||pending.until<=now())return null;
      await box.put(tx,PENDING,{...pending,claim,verifier:null});
      return pending.verifier;
    });
    if(!reserved)return fail(401,"Ritorno Spotify non valido o scaduto");
    // Remote exchange occurs once, only after the Durable Object claimed the
    // state, and outside the storage transaction. No network during CAS.
    const remote=await exchange(fetcher,code,reserved);
    return await storage.transaction(async tx=>{
      const pending=await box.read(tx,PENDING),clock=now();
      if(pending?.claim!==claim||pending.until<=clock)return fail(401,"Ritorno Spotify non valido o scaduto");
      await tx.delete(PENDING);
      if(remote.error)return fail(remote.error,"Spotify non ha confermato il collegamento in sola lettura");
      const pin=await box.read(tx,PIN), prior=await box.read(tx,STORE);
      const wanted=env.SPOTIFY_STE_EXPECTED_ACCOUNT_ID||pin?.subject||prior?.subject;
      if(wanted&&wanted!==remote.account)return fail(403,"Questo account Spotify non corrisponde al profilo Ste");
      if(wanted){await installGrant(tx,box,remote,clock);return ok({state:"linked"});}
      if(!remote.label)return fail(403,"Spotify non ha fornito un nome account da verificare");
      const proof=random();
      // No persistent grant until the operator explicitly recognizes this
      // account. This short-lived record cannot be decrypted with the vault
      // secret alone; the additional one-time ticket stays in the same page.
      await box.put(tx,PENDING,{state,binder,until:Math.min(pending.until,clock+60000),claim,
        ticketHash:await digest(proof),sealed:await cryptoBox(proof).seal(PENDING,remote)});
      return ok({state:"confirm-account",label:remote.label,ticket:proof});
    });
  }catch{return fail(503,"Deposito Spotify di Ste non disponibile");}
}
