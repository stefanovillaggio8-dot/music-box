
'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path');
const sw=fs.readFileSync(path.join(__dirname,'../sw.js'),'utf8');
const excerpt=sw.slice(sw.indexOf('function discardTemporaryAudioBody('),sw.indexOf('async function scaricaPerContoMio('));
function failAt(mode){
 const state={cancelled:0,writes:0,deletions:0};
 const src={bodyUsed:false,headers:new Headers({'content-type':'audio/mpeg'}),body:{cancel:async()=>state.cancelled++}};
 const body=new Function('mode','state',`
   const temporaryAudioSize=()=>8192,offlineDownloadAllowed=()=>true,managedTempProfile=()=>true;
   const cacheStreamName=()=>"temporary-only";
   const queueTemporaryAudioBudget=(_a,_b,fn)=>Promise.resolve().then(fn).catch(()=>{});
   const trimTemporaryAudioProfile=async()=>{if(mode==="lookup")throw Error("cache error");return {room:true}};
   const caches={open:async name=>{if(name!=="temporary-only")throw Error("protected cache");return {put:async()=>{state.writes++;throw Error("quota")},delete:async()=>state.deletions++}}};
   const Response=class {};
   `+excerpt+'return storeTemporaryStream;')(mode,state);
 return {src,state,body};
}
for(const mode of ['lookup','write'])test('optional stream releases its own clone on '+mode+' failure',async()=>{
 const {src,state,body}=failAt(mode);await body('Diego','https://example.test/test.mp3',src);
 assert.equal(state.cancelled,1);assert.equal(state.deletions,0);
 assert.equal(state.writes,mode==='write'?1:0);
});

