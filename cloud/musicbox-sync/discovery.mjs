// Independent source discovery. Spotify API data is not an input.
const WIKI = 'https://commons.wikimedia.org/w/api.php';
const YT = 'https://youtube.googleapis.com/youtube/v3/';
const VIDEO_ID = /^[\w-]{11}$/;
const VARIANTS = [
  /\blive\b|\bin concerto\b/, /\bremix\b|\bmix\b/, /\bremaster\w*\b/,
  /\bkaraoke\b|\binstrumental\b|\bacapella\b|\ba cappella\b/,
  /\bcover\b|\btribute\b/, /\bspeed up\b|\bsped up\b|\bslowed\b|\bnightcore\b/,
  /\bacoustic\b|\bunplugged\b/, /\bradio edit\b|\bextended\b|\bdemo\b/,
];
const value = (obj, key) => obj?.[key]?.value;
const compact = input => String(input ?? '').trim().slice(0, 400);
const plain = (input, truncate = true) => (truncate ? compact(input) : String(input ?? '')).replace(/<[^>]*>/g, ' ')
  .replace(/&(?:amp|quot|apos|nbsp|lt|gt|#\d+|#x[0-9a-f]+);/gi, token => {
    const key = token.slice(1, -1).toLowerCase();
    if (key[0] !== '#') return {amp:'&',quot:'"',apos:"'",nbsp:' ',lt:'<',gt:'>'}[key];
    const code = key[1] === 'x' ? parseInt(key.slice(2),16) : Number(key.slice(1));
    return code >= 32 && code <= 0x10ffff ? String.fromCodePoint(code) : ' ';
  });
const norm = input => plain(input).normalize('NFKD').replace(/\p{M}/gu,'').toLowerCase()
  .replace(/[^\p{L}\p{N}]+/gu,' ').trim();
const cappedText = input => plain(input).replace(/\s+/gu,' ').trim().slice(0,180);
const safeQuery = input => cappedText(input).replace(/[^\p{L}\p{N}\s'’+-]/gu,' ').trim();
const terms = input => new Set(norm(input).split(' ').filter(Boolean));
const has = (haystack, needle) => Boolean(needle) && (' '+haystack+' ').includes(' '+needle+' ');
const normalizedId = input => {
  const x = typeof input === 'string' ? input.trim().toUpperCase() : '';
  return /^[A-Z]{2}[A-Z0-9]{3}[0-9]{7}$/.test(x) ? x : '';
};
const reportingLabels = /(?:\s*[(\[]\s*(?:official (?:music video|video|audio|visualizer|lyric video)|music video|lyric video|lyrics|hq|hd|4k)\s*[)\]]|\s+[-\u2013\u2014]\s+(?:official (?:music video|video|audio|visualizer|lyric video)|music video|lyric video|lyrics|hq|hd|4k))$/iu;
const qualifiedVersions = [
  'live','in concerto','en vivo','in concert','ao vivo',
  'remix','remaster\\w*','re recorded','re recording','rerecorded','rehearsal','demo','alternate take','alt take','take \\d+',
  'karaoke','instrumental','acapella','a cappella','cover','tribute','sped up','speed up','slowed','nightcore',
  'acoustic','unplugged','radio edit','extended','clean version','explicit version','mono mix','stereo mix',
  'reaction(?: video)?','tutorial','lesson','parody','ringtone','8d(?: audio)?','reverb',
].map(mark=>({word:new RegExp('(?:^| )'+mark+'(?: |$)','u'),suffix:new RegExp('(?:^| )'+mark+'$','u')}));

// A source filename can contradict ObjectName even if ObjectName matches
// exactly. Check only marked suffixes or a terminal version word, never a
// description, uploader or inferred album name.
function markedVersionSegments(raw){
  const groups=[...raw.matchAll(/[\[(]([^()[\]]{1,100})[)\]]/gu)].map(x=>norm(x[1]));
  const dash=raw.match(/\s+[-\u2013\u2014]\s+([^-]{1,100})$/u);
  if(dash)groups.push(norm(dash[1]));
  return groups;
}
function filenameContradicts(sourceUrl,title,artists){
  let filename;
  try {filename=decodeURIComponent(new URL(sourceUrl).pathname.split('/').at(-1)).replace(/^File:/i,'').replace(/\.[^.]+$/,'').replace(/_/g,' ');}
  catch{return false;}
  const tail=norm(filename), groups=markedVersionSegments(filename);
  const expected=norm(title), titleVersions=markedVersionSegments(title), credits=artists.map(norm);
  if(tail===expected||credits.some(credit=>tail===credit+' '+expected))return false;
  return qualifiedVersions.some(({word,suffix})=>!titleVersions.some(g=>word.test(g))&&
      (groups.some(g=>word.test(g)&&!credits.includes(g))||
       (!word.test(expected)&&!credits.some(a=>word.test(a))&&suffix.test(tail))));
}
// Check the public file page and the actual media path independently.
export function commonsRecordingContradicts(track,{sourceUrl,url}){
  return filenameContradicts(sourceUrl,track.title,track.artists)||
    (Boolean(url)&&filenameContradicts(url,track.title,track.artists));
}
function youtubeTitleInfo(raw,track){
  let title=raw, artistPrefix=false;
  const expected=recordingTitle(track.title,track.artists);
  if(recordingTitle(title,track.artists)===expected)return {title:expected,artistPrefix};
  const pref=/^(.+?)(?:\s+[-\u2013\u2014\u00b7\u2022|]\s+|:\s+)(.+)$/u.exec(title);
  if(pref&&(norm(pref[1])===norm(track.artists[0])||commonsArtistsMatch(pref[1],track.artists))){
    artistPrefix=true;title=pref[2];
  }
  if(recordingTitle(title,track.artists)===expected)return {title:expected,artistPrefix};
  // Do not remove branding words from the middle of legitimate song titles.
  for(let n=0;n<3&&reportingLabels.test(title);n++)title=title.replace(reportingLabels,'').trim();
  return {title:recordingTitle(title,track.artists),artistPrefix};
}
const seconds = iso => {
  const m = /^PT(?:(\d+)H)?(?:(\d+)M)?(?:(\d+(?:\.\d+)?)S)?$/.exec(iso ?? '');
  return m ? (+m[1]||0)*3600+(+m[2]||0)*60+(+m[3]||0) : 0;
};
const usableTrack = t => (t?.origin === 'manual' || t?.origin === 'spotify-embed') && norm(t.title) && Array.isArray(t.artists) &&
  t.artists.length > 0 && t.artists.length <= 8 && t.artists.every(a=>typeof a === 'string' && norm(a)) &&
  typeof t.durationMs === 'number' && t.durationMs >= 1000 && t.durationMs <= 3600000;

// For collaborations, use the recording's own artist field, not the
// title, uploader identity or attribution notice. Keep literal single-act
// names (including ampersands) intact.
function commonsArtistsMatch(raw, expected) {
  const names=expected.map(norm);
  if(names.length===1)return norm(raw)===names[0];
  const separators=[...raw.matchAll(/\s*[,;]\s*|\s+(?:&|and|e|x|feat\.?|featuring|ft\.?)\s+/giu)];
  // Some artist names contain separators themselves (e.g. "Earth, Wind & Fire").
  // Match whole exact credits in order rather than splitting on every separator;
  // never infer an artist from a substring or from the source title alone.
  let starts=new Set([0]);
  for(const name of names.slice(0,-1)){
    const next=new Set();
    for(const start of starts)for(const match of separators){
      if(match.index>start && norm(raw.slice(start,match.index))===name)
        next.add(match.index+match[0].length);
    }
    starts=next;
    if(!starts.size)return false;
  }
  return [...starts].some(start=>norm(raw.slice(start))===names.at(-1));
}

// An export may put the same exact featured artists in both fields,
// while the recording registry keeps the suffix in only one. Compare
// the core title only when the explicit parenthetical suffix agrees
// with all named collaborators, without ignoring recording qualifiers.
function recordingCore(raw, artists) {
  const title=plain(raw).trim();
  if(artists.length<2)return title;
  const feature=/^(.+?)\s*([([])\s*(?:feat\.?|featuring|ft\.?)\s+([^()[\]]+)\s*([)\]])$/iu.exec(title);
  if(!feature)return title;
  const [, core, open, credits, close]=feature;
  return (open==='('?close===')':close===']')&&
      commonsArtistsMatch(credits.trim(),artists.slice(1)) ? core : title;
}
const recordingTitle=(raw,artists)=>norm(recordingCore(raw,artists));

function rank(track, result) {
  const expected=recordingTitle(track.title,track.artists);
  const yt=result.provider==='youtube'?youtubeTitleInfo(result.title,track):null;
  let cleaned=yt?.title??recordingTitle(result.title,track.artists);
  if(result.provider==='commons'){
    // Commons often uses the filename as ObjectName. Strip just the
    // authenticated author prefix, not any qualifier of the recording.
    const authorTitle=/^(.+?)\s+[-\u2013\u2014]\s+(.+)$/u.exec(result.title);
    if(authorTitle&&norm(authorTitle[1])===norm(result.artist))cleaned=recordingTitle(authorTitle[2],track.artists);
  }
  const expectedWords = terms(expected), observedWords = terms(cleaned);
  const overlap = [...expectedWords].filter(w=>observedWords.has(w)).length / expectedWords.size;
  const titleExact = result.provider === 'commons' ? cleaned === expected : has(cleaned, expected);
  const titleStrict=cleaned===expected;
  const artistText = norm(result.artist), lead = norm(track.artists[0]);
  const artistChannel = [lead, lead+" topic", lead+" vevo", lead+"vevo"].includes(artistText);
  const artistAligned = result.provider === 'commons' ? commonsArtistsMatch(result.artist,track.artists) :
    artistChannel || yt?.artistPrefix;
  const contributors = result.provider==='commons' ? artistAligned : track.artists.slice(1).every(a=>has(artistText+' '+norm(result.title),norm(a)));
  const variantAligned=VARIANTS.every(rx=>rx.test(expected)===rx.test(cleaned))&&
    (result.provider!=='commons'||!commonsRecordingContradicts(track,result));
  const suppliedId=normalizedId(track.isrc), candidateId=normalizedId(result.isrc);
  const idAgreement=suppliedId&&candidateId?(suppliedId===candidateId?'exact':'conflict'):'unknown';
  const expectedAlbum=norm(track.album), candidateAlbum=norm(result.album);
  const albumAgreement=expectedAlbum&&candidateAlbum?(expectedAlbum===candidateAlbum?'exact':'conflict'):'unknown';
  const versionMetadataAligned=idAgreement!=='conflict'&&(albumAgreement!=='conflict'||idAgreement==='exact');
  const durationGap = Math.abs(result.durationMs-track.durationMs);
  // A fixed 3.5 s window is too permissive for short tracks and samples.
  const allowedGap = Math.min(3500, Math.max(500, track.durationMs * .075));
  const durationGood = Number.isFinite(durationGap) && durationGap <= allowedGap;
  const officialSignal = result.provider === 'youtube' && artistAligned && (
    artistText === lead+' topic' || artistText === lead+' vevo' || artistText === lead+'vevo' ||
    (artistText === lead && /\bofficial (?:audio|video|music video)\b/.test(norm(result.title)))
  );
  const score = Math.max(0, Math.min(100,
    (titleStrict?42:titleExact?34:Math.round(overlap*29)) + (artistAligned?27:0) +
    (durationGood ? (durationGap <= 1200 ? 23 : 17) : durationGap <= 8000 ? 8 : 0) +
    (variantAligned?8:-32) + (officialSignal?6:0) - (contributors?0:10)
  ));
  return {...result, confidence:score, plausible:titleStrict && artistAligned && contributors &&
    variantAligned && durationGood && versionMetadataAligned && (result.provider !== "youtube" || artistChannel),
    officialSignal,durationGap,idAgreement,albumAgreement};
}

function sortAndChoose(track, items) {
  return items.map(x=>rank(track,x)).sort((a,b)=>Number(b.plausible)-Number(a.plausible) || b.confidence-a.confidence ||
    Number(b.idAgreement==='exact')-Number(a.idAgreement==='exact') ||
    Number(b.albumAgreement==='exact')-Number(a.albumAgreement==='exact') ||
    a.durationGap-b.durationGap || a.sourceUrl.localeCompare(b.sourceUrl));
}

async function json(url, params, options, headers) {
  const u = new URL(url);
  for (const [k,v] of Object.entries(params)) u.searchParams.set(k,String(v));
  const timeout = AbortSignal.timeout(12000);
  const signal = options.signal ? AbortSignal.any([options.signal, timeout]) : timeout;
  const res = await (options.fetchImpl ?? fetch)(u,{signal,headers,redirect:'error'});
  if (!res.ok) {
    const err = new Error('Discovery HTTP '+res.status);
    err.httpStatus=res.status;
    throw err;
  }
  const data = await res.json();
  if (data?.error) throw new Error('Discovery API error');
  return data;
}

function endpoints(commonsPage) {
  try {
    const file = new URL(commonsPage.url), page = new URL(commonsPage.descriptionurl);
    if (file.origin !== 'https://upload.wikimedia.org' || file.username || file.password ||
        page.origin !== 'https://commons.wikimedia.org' || page.username || page.password ||
        !/^\/wikipedia\/commons\/([a-f0-9])\/\1[a-f0-9]\/[^/]+$/i.test(file.pathname) ||
        !page.pathname.startsWith('/wiki/File:')) return null;
    file.search=''; file.hash=''; page.search=''; page.hash='';
    return {url:file.href, sourceUrl:page.href};
  } catch {return null;}
}

function plainCredit(raw, max = 500) {
  if (typeof raw !== 'string' || raw.length > 2000) return null;
  // Unlike titles used for search, never silently truncate a rights notice.
  const credit = plain(raw, false).replace(/\s+/gu,' ').trim();
  return credit.length <= max ? credit : null;
}

function openLicense(meta) {
  if (value(meta,'Restrictions') !== '' || value(meta,'DeletionReason') ||
      /^(true|1)$/i.test(String(value(meta,'NonFree')))) return null;
  const key=value(meta,'License'), short=value(meta,'LicenseShortName');
  const attribution=String(value(meta,'AttributionRequired')).toLowerCase();
  const version=/^cc-by-(3\.0|4\.0)$/.exec(key ?? '')?.[1];
  const isZero=key==='cc0'&&short==='CC0'&&attribution==='false';
  const isBy=version&&short==='CC BY '+version&&attribution==='true';
  if (!isZero && !isBy) return null;
  try {
    const uri = new URL(value(meta,'LicenseUrl'));
    const base=isZero?'/publicdomain/zero/1.0':'/licenses/by/'+version;
    if (!['https:','http:'].includes(uri.protocol)||uri.hostname!=='creativecommons.org'||
        uri.username||uri.password||uri.port||uri.search||uri.hash||
        !uri.pathname.startsWith(base)||! /^(?:\/(?:deed(?:\.[a-z-]+)?|legalcode)?)?$/i.test(uri.pathname.slice(base.length)))
      return null;
    if(isZero)return {license:'CC0-1.0',licenseUrl:'https://creativecommons.org'+base+'/',credit:''};
    const declared=[
      'Attribution','Artist','Credit','CopyrightNotice','LicenseNotice','Disclaimer','Modified',
    ].map(k=>value(meta,k));
    const bits=declared.map(v=>v==null?'':plainCredit(v));
    if(bits.includes(null))return null;
    const [custom,author,source,...notices]=bits;
    const named=custom||author;
    if(!norm(named)||/^(?:unknown(?: author)?|anonymous|n a|not available|own work)$/i.test(norm(named)))return null;
    const credit=[...new Set([named,...(!custom&&source&&source!=='Own work'?[source]:[]),...notices].filter(Boolean))].join(' · ');
    if(credit.length>500)return null;
    return {license:'CC-BY-'+version,licenseUrl:'https://creativecommons.org'+base+'/',credit};
  } catch {return null;}
}

// Commons can return large unused descriptions and template data per result.
// Keep every field used for matching, license checks and attribution.
const commonsMetadataFields = ['ObjectName','Artist','Album','ISRC','Restrictions','DeletionReason',
  'NonFree','License','LicenseShortName','AttributionRequired','LicenseUrl','Attribution','Credit',
  'CopyrightNotice','LicenseNotice','Disclaimer','Modified'].join('|');

async function commonsQuery(track,words,options) {
  options.signal.throwIfAborted();
  const result = await json(WIKI,{action:'query',generator:'search',gsrnamespace:6,
    gsrsearch:words+' filetype:audio',gsrlimit:12,prop:'imageinfo|videoinfo',viprop:'dimensions',
    iiprop:'url|extmetadata|mime|sha1',iiextmetadatafilter:commonsMetadataFields,
    iilocalonly:1,iilimit:1,format:'json',formatversion:2},options,
  {'User-Agent':'MusicBoxSourceDiscovery/1.0 (https://github.com/stefanovillaggio8-dot/music-box)'});
  const items=[];
  for (const page of (result.query?.pages??[])) {
    const info=page.imageinfo?.[0], timing=page.videoinfo?.[0];
    if (!info || page.ns!==6 || page.imagerepository!=='local' ||
        !Number.isFinite(timing?.duration) || timing.width!==0 || timing.height!==0 ||
        !/^(?:audio\/|application\/ogg$)/i.test(info.mime??'')) continue;
    const urls=endpoints(info);
    if (!urls) continue;
    const meta=info.extmetadata;
    // Do not match on a truncated title or artist. A suffix beyond the
    // display limit may name a different recording or additional performers.
    const title=plainCredit(value(meta,'ObjectName'),180);
    const artist=plainCredit(value(meta,'Artist'),180);
    const album=plainCredit(value(meta,'Album'),160);
    const isrc=normalizedId(plainCredit(value(meta,'ISRC'),20));
    if (!title || !artist) continue;
    const rights=openLicense(meta);
    const {url,sourceUrl}=urls;
    items.push({provider:'commons',title,artist,...(album?{album}:{}),...(isrc?{isrc}:{}),durationMs:Math.round(timing.duration*1000),sourceUrl,
      license:null, ...(rights?{...rights,url,sha1:/^[a-f0-9]{40}$/i.test(info.sha1??'')?info.sha1.toLowerCase():null}:{})});
  }
  const candidates=sortAndChoose(track,items);
  const eligible=candidates.filter(x=>x.license && x.sha1 && x.plausible && x.confidence>=94);
  const first=eligible[0];
  // Even two entries for the same URL are ambiguous if their verified
  // digest metadata disagrees. Only byte-identical copies are equivalent.
  const ambiguous=Boolean(first && eligible.some(x=>x.sha1!==first.sha1));
  return {status:ambiguous?'ambiguous':first?'ready':'no-authorized-source',candidates,
    authorized:!ambiguous&&first?{url:first.url,license:first.license,sourceUrl:first.sourceUrl,
      confidence:first.confidence,title:first.title,artist:first.artist,durationMs:first.durationMs,
      sha1:first.sha1,licenseUrl:first.licenseUrl,credit:first.credit}:null};
}

async function commons(track,options) {
  const title=safeQuery(recordingCore(track.title,track.artists)), artist=safeQuery(track.artists[0]);
  const timeout=AbortSignal.timeout(12000);
  const signal=options.signal?AbortSignal.any([options.signal,timeout]):timeout;
  const scoped={...options,signal};
  const primary=await commonsQuery(track,[title,artist].filter(Boolean).join(' '),scoped);
  signal.throwIfAborted();
  // One alternate phrasing can recover the exact recording from a different
  // result window. Never shop for a different rights claim for a plausible
  // primary match, and never retry a blocked or rate-limited provider here.
  if(primary.status!=='no-authorized-source'||primary.candidates.some(x=>x.plausible)||!title||!artist)
    return primary;
  const alternate=await commonsQuery(track,'"'+artist+'" "'+title+'"',scoped);
  signal.throwIfAborted();
  return alternate.candidates.length?alternate:primary;
}

async function youtubeQuery(track,query,headers,options) {
  const search=await json(YT+'search',{part:'id',type:'video',q:query,maxResults:10,
    fields:'items(id(videoId))'},options,headers);
  const ids=[...new Set((search.items??[]).map(x=>x.id?.videoId).filter(x=>typeof x==='string'&&VIDEO_ID.test(x)))].slice(0,10);
  if (!ids.length) return {status:'no-match',candidates:[]};
  const videos=await json(YT+'videos',{part:'snippet,contentDetails,status',id:ids.join(','),
    fields:'items(id,snippet(title,channelTitle,liveBroadcastContent),contentDetails(duration),status(privacyStatus))'},
  options,headers);
  const wanted=new Set(ids);
  const rows=(videos.items??[]).filter(x=>wanted.has(x.id)&&x.status?.privacyStatus==='public' &&
      x.snippet?.liveBroadcastContent==='none' && seconds(x.contentDetails?.duration)>0)
    .map(x=>({provider:'youtube',title:plainCredit(x.snippet.title,180),artist:plainCredit(x.snippet.channelTitle,180),
      durationMs:Math.round(seconds(x.contentDetails.duration)*1000),sourceUrl:'https://www.youtube.com/watch?v='+x.id}))
    .filter(x=>x.title&&x.artist);
  const candidates=sortAndChoose(track,rows);
  const [first,second]=candidates;
  const status=!(first?.plausible && first.confidence>=92)?'no-match':
    second?.plausible && first.confidence-second.confidence<8?'ambiguous':'matched';
  return {status,candidates};
}

async function youtube(track,options) {
  const key=options.youtubeKey?.trim();
  if (!key) return {status:'not-configured',candidates:[]};
  const headers={'X-Goog-Api-Key':key};
  const title=safeQuery(recordingCore(track.title,track.artists)), artists=track.artists.slice(0,3).map(safeQuery);
  if(!title||!artists[0])return {status:'no-match',candidates:[]};
  const query=[title,...artists,'official audio'].join(' ');
  const fallback=[artists[0],title,...artists.slice(1)].join(' ');
  const first=await youtubeQuery(track,query,headers,options);
  // One alternate phrasing may surface the next good result; never retry a
  // denied/rate-limited request or turn an ambiguity into a winner this way.
  if(!options.videoFallback||first.status!=='no-match'||first.candidates.some(x=>x.plausible)||query===fallback)return first;
  const second=await youtubeQuery(track,fallback,headers,options);
  return second.candidates.length?second:first;
}

const creatorCatalogue='https://incompetech.com/music/royalty-free/pieces.json';
const creatorCatalogueBytes=2*1024*1024;
async function catalogueJson(options){
  const timeout=AbortSignal.timeout(16000);
  const signal=options.signal?AbortSignal.any([options.signal,timeout]):timeout;
  const res=await (options.fetchImpl??fetch)(new URL(creatorCatalogue),{signal,redirect:'error',headers:{accept:'application/json'}});
  if(!res.ok){
    const err=new Error('Creator catalogue HTTP '+res.status);
    err.httpStatus=res.status;
    throw err;
  }
  if(!res.body||Number(res.headers.get('content-length'))>creatorCatalogueBytes)throw Error('Creator catalogue too large');
  const reader=res.body.getReader(), chunks=[];
  let size=0;
  try{
    while(true){
      signal.throwIfAborted();
      const {value,done}=await reader.read();
      if(done)break;
      size+=value.length;
      if(size>creatorCatalogueBytes){await reader.cancel();throw Error('Creator catalogue too large');}
      chunks.push(value);
    }
    const rows=JSON.parse(await new Blob(chunks).text());
    if(!Array.isArray(rows)||rows.length>5000)throw Error('Invalid creator catalogue');
    return rows;
  }finally{reader.releaseLock();}
}
async function lookupCreatorCatalogue(track,options){
  if(track.artists.length!==1||norm(track.artists[0])!=='kevin macleod')
    return {status:'skipped',candidates:[]};
  const isrc=normalizedId(track.isrc), title=recordingTitle(track.title,track.artists);
  if(track.isrc&&!isrc)return {status:'no-match',candidates:[]};
  const catalogue=await catalogueJson(options), candidates=[];
  for(const entry of catalogue){
    const ownTitle=plainCredit(entry?.title,180), ownId=normalizedId(entry?.isrc);
    if(!ownTitle||!ownId||recordingTitle(ownTitle,track.artists)!==title||(isrc&&ownId!==isrc)||
       typeof entry.filename!=='string'||entry.filename.length>200||
       !/^[\p{L}\p{N}][\p{L}\p{M}\p{N} _.,!()'&+-]*\.mp3$/u.test(entry.filename))continue;
    const time=/^(\d{2}):([0-5]\d):([0-5]\d)$/.exec(entry.length??'');
    if(!time)continue;
    const durationMs=(Number(time[1])*3600+Number(time[2])*60+Number(time[3]))*1000;
    if(Math.abs(durationMs-track.durationMs)>2000)continue;
    const page=new URL('https://incompetech.com/music/royalty-free/index.html');
    page.searchParams.set('Search','Search');
    page.searchParams.set('isrc',ownId);
    // A public inventory is not an immutable audio proof. Never construct or
    // return a downloadable media URL here, or make these rows eligible
    // for the converter's authorized-source path.
    candidates.push({title:ownTitle,artist:'Kevin MacLeod',isrc:ownId,durationMs,sourceUrl:page.href});
    if(candidates.length>1)return {status:'ambiguous',candidates:[]};
  }
  return {status:candidates.length?'candidate':'no-match',candidates};
}

async function safely(provider, track, options) {
  try {return await provider(track,options);}
  catch(error) {
    if (options.signal?.aborted) throw options.signal.reason ?? error;
    return {status:error.httpStatus===429||error.httpStatus===403?'limited':'unavailable',candidates:[]};
  }
}

// Commons sometimes puts the recording ID into both the title and filename.
// A label alone is not rights or recording proof. Use it only to recover a
// missed match corroborated by the independent creator catalogue. The audio
// and licence still come from Commons, with the original file's checksum.
function creatorTaggedCommons(track,commons,catalogue) {
  const isrc=normalizedId(track.isrc), creator=catalogue.candidates?.[0];
  if(!isrc||catalogue.status!=='candidate'||catalogue.candidates.length!==1||creator.isrc!==isrc)
    return null;
  const title=recordingTitle(creator.title,track.artists);
  const label=/^(.*\S)\s+\(ISRC ([A-Z]{2}[A-Z0-9]{3}[0-9]{7})\)$/u;
  const taggedTitle=text=>{
    const found=label.exec(text);
    return found?.[2]===isrc&&recordingTitle(found[1],track.artists)===title ? found[1] : '';
  };
  const mp3Basename=href=>{
    try {
      return decodeURIComponent(new URL(href).pathname.split('/').at(-1)).replace(/^File:/u,'')
        .replace(/_/g,' ').replace(/\.mp3$/iu,'');
    }catch{return '';}
  };
  const matches=[];
  for(const entry of commons.candidates){
    const checkedTitle=taggedTitle(entry.title);
    if(!entry.license||!entry.sha1||!checkedTitle||entry.isrc&&entry.isrc!==isrc||
       !/\.mp3$/iu.test(entry.url??'')||!/\.mp3$/iu.test(entry.sourceUrl??'')||
       !taggedTitle(mp3Basename(entry.url))||!taggedTitle(mp3Basename(entry.sourceUrl)))continue;
    const candidate=rank(track,{...entry,title:checkedTitle,isrc});
    if(candidate.plausible&&candidate.confidence>=94)matches.push(candidate);
  }
  if(!matches.length)return null;
  const [first]=matches;
  if(matches.some(candidate=>candidate.sha1!==first.sha1))return {status:'ambiguous',authorized:null};
  return {status:'ready',authorized:{url:first.url,license:first.license,sourceUrl:first.sourceUrl,
    confidence:first.confidence,title:first.title,artist:first.artist,durationMs:first.durationMs,
    sha1:first.sha1,licenseUrl:first.licenseUrl,credit:first.credit,isrc}};
}

export async function discoverSources(track, options={}) {
  if (!usableTrack(track)) return {status:'unsupported-origin',authorized:null,
    youtube:{status:'skipped',candidates:[]},commons:{status:'skipped',candidates:[]}};
  options.signal?.throwIfAborted();
  const videoLookup=()=>options.includeVideoHints===false||track.origin==="spotify-embed"
    ?Promise.resolve({status:"skipped",candidates:[]}):safely(youtube,track,options);
  const audioLookup=safely(commons,track,options);
  const [video,open]=await Promise.all([
    options.reviewVideoOnly
      ? audioLookup.then(audio=>audio.status==='no-authorized-source'
        ?videoLookup():{status:'skipped',candidates:[]})
      : videoLookup(),
    audioLookup
  ]);
  const {authorized=null,...licensed}=open;
  const catalogue=options.includeOfficialCatalog&&!authorized&&open.status==='no-authorized-source'
    ?await safely(lookupCreatorCatalogue,track,options)
    :{status:'skipped',candidates:[]};
  const corroborated=open.status==='no-authorized-source'&&!open.candidates.some(entry=>entry.plausible)
    ?creatorTaggedCommons(track,open,catalogue):null;
  return {status:corroborated?.status??open.status,authorized:corroborated?corroborated.authorized:authorized,
    youtube:video,commons:licensed,...(options.includeOfficialCatalog?{catalogue}:{})};
}
