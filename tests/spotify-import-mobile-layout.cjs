"use strict";
// Layout regression through the real + → Playlist Spotify controls; external calls never leave this browser.
const assert=require("node:assert/strict");
const http=require("node:http");
const fs=require("node:fs/promises");
const path=require("node:path");
const {webkit,devices}=require("playwright");
const root=path.resolve(__dirname,"..");
const mime={".html":"text/html",".css":"text/css",".js":"application/javascript",".json":"application/json"};
const playerLink="https://open.spotify.com/playlist/0123456789ABCDEFGHIJKL";
const longName="TitoloDiProvaSenzaSpazi".repeat(7);
const longInfo="RisultatoDettagliatoSenzaSpazi".repeat(7);
const plans=[{id:"layout-fixture",origin:"spotify-embed",title:longName,total:1,received:1,state:"ready"}];
const errors=[];
const server=http.createServer(async(req,res)=>{
  const rel=new URL(req.url,"http://127.0.0.1").pathname;
  const file=path.resolve(root,"."+rel);
  if(!file.startsWith(root+path.sep)){res.writeHead(404).end();return;}
  try{
    const body=await fs.readFile(file);
    res.writeHead(200,{"content-type":mime[path.extname(file)]||"application/octet-stream"});
    res.end(body);
  }catch{res.writeHead(404).end();}
});
function measure(page,scope,selectors){return page.evaluate(({scope,selectors})=>{
  const main=document.querySelector(scope),outer=main.getBoundingClientRect();
  const scale=visualViewport?.scale||1;
  const collapsed=[];
  const models=[];
  for(const name of selectors){
    const el=document.querySelector(name);
    if(!el||!el.getClientRects().length){collapsed.push(name);continue;}
    const r=el.getBoundingClientRect();
    models.push({name,left:Math.round(r.left),right:Math.round(r.right),width:el.clientWidth,scroll:el.scrollWidth,
      bounded:r.left>=outer.left-1&&r.right<=outer.right+1, clipped: el.tagName==="INPUT"?false:el.scrollWidth>el.clientWidth+1});
  }
  return {scale,outer:{left:Math.round(outer.left),right:Math.round(outer.right),width:main.clientWidth,scroll:main.scrollWidth},
    viewport:{width:Math.round(visualViewport?.width||innerWidth),height:Math.round(visualViewport?.height||innerHeight)},
    models,collapsed};
},{scope,selectors});}
(async()=>{
  await new Promise(resolve=>server.listen(0,"127.0.0.1",resolve));
  const origin="http://127.0.0.1:"+server.address().port;
  const browser=await webkit.launch({headless:true});
  try{
    for(const width of [320,390,1366]){
      const isPhone=width<500;
      const height=isPhone?(width===320?568:844):900;
      for(const paired of [true,false]){
        const page=await browser.newPage({
          ...(isPhone?devices["iPhone 13"]:{}),viewport:{width,height},screen:{width,height},
          reducedMotion:"reduce",serviceWorkers:"block"
        });
        page.on("pageerror",error=>errors.push(String(error)));
        await page.addInitScript(paired=>{
          if(paired)localStorage.setItem("mb.pcSync.v1.Ste",JSON.stringify("local-layout-fixture-not-a-real-code"));
        },paired);
        const remoteWrites=[];
        await page.route("**/*",route=>{
          const u=new URL(route.request().url()), method=route.request().method();
          if(u.origin===origin)return route.continue();
          const headers={"access-control-allow-origin":"*","access-control-allow-methods":"GET, POST, OPTIONS","access-control-allow-headers":"content-type, authorization"};
          if(u.hostname==="musicbox-sync.stefanovillaggio8.workers.dev"){
            if(method==="OPTIONS")return route.fulfill({status:204,headers});
            const data=route.request().postDataJSON()||{};
            const base={ok:true,runner:{state:"gaming"},items:[{id:"layout-status",kind:"audio",title:longName,state:"error",error:longInfo}],plans};
            if(data.action==="spotify-preview")return route.fulfill({json:{ok:true,preview:{title:longName,method:"playlist-embed",complete:true,trackCount:1,
              tracks:[{title:longName,artists:[longName]}]}},headers});
            if(data.action==="plan-read")return route.fulfill({json:{ok:true,next:null,tracks:[{title:longName,artists:[longInfo],album:longInfo,
              id:"0123456789ABCDEFGHIJKL",durationMs:120000}],results:[{state:"review",reason:"source",detail:longInfo}]},headers});
            if(!["list","plan-list","push-status","push-config","runner-status","ping","check","diagnose"].includes(data.action))remoteWrites.push(data.action);
            return route.fulfill({json:base,headers});
          }
          if(u.hostname==="open.spotify.com"&&u.pathname==="/oembed")return route.fulfill({json:{provider_name:"Spotify",title:longName},headers});
          return route.abort();
        });
        await page.goto(origin+"/index.html",{waitUntil:"domcontentloaded"});
        await page.locator("#fab").click({timeout:10000});
        await page.locator("#fabSpotify").click({timeout:10000});
        if(!paired){
          await page.locator("#spotifyLinkCampo").fill(playerLink+"?si="+"x".repeat(120),{timeout:10000});
          const before=await measure(page,"#spotifyPanel .import-card",["#spotifyCorpo","#spotifyLinkCampo","#spotifyLinkVai","#spotifyAccedi","#spotifySalta"]);
          console.log(JSON.stringify({width,paired,ui:"legacy",...before}));
          await page.locator("#spotifyLinkVai").click({timeout:10000});
        }else{
          await page.locator("#pcSpotifyLink").fill(playerLink+"?si="+"x".repeat(120),{timeout:10000});
          await page.locator("#pcSpotifyPreview").click({timeout:10000});
        }
        await page.locator("#pcSpotifyPreviewResult strong").waitFor({timeout:12000});
        if(paired){
          await page.locator("#pcSpotifyPlans").getByRole("button",{name:"Apri elenco",exact:true}).click({timeout:12000});
          await page.locator("#pcSpotifyTracks li").waitFor({timeout:10000});
          await page.locator("#pcBatchForm summary").click({timeout:10000});
        }
        const controls=["#cloudPanel .cloud-body","#pcSyncPanel","#pcSpotifyLink","#pcSpotifyPreview","#pcSpotifyPreviewResult",
          "#pcSpotifyPreviewResult strong",...(paired?["#pcSpotifyPlans > li","#pcSpotifyPlans > li > span","#pcSpotifyTracks > ol > li",
            "#pcBatchFile","#pcBatchForm code"]:[])];
        const data=await measure(page,"#cloudPanel .profile-card",controls);
        console.log(JSON.stringify({width,paired,ui:"cloud",...data}));
        assert.deepEqual(remoteWrites,[],"test must not enqueue or modify anything");
        const close=await page.locator("#cloudClose").boundingBox();
        assert.ok(close && close.x>=0 && close.x+close.width<=width+1 && close.y>=0&&close.y+close.height<=height+1,"close button within viewport");
        await page.locator("#cloudClose").click({timeout:10000});
        await page.locator("#cloudPanel").waitFor({state:"hidden",timeout:10000});
        for(const row of data.models.filter(r=>!r.bounded||r.clipped))errors.push(width+"px "+(paired?"paired":"unpaired")+": "+row.name+" leaves the dialog or scrolls horizontally");
        if(data.outer.scroll>data.outer.width+1)errors.push(width+"px: dialog overflows horizontally");
        if(data.collapsed.length)errors.push(width+"px missing "+JSON.stringify(data.collapsed));
        await page.close();
      }
    }
    assert.deepEqual(errors,[]);
  }finally{await browser.close();}
})().catch(err=>{console.error(err);process.exitCode=1;}).finally(()=>server.close());
