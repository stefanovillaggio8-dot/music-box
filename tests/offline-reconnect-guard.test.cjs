'use strict';
// Tests execute exact isolated source functions; no user cache, credentials, or network.
const {test}=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),vm=require('node:vm');
const root=path.resolve(__dirname,'..');
{
const SOURCE=fs.readFileSync(path.join(root,'app.js'),'utf8');
const slice=(a,b)=>{const start=SOURCE.indexOf(a);if(start<0)throw Error(a);const end=SOURCE.indexOf(b,start);if(end<0)throw Error(b);return SOURCE.slice(start,end)};
const resume=slice('  async function _resumeOfflineDownloads() {','  function _mostraRiepilogoSpazio');
const hooks=SOURCE.includes('function _drainOfflineReconnect()')?slice('  let offlineReconnectOwner = "";','  // Failure details survive'): '';
const online=SOURCE.match(/window\.addEventListener\("online",\(\)=>_(?:resumeOfflineDownloads\(\)\.catch\(\(\)=>\{\}\)|requestOfflineReconnect\(\))\);/)?.[0];assert.ok(online,'existing network entry point');
function fixture(){let calls=[],handlers={},state={Ste:['a','b'],Diego:['x']};const ctx={profile:'Ste',offlineBusy:true,offlinePreparing:false,offlineResumeBusy:false,offlineBackgroundOwner:'',offlineStopRequested:false,navigator:{onLine:true},document:{hidden:false},window:{addEventListener:(name,fn)=>handlers[name]=fn},_stopWorkerOfflineBatch:async()=>{},_pendingOfflineUrls:o=>state[o]||[],downloadAllOffline:async urls=>{calls.push({owner:ctx.profile,urls:[...urls]});state[ctx.profile]=[]},$:()=>({textContent:''}),setTimeout,clearTimeout,console};vm.createContext(ctx);vm.runInContext(hooks+'\n'+resume+'\n'+online,ctx);return {ctx,calls,handlers,state,settled:async()=>{ctx.offlineBusy=false;if(hooks)vm.runInContext('_drainOfflineReconnect()',ctx);await new Promise(r=>setTimeout(r,5))}}}
test('returning online during in-flight download retries queued items once after completion',async()=>{const f=fixture();f.handlers.online();f.handlers.online();assert.deepEqual(f.calls,[]);await f.settled();assert.equal(f.calls.length,1);assert.deepEqual(f.calls[0],{owner:'Ste',urls:['a','b']});});
test('explicit stop cancels queued retry and does not restart downloads',async()=>{const f=fixture();f.handlers.online();f.state.Ste=[];await f.settled();assert.equal(f.calls.length,0);});
test('profile change cannot resume previous profile or download new profile automatically from old event',async()=>{const f=fixture();f.handlers.online();f.ctx.profile='Diego';await f.settled();assert.equal(f.calls.length,0);assert.deepEqual(f.state.Diego,['x']);});
test('offline on completion preserves latch until a later reconnect',async()=>{const f=fixture();f.handlers.online();f.ctx.navigator.onLine=false;await f.settled();assert.equal(f.calls.length,0);f.ctx.navigator.onLine=true;f.handlers.online();await new Promise(r=>setTimeout(r,5));assert.equal(f.calls.length,1);});
}
{
const SOURCE=fs.readFileSync(path.join(root,'app.js'),'utf8');
const range=(a,b)=>{let i=SOURCE.indexOf(a),j=SOURCE.indexOf(b,i);assert.ok(i>=0&&j>=0);return SOURCE.slice(i,j)};
const hooks=range('  let offlineBusy = false;','  // Failure details survive');
const downloads=range('  async function downloadAllOffline(selectedUrls) {','  function _copiaProblemiOffline');
const resume=range('  async function _resumeOfflineDownloads() {','  function _mostraRiepilogoSpazio');
// Both actual download and resume functions, with in-memory storage and
// deterministic asynchronous network transitions rather than touching any real library.
test('network loss pauses advancing, reconnect resumes only missing items',async()=>{
 const rows=['a','b','c','d'].map(x=>({url:'https://test.invalid/'+x,title:x}));let pending={},ready=new Set(),attempts=[],toast=[],nodes={};const ctx={profile:'Ste',navigator:{onLine:true,storage:{}},document:{hidden:false},window:{MusicBoxMix:{}},tracks:rows,AbortController,Set,console,toast:s=>toast.push(s),_offlineQueueUrl:x=>x,_chiaveFileOffline:x=>x,
 $:id=>nodes[id]??=( {textContent:''}),appCache:async()=>({}),scanOffline:async()=>rows.map(track=>({track,title:track.title,state:ready.has(track.url)?'ok':'todo'})),_stopWorkerOfflineBatch:async()=>{},_clearPendingOffline:p=>pending[p]=[],_pendingOfflineUrls:p=>pending[p]||[],_persistPendingOffline:(p,r,u=[])=>pending[p]=[...new Set([...r.filter(x=>x.state!=='ok').map(x=>x.track.url),...u])],
 cacheTrack:async(row)=>{attempts.push(row.track.url);if(attempts.length===1){ready.add(row.track.url);row.state='ok';ctx.navigator.onLine=false}else if(ctx.navigator.onLine){ready.add(row.track.url);row.state='ok'}else row.state='err';}};
 vm.createContext(ctx);vm.runInContext(hooks+'\n'+downloads+'\n'+resume,ctx);
 await vm.runInContext('downloadAllOffline()',ctx);
 assert.equal(attempts.length,1,'no new network requests without connectivity');
 assert.deepEqual(pending.Ste,rows.slice(1).map(x=>x.url));
 assert.match(nodes.offlineSub.textContent,/Connessione persa/);
 ctx.navigator.onLine=true;
 vm.runInContext('_requestOfflineReconnect()',ctx);
 await new Promise(r=>setTimeout(r,15));
 assert.equal(ready.size,4);assert.deepEqual(pending.Ste,[]);assert.equal(attempts.filter(x=>x.endsWith('/a')).length,1);
});
}
{
const source=fs.readFileSync(path.join(root,'sw.js'),'utf8');const a=source.indexOf('async function cachedMusicResponse(event) {'),b=source.indexOf('// Static shell refreshes',a);assert.ok(a>=0&&b>a);const fun=source.slice(a,b);
async function run(status,cacheHit=true){const url='https://test.invalid/song.mp3';let hits=0,net=0;let ctx={Date,Response,Map,_rangeBlobMemo:null,_streamRangeMisses:new Map([['Ste|'+url,Date.now()+3000]]),profileForEvent:async()=> 'Ste',fetch:async()=>{net++;return new Response('network',{status})},findCachedMusic:async(u,p)=>{assert.equal(p,'Ste');hits++;return cacheHit?new Response('saved audio'):null},rispostaDallaCache:async()=>new Response('saved audio',{status:206}),temporaryAudioSize:()=>false};vm.createContext(ctx);vm.runInContext(fun,ctx);const response=await vm.runInContext('cachedMusicResponse',ctx)({request:{url,headers:new Headers({Range:'bytes=0-31'}),destination:'audio'},clientId:'fixture'});return {status:response.status,hits,net}}
test('short cache miss memo does not hide newly saved exact audio on transient 503',async()=>assert.deepEqual(await run(503),{status:206,hits:1,net:1}));
test('do not mask authentication failure with cached fallback',async()=>assert.deepEqual(await run(401),{status:401,hits:0,net:1}));
test('if cache still absent preserve the transient result without duplicate network attempt',async()=>assert.deepEqual(await run(503,false),{status:503,hits:1,net:1}));
test('normal byte range success stays fast',async()=>assert.deepEqual(await run(206),{status:206,hits:0,net:1}));
}
