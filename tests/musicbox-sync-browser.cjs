
"use strict";
// Browser smoke with a local app and explicit API fixtures. No production writes or push delivery.
const assert=require("node:assert/strict");
const http=require("node:http"),fs=require("node:fs"),path=require("node:path");
const {chromium}=require("playwright");
const root=path.resolve(__dirname,"..");
const types={".html":"text/html",".js":"application/javascript",".mjs":"application/javascript",
  ".json":"application/json",".css":"text/css",".svg":"image/svg+xml",".png":"image/png"};
(async()=>{
  const server=http.createServer((req,res)=>{
    const rel=new URL(req.url,"http://127.0.0.1").pathname;
    const target=path.resolve(root,"."+rel);
    if(!target.startsWith(root+path.sep)){res.writeHead(403);res.end();return;}
    fs.readFile(target,(err,body)=>{
      if(err){res.writeHead(404);res.end();return;}
      res.writeHead(200,{"content-type":types[path.extname(target)]||"application/octet-stream"});
      res.end(body);
    });
  });
  await new Promise(resolve=>server.listen(0,"127.0.0.1",resolve));
  let browser;
  try{
    browser=await chromium.launch({headless:true,...(process.env.MB_TEST_EDGE?{channel:"msedge"}:{})});
    const origin="http://127.0.0.1:"+server.address().port;
    const page=await browser.newPage({viewport:{width:390,height:844},serviceWorkers:"block"});
    await page.addInitScript(()=>{
      const actualSetInterval=window.setInterval.bind(window),actualNow=Date.now.bind(Date);
      let clockOffset=0,followTick;
      Date.now=()=>actualNow()+clockOffset;
      window.setInterval=(cb,ms,...args)=>ms===65000?(followTick=()=>cb(...args),0):actualSetInterval(cb,ms,...args);
      window.advancePlaylistPoll=ms=>{clockOffset+=ms;return followTick();};
      Object.defineProperty(navigator,"standalone",{value:true,configurable:true});
      Object.defineProperty(navigator,"userAgent",{value:"iPhone (Music Box test)",configurable:true});
    });
    const errors=[];
    page.on("pageerror",error=>errors.push(String(error)));
    const fixture={provider_name:"Spotify",title:"Playlist di prova"};
    let runner="busy",queueStatus=200,phase="conversion",reads=0,legacyWorker=false,idleJobs=false,planTitle="Piano iniziale";
    const snapshotCalls=[];
    const plans=()=>[{id:"fixture",origin:"manual",title:planTitle,total:1,received:1,state:"ready"}];
    const jobs=()=>idleJobs?[]:[
      {id:"q1",kind:"audio",title:"Brano in coda",state:"queued"},
      {id:"x2",kind:"audio",title:"Brano dall’iPhone",state:"active",phase},
      {id:"f4",kind:"audio",title:"Brano già inviato",state:"completed"}
    ];
    await page.route("**/*",route=>{
      const url=new URL(route.request().url());
      if(url.origin===origin)return route.continue();
      if(url.hostname==="musicbox-sync.stefanovillaggio8.workers.dev"){
        const body=route.request().postDataJSON(),headers={"access-control-allow-origin":"*"};
        if(body.action==="list"){
          reads++;
          snapshotCalls.push(body.includePlans===true?"combined":"queue");
          if(queueStatus!==200)return route.fulfill({status:queueStatus,json:{error:"unavailable"},headers});
          return route.fulfill({json:{ok:true,runner,items:jobs(),...(body.includePlans===true&&!legacyWorker?{plans:plans()}:{})},headers});
        }
        if(body.action==="plan-list")snapshotCalls.push("plans");
        return route.fulfill({json:{ok:true,plans:plans()},headers});
      }
      if(url.hostname==="musicbox-dal-telefono.stefanovillaggio8.workers.dev"&&url.pathname==="/health"){
        return route.fulfill({json:{ok:true},headers:{"access-control-allow-origin":"*"}});
      }
      if(url.origin==="https://open.spotify.com"&&url.pathname==="/oembed"){
        assert.equal(route.request().headers().cookie,undefined);
        return route.fulfill({json:fixture,headers:{"access-control-allow-origin":"*"}});
      }
      return route.abort();
    });
    await page.goto(origin+"/index.html",{waitUntil:"domcontentloaded"});
    await page.locator("#fab").click();
    await page.locator("#fabCloud").click();
    await page.locator("#pcSyncPanel > summary").click();
    await page.locator("#pcSpotifyLink").fill("https://open.spotify.com/playlist/2HFZ1BfFTMvJKMk4rjxEI7");
    await page.locator("#pcSpotifyPreview").click();
    await page.locator("#pcSpotifyPreviewResult button").click();
    assert.equal(await page.locator("#pcExportHelp").getAttribute("open"),"");
    assert.match(await page.locator("#pcExportHelp").innerText(),/Playlist1\.json/);
    assert.match(await page.locator("#pcExportGate").innerText(),/codice Music Box/);
    assert.match(await page.locator("#pcSpotifyStatus").innerText(),/non l['’]elenco/);
    await page.locator("#syncHistory > summary").click();
    await page.waitForFunction(()=>!/Controllo disponibilità/.test(document.querySelector("#syncPushStatus").textContent));
    assert.equal(await page.locator("#syncPushEnable").isVisible(),true);
    assert.equal(await page.locator("#syncPushEnable").isDisabled(),true);
    assert.match(await page.locator("#syncPushStatus").innerText(),/Collega.*codice Music Box/);
    await page.locator("#syncPushPair").click();
    assert.equal(await page.locator("#pcSyncPanel").getAttribute("open"),"");
    assert.equal(await page.evaluate(()=>document.activeElement?.id),"pcSyncToken");
    await page.locator("#pcSyncToken").fill("paired-test-code-not-live");
    await page.locator("#pcSyncConnect").click();
    await page.waitForFunction(()=>document.querySelector("#pcSyncState").dataset.runner==="busy");
    assert.match(await page.locator("#pcSyncJobs").innerText(),/Conversione MP3/);
    assert.match(await page.locator("#pcSyncJobs").innerText(),/Accettato per pubblicazione/);
    assert.match(await page.locator("#pcSyncHint").innerText(),/Non sono disponibili velocità o tempi stimati/);
    assert.equal(await page.locator("#pcMetricQueued").textContent(),"1");
    assert.equal(await page.locator("#pcMetricActive").textContent(),"1");
    const btn=page.getByRole("button",{name:"Pausa Brano in coda"});
    await btn.focus();
    await btn.evaluate(el=>el.dataset.keepNode="true");
    const beforeReads=reads;
    snapshotCalls.length=0;
    await Promise.all([
      page.waitForResponse(r=>r.request().method()==="POST"&&r.request().postDataJSON()?.action==="list"),
      page.evaluate(()=>{window.dispatchEvent(new Event("online"));document.dispatchEvent(new Event("visibilitychange"));})
    ]);
    assert.equal(reads,beforeReads+1,"The same refresh must not send overlapping list requests");
    assert.deepEqual(snapshotCalls,["combined"],"Reconnect and visibility with the panel open must fetch queue + plans together");
    assert.equal(await btn.getAttribute("data-keep-node"),"true");
    assert.equal(await btn.evaluate(el=>el===document.activeElement),true);
    runner="offline";
    snapshotCalls.length=0;planTitle="Piano combinato";
    await page.locator("#pcSyncReload").click();
    await page.waitForFunction(()=>document.querySelector("#pcSpotifyPlans").textContent.includes("Piano combinato"));
    assert.deepEqual(snapshotCalls,["combined"]);
    legacyWorker=true;snapshotCalls.length=0;planTitle="Piano dal Worker precedente";
    await page.locator("#pcSyncReload").click();
    await page.waitForFunction(()=>document.querySelector("#pcSpotifyPlans").textContent.includes("Piano dal Worker precedente"));
    assert.deepEqual(snapshotCalls,["combined","plans"]);
    legacyWorker=false;
    await page.waitForFunction(()=>document.querySelector("#pcSyncState").dataset.runner==="offline");
    assert.match(await page.locator("#pcSyncHint").innerText(),/Non sappiamo se il PC è spento/);
    assert.equal(await page.locator("#pcSyncMetrics").isVisible(),true);
    await page.locator("#pcSyncCheck").click();
    await page.waitForFunction(()=>document.querySelector("#pcSyncCheckResult").textContent.includes("nessun invio di prova"));
    assert.match(await page.locator("#pcSyncCheckResult").innerText(),/nessun invio di prova effettuato/);
    queueStatus=429;
    await page.locator('#pcSyncCheck').click();
    await page.waitForFunction(()=>document.querySelector('#pcSyncCheckResult').textContent.includes('limitando le richieste'));
    assert.match(await page.locator('#pcSyncCheckResult').innerText(),/download restano disponibili/);
    queueStatus=503;
    await page.locator("#pcSyncReload").click();
    await page.waitForFunction(()=>document.querySelector("#pcSyncState").dataset.runner==="unavailable");
    assert.equal(await page.locator("#pcSyncMetrics").isVisible(),false);
    assert.equal(await page.locator("#pcSyncJobs > li").count(),0);
    queueStatus=200;runner="gaming";phase="publish";
    await page.evaluate(()=>window.dispatchEvent(new Event("online")));
    await page.waitForFunction(()=>document.querySelector("#pcSyncState").dataset.runner==="gaming");
    assert.match(await page.locator("#pcSyncJobs").innerText(),/Ultima fase: Pubblicazione/);
    await page.setViewportSize({width:320,height:680});
    await page.waitForFunction(()=>document.querySelector("#pcSyncJobs").clientWidth>0);
    assert.equal(await page.locator("#pcSyncJobs").evaluate(el=>el.scrollWidth<=el.clientWidth),true);
    await page.evaluate(()=>window.dispatchEvent(new Event("offline")));
    await page.waitForFunction(()=>document.querySelector("#pcSyncState").dataset.runner==="unavailable");
    assert.match(await page.locator("#pcSyncHint").innerText(),/Sei offline/);
    assert(!errors.some(x=>/SyntaxError|syncPush|pcExport|pcSync/.test(x)),errors.join("\n"));
    // Same visible, untouched page and six 65s ticks; count actual intercepted POST requests.
    // Use a terminal queue and no followed playlists so the fast cadence is unnecessary.
    idleJobs=true;snapshotCalls.length=0;
    await Promise.all([
      page.waitForResponse(r=>r.request().method()==="POST"&&r.request().postDataJSON()?.action==="list"),
      page.evaluate(()=>{document.querySelector("#pcSyncPanel").open=false;window.dispatchEvent(new Event("online"));})
    ]);
    await page.waitForTimeout(120); // Let the initial wake consume the captured response.
    for(let i=0;i<6;i++){await page.evaluate(()=>window.advancePlaylistPoll(65000));await page.waitForTimeout(120);}
    assert.deepEqual(snapshotCalls,Array(process.env.MB_EXPECT_BASELINE?7:3).fill("combined"));
    console.log("Idle foreground POST count over 6m30s: "+snapshotCalls.length);
    console.log("Headless mobile-layout smoke passed: Spotify no-login preview, open file guide and safe defaults for push, truthful queue and diagnostics, offline recovery, stable focus and 1 vs 2 authenticated read paths.");
  }finally{if(browser)await browser.close();await new Promise(resolve=>server.close(resolve));}
})().catch(error=>{console.error(error);process.exitCode=1;});
