import {createServer} from "node:http";
import {createRequire} from "node:module";
import {readFile} from "node:fs/promises";
import {execFileSync} from "node:child_process";
import path from "node:path";
import {fileURLToPath} from "node:url";
import assert from "node:assert/strict";
const {chromium,webkit,devices}=createRequire(import.meta.url)("playwright");
// Run with MB_AB_REVERSE=1 on alternating invocations; MB_AB_RAW=1 prints each query.
const root=path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const current=await readFile(path.join(root,"app.js"),"utf8");
const baselineRef=process.env.MB_LIBRARY_BASELINE||"a8f2e6d";
const baseline=execFileSync("git",["show",baselineRef+":app.js"],{cwd:root,encoding:"utf8",maxBuffer:3000000});
const baselineCss=execFileSync("git",["show",baselineRef+":style.css"],{cwd:root,encoding:"utf8",maxBuffer:3000000});
const marker="window.MusicBoxBridge = {";
assert.ok(current.includes(marker)&&baseline.includes(marker));
function instrument(code){return code.replace(/function render\((?:options)?\) \{/,m=>m+"\nif(window.__fixedLibraryTracks)tracks=window.__fixedLibraryTracks;").replace(marker,`
 window.__librarySearchFixture=()=>{
   const source=BUILTIN.slice(0,720);
   tracks=Array.from({length:2200},(_,i)=>{const a=source[i%source.length];return {
      id:"library-search-"+i,title:i%5===0?a.title+" "+i:a.title,
      artist:a.artist,album:"Album "+(i%43),
      cover:"data:image/svg+xml,"+encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" width="80" height="80"><rect width="80" height="80" fill="hsl('+(i%50)+' 60% 45%)"/></svg>'),
      url:"",builtin:true,profile};});
   window.__fixedLibraryTracks=tracks;
   _playlistAttiva="";query="";render();
 };
 window.__librarySearchPersonalFixture=()=>{
   window.__fixedLibraryTracks=[{...window.__fixedLibraryTracks[0],
     title:"Brano personale di prova",url:location.origin+"/fixture.mp3",builtin:false}];
   query="";
   render();
 };
 window.__librarySearchRename=()=>{tracks[0].title="Originale rinominato nuova prova";};
 window.__librarySearch=(q,paint)=>{
   tracks=window.__fixedLibraryTracks;
   query=q;
   if(paint){render({reuseSearchRows:true});return}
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
    const states=[];const times=[];const paints=[];const frames=[];const renderSamples=[];
    let t=performance.now();
    const cold=window.__librarySearch("kid",false);const coldMs=performance.now()-t;
    for(let i=0;i<5;i++)for(const query of queries.filter(x=>x)){
      t=performance.now(); const ids=window.__librarySearch(query,false);times.push(performance.now()-t);
      if(i===0)states.push(ids);
    }
    window.__librarySearchRename();
    const renamed=window.__librarySearch("Originale rinominato nuova prova",false);
    const typing=["k","ki","kid","kid ","kid y","kid yu","kid yug","kid yugi","kid yug","kid yu","kid y","kid","ki","k","", "f","fr","fra","frah","frah q","frah qu","frah q","frah","fra","fr","f"];
    const search=document.querySelector("#search");
    search.focus({preventScroll:true});
    const initialActive=document.activeElement===search;
    const nodes=()=>[...document.querySelectorAll("#playlist .track")];
    const results=[]; let reused=0,displayed=0;
    for(const query of typing){
      await frame();const previous=new Set(nodes());t=performance.now();window.__librarySearch(query,true);
      const scriptMs=performance.now()-t;
      const a=await frame();paints.push(a-t);const b=await frame();frames.push(b-a);
      const next=nodes(); displayed+=next.length; reused+=next.filter(n=>previous.has(n)).length;
      results.push(next.map(n=>n.querySelector(".track-title").textContent));
      renderSamples.push({query,rows:next.length,scriptMs,renderToFrameMs:a-t,nextFrameMs:b-a});
    }
    return {states,times,paints,frames,renderSamples,coldMs,coldCount:cold.length,renamed,results,reused,displayed,focusRetained:!initialActive||document.activeElement===search};
   });
   const browserCounters=cdp?await counters():null;
   const renderWorkMs=browserCounters?Object.fromEntries(["ScriptDuration","LayoutDuration","RecalcStyleDuration"].map(k=>[k,Math.round((browserCounters[k]-startCounters[k])*1000)])):null;
   if(cdp)await cdp.send("HeapProfiler.collectGarbage");
   const endHeap=cdp?Math.round((await cdp.send("Runtime.getHeapUsage")).usedSize/1024):null;
   // The benchmark isolates rendering; this separate smoke check uses the real debounce.
   const input=p.locator("#search");
   await input.fill("zzxxy");
   await p.waitForFunction(()=>!document.querySelector("#playlist .track"));
   await input.evaluate(el=>{el.focus();el.value="k";el.dispatchEvent(new Event("input",{bubbles:true}));});
   await p.waitForFunction(()=>document.querySelector("#playlist .track-title")?.textContent?.includes("Sono Ok"));
   // Exercise icon structure with a personal track as well as a shared library.
   await p.evaluate(()=>window.__librarySearchPersonalFixture());
   const personal=p.locator("#playlist .track");
   assert.equal(await personal.count(),1);
   const actions=await personal.locator("button").evaluateAll(buttons=>buttons.map(button=>({
     name:button.getAttribute("aria-label"),icon:button.firstElementChild?.outerHTML||""
   })));
   assert.ok(actions.some(x=>x.name==="Elimina Brano personale di prova"&&x.icon.includes("<svg")));
   assert.ok(actions.some(x=>x.name==="Condividi Brano personale di prova"&&x.icon.includes("<svg")));
   all.push({variant,result,startHeap,endHeap,renderWorkMs,actions});
  }finally{await c.close()}
 }
 assert.deepEqual(all[0].actions,all[1].actions,"personal track icons and accessible names must remain identical");
 assert.deepEqual(all[0].result.states,all[1].result.states,"track IDs and ranking must match 6.810 exactly");
 assert.deepEqual(all[0].result.results,all[1].result.results,"visible titles and order must match 6.810");
 assert.ok(all.every(x=>x.result.coldCount>20&&x.result.focusRetained));
 assert.ok(all.find(x=>x.variant==="append").result.reused>350,"retain equivalent hydrated track rows while typing");
 assert.ok(all.every(x=>x.result.renamed.length===1&&x.result.renamed[0]==="library-search-0"),"renaming an existing track must invalidate search metadata");
 console.log(JSON.stringify(all.map(({variant,result:r,startHeap,endHeap,renderWorkMs})=>({variant,startHeap,endHeap,renderWorkMs,coldMs:r.coldMs,
  scorerTotal:r.times.reduce((a,b)=>a+b,0),scorerMedian:quantile(r.times,.5),scorerP95:quantile(r.times,.95),
  reused:r.reused,displayed:r.displayed,interactions:r.paints.length,renderJsMedian:quantile(r.renderSamples.map(x=>x.scriptMs),.5),
  renderJsP95:quantile(r.renderSamples.map(x=>x.scriptMs),.95),renderJsP99:quantile(r.renderSamples.map(x=>x.scriptMs),.99),renderMedian:quantile(r.paints,.5),renderP95:quantile(r.paints,.95),renderP99:quantile(r.paints,.99),frameMedian:quantile(r.frames,.5),frameP95:quantile(r.frames,.95),frameP99:quantile(r.frames,.99),
  ...(process.env.MB_AB_RAW?{renderSamples:r.renderSamples}:{})}))));
}finally{await browser.close();await new Promise(r=>server.close(r));}
