/* Durable client outbox: store identifiers, never copies of the audio. */
(function(root,factory){
  const api=factory();
  if(typeof module==="object"&&module.exports)module.exports=api;
  else root.MusicBoxOutbox=api;
})(globalThis,()=>{
  const terminal=new Set(["accepted","error","cancelled"]);
  function change(rows,event,now=Date.now()){
    rows=Array.isArray(rows)?rows:[];
    if(event.type==="add"){
      const existing=new Set(rows.filter(r=>r.state!=="cancelled").map(r=>r.id));
      const added=[];
      for(const row of event.rows||[]){
        if(!row?.id||existing.has(row.id))continue;
        existing.add(row.id);
        added.push({id:row.id,title:String(row.title||"Brano").slice(0,200),state:"queued",attempts:0,at:0});
      }
      return [...rows.filter(r=>!terminal.has(r.state)||r.state==="error"||now-(r.updated||0)<604800000),...added];
    }
    return rows.map(row=>{
      if(row.id!==event.id)return row;
      if(event.type==="cancel")return terminal.has(row.state)?row:{...row,state:"cancelled",updated:now};
      if(event.type==="retry")return row.state==="error"?{...row,state:"queued",attempts:0,at:0,detail:"",updated:now}:row;
      if(terminal.has(row.state))return row;
      if(event.type==="accept")return {...row,state:"accepted",updated:now,detail:""};
      if(event.type==="fail"){
        const attempts=row.attempts+1;
        const retry=event.transient&&attempts<6;
        return {...row,attempts,state:retry?"queued":"error",updated:now,
          at:retry?now+Math.min(300000,5000*2**(attempts-1)):0,detail:String(event.detail||"Invio non riuscito").slice(0,180)};
      }
      return row;
    });
  }
  function next(rows,now=Date.now()){return rows.find(r=>r.state==="queued"&&r.at<=now);}
  async function digest(blob){return [...new Uint8Array(await globalThis.crypto.subtle.digest("SHA-256",await blob.arrayBuffer()))].map(x=>x.toString(16).padStart(2,"0")).join("");}
  return {change,next,digest};
});
