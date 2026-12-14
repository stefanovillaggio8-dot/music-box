import {DurableObject} from "cloudflare:workers";
export default {fetch(request,env){
 const [,profile,action]=new URL(request.url).pathname.split("/");
 if(profile==="health")return new Response("yes");
 const key=profile==="A"?"qa-only-runner-aaaa":profile==="B"?"qa-only-runner-bbbb":null;
 if(!key||request.headers.get("authorization")!=="Bearer "+key)return new Response(null,{status:401});
 const read=action==="state"||action==="wake";
 if(request.method!==(read?"GET":"POST"))return new Response(null,{status:405});
 if(action==="wake"&&request.headers.get("Upgrade")?.toLowerCase()!=="websocket")return new Response(null,{status:426});
 return env.Q.getByName(profile).fetch(request);
}};
const tag="qa-mbox-wake-v1";
export class Wake extends DurableObject {
 constructor(ctx,env){
  super(ctx,env);
  this.ctx=ctx;
  this.instance=crypto.randomUUID();
  this.pingsHandled=0;
  ctx.setWebSocketAutoResponse(new WebSocketRequestResponsePair("mb-presence-ping/v1","mb-presence-pong/v1"));
 }
 async fetch(req){
  const [,profile,a]=new URL(req.url).pathname.split("/");
  if(a==="wake"){
   const [client,server]=Object.values(new WebSocketPair());
   this.ctx.acceptWebSocket(server,[tag]);
   server.serializeAttachment({profile,version:1});
   return new Response(null,{status:101,webSocket:client});
  }
  if(a==="enqueue"){
   const rev=await this.ctx.storage.transaction(async tx=>{
    const row=await tx.get("v1")??{rev:0,writes:0,closedAt:null};
    row.rev++;row.writes++;await tx.put("v1",row);return row.rev;
   });
   for(const socket of this.ctx.getWebSockets(tag)){
    if(socket.readyState===1&&socket.deserializeAttachment()?.profile===profile){
     try{socket.send(JSON.stringify({kind:"wake",rev}));}catch{}
    }
   }
   return Response.json({rev});
  }
  const row=await this.ctx.storage.get("v1")??{rev:0,writes:0,closedAt:null};
  if(a==="bootstrap")return Response.json({recheck:true,rev:row.rev});
  if(a!=="state")return new Response(null,{status:404});
  const sockets=this.ctx.getWebSockets(tag).filter(s=>s.readyState===1&&s.deserializeAttachment()?.profile===profile);
  const ts=[row.closedAt,row.durableAt,...sockets.map(s=>this.ctx.getWebSocketAutoResponseTimestamp(s)?.getTime())].filter(Number.isSafeInteger);
  const last=ts.length?Math.max(...ts):null;
  const eligible=(moment)=>last!==null&&last<=moment&&moment-last<90000;
  return Response.json({...row,last,instance:this.instance,pingsHandled:this.pingsHandled,connections:sockets.length,canBlockAt89999:eligible(last+89999),canBlockAt90000:eligible(last+90000)});
 }
 async webSocketMessage(ws,data){
  if(ws.deserializeAttachment()?.version!==1||data!=="mb-presence-persist/v1"){ws.close(1008,"Unknown");return;}
  this.pingsHandled++;
  const at=Date.now();
  const writes=await this.ctx.storage.transaction(async tx=>{
    const row=await tx.get("v1")??{rev:0,writes:0,closedAt:null};
    row.durableAt=Math.max(row.durableAt??0,at);row.writes++;await tx.put("v1",row);
    return row.writes;
  });
  ws.send(JSON.stringify({kind:"presence",at,writes}));
 }
 async webSocketClose(ws,code){
  if(ws.deserializeAttachment()?.version!==1)return;
  const at=this.ctx.getWebSocketAutoResponseTimestamp(ws)?.getTime();
  if(ws.readyState!==3&&code!==1006){try{if(code===1000)ws.close(1000);else ws.close();}catch{}}
  if(!Number.isSafeInteger(at))return;
  await this.ctx.storage.transaction(async tx=>{
    const row=await tx.get("v1")??{rev:0,writes:0,closedAt:null};
    if(row.closedAt!==null&&row.closedAt>=at)return;
    row.closedAt=at;row.writes++;await tx.put("v1",row);
  });
 }
}
