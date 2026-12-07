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
const baselineRef=process.env.MB_LIBRARY_BASELINE||"59bbf85";
const baseline=execFileSync("git",["show",baselineRef+":app.js"],{cwd:root,encoding:"utf8",maxBuffer:3000000});
const baselineCss=execFileSync("git",["show",baselineRef+":style.css"],{cwd:root,encoding:"utf8",maxBuffer:3000000});
const marker="window.MusicBoxBridge = {";
assert.ok(current.includes(marker)&&baseline.includes(marker));
function instrument(code){return code.replace(marker,`
 window.__libraryAppendFixture=()=>{
   tracks=Array.from({length:1000},(_,i)=>({id:"b-library-ui-"+i,file:"songs/library-ui-"+i+".mp3",title:"Track "+String(i).padStart(4,"0"),
    artist:"Artist "+(i%29),album:"Album "+(i%43),url:location.origin+"/fixture.mp3",builtin:true,profile}));
   for(const t of tracks)if(!BUILTIN.some(x=>x.file===t.file))BUILTIN.push(t);
   query="";render();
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
try{
 const all=[];
 for(const variant of ["baseline","append"]){
  const c=await browser.newContext({...devices["iPhone 13"],reducedMotion:"reduce",serviceWorkers:"block"});
  try{
   if(variant==="baseline")await c.addCookies([{name:"mb-comparison",value:"baseline",url:origin}]);
   await c.route("**/*",route=>route.request().url().startsWith(origin+"/")?route.continue():route.abort());
   await c.addInitScript(()=>{
    const Original=window.IntersectionObserver;
    window.IntersectionObserver=class extends Original{
     observe(el){if(!el.classList.contains("library-more-row"))super.observe(el);}
    };
   });
   const p=await c.newPage();await p.goto(origin+"/",{waitUntil:"domcontentloaded"});
   await p.waitForFunction(()=>window.__libraryAppendFixture&&document.querySelector("#playlist .track"),null,{timeout:15000});
   const cdp=process.env.MB_TEST_WEBKIT?null:await c.newCDPSession(p);
   if(cdp)await cdp.send("HeapProfiler.collectGarbage");
   const startHeap=cdp?Math.round((await cdp.send("Runtime.getHeapUsage")).usedSize/1024):null;
   const result=await p.evaluate(async()=>{
    await new Promise(r=>setTimeout(r,700));
    window.__libraryAppendFixture();
    const list=document.querySelector("#playlist"),metrics=[];
    const frame=()=>new Promise(r=>requestAnimationFrame(r));
    await frame();
    for(let i=0;i<11;i++){
      const before=[...list.querySelectorAll(".track")],button=list.querySelector(".library-more-row button");
      if(!button)throw Error("missing mobile pagination");
      button.focus({preventScroll:true});
      const focusStarted=document.activeElement===button;
      const t=performance.now();
      button.click();
      const elapsed=performance.now()-t;
      const frameA=await frame();
      const nextFrameMs=performance.now()-t;
      const frameB=await frame(),frameIntervalMs=frameB-frameA;
      const after=[...list.querySelectorAll(".track")];
      if(after.length!==Math.min(1000,before.length+84))throw Error("bad page size");
      if(before.some((row,j)=>row.querySelector(".track-title")?.textContent!==after[j].querySelector(".track-title")?.textContent))throw Error("reordered existing rows");
      if(after.some(row=>!row.querySelector(".track-title")))throw Error("missing row title");
      await frame();
      metrics.push({total:after.length,created:after.filter((row,j)=>row!==before[j]).length,retained:before.filter((row,j)=>row===after[j]).length,
       handlerMs:Number(elapsed.toFixed(2)),nextFrameMs:Number(nextFrameMs.toFixed(2)),
       frameIntervalMs,footerRetained:button===list.querySelector(".library-more-row button"),focusStarted,focused:document.activeElement?.classList.contains("btn-mini")||document.activeElement?.classList.contains("track")});
    }
    return metrics;
   });
   if(cdp)await cdp.send("HeapProfiler.collectGarbage");
   const endHeap=cdp?Math.round((await cdp.send("Runtime.getHeapUsage")).usedSize/1024):null;
   assert.equal(result.at(-1).total,1000);
   if(variant==="append"){
    assert.ok(result.every(x=>x.created<=84&&x.retained>0)&&result.filter(x=>x.focusStarted&&x.focused).length>=8,JSON.stringify(result));
    assert.equal(result.reduce((sum,x)=>sum+x.created,0),916);
    assert.ok(result.slice(0,-1).every(x=>x.footerRetained),"focused pagination button must not be replaced");
    assert.equal(result.at(-1).footerRetained,false,"footer is removed only after the last page");
   }
   all.push({variant,startHeapKiB:startHeap,endHeapKiB:endHeap,created:result.reduce((sum,x)=>sum+x.created,0),handlerMs:result.reduce((sum,x)=>sum+x.handlerMs,0),
    nextFrameMs:result.map(x=>x.nextFrameMs).sort((a,b)=>a-b)[5],p95NextFrameMs:Math.max(...result.map(x=>x.nextFrameMs)),frameIntervalMedian:result.map(x=>x.frameIntervalMs).sort((a,b)=>a-b)[5],estimatedMissed60Hz:result.reduce((sum,x)=>sum+Math.max(0,Math.round(x.frameIntervalMs/(1000/60))-1),0),last:result.at(-1)});
  }finally{await c.close();}
 }
 console.log(JSON.stringify(all));
}finally{await browser.close();await new Promise(r=>server.close(r));}
