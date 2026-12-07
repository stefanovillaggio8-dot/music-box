import {execFileSync} from "node:child_process";
import {fileURLToPath} from "node:url";
import {strict as assert} from "node:assert";

// Run from the repository with Playwright available. This wrapper alternates
// A/B and B/A, then pools samples rather than treating one run's maximum as p99.
const rounds=Number(process.env.MB_AB_PAIRS||4);
assert.ok(Number.isInteger(rounds)&&rounds>=2&&rounds<=20,"MB_AB_PAIRS must be 2–20");
const runner=fileURLToPath(new URL("./musicbox-mobile-search-browser.mjs",import.meta.url));
const engine=process.env.MB_TEST_WEBKIT?"WebKit":process.env.MB_TEST_EDGE?"Edge":"Chromium";
const baseline=process.env.MB_LIBRARY_BASELINE||"a8f2e6d";
const groups=new Map();
for(let i=0;i<rounds;i++){
  const env={...process.env,MB_AB_RAW:"1"};
  if(i%2)env.MB_AB_REVERSE="1";
  else delete env.MB_AB_REVERSE;
  const result=JSON.parse(execFileSync(process.execPath,[runner],{env,encoding:"utf8"}));
  for(const {variant,renderSamples,...timing} of result){
    if(!groups.has(variant))groups.set(variant,[]);
    groups.get(variant).push(...renderSamples);
    console.log(JSON.stringify({engine,pair:i+1,variant,...timing}));
  }
}
function percentiles(samples,key){
  const values=samples.map(s=>s[key]).sort((a,b)=>a-b);
  return Object.fromEntries([.5,.95,.99].map(p=>["p"+Math.round(p*100),values[Math.ceil(p*values.length)-1]]));
}
for(const [variant,samples] of groups){
  console.log(JSON.stringify({engine,baseline,variant,pooledSamples:samples.length,
    renderToNextFrameMs:percentiles(samples,"renderToFrameMs"),
    nextFrameIntervalMs:percentiles(samples,"nextFrameMs"),
    synchronousRenderMs:percentiles(samples,"scriptMs"),
    slowest:samples.toSorted((a,b)=>b.renderToFrameMs-a.renderToFrameMs).slice(0,5)}));
}
