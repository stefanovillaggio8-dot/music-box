import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import vm from "node:vm";

const code=readFileSync(new URL("../app.js",import.meta.url),"utf8");
const id="a".repeat(40), sourceLink="https://open.spotify.com/playlist/"+"A".repeat(22), track="1YegteVYwNgUU3s702praI";
const saved={id,link:sourceLink,origin:"spotify-embed",total:3,received:3,state:"ready",created:1,title:"Playlist di prova"};
const entry={id:"b-track-1409",file:"songs/track-1409.mp3",spotifyId:track,profile:"Ste"};
const moreTrack="2eTGVZQNS8JTFJbJBeuicV", offTrack="5RTePJhUghQZNhUF9MsI5a";
const rows=()=>[{position:1,id:track},{position:2,id:track},{position:3,id:track}];
const slice=(a,b)=>{const first=code.indexOf(a);return first<0?"":code.slice(first,code.indexOf(b,first+1));};
function setup(input={}){
  const fresh={Ste:{favs:["keep"],playlists:[{id:"pl-old",name:"Playlist di prova",tracks:["old"]}]},Other:{playlists:[{id:"other"}]}};
  let savedState=structuredClone(fresh), writes=0, checks=0, lookups=0, messages=[];
  let active=true;
  const proofReads=[];
  const pages=[], content=[];
  const node=type=>({type,children:[],textContent:"",append(...children){this.children.push(...children);}});
  const status={set textContent(v){messages.push(v);content.length=0;},append(el){content.push(el);}};
  const c={APP_VERSION:"6.837",AbortController,AbortSignal,setTimeout,clearTimeout,profile:"Ste",
    _urlDelBrano:match=>input.chosenURL||"https://raw.githubusercontent.com/stefanovillaggio8-dot/music-box-brani/main/"+match.file,
    fetch:async (url,options)=>{
      proofReads.push(url);
      assert.equal(options.credentials,"omit");
      if(url.includes("spotify-reuse-audio-proof.json"))return {
        ok:!input.noIndex,json:async()=>({version:1,files:{"1409":[input.proofSHA||"a".repeat(40),input.measured??33360]}})
      };
      assert.equal(url,"https://api.github.com/repos/stefanovillaggio8-dot/music-box-brani/git/trees/main?recursive=1");
      return {ok:!input.proofDown,json:async()=>({truncated:!!input.truncated,tree:[{path:"songs/track-1409.mp3",type:"blob",sha:input.currentSHA||"a".repeat(40)}]})};
    },playlists:[],_statoInMemoria:null,_pcBatchActive:()=>active,LS:{
    get:()=>structuredClone(savedState),set:(_,value)=>{writes++;if(input.rejectWrite)return false;savedState=structuredClone(value);return true;}
  },_pcSpotifyValidId:id=>typeof id==="string"&&/^[A-Za-z0-9]{22}$/.test(id),
    _pcFindExactSpotifyMatches:(_,id)=>{lookups++;return id===offTrack?[{...entry,id:'b-track-42',file:'songs/track-42.mp3'}]:id!==track?[]:input.ambiguous?[entry,{...entry,id:"conflict"}]:[{...entry,builtin:true}];},
    _cloudAudioAvailable:async match=>{checks++;if(input.switchProfile)active=false;return !input.noAudio&&match.id!=='b-track-42';},
    _pcSyncCall:async(_owner,_key,action,args)=>{
      assert.equal(action,"plan-read");
      assert.equal(args.id,id);
      pages.push(args.page);
      await input.pause?.(args.page);
      if(input.pages) {
        const next=args.page<input.pages.length-1?args.page+1:null;
        return {plan:{...saved,...input.plan,...input.changed},tracks:input.pages[args.page],next};
      }
      assert.equal(args.page,0);
      return {plan:{...saved,...input.changed},tracks:input.rows??rows(),next:null};
    },
    _aggiornaBadgePlaylist(){},_disegnaLinguettePlaylist(){},render(){},toast(){},
    $:()=>status,document:{createElement:node}
  };
  vm.runInNewContext(slice("  function _pcCanReuseSavedSpotifyPlaylist(","  async function _pcSpotifyPage(")
    +"\nthis.reuse=_pcReuseSavedSpotifyPlaylist;this.stop=_pcStopSavedSpotifyReuseCheck;",c);
  return {run:plan=>c.reuse("Ste","paired-test",plan??saved,{disabled:false}), stop:()=>c.stop(),
    read:()=>({data:savedState,writes,checks,lookups,messages,pages,content,proofReads})};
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

test("lists all missing positions across pages, keeps repeats and makes no writes",async()=>{
  const plan={...saved,total:8,received:8};
  const h=setup({plan,pages:[
    [{position:1,id:track},{position:2,id:moreTrack,title:"Non trovato <img>",artists:["Artista"]},
     {position:3,id:track},{position:4,id:offTrack,title:"File fuori linea",artists:["Esempio"]},
     {position:5,id:track},{position:6,id:track}],
    [{position:7,unavailable:true},{position:8,id:moreTrack,title:"Non trovato <img>",artists:["Artista"]}],
  ]});
  await h.run(plan);
  const r=h.read();
  assert.deepEqual(r.pages,[0,1]);
  assert.equal(r.writes,0);
  assert.equal(r.checks,2,"repeats check the same file only once");
  assert.match(r.messages.at(-1),/4\/8 voci disponibili.*4 mancanti.*Nessuna playlist/i);
  assert.equal(r.content[0].type,"details");
  const list=r.content[0].children.find(el=>el.type==="ul");
  assert.deepEqual(list.children.map(el=>el.textContent),[
    "Voce 2: Non trovato <img> · Artista (nessuna corrispondenza certa nella libreria)",
    "Voce 4: File fuori linea · Esempio (file audio non verificabile)",
    "Voce 7: Titolo non disponibile (voce non disponibile nell’elenco)",
    "Voce 8: Non trovato <img> · Artista (nessuna corrispondenza certa nella libreria)",
  ]);
});

test("a stopped in-flight reuse check cannot save or show stale results",async()=>{
  let begin,release;
  const started=new Promise(resolve=>{begin=resolve;});
  const waiting=new Promise(resolve=>{release=resolve;});
  const h=setup({pause:()=>{begin();return waiting;}});
  const run=h.run();
  await started;
  h.stop();
  release();
  await run;
  const r=h.read();
  assert.equal(r.writes,0);
  assert.equal(r.messages.at(-1),"");
  assert.deepEqual(r.content,[]);
});

test("a published exact-ID file with provably different duration is not added",async()=>{
  const h=setup({rows:rows().map(x=>({...x,durationMs:211000})),measured:33360});
  await h.run();
  const r=h.read();
  assert.equal(r.writes,0);
  assert.equal(r.checks,1);
  assert.equal(r.proofReads.length,2,"one compact proof and one tree lookup for the repeated asset");
  assert.ok(r.content[0].children[1].children.every(x=>x.textContent.includes("copia pubblicata 0:33, elenco 3:31")));
});
test("suspect stale proof and a failed tree lookup cannot silently approve a different version",async()=>{
  for(const args of [{currentSHA:"b".repeat(40)},{proofDown:true},{truncated:true}]){
    const h=setup({...args,rows:rows().map(x=>({...x,durationMs:211000}))});
    await h.run();
    const r=h.read();
    assert.equal(r.writes,0);
    assert.ok(r.content[0].children[1].children[0].textContent.includes("versione del file da verificare"));
    assert.doesNotMatch(r.content[0].children[1].children[0].textContent,/0:33/);
  }
});
test("close measurements do not fetch a repository tree or change playlist writes",async()=>{
  const h=setup({measured:206011,rows:rows().map(x=>({...x,durationMs:211000}))});
  await h.run();
  const r=h.read();
  assert.equal(r.writes,1);
  assert.equal(r.proofReads.length,1);
});

test("a temporarily unreadable proof shows the retry, without creating an unchecked playlist",async()=>{
  const h=setup({noIndex:true,rows:rows().map(x=>({...x,durationMs:211000}))});
  await h.run();
  const r=h.read();
  assert.equal(r.writes,0);
  assert.equal(r.proofReads.length,1);
  assert.ok(r.content[0].children[1].children[0].textContent.includes("verifica della durata non disponibile; riprova"));
});

test("a published recording proof never applies to a different playback route",async()=>{
  for(const chosenURL of ["songs/track-1409.mp3","https://home.example/songs/track-1409.mp3",
    "https://raw.githubusercontent.com/stefanovillaggio8-dot/music-box-brani/main/songs/bassi/track-1409.mp3"]){
    const h=setup({chosenURL,rows:rows().map(x=>({...x,durationMs:211000}))});
    await h.run();
    assert.equal(h.read().writes,1);
    assert.deepEqual(h.read().proofReads,[]);
  }
});
