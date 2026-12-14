// Device/Worker-neutral PKCE refresh only. No login, credential discovery or storage.
// Ref: Spotify for Developers > Web API > Authorization > Refresh Tokens.
const TOKEN_URL = "https://accounts.spotify.com/api/token";
const MAX_GRANT_MS = 180 * 24 * 60 * 60 * 1000;
const MAX_ACCESS_SECONDS = 3600;
const REQUEST_MS = 6000, RESERVATION_MS = 20000;
const flights = new WeakMap(); // One refresh per vault/profile in this JS runtime.
const key = (v, max=160) => typeof v==="string" && v.length>0 && v.length<=max && !/[\s\u0000-\u001f\u007f]/u.test(v);
const token = v => typeof v==="string" && /^[A-Za-z0-9._~+/=-]{1,4096}$/u.test(v);
const scopes = v => Array.isArray(v) && v.length<=100 &&
  v.every(x=>typeof x==="string" && /^[a-z][a-z0-9-]{0,80}$/u.test(x)) && new Set(v).size===v.length;
const grantFields = ["profile", "clientId", "subject", "grantId", "issuedAt", "refreshExpiresAt"];
const same = (a,b) => !!a && !!b && grantFields.every(k=>a[k]===b[k]);
const expected = value => Object.fromEntries([...grantFields,"revision"].map(k=>[k,value[k]]));
const view = value => ({profile:value.profile, subject:value.subject, grantId:value.grantId,
  accessToken:value.accessToken, scopes:[...value.scopes]});

/**
 * Wire only to an authorized, already enrolled Music Box grant. No defaults.
 * vault.read(profile) returns {profile,clientId,subject,grantId,revision,issuedAt,
 *   refreshExpiresAt,accessExpiresAt,accessToken,refreshToken,scopes,disabled?,refreshLease?}.
 * Timestamps are epoch milliseconds; issue and grant-expiry originate in the
 * secure grant enrollment, not when this module starts or when refresh runs.
 * vault.compareAndSwap(profile, expected, next) must atomically match every
 * expected grant field and revision, increment revision, and return true only
 * after persisting. Missing/unknown/expired grants and failures return null.
 * The vault owns OS-backed secret storage. A CAS lease fences independent
 * processes sharing that vault; a second caller receives no token while another
 * process is refreshing. Same-runtime callers on the same vault share the result.
 */
export function createSpotifyPkceTokenSource({profile,clientId,vault,fetcher,now=Date.now}={}) {
  if (!key(profile,80) || !key(clientId,128) || !vault || typeof vault.read!=="function" ||
      typeof vault.compareAndSwap!=="function" || typeof fetcher!=="function" || typeof now!=="function")
    throw new TypeError("Invalid Spotify token source configuration");
  let active=flights.get(vault);
  if (!active) flights.set(vault,active=new Map());

  function eligible(record, time) {
    return Number.isSafeInteger(time) && record?.profile===profile && record.clientId===clientId &&
      record.disabled!==true && key(record.subject) && key(record.grantId) &&
      Number.isSafeInteger(record.revision) && record.revision>=0 &&
      Number.isSafeInteger(record.issuedAt) && record.issuedAt>0 && record.issuedAt<=time &&
      Number.isSafeInteger(record.refreshExpiresAt) && record.refreshExpiresAt>time &&
      record.refreshExpiresAt-record.issuedAt<=MAX_GRANT_MS &&
      Number.isSafeInteger(record.accessExpiresAt) && record.accessExpiresAt>=0 &&
      token(record.refreshToken) && scopes(record.scopes);
  }
  async function doRefresh(value) {
    const start=now();
    if (!eligible(value,start) || (value.refreshLease && value.refreshLease.until>start)) return null;
    const lease={id:crypto.randomUUID(),until:start+RESERVATION_MS};
    if (await vault.compareAndSwap(profile,expected(value),{...value,refreshLease:lease})!==true)
      return null;
    const held=await vault.read(profile);
    if (!same(held,value) || held.refreshLease?.id!==lease.id) return null;
    let finalized=false;
    const write=async next => {
      finalized=await vault.compareAndSwap(profile,expected(held),{...next,refreshLease:null})===true;
      return finalized;
    };
    try {
      if (!eligible(held,now()) || now()>=lease.until) return null;
      const response=await fetcher(TOKEN_URL,{method:"POST",redirect:"manual",credentials:"omit",
        cache:"no-store",referrerPolicy:"no-referrer",signal:AbortSignal.timeout(REQUEST_MS),
        headers:{"content-type":"application/x-www-form-urlencoded","accept":"application/json"},
        body:new URLSearchParams({client_id:clientId,grant_type:"refresh_token",refresh_token:held.refreshToken})});
      if (!response || response.redirected || (response.url && response.url!==TOKEN_URL) ||
          (response.status!==200 && response.status!==400)) return null;
      const remote=await response.json().catch(()=>null);
      const time=now();
      if (!eligible(held,time) || time>=lease.until || !remote) return null;
      if (response.status===400) {
        // Only a definitive invalid_grant ends reuse. No authorization URL is generated.
        if (remote.error==="invalid_grant")
          await write({...held,disabled:true,accessToken:"",refreshToken:"",accessExpiresAt:0});
        return null;
      }
      const nextScopes=Object.hasOwn(remote,"scope")
        ? (typeof remote.scope==="string" ? remote.scope.trim().split(/\s+/u).filter(Boolean) : null)
        : [...held.scopes];
      const nextRefresh=Object.hasOwn(remote,"refresh_token")?remote.refresh_token:held.refreshToken;
      if (!token(remote.access_token) || !token(nextRefresh) ||
          !Number.isInteger(remote.expires_in) || remote.expires_in<1 || remote.expires_in>MAX_ACCESS_SECONDS ||
          !scopes(nextScopes) || nextScopes.some(scope=>!held.scopes.includes(scope))) return null;
      const next={...held,accessToken:remote.access_token,refreshToken:nextRefresh,scopes:nextScopes,
        accessExpiresAt:Math.min(time+remote.expires_in*1000,held.refreshExpiresAt)};
      if (!await write(next)) return null;
      const saved=await vault.read(profile);
      return same(saved,next) && eligible(saved,now()) && saved.accessToken===next.accessToken &&
        saved.accessExpiresAt>now() ? view(saved) : null;
    } finally {
      if (!finalized) {
        // CAS cannot release a replacement grant or another process's lease.
        try { await vault.compareAndSwap(profile,expected(held),{...held,refreshLease:null}); }
        catch { /* The lease expires. No exception or credential escapes. */ }
      }
    }
  }

  async function refreshRecord(value) {
    const existing=active.get(profile);
    if (existing) return same(existing.value,value)? await existing.promise : null;
    const flight={value,promise:null};
    flight.promise=Promise.resolve().then(()=>doRefresh(value)).catch(()=>null);
    active.set(profile,flight);
    try { return await flight.promise; }
    finally { if (active.get(profile)===flight) active.delete(profile); }
  }

  return Object.freeze({
    async get(input) {
      if (input?.profile!==profile) return null;
      try {
        const value=await vault.read(profile), time=now();
        if (!eligible(value,time)) return null;
        return token(value.accessToken) && value.accessExpiresAt>time ? view(value) : await refreshRecord(value);
      } catch { return null; }
    },
    async refresh(input) {
      if (input?.profile!==profile || !key(input.subject) || !key(input.grantId)) return null;
      try {
        const value=await vault.read(profile);
        if (!eligible(value,now()) || value.subject!==input.subject || value.grantId!==input.grantId) return null;
        return await refreshRecord(value);
      } catch { return null; }
    }
  });
}
