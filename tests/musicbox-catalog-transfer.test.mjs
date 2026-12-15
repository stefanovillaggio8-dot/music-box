import test from 'node:test';
import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {readFileSync} from 'node:fs';
import {runInNewContext} from 'node:vm';
import {createHash} from 'node:crypto';
const app=readFileSync(new URL('../app.js',import.meta.url),'utf8'),sw=readFileSync(new URL('../sw.js',import.meta.url),'utf8');
const clip=(s,a,b)=>{
 const i=s.indexOf(a), j=s.indexOf(b,i+a.length);
 assert.ok(i>=0&&j>i,`anchors: ${a}`);
 return s.slice(i,j);
};
async function fixture(fn){
 const state={version:'6.838',count:1,weak:false,live:true,matching304:true,rejectConditionalOnce:false,status:200,requests:[],payloadBytes:0};
 const padded=' '.repeat(1415000);
 const server=createServer((req,res)=>{
   const u=new URL(req.url,'http://127.0.0.1'),path=u.pathname;
   let d;
   const call={path,search:u.search,etag:req.headers['if-none-match'],bytes:0,status:200,method:req.method};
   state.requests.push(call);
   if(path==='/app.js'){
      d='const APP_VERSION = "'+state.version+'";\n'+Array.from({length:state.count},(_,i)=>'file: "songs/track-'+i+'.mp3"').join('\n')+padded;
      const etag=(state.weak?'W/':'')+'"'+createHash('sha256').update(d).digest('hex')+'"';
      res.setHeader('content-type','application/javascript');
      res.setHeader('etag',etag);
      if(call.etag&&state.rejectConditionalOnce){state.rejectConditionalOnce=false;call.status=412;res.writeHead(412).end();return;}
      if(state.status!==200){call.status=state.status;res.writeHead(state.status).end();return;}
      if(call.etag===etag&&state.matching304){call.status=304;res.writeHead(304).end();return;}
   }else{
      res.setHeader('content-type','application/json');
      const gym=[{name:'Gym',nascosta:true,nascostaDa:'Ste',tracks:['g','g2']}];
      if(path==='/stato'||path==='/playlist'){
        if(!state.live){call.status=503;res.writeHead(503).end();return;}
      }
      if(path==='/stato')d={stato:{eliminati:[]}};
      else if(path==='/playlist')d={playlist:[{name:'Gym',nascosta:true,nascostaDa:'Ste',tracks:['g']}]};
      else if(path==='/playlist.json')d=gym;
      else if(path==='/stato.json')d={eliminati:[]};
      else if(path==='/versione.json')d={versione:'6.838'};
      else return res.writeHead(404).end();
      d=JSON.stringify(d);
   }
   call.bytes=Buffer.byteLength(d);state.payloadBytes+=call.bytes;
   res.writeHead(200).end(d);
 });
 await new Promise(r=>server.listen(0,'127.0.0.1',r));
 try{
   const origin='http://127.0.0.1:'+server.address().port;
   await fn(state,origin,(url,init)=>{const u=new URL(url,origin);assert.equal(u.origin,origin);return fetch(u,init);});
 }finally{server.closeAllConnections();server.close();}
}
function versionProbe(fetch){
 const scope={Date,fetch};
 const parse=clip(app,'function numeroBraniOnline(', 'let _timerBarraAggiornamento');
 const helper=app.includes('    let _mbVersionProbeSummary=null;')
  ?clip(app,'    let _mbVersionProbeSummary=null;', '    function controllaAggiornamenti()')
  :'async function _mbReadVersionProbe(){const r=await fetch("app.js?t="+Date.now(),{cache:"no-store"});const txt=r.ok?await r.text():"";return txt?{count:numeroBraniOnline(txt),version:/APP_VERSION\\s*=\\s*"([\\d.]+)"/.exec(txt)?.[1]||""}:null;}';
 const func=runInNewContext(parse+'\n'+helper+'\n_mbReadVersionProbe',scope);
 return func;
}
test('strong ETag keeps each observation but drops retransmitted unchanged app.js bodies',async()=>{
 await fixture(async(s,origin,fetch)=>{
  const probe=versionProbe(fetch);
  assert.equal((await probe()).version,'6.838');
  const bytes=s.payloadBytes;
  for(let i=0;i<5;i++)assert.equal((await probe()).count,1);
  assert.equal(s.requests.length,6,'same number of network observations');
  assert.equal(s.payloadBytes,bytes,'five 304 responses transfer zero code bytes');
  assert.ok(s.requests.slice(1).every(r=>r.status===304&&r.etag&&r.bytes===0));
  s.count=2;assert.equal((await probe()).count,2,'detects same-version catalogue change on next request');
  s.version='6.839';assert.equal((await probe()).version,'6.839','detects next published version immediately');
  s.rejectConditionalOnce=true;assert.equal((await probe()).version,'6.839','an intermediary rejecting conditional headers falls back immediately');
  assert.deepEqual(s.requests.slice(-2).map(x=>x.status),[412,200]);
  assert.ok(s.requests.every(r=>new URLSearchParams(r.search).has('t')));
 });
});
test('no strong validator or origin error never counts as fresh',async()=>{
 await fixture(async(s,origin,fetch)=>{
  s.weak=true;const probe=versionProbe(fetch);
  assert.equal((await probe()).version,'6.838');
  assert.ok((await probe()).count===1);
  assert.ok(s.requests.every(r=>!r.etag));
  s.status=503;assert.equal(await probe(),null);
 });
});
test('service worker passes through only the exact network-only version probe',()=>{
 const cut=clip(sw,'self.addEventListener("fetch", (event) => {','  // A consent return is never a cache key');
 let handler;
 const scope={URL,self:{location:{origin:'https://fixture.invalid'},registration:{scope:'https://fixture.invalid/music-box/'},
    addEventListener:(name,f)=>{if(name==='fetch')handler=f;}}};
 runInNewContext(cut+'\n event.respondWith("ordinary existing asset route");\n});',scope);
 const call=(path,destination='',cache='no-store')=>{
   let taken=false;
   handler({request:{url:'https://fixture.invalid'+path,method:'GET',destination,cache,mode:'same-origin'},respondWith:()=>{taken=true}});
   return taken;
 };
 assert.equal(call('/music-box/app.js?t=1797290000000&mbProbe=version'),false);
 assert.equal(call('/music-box/app.js?v=6838','script','default'),true);
 assert.equal(call('/music-box/app.js?t=1797290000000&mbProbe=version','script'),true);
 assert.equal(call('/music-box/sub/app.js?t=1797290000000&mbProbe=version'),true);
 assert.equal(call('/music-box/app.js?t=bad&mbProbe=version'),true);
 assert.equal(call('/music-box/app.js?t=1797290000000'),true);
 assert.equal(call('/music-box/app.js?t=1797290000000&mbProbe=version','','default'),true);
});
test('catalog diagnostic uses one already loaded static playlist and keeps live Gym supplement',async()=>{
 await fixture(async(s,origin,fetch)=>{
  const elements=Object.fromEntries(['mbCatalogDiff','btnCompareCatalogo','btnShareCatalogExclusions'].map(k=>[k,{hidden:false,textContent:''}]));
  const snapshot={tracks:[],publishedCatalogCount:0,cloudAudioCount:0,cloudPendingCount:0,localDeviceOnlyIds:[],playlistOnlyIds:[],activeFilters:{},displayedCount:0,visibleCount:0};
  const ctx={APP_VERSION:'6.838',SERVIZIO_PUBBLICA:origin,profile:'Ste',DEFAULT_PROFILE:'Ste',
    fetch,AbortController,setTimeout,clearTimeout, $:id=>elements[id], BUILTIN:[],
    _braniYouTubePubblicati:async()=>[],_ytBraniDalCloud:async()=>[],_ytCloudFetchState:{Ste:{ok:true}},
    window:{MusicBoxBridge:{librarySnapshot:()=>snapshot,allTracks:()=>[]}},_mbAggiornaBadgeCatalogo:()=>({}),
    playlists:[],_mbCatalogReference:null, _idBranoStabile:o=>o.id,_branoEliminato:()=>false};
  const code=clip(app,'let _mbCatalogConfrontoTesto=', '$("btnCompareCatalogo")?.addEventListener(');
  const describe=runInNewContext(code+'\n_mbConfrontaCatalogoConWorker',ctx);
  s.live=false;await describe(false);
  assert.match(elements.mbCatalogDiff.textContent,/GitHub \(fallback\).*\n.*\n.*Gym esclusi 2/s);
  assert.equal(s.requests.filter(r=>r.path==='/playlist.json').length,1,'fallback already has the published Gym');
  s.requests.length=0;s.live=true;await describe(false);
  assert.match(elements.mbCatalogDiff.textContent,/fonte Worker \+ cloud/);
  assert.match(elements.mbCatalogDiff.textContent,/Gym esclusi 2/);
  assert.equal(s.requests.filter(r=>r.path==='/playlist.json').length,1,'live Worker needs published Gym supplement');
  assert.ok(s.requests.every(r=>r.method==='GET'));
 });
});
