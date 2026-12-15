import {createHash, randomUUID} from "node:crypto";
import {mkdir,readFile,rename,unlink,writeFile} from "node:fs/promises";
import path from "node:path";
import {officialIncompetechProof} from "./licensed-audio-policy.mjs";
const SCHEMA=2;
export const POSITIVE_TTL=30*60_000, NEGATIVE_TTL=2*60_000;
const norm=x=>typeof x==="string"?x.normalize("NFKC").trim().toLowerCase().replace(/\s+/gu," "):"";
const markers=[
 ["radio-edit",/\bradio edit\b/u],["extended",/\bextended(?: mix| edit| version)?\b/u],
 ["remix",/\b(?:remix|club mix|dub mix|vip mix)\b/u],["live",/\b(?:live|in concerto|en vivo|ao vivo)\b/u],
 ["cover",/\b(?:cover|tribute)\b/u],["remaster",/\bremaster\w*\b/u],
 ["acoustic",/\b(?:acoustic|acustic[oa])\b/u],["instrumental",/\b(?:instrumental|strumentale|karaoke)\b/u],
 ["demo",/\b(?:demo|rough mix)\b/u],["sped-up",/\b(?:sped up|nightcore)\b/u],
 ["slowed",/\b(?:slowed|reverb edit)\b/u],["clean",/\b(?:clean|censored)\b/u],["explicit",/\bexplicit\b/u]
];
export function recordingEdition(title,version,album){
 const text=[title,version,album].map(norm).join(" ");
 const out=markers.filter(([,rule])=>rule.test(text)).map(([key])=>key);
 if(out.includes("remaster"))out.push(...[...new Set(text.match(/\b(?:19|20)\d\d\b/gu)??[])].sort());
 return out.join("|");
}
const identity=track=>[
 norm(track?.origin||"manual"),String(track?.id??track?.spotifyId??"").trim(),norm(track?.listenbrainzMbid),
 norm(track?.title),(track?.artists??[]).map(norm),norm(track?.album),
 Number.isSafeInteger(track?.durationMs)?track.durationMs:0,norm(track?.isrc),
 recordingEdition(track?.title,track?.version,track?.album)
];
export const sourceCacheKey=track=>createHash("sha256").update(JSON.stringify([SCHEMA,identity(track)])).digest("hex");
function url(raw){
 try{const u=new URL(raw);return u.protocol==="https:"&&!u.port&&!u.username&&!u.password&&!u.hash?u:null;}catch{return null;}
}
function currentProof(source){
 if(!source||source.provider==="youtube")return false;
 if(officialIncompetechProof(source))return source.provider!=="youtube"&&!!url(source.url);
 const file=url(source.url),page=url(source.sourceUrl);
 if(!file||!page||file.hostname!=="upload.wikimedia.org"||page.hostname!=="commons.wikimedia.org"||
    !file.pathname.startsWith("/wikipedia/commons/")||!page.pathname.startsWith("/wiki/File:")||page.search||file.search||
    !/^[a-f0-9]{40}$/i.test(source.sha1||""))return false;
 if(source.license==="CC0-1.0")return source.licenseUrl==="https://creativecommons.org/publicdomain/zero/1.0/";
 const cc=/^CC-BY-(3\.0|4\.0)$/.exec(source.license||"");
 return !!cc&&source.licenseUrl==="https://creativecommons.org/licenses/by/"+cc[1]+"/"&&typeof source.credit==="string"&&
   source.credit.trim().length>0&&source.credit.length<=500&&!/[\u0000-\u001f\u007f<>]/u.test(source.credit);
}
export function eligibleRecording(track,source,match){
 if(!currentProof(source)||match?.overall!==true||match?.isrcMatch==="conflict")return false;
 const a=recordingEdition(track?.title,track?.version,track?.album),b=recordingEdition(source?.title,source?.version,source?.album);
 if(a!==b)return false;
 const duration=[track?.durationMs,source?.durationMs];
 if(!duration.every(x=>Number.isSafeInteger(x)&&x>=1000))return false;
 return Math.abs(duration[0]-duration[1])<=Math.min(3500,Math.max(500,duration[0]*.075));
}
function freshMark(record,timing){
 const allowed=record?.result?.found===true?POSITIVE_TTL:NEGATIVE_TTL;
 return record?.schema===SCHEMA&&Number.isSafeInteger(record.checkedAt)&&record.checkedAt<=timing&&
   record.expiresAt===record.checkedAt+allowed&&timing<record.expiresAt;
}
export async function readRecordingCache(cacheDir,track,now=Date.now()){
 try{
   const key=sourceCacheKey(track);
   const v=JSON.parse(await readFile(path.join(cacheDir,key+".json"),"utf8"));
   if(v.key!==key||!freshMark(v,now))return null;
   if(v.result.found===true&&!eligibleRecording(track,v.result.source,v.result.match))return null;
   return v.result;
 }catch{return null;}
}
export async function writeRecordingCache(cacheDir,track,result,checkedAt=Date.now()){
 if(!cacheDir||result?.fromCache===true||!Number.isSafeInteger(checkedAt)||!result||
    (result.found===true&&!eligibleRecording(track,result.source,result.match)))return;
 const key=sourceCacheKey(track),target=path.join(cacheDir,key+".json");
 const temp=target+"."+randomUUID()+".tmp";
 const expiresAt=checkedAt+(result.found===true?POSITIVE_TTL:NEGATIVE_TTL);
 try{
   await mkdir(cacheDir,{recursive:true});
   const rest={...result};
   if(!result.found)rest.source=null;
   await writeFile(temp,JSON.stringify({schema:SCHEMA,key,checkedAt,expiresAt,result:rest}),{flag:"wx",flush:true});
   await rename(temp,target);
 }catch{await unlink(temp).catch(()=>{});}
}