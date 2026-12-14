// Drives the exact app.js publisher snippets and real loopback HTTP.
// Scales only the two-minute timer; visibility/online events are injected.
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {execFileSync} from 'node:child_process';
import {createServer} from 'node:http';
import {setTimeout as delay} from 'node:timers/promises';
import vm from 'node:vm';
const base=process.argv[2];if(!base)throw Error('Provide baseline commit');
const old=execFileSync('git',['show',base+':app.js'],{encoding:'utf8',maxBuffer:10e6});
const fresh=readFileSync(new URL('../app.js',import.meta.url),'utf8');
const scopes=[],hits=[];let mode='ok',latency=0;
const server=createServer(async(req,res)=>{
  const m=/^(?:\/(\d+))?\/coda$/.exec(req.url);assert.ok(m);assert.ok(/^fixture-[AB]$/.test(req.headers['x-chiave']));
  hits.push({at:performance.now(),scope:req.headers['x-chiave'],prefix:Number(m[1]||0)});
  const scenario=mode, pause=latency; if(pause)await delay(pause);
  if(scenario==='bad'){res.writeHead(503).end();return;}
  res.writeHead(200,{'content-type':'application/json'}).end(JSON.stringify({voci:[{id:'sample'}]}));
});
await new Promise(r=>server.listen(0,'127.0.0.1',r));
const origin='http://127.0.0.1:'+server.address().port, wall=process.argv.includes('--wall'), tick=wall?120000:145;
const extract=src=>{
  const anchor='  let _codaAggiornata = 0;';
  const i=src.indexOf(anchor),j=src.indexOf('  /* La casella per mettere la chiave del servizio.',i);
  const poll=src.match(/  \/\* Ogni tanto guardo se il computer ha scaricato quello che era in coda:[\s\S]*?\n  (?:setInterval\(\(\) => \{ _aggiornaCoda\(\); \}, 120000\);|_avviaMonitorCodaPublisher\(\);)/);
  assert.ok(i>=0&&j>i&&poll);
  return src.slice(i,j)+poll[0]+'\nglobalThis.verify={run:()=>_aggiornaCoda(),switch:()=>{profile="B";globalThis.key="fixture-B";}};';
};
function page(src){
  const window=new EventTarget(),document=Object.assign(new EventTarget(),{hidden:false});
  const navigator={onLine:true};const nodes={btnCondividi:{hidden:false},condividiBadge:{textContent:''}};
  const timers=new Set(), ui=[];
  const setT=(fn,ms)=>{const h=setTimeout(()=>{timers.delete(h);fn()},!wall&&ms>=119000&&ms<=120000?tick:ms);timers.add(h);return h;};
  const setI=(fn,ms)=>{const h=setInterval(fn,ms===120000?tick:ms);timers.add(h);return h;};
  const clear=h=>{clearTimeout(h);clearInterval(h);timers.delete(h);};
  const ctx=vm.createContext({window,document,navigator,fetch,AbortController,setTimeout:setT,setInterval:setI,clearTimeout:clear,
    profile:'A',key:'fixture-A',SERVIZIO_PUBBLICA:origin,$:id=>nodes[id],_quantiNonCondivisi:()=>0,toast:(msg)=>ui.push(msg)});
  vm.runInContext('function _chiavePubblica(){return key};'+extract(src),ctx);
  const p={ctx,ready:()=>nodes.condividiBadge.textContent,reset:()=>nodes.condividiBadge.textContent='',
    vis:hidden=>{document.hidden=hidden;document.dispatchEvent(new Event('visibilitychange'));},
    net:online=>{navigator.onLine=online;window.dispatchEvent(new Event(online?'online':'offline'));},
    send:event=>window.dispatchEvent(new Event(event)),close:()=>{timers.forEach(clear);}};
  scopes.push(p);return p;
}
async function waitReady(p,budget=1500){let st=performance.now();while(!p.ready()&&performance.now()-st<budget)await delay(2);assert.equal(p.ready(),'1');return performance.now()-st;}
const metrics={};
try{
 if(wall){
   const ps=[['old-hidden',old,'hidden'],['new-hidden',fresh,'hidden'],
     ['old-offline',old,'offline'],['new-offline',fresh,'offline'],['new-visible',fresh,'visible']];
   await Promise.all(ps.map(async ([name,src,kind],i)=>{
     const p=page(src);
     // A dedicated synthetic URL label keeps the real HTTP counts separate for each session.
     const prefix=i+1;
     p.ctx.SERVIZIO_PUBBLICA=origin+'/'+prefix;
     await p.ctx.verify.run();await waitReady(p);
     if(kind==='hidden')p.vis(true);
     if(kind==='offline')p.net(false);
     const mark=performance.now();
     return [name,p,mark,prefix];
   })).then(async sessions=>{
     await delay(tick*2+3300);
     for(const [name,p,mark,prefix] of sessions){
       metrics[name]=hits.filter(h=>h.at>=mark&&h.prefix===prefix).length;
       p.close();
     }
   });
   assert.deepEqual(metrics,{'old-hidden':2,'new-hidden':0,'old-offline':2,'new-offline':0,'new-visible':2});
   console.log(JSON.stringify({metrics,realHttp:true,wallSeconds:243.3,production:false},null,2));
 }else{
 for(const [name,src] of [['old',old],['new',fresh]]){
    const p=page(src);
    await p.ctx.verify.run();await waitReady(p);
    let at=hits.length;
    p.vis(true);await delay(tick*4+10);
    const hidden=hits.length-at;
    p.reset();p.vis(false);p.send('focus');
    const wakeMs=await waitReady(p);
    at=hits.length;p.net(false);
    await delay(tick*3+10);const offline=hits.length-at;
    p.reset();p.net(true);
    const reconnectMs=await waitReady(p);
    p.close();
    metrics[name]={hidden,offline,wakeMs:+wakeMs.toFixed(1),reconnectMs:+reconnectMs.toFixed(1)};
 }
 assert.ok(metrics.old.hidden>=3&&metrics.old.offline>=2);
 assert.equal(metrics.new.hidden,0,'hidden document must not poll');
 assert.equal(metrics.new.offline,0,'offline document must not poll');
 const p=page(fresh); await p.ctx.verify.run();await waitReady(p);
 p.vis(true);p.reset();latency=55;let at=hits.length;
 p.vis(false);p.send('focus');p.send('online');await waitReady(p);
 assert.equal(hits.length-at,1,'return events must not duplicate the active fetch');
 p.vis(true);p.reset();latency=115;
 p.vis(false);await delay(25);p.ctx.verify.switch();await delay(105);
 assert.equal(p.ready(),'','old account result must not alter the new profile');
 latency=0;await waitReady(p);
 p.vis(true);p.reset();mode='bad';p.vis(false);await delay(45);
 assert.equal(p.ready(),'','503 must not overwrite review badge');
 mode='ok';await waitReady(p);
 p.vis(true);p.reset();p.send('pagehide');at=hits.length;await delay(tick*2+10);
 assert.equal(hits.length-at,0,'bfcache pagehide stops timers');
 p.vis(false);const shown=new Event('pageshow');Object.defineProperty(shown,'persisted',{value:true});p.ctx.window.dispatchEvent(shown);await waitReady(p);
 console.log(JSON.stringify({metrics,realHttp:true,clockScale:'only 120000ms watchdog scaled to '+tick+'ms',cases:'foreground; disconnect and reconnect; duplicate events; old profile; recovery after 503; pagehide'},null,2));
 }
}finally{scopes.forEach(p=>p.close());server.closeAllConnections();server.close();}
