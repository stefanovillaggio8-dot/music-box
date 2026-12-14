// Dedicated entrypoint: never deploy the production wrangler.toml for QA.
import worker,{SyncQueue} from "./worker.mjs";
const PROFILE="QAFixture";
const ID="a".repeat(40);
const LINK="https://open.spotify.com/playlist/"+"A".repeat(22);
const TRACKS=[
  {id:"B".repeat(22),title:"QA synthetic one",artists:["QA synthetic"],durationMs:1000},
  {id:"B".repeat(22),title:"QA synthetic one",artists:["QA synthetic"],durationMs:1000},
  {id:"C".repeat(22),title:"QA synthetic two",artists:["QA synthetic"],durationMs:2000}
];
const reply=(status,error)=>Response.json({ok:false,error},{status,headers:{"cache-control":"no-store"}});
const actions=new Set(["plan-list","plan-create","plan-write","plan-read","plan-reuse","plan-reuse-state","plan-reuse-edit","plan-remove"]);
function active(env,now=Date.now()){
  const until=Number(env.QA_UNTIL);
  return env.QA_MODE==="isolated-fixture-v1"&&typeof env.QA_TOKEN==="string"&&/^[a-f0-9]{64}$/.test(env.QA_TOKEN)&&
    Number.isSafeInteger(until)&&until>now&&until-now<=2*60*60*1000;
}
async function matches(a,b){
  if(typeof a!=="string"||!/^Bearer [a-f0-9]{64}$/.test(a))return false;
  const digest=async s=>new Uint8Array(await crypto.subtle.digest("SHA-256",new TextEncoder().encode(s)));
  const [x,y]=await Promise.all([digest(a.slice(7)),digest(b)]);
  let diff=0;for(let i=0;i<x.length;i++)diff|=x[i]^y[i];return diff===0;
}
// Only these bindings are visible to the real Worker and its real storage logic.
// Never forward the original environment or a publisher, runner or Spotify binding.
function isolated(env){
  return {QUEUE:env.QUEUE,PROFILE_TOKENS:JSON.stringify({[PROFILE]:env.QA_TOKEN}),
    PRIVATE_PLAYLIST_REUSE_V1:"enabled",PRIVATE_PLAYLIST_REUSE_EDITS_V1:"enabled",
    PRIVATE_PLAYLIST_REUSE_PROFILES:PROFILE};
}
async function body(req){
  if(!req.body)throw Error("missing body");
  const reader=req.body.getReader(),chunks=[];let size=0;
  try{
    while(true){const {value,done}=await reader.read();if(done)break;
      size+=value.length;if(size>4096){await reader.cancel();throw Error("body limit");}chunks.push(value);}
  }finally{reader.releaseLock();}
  return JSON.parse(await new Blob(chunks).text());
}
function command(input){
  if(!input||typeof input!=="object"||Array.isArray(input)||input.profile!==PROFILE||!actions.has(input.action))return null;
  const {action}=input;
  if(action!=="plan-list"&&input.id!==ID)return null;
  const out={action,profile:PROFILE,id:ID};
  // Always seed generated fictional metadata; never accept arbitrary links or tracks.
  if(action==="plan-create")return {...out,origin:"spotify",title:"QA synthetic playlist",link:LINK,total:TRACKS.length};
  if(action==="plan-write")return {...out,page:0,tracks:TRACKS};
  if(action==="plan-read")return {...out,page:0};
  if(["plan-reuse","plan-reuse-state","plan-reuse-edit"].includes(action))out.created=input.created;
  if(action==="plan-reuse-edit"){
    const edit=input.command;
    if(!edit||!["rename","move","remove","repeat","delete"].includes(edit.type))return null;
    // The test endpoint is not a storage service for arbitrary user content.
    if(edit.type==="rename"&&(!/^QA [a-zA-Z0-9 -]{1,60}$/.test(edit.name)||!/^QA [a-zA-Z0-9 -]{1,60}$/.test(edit.from)))return null;
    out.command=edit;out.revision=input.revision;out.opId=input.opId;
  }
  return out;
}
export function createQAHandler(delegate=worker){
  return {async fetch(req,env){
    if(!active(env))return reply(503,"QA inactive");
    if(!await matches(req.headers.get("authorization"),env.QA_TOKEN))return reply(401,"Unauthorized");
    // Command-line HTTPS only. No production Pages origin or browser CORS.
    if(req.headers.has("origin")||req.method!=="POST"||new URL(req.url).pathname!=="/v1")return reply(404,"QA route unavailable");
    let input;try{input=command(await body(req));}catch{return reply(400,"Invalid QA body");}
    if(!input)return reply(403,"Fixture or action not permitted");
    const result=await delegate.fetch(new Request("https://qa.internal/v1",{method:"POST",
      headers:{authorization:"Bearer "+env.QA_TOKEN,"content-type":"application/json"},body:JSON.stringify(input)}),isolated(env));
    return new Response(result.body,{status:result.status,headers:{"content-type":"application/json","cache-control":"no-store"}});
  }};
}
export default createQAHandler();
// New class and namespace, not the production Durable Object or service binding.
export class QASyncQueue {
  constructor(ctx,env){this.ctx=ctx;this.env=env;this.inner=new SyncQueue(ctx,isolated(env));}
  async fetch(req){
    if(!active(this.env)||this.ctx.id?.name!==PROFILE)return reply(403,"QA scope inactive");
    let input;try{input=await req.json();}catch{return reply(400,"Invalid QA body");}
    if(!input||input.profile!==PROFILE||!actions.has(input.action)||input.id!==ID)return reply(403,"QA scope denied");
    return this.inner.fetch(new Request("https://queue.internal/",{method:"POST",body:JSON.stringify(input)}));
  }
}
