import {randomBytes} from "node:crypto";
const uid=()=>randomBytes(16).toString("hex");
export async function recapProductionSmoke(base, origin, token, fetcher=fetch){
  const first=uid(),second=uid(),day=new Date().toISOString().slice(0,7);
  const firstId=first+":"+uid(),secondId=second+":"+uid();
  async function send(side,install,events,operation="sync"){
    const body={action:"recap-events-v1",profile:"__recap_probe_"+side,install,operation};
    if(operation==="sync")Object.assign(body,{month:day,events,includeRemote:true});
    const reply=await fetcher(base+"/v1",{method:"POST",redirect:"error",cache:"no-store",
      signal:AbortSignal.timeout(6000),headers:{origin,authorization:"Bearer "+token,
      "content-type":"application/json"},body:JSON.stringify(body)});
    const data=await reply.json();
    if(!reply.ok||data.ok!==true)throw new Error("Isolated Recap production probe did not complete.");
    return data;
  }
  try{
    await Promise.all([send("a",first,[[firstId,"qa-audio",13000]]),
      send("a",second,[[secondId,"qa-audio",16000]])]);
    await send("a",first,[[firstId,"qa-audio",12000]]);
    const [remote,isolation]=await Promise.all([send("a",second,[]),send("b",second,[])]);
    if(JSON.stringify(remote.remote)!=='[["qa-audio",1,13000]]'||JSON.stringify(isolation.remote)!=="[]")
      throw new Error("Recap production probe failed deduplication or isolation.");
  }finally{
    await Promise.all([send("a",first,[],"delete"),send("a",second,[],"delete")]);
  }
  const clean=await send("a",uid(),[]);
  if(JSON.stringify(clean.remote)!=="[]")throw new Error("Isolated Recap fixtures were not cleaned.");
  console.log("Recap production probe: concurrent writes, stale replay, isolation and cleanup verified.");
}
