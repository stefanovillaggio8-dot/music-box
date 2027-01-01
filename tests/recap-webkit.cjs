"use strict";
// Full Recap UI in desktop WebKit with iPhone input/viewport; not physical iOS.
const assert=require("node:assert/strict"),http=require("node:http"),fs=require("node:fs"),path=require("node:path");
const {webkit,devices}=require("playwright");
const root=path.resolve(__dirname,"..");
const mime={".html":"text/html",".js":"text/javascript",".mjs":"text/javascript",".css":"text/css",".json":"application/json",".png":"image/png",".webp":"image/webp"};
const rate=16000,samples=rate*24,wav=Buffer.alloc(44+samples*2);
wav.write("RIFF");wav.writeUInt32LE(wav.length-8,4);wav.write("WAVEfmt ",8);wav.writeUInt32LE(16,16);
wav.writeUInt16LE(1,20);wav.writeUInt16LE(1,22);wav.writeUInt32LE(rate,24);wav.writeUInt32LE(rate*2,28);
wav.writeUInt16LE(2,32);wav.writeUInt16LE(16,34);wav.write("data",36);wav.writeUInt32LE(samples*2,40);
for(let i=0;i<samples;i++)wav.writeInt16LE(Math.round(400*Math.sin(2*Math.PI*330*i/rate)),44+i*2);
const server=http.createServer((req,res)=>{
  const name=new URL(req.url,"http://127.0.0.1").pathname;
  if(name==="/recap-tone.wav"){
    const match=/^bytes=(\d+)-(\d*)$/.exec(req.headers.range||"");
    const start=match?Number(match[1]):0,end=match?.[2]?Math.min(wav.length-1,Number(match[2])):wav.length-1;
    if(start>end){res.writeHead(416,{"Content-Range":"bytes */"+wav.length});res.end();return;}
    res.writeHead(match?206:200,{"Content-Type":"audio/wav","Accept-Ranges":"bytes","Content-Length":end-start+1,
      ...(match?{"Content-Range":"bytes "+start+"-"+end+"/"+wav.length}:{})});
    res.end(wav.subarray(start,end+1));return;
  }
  const file=path.resolve(root,"."+name);
  if(!file.startsWith(root+path.sep)){res.writeHead(403);res.end();return;}
  fs.readFile(file,(err,body)=>{
    if(err){res.writeHead(404);res.end();return;}
    res.writeHead(200,{"Content-Type":mime[path.extname(file)]||"application/octet-stream"});res.end(body);
  });
});
async function run(){
  await new Promise(resolve=>server.listen(0,"127.0.0.1",resolve));
  const base="http://127.0.0.1:"+server.address().port;
  const browser=await webkit.launch();
  try{
    const context=await browser.newContext({...devices["iPhone 13"],serviceWorkers:"block",reducedMotion:"reduce",timezoneId:"Europe/Rome"});
    const page=await context.newPage();
    await page.route("**/*",route=>route.request().url().startsWith(base+"/")?route.continue():route.abort());
    await page.route("**/stato.json*",r=>r.fulfill({json:{}}));
    const code=fs.readFileSync(path.join(root,"app.js"),"utf8").replace(/\r\n/g,"\n");
    const marker="window.MusicBoxBridge = {";
    // The iOS lock screen is not available in desktop WebKit. Stub only the
    // system interface; the real app still controls the real audio elements.
    await page.addInitScript(()=>{
      // Keep real elapsed time but pin the calendar to the annual Recap season.
      const clock=Date, offset=new clock(2027,0,3,12).getTime()-clock.now();
      window.Date=new Proxy(clock,{
        construct(target,args){return Reflect.construct(target,args.length?args:[clock.now()+offset]);},
        apply(){return new clock(clock.now()+offset).toString();},
        get(target,prop,receiver){return prop==="now"?()=>clock.now()+offset:Reflect.get(target,prop,receiver);}
      });
      window.__recapMediaActions=Object.create(null);
      Object.defineProperty(navigator,"mediaSession",{value:{
        metadata:null,playbackState:"none",
        setActionHandler(action,fn){window.__recapMediaActions[action]=fn;},
        setPositionState(state){window.__musicBoxPublishedPosition=state?.position||0;}
      }});
      window.MediaMetadata=class {constructor(metadata){Object.assign(this,metadata);}};
    });
    const bootMarker="\n    await loadAll(false,true);\n";
    assert.equal(code.split(bootMarker).length,2);
    assert.equal(code.split(marker).length,2);
    assert.equal(code.split("async function loadAll(forceRemote=false,localFirst=false) {").length,2);
    // Retain real buttons, event handlers, audio, DOM and timing. Only seed an
    // isolated catalog/stat history and expose observations to the test.
    const hook=`window.__recapTest={
      seed(){
        window.__recapTestSeeded=true;
        const make=(id,title,artist)=>({id,title,artist,profile,url:location.origin+"/recap-tone.wav?track="+id,source:"cloud-audio"});
        tracks=[make("recap-test-a","Brano del recap","Artista prova"),make("recap-test-b","Riproduzione normale","Artista due"),
          make("recap-test-c","Skip rapido","Artista tre")];
        const title=tracks[0].title,artist=tracks[0].artist,k=_chiaveStats(tracks[0]);
        const date=new Date();date.setMonth(0,2);
        const j=_chiaveMensile(k,date);date.setMonth(5);
        const m=_chiaveMensile(k,date);
        const legacyKey=_chiaveMensile(_chiaveStats(tracks[2]),date);
        writeProfileState(profile,{stats:{[j]:{s:300,v:2,t:title,a:artist},[m]:{s:500,v:3,t:title,a:artist},
          [legacyKey]:{s:0,v:42,t:tracks[2].title,a:tracks[2].artist}}});
        // The previous completed year drives Recap; current-year data remains
        // separate for the existing listening/accounting regression assertions.
        const priorDate=new Date(2026,0,2);
        const priorJan=_chiaveMensile(k,priorDate);
        priorDate.setMonth(5);
        const priorJun=_chiaveMensile(k,priorDate);
        writeProfileState(profile,{stats:{[j]:{s:300,v:2,t:title,a:artist},[m]:{s:500,v:3,t:title,a:artist},
          [legacyKey]:{s:0,v:42,t:tracks[2].title,a:tracks[2].artist},
          [priorJan]:{s:300,v:2,t:title,a:artist},[priorJun]:{s:500,v:3,t:title,a:artist}}});
        writeProfileState(profile,{last:null,time:0});
        for(const [id,fn] of [["testPlayMain",()=>playById("recap-test-b")],["testSkip",()=>playById("recap-test-c")],["testStats",apriStatistiche],["testRemotePlay",()=>window.__recapMediaActions.play()],
          ["testRemotePause",()=>window.__recapMediaActions.pause()],
          ["testRemoteNext",()=>window.__recapMediaActions.nexttrack()],
          ["testRemotePrev",()=>window.__recapMediaActions.previoustrack()]]){
          const b=document.createElement("button");b.id=id;b.textContent=id;b.style.cssText="position:fixed;left:8px;top:8px;z-index:2000;min-height:44px";
          b.hidden=true;b.addEventListener("click",fn);document.body.appendChild(b);
        }
      },
      state(){const d=_recapStatsDelProfilo(profile,new Date().getFullYear());return {
        recap:[_recapAudio?.currentTime||0,_recapAudio?.paused??true,_recapAudio?.muted??false],
        main:[audio?.currentTime||0,audio?.paused??true,audio?.error?.message||"",audio?.readyState,audio?.currentSrc],step:_recapStep,id:currentId,
        plays:d.ascolti,seconds:d.secondi,distinct:d.braniDistinti,top:d.topBrani.map(t=>t.titolo),
        nowPlaying:navigator.mediaSession?.metadata?.title,registered:["play","pause","nexttrack","previoustrack"].every(a=>typeof window.__recapMediaActions?.[a]==="function")};},
      tasteShift(){
        const a={titolo:"Ada & Leo",secondi:12},b={titolo:"Mira <3",secondi:15};
        const d={anno:2026,nome:profile,secondi:80,ascolti:5,braniDistinti:3,artistiDistinti:3,
          topArtisti:[b,a],topBrani:[],mesi:[{numero:3,secondi:24,artistiDistinti:2,artistiIdentificati:2,topArtisti:[a]},
          {numero:11,secondi:56,artistiDistinti:3,artistiIdentificati:3,topArtisti:[b,a]}]};
        _recapData=d;_recapStories=_recapStoriesPer(d,false);
        _recapMostraStory(_recapStories.findIndex(s=>s.theme==="shift"));
      },
      localRhythm(){
        const d=_recapData;
        for(const [day,hours,count] of [[7,23,6],[8,21,5],[9,9,1]])
          for(let i=0;i<count;i++)_recapRegistraRitmo(profile,new Date(d.anno,11,day,hours));
        _recapData={...d,ritmoLocale:_recapRitmoLocale(profile,d.anno)};
        _recapStories=_recapStoriesPer(_recapData,false);
        _recapMostraStory(_recapStories.findIndex(s=>s.tag==="LE ORE DELLA TUA MUSICA"));
      },
      editorial(){
        const a={titolo:"Brano del recap",artista:"Artista prova",secondi:40};
        const b={titolo:"Molto più lungo",artista:"Alternative",secondi:50};
        const d={anno:2026,nome:profile,secondi:330,ascolti:11,braniDistinti:2,artistiDistinti:2,
          topArtisti:[],topBrani:[a,b],mesi:[{numero:1,secondi:90,ascolti:4,topBrani:[b,a]},
          {numero:2,secondi:240,ascolti:7,topBrani:[{...a,secondi:190},b]}]};
        _recapData=d;_recapStories=_recapStoriesPer(d,false);
        _recapMostraStory(_recapStories.findIndex(s=>s.theme==="tempo"));
      },
      rememberPlayer(){window.__mbNativePlayer=audio;},
      unavailableWinner(){tracks.find(t=>t.id==="recap-test-a").url="";},
      ghostClock(on){
        const clock=Object.getOwnPropertyDescriptor(HTMLMediaElement.prototype,"currentTime");
        if(on){
          Object.defineProperty(audio,"currentTime",{configurable:true,get:()=>0,set:v=>clock.set.call(audio,v)});
          Object.defineProperty(audio,"duration",{configurable:true,get:()=>NaN});
        }else{delete audio.currentTime;delete audio.duration;}
        updateProgressUI(Number(audio.currentTime),totalDuration());
        _ultimaPosizioneSchermo=0;_aggiornaPosizioneSchermo();
      },
      shownClock(){return {label:document.querySelector("#curTime").textContent,system:window.__musicBoxPublishedPosition};},
      breakStartup(){_pausaVolontaria();
        Object.defineProperty(audio,"seekable",{configurable:true,get:()=>({length:0})});
        const checkpoint={id:currentId,profile,player:audio,target:15,armed:false,seekConfirmed:false};
        _ripresaAvvio=checkpoint;resumeAt=15;
      },
      startupRecovery(){return {pending:!!_ripresaAvvio,muted:audio.muted,paused:audio.paused,position:audio.currentTime};},
      samePlayer(){return window.__mbNativePlayer===audio;},
      queueNext(){queue=["recap-test-a"];},
      pretendBackground(value){Object.defineProperty(document,"hidden",{configurable:true,get:()=>value});},
      interruptPlayOnce(){const p=HTMLMediaElement.prototype,original=p.play;
        p.play=function(){if(this===audio){p.play=original;return Promise.reject(new DOMException("Test audio interruption","AbortError"));}return original.apply(this,arguments);};},
      blockOnce(){const p=HTMLMediaElement.prototype,original=p.play;
        p.play=function(){if(this===_recapAudio){p.play=original;return Promise.reject(new DOMException("Test autoplay policy","NotAllowedError"));}return original.apply(this,arguments);};}
    };\n`;
    await page.route("**/app.js?*",r=>r.fulfill({contentType:"text/javascript",body:code.replace(marker,hook+marker).replace(bootMarker,bootMarker+"window.__recapBooted=true;\n").replace("async function loadAll(forceRemote=false,localFirst=false) {","async function loadAll(forceRemote=false,localFirst=false) { if(window.__recapTestSeeded)return;")}));
    const errors=[];
    page.on("pageerror",error=>errors.push(error.message));
    if(process.env.RECAP_TRACE){
      page.on("console",msg=>console.error(msg.type(),msg.text().slice(0,200)));
      page.on("response",response=>{if(response.url().includes("recap-tone"))console.error("wave response",response.status());});
    }
    await page.goto(base+"/index.html",{waitUntil:"load"});
    await page.waitForFunction(()=>window.__recapTest&&window.__recapBooted);
    await page.evaluate(()=>window.__recapTest.seed());
    async function gesture(id){
      const button=page.locator("#"+id);
      await button.evaluate(b=>b.hidden=false);await button.tap();await button.evaluate(b=>b.hidden=true);
    }
    const state=()=>page.evaluate(()=>window.__recapTest.state());
    const poll=async fn=>{
      try{return await page.waitForFunction(fn,null,{timeout:12000});}
      catch(e){console.error("Recap diagnostic",await state(),errors);throw e;}
    };
    const tap=id=>page.locator("#"+id).tap({timeout:8000});
    const open=async()=>{await gesture("testStats");await tap("btnApriRecap");};
    assert.equal((await state()).plays,5,"legacy zero-audio starts must not count");
    await gesture("testSkip");
    await poll(()=>window.__recapTest.state().id==="recap-test-c"&&window.__recapTest.state().main[0]>.15);
    await gesture("testPlayMain"); // real user skip before the first track qualifies
    await poll(()=>window.__recapTest.state().id==="recap-test-b"&&window.__recapTest.state().main[0]>.25);
    assert.ok(!(await state()).top.includes("Skip rapido"),"the briefly played song must not appear");
    await open();
    await tap("recapNext");await tap("recapNext");
    await poll(()=>window.__recapTest.state().recap[0]>.35);
    assert.equal((await state()).nowPlaying,"Brano del recap");
    assert.ok((await state()).registered);
    await gesture("testRemotePause");
    assert.equal((await state()).recap[1],true,"notification Pause must stop Recap, not the normal track");
    const pausedSnapshot=await state(),first=pausedSnapshot.recap[0];
    await gesture("testRemotePlay");
    await poll(()=>!window.__recapTest.state().recap[1]);
    assert.equal((await state()).main[1],true,"main player must pause during the Recap");
    const stage=page.locator("#recapStoryStage");
    await stage.evaluate(el=>{
      for(const [kind,x] of [["touchstart",280],["touchend",75]]){
        // Linux WebKit exposes touch listeners but not the Touch constructor.
        const event=new Event(kind,{bubbles:true});
        Object.defineProperty(event,"changedTouches",{value:[{clientX:x,clientY:240}]});
        el.dispatchEvent(event);
      }
    });
    await poll(()=>window.__recapTest.state().step===3);
    await page.waitForFunction(t=>window.__recapTest.state().recap[0]>t+.2,first,{timeout:5000});
    await tap("recapAudioMute");assert.equal((await state()).recap[2],true);
    await tap("recapAudioMute");assert.equal((await state()).recap[2],false);
    await tap("recapCinemaToggle");
    assert.equal(await page.locator("#recapCinemaToggle").getAttribute("aria-pressed"),"true");
    for(let i=0;i<3;i++)await tap("recapNext");
    assert.equal(await page.locator(".recap-theme-focus").count(),1);
    await tap("recapNext");await tap("recapNext");
    assert.equal(await page.locator(".recap-theme-habit").count(),1);
    assert.equal(await page.locator(".recap-month-dots i").count(),12);
    assert.equal(await page.locator(".recap-month-dots i.streak").count(),1);
    assert.equal(await page.locator(".recap-month-period").innerText(),"Gennaio");
    assert.match(await page.locator(".recap-month-dots").getAttribute("aria-label"),/Gennaio: con ascolti, Febbraio: nessun ascolto/);
    const widths=await stage.evaluate(el=>{
      const content=el.querySelector(".recap-story-content");
      return {stage:el.getBoundingClientRect().width,content:content.getBoundingClientRect().width,
        contentScroll:content.scrollWidth,contentClient:content.clientWidth,
        viewport:document.documentElement.clientWidth,page:document.documentElement.scrollWidth};
    });
    assert.ok(widths.content<=widths.stage+1&&widths.contentScroll<=widths.contentClient+1&&widths.page<=widths.viewport+1,
      "iPhone content must fit horizontally: "+JSON.stringify(widths));
    await tap("recapNext");
    const recurring=page.locator(".recap-theme-returning");
    assert.equal(await recurring.locator("h2").innerText(),"Brano del recap");
    assert.equal(await recurring.locator(".recap-highlight").innerText(),"Nella top 3 di 2 mesi");
    assert.deepEqual(await recurring.locator(".recap-month-tags li").allTextContents(),["Gennaio","Giugno"]);
    assert.equal(await stage.locator(".recap-story-content").evaluate(el=>getComputedStyle(el).animationName),"none");
    const positionBeforeBack=(await state()).recap[0];
    await page.emulateMedia({reducedMotion:"no-preference"});
    await tap("recapPrev");
    assert.match(await stage.getAttribute("class"),/recap-enter-back/);
    assert.equal(await stage.locator(".recap-story-content").evaluate(el=>getComputedStyle(el).animationName),"recapDirectional");
    await tap("recapNext");
    assert.match(await stage.getAttribute("class"),/recap-enter-forward/);
    await poll(()=>!window.__recapTest.state().recap[1]);
    assert.ok((await state()).recap[0]>=positionBeforeBack,"directions must not restart the Recap track");
    await page.emulateMedia({reducedMotion:"reduce"});
    assert.equal((await state()).seconds,pausedSnapshot.seconds,"Recap soundtrack must not add monthly seconds");
    await tap("recapClose");
    await poll(()=>!window.__recapTest.state().main[1]);
    // Inject Safari's autoplay-denied result once without mocking resumed audio.
    await open();
    await page.evaluate(()=>window.__recapTest.blockOnce());
    await tap("recapNext");await tap("recapNext");
    assert.match(await page.locator("#recapAudioStatus").innerText(),/Tocca Ascolta/);
    await tap("recapNext");
    assert.match(await page.locator("#recapAudioStatus").innerText(),/Tocca Ascolta/);
    await tap("recapAudioToggle");
    await poll(()=>window.__recapTest.state().recap[0]>.35);
    await tap("recapClose");
    await page.waitForFunction(()=>window.__recapTest.state().top.includes("Riproduzione normale"),null,{timeout:18000});
    assert.equal((await state()).distinct,2);
    assert.equal((await state()).nowPlaying,"Riproduzione normale");
    await tap("statsClose");
    const play=page.locator("#btnPlay");
    const playWidth=await play.evaluate(el=>el.getBoundingClientRect().width);
    assert.ok(playWidth>=44,"mobile Play target must be at least 44 pixels");
    await tap("btnPlay");
    await poll(()=>window.__recapTest.state().main[1]);
    assert.equal(await play.getAttribute("aria-label"),"Play");
    const beforeLocal=await page.evaluate(()=>window.__recapTest.shownClock());
    assert.notEqual(beforeLocal.label,"0:00");
    await page.evaluate(()=>window.__recapTest.ghostClock(true));
    await tap("btnPlay");
    let during=await page.evaluate(()=>window.__recapTest.shownClock());
    assert.equal(during.label,beforeLocal.label,"in-app resume must not paint temporary zero");
    assert.ok(during.system>=beforeLocal.system-.22,"iOS position must not jump to zero");
    await page.evaluate(()=>window.__recapTest.ghostClock(false));
    await poll(()=>!window.__recapTest.state().main[1]);
    await tap("btnPlay");await poll(()=>window.__recapTest.state().main[1]);
    const pauseAt=(await state()).main[0];
    await page.evaluate(()=>{
      const t=window.__recapTest;t.rememberPlayer();t.pretendBackground(true);t.interruptPlayOnce();
    });
    const beforeRemote=await page.evaluate(()=>window.__recapTest.shownClock());
    await page.evaluate(()=>window.__recapTest.ghostClock(true));
    await gesture("testRemotePlay");
    during=await page.evaluate(()=>window.__recapTest.shownClock());
    assert.equal(during.label,beforeRemote.label,"background resume must not paint temporary zero");
    assert.ok(during.system>=beforeRemote.system-.22,"lock-screen position must survive remote Play");
    await page.evaluate(()=>window.__recapTest.ghostClock(false));
    await page.waitForFunction(t=>{const s=window.__recapTest.state();return !s.main[1]&&s.main[0]>t+.2;},pauseAt,{timeout:8000});
    assert.ok(await page.evaluate(()=>window.__recapTest.samePlayer()),"remote Play must resume the same native element");
    await gesture("testRemotePause");await poll(()=>window.__recapTest.state().main[1]);
    assert.equal(await play.getAttribute("aria-label"),"Play");
    await page.evaluate(()=>window.__recapTest.queueNext());
    await gesture("testRemoteNext");await poll(()=>window.__recapTest.state().id==="recap-test-a"&&!window.__recapTest.state().main[1]);
    assert.ok(await page.evaluate(()=>window.__recapTest.samePlayer()),"background Next retains the native element");
    await page.evaluate(()=>window.__recapTest.pretendBackground(false));
    await gesture("testRemotePrev");await poll(()=>window.__recapTest.state().id==="recap-test-b");
    await tap("btnNext");await poll(()=>window.__recapTest.state().id!=="recap-test-b");
    await tap("btnPrev");await poll(()=>window.__recapTest.state().id==="recap-test-b");
    await poll(()=>window.__recapTest.state().main[0]>.25);
    await page.evaluate(()=>window.__recapTest.breakStartup());
    const brokenAt=(await state()).main[0];
    await gesture("testRemotePlay");
    await page.waitForFunction(t=>{const s=window.__recapTest.startupRecovery();return s.position>t+.25&&!s.muted;},brokenAt,{timeout:5000});
    await poll(()=>{const s=window.__recapTest.startupRecovery();return !s.pending&&!s.muted&&!s.paused;});
    await page.evaluate(()=>window.__recapTest.unavailableWinner());
    await open();await tap("recapNext");await tap("recapNext");
    await poll(()=>window.__recapTest.state().recap[0]>.25);
    assert.equal(await page.locator(".recap-theme-song h2").innerText(),"Brano del recap","keep the actual ranking");
    assert.equal((await state()).nowPlaying,"Riproduzione normale","select the next playable top song");
    assert.match(await page.locator("#recapAudioLabel").innerText(),/Riproduzione normale/);
    await tap("recapClose");
    await open();
    await page.emulateMedia({reducedMotion:"reduce"});
    await page.evaluate(()=>window.__recapTest.tasteShift());
    assert.match(await stage.innerText(),/Ada & Leo/);
    assert.match(await stage.innerText(),/Mira <3/);
    assert.match(await stage.evaluate(el=>getComputedStyle(el).backgroundImage),/radial-gradient/);
    assert.ok(await stage.locator(".recap-story-content").evaluate(el=>el.scrollWidth<=el.clientWidth+1&&document.documentElement.scrollWidth<=document.documentElement.clientWidth+1),"new card fits iPhone viewport");
    await tap("recapNext");
    assert.equal(await page.locator(".recap-theme-variety h2").innerText(),"Novembre");
    await page.evaluate(()=>window.__recapTest.localRhythm());
    assert.match(await stage.innerText(),/7 Dicembre/);
    assert.match(await stage.innerText(),/questo dispositivo/);
    assert.ok(await stage.locator(".recap-story-content").evaluate(el=>el.scrollWidth<=el.clientWidth+1&&document.documentElement.scrollWidth<=document.documentElement.clientWidth+1),"the rhythm card fits iPhone viewport");
    await page.evaluate(()=>window.__recapTest.editorial());
    assert.match(await stage.innerText(),/CAMBIO DI RITMO/);
    assert.match(await stage.innerText(),/Febbraio/);
    assert.equal(await stage.locator(".recap-compare-bars i").first().evaluate(el=>getComputedStyle(el,"::after").animationName),"none");
    await tap("recapNext");
    assert.match(await stage.innerText(),/Brano del recap/);
    assert.match(await stage.innerText(),/#2/);
    assert.ok(await stage.locator(".recap-story-content").evaluate(el=>el.scrollWidth<=el.clientWidth+1&&document.documentElement.scrollWidth<=document.documentElement.clientWidth+1),"the comparison cards fit iPhone viewport");
    await tap("recapClose");
    assert.deepEqual(errors,[]);
    console.log("OK WebKit / iPhone 13: rapido skip, audio nativo continuo, swipe, mute, ripresa lettore, recupero autoplay, layout e comandi di sistema simulati");
  }finally{await browser.close();}
}
run().catch(e=>{console.error(e);process.exitCode=1;}).finally(()=>server.close());
