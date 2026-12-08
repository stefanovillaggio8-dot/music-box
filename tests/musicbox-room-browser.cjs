/* Three independent browser contexts use the room markup and source with a local Edge/REST fixture. */
const assert=require("node:assert/strict");
const fs=require("node:fs");
const http=require("node:http");
const {stripTypeScriptTypes}=require("node:module");
const {chromium,webkit}=require(process.env.MUSICBOX_PLAYWRIGHT||"playwright");
const endpoint="https://adnteitlhopehllutlua.supabase.co/functions/v1/musicbox-listen-together";
const songs={Ste:[1,2],Diego:[3,4],Thomas:[5]};
const read=n=>fs.readFileSync(n,"utf8");
const ctxRows=new Map();
let edge;
new Function("Deno","fetch",stripTypeScriptTypes(read(process.env.ROOM_EDGE||"supabase/functions/musicbox-listen-together/index.ts")))({
 env:{get:k=>k==="SUPABASE_URL"?"http://qa.invalid":"fixture"},serve:fn=>edge=fn
},async(u,p)=>{
 const url=new URL(u);
 assert.equal(url.hostname,"qa.invalid");
 const id=url.searchParams.get("id")?.slice(3);
 if(p.method==="POST"){const row=JSON.parse(p.body);ctxRows.set(row.id,{participants:[],library_profiles:null,
  revision:1,expires_at:new Date(Date.now()+43200000).toISOString(),...row});return Response.json([row]);}
 if(p.method==="GET")return Response.json(ctxRows.has(id)?[ctxRows.get(id)]:[]);
 assert.equal(p.method,"PATCH");
 const row=ctxRows.get(id);
 if(!row||String(row.revision)!==url.searchParams.get("revision")?.slice(3))return Response.json([]);
 Object.assign(row,JSON.parse(p.body));return Response.json([row]);
});
let browser,server;
const html=read("index.html");
const room=html.slice(html.indexOf('<div class="import-overlay" id="stanzaPanel"'),html.indexOf('<script src="fuoco.js'));
assert.ok(room.includes("stanzaCrea"));
const wait=(page,fn)=>page.waitForFunction(fn,undefined,{timeout:6500});
(async()=>{
 server=http.createServer((req,res)=>{
  res.setHeader("Content-Type","text/html");
  res.end('<html lang="it"><body>'+["btnAscoltoCondiviso","btnNext","btnPrev","btnShuffle","btnCasuale","btnPlay"].map(x=>'<button id="'+x+'">'+x+'</button>').join("")+room+'<script>'+read(process.env.ROOM_CLIENT||"stanza.js")+'</script></body></html>');
 });
 await new Promise(resolve=>server.listen(0,"127.0.0.1",resolve));
 const origin="http://127.0.0.1:"+server.address().port+"/";
 browser=process.env.CHROMIUM_BIN?await chromium.launch({executablePath:process.env.CHROMIUM_BIN,headless:true,args:["--no-sandbox"]}):await webkit.launch({headless:true});
 async function page(profile){
  const p=await browser.newPage({viewport:{width:390,height:850}});
  const tracks=songs[profile].map(n=>({id:"track-"+n,file:"songs/track-"+n+".mp3",title:"Track "+n,artist:"Fixture",url:"/song/"+n,profile,builtin:true}));
  p.on("pageerror", e=>{console.error("PAGE:",e.message)});
  await p.addInitScript(({tracks,profile})=>{
   const media=new EventTarget();
   Object.assign(media,{paused:true,readyState:2,currentTime:0,pause(){this.paused=true;this.dispatchEvent(new Event("pause"))}});
   let current=null;
   window.qaRoom={lastToast:"",current:()=>current};
   window.MusicBoxBridge={
    profile:()=>profile, roomLibrary:()=>tracks.filter(t=>!t.id.startsWith("stanza-")), allTracks:()=>tracks,
    playable:()=>profile==="Ste"?tracks.filter(t=>!t.id.startsWith("stanza-")):[],currentId:()=>current,audio:()=>media,
    play:async(id,playing,at)=>{current=id;media.paused=!playing;media.currentTime=at},
    playCurrent:async()=>{media.paused=false},wantsPlayback:()=>!media.paused,
    urlForFile:f=>"/"+f,toast:x=>window.qaRoom.lastToast=x, refreshQueue:()=>{},setRoomPlaybackIntent:()=>{}
   };
  },{tracks,profile});
  const sent=[];
  await p.route("**/*",async route=>{
   if(route.request().url().startsWith(origin)){await route.continue();return;}
   if(route.request().url()!==endpoint){await route.abort();return;}
   const body=route.request().postDataJSON();sent.push(body);
   const response=await edge(new Request(endpoint,{method:"POST",body:JSON.stringify(body)}));
   await route.fulfill({status:response.status,headers:{"access-control-allow-origin":"*","content-type":"application/json"},body:await response.text()});
  });
  return {p,sent};
 }
 const ste=await page("Ste");
 await ste.p.goto(origin);await ste.p.click("#btnAscoltoCondiviso");await ste.p.click("#stanzaCrea");
 await wait(ste.p,()=>Boolean(window.MusicBoxRoom.getInviteLink()));
 const link=await ste.p.evaluate(()=>window.MusicBoxRoom.getInviteLink());
 const d=await page("Diego");
 await d.p.goto(link);
 if(process.env.CASE!=="view-filter"){
  await d.p.waitForSelector("#stanzaEntra",{state:"visible",timeout:3500});
  await d.p.reload();
  await d.p.waitForSelector("#stanzaEntra",{state:"visible",timeout:3500});
 }
 await d.p.click("#stanzaEntra");
 await wait(d.p,()=>window.MusicBoxRoom.isActive());
 assert.equal(d.sent.find(x=>x.action==="join").tracks.length,2);
 if(process.env.CASE==="view-filter")return;
 // Reopen the link in the same context: recover the saved membership, no second join.
 await d.p.goto(link);await wait(d.p,()=>window.MusicBoxRoom.isActive());
 assert.equal(d.sent.filter(x=>x.action==="join").length,1);
 const t=await page("Thomas");await t.p.goto(link);await t.p.click("#stanzaEntra");await wait(t.p,()=>window.MusicBoxRoom.isActive());
 await ste.p.waitForSelector('#stanzaLibrerie input[value="Thomas"]',{timeout:4500});
 await ste.p.click('#stanzaLibrerie input[value="Diego"]');
 await ste.p.click("#stanzaApplicaLibrerie");
 await wait(ste.p,()=>document.getElementById("stanzaFiltroStato").textContent.includes("Solo Diego"));
 await wait(t.p,()=>document.getElementById("stanzaFiltroStato").textContent.includes("Solo Diego"));
 assert.equal(await t.p.locator("#stanzaApplicaLibrerie").isVisible(),false);
 await ste.p.click("#stanzaNext");
 await wait(ste.p,()=>window.qaRoom.current()?.includes("Diego"));
 await wait(t.p,()=>window.qaRoom.current()?.includes("Diego"));
 await ste.p.click('#stanzaLibrerie input[value="Ste"]');
 await ste.p.click("#stanzaApplicaLibrerie");
 await wait(d.p,()=>document.getElementById("stanzaFiltroStato").textContent.includes("Ste, Diego"));
 await ste.p.click('#stanzaLibrerie input[value="Ste"]');
 await ste.p.click('#stanzaLibrerie input[value="Diego"]');
 await ste.p.click('#stanzaLibrerie input[value="Thomas"]');
 await ste.p.click("#stanzaApplicaLibrerie");
 await wait(d.p,()=>window.qaRoom.current()?.includes("Thomas"));
 await ste.p.click("#stanzaTutteLibrerie");
 await wait(t.p,()=>document.getElementById("stanzaFiltroStato").textContent.includes("Tutte"));
 console.log("OK: 3 isolated mobile contexts, original invite/reload/reopen, correct contributions, Ste + Diego/Diego/Thomas/all synchronized");
})().catch(err=>{console.error(err);process.exitCode=1;}).finally(async()=>{await browser?.close();server?.close()});
