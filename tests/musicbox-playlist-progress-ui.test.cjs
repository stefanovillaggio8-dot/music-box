const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const root = path.join(__dirname, '..');
const app = fs.readFileSync(path.join(root, 'app.js'), 'utf8');
const sw = fs.readFileSync(path.join(root, 'sw.js'), 'utf8');
const section = (code, first, last) => {
  const pos = code.indexOf(first);
  const end = code.indexOf(last, pos + first.length);
  assert(pos >= 0 && end > pos);
  return code.slice(pos, end);
};
class Element {
  constructor(tagName = '') { this.tagName = tagName; this.children = []; this.attributes = {}; this.dataset = {}; this.textContent=''; }
  append(...children) { this.children.push(...children); }
  replaceChildren(...children) { this.children = children; }
  contains(node) { return this.children.includes(node); }
  get childElementCount() { return this.children.length; }
  setAttribute(name, val) { this.attributes[name] = val; }
  hasAttribute(name) { return Object.hasOwn(this.attributes,name); }
  removeAttribute(name) { delete this.attributes[name]; }
}
const id='a'.repeat(40);
const plan = Object.freeze({id, origin:'spotify-embed', state:'ready', title:'New Playlist', total:20, received:20, published:0, review:0, follow:false});
const active = Object.freeze({id, planId:id, kind:'manual-batch', state:'active', phase:'conversion', until:15000});
function harness() {
  const nodes=new Map();
  const $=key=>{if(!nodes.has(key))nodes.set(key,new Element());return nodes.get(key);};
  $('pcSyncPanel').open=true; $('cloudPanel').hidden=false;
  const calls=[];
  const ctx=vm.createContext({
    $, profile:'Ste', key:'paired-ste', _pcKey:owner=>owner,
    LS:{get:()=>ctx.key},
    Date:{now:()=>10_000}, document:{createElement:tag=>new Element(tag),createDocumentFragment:()=>new Element()},
    navigator:{onLine:true}, AbortController,
    _pcQueueView: {owner:'Ste', key:'paired-ste', signature:null}, _pcQueueRead:null, _pcBatchOwner:'Ste',
    _pcSelection:null, _pcSpotifyReq:0, playlists:[],
    _pcShowDiagnosticAction(){}, _pcObserveJobs(){}, _pcPlaylistId:x=>x, _pcPlaylistHistory(){},
    _pcSpotifyButton:label=>{const b=new Element('button');b.textContent=label;return b;}, _pcRebuildPlaylist(){},
    _pcSyncCall:async (owner,key,action,fields)=>{
      calls.push({owner,key,action,fields});
      if(action==='list')return {items:ctx.items||[],runner:ctx.runner||'busy',...(fields?.includePlans||ctx.oldWorker?{plans:ctx.plans}:{})};
      if(action==='plan-list')return {plans:ctx.plans};
      if(action==='plan-read')return ctx.details;
      throw new Error('Unexpected non-read call: '+action);
    },
  });
  vm.runInContext('function _pcBatchActive(owner,key){return owner===profile&&LS.get(_pcKey(owner),"")===key;}',ctx);
  vm.runInContext(section(app,'  const _pcRunnerLabels=','  function _pcSyncPanelRefresh'),ctx);
  vm.runInContext(section(app,'  async function _pcSpotifyList','  function _pcFindExactSpotifyMatches'),ctx);
  ctx.plans=[plan]; ctx.items=[active];
  return {ctx,calls,$};
}
test('visible playlist progress updates from one read without replacing the card, even when only receipts change',async()=>{
  const {ctx,calls,$}=harness();
  await ctx._pcSpotifyList({shareQueue:true});
  const card=$('pcSpotifyPlans').children[0];
  const meter=card.children.find(n=>n.tagName==='progress');
  const label=card.children.find(n=>n.tagName==='small');
  assert.equal(meter.value,0);
  ctx.plans=[{...plan,published:3,review:2}];
  await ctx._pcSyncRefresh();
  assert.equal(meter.value,5);
  assert.match(label.textContent,/5\/20 con esito \(25%\)/);
  assert.match(label.textContent,/3 con MP3 accettato/);
  assert.match(label.textContent,/2 da verificare o non disponibili/);
  assert.match(label.textContent,/15 in attesa di esito/);
  assert.match(label.textContent,/Fase corrente: Conversione MP3/);
  ctx.plans=[{...plan,published:4,review:2}];
  await ctx._pcSyncRefresh();
  assert.equal(meter.value,6);
  assert.equal($('pcSpotifyPlans').children[0],card);
  assert.equal(calls.length,3);
  assert(calls.every(call=>call.action==='list'&&call.fields.includePlans===true));
});
test('expired phase and fully examined partial playlist do not imply all audio is playable',async()=>{
  const {ctx,$}=harness();
  ctx.plans=[{...plan,published:8,review:12}]; ctx.items=[{...active,until:9999}];
  await ctx._pcSpotifyList({shareQueue:true});
  const label=$('pcSpotifyPlans').children[0].children.find(n=>n.tagName==='small');
  assert.match(label.textContent,/20\/20 con esito \(100%\)/);
  assert.match(label.textContent,/8 con MP3 accettato/);
  assert.match(label.textContent,/12 da verificare o non disponibili/);
  assert.match(label.textContent,/Ultima fase: Conversione MP3/);
  assert.doesNotMatch(label.textContent,/riproducibil|Fase corrente/);
});
test('an inconsistent server counter is shown as unknown, not as full completion',async()=>{
  const {ctx,$}=harness();
  ctx.plans=[{...plan,published:19,review:10}];
  await ctx._pcSpotifyList({shareQueue:true});
  const label=$('pcSpotifyPlans').children[0].children.find(n=>n.tagName==='small');
  assert.match(label.textContent,/Conteggio non verificato/);
  assert.doesNotMatch(label.textContent,/100%|20\/20/);
});
test('a same-profile key change cannot paint progress from the previous pairing',async()=>{
  const {ctx,$}=harness();
  await ctx._pcSpotifyList({shareQueue:true});
  const card=$('pcSpotifyPlans').children[0], meter=card.children.find(n=>n.tagName==='progress');
  ctx.key='replacement-key';
  ctx.plans=[{...plan,published:15,review:5}];
  await ctx._pcSyncRefresh();
  assert.equal(meter.value,0);
});
test('playlist detail distinguishes source unavailable, generic review, and known repeated MP3',async()=>{
  const {ctx,$}=harness();
  ctx.details={tracks:Array.from({length:5},(_,i)=>({position:i+1,title:'Track '+i,artists:['Artist']})),next:null,results:[
    {state:'published',trackId:'b-track-42'},{state:'review',reason:'source',detail:'Nessuna fonte verificata'},
    {state:'review',detail:'Errore audio'},{state:'published',trackId:'b-track-42'},null,
  ]};
  await ctx._pcSpotifyPage('Ste','paired-ste',plan,0);
  const rendered=$('pcSpotifyTracks').children[0].children.map(li=>li.children.map(n=>n.textContent).join(' '));
  assert.match(rendered[0],/MP3 accettato/);
  assert.match(rendered[1],/Fonte non disponibile/);
  assert.match(rendered[1],/Nessuna fonte verificata/);
  assert.match(rendered[2],/Da verificare/);
  assert.match(rendered[3],/Stesso MP3/);
  assert.match(rendered[4],/In attesa/);
});
test('the existing ready push tells the device to verify and update, not that playback is ready',()=>{
  const notices=vm.runInNewContext(section(sw,'const syncPushBodies =','self.addEventListener("push"')+'\nsyncPushBodies');
  assert.match(notices.ready,/Elaborazione conclusa/);
  assert.match(notices.ready,/verificare.*aggiornare/);
  assert.doesNotMatch(notices.ready,/playlist è pronta/i);
});

test('unreachable queue converts its last live phase into a historical one',async()=>{
  const {ctx,$}=harness();
  await ctx._pcSpotifyList({shareQueue:true});
  const label=$('pcSpotifyPlans').children[0].children.find(n=>n.tagName==='small');
  assert.match(label.textContent,/Fase corrente: Conversione MP3/);
  ctx._pcSyncCall=async()=>{throw new Error('Queue HTTP 503');};
  await ctx._pcSyncRefresh();
  assert.match(label.textContent,/Ultima fase: Conversione MP3/);
  assert.doesNotMatch(label.textContent,/Fase corrente/);
});
