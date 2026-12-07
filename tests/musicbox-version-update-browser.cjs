const fs=require("node:fs"),path=require("node:path"),http=require("node:http");
const assert=require("node:assert/strict");
const {execFileSync}=require("node:child_process");
const {chromium,webkit}=require("playwright");
const root=path.resolve(__dirname,"..");
const oldCommit=process.env.MB_UPDATE_OLD || "39ec18cb968fe30461b84dd45cadbc6a7055ccc3";
const oldFiles=new Map(["app.js","index.html","sw.js","versione.json"].map(f=>[f,execFileSync("git",["show",oldCommit+":"+f],{cwd:root,maxBuffer:12e6})]));
const current=JSON.parse(fs.readFileSync(path.join(root,"versione.json"),"utf8")).versione;
const mime={".html":"text/html",".js":"application/javascript",".json":"application/json",".css":"text/css",".mjs":"application/javascript"};
let isNew=false, forceCount=0;
const server=http.createServer((req,res)=>{
 const u=new URL(req.url,"http://127.0.0.1"),f=u.pathname==="/"?"index.html":u.pathname.replace(/^\//,"");
 const abs=path.resolve(root,f);if(!abs.startsWith(root+path.sep)){res.writeHead(404).end();return;}
 if(u.searchParams.has("forza"))forceCount++;
 const old=!isNew?oldFiles.get(f):null;
 const headers={"content-type":mime[path.extname(f)]||"application/octet-stream"};
 if(old){res.writeHead(200,headers).end(old);return;}
 fs.readFile(abs,(e,b)=>{if(e){res.writeHead(404).end();return;}res.writeHead(200,headers).end(b);});
});
(async()=>{
 await new Promise(resolve=>server.listen(0,"127.0.0.1",resolve));
 const origin="http://127.0.0.1:"+server.address().port;
 const engine=process.env.MB_TEST_WEBKIT?webkit:chromium;
 const browser=await engine.launch({headless:true,...(process.env.MB_TEST_EDGE?{channel:"msedge"}:{})});
 try{
  const c=await browser.newContext({viewport:{width:390,height:844},isMobile:true,hasTouch:true});
  await c.route("**/*",route=>new URL(route.request().url()).origin===origin?route.continue():route.abort());
  const page=await c.newPage();
  await page.goto(origin+"/",{waitUntil:"domcontentloaded"});
  await page.waitForFunction(()=>navigator.serviceWorker.controller&&document.querySelector("#appVer")?.textContent==="v6.793");
  await page.evaluate(async()=>{
    localStorage.setItem("mb-test-retained","playlist-check");
    const cache=await caches.open("spotifynonavraiimieisoldi-brani-Ste");
    await cache.put("/__musicbox_fixture__.mp3",new Response("sample audio marker",{headers:{"content-type":"audio/mpeg"}}));
  });
  isNew=true;
  const banner=page.getByRole("link",{name:"Aggiorna ora",exact:true});
  await banner.waitFor({timeout:15000});
  await banner.click();
  await page.waitForFunction(v=>document.querySelector("#appVer")?.textContent==="v"+v,current);
  assert.ok(forceCount>=1);
  assert.equal(await page.locator("#avviso-vecchio-app").count(),0);
  assert.deepEqual(await page.evaluate(async()=>{
    const audio=await (await caches.open("spotifynonavraiimieisoldi-brani-Ste")).match("/__musicbox_fixture__.mp3");
    return [localStorage.getItem("mb-test-retained"),await audio?.text()];
  }),["playlist-check","sample audio marker"]);
  console.log("Update button replaced the old installed shell and preserved local state and downloaded audio.");
 }finally{await browser.close();}
})().catch(err=>{console.error(err);process.exitCode=1;}).finally(()=>server.close());
