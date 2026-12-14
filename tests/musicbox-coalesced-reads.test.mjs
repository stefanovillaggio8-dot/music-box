import test from 'node:test';
import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {readFileSync} from 'node:fs';
import {runInNewContext} from 'node:vm';
import {setTimeout as delay} from 'node:timers/promises';

const a=readFileSync(new URL('../app.js',import.meta.url),'utf8');
const clip=(first,last)=>{
  const at=a.indexOf(first);assert.notEqual(at,-1,first);
  const end=a.indexOf(last,at+first.length);assert.ok(end>at,last);
  return a.slice(at,end);
};
const fetchLoopback=(origin)=>(url,init)=>{
  const v=new URL(url,origin);assert.equal(v.origin,origin);return fetch(v,init);
};
async function withServer(run) {
  const calls=[],model={plans:[],items:[],seq:0,pause:18,failState:false};
  const api=createServer(async (req,res)=>{
    const call={path:req.url,method:req.method,auth:req.headers.authorization,seq:++model.seq};
    calls.push(call);
    if(req.url==='/v1'){
      let text='';for await(const chunk of req)text+=chunk;
      call.body=JSON.parse(text);
      if(call.auth!=='Bearer Ste-synthetic'&&call.auth!=='Bearer Thomas-synthetic'&&call.auth!=='Bearer rotated-test'){
        res.writeHead(401).end('{}');return;
      }
    }
    const source={...model};await delay(model.pause);
    res.setHeader('content-type','application/json');
    if(req.url==='/stato'&&source.failState){res.writeHead(503).end('{}');return;}
    if(req.url==='/stato')res.end(JSON.stringify({stato:{seq:call.seq}}));
    else if(req.url==='/stato.json')res.end(JSON.stringify({seq:call.seq}));
    else if(req.url==='/v1')res.end(JSON.stringify({ok:true,items:source.items,plans:source.omitPlans&&call.body.action==='list'?undefined:source.plans}));
    else if(req.url==='/playlist')res.end(JSON.stringify({playlist:[{name:'not-Gym',tracks:[]}]}));
    else if(req.url==='/playlist.json')res.end(JSON.stringify([]));
    else res.writeHead(404).end('{}');
  });
  await new Promise(resolve=>api.listen(0,'127.0.0.1',resolve));
  try{await run({origin:'http://127.0.0.1:'+api.address().port,calls,model});}
  finally{api.closeAllConnections();api.close();}
}
function queueVm(origin){
  const events=new EventTarget(),timers={},ui={cloudPanel:{hidden:false},pcSyncPanel:{open:true},
    pcSpotifyTracks:{childElementCount:0}};
  const ctx={profile:'Ste',LS:{get:k=>k.startsWith('key:')?k.slice(4)+'-synthetic':null},
    _pcKey:owner=>'key:'+owner, document:Object.assign(new EventTarget(),{hidden:false}),
    window:events,navigator:{onLine:true}, fetch:fetchLoopback(origin),Date:{now:()=>clock},
    AbortController, setTimeout,clearTimeout,setInterval:(fn,ms)=>{timers[ms]=fn}, $:id=>ui[id],
    _pcObserveJobs:()=>{},_pcVerifiedWindowsPlan:p=>p.origin==='spotify-verified',
    rebuild:[], show:[], __makeCall:()=>{}, _pcPlaylistHistory:()=>'', _branoEliminato:()=>false, tracks:[],playlists:[]};
  let clock=1;
  const runtime=`
    let _pcQueueRead=null;
    const _pcBatchActive=(owner,key)=>owner===profile&&LS.get(_pcKey(owner))===key;
    const _pcSyncCall=async(owner,key,action,fields={},signal)=>{
      const r=await fetch("${origin}/v1",{method:"POST",headers:{authorization:"Bearer "+key},body:JSON.stringify({profile:owner,action,...fields}),signal});
      if(!r.ok)throw Object.assign(new Error("HTTP"),{status:r.status});return r.json();
    };
    const _pcRebuildPlaylist=async(owner,key,row)=>{rebuild.push({owner,id:row.id})};
    function _pcSyncPanelRefresh(){ const owner=profile; void _pcReadQueue(owner,LS.get(_pcKey(owner)),true).then(data=>show.push((data.plans||[]).map(p=>p.id))); }
    const _pcRefreshVisibleQueue=()=>{};
  `;
  const panelStart=a.includes('  function _pcPollVisiblePanel()')
    ?'  function _pcPollVisiblePanel()':'  setInterval(()=>{if(navigator.onLine!==false&&!document.hidden&&!$("cloudPanel").hidden&&$("pcSyncPanel").open){';
  const expose=[
    clip('  async function _pcReadQueue(', '  const _pcJobPhases='),
    clip('  let _pcFollowRun=', '  async function _pcSpotifyList('),
    clip(panelStart, '  const _cloudDefaultService'),
  ].join('\n');
  runInNewContext(runtime+expose,ctx);
  const wait=async()=>{
    for(let i=0;i<150;i++){
      await delay(4);
      if(!runInNewContext('Boolean(_pcQueueRead||_pcFollowRun)',ctx))return;
    }
    throw Error('requests did not settle');
  };
  return {ctx,ui,tick:async(ms,t)=>{clock=t;timers[ms]();await wait()},time:x=>{clock=x},wait};
}
test('panel and follow share the authorized snapshot without moving the open-panel deadlines',async()=>{
  await withServer(async ({origin,calls,model})=>{
    const f=queueVm(origin);
    await f.tick(25000,25001);
    await f.tick(25000,50001);
    const before=calls.length;
    await f.tick(65000,65001);
    assert.equal(calls.length,before,'fresh quiet visible snapshot replaces the redundant request');
    model.plans=[{id:'p1',origin:'manual',state:'ready',follow:true,published:1}];
    await f.tick(25000,75001);
    assert.deepEqual(f.ctx.rebuild.map(x=>x.id),['p1'],'passive changes must be followed from the next panel request');
    await f.tick(25000,100001);
    assert.equal(f.ctx.rebuild.length,1,'unchanged active plan is not re-verified every 25s');
    assert.equal(calls.length,before+2);
    assert.ok(calls.every(r=>r.path==='/v1'&&r.method==='POST'&&r.auth==='Bearer Ste-synthetic'&&r.body.action==='list'&&r.body.includePlans===true));
    f.ui.cloudPanel.hidden=true;
    await f.tick(65000,130001);
    assert.equal(calls.length,before+3,'after closing, follower independently refreshes');
    f.ctx.document.hidden=true;
    await f.tick(25000,150001);
    await f.tick(65000,195001);
    assert.equal(calls.length,before+3,'no requests while hidden');
    f.ctx.document.hidden=false;f.ui.cloudPanel.hidden=false;f.ctx.profile='Thomas';model.plans=[];
    await f.tick(25000,200001);
    assert.equal(calls.at(-1).auth,'Bearer Thomas-synthetic');
    assert.equal(calls.at(-1).body.profile,'Thomas');
    assert.ok(f.ctx.rebuild.every(x=>x.owner==='Ste'),'old profile snapshot is not reused');
  });
});
function catalogueVm(origin){
  const applied=[],playlist=[];let currentTime=1;
  const ctx={SERVIZIO_PUBBLICA:origin,profile:'Ste',key:'synthetic-A',fetch:fetchLoopback(origin),
    _chiavePubblica:()=>ctx.key,Date:{now:()=>currentTime}, _mbUltimaLetturaWorker:{},_diChe:()=>{},
    _applicaStatoCondiviso:async(s,authority)=>applied.push([ctx.profile,s.seq,authority]),
    _accodaEliminazioniLocaliNonCondivise:()=>{},_playlistDaSincronizzare:false,
    _unisciPlaylistCondivise:(v)=>playlist.push([ctx.profile,v.length])&&0,
    _playlistCercata:()=>null,_salvaPlaylistCondivise:async()=>{},DEFAULT_PROFILE:'Ste',
    playlists:[{}],segnalaErrore:()=>{},setTimeout,clearTimeout};
  const f=a.includes('  const _mbPublisherReadFlights=')?'  const _mbPublisherReadFlights=':'  async function _caricaStatoCondiviso()';
  runInNewContext(clip(f,'  // Recupera soltanto ID di copie PUBBLICATE')+'\n'+clip(a.includes('\nfunction _caricaPlaylistCondivise()')?'function _caricaPlaylistCondivise()':'async function _caricaPlaylistCondivise()', '\n}')+'\n}',ctx);
  return {ctx,applied,playlist,time:value=>{currentTime=value},exec:s=>runInNewContext(s,ctx)};
}
test('overlapping startup reads share one application; later server changes and fallback stay readable',async()=>{
  await withServer(async ({origin,calls,model})=>{
    const f=catalogueVm(origin);
    await f.exec('Promise.all([_caricaStatoCondiviso(),_caricaStatoCondiviso()])');
    assert.equal(calls.filter(x=>x.path==='/stato').length,1);
    assert.equal(f.applied.length,1);
    await f.exec('_caricaStatoCondiviso()');
    assert.equal(calls.filter(x=>x.path==='/stato').length,2,'settled responses never cached');
    assert.ok(f.applied[1][1]>f.applied[0][1]);
    model.failState=true;
    await f.exec('Promise.all([_caricaStatoCondiviso(),_caricaStatoCondiviso()])');
    assert.equal(calls.filter(x=>x.path==='/stato.json').length,1,'joined callers also share fallback');
    assert.equal(f.applied.at(-1)[2],false);
    model.failState=false;
    await f.exec('Promise.all([_caricaPlaylistCondivise(),_caricaPlaylistCondivise()])');
    assert.equal(calls.filter(x=>x.path==='/playlist').length,1);
    assert.equal(f.playlist.length,1);
  });
});
test('a late read is not applied on credential rotation or to a different profile',async()=>{
  await withServer(async ({origin,calls,model})=>{
    const f=catalogueVm(origin);model.pause=65;
    const old=f.exec('_caricaStatoCondiviso()');await delay(15);
    f.ctx.profile='Thomas';f.ctx.key='synthetic-B';
    const newer=f.exec('_caricaStatoCondiviso()');
    await Promise.all([old,newer]);
    assert.equal(calls.filter(x=>x.path==='/stato').length,2);
    assert.equal(f.applied.length,1);
    assert.equal(f.applied[0][0],'Thomas');
  });
});


test('a stale panel proof or older queue protocol never suppresses a background refresh',async()=>{
  await withServer(async ({origin,calls,model})=>{
    const f=queueVm(origin);
    await f.tick(25000,25001);
    await f.tick(65000,65001);
    assert.equal(calls.length,2,'a >30s-old panel read does not qualify as a fresh quiet proof');
    model.omitPlans=true;
    await f.tick(25000,75001);
    await f.tick(65000,80001);
    assert.equal(calls.filter(r=>r.body.action==='list').length,4);
    assert.ok(calls.some(r=>r.body.action==='plan-list'),'legacy separate plan-list preserved');
  });
});
test('a publisher write boundary forces a new read rather than applying the older response',async()=>{
  await withServer(async ({origin,calls,model})=>{
    const f=catalogueVm(origin);model.pause=65;
    const old=f.exec('_caricaStatoCondiviso()');await delay(15);
    f.exec('_mbInvalidatePublisherRead("stato")');
    const fresh=f.exec('_caricaStatoCondiviso()');
    await Promise.all([old,fresh]);
    assert.equal(calls.filter(x=>x.path==='/stato').length,2);
    assert.deepEqual(f.applied.map(x=>x[1]),[2]);
    assert.ok(!calls.some(x=>x.method!=='GET'),'the read coalescer never writes');
  });
});


test('a later startup retry does not join a wedged flight',async()=>{
  await withServer(async ({origin,calls,model})=>{
    const f=catalogueVm(origin);model.pause=65;
    const slow=f.exec('_caricaStatoCondiviso()');await delay(15);
    f.time(5001);
    const retry=f.exec('_caricaStatoCondiviso()');
    await Promise.all([slow,retry]);
    assert.equal(calls.filter(x=>x.path==='/stato').length,2);
    assert.deepEqual(f.applied.map(x=>x[1]),[2]);
  });
});
