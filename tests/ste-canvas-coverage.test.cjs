"use strict";
const fs=require("node:fs"),vm=require("node:vm"),assert=require("node:assert/strict"),{test}=require("node:test");
const app=fs.readFileSync("app.js","utf8");
const immersive=fs.readFileSync("immersive.js","utf8");
const context={
  window:{},URL,eligible:true,profile:"Ste",
  document:{readyState:"loading",addEventListener:()=>{},getElementById:()=>null,baseURI:"https://box.example/app/"},
  location:{origin:"https://box.example"}
};
context.window.MusicBoxBridge={profile:()=>context.profile,canUsePersonalCanvas:()=>context.eligible};
const catalog=immersive.replace(/\}\)\(\);\s*$/,"window.canvasTest={canvasFor,steCloudLoops};})();");
vm.runInNewContext(catalog,context);
const {canvasFor,steCloudLoops}=context.window.canvasTest;
test("all eight ready Ste cloud recordings bind exactly and retain the same Canvas after promotion",()=>{
  assert.equal(Object.keys(steCloudLoops).length,8);
  for(const [id,slug] of Object.entries(steCloudLoops)){
    const cloud={id:"yt-"+id,file:"cloud/youtube-"+id+".mp3",source:"cloud-audio"};
    const published={id:"b-youtube-"+id,file:"songs/youtube-"+id+".mp3"};
    const url="https://box.example/app/immersive-loops/"+slug+".mp4?v=1";
    assert.equal(canvasFor(cloud)?.url,url);assert.equal(canvasFor(published)?.url,url);
    assert.equal(canvasFor({...cloud,source:"youtube-link"}),null);
    assert.equal(canvasFor({...cloud,file:"cloud/youtube-wrong.mp3"}),null);
    assert.ok(fs.statSync("immersive-loops/"+slug+".mp4").size>1000);
  }
  assert.equal(canvasFor({id:"yt-S8oUoa0pwpo",file:"cloud/youtube-S8oUoa0pwpo.mp3",source:"cloud-audio"}),null);
});
test("Sintetico gets only the new loop; Filmografo stays on its existing original animation",()=>{
  const synth={id:"b-track-30",file:"songs/track-30.mp3",title:"Sintetico",artist:"Kid Yugi"};
  assert.match(canvasFor(synth).url,/sintetico-notturno\.mp4\?v=1$/);
  assert.equal(canvasFor({...synth,title:"Un altro brano"}),null);
  const film={id:"b-track-27",file:"songs/track-27.mp3",title:"Il Filmografo",artist:"Kid Yugi"};
  assert.equal(canvasFor(film),null);
  const scene=fs.readFileSync("immersive-scenes.js","utf8");
  assert.match(scene,/"b-track-27":\["songs\/track-27\.mp3","Il Filmografo","Kid Yugi","film","jade","push"\]/);
  context.eligible=false;assert.equal(canvasFor(synth),null);context.eligible=true;
  context.profile="Diego";assert.equal(canvasFor(synth),null);context.profile="Ste";
  assert.match(app,/_nascostiDallePlaylist\(\)\.has\(id\)/);
});
