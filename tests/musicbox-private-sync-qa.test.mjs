import test from "node:test";
import assert from "node:assert/strict";
import {readFile} from "node:fs/promises";
import {createQAHandler,QASyncQueue} from "../cloud/musicbox-sync/qa-entry.mjs";
const token="a".repeat(64),id="a".repeat(40),profile="QAFixture";
const env=()=>({QA_MODE:"isolated-fixture-v1",QA_TOKEN:token,QA_UNTIL:String(Date.now()+60000),QUEUE:{},
  PUBLISHER_PROOF:{},PROFILE_TOKENS:'{"Ste":"production"}',RUNNER_TOKEN:"do not forward"});
const req=(data,auth=token,headers={})=>new Request("https://qa.example.test/v1",{method:"POST",
  headers:{authorization:"Bearer "+auth,...headers},body:JSON.stringify({id,profile,...data})});
test("QA routes require a live secret and reject production origins, profiles and actions",async()=>{
  let calls=0;
  const h=createQAHandler({async fetch(){calls++;return Response.json({ok:true});}});
  const e=env();
  assert.equal((await h.fetch(req({action:"plan-list"},"wrong"),e)).status,401);
  assert.equal((await h.fetch(req({action:"plan-list"}),{...e,QA_UNTIL:"0"})).status,503);
  assert.equal((await h.fetch(req({action:"plan-list"}),{...e,QA_UNTIL:String(Date.now()+3*3600000)})).status,503);
  assert.equal((await h.fetch(req({action:"plan-list"},token,{origin:"https://stefanovillaggio8-dot.github.io"}),e)).status,404);
  for(const action of ["spotify-preview","enqueue","push-test","publisher-recover","claim","playlist-metadata-request","plan-follow"])
    assert.equal((await h.fetch(req({action}),e)).status,403);
  assert.equal((await h.fetch(req({action:"plan-list",profile:"Ste"}),e)).status,403);
  assert.equal((await h.fetch(req({action:"plan-create",id:"b".repeat(40)}),e)).status,403);
  assert.equal((await h.fetch(req({action:"plan-write",tracks:["x".repeat(5000)]}),e)).status,400);
  assert.equal(calls,0);
});
test("QA uses synthetic metadata and never forwards production bindings or CORS",async()=>{
  const seen=[];
  const h=createQAHandler({async fetch(r,e){seen.push({body:await r.json(),env:e});
    return Response.json({ok:true},{headers:{"access-control-allow-origin":"https://stefanovillaggio8-dot.github.io"}});}});
  const e=env();
  const response=await h.fetch(req({action:"plan-create",link:"https://real.example",title:"Real title",total:100}),e);
  assert.equal(response.status,200);assert.equal(response.headers.get("access-control-allow-origin"),null);
  assert.equal(seen[0].body.title,"QA synthetic playlist");assert.equal(seen[0].body.total,3);
  assert.deepEqual(Object.keys(seen[0].env).sort(),["PRIVATE_PLAYLIST_REUSE_EDITS_V1","PRIVATE_PLAYLIST_REUSE_PROFILES","PRIVATE_PLAYLIST_REUSE_V1","PROFILE_TOKENS","QUEUE"]);
  assert.deepEqual(JSON.parse(seen[0].env.PROFILE_TOKENS),{[profile]:token});
  await h.fetch(req({action:"plan-write",tracks:[{title:"Private"}]}),e);
  assert.equal(seen[1].body.tracks.length,3);assert.equal(seen[1].body.tracks[0].title,"QA synthetic one");
});
test("QA config uses a new namespace, no services, routes or public previews",async()=>{
  const s=await readFile(new URL("../cloud/musicbox-sync/wrangler.qa.toml",import.meta.url),"utf8");
  assert.match(s,/^name = "musicbox-private-sync-qa"$/m);
  assert.match(s,/^main = "qa-entry.mjs"$/m);
  assert.match(s,/^workers_dev = false$/m);assert.match(s,/^preview_urls = false$/m);
  assert.match(s,/^new_sqlite_classes = \["QASyncQueue"\]$/m);
  assert.doesNotMatch(s,/\[\[services\]\]|PUBLISHER_PROOF|musicbox-dal-telefono|^routes?\s*=/m);
});
test("real worker and QA storage class retain revisions, reject cross-profile access and replay deletion safely",async()=>{
  const e=env(),data=new Map();let queue=Promise.resolve();
  const ctx={id:{name:profile},storage:{transaction(work){
    const run=queue.then(()=>work({get:async k=>structuredClone(data.get(k)),put:async(k,v)=>data.set(k,structuredClone(v)),delete:async k=>data.delete(k)}));
    queue=run.catch(()=>{});return run;
  }}};
  const object=new QASyncQueue(ctx,e);
  e.QUEUE={idFromName:n=>n,get(n){assert.equal(n,profile);return {fetch:(u,i)=>object.fetch(new Request(u,i))};}};
  const h=createQAHandler();
  const call=async(action,more={})=>{const r=await h.fetch(req({action,...more}),e);return {status:r.status,data:await r.json()};};
  const start=await call("plan-create");assert.equal(start.status,200);
  const created=start.data.plan.created;
  assert.equal((await call("plan-write")).status,200);
  assert.equal((await call("plan-reuse",{created})).status,200);
  const initial=(await call("plan-reuse-state",{created})).data.snapshot;
  assert.deepEqual(initial.order,[["p1",1],["p2",2],["p3",3]]);
  const edit={created,revision:0,opId:"1".repeat(32),command:{type:"repeat",occurrence:"p1",before:null}};
  assert.equal((await call("plan-reuse-edit",edit)).data.applied,true);
  assert.equal((await call("plan-reuse-edit",edit)).data.existing,true);
  assert.equal((await call("plan-reuse-state",{created})).data.snapshot.order.length,4);
  const del={created,revision:1,opId:"2".repeat(32),command:{type:"delete"}};
  assert.equal((await call("plan-reuse-edit",del)).data.applied,true);
  assert.equal((await call("plan-remove")).status,200);
  assert.equal((await call("plan-reuse-state",{created})).data.snapshot.deleted,true);
});
