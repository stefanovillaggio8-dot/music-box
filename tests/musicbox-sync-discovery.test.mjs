import {test} from 'node:test';
import assert from 'node:assert/strict';
import {discoverSources} from '../cloud/musicbox-sync/discovery.mjs';

const row={origin:'manual',title:'Aria Blu',artists:['Giulia'],durationMs:210000};
const cc0=extra=>Object.fromEntries(Object.entries({ObjectName:'Aria Blu',Artist:'<a>Giulia</a>',
  License:'cc0',LicenseShortName:'CC0',AttributionRequired:'false',Restrictions:'',
  LicenseUrl:'https://creativecommons.org/publicdomain/zero/1.0/',...extra}).map(([k,v])=>[k,{value:v}]));
function page({slug='Aria_Blu.ogg',duration=210,meta=cc0(),host='https://upload.wikimedia.org',
  sha1='c'.repeat(40),width=0,height=0,dirs='c/c2'}={}) {
  return {ns:6,imagerepository:'local',videoinfo:[{duration,width,height}],imageinfo:[{
    url:host+'/wikipedia/commons/'+dirs+'/'+slug+'?utm_source=x',
    descriptionurl:'https://commons.wikimedia.org/wiki/File:'+slug,mime:'application/ogg',sha1,extmetadata:meta}]};
}
const vid=(id,title,channelTitle,duration='PT3M30S',liveBroadcastContent='none')=>({id,
  snippet:{title,channelTitle,liveBroadcastContent},contentDetails:{duration},status:{privacyStatus:'public'}});
const data=(value,status=200)=>new Response(JSON.stringify(value),{status,headers:{'content-type':'application/json'}});
function scripted({pages=[],videos=[],youtubeStatus=200,calls=[]}={}) {
  return async (u, opts)=>{
    calls.push({url:u,headers:opts.headers,redirect:opts.redirect});
    if(u.hostname==='commons.wikimedia.org') return data({query:{pages}});
    if(u.pathname.endsWith('/search')) return data({items:videos.map(x=>({id:{videoId:x.id}}))},youtubeStatus);
    if(u.pathname.endsWith('/videos')) return data({items:videos});
    throw Error('Unexpected request');
  };
}
test('a Spotify-origin row and unknown provenance never make any network request',async()=>{
  const calls=[];
  for(const origin of ['spotify',undefined,'external']) {
    const r=await discoverSources({...row,origin},{youtubeKey:'test',fetchImpl:scripted({calls})});
    assert.equal(r.status,'unsupported-origin');
    assert.equal(r.authorized,null);
  }
  assert.deepEqual(calls,[]);
});
test('Commons projects only required matching and rights metadata without accepting restricted audio',async()=>{
  const meta=cc0({Restrictions:'personality',Artist:'Giulia'});
  const r=await discoverSources(row,{fetchImpl:async url=>{
    assert.equal(url.searchParams.get('iilocalonly'),'1');
    const fields=url.searchParams.get('iiextmetadatafilter').split('|');
    assert.deepEqual(new Set(fields),new Set(['ObjectName','Artist','Album','ISRC','Restrictions',
      'DeletionReason','NonFree','License','LicenseShortName','AttributionRequired','LicenseUrl',
      'Attribution','Credit','CopyrightNotice','LicenseNotice','Disclaimer','Modified']));
    const projected=Object.fromEntries(Object.entries(meta).filter(([key])=>fields.includes(key)));
    return data({query:{pages:[page({meta:projected})]}});
  }});
  assert.equal(r.status,'no-authorized-source');
  assert.equal(r.authorized,null);
});
test('only an exact licensed original audio source on Commons may be handed to the converter',async()=>{
  const pages=[page({slug:'wrong.ogg',host:'https://upload.wikimedia.org.evil.test'}),
    page({slug:'video.ogg',width:320,height:180}),
    page({slug:'ambiguous.ogg',meta:cc0({Artist:'Not Giulia'})}),
    page({slug:'expired.ogg',meta:cc0({LicenseUrl:'https://creativecommons.org.evil.test/publicdomain/zero/1.0/'})}),
    page()];
  const r=await discoverSources(row,{fetchImpl:scripted({pages})});
  assert.equal(r.status,'ready');
  assert.deepEqual(r.authorized,{url:'https://upload.wikimedia.org/wikipedia/commons/c/c2/Aria_Blu.ogg',
    sourceUrl:'https://commons.wikimedia.org/wiki/File:Aria_Blu.ogg',license:'CC0-1.0',confidence:100,
    title:'Aria Blu',artist:'Giulia',durationMs:210000,sha1:'c'.repeat(40),
    licenseUrl:'https://creativecommons.org/publicdomain/zero/1.0/',credit:''});
  assert.equal(r.commons.candidates.find(c=>c.title==='Aria Blu' && c.sourceUrl.includes('expired')).url,undefined);
  assert.equal(r.youtube.status,'not-configured');
});
const ccby=(version,extra)=>cc0({License:'cc-by-'+version,LicenseShortName:'CC BY '+version,
  AttributionRequired:'true',LicenseUrl:'https://creativecommons.org/licenses/by/'+version,
  Credit:'<span>Own work</span>',...extra});
test('verified CC BY (international 4.0 and unported 3.0) retains attribution and exact license URL',async()=>{
  for(const version of ['4.0','3.0']){
    const meta=ccby(version,{ObjectName:'Giulia - Aria Blu',Attribution:'<a>Giulia &amp; Luca</a>',
      CopyrightNotice:'© Giulia &amp; Luca',Disclaimer:'No warranty'});
    const r=await discoverSources(row,{fetchImpl:scripted({pages:[page({meta,dirs:'1/1a'})]})});
    assert.equal(r.status,'ready');
    assert.equal(r.authorized.license,'CC-BY-'+version);
    assert.equal(r.authorized.licenseUrl,'https://creativecommons.org/licenses/by/'+version+'/');
    assert.equal(r.authorized.credit,'Giulia & Luca · © Giulia & Luca · No warranty');
    assert.equal(r.authorized.artist,'Giulia');
  }
});
test('rejects confusing license variants, uncredited CC BY, contradictory rights and active deletion',async()=>{
  const pages=[
    page({meta:ccby('4.0',{Artist:'Unknown author'})}),
    page({meta:ccby('4.0',{Attribution:'Unavailable',Restrictions:'personality'})}),
    page({meta:ccby('4.0'),dirs:'1/2a'}),
    page({meta:ccby('4.0',{Attribution:'a'.repeat(2001)})}),
    page({meta:ccby('4.0',{DeletionReason:'Pending'})}),
    page({meta:ccby('4.0',{License:'cc-by-nd-4.0',LicenseShortName:'CC BY-ND 4.0',LicenseUrl:'https://creativecommons.org/licenses/by-nd/4.0/'})}),
    page({meta:ccby('4.0',{License:'cc-by-nc-4.0',LicenseShortName:'CC BY-NC 4.0',LicenseUrl:'https://creativecommons.org/licenses/by-nc/4.0/'})}),
    page({meta:ccby('4.0',{License:'cc-by-sa-4.0',LicenseShortName:'CC BY-SA 4.0',LicenseUrl:'https://creativecommons.org/licenses/by-sa/4.0/'})}),
    page({meta:ccby('3.0',{LicenseUrl:'https://creativecommons.org/licenses/by/3.0/it/'})}),
    page({meta:ccby('4.0',{AttributionRequired:'false'})}),
    page({meta:ccby('4.0',{NonFree:'true'})}),
    page({meta:ccby('4.0',{LicenseUrl:'https://creativecommons.org/licenses/by/4.0/?example=bad'})}),
  ];
  const r=await discoverSources(row,{fetchImpl:scripted({pages})});
  assert.equal(r.authorized,null);
  assert.ok(r.commons.candidates.every(x=>!x.license&&!x.url));
});
test('distinct authorized recordings are ambiguous; byte-identical copies are not',async()=>{
  const second=sha1=>page({slug:'Alternative.ogg',sha1});
  let r=await discoverSources(row,{fetchImpl:scripted({pages:[page(),second('a'.repeat(40))]})});
  assert.equal(r.status,'ambiguous');
  assert.equal(r.authorized,null);
  r=await discoverSources(row,{fetchImpl:scripted({pages:[page(),second('c'.repeat(40))]})});
  assert.equal(r.status,'ready');
});
test('near matches, different versions, missing terms, and attribution requirements fail closed',async()=>{
  const pages=[page({duration:203}),page({meta:cc0({ObjectName:'Aria Blu (Live)'})}),
    page({meta:cc0({License:undefined})}),
    page({sha1:null}),
    page({meta:cc0({AttributionRequired:'true'})}),
    page({meta:cc0({Restrictions:undefined})})];
  const r=await discoverSources(row,{fetchImpl:scripted({pages})});
  assert.equal(r.status,'no-authorized-source');
  assert.equal(r.authorized,null);
});
test('YouTube ranks official signals, duration and title-version, without issuing an audio URL',async()=>{
  const calls=[];
  const videos=[vid('aaaaaaaaaaa','Giulia - Aria Blu (Live)','Giulia','PT3M30S','live'),
    vid('bbbbbbbbbbb','Giulia - Aria Blu (Official Music Video)','Giulia','PT4M11S'),
    vid('ccccccccccc','Aria Blu','Giulia - Topic'),
    vid('ddddddddddd','Giulia - Aria Blu (Slowed)','Giulia'),
    vid('eeeeeeeeeee','Giulia - Aria Blu (Rehearsal)','Giulia')];
  const r=await discoverSources(row,{youtubeKey:'fake-test-key',fetchImpl:scripted({calls,videos})});
  assert.equal(r.authorized,null);
  assert.equal(r.youtube.status,'matched');
  assert.equal(r.youtube.candidates[0].sourceUrl,'https://www.youtube.com/watch?v=ccccccccccc');
  assert.equal(r.youtube.candidates[0].officialSignal,true);
  assert.equal(r.youtube.candidates.find(x=>x.sourceUrl.includes('eeee')).plausible,false);
  assert.ok(r.youtube.candidates.every(x=>x.url===undefined));
  assert.ok(calls.every(x=>!String(x.url).includes('fake-test-key') && x.redirect==='error'));
  assert.ok(calls.filter(x=>x.url.hostname==='youtube.googleapis.com').every(x=>x.headers['X-Goog-Api-Key']==='fake-test-key'));
  assert.equal(calls.find(x=>x.url.hostname==='commons.wikimedia.org').headers['X-Goog-Api-Key'],undefined);
});
test('close YouTube candidates stay ambiguous and API limits do not block independently licensed audio',async()=>{
  const videos=[vid('ccccccccccc','Aria Blu','Giulia - Topic'),
    vid('ddddddddddd','Giulia - Aria Blu (Official Audio)','Giulia')];
  let r=await discoverSources(row,{youtubeKey:'test',fetchImpl:scripted({videos})});
  assert.equal(r.youtube.status,'ambiguous');
  r=await discoverSources(row,{youtubeKey:'test',fetchImpl:scripted({pages:[page()],youtubeStatus:403})});
  assert.equal(r.youtube.status,'limited');
  assert.equal(r.status,'ready');
});


test('short source matching has a bounded, duration-proportional tolerance',async()=>{
  const short={...row,durationMs:8000};
  const pages=[page({slug:'wrong-length.ogg',duration:9.1}),page({slug:'exact.ogg',duration:8.1})];
  const r=await discoverSources(short,{fetchImpl:scripted({pages})});
  assert.equal(r.status,'ready');
  assert.match(r.authorized.url,/exact\.ogg$/);
  assert.equal(r.commons.candidates.find(x=>x.sourceUrl.includes('wrong-length')).plausible,false);
});

test('mirrors cannot self-identify as authoritative by copying the official title',async()=>{
  const videos=[vid('aaaaaaaaaaa','Giulia - Aria Blu (Official Audio)','Giulia Fan Archive'),
    vid('bbbbbbbbbbb','Giulia - Aria Blu','MusicMirror'),
    vid('ccccccccccc','Aria Blu','Giulia - Topic','PT3M28S')];
  let r=await discoverSources(row,{youtubeKey:'test',fetchImpl:scripted({videos:videos.slice(0,2)})});
  assert.equal(r.youtube.status,'no-match');
  assert.equal(r.authorized,null);
  assert.ok(r.youtube.candidates.every(x=>!x.plausible&&!x.officialSignal));
  r=await discoverSources(row,{youtubeKey:'test',fetchImpl:scripted({videos})});
  assert.equal(r.youtube.status,'matched');
  assert.equal(r.youtube.candidates[0].sourceUrl,'https://www.youtube.com/watch?v=ccccccccccc');
});

test('Commons artist prefix accepts typography separators without removing recording qualifiers',async()=>{
  const emdash=String.fromCodePoint(0x2014);
  const pages=[page({slug:'live.ogg',meta:cc0({ObjectName:'Giulia '+emdash+' Aria Blu (Live)'})}),
    page({slug:'original.ogg',meta:cc0({ObjectName:'Giulia '+emdash+' Aria Blu'})})];
  const r=await discoverSources(row,{fetchImpl:scripted({pages})});
  assert.equal(r.status,'ready');
  assert.match(r.authorized.url,/original\.ogg$/);
});

test('Commons collaborations must explicitly declare every requested artist in recording credits',async()=>{
  const collab={...row,artists:['Giulia','Luca']};
  const verified=page({meta:cc0({Artist:'<a>Giulia</a> &amp; <a>Luca</a>'})});
  const found=await discoverSources(collab,{fetchImpl:scripted({pages:[verified]})});
  assert.equal(found.status,'ready');
  assert.equal(found.authorized.artist,'Giulia & Luca');
  for(const meta of [
    cc0({Artist:'Giulia',Attribution:'Giulia & Luca'}),
    cc0({Artist:'Giulia & Lucano'}),
    cc0({Artist:'Giulia & Luca & Mario'}),
    cc0({Artist:'Giulia',ObjectName:'Aria Blu (feat. Luca)'}),
    cc0({Artist:'Luca & Giulia'}),
  ]){
    const rejected=await discoverSources(collab,{fetchImpl:scripted({pages:[page({meta})]})});
    assert.equal(rejected.authorized,null);
  }
  const act=await discoverSources({...row,artists:['Giulia & Luca']},{fetchImpl:scripted({pages:[verified]})});
  assert.equal(act.status,'ready');
  const extra=await discoverSources(row,{fetchImpl:scripted({pages:[verified]})});
  assert.equal(extra.authorized,null);
});

test('licensed collaborations normalize only an exact already-credited feature suffix',async()=>{
  const collab={...row,artists:['Giulia','Luca','Sara']};
  const scan=(title,objectName,artist='Giulia feat. Luca & Sara')=>discoverSources({...collab,title},{
    fetchImpl:scripted({pages:[page({meta:cc0({ObjectName:objectName,Artist:artist})})]})
  });
  assert.equal((await scan('Aria Blu (feat. Luca & Sara)','Aria Blu')).status,'ready');
  assert.equal((await scan('Aria Blu','Giulia feat. Luca & Sara — Aria Blu [ft. Luca & Sara]')).status,'ready');
  for(const name of ['Aria Blu (feat. Sara & Luca)','Aria Blu [feat. Luca & Sara)', 'Aria Blu (feat. Luca & Sara) (Live)',
    'Aria Blu (feat. Luca & Sara Live)','Aria Blu (feat. Luca)', 'Aria Blu (feat. Luca & Sara & Marco)']){
    assert.equal((await scan('Aria Blu',name)).authorized,null,name);
  }
  assert.equal((await scan('Aria Blu (feat. Luca & Sara)','Aria Blu','Giulia')).authorized,null);
});

test('ordered Commons credits preserve separators inside a named act and keep query focused',async()=>{
  const collab={...row,title:'Aria Blu (feat. Earth, Wind & Fire)',artists:['Giulia','Earth, Wind & Fire']};
  const calls=[];
  const official=page({meta:cc0({Artist:'Giulia feat. Earth, Wind &amp; Fire'})});
  const found=await discoverSources(collab,{fetchImpl:scripted({calls,pages:[official]})});
  assert.equal(found.status,'ready');
  assert.equal(calls.length,1);
  assert.equal(calls[0].url.searchParams.get('gsrsearch'),'Aria Blu Giulia filetype:audio');
  for(const artist of ['Giulia feat. Earth, Wind & Fire & Sara','Earth, Wind & Fire feat. Giulia','Giulia feat. Earth']) {
    const rejected=await discoverSources(collab,{fetchImpl:scripted({pages:[page({meta:cc0({Artist:artist})})]})});
    assert.equal(rejected.authorized,null,artist);
  }
  const rejected=await discoverSources({...collab,title:'Aria Blu (feat. Sara)'},{
    fetchImpl:scripted({pages:[official]})});
  assert.equal(rejected.authorized,null);
});

test('Commons never accepts a title or artist that matches only after truncation',async()=>{
  for(const meta of [
    cc0({ObjectName:'Aria Blu'+' '.repeat(450)+'(Live)'}),
    cc0({Artist:'Giulia'+' '.repeat(450)+'feat. Luca'}),
    cc0({ObjectName:'Aria Blu'+' '.repeat(2010)+'(Live)'}),
  ]){
    const r=await discoverSources(row,{fetchImpl:scripted({pages:[page({meta})]})});
    assert.equal(r.authorized,null);
  }
});

test('duplicate Commons rows must have the same digest, even for one URL',async()=>{
  const first=page();
  let r=await discoverSources(row,{fetchImpl:scripted({pages:[first,page({sha1:'d'.repeat(40)})]})});
  assert.equal(r.status,'ambiguous');
  assert.equal(r.authorized,null);
  r=await discoverSources(row,{fetchImpl:scripted({pages:[first,page({sha1:'C'.repeat(40)})]})});
  assert.equal(r.status,'ready');
  assert.equal(r.authorized.sha1,'c'.repeat(40));
});

test('matched song object labels do not hide a distinct recording in the authorized file name',async()=>{
  for(const name of ['Aria_Blu_(Live_at_Rome).ogg','Aria_Blu_2020_Remastered.ogg',
    'Aria_Blu_(Alternate_take).ogg','Aria_Blu_Instrumental.ogg','Aria_Blu_(en_vivo).ogg']) {
    const r=await discoverSources(row,{fetchImpl:scripted({pages:[page({slug:name})]})});
    assert.equal(r.authorized,null,name);
  }
  const exact=await discoverSources({...row,title:'Aria Blu (Live)'},{fetchImpl:scripted({pages:[
    page({slug:'Aria_Blu_(Live).ogg',meta:cc0({ObjectName:'Aria Blu (Live)'})})
  ]})});
  assert.equal(exact.status,'ready');
  const group=await discoverSources({...row,artists:['Live Band']},{fetchImpl:scripted({pages:[
    page({slug:'Live_Band_(Aria_Blu).ogg',meta:cc0({Artist:'Live Band'})})
  ]})});
  assert.equal(group.status,'ready');
});

test('recording ID and explicit album conflicts reject alternatives, unknown metadata does not infer a match',async()=>{
  const track={...row,album:'Capitolo Uno',isrc:'ITABC2600012'};
  const wrongId=page({slug:'different-id.ogg',meta:cc0({Album:'Capitolo Uno',ISRC:'ITABC2600013'})});
  const wrongAlbum=page({slug:'different-album.ogg',meta:cc0({Album:'Capitolo Due'})});
  const reissue=page({slug:'reissue.ogg',meta:cc0({Album:'Antologia',ISRC:'ITABC2600012'})});
  let r=await discoverSources(track,{fetchImpl:scripted({pages:[wrongId,wrongAlbum,reissue]})});
  assert.equal(r.status,'ready');
  assert.match(r.authorized.url,/reissue\.ogg$/);
  for(const rejected of ['different-id','different-album'])
    assert.equal(r.commons.candidates.find(x=>x.sourceUrl.includes(rejected)).plausible,false);
  r=await discoverSources(track,{fetchImpl:scripted({pages:[page({sha1:'a'.repeat(40)}),reissue]})});
  assert.equal(r.status,'ambiguous'); // metadata alone cannot identify two differing media objects
  assert.equal(r.authorized,null);
});

test('video metadata matches the literal title and only strips a leading credited act and a terminal label',async()=>{
  const literal={...row,title:'Lyrics di Giulia',artists:['Giulia','Earth, Wind & Fire']};
  const videos=[vid('aaaaaaaaaaa','Giulia x Earth, Wind & Fire - Lyrics di Giulia (Official Audio)','Giulia - Topic'),
    vid('bbbbbbbbbbb','Giulia x Earth, Wind & Fire - Lyrics di (Official Audio)','Giulia - Topic'),
    vid('ccccccccccc','Giulia - Lyrics di Giulia (feat. Earth, Wind & Fire) (Live)','Giulia - Topic')];
  const found=await discoverSources(literal,{youtubeKey:'test',fetchImpl:scripted({videos})});
  assert.equal(found.youtube.status,'matched');
  assert.match(found.youtube.candidates[0].sourceUrl,/aaaaaaaaaaa$/);
  assert.equal(found.authorized,null);
  assert.ok(found.youtube.candidates.slice(1).every(x=>!x.plausible));
});

test('samples shorter than five seconds get subsecond rather than full-second matching tolerance',async()=>{
  const clip={...row,durationMs:3200};
  const r=await discoverSources(clip,{fetchImpl:scripted({pages:[
    page({slug:'a.ogg',duration:3.85}),page({slug:'b.ogg',duration:3.7,sha1:'a'.repeat(40)})
  ]})});
  assert.equal(r.status,'ready');
  assert.match(r.authorized.url,/b\.ogg$/);
});

test('a live word inside a literal track title is not permission to choose the marked live recording',async()=>{
  const literal={...row,title:'Live Forever'};
  const r=await discoverSources(literal,{fetchImpl:scripted({pages:[
    page({slug:'Live_Forever_(Live).ogg',meta:cc0({ObjectName:'Live Forever'})}),
    page({slug:'Live_Forever.ogg',meta:cc0({ObjectName:'Live Forever'}),sha1:'a'.repeat(40)})
  ]})});
  assert.equal(r.status,'ready');
  assert.match(r.authorized.url,/Live_Forever\.ogg$/);
});

test("licensed batch discovery does not wait on irrelevant YouTube metadata",async()=>{
  for(const pages of [[page()],[]]){
    const calls=[];
    const result=await discoverSources(row,{youtubeKey:"test-key",includeVideoHints:false,fetchImpl:scripted({calls,pages})});
    assert.equal(result.youtube.status,"skipped");
    assert.equal(result.status,pages.length?"ready":"no-authorized-source");
    assert.deepEqual(calls.map(x=>x.url.hostname),Array(pages.length?1:2).fill("commons.wikimedia.org"));
  }
});


test('alternate artist-first Commons search recovers one exact proof after irrelevant primary results',async()=>{
  const queries=[];
  const answer=await discoverSources(row,{includeVideoHints:false,youtubeKey:'unused-fixture-secret',
    fetchImpl:async url=>{
      assert.equal(url.origin,'https://commons.wikimedia.org');
      assert.equal(url.searchParams.get('gsrlimit'),'12');
      const query=url.searchParams.get('gsrsearch');
      queries.push(query);
      if(query==='Aria Blu Giulia filetype:audio')return data({query:{pages:[page({meta:cc0({Artist:'Not Giulia'})})]}});
      if(query==='"Giulia" "Aria Blu" filetype:audio')return data({query:{pages:[page()]}});
      throw Error('Unexpected query');
    }});
  assert.equal(answer.status,'ready');
  assert.match(answer.authorized.url,/\/Aria_Blu\.ogg$/);
  assert.equal(answer.authorized.sha1,'c'.repeat(40));
  assert.deepEqual(queries,['Aria Blu Giulia filetype:audio','"Giulia" "Aria Blu" filetype:audio']);
});

test('second Commons query never bypasses a plausible primary result with missing rights',async()=>{
  const calls=[];
  const prohibited=page({meta:cc0({Restrictions:'non-free'})});
  const answer=await discoverSources(row,{includeVideoHints:false,fetchImpl:async url=>{
    calls.push(url.searchParams.get('gsrsearch'));
    return data({query:{pages:[calls.length===1?prohibited:page()]}});
  }});
  assert.equal(answer.status,'no-authorized-source');
  assert.equal(answer.authorized,null);
  assert.deepEqual(calls,['Aria Blu Giulia filetype:audio']);
});

test('alternate Commons results preserve ambiguity between two exact licensed but different digests',async()=>{
  const calls=[];
  const answer=await discoverSources(row,{includeVideoHints:false,fetchImpl:async url=>{
    calls.push(url.searchParams.get('gsrsearch'));
    return data({query:{pages:calls.length===1?[]:[page(),page({sha1:'d'.repeat(40)})]}});
  }});
  assert.equal(answer.status,'ambiguous');
  assert.equal(answer.authorized,null);
  assert.equal(calls.length,2);
});

test('catalog limits preserve transient state and stop after at most two Commons calls',async()=>{
  for(const firstLimit of [true,false]){
    let calls=0;
    const answer=await discoverSources(row,{includeVideoHints:false,fetchImpl:async()=>{
      calls++;
      if(!firstLimit&&calls===1)return data({query:{pages:[]}});
      return data({error:{code:'ratelimited'}},429);
    }});
    assert.equal(answer.status,'limited');
    assert.equal(answer.authorized,null);
    assert.equal(calls,firstLimit?1:2);
  }
});

test('an aborted lease cannot send the alternate query',async()=>{
  const ctl=new AbortController();
  const stopped=new Error('lease released');
  let calls=0;
  await assert.rejects(discoverSources(row,{includeVideoHints:false,signal:ctl.signal,fetchImpl:async()=>{
    calls++;
    ctl.abort(stopped);
    return data({query:{pages:[]}});
  }}),{message:'lease released'});
  assert.equal(calls,1);
});

test('marked edits in the file name override matching Commons object name',async()=>{
  for(const file of ['Aria_Blu_(reaction_video).ogg','Aria_Blu_(tutorial).ogg','Aria_Blu_(parody).ogg',
    'Aria_Blu_-_8D_Audio.ogg','Aria_Blu_Reverb.ogg','Aria_Blu_(ringtone).ogg']){
    const answer=await discoverSources(row,{includeVideoHints:false,fetchImpl:scripted({pages:[page({slug:file})]})});
    assert.equal(answer.authorized,null,file);
  }
  const exact=await discoverSources({...row,title:'The Tutorial'},{includeVideoHints:false,
    fetchImpl:scripted({pages:[page({slug:'Giulia_-_The_Tutorial.ogg',meta:cc0({ObjectName:'The Tutorial'})})]})});
  assert.equal(exact.status,'ready');
});

test('an audio-file derivative label is decisive even if the linked page name is unqualified',async()=>{
  const edited=page();
  edited.imageinfo[0].url='https://upload.wikimedia.org/wikipedia/commons/c/c2/Aria_Blu_(8D_audio).ogg';
  const answer=await discoverSources(row,{includeVideoHints:false,fetchImpl:scripted({pages:[edited]})});
  assert.equal(answer.authorized,null);
});

test('review-only identification can search another phrasing after the leading result page is rejected',async()=>{
  let searches=[];
  const wrong=vid('aaaaaaaaaaa','Aria Blu (Live)','Giulia - Topic');
  const match=vid('bbbbbbbbbbb','Aria Blu','Giulia - Topic');
  const r=await discoverSources(row,{youtubeKey:'test',reviewVideoOnly:true,videoFallback:true,fetchImpl:async url=>{
    if(url.hostname==='commons.wikimedia.org')return data({query:{pages:[]}});
    if(url.pathname.endsWith('/search')){
      searches.push(url.searchParams.get('q'));
      return data({items:[{id:{videoId:searches.length===1?wrong.id:match.id}}]});
    }
    assert.ok(url.pathname.endsWith('/videos'));
    return data({items:[searches.length===1?wrong:match]});
  }});
  assert.equal(searches.length,2);
  assert.notEqual(searches[0],searches[1]);
  assert.match(searches[1],/^Giulia Aria Blu/i);
  assert.equal(r.youtube.status,'matched');
  assert.equal(r.youtube.candidates[0].sourceUrl,'https://www.youtube.com/watch?v=bbbbbbbbbbb');
  assert.equal(r.authorized,null);
  assert.ok(r.youtube.candidates.every(x=>x.url===undefined && x.license===undefined));
});

test('review-only video identification spends no quota for licensed audio or on a denied fallback',async()=>{
  for(const pages of [[page()],[]]){
    const calls=[];
    const r=await discoverSources(row,{youtubeKey:'test',reviewVideoOnly:true,videoFallback:true,fetchImpl:scripted({calls,pages,youtubeStatus:403})});
    assert.equal(calls.filter(x=>x.url.hostname==='youtube.googleapis.com').length,pages.length?0:1);
    assert.equal(r.youtube.status,pages.length?'skipped':'limited');
    assert.equal(Boolean(r.authorized),Boolean(pages.length));
  }
});

const creatorTrack={...row,title:'Carefree',artists:['Kevin MacLeod'],isrc:'USUAN1400037',durationMs:205000};
const creatorRow={title:'Carefree',isrc:'USUAN1400037',filename:'Carefree.mp3',length:'00:03:25'};

test('creator inventory adds a candidate but never authorizes audio without pinned bytes',async()=>{
  let calls=[];
  const r=await discoverSources(creatorTrack,{includeOfficialCatalog:true,includeVideoHints:false,fetchImpl:async (url, opts)=>{
    calls.push(url.href);
    assert.equal(opts.redirect,'error');
    if(url.hostname==='commons.wikimedia.org')return data({query:{pages:[]}});
    assert.equal(url.href,'https://incompetech.com/music/royalty-free/pieces.json');
    assert.equal(opts.headers['X-Goog-Api-Key'],undefined);
    return data([creatorRow]);
  }});
  assert.ok(calls.some(u=>u.includes('pieces.json')));
  assert.equal(r.catalogue.status,'candidate');
  assert.equal(r.catalogue.candidates[0].isrc,creatorTrack.isrc);
  assert.equal(r.catalogue.candidates[0].url,undefined);
  assert.equal(r.authorized,null);
});

test('creator lookup refuses other artists, unsafe filenames, and conflicting IDs',async()=>{
  let requests=0;
  let creatorItem=creatorRow;
  const fetchImpl=async url=>{
    if(url.hostname==='commons.wikimedia.org')return data({query:{pages:[]}});
    requests++;
    return data(Array.isArray(creatorItem)?creatorItem:[creatorItem]);
  };
  const options={includeOfficialCatalog:true,includeVideoHints:false,fetchImpl};
  const no=await discoverSources({...creatorTrack,artists:['Geolier']},options);
  assert.equal(no.catalogue.status,'skipped');
  assert.equal(requests,0);
  for(const bad of [{...creatorRow,filename:'../Carefree.mp3'},{...creatorRow,isrc:'USUAN1400040'},[creatorRow,creatorRow]]){
    creatorItem=bad;
    const r=await discoverSources(creatorTrack,options);
    assert.notEqual(r.catalogue.status,'candidate');
    assert.equal(r.authorized,null);
  }
  assert.equal(requests,3);
});

test('creator-corroborated Commons ISRC labels can identify a licensed original without widening other matches',async()=>{
  const slug='Carefree_(ISRC_USUAN1400037).mp3';
  const src=page({slug,duration:205.139,meta:cc0({ObjectName:'Carefree (ISRC USUAN1400037)',Artist:'Kevin MacLeod',
    License:'cc-by-3.0',LicenseShortName:'CC BY 3.0',AttributionRequired:'true',LicenseUrl:'https://creativecommons.org/licenses/by/3.0/'})});
  const run=(track=creatorTrack,pages=[src],creatorRows=[creatorRow],includeOfficialCatalog=true)=>discoverSources(track,
    {includeOfficialCatalog,includeVideoHints:false,fetchImpl:async url=>{
      if(url.hostname==='commons.wikimedia.org')return data({query:{pages}});
      assert.equal(url.href,'https://incompetech.com/music/royalty-free/pieces.json');
      return data(creatorRows);
    }});
  const exact=await run();
  assert.equal(exact.status,'ready');
  assert.equal(exact.authorized.url,'https://upload.wikimedia.org/wikipedia/commons/c/c2/'+slug);
  assert.equal(exact.authorized.isrc,'USUAN1400037');
  assert.equal(exact.authorized.sha1,'c'.repeat(40));
  assert.equal(exact.authorized.license,'CC-BY-3.0');
  assert.equal(exact.authorized.credit,'Kevin MacLeod');
  const pathConflict=structuredClone(src);
  pathConflict.imageinfo[0].url=pathConflict.imageinfo[0].url.replace('1400037','1400038');
  const taggedEdit=structuredClone(src);
  taggedEdit.imageinfo[0].extmetadata.ObjectName.value='Carefree (Live) (ISRC USUAN1400037)';
  const wrongRight=structuredClone(src);
  wrongRight.imageinfo[0].extmetadata.Restrictions={value:'personality'};
  const otherBytes=structuredClone(src);
  otherBytes.imageinfo[0].sha1='d'.repeat(40);
  for(const candidate of [await run({...creatorTrack,isrc:''}),await run(creatorTrack,[pathConflict]),
    await run(creatorTrack,[taggedEdit]),await run(creatorTrack,[wrongRight]),
    await run(creatorTrack,[src],[]),await run(creatorTrack,[src],[creatorRow],false)]){
    assert.equal(candidate.authorized,null);
  }
  const both=await run(creatorTrack,[src,otherBytes]);
  assert.equal(both.status,'ambiguous');
  assert.equal(both.authorized,null);
  const old=page({slug:'Kevin_MacLeod_-_Carefree.ogg',duration:205,
    meta:cc0({ObjectName:'Kevin MacLeod - Carefree',Artist:'Kevin MacLeod'})});
  assert.equal((await run(creatorTrack,[old,src])).authorized.url,'https://upload.wikimedia.org/wikipedia/commons/c/c2/Kevin_MacLeod_-_Carefree.ogg');
  old.imageinfo[0].extmetadata.Restrictions={value:'personality'};
  assert.equal((await run(creatorTrack,[old,src])).authorized,null);
});
