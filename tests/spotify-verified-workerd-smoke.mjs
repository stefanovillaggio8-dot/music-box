import assert from "node:assert/strict";
import {mkdtemp, rm} from "node:fs/promises";
import {resolve,join} from "node:path";
import {setTimeout as delay} from "node:timers/promises";
import { pathToFileURL } from "node:url";
const { Miniflare } = await import(process.env.MB_MINIFLARE_MODULE
  ? pathToFileURL(process.env.MB_MINIFLARE_MODULE).href : "miniflare");

const root=resolve(process.argv[2]??"."), workerDir=join(root,"cloud","musicbox-sync");
const database=await mkdtemp(resolve(process.cwd(),"mb-cf-sqlite-"));
const id="Q".repeat(22), link="https://open.spotify.com/playlist/"+id;
const recordingId="S".repeat(22), cover="https://i.scdn.co/image/QAcover";
const credential="a".repeat(48), other="b".repeat(48);
const source="fixture-approved";
let mf,blocked=0;
function start(){
  return new Miniflare({cf:false,port:0,durableObjectsPersist:database,workers:[
    {
      name:"musicbox-test",modules:true,modulesRoot:workerDir,scriptPath:join(workerDir,"worker-entry.mjs"),
      compatibilityDate:"2026-07-30",durableObjects:{QUEUE:{className:"SyncQueue",useSQLite:true}},
      serviceBindings:{PLAYLIST_METADATA_PROVIDER:{name:"playlist-fixture",entrypoint:"Fixture"}},
      bindings:{PROFILE_TOKENS:JSON.stringify({QA:credential,Other:other}),PLAYLIST_METADATA_V1:"enabled",
        PLAYLIST_METADATA_PROFILES:"QA,Other",PLAYLIST_METADATA_SOURCE:source},
      outboundService:()=>{blocked++;return new Response("No external HTTP allowed",{status:451});}
    },
    {name:"playlist-fixture",modules:true,compatibilityDate:"2026-07-30",script:
      'import {WorkerEntrypoint} from "cloudflare:workers";\n'+
      'export class Fixture extends WorkerEntrypoint{async getVerifiedPlaylist({id,link}){'+
      'return {id,link,kind:"playlist",source:"fixture-approved",complete:true,immutableRevisionProven:true,snapshotId:"fixture-1",'+
      'title:"SQLite fixture",cover:"https://i.scdn.co/image/QAcover",coverAuthorized:true,total:112,'+
      'tracks:Array.from({length:112},(_,i)=>i===59?{position:60,unavailable:true}:{position:i+1,'+
      'id:"S".repeat(22),title:"Test recording",artists:["Test artist"],album:"Test album",durationMs:120042})};}}\n'+
      'export default {fetch(){return new Response("Not public",{status:404});}};',
      outboundService:()=>{blocked++;return new Response("No external HTTP allowed",{status:451});}}
  ]});
}
async function call(action,fields={},profile="QA"){
  const response=await mf.dispatchFetch("https://qa.invalid/v1",{method:"POST",
    headers:{origin:"https://stefanovillaggio8-dot.github.io",authorization:"Bearer "+(profile==="QA"?credential:other)},
    body:JSON.stringify({action,profile,...fields})});
  return {status:response.status,data:await response.json()};
}
try{
  mf=start();
  const preview=await call("spotify-preview",{link});
  assert.equal(preview.status,200,JSON.stringify(preview.data));assert.equal(preview.data.preview.playlistMetadataAuto,true);
  const queued=await call("playlist-metadata-request",{link});
  assert.equal(queued.status,200,JSON.stringify(queued.data));
  assert.equal(queued.data.job.state,"pending");
  await mf.dispose();mf=start();
  let approved, observed=[];
  for(let i=0;i<60;i++){
    const r=await call("playlist-metadata-status",{id});
    assert.equal(r.status,200,JSON.stringify(r.data));
    observed.push(r.data.job.state);
    if(r.data.job.state==="error")throw Error("Worker stored error: "+JSON.stringify(r.data));
    if(r.data.job.state==="ready"){approved=r.data.job;break;}
    await delay(250);
  }
  assert.ok(approved,"alarm did not complete after restart: "+JSON.stringify(observed));
  assert.equal(approved.received,112);assert.equal(approved.audioPublished,false);
  const rows=[];
  for(let p=0;p<19;p++){
    const result=await call("plan-read",{id:approved.planId,page:p});
    assert.equal(result.status,200,JSON.stringify(result.data));
    assert.equal(result.data.plan.cover,cover);
    rows.push(...result.data.tracks);
  }
  assert.equal(rows.length,112);assert.equal(rows[59].unavailable,true);
  assert.deepEqual(rows.map(r=>r.position),Array.from({length:112},(_,i)=>i+1));
  assert.equal(rows.filter(r=>r.id===recordingId).length,111);
  assert.equal((await call("plan-read",{id:approved.planId,page:0},"Other")).status,404);
  assert.equal((await call("playlist-metadata-request",{link})).data.job.planId,approved.planId);
  assert.equal(blocked,0);
  console.log(JSON.stringify({emulator:"Miniflare/workerd",durableStorage:"local SQLite",syntheticProvider:true,
    restartBeforeAlarm:true,rows:rows.length,pages:19,missingPosition:60,repeatedOccurrences:111,
    profileIsolation:true,noOutbound:true,productionContacted:false,audioPublished:false}));
}finally{await mf?.dispose().catch(()=>{});await rm(database,{recursive:true,force:true});}
