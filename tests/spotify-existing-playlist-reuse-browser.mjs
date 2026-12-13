import assert from "node:assert/strict";
import {createServer} from "node:http";
import {readFile} from "node:fs/promises";
import {createRequire} from "node:module";
import {dirname,extname,join,resolve,sep} from "node:path";
import {fileURLToPath} from "node:url";
const {chromium}=createRequire(import.meta.url)("playwright");
const root=resolve(dirname(fileURLToPath(import.meta.url)),"..");
const primary="1YegteVYwNgUU3s702praI",second="2eTGVZQNS8JTFJbJBeuicV";
const audioRoot=process.env.MB_TEST_AUDIO_DIR;
assert.ok(audioRoot,"Set MB_TEST_AUDIO_DIR to the verified CC BY MP3 directory; do not generate or download audio in this smoke.");
const audioFiles=new Map([
  ["track-1409.mp3",await readFile(join(audioRoot,"kontext-licensed.mp3"))],
  ["track-1410.mp3",await readFile(join(audioRoot,"morning-blue-licensed.mp3"))]
]);
const name="Ascolti <Live> & versioni",id="a".repeat(40);
const plan={id,title:name,link:"https://open.spotify.com/playlist/"+"A".repeat(22),state:"ready",received:3,total:3,created:1,origin:"spotify-embed"};
const rows=[{position:1,id:primary},{position:2,id:primary},{position:3,id:second}];
const mime={".html":"text/html",".css":"text/css",".js":"application/javascript",".mjs":"application/javascript",".json":"application/json"};
const headers={"access-control-allow-origin":"*","access-control-allow-methods":"GET,HEAD,POST,OPTIONS","access-control-allow-headers":"content-type, authorization"};
const server=createServer(async(req,res)=>{
  const rel=new URL(req.url,"http://127.0.0.1").pathname;
  const target=resolve(root,"."+rel);
  if(!target.startsWith(root+sep)){res.writeHead(403).end();return;}
  if(rel==="/stato.json"||rel==="/playlist.json"){res.writeHead(200,{"content-type":"application/json"}).end("{}");return;}
  try{const b=await readFile(target);res.writeHead(200,{"content-type":mime[extname(target)]||"application/octet-stream"}).end(b);}
  catch{res.writeHead(404).end();}
});
await new Promise(r=>server.listen(0,"127.0.0.1",r));
const origin="http://127.0.0.1:"+server.address().port;
const requests=[],audioReads=[];
let browser;
try{
  browser=await chromium.launch({...(process.env.CHROMIUM_PATH?{executablePath:process.env.CHROMIUM_PATH}:{}),args:["--autoplay-policy=no-user-gesture-required"]});
  const page=await browser.newPage({serviceWorkers:"block",viewport:{width:414,height:860}});
  await page.addInitScript(()=>{
    if(!localStorage.getItem("mb.pcSync.v1.Ste"))localStorage.setItem("mb.pcSync.v1.Ste",JSON.stringify("paired-test-value-not-a-secret"));
    const native=HTMLMediaElement.prototype.play;
    HTMLMediaElement.prototype.play=function(...args){window._mbSmokeAudio=this;return native.apply(this,args);};
  });
  await page.route("**/*",route=>{
    const req=route.request(),u=new URL(req.url()), method=req.method();
    const f=u.pathname.split("/").pop();
    if(audioFiles.has(f)&&(method==="GET"||method==="HEAD")){
      const body=audioFiles.get(f);audioReads.push([f,method]);
      return route.fulfill({status:200,headers:{...headers,"content-type":"audio/mpeg","content-length":String(body.length)},body:method==="HEAD"?undefined:body});
    }
    if(u.origin===origin)return route.continue();
    if(u.hostname==="musicbox-sync.stefanovillaggio8.workers.dev"){
      if(method==="OPTIONS")return route.fulfill({status:204,headers});
      if(method!=="POST")return route.abort();
      const p=req.postDataJSON();requests.push(p.action);
      if(p.action==="plan-read")return route.fulfill({json:{ok:true,plan,tracks:rows,next:null},headers});
      return route.fulfill({json:{ok:true,items:[],runner:"offline",plans:[plan]},headers});
    }
    return route.abort();
  });
  async function open(){
    await page.goto(origin+"/index.html",{waitUntil:"domcontentloaded"});
    await page.locator("#fab").click({timeout:15000});
    await page.locator("#fabSpotify").click({timeout:15000});
  }
  await open();
  const build=page.locator("#pcSpotifyPlans").getByRole("button",{name:"Crea da brani già in libreria",exact:true});
  await build.click();
  await page.waitForFunction(()=>document.querySelector("#pcSpotifyStatus").textContent.includes("3/3 voci"),{},{timeout:13000});
  const persisted=()=>page.evaluate(p=>JSON.parse(localStorage.getItem("mb.state")||"{}").Ste.playlists.filter(x=>x.id==="pl-pc2-reuse-"+p),id);
  assert.deepEqual((await persisted()).map(x=>[x.name,x.tracks]),[[name,["b-track-1409","b-track-1409","b-track-1410"]]]);
  const initiallyRead=requests.filter(x=>x==="plan-read").length;
  await open();
  await build.click();
  await page.waitForFunction(()=>document.querySelector("#pcSpotifyStatus").textContent.includes("già presente"));
  assert.equal((await persisted()).length,1);
  assert.equal(requests.filter(x=>x==="plan-read").length,initiallyRead);
  assert.deepEqual(audioReads.filter(x=>x[1]==="HEAD").map(x=>x[0]).sort(),["track-1409.mp3","track-1410.mp3"]);
  await page.locator("#cloudClose").click();
  await page.locator("#plLingScroll").getByRole("button",{name:name+" · 3",exact:true}).click();
  assert.equal(await page.locator("#plDoveSono b").textContent({timeout:5000}),name);
  await page.locator("#btnNuovaPlLing").click();
  await page.locator("#playlistLista li").filter({hasText:name}).getByRole("button",{name:"Ascolta",exact:true}).click();
  await page.waitForFunction(()=>window._mbSmokeAudio?.currentTime>0.2 && /track-1409/.test(window._mbSmokeAudio.currentSrc));
  await page.locator("#btnNext").click();
  await page.waitForFunction(()=>window._mbSmokeAudio?.currentTime>0.2 && /track-1409/.test(window._mbSmokeAudio.currentSrc));
  await page.locator("#btnNext").click();
  await page.waitForFunction(()=>window._mbSmokeAudio?.currentTime>0.2 && /track-1410/.test(window._mbSmokeAudio.currentSrc),{},{timeout:13000});
  assert.equal(requests.some(a=>/^(enqueue|batch-queue|plan-create|plan-write|publish)/.test(a)),false);
  console.log(JSON.stringify({actualApp:true,savedPlanFixture:true,exactCatalogIds:true,localPlaylistCreated:true,positions:3,
    realLicensedMp3Playback:true,intentionalDuplicateThenNext:true,reloadAndNoDuplicatePlaylist:true,productionWrites:0}));
}finally{await browser?.close();await new Promise(r=>server.close(r));}
