'use strict';
// Ranking for already eligible native plans. No audio, certification or cue edits.
const near=(a,b,tolerance)=>Number.isFinite(a)&&Number.isFinite(b)&&Math.abs(a-b)<=tolerance;

function phraseAt(phrases,side,time){
 return (phrases??[]).some(p=>p.method==='two-observed-structural-boundaries'&&
  [4,8,16].includes(p.bars)&&Number.isFinite(p.boundaryScore)&&p.boundaryScore>0&&
  p.end>p.start&&near(p[side],time,.08));
}

function accentBars(w){
 const {downbeats:d,beats,beatsPerBar:m,pcm}=w;
 if(!Array.isArray(d)||d.length<3||d.length>9||![3,4,5].includes(m)||
    !Array.isArray(beats)||!Array.isArray(pcm?.onset)||!(pcm.step>=.005&&pcm.step<=.04)||
    !near(d[0],w.start,.002)||!near(d.at(-1),w.end,.002))return [];
 const bars=[];
 for(let i=0;i<d.length-1;i++){
  const bar=d[i+1]-d[i], values=[];
  if(!Number.isFinite(bar)||bar/m<.28||bar/m>1.10)return [];
  for(let j=0;j<m;j++){
   const t=d[i]+j*bar/m;
   const hit=beats.reduce((best,b)=>near(b,t,.05)&&
     (best===null||Math.abs(b-t)<Math.abs(best-t))?b:best,null);
   if(hit===null){values.push(null);continue;}
   const point=Math.round((hit-pcm.start)/pcm.step);
   if(!Number.isInteger(point)||point<0||point>=pcm.onset.length)return [];
   const v=pcm.onset[point];
   if(!Number.isFinite(v)||v<0)return [];
   values.push(v);
  }
  bars.push(values);
 }
 return bars;
}

function relativeAccent(x,y){
 let count=0,sx=0,sy=0;
 for(let j=0;j<x.length;j++)if(x[j]!==null&&y[j]!==null){count++;sx+=x[j];sy+=y[j];}
 if(count<Math.max(3,Math.ceil(.75*x.length))||x[0]===null||y[0]===null)return null;
 let xx=0,yy=0,xy=0;
 for(let j=0;j<x.length;j++){
  if(x[j]===null||y[j]===null)continue;
  const a=x[j]-sx/count,b=y[j]-sy/count;
  xx+=a*a;yy+=b*b;xy+=a*b;
 }
 if(Math.min(xx,yy)<1e-4)return null;
 return xy/Math.sqrt(xx*yy);
}

function describePhraseAndAccent(x,y,fromPhrases,toPhrases,tempo){
 const sourceEndsPhrase=phraseAt(fromPhrases,'end',x.end);
 const targetStartsPhrase=phraseAt(toPhrases,'start',y.start);
 const a=accentBars(x), b=accentBars(y);
 const bars=a.length&&a.length===b.length&&x.beatsPerBar===y.beatsPerBar&&tempo>0?
  a.map((v,i)=>near(x.downbeats[i]-x.start,(y.downbeats[i]-y.start)/tempo,.075)&&
   near(x.downbeats[i+1]-x.start,(y.downbeats[i+1]-y.start)/tempo,.075)?relativeAccent(v,b[i]):null):[];
 const complete=bars.length>0&&bars.every(Number.isFinite);
 return {method:'observed-bar-accent-rank-v1',sourceEndsPhrase,targetStartsPhrase,
  phraseSides:Number(sourceEndsPhrase)+Number(targetStartsPhrase),
  score:complete?bars.reduce((sum,v)=>sum+v,0)/bars.length:null,
  weakestBar:complete?Math.min(...bars):null,barsCompared:bars.filter(Number.isFinite).length,
  humanVerified:false};
}

function selectPhraseAccentAlternatives(candidates,limit=6){
 const accent=c=>c.phraseAccentEvidence?.weakestBar??c.phraseAccentEvidence?.score??0;
 const phrase=c=>c.phraseAccentEvidence?.phraseSides??0;
 const sorted=[...candidates].sort((a,b)=>a.contentPenalty-b.contentPenalty||
  Number(b.measuredFullBeat)-Number(a.measuredFullBeat)||
  Number(b.nativeRatePreferred)-Number(a.nativeRatePreferred)||
  // A misleading accent in one bar cannot be averaged away.
  Number(accent(a)<-.15)-Number(accent(b)<-.15)||
  phrase(b)-phrase(a)||accent(b)-accent(a)||b.score-a.score);
 const selected=[];
 for(const cue of sorted){
  if(selected.length>=limit)break;
  // Changes in speed alone do not consume a new audition slot.
  if(selected.every(p=>[p.begin-cue.begin,p.end-cue.end,p.entry-cue.entry].some(n=>Math.abs(n)>=.75)))selected.push(cue);
 }
 return selected;
}

module.exports={describePhraseAndAccent,selectPhraseAccentAlternatives};
