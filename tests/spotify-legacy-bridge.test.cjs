"use strict";
const assert=require("node:assert/strict"),test=require("node:test");
const fs=require("node:fs"),vm=require("node:vm"),http=require("node:http");
const app=fs.readFileSync(require("node:path").join(__dirname,"../app.js"),"utf8");

const start=app.indexOf("async function _spotifyInviaAlPonte(");
const end=app.indexOf("/* Il passaggio vero:",start);
const sendCode=app.slice(start,end);
const rows=Array.from({length:26},(_,i)=>({title:"Brano "+(i+1),artist:"Artista "+(i+1),spotifyId:String(i).padStart(22,"0")}));

async function bridge(fn,run) {
  const calls=[];
  const server=http.createServer(async (req,res)=>{
    assert.equal(req.method,"POST");assert.equal(req.url,"/spotify-lista");
    let raw="";for await(const s of req)raw+=s;
    const job=JSON.parse(raw);calls.push(job);
    const [status,data]=fn(job,calls.length);
    res.writeHead(status,{"Content-Type":"application/json"}).end(JSON.stringify(data));
  });
  await new Promise(resolve=>server.listen(0,"127.0.0.1",resolve));
  const base="http://127.0.0.1:"+server.address().port;
  try {
    assert.ok(start>=0&&end>start,"both import paths require the bridge transport");
    const context=vm.createContext({fetch,AbortController,setTimeout,clearTimeout});
    const send=vm.runInContext(sendCode+"\n_spotifyInviaAlPonte",context);
    return await run(base,calls,send);
  } finally {await new Promise(resolve=>server.close(resolve))}
}

test("old Windows bridge rejects objects and accepts the 26 titles once with the same profile and order",async()=>{
  let accepted=0;
  await bridge(({lista})=>{
    // Original Windows handler: stringify each entry, then keep strings with a pipe.
    const righe=lista.map(r=>String(r||"").replace(/[\r\n]+/g," ").trim()).filter(r=>r.includes("|"));
    if(!righe.length)return [400,{errore:"la lista e' vuota"}];
    accepted++;return [200,{ok:true,id:"spot-legacy"}];
  },async(base,calls,send)=>{
    const result=await send(base,rows,"ProfiloTest");
    assert.equal(result.ok,true);assert.equal(result.ack.id,"spot-legacy");
    assert.equal(accepted,1);assert.equal(calls.length,2);
    assert.deepEqual(calls[0],{profilo:"ProfiloTest",lista:rows});
    assert.deepEqual(calls[1],{profilo:"ProfiloTest",lista:rows.map(r=>r.title+"|"+r.artist)});
  });
});

test("modern bridge receives rich metadata exactly once",async()=>{
  await bridge(()=>[200,{ok:true,id:"spot-modern"}],async(base,calls,send)=>{
    const result=await send(base,rows,"ProfiloTest");
    assert.equal(result.ok,true);assert.equal(result.ack.id,"spot-modern");
    assert.deepEqual(calls,[{profilo:"ProfiloTest",lista:rows}]);
  });
});

test("ambiguous response, other error, throttling or server failure never resend",async()=>{
  for(const [status,ack] of [[200,{ok:true}],[400,{errore:"richiesta non valida"}],
    [429,{errore:"in pausa"}],[500,{errore:"la lista e' vuota"}]]){
    await bridge(()=>[status,ack],async(base,calls,send)=>{
      const result=await send(base,rows,"ProfiloTest");
      assert.deepEqual(result.ack,ack);assert.equal(calls.length,1);
    });
  }
});

test("a legacy-unsupported literal separator blocks all entries, never a partial send",async()=>{
  await bridge(()=>[400,{errore:"la lista e' vuota"}],async(base,calls,send)=>{
    const result=await send(base,[rows[0],{...rows[1],title:"Test | version"}],"ProfiloTest");
    assert.equal(result.ok,false);assert.equal(calls.length,1);
    assert.match(result.ack.errore,/aggiornare/i);
  });
});

test("a rejected compatibility request is not retried again and is not reported as accepted",async()=>{
  await bridge(()=>[400,{errore:"la lista e' vuota"}],async(base,calls,send)=>{
    const result=await send(base,rows,"ProfiloTest");
    assert.equal(result.ok,false);assert.equal(calls.length,2);
  });
});

test("the button and the saved queue both share the compatibility transport",()=>{
  for(const method of ["_spotifyMandaLista","_spotifyRiprovaCoda"]){
    const from=app.indexOf("async function "+method+"(");
    const to=app.indexOf("\n/*",from);
    assert.match(app.slice(from,to),/await _spotifyInviaAlPonte\(/,method);
  }
});
