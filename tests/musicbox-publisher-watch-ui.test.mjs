import test from 'node:test';
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {createServer} from 'node:net';
import {setTimeout as delay} from 'node:timers/promises';
import {cp,mkdtemp,rm,readFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {runInNewContext} from 'node:vm';
const bin=process.env.WORKERD_BIN, remote=process.env.PUBLISHER_QA_MODULES;
const origin='https://stefanovillaggio8-dot.github.io';
const publisher='https://musicbox-dal-telefono.stefanovillaggio8.workers.dev';
const key='fixture-secret-only-not-valid-live', protocol='musicbox.publisher.queue.v1';
const watch='/v1/publisher-queue/watch', ticket=watch+'/ticket';
const asset=await readFile(new URL('../app.js',import.meta.url),'utf8');
const assetStart=asset.indexOf('  let _codaAggiornata = 0;');
const assetEnd=asset.indexOf('  /* La casella per mettere la chiave del servizio.',assetStart);
assert.ok(assetStart>=0&&assetEnd>assetStart);
async function withWorker(body){
  const dir=await mkdtemp(join(tmpdir(),'mb-publisher-client-'));
  for(const name of ['test.capnp','entry.mjs','publisher.mjs','store.mjs','git.mjs'])
    await cp(join(remote,name),join(dir,name));
  const portFinder=createServer();await new Promise(r=>portFinder.listen(0,'127.0.0.1',r));const port=portFinder.address().port;
  await new Promise(r=>portFinder.close(r));
  const url='http://127.0.0.1:'+port, child=spawn(bin,['serve','test.capnp','-s','http=127.0.0.1:'+port],{cwd:dir,stdio:['ignore','ignore','pipe']});
  let error='';child.stderr.on('data',d=>error+=d);
  try{
    let ready=false;
    for(let i=0;i<60&&!ready;i++){try{ready=(await fetch(url+'/health')).ok;}catch{await delay(35);}}
    assert.ok(ready,error);
    await body(url);
  }finally{
    if(child.exitCode===null&&child.signalCode===null){const exited=once(child,'exit');child.kill('SIGKILL');await exited;}
    await rm(dir,{recursive:true,force:true});
  }
}
function makeApp(url,enabled){
  const calls=[],sockets=[],signals=[];
  const btn={hidden:false},badge={textContent:''},d=Object.assign(new EventTarget(),{hidden:false});
  const w=new EventTarget();
  let on=enabled,auth=key,brokenTicket=false;
  const scaleTimeout=(f,ms)=>setTimeout(f,ms>=119000&&ms<=120000?300:ms);
  const scope={document:d,window:w,navigator:{onLine:true},localStorage:{},location:{origin},
    SERVIZIO_PUBBLICA:publisher,profile:'Ste',LS:{get:k=>k==='mb.publisherWatch.v1'?on:false},
    $:id=>id==='btnCondividi'?btn:badge, _quantiNonCondivisi:()=>0, _chiavePubblica:()=>auth,
    toast:()=>{},setTimeout:scaleTimeout,clearTimeout,AbortController,URL,JSON,Number,Date,
    fetch:async(input,init)=>{
      const dest=new URL(input);
      assert.equal(dest.origin,publisher);assert.equal(dest.search,'');
      assert.ok([ticket,'/coda'].includes(dest.pathname));
      assert.equal(init.headers['x-chiave'],auth);
      calls.push({path:dest.pathname, method:init.method||'GET'});
      if(dest.pathname===ticket){
        assert.equal(init.method,'POST');assert.equal(init.credentials,'omit');assert.equal(init.redirect,'error');
        if(brokenTicket)return Response.json({}, {status:404});
      }
      return fetch(url+dest.pathname,{...init,headers:{...init.headers,origin}});
    },
    WebSocket:function(input,protocols){
      const dest=new URL(input);
      assert.equal(dest.href,'wss://musicbox-dal-telefono.stefanovillaggio8.workers.dev'+watch);
      assert.equal(protocols[0],protocol);assert.match(protocols[1],/^t\.[a-f0-9]{64}$/);
      const socket=new WebSocket(url.replace(/^http:/,'ws:')+watch,{protocols:Array.from(protocols),headers:{origin}});
      sockets.push(socket);
      socket.addEventListener('message',e=>signals.push(JSON.parse(e.data)));
      return socket;
    },
  };
  runInNewContext(asset.slice(assetStart,assetEnd)+'\n_avviaMonitorCodaPublisher(); void _aggiornaCoda();',scope);
  const flip=(hidden,online=true)=>{d.hidden=hidden;scope.navigator.onLine=online;d.dispatchEvent(new Event('visibilitychange'));};
  return {calls,sockets,signals,scope,flip,badge,auth:k=>{auth=k;w.dispatchEvent(new Event('focus'));},
    breakTicket:()=>{brokenTicket=true;},toggle:v=>{on=v;w.dispatchEvent(new Event('focus'));},
    count:()=>runInNewContext('_codaAggiornata',scope),
    stop:()=>flip(true,false)};
}
const times=(app,path)=>app.calls.filter(c=>c.path===path).length;
const wait=async(fn,ms=3500)=>{const end=performance.now()+ms;while(performance.now()<end){if(fn())return;await delay(15);}throw Error('Publisher UI did not reach expected state');};
const add=(url,n,title)=>fetch(url+'/coda',{method:'POST',headers:{'x-chiave':key,'x-link':'https://www.youtube.com/watch?v=fixture'+n,'x-nome':title}});
test('default-off frontend opens no ticket and 120 s HTTP fallback remains when on', {skip:!bin||!remote},()=>withWorker(async url=>{
  const a=makeApp(url,false);
  try{
    await wait(()=>times(a,'/coda')>=3);
    assert.equal(times(a,ticket),0);
    a.toggle(true);
    await wait(()=>a.sockets.some(s=>s.readyState===1));
    const mark=times(a,'/coda');
    await wait(()=>times(a,'/coda')>mark);
    assert.equal(a.sockets[0].protocol,protocol);
  } finally{a.stop();}
}));
test('committed publisher hints cause one authoritative GET; background and credential change close the socket', {skip:!bin||!remote},()=>withWorker(async url=>{
  const a=makeApp(url,true);
  try{
    await wait(()=>a.sockets.some(s=>s.readyState===1));
    await wait(()=>times(a,'/coda')>=1);
    const getsBefore=times(a,'/coda');
    assert.equal((await add(url,1,'fixture')).status,200);
    await wait(()=>a.signals.some(x=>x.type==='queue-revision'&&x.revision===1)&&a.count()===1);
    assert.ok(times(a,'/coda')>getsBefore);
    assert.equal(a.badge.textContent,'1');
    const old=a.sockets.at(-1);
    a.flip(true);await wait(()=>old.readyState===3);
    const mark=a.calls.length;
    await delay(700);
    assert.equal(a.calls.length,mark,'no hidden fetch, watchdog or ticket');
    const items=await fetch(url+'/coda',{headers:{'x-chiave':key}}).then(r=>r.json()).then(j=>j.voci);
    assert.equal((await fetch(url+'/coda/fatto',{method:'POST',headers:{'x-chiave':key,'content-type':'application/json'},body:JSON.stringify({id:items[0].id})})).status,200);
    a.flip(false);await wait(()=>a.sockets.length===2&&a.sockets[1].readyState===1&&a.count()===0);
    a.auth('fixture-other-key-denied');await wait(()=>a.sockets[1].readyState===3);
    await wait(()=>times(a,ticket)>=3);
    assert.equal(a.sockets.length,2,'401 cannot open a socket');
  } finally{a.stop();}
}));
