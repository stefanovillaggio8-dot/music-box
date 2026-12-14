// Usage: node cron-idle-counter-sqlite.mjs BASE_WORKER.mjs CANDIDATE_WORKER.mjs
// Node 24 native SQLite in memory. Remote dependencies and time use fixtures.
import {readFileSync} from "node:fs";
import {DatabaseSync} from "node:sqlite";
const [b,c]=process.argv.slice(2);
if(!b||!c)throw Error("Provide base and candidate worker.mjs paths");
const prior=readFileSync(b,"utf8"),current=readFileSync(c,"utf8");

const ref="ec55376e2fd4f752c34b2db5beab22a13a5c59ec", flag="LICENSED_CLOUD_IDLE_CRON_FAST_V1",
  t=Date.UTC(2026,11,14,22,0), id="d".repeat(40), slot="v1:cloud-cron:last";
let now=t;
const copy=x=>x===undefined?undefined:JSON.parse(JSON.stringify(x));
class Clock extends Date{static now(){return now;}}
class Reply {constructor(value,{status=200}={}){this.value=value;this.status=status;this.ok=status>=200&&status<300;} async json(){return this.value;} static json(...args){return new this(...args);}}
const injections={Date:Clock,Response:Reply,Request:class {constructor(_url,args){this.payload=JSON.parse(args?.body??"null");}json(){return this.payload;}},
  exactPilotEnabled:e=>e.LICENSED_CLOUD_EXACT_PILOT_V1==="enabled",readExactPilot:()=>null,isolatedLauncherIdentity:()=>true,
  cloudOidcProfile:()=>"Ste",exactPublicationReplay:()=>false,isExactSecondLease:r=>r.exactSecond===true,exactPublicationLease:r=>r.exactReplay===true,
  STE_SPOTIFY_ENROLLMENT_ACTIONS:new Set(),RHYTHM_ACTION:"rhythm-fixture",EVENTS_ACTION:"events-fixture",VERIFIED_PLAYLIST_ORIGIN:"spotify-verified",
  console:{info(){}},pinnedLicensedSource:()=>({spotifyId:"fixture"}),pinnedLicensedProof:()=>true,
  crypto:{subtle:{async digest(){return new Uint8Array(32).fill(221);}}},TextEncoder:class {encode(){return "fixture";}}};
function worker(source){
  const transformed=source.replace(/^import .+;[ \t]*$/gm,"").replace(/^export default \{/m,"const ingress = {").replace(/^export (?=(?:async |class |const |function ))/gm,"");
  return new Function(...Object.keys(injections),transformed+"\nreturn {SyncQueue,queueReady,ingress};")(...Object.values(injections));
}
const fail=(l,m)=>{throw Error(l+" "+JSON.stringify(m))};
function equal(a,b,m){if(JSON.stringify(a)!==JSON.stringify(b))fail(m,{actual:a,expected:b});}
const row=(x={})=>({id,planId:id,kind:"manual-batch",state:"queued",at:t-1,nativeFence:true,...x});
function fixture(E,D,{enabled=true,doEnabled=enabled,eligible=false,items,windowsAt,ready=true}={}){
  const count={publisher:0,rpc:0,transactions:0,gets:0,puts:0};
  const db=new DatabaseSync(":memory:");db.exec("CREATE TABLE state (k TEXT PRIMARY KEY,doc TEXT NOT NULL)");
  const sel=db.prepare("SELECT doc FROM state WHERE k=?"), put=db.prepare("INSERT OR REPLACE INTO state VALUES (?,?)"), del=db.prepare("DELETE FROM state WHERE k=?");
  const rows={get(k){const r=sel.get(k);return r?JSON.parse(r.doc):undefined;},set(k,v){put.run(k,JSON.stringify(v));},delete:k=>del.run(k).changes===1};
  if(eligible){
    rows.set("plan:"+id,{id,origin:"manual",state:"ready",independentTrack:true,total:1,received:1,review:0,published:0});
    rows.set("plan:"+id+":p:0",[{position:1}]);rows.set("independent-track:"+id,{status:"waiting"});
  }
  rows.set("v1",{items:items??(eligible?[row()]:[]),runnerAt:0,runnerState:"online",
    ...(windowsAt!==undefined?{nativeWindowsPresence:{ready:true,at:windowsAt}}:{})});
  let onReady=null,rpcError=null, txTail=Promise.resolve();
  const tx={get:async k=>{count.gets++;return copy(rows.get(k))},put:async(k,v)=>{count.puts++;rows.set(k,copy(v))},delete:async k=>rows.delete(k)};
  const storage={get:async k=>{await txTail;return tx.get(k);},transaction:fn=>{
    count.transactions++;
    const next=txTail.then(async()=>{db.exec("BEGIN");try{const result=await fn(tx);db.exec("COMMIT");return result;}catch(e){db.exec("ROLLBACK");throw e;}});
    txTail=next.catch(()=>{});return next;}};
  const base={PROFILE_TOKENS:JSON.stringify({Ste:"v".repeat(43)}),LICENSED_CLOUD_CRON_GATE_V1:"enabled",LICENSED_CLOUD_STE_RELEASE_V1:"enabled",NATIVE_PUBLISHER_FENCE_V1:"enabled",
  PUBLISHER_PROOF:{licensedSteReady:async()=>{count.publisher++;return onReady?onReady():ready;},lookupCommitted:async()=>{throw Error("unexpected lookup");}}};
  const doEnv={...base,[flag]:doEnabled?"enabled":"disabled"};
  const instance=new D.SyncQueue({id:{name:"Ste"},storage},doEnv);
  const env={...base,[flag]:enabled?"enabled":"disabled",QUEUE:{idFromName:n=>n,get:n=>{
    if(n!=="Ste")throw Error("unexpected profile");return {fetch:async (_u,o)=>{count.rpc++;if(rpcError)throw rpcError;return instance.fetch({json:()=>JSON.parse(o.body)});}};}}};
  return {count,rows,env,doEnv,setReadiness:fn=>{onReady=fn;},setRpcError:err=>{rpcError=err;},call:(tick=now)=>E.queueReady(env,tick)};
}
const baseline=worker(prior);
const impl=worker(current);
async function hour(E,D,enabled,items=[]){const f=fixture(E,D,{enabled,items});for(let i=0;i<6;i++){now=t+i*600000;equal(await f.call(),{ready:false},"hour no dispatch");}return f.count;}
const measuredBaseline=await hour(baseline,baseline,false);
equal(measuredBaseline,{publisher:6,rpc:6,transactions:6,gets:6,puts:0},"baseline read-only hourly");
const measuredIdle=await hour(impl,impl,true);
equal(measuredIdle,{publisher:0,rpc:6,transactions:0,gets:6,puts:0},"new no-readiness empty hourly");
const measuredBusy=await hour(impl,impl,true,[row({state:"active",until:t+3660000})]);
equal(measuredBusy,{publisher:0,rpc:6,transactions:0,gets:6,puts:0},"new no-readiness busy hourly");
now=t;
const disabled=fixture(impl,impl,{enabled:false});equal(await disabled.call(),{ready:false},"flag off");equal(disabled.count,{publisher:1,rpc:1,transactions:1,gets:1,puts:0},"default exact baseline");
for(const [e,d,enabled,doEnabled] of [[impl,baseline,true,false],[baseline,impl,false,true],[impl,impl,true,false]]){
  now=t;const mixed=fixture(e,d,{enabled,doEnabled,eligible:true});
  equal(await mixed.call(),{ready:true},"mixed old/new eligible");
  equal(mixed.count.publisher,1,"mixed may not bypass readiness");equal(mixed.count.puts,1,"mixed consumes one reservation");
}
now=t;
const ready=fixture(impl,impl,{eligible:true,windowsAt:t-89999});equal(await ready.call(),{ready:false},"Windows owns priority until inclusive 89999ms");
equal(ready.count.publisher,0,"fresh Windows is definitely ineligible");
now=t;
const atExpiry=fixture(impl,impl,{eligible:true,windowsAt:t-90000});equal(await atExpiry.call(),{ready:true},"exact 90s threshold remains");
equal(atExpiry.count.publisher,1,"eligible requires publisher assurance");equal(atExpiry.count.puts,1,"exactly one reservation");
now=t;
const real=fixture(impl,impl,{eligible:true});const concurrent=await Promise.all([real.call(t),real.call(t)]);
equal(concurrent.filter(x=>x.ready).length,1,"serial atomic reserve across concurrent ticks");equal(real.count.puts,1,"single durable consumption");
now=t;
const race=fixture(impl,impl,{eligible:true});race.setReadiness(async()=>{
  now=t+30;const r=race.rows.get("v1");r.nativeWindowsPresence={at:now,ready:true};race.rows.set("v1",r);return true;});
equal(await race.call(t),{ready:false},"Windows arrival during readiness must win");equal(race.count.puts,0,"no reserve following race");
now=t;
const cancel=fixture(impl,impl,{eligible:true});cancel.setReadiness(async()=>{
  const r=cancel.rows.get("v1");r.items[0].state="paused";cancel.rows.set("v1",r);return true;});
equal(await cancel.call(t),{ready:false},"pause racing with ready probe");equal(cancel.count.puts,0,"no paused job reserved");
now=t;
for(const exactField of ["exactSecond","exactReplay"]){
  const expired=fixture(impl,impl,{items:[row({state:"active",until:t-1,[exactField]:true})]});
  equal(await expired.call(),{ready:false},"expired lease terminal settlement must not reserve");
  equal(expired.count.publisher,1,"don't skip exact expired settlement readiness check");equal(expired.rows.get("v1").items[0].state,"error","expires terminal exact lease as before");
}
now=t;
const unable=fixture(impl,impl,{eligible:true,ready:false});equal(await unable.call(),{ready:false},"publisher not ready");equal(unable.count.puts,0,"no writes before readiness");
const offline=fixture(impl,impl,{eligible:true,ready:false});offline.setRpcError(new Error("synthetic out-of-service"));
equal(await offline.call(),{ready:false},"preserve old publisher-unready rpc-failure result");
const unavailable=fixture(impl,impl,{eligible:true,ready:true});unavailable.setRpcError(new Error("synthetic unavailable"));let err;try{await unavailable.call();}catch(e){err=e.message;}
equal(err,"synthetic unavailable","retain old queue connectivity error");equal(unavailable.count.puts,0,"no write on failure");
now=t;
const exact=fixture(impl,impl,{eligible:true});exact.env.LICENSED_CLOUD_EXACT_PILOT_V1=exact.doEnv.LICENSED_CLOUD_EXACT_PILOT_V1="enabled";
equal(await exact.call(),{ready:false},"pilot protocol kept separate");
const result={source:ref,mode:"isolated exact worker with synthetic dependencies/time; not provider metrics",baseline:measuredBaseline,fastIdle:measuredIdle,fastBusy:measuredBusy,checked:"flag off; mixed versions; strict 90s; concurrent claims; Windows/pause during readiness; exact settlement; publisher and queue failures"};

const readySamples=[];
for(const [f,s] of [[baseline,false],[impl,true]]){
  now=t;const eligible=fixture(f,f,{enabled:s,eligible:true});
  equal(await eligible.call(),{ready:true},"eligible benchmark reserves");
  readySamples.push(eligible.count);
  const external=new globalThis.Request("https://musicbox-sync.test.invalid/v1",{
    method:"POST",headers:{"content-type":"application/json",authorization:"Bearer "+"v".repeat(43)},
    body:JSON.stringify({profile:"Ste",action:"cron-reserve",tick:null,idleProbeTick:t})
  });
  const denied=await f.ingress.fetch(external,{PROFILE_TOKENS:JSON.stringify({Ste:"v".repeat(43)}), QUEUE:{get(){throw Error("public transport escaped");}}});
  equal(denied.status,404,"public caller denied internal probe regardless of code version");
}
console.log(JSON.stringify({...result,storage:"actual SQLite in memory, remote bindings simulated",eligible:{baseline:readySamples[0],candidate:readySamples[1]},publicOldAndNew:404},null,2));
