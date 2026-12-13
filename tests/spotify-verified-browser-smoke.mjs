import assert from "node:assert/strict";
import {createServer} from "node:http";
import {readFile,mkdtemp,rm} from "node:fs/promises";
import {resolve,join,extname,sep} from "node:path";
import {createRequire} from "node:module";
const {chromium,devices}=createRequire(import.meta.url)("playwright");
import { pathToFileURL } from "node:url";
const { Miniflare } = await import(process.env.MB_MINIFLARE_MODULE
  ? pathToFileURL(process.env.MB_MINIFLARE_MODULE).href : "miniflare");
const root=resolve(process.argv[2]??"."), modulesRoot=join(root,"cloud","musicbox-sync");
const database=await mkdtemp(resolve(process.cwd(),"mb-browser-sqlite-"));
const id="2".repeat(22),link="https://open.spotify.com/playlist/"+id, token="q".repeat(48);
const headers={"access-control-allow-origin":"*","access-control-allow-methods":"POST, OPTIONS","access-control-allow-headers":"content-type, authorization"};
const types={".html":"text/html",".js":"application/javascript",".mjs":"application/javascript",".json":"application/json",".css":"text/css",".svg":"image/svg+xml",".png":"image/png"};
const actions=[],errors=[];
const deny=()=>new Response("Outbound blocked",{status:451});
const mf=new Miniflare({cf:false,port:0,durableObjectsPersist:database,workers:[
  {name:"musicbox-test",modules:true,modulesRoot,scriptPath:join(modulesRoot,"worker-entry.mjs"),
    compatibilityDate:"2026-07-30",durableObjects:{QUEUE:{className:"SyncQueue",useSQLite:true}},
    serviceBindings:{PLAYLIST_METADATA_PROVIDER:{name:"playlist-fixture",entrypoint:"Fixture"}},
    bindings:{PROFILE_TOKENS:JSON.stringify({Ste:token}),PLAYLIST_METADATA_V1:"enabled",PLAYLIST_METADATA_PROFILES:"Ste",
      PLAYLIST_METADATA_SOURCE:"fixture-approved"},outboundService:deny},
  {name:"playlist-fixture",modules:true,compatibilityDate:"2026-07-30",outboundService:deny,script:
    'import {WorkerEntrypoint} from "cloudflare:workers";\n'+
    'export class Fixture extends WorkerEntrypoint{async getVerifiedPlaylist({id,link}){'+
    'return {id,link,kind:"playlist",source:"fixture-approved",complete:true,immutableRevisionProven:true,snapshotId:"fixture-1",'+
    'title:"Lista sintetica Music Box",cover:"https://i.scdn.co/image/QAcover",coverAuthorized:true,total:112,'+
    'tracks:Array.from({length:112},(_,i)=>i===1?{position:2,unavailable:true}:{position:i+1,'+
    'id:"S".repeat(22),title:"Registrazione di prova",artists:["Artista di prova"],album:"Album di prova",durationMs:120042})};}}\n'+
    'export default {fetch(){return new Response("Not public",{status:404});}};'}]});
const server=createServer(async(req,res)=>{
  const rel=new URL(req.url,"http://127.0.0.1").pathname;
  const target=resolve(root,"."+rel);
  if(!target.startsWith(root+sep)){res.writeHead(403).end();return;}
  if(rel==="/stato.json"||rel==="/playlist.json"){res.writeHead(200,{"content-type":"application/json"}).end("{}");return;}
  try{const b=await readFile(target);res.writeHead(200,{"content-type":types[extname(target)]||"application/octet-stream"}).end(b);}
  catch{res.writeHead(404).end();}
});
let browser;
try{
  await new Promise(r=>server.listen(0,"127.0.0.1",r));
  const origin="http://127.0.0.1:"+server.address().port;
  browser=await chromium.launch({...(process.env.CHROMIUM_PATH?{executablePath:process.env.CHROMIUM_PATH}:{})});
  const context=await browser.newContext({...devices["iPhone 13"],serviceWorkers:"block"});
  const page=await context.newPage();
  await page.addInitScript(({token})=>{
    if(!localStorage.getItem("mb.pcSync.v1.Ste"))localStorage.setItem("mb.pcSync.v1.Ste",JSON.stringify(token));
    const set=window.setInterval.bind(window);
    window.setInterval=(cb,ms,...a)=>set(cb,ms===25000?300:ms,...a);
  },{token});
  page.on("pageerror",e=>errors.push(String(e)));
  await page.route("**/*",async route=>{
    const req=route.request(),u=new URL(req.url());
    if(u.origin===origin)return route.continue();
    if(u.hostname==="musicbox-sync.stefanovillaggio8.workers.dev"){
      if(req.method()==="OPTIONS")return route.fulfill({status:204,headers});
      if(req.method()!=="POST")return route.abort();
      const p=req.postDataJSON();
      actions.push(p?.action);
      const r=await mf.dispatchFetch("https://proxy.invalid/v1",{method:"POST",
        headers:{origin:"https://stefanovillaggio8-dot.github.io",authorization:req.headers().authorization??""},
        body:req.postData()});
      return route.fulfill({status:r.status,headers:{...headers,"content-type":"application/json"},body:await r.text()});
    }
    return route.abort();
  });
  const open=async()=>{
    await page.goto(origin+"/index.html",{waitUntil:"domcontentloaded"});
    await page.locator("#fab").click({timeout:15000});
    await page.locator("#fabSpotify").click({timeout:15000});
    await page.locator("#pcSpotifyLink").waitFor({state:"visible"});
  };
  await open();
  await context.grantPermissions(["clipboard-read","clipboard-write"],{origin});
  await page.evaluate(u=>navigator.clipboard.writeText(u),link+"?si=qa");
  await page.locator("#pcSpotifyLink").press("Control+v");
  await page.waitForFunction(()=>/Richiesta salvata/.test(document.querySelector("#pcSpotifyStatus").textContent),{},{timeout:10000});
  await open();
  await page.waitForFunction(()=>/112\/112.*Audio non ancora acquisito/.test(document.querySelector("#pcSpotifyStatus").textContent),{},{timeout:15000});
  await page.locator("#pcSpotifyPlans").getByRole("button",{name:"Apri elenco",exact:true}).click();
  await page.waitForFunction(()=>document.querySelectorAll("#pcSpotifyTracks li").length===6);
  assert.match(await page.locator("#pcSpotifyTracks li").nth(0).innerText(),/serve una fonte audio autorizzata/);
  assert.match(await page.locator("#pcSpotifyTracks li").nth(1).innerText(),/Non disponibile su Spotify/);
  assert.equal(await page.locator("#pcSpotifyPlans img").getAttribute("src"),"https://i.scdn.co/image/QAcover");
  assert.equal(actions.filter(a=>a==="playlist-metadata-request").length,1);
  assert.equal(actions.filter(a=>/^(enqueue|batch-queue|plan-create|plan-write|publish)/.test(a)).length,0);
  assert.deepEqual(errors.filter(x=>/SyntaxError|pcSpotify|pcSync/.test(x)),[]);
  console.log(JSON.stringify({actualAppUI:true,browser:"Chromium, iPhone viewport",pasteWithoutClick:true,simulatedProvider:true,
    metadataRows:112,playbackNotClaimed:true,reloadResumed:true,occurrenceUnavailableVisible:true,productionWrites:0}));
}finally{await browser?.close();await mf.dispose().catch(()=>{});await new Promise(r=>server.close(r));await rm(database,{recursive:true,force:true});}
