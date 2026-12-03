"use strict";
const fs=require("node:fs"),assert=require("node:assert/strict"),{test}=require("node:test");
const app=fs.readFileSync("app.js","utf8");
const h=app.indexOf("  let _ultimoCronometro=null"),j=app.indexOf("  function updateProgressUI(",h);
assert.ok(h>=0&&j>h);
function fixture(){
  const player={currentTime:42.2,duration:190,ended:false};
  const api=new Function("player",`let audio=player,currentId="A",now=1000;
    const Date={now:()=>now},_usaControlliNativiIos=()=>true,totalDuration=()=>audio.duration;
    `+app.slice(h,j)+`return {read:_leggiCronometro,hold:_mantieniCronometroRipresa,clear:_azzeraCronometroRipresa,
       tick:ms=>now+=ms,next:()=>currentId="B",replace:p=>audio=p};`)(player);
  return {player,api};
}
test("a same-song pause and resume keeps the confirmed display through brief zero/unknown metadata",()=>{
  const {player,api}=fixture();
  api.read(42.2,190);api.hold(undefined,true);
  player.currentTime=0;player.duration=NaN;
  api.tick(9000);
  assert.deepEqual(api.read(0,NaN),{t:42.2,d:190,held:true});
  api.hold();
  assert.deepEqual(api.read(.1,NaN),{t:42.2,d:190,held:true});
  assert.equal(player.currentTime,0,"presentation never rewrites audio");
  assert.deepEqual(api.read(42.5,190),{t:42.5,d:190});
  assert.deepEqual(api.read(0,0),{t:42.5,d:190,held:true},"a late metadata event must not reset");
});
test("a real backward seek/repeat bypasses the held estimate",()=>{
  const {api}=fixture();api.read(42.2,190);api.hold();api.clear();
  assert.deepEqual(api.read(0,190),{t:0,d:190});
});
test("hold has a bounded lifetime and never crosses a song or decoder",()=>{
  const a=fixture().api;a.hold();a.tick(3601);assert.deepEqual(a.read(.1,180),{t:.1,d:180});
  const b=fixture().api;b.hold();b.next();assert.deepEqual(b.read(0,150),{t:0,d:150});
  const c=fixture().api;c.hold();c.replace({ended:false});assert.deepEqual(c.read(0,0),{t:0,d:0});
});
