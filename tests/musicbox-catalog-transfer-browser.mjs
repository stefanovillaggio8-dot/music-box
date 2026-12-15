import {createRequire} from 'node:module';
import {readFileSync} from 'node:fs';
import {createServer} from 'node:http';
import {createHash} from 'node:crypto';
import assert from 'node:assert/strict';
const require=createRequire(import.meta.url),{chromium,devices}=require('playwright');
const source=readFileSync(new URL('../app.js',import.meta.url),'utf8'),sw=readFileSync(new URL('../sw.js',import.meta.url),'utf8');
const clip=(a,b)=>{const i=source.indexOf(a),j=source.indexOf(b,i+a.length);assert.ok(i>=0&&j>i);return source.slice(i,j);};
const client=clip('function numeroBraniOnline(', 'let _timerBarraAggiornamento')+
 '\n'+clip('    let _mbVersionProbeSummary=null;', '    setInterval(controllaAggiornamenti, 60000);');
const calls=[], model={version:'6.838',rows:1,bodySize:1423718};
const ordinary='/app.js?v=6838&words=23&room=4&steoauth=1';
const pageBody=`<!doctype html><meta name="viewport" content="width=device-width, initial-scale=1"><title>Music Box QA</title><p>isolated</p><script>
 const BUILTIN=[{}];const APP_VERSION='6.838';let _stoControllando=false;
 const branoInCorso=()=>true,_nascondiBarraAggiornamento=()=>{window.noUpdate=(window.noUpdate||0)+1;};
 const segnalaErrore=()=>{},avvisoAggiornamento=text=>{window.notices.push(text);};
 window.notices=[];window.noUpdate=0;
 ${client}
 window.trigger=()=>{controllaAggiornamenti();};window.busy=()=>_stoControllando;
 (async()=>{await navigator.serviceWorker.register('/sw.js');await navigator.serviceWorker.ready;
 if(!navigator.serviceWorker.controller)await new Promise(r=>navigator.serviceWorker.addEventListener('controllerchange',r,{once:true}));
 window.controlled=!!navigator.serviceWorker.controller;})()
 </script>`;
const server=createServer((req,res)=>{
 const url=new URL(req.url,'http://fixture');
 let body='';
 let type='application/octet-stream';
 if(url.pathname==='/sw.js'){body=sw;type='application/javascript';}
 else if(url.pathname==='/'||url.pathname==='/index.html'){body=pageBody;type='text/html';}
 else if(url.pathname==='/app.js'){
   const t='const APP_VERSION = "'+model.version+'";\n'+Array.from({length:model.rows},(_,i)=>'file: "songs/track-'+i+'.mp3"').join('\n');
   body=t+' '.repeat(model.bodySize-t.length);type='application/javascript';
 }else{type=url.pathname.endsWith('.html')?'text/html':url.pathname.endsWith('.json')?'application/json':'application/octet-stream';body=' '.repeat(350);}
 const probe=url.pathname==='/app.js'&&url.searchParams.get('mbProbe')==='version';
 const etag='"'+createHash('sha256').update(body).digest('hex')+'"';
 const hit=req.headers['if-none-match']===etag;
 if(probe) calls.push({status:hit?304:200,bytes:hit?0:Buffer.byteLength(body),hasConditional:!!req.headers['if-none-match'],url:url.search});
 res.writeHead(hit?304:200,{'content-type':type,etag,'cache-control':'no-store'});
 res.end(hit?'':body);
});
await new Promise(r=>server.listen(0,'127.0.0.1',r));
let browser;
try{
 browser=await chromium.launch({executablePath:process.env.CHROMIUM_BIN,args:['--no-sandbox','--disable-dev-shm-usage']});
 const ctx=await browser.newContext({...devices['iPhone 13'],defaultBrowserType:'chromium'});
 const page=await ctx.newPage(),wrong=[],errors=[];
 page.on('request',req=>{if(!req.url().startsWith('http://127.0.0.1:'))wrong.push(req.url());});
 page.on('pageerror',err=>errors.push(err.message));
 await page.goto('http://127.0.0.1:'+server.address().port+'/');
 await page.waitForFunction(()=>window.controlled===true);
 const observe=async()=>{
    await page.evaluate(()=>trigger());
    await page.waitForFunction(()=>!busy());
 };
 for(let i=0;i<6;i++)await observe();
 assert.equal(calls.length,6);
 assert.deepEqual(calls.map(c=>c.status),[200,304,304,304,304,304]);
 assert.equal(calls.reduce((n,x)=>n+x.bytes,0),model.bodySize);
 assert.equal(await page.evaluate(()=>noUpdate),6);
 model.version='6.839';
 await observe();
 assert.equal(calls.at(-1).status,200);
 assert.match(await page.evaluate(()=>notices.at(-1)),/6\.839/,'existing update UI sees change on first probe');
 await ctx.setOffline(true);
 const offlineAsset=await page.evaluate(async path=>{const r=await fetch(path,{cache:'no-store'});return {status:r.status,text:(await r.text()).slice(0,40)}},ordinary);
 assert.equal(offlineAsset.status,200);
 assert.ok(offlineAsset.text.includes('6.838'),'existing installed app code remains readable offline');
 const before=calls.length;await observe();assert.equal(calls.length,before);
 await ctx.setOffline(false);
 const codeProbeEntries=await page.evaluate(async()=>{let n=0;for(const k of await caches.keys()){
  const c=await caches.open(k);n+=(await c.keys()).filter(q=>new URL(q.url).searchParams.has('mbProbe')).length;
 }return n;});
 assert.equal(codeProbeEntries,0);
 assert.deepEqual(errors,[]);assert.deepEqual(wrong,[]);
 console.log(JSON.stringify({chromium:browser.version(),viewport:await page.evaluate(()=>innerWidth),nativeServiceWorker:true,
   offlineAppAssetSurvived:true,firstVersionChangeAlert:true,unchangedRequests:6,baselineEquivalentBodyBytes:6*model.bodySize,
   transmittedBodyBytes: calls.slice(0,6).reduce((n,x)=>n+x.bytes,0),probeCacheCopies:codeProbeEntries,
   etagFixture:true,physicalIPhone:false,publicNetwork:false,calls},null,2));
 await ctx.close();
}finally{if(browser)await browser.close();server.closeAllConnections();server.close();}
