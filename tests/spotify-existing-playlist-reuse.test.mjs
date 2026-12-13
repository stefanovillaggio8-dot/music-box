import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import vm from "node:vm";

const code=readFileSync(new URL("../app.js",import.meta.url),"utf8");
const id="a".repeat(40), sourceLink="https://open.spotify.com/playlist/"+"A".repeat(22), track="1YegteVYwNgUU3s702praI";
const saved={id,link:sourceLink,origin:"spotify-embed",total:3,received:3,state:"ready",created:1,title:"Playlist di prova"};
const entry={id:"b-track-1409",file:"songs/track-1409.mp3",spotifyId:track,profile:"Ste"};
const rows=()=>[{position:1,id:track},{position:2,id:track},{position:3,id:track}];
const slice=(a,b)=>{const first=code.indexOf(a);return first<0?"":code.slice(first,code.indexOf(b,first+1));};
function setup(input={}){
  const fresh={Ste:{favs:["keep"],playlists:[{id:"pl-old",name:"Playlist di prova",tracks:["old"]}]},Other:{playlists:[{id:"other"}]}};
  let savedState=structuredClone(fresh), writes=0, checks=0, lookups=0, messages=[];
  let active=true;
  const c={profile:"Ste",playlists:[],_statoInMemoria:null,_pcBatchActive:()=>active,LS:{
    get:()=>structuredClone(savedState),set:(_,value)=>{writes++;if(input.rejectWrite)return false;savedState=structuredClone(value);return true;}
  },_pcSpotifyValidId:id=>typeof id==="string"&&/^[A-Za-z0-9]{22}$/.test(id),
    _pcFindExactSpotifyMatches:(_,id)=>{lookups++;return id!==track?[]:input.ambiguous?[entry,{...entry,id:"conflict"}]:[entry];},
    _cloudAudioAvailable:async()=>{checks++;if(input.switchProfile)active=false;return !input.noAudio;},
    _pcSyncCall:async(_owner,_key,action,args)=>{
      assert.equal(action,"plan-read");
      assert.deepEqual(JSON.parse(JSON.stringify(args)),{id,page:0});
      return {plan:{...saved,...input.changed},tracks:input.rows??rows(),next:null};
    },
    _aggiornaBadgePlaylist(){},_disegnaLinguettePlaylist(){},render(){},toast(){},
    $:()=>({set textContent(v){messages.push(v);}})
  };
  vm.runInNewContext(slice("  function _pcCanReuseSavedSpotifyPlaylist(","  async function _pcSpotifyPage(")
    +"\nthis.reuse=typeof _pcReuseSavedSpotifyPlaylist==='function'&&_pcReuseSavedSpotifyPlaylist;",c);
  return {run:plan=>c.reuse("Ste","paired-test",plan??saved,{disabled:false}),
    read:()=>({data:savedState,writes,checks,lookups,messages})};
}
test("a complete saved Spotify plan creates an additive local playlist with intentional repeats and never copies audio",async()=>{
  const h=setup();
  await h.run(); await h.run();
  const r=h.read();
  assert.equal(r.writes,1);
  assert.equal(r.checks,1);
  assert.deepEqual(r.data.Ste.favs,["keep"]);
  assert.deepEqual(r.data.Other.playlists,[{id:"other"}]);
  assert.deepEqual(r.data.Ste.playlists[0].tracks,["old"]);
  assert.deepEqual(r.data.Ste.playlists[1],{id:"pl-pc2-reuse-"+id,name:"Playlist di prova (2)",tracks:[entry.id,entry.id,entry.id]});
  assert.match(r.messages.join(" "),/solo su questo dispositivo|su questo dispositivo/i);
});
test("gap, unavailable or ambiguous recording, changed plan, unreadable file and profile switch never create a partial playlist",async()=>{
  for(const args of [{rows:[...rows().slice(0,2),{position:8,id:track}]},{rows:[{position:1,unavailable:true},...rows().slice(1)]},
    {changed:{created:2}},{ambiguous:true},{noAudio:true},{switchProfile:true}]){
    const h=setup(args);await h.run();assert.equal(h.read().writes,0,JSON.stringify(args));
  }
  const h=setup({rejectWrite:true});await h.run();
  assert.equal(h.read().data.Ste.playlists.length,1);
  assert.match(h.read().messages.join(" "),/salvare/);
});
