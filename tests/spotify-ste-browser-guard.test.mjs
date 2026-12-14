import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";

const html=readFileSync(new URL("../index.html",import.meta.url),"utf8");
const init=[...html.matchAll(/<script>([\s\S]*?)<\/script>/gu)][0]?.[1];
const state="mbste1."+"t".repeat(43), page="https://stefanovillaggio8-dot.github.io/music-box/";
function callback(query,pending){
  let clean=null;
  const reads=[],changes=[];
  const window={};
  vm.runInNewContext(init,{URL,window,location:{href:page+query},history:{replaceState:(_a,_b,u)=>{clean=u;}},sessionStorage:{
    getItem:k=>{reads.push(k);return pending;},removeItem:k=>changes.push(k),
    setItem:()=>{throw Error("Callback cannot persist the code");},
  }});
  return {handler:window.MusicBoxSteOAuthReturn,clean,reads,changes};
}
test("Ste callback strips query before legacy code, captures once in the same tab, and preserves unrelated query",()=>{
  const result=callback("?code=only-once&state="+state+"&ui=keep",state);
  assert.equal(result.clean,"/music-box/?ui=keep");
  assert.deepEqual(result.reads,["mb.ste.spotify.state.v1"]);
  assert.deepEqual(result.changes,result.reads);
  assert.equal(result.handler.handled,true);
  assert.equal(result.handler.take().code,"only-once");
  assert.equal(result.handler.take(),null);
});
test("unguarded or mixed callbacks cannot go through; the legacy callback remains distinct",()=>{
  for(const [query,pending] of [["?state="+state+"&code=only-once",null],["?state="+state+"&code=only-once&error=server_error",state],["?state="+state+"&code=a&code=b",state]]){
    const result=callback(query,pending);
    assert.equal(result.clean,"/music-box/");
    assert.equal(result.handler.take(),null);
  }
  const exact=callback("?state="+state+"&error=access_denied",state);
  assert.equal(exact.handler.take().denied,true);
  const old=callback("?state=old&code=legacy",null);
  assert.equal(old.clean,null);
  assert.equal(old.handler,undefined);
});

test("the actual service-worker navigation branch never caches or serves an old OAuth shell",async()=>{
  const text=readFileSync(new URL("../sw.js",import.meta.url),"utf8");
  const a=text.indexOf("  // A consent return is never a cache key");
  const b=text.indexOf("  /* Le canzoni",a);
  assert.ok(a>=0&&b>a);
  const fn=new vm.Script("(async function(event,url){"+text.slice(a,b)+"})");
  for(const online of ["new","old","offline"]){
    let returned, opts, requests=0;
    const u=new URL(page+"?code=synthetic-code&state="+state);
    const isolate=fn.runInNewContext({Response,Headers,AbortSignal,
      caches:new Proxy({},{get(){throw Error("OAuth must never consult Cache Storage");}}),
      fetch:async(_req,init)=>{requests++;opts=init;if(online==="offline")throw Error("offline");
        return new Response(online==="new"?html:"<!doctype html>older shell",{headers:{"content-type":"text/html"}});}
    });
    await isolate({request:{mode:"navigate"},respondWith:v=>{returned=v;}},u);
    const r=await returned;
    assert.equal(r.status,online==="new"?200:503);
    assert.equal(r.headers.get("cache-control"),"no-store");
    assert.equal(r.headers.get("referrer-policy"),"no-referrer");
    assert.equal(opts.cache,"no-store");
    assert.equal(requests,1);
  }
  assert.match(text,/MB_STE_OAUTH_GUARD_V1/);
  const app=readFileSync(new URL("../app.js",import.meta.url),"utf8");
  const uiGuard=app.indexOf("if(!await _pcSteSpotifyHasGuard())"), begin=app.indexOf('_pcSyncCall("Ste",key,"spotify-ste-start")');
  assert.ok(uiGuard>=0&&begin>uiGuard);
});
