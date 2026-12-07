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
   const phases=[];let finishes=0,localCommitUploads=0;
   await context.route("**/*",route=>{
     const url=new URL(route.request().url()),local=url.port===String(port)&&url.hostname==="127.0.0.1";
     if(local&&url.pathname==="/app.js"){
       const src=fs.readFileSync(path.join(root,"app.js"),"utf8");
       const marker="  const _cloudDefaultService =";
       assert.equal(src.split(marker).length,2);
       const hook=` window.__testOutbox={ready:()=>Boolean(db),seed:async()=>{
          LS.set("mb.chiave","TEST-NOT-A-CREDENTIAL");
          if(!db)throw Error("Database non disponibile");
          const row={id:"u-test-a",profile,title:"Test originale",artist:"",blob:new Blob([new Uint8Array(1024*1024+64)],{type:"audio/mpeg"})};
          await dbPut(row);await dbPut({...row,id:"u-test-b"});await dbPut({...row,id:"u-test-c",title:"Commit check",blob:new Blob(["commit probe"],{type:"audio/mpeg"})});_apriCloudSetup();return profile;
        },enqueue:()=>_queuePhoneUploads(profile,[{id:"u-test-a",title:"Test originale"}]),
        rows:()=>_phoneRows(profile),record:()=>dbGet("u-test-a"),enqueueDuplicate:()=>_queuePhoneUploads(profile,[{id:"u-test-b",title:"Test duplicato"}]),
        publishCommitProbe:async(block)=>{window.__testBlockUploadCommit=block;await _pubblicaSulSito(await dbGet("u-test-c"));return (await dbGet("u-test-c")).condiviso===true;}};
       `;
       const commitMarker=/await dbPut\(r\);\s+if\(memo\)/;
       assert.ok(commitMarker.test(src));
       const hooked=src.replace(marker,hook+marker).replace(commitMarker,match=>'if(window.__testBlockUploadCommit)throw Error("IndexedDB fixture abort"); '+match);
       return route.fulfill({contentType:"application/javascript",body:hooked});
     }
     if(local)return route.continue();
     if(url.hostname==="musicbox-dal-telefono.stefanovillaggio8.workers.dev"&&url.pathname==="/aggiungi"){
       const headers={"access-control-allow-origin":"*","access-control-allow-headers":"*","access-control-allow-methods":"*"};
       if(route.request().method()==="OPTIONS")return route.fulfill({status:204,headers});
       assert(route.request().method()==="POST");
       if(url.searchParams.get("name")==="Commit check"){localCommitUploads++;return route.fulfill({headers,status:200,json:{ok:true}});}
       const step=url.searchParams.get("phase");phases.push(step);
       if(step==="stage"){
         assert.equal(JSON.parse(route.request().postData()).encoding,"base64");
         return route.fulfill({headers,status:200,json:{ok:true,ticket:"fixture-ticket",until:Date.now()+60000}});
       }
       assert.equal(step,"finish");
       assert.equal(route.request().postData(),"fixture-ticket");
       finishes++;
       return route.fulfill({headers,status:finishes===1?408:200,json:finishes===1?{errore:"Timeout simulato"}:{ok:true}});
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
   assert.deepEqual(phases,["stage","finish","finish"]);
   assert.equal(await page.evaluate(()=>window.__testOutbox.enqueueDuplicate()),true);
   await page.waitForFunction(()=>window.__testOutbox.rows().some(x=>x.id==="u-test-b"&&x.state==="accepted"&&x.duplicate));
   assert.deepEqual(phases,["stage","finish","finish"]);
   assert.equal(await page.evaluate(async()=>{const r=await window.__testOutbox.record();return Boolean(r?.condiviso&&r.blob.size===1024*1024+64);}),true);
   assert.equal(await page.evaluate(()=>window.__testOutbox.publishCommitProbe(true)),false);
   assert.equal(await page.evaluate(()=>window.__testOutbox.publishCommitProbe(false)),true);
   assert.equal(localCommitUploads,1);
   assert.deepEqual(errors,[]);
   console.log("Browser: preparato una volta, HTTP 408 al completamento, ripreso con lo stesso ticket dopo riavvio; copia identica non reinviata, originale intatto");
 }finally{await browser.close();s.close();}
})().catch(e=>{console.error(e);s.close();process.exitCode=1;});
