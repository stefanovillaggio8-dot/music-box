'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {describePhraseAndAccent,selectPhraseAccentAlternatives}=require('../tools/ste-phrase-accent-qa.cjs');

const pattern=[1,.25,.65,.25];
function window(start,pattern,period=.5) {
 const step=.01, n=Math.round(8*period/step), onset=Array(n+1).fill(0);
 for(let i=0;i<8;i++) onset[Math.round(i*period/step)]=pattern[i%4];
 return {start,end:start+8*period,downbeats:[start,start+4*period,start+8*period],beatsPerBar:4,
  beats:Array.from({length:8},(_,i)=>start+i*period),pcm:{start,step,onset}};
}
const phrase=(start,end)=>({start,end,bars:4,boundaryScore:.2,method:'two-observed-structural-boundaries'});
const cue=(offset=0,tempo=1,evidence={})=>({begin:10+offset,end:14,entry:2,tempo,
 contentPenalty:0,measuredFullBeat:true,nativeRatePreferred:true,score:.8,phraseAccentEvidence:evidence});
const descriptor=(score,phraseSides)=>({score,phraseSides});
test('matches outgoing phrase ends to incoming phrase starts, not the opposite sides',()=>{
 const x=window(10,pattern), y=window(2,pattern);
 const got=describePhraseAndAccent(x,y,[phrase(2,14)],[phrase(2,10)],1);
 assert.equal(got.phraseSides,2);
 assert.equal(describePhraseAndAccent(x,y,[phrase(14,22)],[phrase(0,6)],1).phraseSides,0);
});
test('same tempo but rotated accents score below aligned accents',()=>{
 const x=window(10,pattern);
 assert.ok(describePhraseAndAccent(x,window(2,pattern),[],[],1).score>.95);
 assert.ok(describePhraseAndAccent(x,window(2,[.25,1,.25,.65]),[],[],1).score<-.5);
});
test('slower measured grids compare in beat space, without inventing PCM hits',()=>{
 const x=window(10,pattern), y=window(2,pattern,.51);
 assert.ok(describePhraseAndAccent(x,y,[],[],1.02).score>.95);
 y.beats=[]; assert.equal(describePhraseAndAccent(x,y,[],[],1.02).score,null);
});
test('unknown or constant envelopes do not count as accent agreement',()=>{
 const flat=window(2,[1,1,1,1]);
 assert.equal(describePhraseAndAccent(window(10,pattern),flat,[],[],1).score,null);
 flat.pcm.onset[50]=NaN;
 assert.equal(describePhraseAndAccent(window(10,pattern),flat,[],[],1).score,null);
});
test('new cue windows outrank tempo clones in the shortlist; keeps four safe gates intact',()=>{
 const strong=cue(0,1,descriptor(.8,2)), same=cue(0,1.02,descriptor(.7,1));
 const other=cue(-2,1,descriptor(.55,1)), cut={...cue(3,1,descriptor(1,2)),contentPenalty:1};
 const selected=selectPhraseAccentAlternatives([cut,same,other,strong],3);
 assert.deepEqual(selected,[strong,other,cut]);
 assert.equal(selectPhraseAccentAlternatives([same,strong],3).length,1);
});
test('no effect on frozen inputs and no audible certification generated',()=>{
 const x=Object.freeze(cue()), y=Object.freeze(cue(-2));
 assert.deepEqual(selectPhraseAccentAlternatives(Object.freeze([x,y])),[x,y]);
 assert.equal('humanVerified' in x,false);
 assert.equal('nativeTailFullBeat' in x,false);
});
test('native QA refuses existing reports and manifests containing a foreign recording',t=>{
 const fs=require('node:fs'),os=require('node:os'),path=require('node:path');
 const {spawnSync}=require('node:child_process');
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'ste-accent-test-'));
 t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
 const tools=path.join(dir,'tools'); fs.mkdirSync(tools);
 const features=path.join(dir,'features'); fs.mkdirSync(features);
 const script=path.join(tools,'build-structural-beat-plans.cjs');
 fs.copyFileSync(require.resolve('../tools/build-structural-beat-plans.cjs'),script);
 fs.copyFileSync(require.resolve('../tools/ste-phrase-accent-qa.cjs'),path.join(tools,'ste-phrase-accent-qa.cjs'));
 fs.writeFileSync(path.join(tools,'ste-research-scope.cjs'),"exports.currentSteScope=()=>({tracks:[{key:'ste',sha:'test'}]});");
 fs.writeFileSync(path.join(dir,'dj-deep-analysis.json'),'{"entries":{"ste":{"sha":"test"},"foreign":{"sha":"other"}}}');
 fs.writeFileSync(path.join(features,'structure-1.json'),'{"entries":{"foreign":{"sha":"other"}}}');
 const report=path.join(dir,'report.json');
 fs.writeFileSync(report,'existing');
 const run=()=>spawnSync(process.execPath,[script,'--ste-phrase-accent-qa','--allow-partial','--features='+features,'--report='+report],{encoding:'utf8'});
 const refusedReport=run();
 assert.notEqual(refusedReport.status,0);
 assert.match(refusedReport.stderr,/new explicit --report/);
 assert.equal(fs.readFileSync(report,'utf8'),'existing');
 fs.unlinkSync(report);
 const refusedScope=run();
 assert.notEqual(refusedScope.status,0);
 assert.match(refusedScope.stderr,/outside the Ste personal scope/);
 assert.equal(fs.existsSync(report),false);
});
