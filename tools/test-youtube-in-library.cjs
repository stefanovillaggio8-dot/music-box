#!/usr/bin/env node
"use strict";
const fs=require("node:fs"),vm=require("node:vm"),assert=require("node:assert/strict");
const src=fs.readFileSync("app.js","utf8");
const page=fs.readFileSync("index.html","utf8");
const start=src.indexOf("  function _ytAggiornaVociLibreria(entries, owner, draw=false) {");
const end=src.indexOf("  async function loadAll(",start);
assert(start>0&&end>start,"Missing link-to-library mapping function");
const calls=[];
const ctx={
 tracks:[{id:"b-track-2",title:"Existing MP3",file:"songs/track-2.mp3",builtin:true}],
 profile:"Ste",PALETTE:["gradient"],BUILTIN:[],
 _ytForeignCopiesByOwner:Object.create(null),
 _ytCloudFetchState:Object.create(null),
 _branoEliminato:()=>false,
 _dataAggiuntaBrano:()=>null,
 applicaRinomine(){},_programmaTestiKaraoke(){},
 render(){calls.push("render")},
};
const mapper=vm.runInNewContext("("+src.slice(start,end).trim()+")",ctx);
mapper([{video_id:"75qIYkMUGVE",title:"Video YouTube",status:"failed"},
        {video_id:"75qIYkMUGVE",title:"Duplicate",status:"failed"},
        {video_id:"bad-id",title:"Invalid",status:"queued"}],"Ste",true);
assert.equal(ctx.tracks.length,2);
assert.equal(ctx.tracks[0].id,"yt-75qIYkMUGVE");
assert.equal(ctx.tracks[0].source,"youtube-link");
assert.equal(ctx.tracks[0].builtin,true);
assert.equal(ctx.tracks[0].url,"");
assert.equal(ctx.tracks[0].profile,"Ste");
assert.equal(ctx.tracks[1].id,"b-track-2");
assert.equal(calls.length,1);
mapper([{video_id:"aabbccddeef",status:"queued"}],"Emanuele",true);
assert.equal(ctx.tracks[0].id,"yt-75qIYkMUGVE","Do not mix profiles");
assert.equal(calls.length,1);
ctx.tracks.push({id:"b-youtube-new",file:"songs/youtube-75qIYkMUGVE.mp3"});
mapper([{video_id:"75qIYkMUGVE",status:"completed"}],"Ste");
assert.equal(ctx.tracks.filter(x=>x.youtubeId).length,0,"Use real MP3 if available");
mapper([{video_id:"S8oUoa0pwpo",requested_title:"Kid Yugi - Sentire La Musica (Visual)",
  artist:"Kid Yugi",track_title:"Sentire La Musica",status:"queued"}],"Ste");
assert.equal(ctx.tracks[0].artist,"Kid Yugi","Must keep artist separate from title");
assert.equal(ctx.tracks[0].title,"Sentire La Musica","Must remove Visual suffix in library");
assert(!ctx.tracks[0].title.includes("Kid Yugi"),"No artist duplication in the title");
const loadStart=src.indexOf('      const _nomeYT=String(profile||DEFAULT_PROFILE);');
const loadEnd=src.indexOf('    } catch (_)',loadStart);
assert.ok(loadStart>0&&loadEnd>loadStart,'Missing profile load adapter');
const load=vm.runInNewContext('(async()=>{'+src.slice(loadStart,loadEnd)+'})',{
  profile:'Ste',DEFAULT_PROFILE:'Ste',get localFirst(){return localFirst;},forceRemote:true,stillCurrent:()=>valid,
  LS:{get:(key,fallback)=>{assert.equal(key,'mb.youtube.links.Ste');return ['cached'];}},
  _ytBraniDalCloud:async(owner,force)=>{events.push('cloud:'+owner+':'+force);return ['remote'];},
  _ytCopieDaAltriProfili:async(owner,force)=>events.push('copies:'+owner+':'+force),
  _ytAggiornaVociLibreria:(rows,owner,draw)=>events.push('apply:'+owner+':'+draw+':'+rows[0])
});
let localFirst=true,valid=true;
const events=[];
(async()=>{
  await load();
  assert.deepEqual(events,['apply:Ste:false:cached'],'Local-first must not use the network');
  localFirst=false; events.length=0;
  await load();
  assert.deepEqual(events,['cloud:Ste:true','copies:Ste:true','apply:Ste:false:remote']);
  valid=false;events.length=0;await load();
  assert.deepEqual(events,['cloud:Ste:true'],'an obsolete scope never queries other profiles or applies results');
})().catch(err=>{console.error(err);process.exitCode=1;});
assert(src.includes('_ytAggiornaVociLibreria(previous,selected,true)'));
assert(src.includes('if (t.source==="youtube-link" && t.youtubeId)'));
assert(src.includes('list=list.filter(t=>!t.youtubeId&&!!t.url)'),
       'Auto-next must skip unfinished YouTube imports and songs without usable audio');
assert(/const rowStates=displayed\.map\(t=>\(\{[\s\S]{0,180}cached:isCached\(t\)/.test(src),
       'Per-row render state must use the same protected download check');
assert(/if \(t\.url && !t\.youtubeId && !t\.preview && !rowState\.cached &&[\s\S]{0,1100}cacheOneTrack\(t, cloud\)/.test(src),
       'Only uncached playable non-YouTube audio may offer an offline download');
assert(src.includes('if(!t.youtubeId) {'));
assert(!page.includes('id="btnMieiVideoYT"'));
const appScripts=[...page.matchAll(/<script src="(app\.js\?[^"]+)"><\/script>/g)];
assert.equal(appScripts.length,1,"Exactly one versioned app script is required");
const appUrl=new URL(appScripts[0][1].replace(/&amp;/g,"&"),"https://musicbox.invalid/");
const release=JSON.parse(fs.readFileSync("versione.json","utf8")).versione;
assert.match(release,/^\d+\.\d+$/);
assert.equal(appUrl.searchParams.get("v"),release.replace(".",""),"App script does not use the published version");
for(const [key,value] of appUrl.searchParams){
  assert(["v","words","room"].includes(key)&&/^\d+$/.test(value)&&appUrl.searchParams.getAll(key).length===1,
         "Unexpected app script cache parameter");
}
console.log("OK: YouTube appears in the actual library, instantly and after reload; profile isolation, dedupe, playback routing, no fake MP3/offline.");
