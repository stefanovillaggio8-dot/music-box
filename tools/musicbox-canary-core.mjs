import {setTimeout as delay} from 'node:timers/promises';
const UUID=/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;
export const WORKER='musicbox-sync';
export const BASE='https://musicbox-sync.stefanovillaggio8.workers.dev';
export const PAGES='https://stefanovillaggio8-dot.github.io';
function safety(code){return Object.assign(new Error(code),{safe:true});}
export function normalizeDeployment(x) {
 const versions=x?.versions;
 if(!UUID.test(x?.id??'')||!Array.isArray(versions)||versions.length<1||versions.length>2||
    versions.some(v=>!UUID.test(v?.version_id??'')||!Number.isInteger(v.percentage)||v.percentage<0||v.percentage>100)||
    new Set(versions.map(v=>v.version_id)).size!==versions.length||versions.reduce((n,v)=>n+v.percentage,0)!==100)throw safety('unrecognized-deployment');
 return {id:x.id,versions:versions.map(v=>({id:v.version_id,pct:v.percentage}))};
}
const layout=(x,...vers)=>x.versions.length===vers.length&&vers.every(([id,pct])=>x.versions.some(v=>v.id===id&&v.pct===pct));
export async function inspectAtZero({expectedOld,status,upload,split,restore,probeActive,probeCanary,promote,probeLive,report,wait=delay}){
 const before=await status();
 if(!layout(before,[expectedOld,100]))throw safety('unexpected-baseline');
 await probeActive();
 const candidate=await upload();
 if(!UUID.test(candidate??'')||candidate===expectedOld)throw safety('unexpected-candidate');
 report({phase:'uploaded',candidate});
 const fresh=await status();
 if(fresh.id!==before.id||!layout(fresh,[expectedOld,100]))throw safety('deployment-changed-before-test');
 let splitId,switched,liveId; let kept=false;
 try {
  await split(expectedOld,candidate);
  for(let i=0;i<8;i++){
   const now=await status();
   if(layout(now,[expectedOld,100],[candidate,0])){splitId=now.id;break;}
   if(now.id!==before.id)throw safety('unexpected-split-layout');
   await wait(2500);
  }
  if(!splitId)throw safety('split-not-observed');
  await probeActive();
  await probeCanary(candidate);
  report({phase:'diagnostic-passed',candidate,ordinaryTraffic:0});
  if(promote){
   if(typeof probeLive!=='function')throw safety('missing-live-probe');
   const check=await status();
   if(check.id!==splitId||!layout(check,[expectedOld,100],[candidate,0]))throw safety('deployment-changed-before-cutover');
   switched=true;
   await promote(candidate);
   for(let i=0;i<8;i++){
    const after=await status();
    if(layout(after,[candidate,100])){liveId=after.id;break;}
    if(after.id!==splitId)throw safety('unexpected-cutover-layout');
    await wait(2500);
   }
   if(!liveId)throw safety('cutover-unconfirmed');
   await probeLive(candidate);
   const final=await status();
   if(final.id!==liveId||!layout(final,[candidate,100]))throw safety('deployment-changed-during-cutover');
   kept=true;
   report({phase:'passive-active',candidate,ordinaryTraffic:100});
  }
 } finally {
  if(!kept){
  const now=await status();
  if((layout(now,[expectedOld,100],[candidate,0])&&(!splitId||splitId===now.id))||(switched&&layout(now,[candidate,100])&&(!liveId||liveId===now.id))){
   await restore(expectedOld);
   let restored=false;
   for(let i=0;i<8;i++){
    const check=await status();
    if(layout(check,[expectedOld,100])){
     await probeActive();report({phase:'baseline-restored',version:expectedOld});restored=true;break;
    }
    await wait(2000);
   }
   if(!restored)throw safety('baseline-restore-not-confirmed');
  } else if(!layout(now,[expectedOld,100]))throw safety('unexpected-concurrent-deployment-left-intact');
  }
 }
}

export async function retryVersionCheck(probe,{allowed,attempts=16,wait=delay}){
 if(!Number.isInteger(attempts)||attempts<1||attempts>18)throw safety('unbounded-propagation-check');
 for(let i=0;i<attempts;i++){
  try{return await probe(i);}catch(error){
   if(error?.safe!==true||!allowed.includes(error.message)||i===attempts-1)throw error;
   await wait(4500);
  }
 }
}
