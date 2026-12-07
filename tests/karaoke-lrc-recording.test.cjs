"use strict";
const {test}=require("node:test"),assert=require("node:assert/strict"),fs=require("node:fs");
const app=fs.readFileSync("app.js","utf8");
require("../word-karaoke.js");const engine=globalThis.MusicBoxWordKaraoke;
test("LRC adjustment, repeats, sorting and blank pauses use actual source cues",()=>{
 const rows=engine.parseLrc("[00:05.00][00:13] Repeat\r\n[offset:-250]\r\n[00:02.30] First\r\n[00:06.60]\r\n[00:88] invalid");
 assert.deepEqual(rows,[{t:2.55,text:"First"},{t:5.25,text:"Repeat"},{t:6.85,text:""},{t:13.25,text:"Repeat"}]);
});
test("Enhanced LRC shifts each measured word and preserves blank phrase boundaries",()=>{
 const rows=engine.parseLrc("[offset:+250]\n[00:04.25]<00:04.30>Here <00:04.60>again<00:05.00>\n[00:09.80]\n[00:12]After the pause");
 assert.equal(rows[0].t,4.05);assert.equal(rows[0].end,4.75);
 assert.deepEqual(rows[0].words.map(w=>w.t),[4.05,4.35]);
 assert.equal(rows[1].text,"");assert.equal(rows[2].t,11.75);
 assert.equal(engine.parseLrc("[offset:+2000]\n[00:00.01]<00:00.01>F <00:00.10>G<00:00.40>")[0].words,undefined);
});
test("edition recognition distinguishes live, remixes and timing changes without misreading ordinary titles",()=>{
 const from=app.indexOf("  function _edizioneKaraoke"),to=app.indexOf("  async function findLyrics",from);
 const classify=new Function("normText",app.slice(from,to)+"return _edizioneKaraoke;")(s=>s.toLowerCase().replace(/[^a-z0-9]+/g," ").trim());
 assert.equal(classify("Live Is Life"),"");
 assert.equal(classify("Song [Live at Wembley]"),"live at wembley");
 assert.equal(classify("Song / Acoustic"),"acoustic");
 assert.equal(classify("Song (Madeon Remix)"),"madeon remix");
 assert.notEqual(classify("Song (Skrillex Remix)"),classify("Song (Madeon Remix)"));
 assert.equal(classify("Song (feat. Another Artist)"),"");
 assert.equal(classify("Song (2011 Remaster)"),"");
 assert.match(app,/_edizioneKaraoke\(j\.trackName\)!==edition/);
});
test("provider selection binds timings to the playing edition and rejects a different running length",async()=>{
 const from=app.indexOf("  function _edizioneKaraoke"),to=app.indexOf("  async function findCoverLocal",from);
 const setup=new Function("fetchConScadenza","engine","pilot",`
   const window={MusicBoxWordKaraoke:engine},audio={duration:184},currentId="song",karaokeIndex={};
   let _lrclibNonPrimaDi=0;
   const normText=s=>String(s||"").toLowerCase().replace(/[^a-z0-9]+/g," ").trim();
   const normKey=s=>normText(s).replace(/ /g,"");
   const titleCompatible=(a,b)=>a.toLowerCase().startsWith("song")&&b.toLowerCase().startsWith("song");
   const _titoloPulitoPerTesti=(_,t)=>t,tokenOverlap=()=>1,artistaSimile=()=>true;
   const _haTempiParole=engine.hasWordTiming,parseSynced=engine.parseLrc,syncedToText=()=>"",_gestisciPausaLrclib=()=>false;
   const _attendiLrclib=()=>{},_karaokePilotaSte=()=>pilot;
   ${app.slice(from,to)}
   return findLyrics;
 `);
 const result=(trackName,duration,label)=>({trackName,duration,artistName:"Artist",plainLyrics:label,
   syncedLyrics:"[00:04] One\n[00:08] Two\n[00:12] Three"});
 const records=[result("Song (Madeon Remix)",184,"remix"),result("Song",188.1,"other length"),
   result("Song (Live at Wembley)",184,"live"),result("Song",184.1,"studio")];
 const get=setup(async()=>({ok:true,json:async()=>records}),engine,true);
 const options={trackId:"song",syncedOnly:true};
 assert.equal((await get("Artist","Song",options)).text,"studio");
 assert.equal((await get("Artist","Song (Live at Wembley)",options)).text,"live");
 assert.equal(await get("Artist","Song (Skrillex Remix)",options),null);
});

test('enhanced and phrase parser use legacy behavior except for active Ste, including after switching',()=>{
 const from=app.indexOf("  function _karaokePilotaSte"),to=app.indexOf("  function _righeTestoConParole",from);
 const setup=new Function('window',app.slice(from,to)+`let profile='Ste';return {
   parse:parseSynced,setProfile:value=>{profile=value}
 };`);
 const api=setup({MusicBoxWordKaraoke:engine});
 const source='[offset:+250]\n[00:04][00:13] Repeat\n[00:02] Start';
 assert.deepEqual(api.parse(source),[{t:1.75,text:'Start'},{t:3.75,text:'Repeat'},{t:12.75,text:'Repeat'}]);
 for(const owner of ['Diego','Emanuele','Damiano','Thomas','Unknown']){
   api.setProfile(owner);assert.deepEqual(api.parse(source),[{t:4,text:'[00:13] Repeat'},{t:2,text:'Start'}]);
 }
 api.setProfile('Ste');assert.equal(api.parse(source)[0].t,1.75);
});
test("Ste stores improved lyric timings under a separate ID and other profiles still resolve their legacy row",async()=>{
 const resolve=app.slice(app.indexOf("  function _testoLocaleVerificato("),app.indexOf("  function _haTempiParole("));
 const write=app.slice(app.indexOf("  function _salvaTestoPilotaSte("),app.indexOf("  // A foreground, rate-limited upgrade"));
 const api=new Function(`
   const writes=[],localLyrics={song:{text:'legacy'}},_testiKaraokeSte=Object.create(null),db=true;
   const _PREFISSO_KARAOKE_STE='karaoke-ste-v1:',dbPutLyrics=async entry=>writes.push(entry);
   let profile='Ste';const _karaokePilotaSte=()=>profile==='Ste';
   const _testoAppartieneAlBrano=(_,entry)=>!!entry;
   ${resolve}\n${write}
   return {resolve:_testoLocaleVerificato,write:_salvaTestoPilotaSte,switchTo:owner=>{profile=owner},writes};
 `)();
 await api.write('song',{id:'song',text:'refined'});
 assert.deepEqual(api.writes,[{id:'karaoke-ste-v1:song',text:'refined'}]);
 assert.equal(api.resolve('song').text,'refined');
 for(const owner of ['Diego','Damiano','Thomas','Emanuele','Unknown']){
   api.switchTo(owner);assert.equal(api.resolve('song').text,'legacy');
 }
 api.switchTo('Ste');assert.equal(api.resolve('song').text,'refined');
});
