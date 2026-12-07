import {test} from "node:test";
import assert from "node:assert/strict";
import worker,{SyncQueue,normalizeLink} from "../cloud/musicbox-sync/worker.mjs";
const ORIGIN="https://stefanovillaggio8-dot.github.io";
const env={PROFILE_TOKENS:JSON.stringify({Ste:"s".repeat(48),Damiano:"d".repeat(48)}),
  RUNNER_TOKEN:"r".repeat(48),AUTHORIZED_AUDIO_HOSTS:"media.example.com"};
const queues=new Map();
env.QUEUE={idFromName:x=>x,get(name){
  if(!queues.has(name)){
    const map=new Map();
    let tx=Promise.resolve();
    const instance=new SyncQueue({storage:{transaction(work){
      const run=tx.then(()=>work({get:async k=>structuredClone(map.get(k)),put:async(k,v)=>map.set(k,structuredClone(v))}));
      tx=run.catch(()=>{});return run;
    }}});
    queues.set(name,{fetch:(url,init)=>instance.fetch(new Request(url,init))});
  }return queues.get(name);
}};
async function call(action,profile,token,extra={}){
  const res=await worker.fetch(new Request("https://example.test/v1",{method:"POST",
    headers:{origin:ORIGIN,authorization:"Bearer "+token},body:JSON.stringify({profile,action,...extra})
  }),env);
  return [res.status,await res.json()];
}
test("Spotify normalization is metadata only and untrusted audio is rejected",()=>{
  assert.equal(normalizeLink("https://open.spotify.com/playlist/76psMBJ2hckeIVMvENeXez?si=test").kind,"spotify-playlist");
  for(const u of ["http://media.example.com/a.mp3","https://user@media.example.com/a.mp3",
    "https://127.0.0.1/a.mp3","https://media.example.com.evil/a.mp3","https://media.example.com/x.php"])
    assert.equal(normalizeLink(u,["media.example.com"]),null);
});
test("queue persists with PC offline, dedupes concurrent inserts and isolates profiles",async()=>{
  const args={rights:true,link:"https://media.example.com/a.mp3"};
  assert.equal((await call("enqueue","Ste","s".repeat(48),{...args,rights:false}))[0],400);
  const a=await Promise.all([call("enqueue","Ste","s".repeat(48),args),call("enqueue","Ste","s".repeat(48),args)]);
  assert.equal(a[0][1].id,a[1][1].id);
  const [,q]=await call("list","Ste","s".repeat(48));
  assert.equal(q.runner,"offline");assert.equal(q.items.length,1);assert(!("link" in q.items[0]));
  assert.equal((await call("list","Damiano","s".repeat(48)))[0],401);
  assert.equal((await call("claim","Ste","s".repeat(48)))[0],401);
  const [,other]=await call("list","Damiano","d".repeat(48));
  assert.deepEqual(other.items,[]);
});
test("only one runner owns the job; after interrupted lease a new runner resumes",async()=>{
  const runner="r".repeat(48),profile="Damiano",key="d".repeat(48);
  const now=Date.now(),original=Date.now;
  try{
    Date.now=()=>now;
    const [,en]=await call("enqueue",profile,key,{rights:true,link:"https://media.example.com/b.wav"});
    const claims=await Promise.all([call("claim",profile,runner),call("claim",profile,runner)]);
    const jobs=claims.map(x=>x[1].job).filter(Boolean);assert.equal(jobs.length,1);
    const old=jobs[0];assert.equal(old.id,en.id);
    assert.equal((await call("finish",profile,runner,{id:en.id,lease:"wrong",ok:true}))[0],409);
    Date.now=()=>now+190000;
    const [,x]=await call("claim",profile,runner);assert.notEqual(x.job.lease,old.lease);
    assert.equal((await call("finish",profile,runner,{id:en.id,lease:old.lease,ok:true}))[0],409);
    await call("finish",profile,runner,{id:en.id,lease:x.job.lease,paused:true});
    const [,state]=await call("list",profile,key);assert.equal(state.runner,"gaming");
    const [,r]=await call("claim",profile,runner);
    assert.equal(r.job.attempts,2);
    await call("finish",profile,runner,{id:en.id,lease:r.job.lease,ok:true});
    assert.equal((await call("list",profile,key))[1].items[0].state,"completed");
  }finally{Date.now=original;}
});
test("Spotify plans resume chunks without losing order and authorized audio attaches only to own plan",async()=>{
 const id="c".repeat(40),p="Ste",k="s".repeat(48);
 const begin={id,link:"https://open.spotify.com/playlist/76psMBJ2hckeIVMvENeXez",title:"Piano",total:7};
 const track={title:"Prova",artists:["Originale"],durationMs:120000,cover:"https://i.scdn.co/image/res"};
 assert.equal((await call("plan-create",p,k,begin))[0],200);
 assert.equal((await call("plan-write",p,k,{id,page:1,tracks:[track]}))[0],409);
 const first=Array(6).fill(track);
 await call("plan-write",p,k,{id,page:0,tracks:first});
 assert.equal((await call("plan-create",p,k,begin))[1].plan.received,6);
 assert.equal((await call("plan-write",p,k,{id,page:0,tracks:first}))[1].plan.received,6);
 assert.equal((await call("plan-read","Damiano","d".repeat(48),{id,page:0}))[0],404);
 assert.equal((await call("plan-write",p,k,{id,page:1,tracks:[track]}))[1].plan.state,"ready");
 const [,page]=await call("plan-read",p,k,{id,page:1});
 assert.equal(page.tracks[0].position,7);
 const [,added]=await call("enqueue",p,k,{link:"https://media.example.com/mapped.mp3",rights:true,planId:id,position:7});
 assert(added.ok);
 const [,list]=await call("list",p,k);
 assert.equal(list.items.find(x=>x.id===added.id).metadata.durationMs,120000);
 assert.equal((await call("enqueue",p,k,{link:"https://youtube.com/watch?v=example",rights:true,planId:id,position:7}))[0],400);
});
