import {createServer} from 'node:http';
import {createRequire} from 'node:module';
import assert from 'node:assert/strict';
import worker from '../cloud/musicbox-sync/worker.mjs';
const {chromium}=createRequire(import.meta.url)('playwright');
const origin='https://stefanovillaggio8-dot.github.io';
const token='fixture-'.repeat(7);
const env={PROFILE_TOKENS:JSON.stringify({Ste:token}),QUEUE:{idFromName:()=>1,get:()=>({fetch:async()=>Response.json({ok:true,items:[]},{headers:{'Access-Control-Allow-Origin':origin,'Cache-Control':'no-store'}})})}};
const counts={base:{OPTIONS:0,POST:0},candidate:{OPTIONS:0,POST:0}};
const listen=s=>new Promise(r=>s.listen(0,'127.0.0.1',()=>r('http://127.0.0.1:'+s.address().port)));
const frontend=createServer((_,res)=>res.writeHead(200,{'Content-Type':'text/html'}).end('<title>Isolated preflight fixture</title>'));
const app=await listen(frontend);
const backend=createServer(async(req,res)=>{
 try{
  const path=new URL(req.url,'http://fixture').searchParams.get('case');
  const chunks=[];for await(const c of req)chunks.push(c);
  const headers=new Headers(req.headers);
  if(headers.get('origin')===app)headers.set('origin',origin);
  const r=await worker.fetch(new Request('https://worker.test/v1',{method:req.method,headers,...(req.method==='POST'?{body:Buffer.concat(chunks)}:{})}),env);
  if(counts[path]&&req.method in counts[path])counts[path][req.method]++;
  const h=new Headers(r.headers);
  // Simulate the old response exactly when no preflight lifetime was sent.
  if(path==='base')h.delete('access-control-max-age');
  if(h.get('access-control-allow-origin')===origin)h.set('access-control-allow-origin',app);
  res.writeHead(r.status,Object.fromEntries(h));res.end(Buffer.from(await r.arrayBuffer()));
 }catch(e){console.error(e.message);res.writeHead(500).end();}
});
const api=await listen(backend),b=await chromium.launch({channel:'msedge',headless:true});
try{
 for(const name of ['base','candidate']){
  const p=await b.newPage();await p.goto(app);
  const statuses=await p.evaluate(async ({api,name,token})=>{
    const codes=[];
    for(let i=0;i<3;i++){
      if(i)await new Promise(r=>setTimeout(r,5200));
      for(const action of ['list','plan-list'])codes.push((await fetch(api+'/v1?case='+name,{method:'POST',headers:{'Content-Type':'application/json',Authorization:'Bearer '+token},body:JSON.stringify({profile:'Ste',action})})).status);
    }
    return codes;
  },{api,name,token});
  assert.deepEqual(statuses,Array(6).fill(200));
  await p.close();
 }
 assert.equal(counts.base.POST,6);assert.ok(counts.base.OPTIONS>=3);assert.equal(counts.candidate.POST,6);assert.equal(counts.candidate.OPTIONS,1);
 console.log(JSON.stringify(counts));
}finally{await b.close();frontend.close();backend.close();}
