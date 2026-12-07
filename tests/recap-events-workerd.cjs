const {Miniflare,convertV4MiniflareOptions}=require(process.env.MB_MINIFLARE_DIR);
const path=require('node:path');
const assert=require('node:assert/strict');
const root=path.resolve('cloud/musicbox-sync');
const probeToken='f'.repeat(64);
const mf=new Miniflare(convertV4MiniflareOptions({modules:['worker-entry.mjs',...require('node:fs').readdirSync(root).filter(n=>n.endsWith('.mjs')&&n!=='worker-entry.mjs')].map(n=>({type:'ESModule',path:path.join(root,n)})),modulesRoot:root,compatibilityDate:'2026-11-01',durableObjects:{QUEUE:{className:'SyncQueue',useSQLite:true}},bindings:{RECAP_EVENTS_V1:'enabled',RECAP_PROBE_TOKEN:probeToken,RECAP_PROBE_UNTIL:String(Date.now()+300000),PROFILE_TOKENS:JSON.stringify({Ste:'s'.repeat(48),Diego:'d'.repeat(48),Damiano:'a'.repeat(48),Emanuele:'e'.repeat(48),Thomas:'t'.repeat(48)})}}));
const m=new Date().toISOString().slice(0,7), a='a'.repeat(32), b='b'.repeat(32), id=a+':'+('f'.repeat(32));
const req=async(profile,key,install,events=[],operation='sync')=>{
 const body=operation==='delete'?{action:'recap-events-v1',profile,install,operation}:{action:'recap-events-v1',profile,install,operation,month:m,events,includeRemote:true};
 const r=await mf.dispatchFetch('http://localhost/v1',{method:'POST',headers:{origin:'https://stefanovillaggio8-dot.github.io',authorization:'Bearer '+key.repeat(48),'content-type':'application/json'},body:JSON.stringify(body)});
 return [r.status,await r.json()];
};
(async()=>{try{
 const {recapProductionSmoke}=await import('../cloud/musicbox-sync/recap-production-smoke.mjs');
 await recapProductionSmoke('http://localhost','https://stefanovillaggio8-dot.github.io',probeToken,(url,opts)=>mf.dispatchFetch(url,opts));
 const check=async(profile,action,key)=>mf.dispatchFetch('http://localhost/v1',{method:'POST',
  headers:{origin:'https://stefanovillaggio8-dot.github.io',authorization:'Bearer '+key,'content-type':'application/json'},
  body:JSON.stringify({profile,action})});
 assert.equal((await check('Ste','list',probeToken)).status,401);
 assert.equal((await check('__recap_probe_a','list',probeToken)).status,401);
 assert.equal((await check('__recap_probe_a','recap-events-v1','s'.repeat(48))).status,401);
 const [health,h]=await (async()=>{const r=await mf.dispatchFetch('http://localhost/health');return [r.status,await r.json()]})();assert.equal(health,200);assert.equal(h.recapEventsEnabled,true);
 const results=await Promise.all([req('Ste','s',a,[[id,'test-one',14000]]),req('Ste','s',a,[[id,'test-one',12000]])]);
 assert.ok(results.every(([s,v])=>s===200&&v.ok));
 const [status,out]=await req('Ste','s',b);assert.equal(status,200);assert.deepEqual(out.remote,[['test-one',1,14000]]);
 for(const [profile,k] of [['Diego','d'],['Damiano','a'],['Emanuele','e'],['Thomas','t']]){
 assert.equal((await req(profile,'s',b))[0],401);assert.deepEqual((await req(profile,k,b))[1].remote,[]);
 }
 assert.equal((await req('Ste','s',a,[],'delete'))[0],200);
 assert.deepEqual((await req('Ste','s',b))[1].remote,[]);
 assert.equal((await req('Ste','s',a,[[id,'test-one',14000]]))[0],409);
 console.log('Workerd SQLite: five-profile admission/isolation, transactional concurrent replays, monotonic duration, and revocation passed.');
}finally{await mf.dispose()}})().catch(e=>{console.error(e);process.exitCode=1;});
