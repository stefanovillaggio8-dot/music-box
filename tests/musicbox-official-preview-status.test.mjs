import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
const app=readFileSync(new URL('../app.js',import.meta.url),'utf8');
const start=app.indexOf('        status.textContent=embed');
const until=app.indexOf('        if(ref.kind==="track"&&key)status.textContent+=',start);
assert.ok(start>0&&until>start);
const evaluate=new Function('embed','preview','ref','key','status',app.slice(start,until));
test('the official playlist preview never promises full import after pairing',()=>{
  for(const key of ['', 'paired']) {
    const status={};
    evaluate(false,{complete:false,cover:'https://mosaic.scdn.co/300/abc123'}, {kind:'playlist'}, key,status);
    assert.match(status.textContent,/Spotify mostra solo titolo e copertina/);
    assert.match(status.textContent,/Non posso verificare l.elenco completo da questo link/);
    assert.doesNotMatch(status.textContent,/collega il profilo|importare l.elenco/);
  }
  const status={};
  evaluate(false,{complete:false},{kind:'playlist'},'',status);
  assert.match(status.textContent,/Spotify mostra solo l.anteprima/);
});
test('existing capped playlist and single-track messages remain separate',()=>{
  const capped={}, single={};
  evaluate(true,{complete:false,trackCount:100},{kind:'playlist'},'paired',capped);
  evaluate(false,{complete:true},{kind:'track'},'paired',single);
  assert.match(capped.textContent,/mostra le prime 100 voci e non conferma il totale/);
  assert.match(single.textContent,/nessun audio scaricato/);
});