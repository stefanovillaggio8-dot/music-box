import test from "node:test";
import assert from "node:assert/strict";
import {parseEmbedPlaylist,reconcilePlaylistSources,readEmbedPlaylist} from "../cloud/musicbox-sync/spotify-partial-preview.mjs";
const id="a".repeat(22), t="b".repeat(22), u="c".repeat(22);
const row=(id,title="Title")=>({uri:"spotify:track:"+id,title,subtitle:"Artist",duration:120000,isPlayable:true});
const html=(trackList,other={})=>'<script id="__NEXT_DATA__" type="application/json">'+JSON.stringify({props:{pageProps:{state:{data:{entity:{id,uri:"spotify:playlist:"+id,name:"Fixture",trackList,...other}}}}}})+'</script>';
test("partial embed retains ordered repeated IDs, hides artwork and never asserts the source total",()=>{
 const p=parseEmbedPlaylist(html([row(t),row(t),row(u,"Alt")]),id);
 assert.deepEqual(p.tracks.map(x=>[x.position,x.id]),[[1,t],[2,t],[3,u]]);
 assert.equal(p.complete,false);assert.equal(p.total,null);assert.equal(p.cover,"");
});
test("rejects foreign ID and cap overflow rather than publishing an incomplete plan as verified",()=>{
 assert.throws(()=>parseEmbedPlaylist(html([row(t)],{id:u}),id));
 assert.throws(()=>parseEmbedPlaylist(html(Array(101).fill(row(t))),id));
});
test("copy-only and ambiguous repeat rows never become source slots",()=>{
 const p=parseEmbedPlaylist(html([row(t),row(t),row(u,"Alt")]),id);
 const c=reconcilePlaylistSources(p,[{title:"Title",artist:"Artist",durationMs:120000},{title:"Alt",artist:"Artist",durationMs:120000},{title:"Unknown",artist:"Other",durationMs:120000}]);
 assert.equal(c.corroborated.length,1);assert.equal(c.corroborated[0].embedPosition,3);
 assert.deepEqual(c.copyOnly.map(x=>[x.copyPosition,x.originalPosition,x.status]),[[1,null,"ambiguous"],[3,null,"unplaced"]]);
 assert.equal(p.tracks.length,3);
});
test("runtime performs one exact Embed read without cookies, publication, redirects or paging",async()=>{
 let requests=0;
 const p=await readEmbedPlaylist(id,{fetchImpl:async(url,init)=>{
  requests++;
  assert.equal(url,"https://open.spotify.com/embed/playlist/"+id);
  assert.equal(init.redirect,"manual");assert.equal(init.credentials,"omit");
  return new Response(html([row(t)]),{headers:{"content-type":"text/html; charset=utf-8"}});
 }});
 assert.equal(requests,1);assert.deepEqual(p.tracks.map(x=>x.id),[t]);
});
test("an Embed redirect is rejected without following its destination",async()=>{
 let requests=0;
 await assert.rejects(readEmbedPlaylist(id,{fetchImpl:async()=>{
  ++requests;
  return new Response(null,{status:302,headers:{location:"https://open.spotify.com/alternative"}});
 }}),/Embed unavailable/);
 assert.equal(requests,1);
});
