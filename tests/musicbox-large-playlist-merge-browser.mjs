import {readFileSync} from "node:fs";
import assert from "node:assert/strict";
import {createRequire} from "node:module";
const {chromium}=createRequire(import.meta.url)("playwright");
const code=readFileSync(new URL("../app.js",import.meta.url),"utf8");
const first=code.indexOf("  function _pcMergePlaylistPositions(");
const last=code.indexOf("  async function _pcRebuildPlaylist(",first);
assert.ok(first>0&&last>first);
const helper=code.slice(first,last);
const browser=await chromium.launch({headless:true,...(process.env.MB_TEST_EDGE?{channel:"msedge"}:{})});
try{
 const page=await browser.newPage({viewport:{width:390,height:844},isMobile:true,hasTouch:true});
 const metrics=await page.evaluate(({helper})=>{
  const improved=new Function(helper+"\nreturn _pcMergePlaylistPositions;")();
  function baseline(current,ready,already){
   const anchors=new Map(),claimed=new Set();
   for(const row of ready){
    if(already.size&&already.get(row.position)!==row.id)continue;
    const at=current.findIndex((id,i)=>id===row.id&&!claimed.has(i));
    if(at>=0){anchors.set(row.position,at);claimed.add(at);}
   }
   const slots=new Map();
   let added=0;
   for(let i=0;i<ready.length;i++){
    const row=ready[i];
    if(already.get(row.position)===row.id||anchors.has(row.position))continue;
    const next=ready.slice(i+1).find(r=>anchors.has(r.position));
    const slot=next?anchors.get(next.position):current.length;
    if(!slots.has(slot))slots.set(slot,[]);
    slots.get(slot).push(row.id);added++;
   }
   return {slots,added};
  }
  function apply(current,merge){
   const out=[];
   for(let i=0;i<=current.length;i++){
    out.push(...(merge.slots.get(i)||[]));
    if(i<current.length)out.push(current[i]);
   }
   return out;
  }
  const eq=(observed,expected,message)=>{
   if(JSON.stringify(observed)!==JSON.stringify(expected))throw new Error(message);
  };
  let randomSeed=7919;
  const rand=range=>((randomSeed=(randomSeed*48271)%2147483647)%range);
  for(let trial=0;trial<150;trial++){
   const ready=Array.from({length:1+rand(120)},(_,i)=>({position:i+1,id:"b-track-"+(1+rand(30))}));
   const already=new Map(ready.filter(()=>rand(3)===0).map(x=>[x.position,x.id]));
   const current=ready.filter(x=>already.has(x.position)&&rand(5)>0).map(x=>x.id);
   if(current.length>3){[current[0],current[2]]=[current[2],current[0]];}
   current.splice(rand(current.length+1),0,"user-edit");
   const before=JSON.stringify(current),verdict=improved(current,ready,already);
   eq(apply(current,verdict),apply(current,baseline(current,ready,already)),"regression vs old merge semantics");
   if(before!==JSON.stringify(current))throw new Error("mutated the existing playlist");
  }
  return [600,1700,2200].map(n=>{
   const ready=Array.from({length:n},(_,i)=>({position:i+1,id:"b-track-"+(1+(i%137))}));
   const already=new Map(ready.slice(0,n/2).map(x=>[x.position,x.id]));
   const current=ready.slice(0,n/2).map(x=>x.id);
   const want=ready.map(x=>x.id);
   eq(apply(current,improved(current,ready,already)),want,"incorrect source order or repeated position");
   const early=ready.filter(x=>x.position%2===0);
   const partial=new Map(early.map(x=>[x.position,x.id]));
   eq(apply(early.map(x=>x.id),improved(early.map(x=>x.id),ready,partial)),want,"out-of-order arrivals assembled incorrectly");
   const full=new Map(ready.map(x=>[x.position,x.id]));
   eq(improved(want,ready,full).added,0,"duplicate on repeated follow");
   const run=fn=>{
    for(let i=0;i<4;i++)fn(current,ready,already);
    const marks=[];
    for(let round=0;round<7;round++){
     const t=performance.now();
     for(let i=0;i<12;i++)fn(current,ready,already);
     marks.push((performance.now()-t)/12);
    }
    return Number(marks.sort((a,b)=>a-b)[3].toFixed(3));
   };
   return {positions:n,oldMedianMs:run(baseline),newMedianMs:run(improved)};
  });
 },{helper});
 console.log("Progressive playlist merge (real Chromium, simulated data; merge only):",JSON.stringify(metrics));
}finally{await browser.close();}
