'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path'),os=require('node:os');
const {spawnSync}=require('node:child_process');

test('native CLI ranks the matched phrase and accents first, only with the QA flag',t=>{
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'native-accent-cli-'));
 t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
 const tools=path.join(dir,'tools'),features=path.join(dir,'features');
 fs.mkdirSync(tools); fs.mkdirSync(features);
 for(const f of ['build-structural-beat-plans.cjs','ste-phrase-accent-qa.cjs'])
  fs.copyFileSync(path.join(__dirname,'..','tools',f),path.join(tools,f));
 fs.writeFileSync(path.join(tools,'ste-research-scope.cjs'),"exports.currentSteScope=()=>({tracks:[{key:'audio/a.mp3',sha:'sa'},{key:'audio/b.mp3',sha:'sb'}]});");
 fs.writeFileSync(path.join(tools,'dj-equivalence-audit.cjs'),`const engine={
  withGuardedLRC:e=>e, structuralContentDecision:()=>({allowed:true,penalty:0}),
  pcmFullHarmony:()=>({compatibleKey:true}),pcmFullBeatFit:()=>({score:.95,rms:.01})
 }; // Independent PCM spotchecks`);
 fs.writeFileSync(path.join(dir,'app.js'),`const BUILTIN = [{file:'a.mp3',profile:'Ste'},{file:'b.mp3',profile:'Ste'}];`);
 const write=(file,obj)=>fs.writeFileSync(file,JSON.stringify(obj));
 write(path.join(dir,'dj-deep-analysis.json'),{entries:{'audio/a.mp3':{status:'ok',duration:30,sha:'sa'},'audio/b.mp3':{status:'ok',duration:30,sha:'sb'}}});
 const grid=(id,role,start,accent)=>{
  const onset=Array(201).fill(0); for(let j=0;j<8;j++)onset[j*25]=accent[j%4];
  return {id,role,start,end:start+4,bars:2,beatsPerBar:4,bpm:120,downbeats:[start,start+2,start+4],
   beats:Array.from({length:8},(_,j)=>start+j*.5),vocalStart:0,vocalRms:Array(300).fill(0),
   mixRms:Array(300).fill(.1),pcm:{start,step:.02,onset}};
 };
 const regular=[1,.25,.65,.25],shifted=[.25,1,.25,.65];
 const phrase=(start,end)=>({start,end,bars:4,boundaryScore:.2,method:'two-observed-structural-boundaries'});
 write(path.join(features,'structure-1.json'),{entries:{
  'audio/a.mp3':{duration:30,sha:'sa',modelSha256:'test',vocalRms:Array(300).fill(0),mixRms:Array(300).fill(.1),phraseHypotheses:[phrase(6,14)],windows:[grid('source','exit',10,regular)]},
  'audio/b.mp3':{duration:30,sha:'sb',modelSha256:'test',vocalRms:Array(300).fill(0),mixRms:Array(300).fill(.1),phraseHypotheses:[phrase(4,12)],windows:[grid('phase-only','entry',2,shifted),grid('phrase-accent','entry',4,regular)]}
 }});
 function run(qa){
  const report=path.join(dir,qa?'qa.json':'baseline.json');
  const args=[path.join(tools,'build-structural-beat-plans.cjs'),'--allow-partial','--features='+features,'--report='+report];
  if(qa)args.push('--ste-phrase-accent-qa');
  const r=spawnSync(process.execPath,args,{encoding:'utf8'});assert.equal(r.status,0,r.stderr);
  return JSON.parse(fs.readFileSync(report,'utf8')).plans;
 }
 const baseline=run(false),qa=run(true);
 assert.equal(baseline[0].cue.entry,2);
 assert.equal(baseline[0].cue.phraseAccentEvidence,undefined);
 assert.equal(qa[0].cue.entry,4);
 assert.equal(qa[0].cue.phraseAccentEvidence.phraseSides,2);
 assert.ok(qa[0].cue.phraseAccentEvidence.score>.95);
 assert.equal(qa[1].cue.entry,2);
 assert.equal(qa[0].cue.structuralEvidence.humanVerified,false);
});
