'use strict';const {test}=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),vm=require('node:vm');const source=fs.readFileSync(require('node:path').join(__dirname,'..','app.js'),'utf8');
const range=(a,b)=>{let i=source.indexOf(a),j=source.indexOf(b,i);assert.ok(i>=0&&j>=0);return source.slice(i,j)};
const ended=range('  function handleEnded() {','  function fmtTime(');
const next=range('function playNext() {','  /* Mettere in pausa');
const helper=source.includes('function _avanzaOffline(')?range('  let _offlineNextWait = null;','  function handleEnded() {'):'';
function fixture({online=true,q=[],playlist=[],repeat=false,shuffle=false,mix=()=>false}={}){
 let played=[],saved=0,notices=[],events={};let tracks=[{id:'a',url:'a',cached:true},{id:'b',url:'b',cached:false},{id:'c',url:'c',cached:true}];
 let context={navigator:{onLine:online},window:{MusicBoxMix:{naturalEndHandoff:mix,cancel(){}}},audio:{duration:120,ended:true,currentTime:120},currentId:'a',profile:'Ste',tracks,queue:q.slice(),repeat,shuffle,console:{warn(){}},LS:{set(){}},_vuoleSuonare:true,_pausaEsplicita:false,_cominciaBranoNuovo(){},_riproduciSenzaIntro(id){played.push(id);},persistQueue(){saved++},renderQueueCount(){},_avantiInPlaylist:()=>playlist[1]||'',_posizionePlaylist:playlist.length?0:-1,_playlistSuona:playlist.slice(),_braniPlaylistInRiproduzione:()=>playlist.map(id=>tracks.find(t=>t.id===id)),_listaPerIlSeguito:()=>tracks,_mixPlayableNow:t=>online||t.cached,_prossimaCasuale:xs=>xs.length-1,_azzeraCronometroRipresa(){},doPlay(){played.push('repeat')},nextIndex:()=>1,idBranoA:i=>tracks[i]?.id,toast:s=>notices.push(s)};
 context.window.addEventListener=(name,fn)=>events[name]=fn;
 vm.createContext(context);vm.runInContext(helper+'\n'+ended+'\n'+next,context);
 return {context,played,notices,events,saved:()=>saved,run:name=>vm.runInContext(name+'()',context)};
}
test('ordinary next plays even if optional Smart Mix handoff throws',()=>{let f=fixture({mix:()=>{throw Error('interrupted context')}});f.run('handleEnded');assert.deepEqual(f.played,['b']);});
test('offline playlist skips uncached candidate and keeps same playlist',()=>{let f=fixture({online:false,playlist:['a','b','c']});f.run('handleEnded');assert.deepEqual(f.played,['c']);assert.deepEqual(f.context._playlistSuona,['a','b','c']);assert.equal(f.context._posizionePlaylist,2);});
test('offline manual queue retains uncached tracks, plays next cached track once',()=>{let f=fixture({online:false,q:['b','c']});f.run('playNext');assert.deepEqual(f.played,['c']);assert.deepEqual(f.context.queue,['b']);assert.equal(f.saved(),1);});
test('offline no next in playlist does not jump to another playlist or discard selection',()=>{let f=fixture({online:false,playlist:['a','b']});f.run('handleEnded');assert.deepEqual(f.played,[]);assert.deepEqual(f.context._playlistSuona,['a','b']);assert.equal(f.context._posizionePlaylist,0);assert.ok(f.notices.length);});
test('normal online order remains unchanged',()=>{const f=fixture({online:true,q:['b','c']});f.run('playNext');assert.deepEqual(f.played,['b']);assert.deepEqual(f.context.queue,['c']);});
test('offline sequential library continues with available next song',()=>{const f=fixture({online:false});f.run('handleEnded');assert.deepEqual(f.played,['c']);});
const vol=range('  function _applicaAudio() {','  function updateVolumeUI()');
const orphan=source.includes('function _riparaMuteMixOrfano(')?range('  function _riparaMuteMixOrfano() {','  function _applicaAudio() {'):'';
function volumeFixture({active=false,volumePct=75,flag=true,ripresa=false}={}){let ctx={audio:{_mbCommonMixMuted:flag,muted:true},window:{MusicBoxCompositeMix:{active:()=>active}},volumePct,_ripresaAvvio:null,_gain:null,_filtroBassi:null};if(ripresa)ctx._ripresaAvvio={armed:true,player:ctx.audio};vm.createContext(ctx);vm.runInContext(orphan+vol+'\n_applicaAudio()',ctx);return ctx.audio;}
test('orphaned composite mute is released even when new track already started',()=>{let a=volumeFixture();assert.equal(a._mbCommonMixMuted,false);assert.equal(a.muted,false);assert.equal(a.volume,.75)});
test('never unmute valid composite, requested volume zero or native seek guard',()=>{assert.equal(volumeFixture({active:true}).muted,true);assert.equal(volumeFixture({volumePct:0}).muted,true);assert.equal(volumeFixture({ripresa:true}).muted,true);});
test('connection returns after offline wait: next resumes once on the same player',()=>{
 const f=fixture({online:false,playlist:['a','b']});f.run('handleEnded');f.run('handleEnded');assert.equal(f.notices.length,1);f.context.navigator.onLine=true;f.events.online();f.events.online();assert.deepEqual(f.played,['b']);
});
test('reconnect never overrides explicit pause or account switch',()=>{
 for(const change of [f=>{f.context._pausaEsplicita=true;f.context._vuoleSuonare=false;},f=>{f.context.profile='Diego';},f=>{f.context.currentId='c';}]){
  const f=fixture({online:false,playlist:['a','b']});f.run('handleEnded');change(f);f.context.navigator.onLine=true;f.events.online();assert.deepEqual(f.played,[]);
 }
});
