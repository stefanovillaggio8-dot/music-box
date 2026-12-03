"use strict";
const fs=require("node:fs"),assert=require("node:assert/strict"),{test}=require("node:test");
const app=fs.readFileSync("app.js","utf8");
const code=app.slice(app.indexOf("  let _recapAuto="),app.indexOf("  function _recapCover("));
function setup(){
 let hidden=false,clock=0,callbacks=new Map(),progress="",step=0;
 const stage={hidden:false},button={setAttribute(){},textContent:""},current={style:{setProperty:(k,v)=>progress=v}};
 const doc={hidden:false};
 const api=new Function("doc","stage","button","current","callbacks", "let _recapStories=[{theme:'intro'},{theme:'time'},{theme:'end'}],_recapStep=0,id=0;const document=doc,$=s=>s==='recapPanel'?stage:s==='recapAutoToggle'?button:{querySelector:()=>current}; const requestAnimationFrame=f=>{callbacks.set(++id,f);return id},cancelAnimationFrame=i=>callbacks.delete(i);function _recapMostraStory(i){_recapStep=i;_recapStartClock(true);}"+code+"return {auto:_recapSetAuto,step:()=>_recapStep,elapsed:()=>_recapElapsed,hold:v=>{_recapHold=v;_recapStartClock()},start:_recapStartClock,duration:_recapDuration,share:_recapTestoCondivisione};")(doc,stage,button,current,callbacks);
 const frame=()=>{clock+=100;const fns=[...callbacks.values()];callbacks.clear();for(const f of fns)f(clock);};
 return {api,doc,stage,frame,progress:()=>progress};
}
test("automatic stories pause on hold or background and stop on final card",()=>{
 const x=setup();x.api.auto(true);for(let i=0;i<35;i++)x.frame();assert.equal(x.api.step(),0);
 x.api.hold(true);const before=x.api.elapsed();for(let i=0;i<100;i++)x.frame();assert.equal(x.api.elapsed(),before);
 x.api.hold(false);for(let i=0;i<35;i++)x.frame();assert.equal(x.api.step(),1);
 x.doc.hidden=true;x.frame();const frozen=x.api.elapsed();for(let i=0;i<100;i++)x.frame();assert.equal(x.api.elapsed(),frozen);
 x.doc.hidden=false;x.api.start();for(let i=0;i<90;i++)x.frame();assert.equal(x.api.step(),2);for(let i=0;i<100;i++)x.frame();assert.equal(x.api.step(),2);
});
test("share text exposes only selected recap summary",()=>{const x=setup(),s=x.api.share({anno:2026,secondi:600,topBrani:[{titolo:"Favola",artista:"Modà"}],topArtisti:[{titolo:"Modà"}]});assert.match(s,/10 minuti/);assert.match(s,/Favola — Modà/);});
