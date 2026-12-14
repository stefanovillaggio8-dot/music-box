// Separate from the verified Windows/publisher pipeline. The upstream GET writes a
// ListenBrainz playlist; never call it from a status read, retry, or DO alarm.
const API='https://api.listenbrainz.org/1';
const ID=/^[A-Za-z0-9]{22}$/u;
const MBID=/^https:\/\/musicbrainz\.org\/recording\/([0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})\/?$/iu;
const tokenPattern=/^[A-Za-z0-9._~-]{16,256}$/u;
const STATE='listenbrainz-ste-review:v1:attempts';
const DAY=86400000;
function clean(value,max=180){
  return typeof value==='string'?value.replace(/[\p{Cc}\p{Cf}]/gu,' ').trim().slice(0,max):'';
}
function fail(status,message){return {status,message};}
export function readListenBrainzJspf(data,id){
  const playlist=data?.playlist;
  if(!ID.test(id)||!Array.isArray(playlist?.track)||playlist.track.length>2200)
    throw Error('Risposta ListenBrainz non valida');
  return {
    source:'listenbrainz-spotify-jspf',spotifyPlaylistId:id,title:clean(playlist.title,160),
    copyIdentifier:typeof playlist.identifier==='string'&&/^https:\/\/listenbrainz\.org\/playlist\/[0-9a-f-]{36}\/?$/iu.test(playlist.identifier)?playlist.identifier:null,
    received:playlist.track.length,sourceTotal:null,complete:false,queued:false,
    tracks:playlist.track.map((entry,i)=>{
      const ids=Array.isArray(entry?.identifier)?entry.identifier:[entry?.identifier];
      return {copyPosition:i+1,recordingMbid:ids.map(x=>typeof x==='string'?MBID.exec(x)?.[1]?.toLowerCase():null).find(Boolean)??null,
        title:clean(entry?.title),artist:clean(entry?.creator),album:clean(entry?.album)};
    }),
  };
}
async function request(path,token,fetcher,limit){
  if(typeof token!=='string'||!tokenPattern.test(token))throw Error('Collegamento ListenBrainz non valido');
  const url=API+path;
  const r=await fetcher(url,{method:'GET',redirect:'manual',credentials:'omit',cache:'no-store',referrerPolicy:'no-referrer',
    signal:AbortSignal.timeout(20000),headers:{accept:'application/json',authorization:'Token '+token}});
  if(r?.status!==200||r.redirected||(r.url&&r.url!==url)||!r.body)throw Error('ListenBrainz non disponibile');
  const stream=r.body.getReader(), chunks=[];
  let bytes=0;
  try{
    while (true) {
      const {value,done}=await stream.read();
      if(done)break;
      bytes+=value.length;
      if(bytes>limit)throw Error('Risposta ListenBrainz troppo grande');
      chunks.push(value);
    }
  }finally{try{await stream.cancel();}catch{}}
  const out=new Uint8Array(bytes);let offset=0;
  for(const chunk of chunks){out.set(chunk,offset);offset+=chunk.length;}
  return JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(out));
}
export async function validateListenBrainzToken({token,account,fetcher=fetch}){
  if(typeof account!=='string'||!account||account.length>200)return false;
  try{
    const j=await request('/validate-token',token,fetcher,4096);
    return j?.valid===true&&j.user_name===account;
  }catch{return false;}
}
export async function requestListenBrainzCopy({id,token,fetcher=fetch}){
  if(!ID.test(id))throw Error('Link Spotify non valido');
  return readListenBrainzJspf(await request('/playlist/spotify/'+id+'/tracks',token,fetcher,6000000),id);
}
export async function handleListenBrainzReview({storage,env,profile,link,normalizeLink,publishPublicCopy,readToken,vaultStatus,vaultEpoch,fetcher=fetch,now=Date.now}){
  if(profile!=='Ste'||env.LISTENBRAINZ_STE_REVIEW_V1!=='enabled')return fail(404,'Anteprima ListenBrainz non attiva');
  if(publishPublicCopy!==true)return fail(400,'Questa prova pubblica una copia della playlist su ListenBrainz.');
  const url=normalizeLink(link);
  const id=url?.kind==='spotify-playlist'?url.url.split('/').pop():'';
  if(!ID.test(id)||url.url!=='https://open.spotify.com/playlist/'+id)return fail(400,'Incolla un link diretto a una playlist Spotify');
  const scope={profile,account:env.LISTENBRAINZ_STE_ACCOUNT};
  const credential=await readToken(storage,env,scope);
  if(!credential)return fail(409,'ListenBrainz non collegato');
  const admitted=await storage.transaction(async tx=>{
    const time=now();
    if(await vaultEpoch(tx,env,scope)!==credential.epoch)return false;
    const history=(await tx.get(STATE)??[]).filter(job=>job.at>time-DAY);
    if(history.length>=8||history.some(j=>j.id===id||j.at>time-60000))return false;
    await tx.put(STATE,[...history,{id,at:time}]);
    return true;
  });
  if(!admitted)return fail(409,'Prova ListenBrainz già richiesta di recente. Nessun nuovo tentativo automatico.');
  try{
    // Do not cache track titles or a token in the queue; do not retry an uncertain
    // external outcome, because the external copy may already have been made.
    const stillLinked=async()=>{const s=await vaultStatus(storage,env,scope);return s.stored&&s.epoch===credential.epoch;};
    if(!await stillLinked())return fail(409,'ListenBrainz scollegato');
    const review=await requestListenBrainzCopy({id,token:credential.token,fetcher});
    if(!await stillLinked())return fail(409,'ListenBrainz scollegato');
    return {data:{ok:true,review}};
  }catch{return fail(502,'ListenBrainz non ha confermato il risultato. Nessun nuovo tentativo automatico.');}
}