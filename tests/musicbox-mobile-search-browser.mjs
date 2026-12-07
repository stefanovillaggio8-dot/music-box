import {createServer} from "node:http";
import {createRequire} from "node:module";
import {readFile} from "node:fs/promises";
import {execFileSync} from "node:child_process";
import path from "node:path";
import {fileURLToPath} from "node:url";
import assert from "node:assert/strict";
const {chromium,webkit,devices}=createRequire(import.meta.url)("playwright");
const root=path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const current=await readFile(path.join(root,"app.js"),"utf8");
const baselineRef=process.env.MB_LIBRARY_BASELINE||"bcfffc3";
const baseline=execFileSync("git",["show",baselineRef+":app.js"],{cwd:root,encoding:"utf8",maxBuffer:3000000});
const baselineCss=execFileSync("git",["show",baselineRef+":style.css"],{cwd:root,encoding:"utf8",maxBuffer:3000000});
const marker="window.MusicBoxBridge = {";
assert.ok(current.includes(marker)&&baseline.includes(marker));
function instrument(code){return code.replace(marker,`
 window.__librarySearchFixture=()=>{
   const source=BUILTIN.slice(0,720);
   tracks=Array.from({length:2200},(_,i)=>{const a=source[i%source.length];return {
      id:"library-search-"+i,title:i%5===0?a.title+" "+i:a.title,
      artist:a.artist,album:"Album "+(i%43),url:"",builtin:true,profile};});
   _playlistAttiva="";query="";render();
 };
 window.__librarySearchRename=()=>{tracks[0].title="Originale rinominato nuova prova";};
 window.__librarySearch=(q,paint)=>{
   query=q;
   if(paint){render();return}
   return visibleTracks().map(t=>t.id);
 };
 `+marker);}
const mime={".html":"text/html",".css":"text/css",".js":"application/javascript",".json":"application/json"};
const server=createServer(async(req,res)=>{
  try{
    const url=new URL(req.url,"http://127.0.0.1");
    const rel=url.pathname==="/"?"index.html":url.pathname.slice(1);
    const file=path.resolve(root,rel);
    if(!file.startsWith(root+path.sep))throw Error("path");
    let bytes=await readFile(file);
    if(rel==="style.css"&&req.headers.cookie?.includes("mb-comparison=baseline"))bytes=baselineCss;
    if(rel==="app.js"){
      const isBase=req.headers.cookie?.includes("mb-comparison=baseline");
      bytes=instrument(isBase?baseline:current);
    }
    res.writeHead(200,{"content-type":mime[path.extname(file)]||"application/octet-stream","cache-control":"no-store"}).end(bytes);
  }catch{res.writeHead(404).end();}
});
await new Promise(r=>server.listen(0,"127.0.0.1",r));
const origin="http://127.0.0.1:"+server.address().port;
const browser=await (process.env.MB_TEST_WEBKIT?webkit:chromium).launch({headless:true,
  ...(process.env.MB_TEST_EDGE?{channel:"msedge"}:{})});

const quantile=(xs,p)=>[...xs].sort((a,b)=>a-b)[Math.ceil(p*xs.length)-1];
const variants=process.env.MB_AB_REVERSE?["append","baseline"]:["baseline","append"];
try{
 const all=[];
 for(const variant of variants){
  const c=await browser.newContext({...devices["iPhone 13"],reducedMotion:"reduce",serviceWorkers:"block"});
  try{
   if(variant==="baseline")await c.addCookies([{name:"mb-comparison",value:"baseline",url:origin}]);
   await c.route("**/*",route=>route.request().url().startsWith(origin+"/")?route.continue():route.abort());
   await c.addInitScript(()=>{const Base=window.IntersectionObserver;window.IntersectionObserver=class extends Base{observe(el){if(!el.classList.contains("library-more-row"))super.observe(el)}};});
   const p=await c.newPage();await p.goto(origin+"/",{waitUntil:"domcontentloaded"});
   await p.waitForFunction(()=>window.__librarySearchFixture&&document.querySelector("#playlist .track"),null,{timeout:15000});
   await p.waitForTimeout(700);
   await p.evaluate(()=>window.__librarySearchFixture());
   const cdp=process.env.MB_TEST_WEBKIT?null:await c.newCDPSession(p);
   if(cdp)await cdp.send("HeapProfiler.collectGarbage");
   const counters=async()=>Object.fromEntries((await cdp.send("Performance.getMetrics")).metrics.map(x=>[x.name,x.value]));
   if(cdp)await cdp.send("Performance.enable");
   const startCounters=cdp?await counters():null;
   const startHeap=cdp?Math.round((await cdp.send("Runtime.getHeapUsage")).usedSize/1024):null;
   const result=await p.evaluate(async()=>{
    const queries=["k","ki","kid","kid y","kid yugi","BLANCO","me","s!r!","a","città","Frah","Frah Qu","feat Nay","Thasup","Dimmi che", "zzxxy", "!", "", "shiva", "Madame"];
    const frame=()=>new Promise(r=>requestAnimationFrame(r));
    const states=[];const times=[];const paints=[];const frames=[];
    let t=performance.now();
    const cold=window.__librarySearch("kid",false);const coldMs=performance.now()-t;
    for(let i=0;i<5;i++)for(const query of queries.filter(x=>x)){
      t=performance.now(); const ids=window.__librarySearch(query,false);times.push(performance.now()-t);
      if(i===0)states.push(ids);
    }
    window.__librarySearchRename();
    const renamed=window.__librarySearch("Originale rinominato nuova prova",false);
    for(const query of queries){
      await frame();t=performance.now();window.__librarySearch(query,true);
      const a=await frame();paints.push(a-t);const b=await frame();frames.push(b-a);
    }
    return {states,times,paints,frames,coldMs,coldCount:cold.length,renamed};
   });
   const browserCounters=cdp?await counters():null;
   const renderWorkMs=browserCounters?Object.fromEntries(["ScriptDuration","LayoutDuration","RecalcStyleDuration"].map(k=>[k,Math.round((browserCounters[k]-startCounters[k])*1000)])):null;
   if(cdp)await cdp.send("HeapProfiler.collectGarbage");
   const endHeap=cdp?Math.round((await cdp.send("Runtime.getHeapUsage")).usedSize/1024):null;
   all.push({variant,result,startHeap,endHeap,renderWorkMs});
  }finally{await c.close()}
 }
 assert.deepEqual(all[0].result.states,all[1].result.states,"track IDs and ranking must match 6.808 exactly");
 assert.ok(all.every(x=>x.result.coldCount>20));
 assert.ok(all.every(x=>x.result.renamed.length===1&&x.result.renamed[0]==="library-search-0"),"renaming an existing track must invalidate search metadata");
 console.log(JSON.stringify(all.map(({variant,result:r,startHeap,endHeap,renderWorkMs})=>({variant,startHeap,endHeap,renderWorkMs,coldMs:r.coldMs,
  scorerTotal:r.times.reduce((a,b)=>a+b,0),scorerMedian:quantile(r.times,.5),scorerP95:quantile(r.times,.95),
  renderMedian:quantile(r.paints,.5),renderP95:quantile(r.paints,.95),frameMedian:quantile(r.frames,.5),frameP95:quantile(r.frames,.95)}))));
}finally{await browser.close();await new Promise(r=>server.close(r));}
