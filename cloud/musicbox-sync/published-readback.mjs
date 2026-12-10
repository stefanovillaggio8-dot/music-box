const prefix='https://raw.githubusercontent.com/stefanovillaggio8-dot/music-box-brani/main/songs/';
const MAX=25*1024*1024;
export async function assertPublishedBytes(trackId,expected,{signal,fetchImpl=fetch}={}){
 const id=/^b-track-([1-9]\d{0,9})$/.exec(trackId||'')?.[1];
 const bad=message=>Object.assign(Error(message),{retry:true,readback:true});
 if(!id||!/^[a-f0-9]{64}$/.test(expected||''))throw bad('Ricevuta audio non verificabile');
 const stop=AbortSignal.timeout(18000);
 try{
  const url=prefix+'track-'+id+'.mp3?receipt='+expected;
  const response=await fetchImpl(url,{redirect:'error',cache:'no-store',signal:signal?AbortSignal.any([signal,stop]):stop});
  const declared=response.headers.get('content-length');
  const size=declared===null?null:Number(declared);
  const mime=(response.headers.get('content-type')||'').split(';',1)[0].trim().toLowerCase();
  if(response.status!==200||!response.body||!['audio/mpeg','audio/mp3','application/octet-stream'].includes(mime)||
      size!==null&&(!Number.isSafeInteger(size)||size<512||size>=MAX)){
    await response.body?.cancel().catch(()=>{});throw Error('Non ancora disponibile');
  }
  const reader=response.body.getReader(), chunks=[];
  let length=0;
  try{
   while(true){const next=await reader.read();if(next.done)break;if((length+=next.value.byteLength)>=MAX){await reader.cancel();throw Error('Audio troppo grande');}chunks.push(next.value);}
  }finally{reader.releaseLock();}
  if(length<512||size!==null&&length!==size)throw Error('Audio incompleto');
  const bytes=new Uint8Array(length);
  let offset=0;
  for(const chunk of chunks){bytes.set(chunk,offset);offset+=chunk.length;}
  const got=[...new Uint8Array(await crypto.subtle.digest('SHA-256',bytes))].map(x=>x.toString(16).padStart(2,'0')).join('');
  if(got!==expected)throw Error('Revisione non coincidente');
  return true;
 }catch{
  if(signal?.aborted)throw signal.reason;
  throw bad('Invio accettato: i byte online non sono ancora verificabili');
 }
}