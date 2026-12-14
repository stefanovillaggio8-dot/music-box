import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {createServer} from "node:http";
import {readFile} from "node:fs/promises";
import {extname,join,resolve,sep} from "node:path";
import {createRequire} from "node:module";
const {chromium,devices}=createRequire(import.meta.url)("playwright");
const root=resolve(process.argv[2]??"."), audioRoot=process.env.MB_TEST_AUDIO_DIR;
assert.ok(audioRoot,"Use the two previously verified public creator-licensed MP3s in MB_TEST_AUDIO_DIR.");
const planId="b".repeat(40),spotifyId="Y".repeat(22),link="https://open.spotify.com/playlist/"+spotifyId,revision="d".repeat(64);
const title="Fixture import Windows 112",localId="pl-pc2-verified-windows-"+planId;
const a="b-track-1409",b="b-track-1410", cover="https://i.scdn.co/image/FictionalPlaylistCover";
const tracks={};
for(const [n,hex] of [[1409,"999145415d41fe4a50a9c0a8f9a8af442f06b1e0c3a30b08fc15bea9295cfe26"],
                     [1410,"b8a13bba740f606cf237540a91ec5802e8ca50ad5201da57672d48d050e0b0ce"]]){
  const bytes=await readFile(join(audioRoot,"track-"+n+".mp3"));
  assert.equal(createHash("sha256").update(bytes).digest("hex"),hex);
  tracks["track-"+n+".mp3"]=bytes;
}
const mime={".html":"text/html",".css":"text/css",".js":"application/javascript",".json":"application/json",".png":"image/png",
  ".webp":"image/webp",".svg":"image/svg+xml",".mjs":"application/javascript"};
const server=createServer(async(req,res)=>{
  const path=new URL(req.url,"http://127.0.0.1").pathname,target=resolve(root,"."+path);
  if(!target.startsWith(root+sep)){res.writeHead(403).end();return;}
  if(path==="/playlist.json"||path==="/stato.json"){res.writeHead(200,{"content-type":"application/json"}).end("{}");return;}
  try{const content=await readFile(target);res.writeHead(200,{"content-type":mime[extname(target)]||"application/octet-stream"}).end(content);}
  catch{res.writeHead(404).end();}
});
await new Promise(r=>server.listen(0,"127.0.0.1",r));
const origin="http://127.0.0.1:"+server.address().port;
const pureApp=await readFile(join(root,"app.js"));
const cors={"access-control-allow-origin":"*","access-control-allow-methods":"POST, OPTIONS",
  "access-control-allow-headers":"authorization, content-type"};
const token="fixture-local-client-only", audioReads=[],requests=[],errors=[],unexpected=[];
let phase="hidden",browser;
const plan=()=>({id:planId,state:"ready",origin:"spotify-verified",verifiedWindowsBatch:true,verifiedRevision:revision,
  created:1700000,title,total:112,received:112,published:phase==="ready"?112:111,review:phase==="ready"?0:1,follow:true,coverAuthorized:true,cover,link});
const outcomes=page=>{
  const first=page*72,end=Math.min(112,first+72);
  return Array.from({length:end-first},(_,i)=>{
    const position=first+i+1;
    return position===56&&phase!=="ready"?{position,state:"review",detail:"Nessuna fonte autorizzata"}:
      {position,state:"published",audioVerified:true,trackId:position===112?b:a};
  });
};
const view=async(mobile,device)=>{
  const context=await browser.newContext({...mobile?devices["iPhone 13"]:null,serviceWorkers:"block"});
  const page=await context.newPage();
  page.on("pageerror",e=>errors.push(String(e)));
  await page.addInitScript(({token})=>{
    if(!localStorage.getItem("mb.pcSync.v1.Ste"))localStorage.setItem("mb.pcSync.v1.Ste",JSON.stringify(token));
    const native=HTMLMediaElement.prototype.play;
    HTMLMediaElement.prototype.play=function(...args){window._mbAudioProof=this;return native.apply(this,args);};
    const set=window.setInterval.bind(window);
    window.setInterval=(cb,ms,...a)=>set(cb,ms===25000?300:ms,...a);
  },{token});
  await page.route("**/*",route=>{
    const req=route.request(),u=new URL(req.url()),method=req.method();
    if(u.hostname==="musicbox-sync.stefanovillaggio8.workers.dev"){
      if(method==="OPTIONS")return route.fulfill({status:204,headers:cors});
      if(method!=="POST")return route.abort();
      const p=req.postDataJSON();requests.push({device,...p});
      assert.equal(req.headers().authorization,"Bearer "+token);
      if(p.action==="recap-rhythm-v1"||p.action==="recap-events-v1")return route.fulfill({json:{ok:true},headers:cors});
      assert.equal(p.profile,"Ste");
      let data={ok:true,plans:phase==="hidden"?[]:[plan()],items:[],runner:"online"};
      if(p.action==="spotify-preview"){assert.equal(p.link,link);assert.equal(device,"mobile");
        data={ok:true,preview:{title,complete:false,tracks:[],method:"fixture",playlistMetadataAuto:true,verifiedWindowsBatch:true}};}
      else if(p.action==="playlist-metadata-request"){assert.equal(p.rights,true);assert.equal(p.link,link);
        phase="missing";
        data={ok:true,job:{id:spotifyId,state:"ready",planId,total:112,received:112,metadataOnly:true,audioPublished:false}};
      }else if(p.action==="plan-results"){
        assert.equal(p.id,planId);
        const out=outcomes(p.page);
        data={ok:true,verifiedRevision:revision,total:112,next:p.page===0?1:null,outcomes:out,
          rows:out.filter(r=>r.state==="published").map(({position,trackId})=>({position,trackId}))};
      }else if(p.action==="push-status"){data={ok:true,enabled:false};}
      else if(!["list","plan-list"].includes(p.action)){unexpected.push(p.action);return route.abort();}
      return route.fulfill({json:data,headers:cors});
    }
    const ext=u.pathname.split("/").pop();
    if(u.hostname==="raw.githubusercontent.com"&&u.pathname.endsWith("/music-box/main/app.js"))
      return route.fulfill({body:pureApp,contentType:"application/javascript",headers:cors});
    if((u.origin===origin&&u.pathname==="/songs/"+ext||u.hostname==="raw.githubusercontent.com"&&u.pathname.includes("/music-box-brani/main/songs/"))&&Object.hasOwn(tracks,ext)){
      const buffer=tracks[ext];audioReads.push({device,file:ext,method});
      const headers={...cors,"content-type":"audio/mpeg","content-length":String(buffer.length),"accept-ranges":"bytes"};
      const range=/^bytes=(\d+)-(\d*)$/.exec(req.headers().range||"");
      if(method==="HEAD")return route.fulfill({status:200,headers});
      if(range){const from=Number(range[1]),end=Math.min(range[2]?Number(range[2]):buffer.length-1,buffer.length-1);
        assert.ok(from<=end);
        return route.fulfill({status:206,headers:{...headers,"content-range":"bytes "+from+"-"+end+"/"+buffer.length,
          "content-length":String(end-from+1)},body:buffer.subarray(from,end+1)});}
      return route.fulfill({status:200,headers,body:buffer});
    }
    if(u.href===cover)return route.fulfill({status:204,headers:cors});
    if(u.origin===origin)return route.continue();
    return route.abort();
  });
  const open=async()=>{
    await page.goto(origin+"/index.html",{waitUntil:"domcontentloaded"});
    await page.locator("#fab").click({timeout:15000});
    await page.locator("#fabSpotify").click({timeout:15000});
    await page.locator("#pcSpotifyLink").waitFor({state:"visible"});
  };
  return {page,context,open,playlists:()=>page.evaluate(id=>(JSON.parse(localStorage.getItem("mb.state")||"{}").Ste?.playlists||[]).filter(p=>p.id===id),localId)};
};
try{
  browser=await chromium.launch({...(process.env.CHROMIUM_PATH?{executablePath:process.env.CHROMIUM_PATH}:{}),
    args:["--no-sandbox","--autoplay-policy=no-user-gesture-required"]});
  const phone=await view(true,"mobile");await phone.open();
  await phone.context.grantPermissions(["clipboard-read","clipboard-write"],{origin});
  await phone.page.evaluate(value=>navigator.clipboard.writeText(value),link+"?si=fictional");
  await phone.page.locator("#pcSpotifyLink").press("Control+v");
  const check=phone.page.getByRole("button",{name:"Verifica sincronizzazione",exact:true});
  await check.click({timeout:15000});
  await phone.page.waitForFunction(()=>document.querySelector("#pcBatchStatus").textContent.includes("Voce 56: Nessuna fonte autorizzata"),{},{timeout:10000});
  assert.equal((await phone.playlists()).length,0);
  phase="ready";
  await check.click();
  await phone.page.waitForFunction(id=>(JSON.parse(localStorage.getItem("mb.state")||"{}").Ste?.playlists||[]).some(p=>p.id===id),localId,{timeout:15000});
  const desktop=await view(false,"desktop");await desktop.open();
  await desktop.page.evaluate(()=>window.dispatchEvent(new Event("online")));
  await desktop.page.waitForFunction(id=>(JSON.parse(localStorage.getItem("mb.state")||"{}").Ste?.playlists||[]).some(p=>p.id===id),localId,{timeout:15000});
  const expected=[...Array(111).fill(a),b];
  for(const client of [phone,desktop]){
    const [persisted]=await client.playlists();
    assert.deepEqual(persisted.tracks,expected);assert.equal(persisted.pcVerifiedCover,cover);assert.equal(persisted.name,title);
  }
  await phone.page.locator("#cloudClose").click();
  await phone.page.locator("#plLingScroll").getByRole("button",{name:title+" · 112",exact:true}).click();
  await phone.page.locator("#btnNuovaPlLing").click();
  await phone.page.locator("#playlistLista li").filter({hasText:title}).getByRole("button",{name:"Ascolta",exact:true}).click();
  await phone.page.waitForFunction(()=>window._mbAudioProof?.currentTime>0.2 && /track-1409/.test(window._mbAudioProof.currentSrc),{},{timeout:12000});
  assert.deepEqual(unexpected,[]);
  assert.equal(requests.filter(r=>r.action==="playlist-metadata-request").length,1);
  assert.ok(audioReads.some(r=>r.file==="track-1409.mp3"&&r.method==="GET"));
  assert.ok(audioReads.some(r=>r.file==="track-1410.mp3"&&r.method==="HEAD"));
  console.log(JSON.stringify({actualApp:true,simulatedQueue:true,realLicensedMp3Playback:true,pairedBrowserContexts:2,
    physicalIphone:false,positions:112,persistentRepeatPositions:111,blockedPartialCreation:true,authorizedCover:true,
    trustedClipboardPaste:true,productionWrites:0,spotifyCalls:0,knownPageErrors:errors.length}));
}finally{await browser?.close();await new Promise(r=>server.close(r));}
