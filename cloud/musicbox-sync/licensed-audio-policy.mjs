const cc4="https://creativecommons.org/licenses/by/4.0/";
export function officialIncompetechProof({sourceUrl,license,licenseUrl,isrc,url}={}){
 try{
  if(license!=="CC-BY-4.0"||licenseUrl!==cc4)return false;
  const source=new URL(sourceUrl);
  const code=source.searchParams.get("isrc");
  if(source.origin!=="https://incompetech.com"||source.username||source.password||source.hash||
     source.pathname!=="/music/royalty-free/index.html"||source.searchParams.get("Search")!=="Search"||
     !/^[A-Z]{2}[A-Z0-9]{3}[0-9]{7}$/.test(code||"")||
     source.searchParams.size!==2||source.searchParams.getAll("isrc").length!==1||
     (isrc&&isrc!==code))return false;
  if(url===undefined)return true;
  const audio=new URL(url), prefix="/music/royalty-free/mp3-royaltyfree/";
  if(audio.origin!==source.origin||audio.username||audio.password||audio.search||audio.hash||!audio.pathname.startsWith(prefix))return false;
  const filename=decodeURIComponent(audio.pathname.slice(prefix.length));
  return /^[\p{L}\p{N}][\p{L}\p{M}\p{N} _.,!()'&+-]*\.mp3$/u.test(filename);
 }catch{return false;}
}
export function selectLicensedRecording(track,commons,official){
 // Artist's pinned catalogue wins only with corroborated identity. Multiple
 // incompatible recordings with no shared ISRC go to review, not to the
 // highest score simply because the MP3 happens to be available.
 const plausible=(official?.candidates||[]).filter(s=>officialIncompetechProof(s));
 const best=plausible.length===1?plausible[0]:null;
 if(official?.status==="ambiguous"||plausible.length>1)return {status:"ambiguous",authorized:null};
 if(best&&track.isrc&&track.isrc===best.isrc)return {status:"ready",authorized:{...best,confidence:100,qualityBasis:"publisher MP3; decode and verify before sending"}};
 if(best&&commons?.status==="ambiguous")return {status:"ambiguous",authorized:null};
 if(best&&commons?.authorized){
   if(commons.authorized.isrc&&commons.authorized.isrc===best.isrc)return {status:"ready",authorized:{...best,confidence:100,qualityBasis:"publisher MP3; decode and verify before sending"}};
   return {status:"ambiguous",authorized:null};
 }
 if(best)return {status:"ready",authorized:{...best,confidence:96,qualityBasis:"publisher MP3; decode and verify before sending"}};
 if(commons?.authorized)return {status:"ready",authorized:commons.authorized};
 if([commons?.status,official?.status].some(s=>["unavailable","limited","error","retry","rate-limited"].includes(s)))
   return {status:"unavailable",authorized:null};
 return {status:commons?.status||"no-authorized-source",authorized:null};
}

// Creator-declared CC BY 4.0, corroborated by the artist's independent Archive
// upload and the distributor's exact release. No store, Spotify or public CDN wildcard.
const kontextJune=Object.freeze({
  provider:"pinned-artist",title:"June 2023 - Instrumental",artist:"Kontext",
  album:"Rest In Beats John Dope",durationMs:112000,spotifyId:"1YegteVYwNgUU3s702praI",
  sourceUrl:"https://mckontext.bandcamp.com/track/june-2023-instrumental",
  url:"https://ia600601.us.archive.org/27/items/kontext-rest-in-beats-john-dope/3.%20June%202023%20Instrumental.flac",
  sha256:"e623fafad4749cb5d742b111a36207923b77ed74b72a9d4f15012d168531ee8a", bytes:14802720,
  credit:"Kontext (AKA John Dope)",license:"CC-BY-4.0",licenseUrl:cc4,
  changes:"Converted to MP3",confidence:100,qualityBasis:"independent creator FLAC; locked to verified bytes"
});
// Artist's public original, matched by album, track number, artist and duration.
const woodwardRival=Object.freeze({
  provider:"pinned-artist",title:"The Rival Within",artist:"Josh Woodward",
  album:"The Shade from Our Trees",durationMs:297500,spotifyId:"7ggrcfxF9PNH40UfW7a9SX",
  sourceUrl:"https://www.joshwoodward.com/song/TheRivalWithin",
  url:"https://www.joshwoodward.com/mp3/JoshWoodward-TheRivalWithin.mp3",
  sha256:"84869eee86727848b2ae72f08e82b1e71aeb46001f5616637c92669c5ced64a3",bytes:11903104,
  credit:"Josh Woodward",license:"CC-BY-4.0",licenseUrl:cc4,
  changes:"MP3 attribution tags updated",confidence:100,qualityBasis:"author MP3; locked to verified bytes"
});
// Artist's vocal recording, corroborated by the 2008 track number and duration.
const woodwardMorning=Object.freeze({
  provider:"pinned-artist",title:"Morning Blue",artist:"Josh Woodward",
  album:"The Simple Life",durationMs:246867,spotifyId:"2eTGVZQNS8JTFJbJBeuicV",
  sourceUrl:"https://www.joshwoodward.com/song/MorningBlue",
  url:"https://www.joshwoodward.com/mp3/TheSimpleLife/JoshWoodward-TheSimpleLife-108-MorningBlue.mp3",
  sha256:"ffb5b7aa2c4e841833c9fb389422812ae2856f48536ef877ffd63418f6078ae3",bytes:5396608,
  credit:"Josh Woodward",license:"CC-BY-4.0",licenseUrl:cc4,
  changes:"MP3 attribution tags updated",confidence:100,qualityBasis:"author MP3; locked to verified original vocal bytes"
});
// Track 5 on the creator's album. The album player's exact AAC is a
// full recording (not a Spotify preview); do not allowlist the audio host.
const zabriskieCylinderFive=Object.freeze({
  provider:"pinned-artist",title:"Cylinder Five",artist:"Chris Zabriskie",
  album:"Cylinders",durationMs:173592,spotifyId:"5RTePJhUghQZNhUF9MsI5a",
  sourceUrl:"https://chriszabriskie.com/cylinders/",
  url:"https://audio.chriszabriskie.com/cylinders/cylinders-05.m4a",
  sha256:"6bfc484b9c8e60a2b162112086224ce052e97265f77de540d3a5587c9eff54a1",bytes:3529100,
  credit:"Chris Zabriskie",license:"CC-BY-4.0",licenseUrl:cc4,
  changes:"Converted to MP3",confidence:100,qualityBasis:"creator's full AAC recording; locked to verified bytes"
});
// The artist publishes this exact recording and ISRC on Incompetech. The
// Calming release ID must also agree with the official Spotify manifest.
// An unauthenticated URL, matching title or near duration is not enough.
const macLeodCarefree=Object.freeze({
  provider:"pinned-artist",title:"Carefree",artist:"Kevin MacLeod",
  album:"Calming",durationMs:205140,spotifyId:"3DaGnKmAAmyZGIbC0KjmxT",isrc:"USUAN1400037",
  sourceUrl:"https://incompetech.com/music/royalty-free/index.html?Search=Search&isrc=USUAN1400037",
  url:"https://incompetech.com/music/royalty-free/mp3-royaltyfree/Carefree.mp3",
  sha256:"8433b770a630d9b1594fd484442c677907ece899a4d149954cd2e74fd733e311",bytes:6566713,
  credit:"Kevin MacLeod (incompetech.com)",license:"CC-BY-4.0",licenseUrl:cc4,
  changes:"MP3 attribution tags updated",confidence:100,qualityBasis:"creator MP3; locked to verified original bytes"
});
const pinnedEntries=[kontextJune,woodwardRival,woodwardMorning,zabriskieCylinderFive,macLeodCarefree];
const tidy=s=>typeof s==="string"?s.normalize("NFC").trim().toLowerCase().replace(/\s+/gu," "):"";
export function pinnedLicensedSource(row,{verified=false}={}){
  if(!row||row.unavailable||!Array.isArray(row.artists)||row.artists.length!==1||
     !Number.isSafeInteger(row.durationMs))return null;
  const title=tidy(row.title);
  const matches=pinnedEntries.filter(entry=>(!row.id||row.id===entry.spotifyId)&&
    (entry.isrc?verified===true&&row.id===entry.spotifyId&&row.isrc===entry.isrc:!row.isrc)&&
    tidy(row.artists[0])===tidy(entry.artist)&&tidy(row.album)===tidy(entry.album)&&
    Math.abs(row.durationMs-entry.durationMs)<=750&&(title===tidy(entry.title)||
      (entry===kontextJune&&["june 2023 instrumental","june 2023 – instrumental"].includes(title))));
  return matches.length===1?{...matches[0]}:null;
}
export function pinnedLicensedProof(input, {receipt=false,spotifyId}={}){
  const entry=pinnedEntries.find(e=>e.sourceUrl===input?.sourceUrl);
  if(!entry||(spotifyId!==undefined&&spotifyId!==entry.spotifyId)||input.license!==entry.license||
     input.licenseUrl!==entry.licenseUrl||input.credit!==entry.credit||input.changes!==entry.changes)return false;
  return receipt||input.provider===entry.provider&&input.url===entry.url&&
    input.bytes===entry.bytes&&input.sha256===entry.sha256;
}

// A Spotify URL can act as a lookup key without obtaining audio or account data
// from Spotify. All row fields and permissions originate from the creator proof.
export function pinnedLicensedSeed(id){
  const entry=pinnedEntries.find(e=>e.spotifyId===id&&!e.isrc);
  if(!entry)return null;
  return {title:entry.title,artists:[entry.artist],album:entry.album,durationMs:entry.durationMs};
}
