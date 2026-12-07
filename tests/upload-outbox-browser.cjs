const {chromium}=require("playwright"),assert=require("node:assert/strict"),fs=require("node:fs"),http=require("node:http"),path=require("node:path");
const root=path.resolve(__dirname,"..");
const types={".html":"text/html",".css":"text/css",".js":"application/javascript",".json":"application/json",".mjs":"application/javascript"};
const s=http.createServer((req,res)=>{
 let f=path.resolve(root,"."+new URL(req.url,"http://localhost").pathname);
 if(!f.startsWith(root+path.sep)){res.writeHead(404).end();return;}
 fs.readFile(f,(err,b)=>{if(err)res.writeHead(404).end();else res.writeHead(200,{"content-type":types[path.extname(f)]||"application/octet-stream"}).end(b);});
});
(async()=>{
 await new Promise(r=>s.listen(0,"127.0.0.1",r));
 const port=s.address().port,browser=await chromium.launch({headless:true,...(process.env.MB_TEST_EDGE?{channel:"msedge"}:{})}),context=await browser.newContext({serviceWorkers:"block",viewport:{width:390,height:844},isMobile:true,hasTouch:true});
 try{
   let sends=0;
   await context.route("**/*",route=>{
     const url=new URL(route.request().url()),local=url.port===String(port)&&url.hostname==="127.0.0.1";
     if(local&&url.pathname==="/app.js"){
       const src=fs.readFileSync(path.join(root,"app.js"),"utf8");
       const marker="  const _cloudDefaultService =";
       assert.equal(src.split(marker).length,2);
       const hook=` window.__testOutbox={ready:()=>Boolean(db),seed:async()=>{
          LS.set("mb.chiave","TEST-NOT-A-CREDENTIAL");
          if(!db)throw Error("Database non disponibile");
          const row={id:"u-test-a",profile,title:"Test originale",artist:"",blob:new Blob([new Uint8Array(1024)],{type:"audio/mpeg"})};
          await dbPut(row);_apriCloudSetup();return profile;
        },enqueue:()=>_queuePhoneUploads(profile,[{id:"u-test-a",title:"Test originale"}]),
        rows:()=>_phoneRows(profile),record:()=>dbGet("u-test-a")};
       `;
       return route.fulfill({contentType:"application/javascript",body:src.replace(marker,hook+marker)});
     }
     if(local)return route.continue();
     if(url.hostname==="musicbox-dal-telefono.stefanovillaggio8.workers.dev"&&url.pathname==="/aggiungi"){
       const headers={"access-control-allow-origin":"*","access-control-allow-headers":"*","access-control-allow-methods":"*"};
       if(route.request().method()==="OPTIONS")return route.fulfill({status:204,headers});
       assert(route.request().method()==="POST");
       sends++;
       return route.fulfill({headers,status:sends===1?503:200,json:sends===1?{errore:"Rete simulata"}:{ok:true}});
     }
     return route.fulfill({status:200,json:{items:[],voci:[]}});
   });
   const page=await context.newPage();
   const errors=[];page.on("pageerror",e=>errors.push(e.message));
   const url="http://127.0.0.1:"+port+"/index.html";
   await page.goto(url,{waitUntil:"domcontentloaded"});
   await page.waitForFunction(()=>window.__testOutbox?.ready());
   await page.evaluate(()=>window.__testOutbox.seed());
   assert.equal(await page.locator("#cloudPanel").isVisible(),true);
   assert.equal(await page.evaluate(()=>window.__testOutbox.enqueue()),true);
   await page.waitForFunction(()=>window.__testOutbox.rows()[0]?.attempts===1);
   await page.reload({waitUntil:"domcontentloaded"});
   await page.waitForFunction(()=>window.__testOutbox?.rows()[0]?.state==="accepted",null,{timeout:24000});
   assert.equal(sends,2);
   assert.equal(await page.evaluate(async()=>{const r=await window.__testOutbox.record();return Boolean(r?.condiviso&&r.blob.size===1024);}),true);
   assert.deepEqual(errors,[]);
   console.log("Browser: popup, IndexedDB, errore 503, ricarica, ripresa e originale conservato");
 }finally{await browser.close();s.close();}
})().catch(e=>{console.error(e);s.close();process.exitCode=1;});
