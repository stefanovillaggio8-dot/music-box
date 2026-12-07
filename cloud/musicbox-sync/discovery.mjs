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
const unlabel = raw => norm(raw).replace(/\b(?:official (?:music video|video|audio|visualizer|lyric video)|music video|lyric video|lyrics|hq|hd|4k)\b/g,' ').replace(/\s+/g,' ').trim();
const removeArtistName = (text, name) => (' '+text+' ').replaceAll(' '+norm(name)+' ',' ').trim();
const seconds = iso => {
  const m = /^PT(?:(\d+)H)?(?:(\d+)M)?(?:(\d+(?:\.\d+)?)S)?$/.exec(iso ?? '');
  return m ? (+m[1]||0)*3600+(+m[2]||0)*60+(+m[3]||0) : 0;
};
const usableTrack = t => t?.origin === 'manual' && norm(t.title) && Array.isArray(t.artists) &&
  t.artists.length > 0 && t.artists.length <= 8 && t.artists.every(a=>typeof a === 'string' && norm(a)) &&
  typeof t.durationMs === 'number' && t.durationMs >= 1000 && t.durationMs <= 3600000;

// For collaborations, use the recording's own artist field, not the
// title, uploader identity or attribution notice. Keep literal single-act
// names (including ampersands) intact.
function commonsArtistsMatch(raw, expected) {
  const names=expected.map(norm);
  if(names.length===1)return norm(raw)===names[0];
  const separators=[...raw.matchAll(/\s*[,;]\s*|\s+(?:&|and|e|feat\.?|featuring|ft\.?)\s+/giu)];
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
  const expected = result.provider==='commons'?recordingTitle(track.title,track.artists):norm(track.title);
  let cleaned = result.provider==='commons'?recordingTitle(result.title,track.artists):unlabel(result.title);
  if(result.provider==='commons'){
    // Commons often uses the filename as ObjectName. Strip just the
    // authenticated author prefix, not any qualifier of the recording.
    const authorTitle=/^(.+?)\s+[-–—]\s+(.+)$/.exec(result.title);
    if(authorTitle&&norm(authorTitle[1])===norm(result.artist))cleaned=recordingTitle(authorTitle[2],track.artists);
  }
  const expectedWords = terms(expected), observedWords = terms(cleaned);
  const overlap = [...expectedWords].filter(w=>observedWords.has(w)).length / expectedWords.size;
  const titleExact = result.provider === 'commons' ? cleaned === expected : has(cleaned, expected);
  const residual=track.artists.reduce(removeArtistName,cleaned)
    .replace(/\b(?:feat|featuring|ft|x|with|by)\b/g,' ').replace(/\s+/g,' ').trim();
  const titleStrict=cleaned===expected || (result.provider==='youtube' && residual===expected);
  const artistText = norm(result.artist), lead = norm(track.artists[0]);
  const artistChannel = [lead, lead+" topic", lead+" vevo", lead+"vevo"].includes(artistText);
  const artistAligned = result.provider === 'commons' ? commonsArtistsMatch(result.artist,track.artists) :
    artistChannel || has(cleaned,lead);
  const contributors = result.provider==='commons' ? artistAligned : track.artists.slice(1).every(a=>has(artistText+' '+cleaned,norm(a)));
  const variantAligned = VARIANTS.every(rx=>rx.test(expected) === rx.test(cleaned));
  const durationGap = Math.abs(result.durationMs-track.durationMs);
  // A fixed 3.5 s window is too permissive for short tracks and samples.
  const allowedGap = Math.min(3500, Math.max(750, track.durationMs * .075));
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
    variantAligned && durationGood && (result.provider !== "youtube" || artistChannel), officialSignal, durationGap};
}

function sortAndChoose(track, items) {
  return items.map(x=>rank(track,x)).sort((a,b)=>Number(b.plausible)-Number(a.plausible) || b.confidence-a.confidence ||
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

async function commons(track, options) {
  const words = [safeQuery(recordingCore(track.title,track.artists)),safeQuery(track.artists[0])].filter(Boolean).join(' ');
  const result = await json(WIKI,{action:'query',generator:'search',gsrnamespace:6,
    gsrsearch:words+' filetype:audio',gsrlimit:12,prop:'imageinfo|videoinfo',viprop:'dimensions',
    iiprop:'url|extmetadata|mime|sha1',iilimit:1,format:'json',formatversion:2},options,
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
    if (!title || !artist) continue;
    const rights=openLicense(meta);
    const {url,sourceUrl}=urls;
    items.push({provider:'commons',title,artist,durationMs:Math.round(timing.duration*1000),sourceUrl,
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

async function youtube(track,options) {
  const key=options.youtubeKey?.trim();
  if (!key) return {status:'not-configured',candidates:[]};
  const headers={'X-Goog-Api-Key':key};
  const query=[safeQuery(track.title),...track.artists.slice(0,3).map(safeQuery),'official audio'].join(' ');
  const search=await json(YT+'search',{part:'id',type:'video',q:query,maxResults:10,
    fields:'items(id(videoId))'},options,headers);
  const ids=[...new Set((search.items??[]).map(x=>x.id?.videoId).filter(x=>typeof x==='string'&&VIDEO_ID.test(x)))];
  if (!ids.length) return {status:'no-match',candidates:[]};
  const videos=await json(YT+'videos',{part:'snippet,contentDetails,status',id:ids.join(','),
    fields:'items(id,snippet(title,channelTitle,liveBroadcastContent),contentDetails(duration),status(privacyStatus))'},
  options,headers);
  const wanted=new Set(ids);
  const rows=(videos.items??[]).filter(x=>wanted.has(x.id)&&x.status?.privacyStatus==='public' &&
      x.snippet?.liveBroadcastContent==='none' && seconds(x.contentDetails?.duration)>0)
    .map(x=>({provider:'youtube',title:cappedText(x.snippet.title),artist:cappedText(x.snippet.channelTitle),
      durationMs:Math.round(seconds(x.contentDetails.duration)*1000),sourceUrl:'https://www.youtube.com/watch?v='+x.id}));
  const candidates=sortAndChoose(track,rows);
  const [first,second]=candidates;
  const status=!(first?.plausible && first.confidence>=92)?'no-match':
    second?.plausible && first.confidence-second.confidence<8?'ambiguous':'matched';
  return {status,candidates};
}

async function safely(provider, track, options) {
  try {return await provider(track,options);}
  catch(error) {
    if (options.signal?.aborted) throw options.signal.reason ?? error;
    return {status:error.httpStatus===429||error.httpStatus===403?'limited':'unavailable',candidates:[]};
  }
}

export async function discoverSources(track, options={}) {
  if (!usableTrack(track)) return {status:'unsupported-origin',authorized:null,
    youtube:{status:'skipped',candidates:[]},commons:{status:'skipped',candidates:[]}};
  options.signal?.throwIfAborted();
  const [video,open]=await Promise.all([safely(youtube,track,options),safely(commons,track,options)]);
  const {authorized=null,...licensed}=open;
  return {status:open.status,authorized,youtube:video,commons:licensed};
}
