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
const baselineRef=process.env.MB_LIBRARY_BASELINE||"7650c59";
const baseline=execFileSync("git",["show",baselineRef+":app.js"],{cwd:root,encoding:"utf8",maxBuffer:3000000});
const marker="window.MusicBoxBridge = {";
assert.ok(current.includes(marker)&&baseline.includes(marker));
function instrument(code){return code.replace(marker,`
 window.__libraryAppendFixture=()=>{
   tracks=Array.from({length:1000},(_,i)=>({id:"library-ui-"+i,title:"Track "+String(i).padStart(4,"0"),
    artist:"Artist "+(i%29),url:location.origin+"/fixture.mp3",builtin:true,profile}));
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
   const result=await p.evaluate(async()=>{
    window.__libraryAppendFixture();
    const list=document.querySelector("#playlist"),metrics=[];
    const frame=()=>new Promise(r=>requestAnimationFrame(r));
    await frame();
    for(let i=0;i<11;i++){
      const before=[...list.querySelectorAll(".track")],button=list.querySelector(".library-more-row button");
      if(!button)throw Error("missing mobile pagination");
      button.focus({preventScroll:true});
      const t=performance.now();
      button.click();
      const elapsed=performance.now()-t;
      const after=[...list.querySelectorAll(".track")];
      if(after.length!==Math.min(1000,before.length+84))throw Error("bad page size");
      if(before.some((row,j)=>row.querySelector(".track-title")?.textContent!==after[j].querySelector(".track-title")?.textContent))throw Error("reordered existing rows");
      if(after.some(row=>!row.querySelector(".track-title")))throw Error("missing row title");
      await frame();
      metrics.push({total:after.length,created:after.filter((row,j)=>row!==before[j]).length,retained:before.filter((row,j)=>row===after[j]).length,
       handlerMs:Number(elapsed.toFixed(2)),nextFrameMs:Number((performance.now()-t).toFixed(2)),
       focused:document.activeElement?.classList.contains("btn-mini")||document.activeElement?.classList.contains("track")});
    }
    return metrics;
   });
   assert.equal(result.at(-1).total,1000);
   if(variant==="append"){
    assert.ok(result.every(x=>x.created<=84&&x.retained>0&&x.focused),JSON.stringify(result));
    assert.equal(result.reduce((sum,x)=>sum+x.created,0),916);
   }
   all.push({variant,created:result.reduce((sum,x)=>sum+x.created,0),handlerMs:result.reduce((sum,x)=>sum+x.handlerMs,0),
    nextFrameMs:result.map(x=>x.nextFrameMs).sort((a,b)=>a-b)[5],last:result.at(-1)});
  }finally{await c.close();}
 }
 console.log(JSON.stringify(all));
}finally{await browser.close();await new Promise(r=>server.close(r));}
