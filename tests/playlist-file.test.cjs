"use strict";
const { test }=require("node:test");
const assert=require("node:assert/strict");
const {parse}=require("../playlist-file.js");

test("native Account Data JSON preserves playlist and track order and never treats listening time as a duration",()=>{
  const uri="spotify:track:76psMBJ2hckeIVMvENeXez";
  const a={track:{trackName:"Titolo, uno",artistName:"É artista",albumName:"Disco",trackUri:uri},msPlayed:9000};
  const b={track:null,episode:{episodeName:"Podcast"},localTrack:null};
  const raw={playlists:[{name:"Prima",items:[a,b,a]},{name:"Seconda",items:[a]}]};
  const out=parse(JSON.stringify(raw),{filename:"Playlist1.json"});
  assert.equal(out.origin,"spotify");
  assert.deepEqual(out.playlists.map(p=>p.title),["Prima","Seconda"]);
  const track={title:"Titolo, uno",artists:["É artista"],album:"Disco",id:uri.slice(14),durationMs:0};
  assert.deepEqual(out.playlists[0].tracks,[track,{unavailable:true},track]);
});

test("table supports CSV escape, BOM, Unicode, newline, TAB, and durations supplied by the file",()=>{
  const data='\ufeffTitolo;Artista;Durata\r\n"Una ""virgola"", sì";Artista;4:02.5\r\n"Un\nritorno";Altra;\r\n';
  const out=parse(data,{filename:"Scelta.csv"});
  assert.equal(out.origin,"manual");
  assert.deepEqual(out.playlists[0].tracks,[
    {title:'Una "virgola", sì',artists:["Artista"],durationMs:242500},
    {title:"Un\nritorno",artists:["Altra"],durationMs:0}]);
  assert.equal(parse("Track Name\tArtist Name(s)\tDuration Seconds\r\nSong\tBand\t4.5",{filename:"x.tsv"})
    .playlists[0].tracks[0].durationMs,4500);
});

test("Spotify CSV and Web API-shaped data are never classified as independent",()=>{
  const out=parse("Track URI,Track Name,Artist Name(s),Duration (ms)\nspotify:track:76psMBJ2hckeIVMvENeXez,Song,Band,260000",
    {filename:"list.csv"});
  assert.equal(out.origin,"spotify");
  assert.equal(out.playlists[0].tracks[0].durationMs,260000);
  const api={origin:"manual",name:"Test",external_urls:{spotify:"https://open.spotify.com/playlist/76psMBJ2hckeIVMvENeXez?si=test"},
    tracks:{items:[{track:{name:"Item",artists:[{name:"Band"}],duration_ms:260000}}]}};
  const p=parse(JSON.stringify(api),{filename:"list.json"});
  assert.equal(p.origin,"spotify");
  assert.equal(p.playlists[0].spotifyLink,"https://open.spotify.com/playlist/76psMBJ2hckeIVMvENeXez");
});

test("rejects malformed or oversized files instead of silently shifting order or mapping history",()=>{
  assert.throws(()=>parse("Title,Artist\nMissing"),/colonne/);
  assert.throws(()=>parse("Title,Artist\n\"Open,Band"),/Virgolette/);
  assert.throws(()=>parse(JSON.stringify([{trackName:"x",msPlayed:1000}]),{filename:"StreamingHistory.json"}),/artista/);
  assert.throws(()=>parse("a".repeat(5*1024*1024+1)),/grande/);
  assert.throws(()=>parse("Title,Artist\n"+"Track,Band\n".repeat(2201)),/Troppe/);
});

test("a 1700-track export preserves exact positions and repeated tracks without treating unavailable rows as songs",()=>{
  const rows=Array.from({length:1700},(_,i)=>({track:{trackName:"Track "+i,artistName:"Band",albumName:"Album"}}));
  rows[743]={track:null,episode:{episodeName:"Interview"}};
  rows[1321]=rows[2];
  const parsed=parse(JSON.stringify({playlists:[{name:"Large playlist",items:rows}]}),{filename:"Playlist1.json"});
  const tracks=parsed.playlists[0].tracks;
  assert.equal(parsed.origin,"spotify");
  assert.equal(tracks.length,1700);
  assert.deepEqual(tracks[743],{unavailable:true});
  assert.deepEqual(tracks[1321],tracks[2]);
  assert.equal(tracks[744].title,"Track 744");
  assert.equal(tracks.at(-1).title,"Track 1699");
});
