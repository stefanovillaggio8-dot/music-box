import assert from "node:assert/strict";
import {createServer} from "node:http";
import {mkdtemp,readFile,readdir,rm} from "node:fs/promises";
import {tmpdir} from "node:os";
import {createRequire} from "node:module";
import {dirname,extname,join,resolve,sep} from "node:path";
import {fileURLToPath} from "node:url";
import worker,{SyncQueue} from "../cloud/musicbox-sync/worker.mjs";
const {chromium}=createRequire(import.meta.url)("playwright");
const root=resolve(dirname(fileURLToPath(import.meta.url)),".."),key="s".repeat(48),otherKey="d".repeat(48);
const audioRoot=process.env.MB_TEST_AUDIO_DIR;
assert.ok(audioRoot,"Use the two previously verified CC BY recordings in MB_TEST_AUDIO_DIR.");
const audioFiles=new Map([
  ["track-1409.mp3",await readFile(join(audioRoot,"kontext-licensed.mp3"))],
  ["track-1410.mp3",await readFile(join(audioRoot,"morning-blue-licensed.mp3"))]
]);
const name="Ascolti <Live> & versioni",id="a".repeat(40),localId="pl-pc2-reuse-"+id;
const link="https://open.spotify.com/playlist/"+"A".repeat(22);
const first={id:"1YegteVYwNgUU3s702praI",title:"June 2023 - Instrumental",artists:["Kontext"],durationMs:112000};
const next={id:"2eTGVZQNS8JTFJbJBeuicV",title:"Morning Blue",artists:["Josh Woodward"],durationMs:246867};
const requestOrigin="https://stefanovillaggio8-dot.github.io";
const editSmoke=process.env.MB_PRIVATE_EDITS_SMOKE==="1";
const env={PROFILE_TOKENS:JSON.stringify({Ste:key,Diego:otherKey}),PRIVATE_PLAYLIST_REUSE_V1:"enabled",
  PRIVATE_PLAYLIST_REUSE_EDITS_V1:editSmoke?"enabled":"disabled"};
const instances=new Map();
env.QUEUE={idFromName:name=>name,get(name){
  if(!instances.has(name)){
    const map=new Map();let queue=Promise.resolve();
    const doInstance=new SyncQueue({id:{name},storage:{transaction(work){
      const run=queue.then(()=>work({get:async k=>structuredClone(map.get(k)),
        put:async(k,v)=>map.set(k,structuredClone(v)),delete:async k=>map.delete(k)}));
      queue=run.catch(()=>{});return run;
    }}},env);
    instances.set(name,{fetch:(url,init)=>doInstance.fetch(new Request(url,init))});
  }
  return instances.get(name);
}};
const initialDirectory=process.cwd();
const sandbox=process.env.MB_MINIFLARE_DIR?await mkdtemp(join(tmpdir(),"mb-reuse-workerd-")):null;
if(sandbox)process.chdir(sandbox);
const miniflare=sandbox?createRequire(import.meta.url)(process.env.MB_MINIFLARE_DIR):null;
const workerdRoot=join(root,"cloud","musicbox-sync");
const modules=miniflare?["worker-entry.mjs",...(await readdir(workerdRoot))
  .filter(n=>n.endsWith(".mjs")&&n!=="worker-entry.mjs")]:[];
const runtimeOptions=()=>miniflare.convertV4MiniflareOptions({
  rootPath:sandbox,modules:modules.map(n=>({type:"ESModule",path:join(workerdRoot,n)})),modulesRoot:workerdRoot,
  compatibilityDate:"2026-11-01",durableObjects:{QUEUE:{className:"SyncQueue",useSQLite:true}},
  durableObjectsPersist:sandbox,bindings:{PROFILE_TOKENS:env.PROFILE_TOKENS,PRIVATE_PLAYLIST_REUSE_V1:env.PRIVATE_PLAYLIST_REUSE_V1,
    PRIVATE_PLAYLIST_REUSE_EDITS_V1:env.PRIVATE_PLAYLIST_REUSE_EDITS_V1}
});
let mf=miniflare?new miniflare.Miniflare(runtimeOptions()):null;
const call=(profile,token,body)=>{
  const args={method:"POST",headers:{origin:requestOrigin,authorization:"Bearer "+token,
    "content-type":"application/json"},body:JSON.stringify({profile,...body})};
  return mf?mf.dispatchFetch("http://localhost/v1",args):worker.fetch(new Request("https://example.test/v1",args),env);
};
async function reconfigure(flag,tokens=env.PROFILE_TOKENS){
  env.PRIVATE_PLAYLIST_REUSE_V1=flag;env.PROFILE_TOKENS=tokens;
  if(mf)await mf.setOptions(runtimeOptions());
}
const mime={".html":"text/html",".css":"text/css",".js":"application/javascript",".mjs":"application/javascript",".json":"application/json"};
const headers={"access-control-allow-origin":"*","access-control-allow-methods":"GET,HEAD,POST,OPTIONS",
  "access-control-allow-headers":"content-type, authorization"};
const server=createServer(async(req,res)=>{
  const rel=new URL(req.url,"http://127.0.0.1").pathname,target=resolve(root,"."+rel);
  if(!target.startsWith(root+sep)){res.writeHead(403).end();return;}
  if(rel==="/stato.json"||rel==="/playlist.json"){res.writeHead(200,{"content-type":"application/json"}).end("{}");return;}
  try{const b=await readFile(target);res.writeHead(200,{"content-type":mime[extname(target)]||"application/octet-stream"}).end(b);}
  catch{res.writeHead(404).end();}
});
await new Promise(r=>server.listen(0,"127.0.0.1",r));
const origin="http://127.0.0.1:"+server.address().port;
const requests=[],audioReads=[];
let browser,legacyWrites=0,loseFirstIntentResponse=true,interruptionObserved=false;
try{
  assert.equal((await call("Ste",key,{action:"plan-create",id,origin:"spotify",title:name,link,total:3})).status,200);
  assert.equal((await call("Ste",key,{action:"plan-reuse",id})).status,409,"cannot sync a plan before it is complete");
  assert.equal((await call("Ste",key,{action:"plan-write",id,page:0,tracks:[first,first,next]})).status,200);
  assert.equal((await call("Ste",key,{action:"plan-reuse",id,created:1})).status,409,"cannot mark a newer plan with stale device state");
  browser=await chromium.launch({...(process.env.CHROMIUM_PATH?{executablePath:process.env.CHROMIUM_PATH}:{}),
    args:["--autoplay-policy=no-user-gesture-required"]});
  async function device(token,label,profile="Ste"){
    const b=await browser.newContext({serviceWorkers:"block",viewport:label==="desktop"?{width:1280,height:800}:{width:414,height:860}});
    const page=await b.newPage();
    await page.addInitScript(({token,profile})=>{
      if(!localStorage.getItem("mb.pcSync.v1."+profile))localStorage.setItem("mb.pcSync.v1."+profile,JSON.stringify(token));
      localStorage.setItem("mb.profile",JSON.stringify(profile));
      const native=HTMLMediaElement.prototype.play;
      HTMLMediaElement.prototype.play=function(...args){window._mbSmokeAudio=this;return native.apply(this,args);};
    },{token,profile});
    await page.route("**/*",async route=>{
      const req=route.request(),u=new URL(req.url()),method=req.method(),f=u.pathname.split("/").pop();
      if(audioFiles.has(f)&&(method==="GET"||method==="HEAD")){
        const body=audioFiles.get(f);audioReads.push([label,f,method]);
        return route.fulfill({status:200,headers:{...headers,"content-type":"audio/mpeg","content-length":String(body.length)},body:method==="HEAD"?undefined:body});
      }
      if(u.origin===origin)return route.continue();
      if(u.hostname==="musicbox-sync.stefanovillaggio8.workers.dev"){
        if(method==="OPTIONS")return route.fulfill({status:204,headers});
        if(method!=="POST")return route.abort();
        const body=req.postDataJSON(), bearer=(await req.allHeaders()).authorization?.replace(/^Bearer /,"")||"";
        requests.push([label,body.action,Object.keys(body).sort()]);
        const result=await call(body.profile,bearer,body);
        if(label==="source"&&body.action==="plan-reuse"&&loseFirstIntentResponse){
          loseFirstIntentResponse=false;interruptionObserved=true;
          return route.abort("failed"); // Commit reached the real Worker, but app did not see response.
        }
        return route.fulfill({status:result.status,json:await result.json(),headers});
      }
      if(method==="POST"&&(u.pathname==="/playlist"||u.pathname==="/stato"))legacyWrites++;
      return route.abort();
    });
    return page;
  }
  async function open(page){
    await page.goto(origin+"/index.html",{waitUntil:"domcontentloaded"});
    await page.locator("#fab").click({timeout:15000});
    await page.locator("#fabSpotify").click({timeout:15000});
  }
  const persisted=page=>page.evaluate(p=>JSON.parse(localStorage.getItem("mb.state")||"{}").Ste?.playlists?.filter(x=>x.id===p)||[],localId);
  const source=await device(key,"source"),dest=await device(key,"desktop");
  await open(source);
  const build=source.locator("#pcSpotifyPlans").getByRole("button",{name:"Crea da brani già in libreria",exact:true});
  await build.click();
  await source.waitForFunction(()=>document.querySelector("#pcSpotifyStatus").textContent
    .includes("Sincronizzazione in attesa"),{},{timeout:13000});
  assert.equal((await persisted(source)).length,1,"local creation must persist before any cloud acknowledgement");
  assert.equal(await source.evaluate(()=>Object.keys(localStorage).filter(k=>k.startsWith("mb.pcReusePending.")).length),1);
  await open(dest);
  await dest.waitForFunction(playlistId=>JSON.parse(localStorage.getItem("mb.state")||"{}").Ste?.playlists?.some(x=>x.id===playlistId),
    localId,{timeout:10000});
  assert.equal(interruptionObserved,true,"the test must lose an acknowledgement after storage, exercising retry");
  await source.reload({waitUntil:"domcontentloaded"});
  await source.bringToFront();
  await source.evaluate(()=>window.dispatchEvent(new Event("online")));
  await source.waitForFunction(()=>!Object.keys(localStorage).some(k=>k.startsWith("mb.pcReusePending.")),{},{timeout:15000});
  assert.ok(requests.filter(([label,action])=>label==="source"&&action==="plan-reuse").length>=2);
  assert.ok(requests.filter(([,a])=>a==="plan-reuse").every(([,a,keys])=>keys.join(",")==="action,created,id,profile"),"no library IDs, file paths or URLs in the sync mutation");
  const expected=[[name,["b-track-1409","b-track-1409","b-track-1410"]]];
  assert.deepEqual((await persisted(source)).map(p=>[p.name,p.tracks]),expected);
  assert.deepEqual((await persisted(dest)).map(p=>[p.name,p.tracks]),expected);
  assert.equal((await call("Diego",key,{action:"plan-list"})).status,401);
  assert.deepEqual((await (await call("Diego",otherKey,{action:"plan-list"})).json()).plans,[]);
  assert.equal((await call("Diego",otherKey,{action:"plan-reuse",id})).status,404);
  await dest.locator("#cloudClose").click();
  await dest.locator("#plLingScroll").getByRole("button",{name:name+" · 3",exact:true}).click();
  await dest.locator("#btnNuovaPlLing").click();
  await dest.locator("#playlistLista li").filter({hasText:name}).getByRole("button",{name:"Ascolta",exact:true}).click();
  await dest.waitForFunction(()=>window._mbSmokeAudio?.currentTime>0.2 && /track-1409/.test(window._mbSmokeAudio.currentSrc));
  await dest.locator("#btnNext").click();
  await dest.waitForFunction(()=>window._mbSmokeAudio?.currentTime>0.2 && /track-1409/.test(window._mbSmokeAudio.currentSrc));
  await dest.locator("#btnNext").click();
  await dest.waitForFunction(()=>window._mbSmokeAudio?.currentTime>0.2 && /track-1410/.test(window._mbSmokeAudio.currentSrc),{},{timeout:13000});
  if(editSmoke){
    const showEditor=async(page,expectedTitle)=>{
      if(await page.locator("#cloudClose").isVisible())await page.locator("#cloudClose").click();
      if(!(await page.locator("#playlistPanel").isVisible()))await page.locator("#btnNuovaPlLing").click();
      const back=page.getByRole("button",{name:"Tutte le playlist",exact:true});
      if(await back.isVisible())await back.click();
      await page.locator("#playlistLista").getByRole("button",{name:expectedTitle,exact:true}).click();
      await page.getByRole("button",{name:"Elimina da tutti i dispositivi"}).waitFor({timeout:15000});
    };
    const foreground=async page=>{await page.bringToFront();await page.evaluate(()=>window.dispatchEvent(new Event("online")));};
    const revision=async(page,rev)=>page.waitForFunction(([pid,expected])=>
      JSON.parse(localStorage.getItem("mb.state")||"{}").Ste?.playlists?.some(x=>x.id===pid&&x.pcReuseRevision===expected),
      [localId,rev],{timeout:17000});
    const editorRows=page=>page.locator("#playlistLista li.playlist-voce");
    await foreground(source);await revision(source,0);
    await showEditor(source,name);
    await source.context().setOffline(true);
    await source.getByRole("textbox",{name:"Nome playlist"}).fill("Nome dal telefono");
    await source.getByRole("button",{name:"Rinomina",exact:true}).click();
    await editorRows(source).nth(2).getByRole("button",{name:"Ripeti in fondo"}).click();
    await source.getByText("2 modifiche in attesa.",{exact:true}).waitFor();
    assert.equal((await persisted(source))[0].pcReuseRevision,0);

    await foreground(dest);await revision(dest,0);await showEditor(dest,name);
    await editorRows(dest).nth(1).getByRole("button",{name:"Sposta su"}).click();
    await revision(dest,1);
    assert.deepEqual((await persisted(dest))[0].pcReuseOrder.map(x=>x[0]),["p2","p1","p3"]);

    await source.context().setOffline(false);await foreground(source);await revision(source,3);
    await foreground(dest);await revision(dest,3);
    for(const page of [source,dest]){
      const [p]=await persisted(page);
      assert.equal(p.name,"Nome dal telefono");
      assert.deepEqual(p.tracks,["b-track-1409","b-track-1409","b-track-1410","b-track-1410"]);
      assert.deepEqual(p.pcReuseOrder.map(x=>x[1]),[2,1,3,3]);
    }

    await showEditor(dest,"Nome dal telefono");
    await editorRows(dest).nth(1).getByRole("button",{name:"Rimuovi posizione"}).click();
    await revision(dest,4);
    await foreground(source);await revision(source,4);
    assert.deepEqual((await persisted(source))[0].pcReuseOrder.map(x=>x[1]),[2,3,3]);
    await showEditor(source,"Nome dal telefono");
    await source.context().setOffline(true);
    await source.getByRole("button",{name:"Elimina da tutti i dispositivi"}).click();
    await source.locator("#confirmYes").click();
    await source.getByText("1 modifiche in attesa.",{exact:true}).waitFor();

    await foreground(dest);await showEditor(dest,"Nome dal telefono");
    await dest.getByRole("textbox",{name:"Nome playlist"}).fill("Nome dal desktop");
    await dest.getByRole("button",{name:"Rinomina",exact:true}).click();
    await revision(dest,5);
    await source.context().setOffline(false);await foreground(source);await revision(source,5);
    await source.getByText("Modifica in conflitto con un altro dispositivo.",{exact:false}).waitFor();
    assert.equal((await persisted(dest))[0].name,"Nome dal desktop");
    await source.getByRole("button",{name:"Scarta modifica in conflitto"}).click();
    await source.getByRole("button",{name:"Elimina da tutti i dispositivi"}).click();
    await source.locator("#confirmYes").click();
    await source.waitForFunction(pid=>!JSON.parse(localStorage.getItem("mb.state")||"{}").Ste?.playlists?.some(p=>p.id===pid),localId,{timeout:16000});
    await foreground(dest);
    await dest.waitForFunction(pid=>!JSON.parse(localStorage.getItem("mb.state")||"{}").Ste?.playlists?.some(p=>p.id===pid),localId,{timeout:16000});
    const [plan]=(await (await call("Ste",key,{action:"plan-list"})).json()).plans;
    assert.equal(plan.reuseDeleted,true);
    const tombstone=await (await call("Ste",key,{action:"plan-reuse-state",id,created:plan.created})).json();
    assert.equal(tombstone.snapshot.deleted,true);
    assert.equal((await call("Ste",key,{action:"plan-reuse",id,created:plan.created})).status,409);
  }else{
    await dest.locator("#btnNuovaPlLing").click();
    await dest.locator("#playlistLista li").filter({hasText:name}).getByRole("button",{name:"Elimina",exact:true}).click();
    await dest.locator("#confirmYes").click();
    assert.equal((await persisted(dest)).length,0);
    assert.ok(await dest.evaluate(()=>Object.keys(localStorage).some(k=>k.startsWith("mb.pcReuseIgnored."))),
      "removing the local copy should not let the private follow resurrect it after reload");
    await open(dest);
    assert.equal((await persisted(dest)).length,0);
    assert.equal((await persisted(source)).length,1,"removing a local copy must not affect a paired device");
  }
  assert.equal(legacyWrites,0);
  assert.equal(requests.some(([,a])=>/^(enqueue|batch-queue|plan-create|plan-write|publish)/.test(a)),false);
  await reconfigure("disabled");
  const disabled=await (await call("Ste",key,{action:"plan-list"})).json();
  assert.equal(disabled.reuseSync,undefined);assert.equal(disabled.plans[0].reuseRequested,undefined);
  assert.equal((await call("Ste",key,{action:"plan-reuse",id})).status,404);
  await reconfigure("enabled",JSON.stringify({Ste:key,Diego:key}));
  assert.equal((await call("Ste",key,{action:"plan-reuse",id})).status,404);
  console.log(JSON.stringify({actualApp:true,workerSource:true,workerdSQLite:!!mf,isolatedDurableStorageDouble:!mf,savedPlanFixture:true,
    twoIsolatedPairedContexts:true,interruptedAckRetriedWithoutDuplication:true,positions:3,realLicensedMp3Playback:true,
    originalOrder:true,duplicateThenNext:true,...(editSmoke?{privateEdits:true,tombstoneAfterDeviceConflict:true,offlineChangesRebased:true}:{localOptOutNotResurrected:true}),crossProfileAccessDenied:true,disabledWithSharedCredentials:true,productionWrites:0}));
}finally{
  await browser?.close();await new Promise(r=>server.close(r));
  await mf?.dispose();
  if(sandbox){process.chdir(initialDirectory);await rm(sandbox,{recursive:true,force:true});}
}
