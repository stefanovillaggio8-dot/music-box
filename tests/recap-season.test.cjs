const fs=require('node:fs'),vm=require('node:vm'),{test}=require('node:test'),assert=require('node:assert/strict');
const app=fs.readFileSync(process.env.SOURCE||'app.js','utf8');
const read=(a,b)=>{const i=app.indexOf(a),j=app.indexOf(b,i);assert(i>=0&&j>i);return app.slice(i,j);};
const season=new Function(read('  function _annoRecapDisponibile','  function _riepilogoAnnoDaStats')+'return {_annoRecapDisponibile,archives:typeof _recapAnniConsultabili==="function"?_recapAnniConsultabili:null};')();
test('season begins at local January 1 midnight and lasts all January 5',()=>{
 for(const y of [2027,2028,2030]){
 assert.equal(season._annoRecapDisponibile(new Date(y-1,11,31,23,59,59)),null);
 assert.equal(season._annoRecapDisponibile(new Date(y,0,1,0,0,0)),y-1);
 assert.equal(season._annoRecapDisponibile(new Date(y,0,5,23,59,59)),y-1);
 assert.equal(season._annoRecapDisponibile(new Date(y,0,6,0,0,0)),null);
 assert.equal(season._annoRecapDisponibile(new Date(y,6,1)),null);
 }});
test('past recaps remain available all year, never the incomplete current year',()=>{
 assert.equal(typeof season.archives,'function');
 assert.deepEqual(season.archives(new Date(2026,11,31)),[]);
 assert.deepEqual(season.archives(new Date(2027,7,1)),[2026]);
 assert.deepEqual(season.archives(new Date(2030,0,6)),[2029,2028,2027,2026]);
});
test('notice and direct opening use the same release policy',()=>{
 assert.ok(/_annoRecapDisponibile\(new Date\(\)\)!==year/.test(app));
 assert.ok(/_recapAnniConsultabili\(oggi\)\.includes\(annoValido\)/.test(app));
 assert.ok(/if\(_renderRecap\(anno\)===false\)return;/.test(app));
 assert.ok(/Recap .*disponibile!/.test(app));
});
test('monthly summary uses only elapsed months and exact year, excludes skipped and pre-reset rows',()=>{
 assert.ok(app.includes('function _statMesiCorrenti('));
 const f=new Function('const _EPOCH_EMANUELE="e-reset-20261031|";const _statSenzaCopieCodifica=Object.entries;'+read('  function _statMesiCorrenti','  function _statMesiHtml')+'return _statMesiCorrenti;')();
 const stats={'m:2027-01|x':{s:61,v:2},'m:2027-02|x':{s:120,v:3},'m:2027-03|skip':{s:0,v:9},'m:2027-04|future':{s:900,v:3},'m:2026-03|x':{s:888,v:9},'x':{s:777,v:9},'m:2027-01|e-reset-20261031|x':{s:999,v:9}};
 assert.deepEqual(f(stats,'Ste',new Date(2027,2,1)).map(m=>[m.secondi,m.ascolti]),[[61,2],[120,3],[0,0]]);
 assert.deepEqual(f(stats,'Emanuele',new Date(2027,0,16)).map(m=>[m.secondi,m.ascolti]),[[999,9]]);
});
test('archive at bottom, no continuous full-panel redraw and general section lazy',()=>{
 assert.ok(/id="statMesi"/.test(app));
 assert.ok(/id="statArchivio"/.test(app));
 assert.ok(app.indexOf('id="statMesi"')<app.indexOf('id="statArchivio"'));
 assert.ok(/_statAggiornaHtml\(\$\("statMesi"\)/.test(app));
 assert.ok(/\$\("statGenerali"\)\?\.open/.test(app));
 assert.ok(/if\(!y\)return;/.test(app));
});
test('live refresh keeps surrounding controls and only computes general statistics on demand',()=>{
 const nodes=new Map();let writes=0,heavy=0,diag=0,sub=0;
 function make(id){let html="";const el={hidden:false,open:false,addEventListener(){},set innerHTML(v){html=v;if(id==='statsCorpo'){writes++;for(const k of ['statMesi','statGenerali','statGeneraliBody','statDiagnostica','statDiagnosticaBody','statArchivio'])nodes.set(k,make(k));}},get innerHTML(){return html;},set textContent(v){if(id==='statsSub')sub++;this.text=v;}};return el;}
 for(const name of ['statsPanel','statsCorpo','statsSub','btnApriRecap'])nodes.set(name,make(name));
 const mockDate=class extends Date{constructor(){super(2027,6,6);}static now(){return 2000;}};
 const f=new Function('$','Date','general','diagnostic','statisticheProfilo',
 "let profile='Ste';const _RECAP_MESI=['Gennaio','Febbraio','Marzo','Aprile','Maggio','Giugno','Luglio','Agosto','Settembre','Ottobre','Novembre','Dicembre'];const _sicuroRecap=x=>String(x);const _tempoTesto=x=>String(x);const _statSenzaCopieCodifica=Object.entries;const _EPOCH_EMANUELE='e-reset-20261031|';const syncNoScroll=()=>{};"+
 read('  function _annoRecapDisponibile','  function _riepilogoAnnoDaStats')+
 read('  function _statMesiCorrenti','  function _statisticheGeneraliHtml')+
 'const _statisticheGeneraliHtml=general,_statisticheDiagnosticaHtml=diagnostic;return {_ricostruisciStatistiche,apriStatistiche};')(
 k=>nodes.get(k),mockDate,()=>{heavy++;return 'general';},()=>{diag++;return 'diagnostic';},()=>({'m:2027-07|x':{s:61,v:2}}));
 f.apriStatistiche();assert.equal(writes,1);assert.equal(heavy,0);assert.equal(diag,0);assert.equal(nodes.get('btnApriRecap').hidden,true);
 assert.ok(nodes.get('statsCorpo').innerHTML.includes('Recap 2026'));
 const generalEl=nodes.get('statGenerali');generalEl.open=true;f._ricostruisciStatistiche(true);assert.equal(writes,1);assert.equal(heavy,1);assert.equal(nodes.get('statGenerali'),generalEl);assert.equal(generalEl.open,true);
 f._ricostruisciStatistiche();assert.equal(heavy,1);assert.equal(writes,1);assert.equal(sub,2);
});
test('seasonal notice keeps existing profile/year acknowledgement and stops when window closes',()=>{
 let visible=true;const data={dataset:{},hidden:false},title={};let set=[];
 const f=new Function('$','Date','document','LS','_recapStatsDelProfilo','_recapArchiviaAnni',
 "let profile='Ste';"+read('  function _annoRecapDisponibile','  function _riepilogoAnnoDaStats')+read(app.includes('  let _recapNoticeDismissed')?'  let _recapNoticeDismissed':'  function _mostraRecapAutomatico','  /* Le statistiche devono')+'return _mostraRecapAutomatico;')(
 k=>k==='recapNotice'?data:k==='recapNoticeTitle'?title:{hidden:true},
 class extends Date{constructor(){super(2027,0,visible?5:6,12);}},
 {hidden:false},{get:()=>false},()=>({secondi:1,ascolti:1}),()=>{});
 f();assert.equal(data.hidden,false);assert.equal(title.textContent,'Recap 2026 disponibile!');assert.equal(data.dataset.year,'2026');
 visible=false;f();assert.equal(data.hidden,true);
});
test('X dismisses only the current foreground session and reopening restores the notice',()=>{
 const data={dataset:{},hidden:true},title={},doc={hidden:false};const buttons={recapNotice:data,recapNoticeTitle:title,recapPanel:{hidden:true}};
 const setup=new Function('$','Date','document','LS','_recapStatsDelProfilo','_recapArchiviaAnni',
 "let profile='Ste';"+read('  function _annoRecapDisponibile','  function _riepilogoAnnoDaStats')+
 read(app.includes('  let _recapNoticeDismissed')?'  let _recapNoticeDismissed':'  function _mostraRecapAutomatico','  /* Le statistiche devono')+
 'return {show:_mostraRecapAutomatico,dismiss:typeof _recapDismissNotice==="function"?_recapDismissNotice:null,resume:typeof _recapNoticeReset==="function"?_recapNoticeReset:null};')(
 k=>buttons[k],class extends Date{constructor(){super(2027,0,3,12);}},doc,{get:()=>true},()=>({secondi:1,ascolti:1}),()=>{});
 assert.equal(typeof setup.dismiss,'function');assert.equal(typeof setup.resume,'function');
 setup.show();assert.equal(data.hidden,false);setup.dismiss('Ste',2026);setup.show();assert.equal(data.hidden,true);
 setup.resume();setup.show();assert.equal(data.hidden,false);
});
