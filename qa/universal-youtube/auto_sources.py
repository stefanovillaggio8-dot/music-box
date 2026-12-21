"""Read-only authorized-source discovery for one-click Andrea G. batch.
No extraction from video/streaming sites. Public Wikimedia file metadata and
Apple catalogue metadata (duration/identity only), with strict license gates.
Local authorized user-supplied files in sorgenti/ are used automatically first.
"""
import pathlib,urllib.request,urllib.parse,urllib.error,json,re,html,unicodedata,time,hashlib,shutil
import converti as c
WIKI='https://commons.wikimedia.org/w/api.php'
APPLE='https://itunes.apple.com/search'
class ProviderUnavailable(RuntimeError):pass

def clean(x):return html.unescape(re.sub(r'<[^>]*>',' ',str(x or ''))).strip()
def norm(x):return ' '.join(re.sub(r'[^\w]+',' ',''.join(t for t in unicodedata.normalize('NFKD',clean(x)).casefold() if not unicodedata.combining(t)),flags=re.U).split())
def credits(x): return [norm(t) for t in re.split(r',\s*|\s+(?:&|and|feat\.?|featuring|ft\.?|x)\s+',clean(x),flags=re.I) if norm(t)]
def artist_match(a,b):return norm(a)==norm(b) or (len(credits(a))>1 and sorted(credits(a))==sorted(credits(b)))
def meta(info,key):return clean((info.get('extmetadata') or {}).get(key,{}).get('value'))
def license_proof(info):
 key=meta(info,'License').lower();short=meta(info,'LicenseShortName');url=meta(info,'LicenseUrl');attr=meta(info,'AttributionRequired').lower();author=meta(info,'Artist')
 by=re.fullmatch(r'cc-by-(3\.0|4\.0)',key)
 if by and attr=='true' and short=='CC BY '+by[1] and url.rstrip('/')=='https://creativecommons.org/licenses/by/'+by[1] and author:
  return {'license':short,'licenseUrl':url,'credit':author}
 if key=='cc0' and short=='CC0' and attr=='false' and url.rstrip('/')=='https://creativecommons.org/publicdomain/zero/1.0':return {'license':'CC0','licenseUrl':url,'credit':author}
 return None

def safe_url(value,host,prefix):
 try:
  u=urllib.parse.urlsplit(value);return u.scheme=='https' and u.hostname==host and not u.username and not u.password and not u.port and not u.fragment and u.path.startswith(prefix) and '..' not in urllib.parse.unquote(u.path) and not u.query
 except Exception:return False

def accept_audio(row,page):
 try:
  if page.get('ns')!=6 or page.get('imagerepository')!='local':return None
  info=page['imageinfo'][0];v=page['videoinfo'][0];dur=float(v['duration']);lp=license_proof(info)
  if not (lp and 1<=dur<=3600 and v.get('width')==0 and v.get('height')==0 and (info.get('mime','').startswith('audio/') or info.get('mime')=='application/ogg')):return None
  if not re.fullmatch(r'[a-f0-9]{40}',str(info.get('sha1','')).lower()) or not 1<=int(info['size'])<=c.MAX_BYTES:return None
  if not safe_url(info['url'],'upload.wikimedia.org','/wikipedia/commons/') or not safe_url(info['descriptionurl'],'commons.wikimedia.org','/wiki/File:'):return None
  if norm(meta(info,'ObjectName'))!=norm(row['titolo']) or not artist_match(meta(info,'Artist'),row['artista']):return None
  # Reject filename suffix contradictions (including unofficial variants); a marked remix must be explicitly requested.
  filebase=norm(urllib.parse.unquote(urllib.parse.urlsplit(info['descriptionurl']).path.rsplit('/',1)[-1]).removeprefix('File:').rsplit('.',1)[0].replace('_',' '))
  markers=('remix','remaster','live','cover','karaoke','instrumental','demo','sped up','slowed','acoustic','nightcore')
  if any(re.search(r'\b'+re.escape(m)+r'\b',filebase) and not re.search(r'\b'+re.escape(m)+r'\b',norm(row['titolo'])) for m in markers):return None
  return {**lp,'url':info['url'],'sourceUrl':info['descriptionurl'],'sha1':info['sha1'].lower(),'bytes':int(info['size']),'duration':dur,'title':row['titolo'],'artist':row['artista']}
 except (KeyError,ValueError,TypeError,IndexError):return None

def unique_audio(rows):
 if not rows:return None
 if len({x['sha1'] for x in rows})!=1:return None
 return rows[0]

class NoRedirect(urllib.request.HTTPRedirectHandler):
 def redirect_request(self,req,fp,code,msg,headers,newurl):raise ProviderUnavailable('Reindirizzamento del provider non verificato')
def get_json(host,params):
 url=host+'?'+urllib.parse.urlencode(params);req=urllib.request.Request(url,headers={'User-Agent':'MusicBoxSourceDiscovery/1.0','Accept':'application/json'})
 try:
  with urllib.request.build_opener(NoRedirect()).open(req,timeout=18) as r:
   data=r.read(3_000_001)
   if len(data)>3_000_000:raise ProviderUnavailable('Risposta provider troppo grande')
   j=json.loads(data)
   if j.get('error'):raise ProviderUnavailable('Provider temporaneamente non disponibile')
   return j
 except (OSError,ValueError,urllib.error.HTTPError) as e:raise ProviderUnavailable(str(e)[:120]) from e

def wiki_pages(q,prop='imageinfo|videoinfo',limit=12):
 return get_json(WIKI,{'action':'query','generator':'search','gsrnamespace':'6','gsrsearch':q,'gsrlimit':limit,'prop':prop,'viprop':'dimensions','iiprop':'url|extmetadata|mime|sha1|size','iiextmetadatafilter':'ObjectName|Artist|License|LicenseShortName|LicenseUrl|AttributionRequired|Copyrighted|ImageDescription|Credit','iilocalonly':1,'iilimit':1,'format':'json','formatversion':2}).get('query',{}).get('pages',[])
def confirm_metadata(row,source):
 # This endpoint is used for recording identity and duration only, never for preview/download URLs.
 j=get_json(APPLE,{'term':row['artista']+' '+row['titolo'],'entity':'song','country':'IT','limit':20})
 matches=[x for x in j.get('results',[]) if norm(x.get('trackName'))==norm(row['titolo']) and artist_match(x.get('artistName'),row['artista']) and isinstance(x.get('trackTimeMillis'),(int,float)) and abs(x['trackTimeMillis']/1000-source['duration'])<=3.5]
 if not matches:return None
 # Several distinct versions/releases of the same title are not sufficient to choose a recording.
 durations={round(x['trackTimeMillis']/1000) for x in matches}
 if max(durations)-min(durations)>2:return None
 return {'duration':matches[0]['trackTimeMillis']/1000,'album':matches[0].get('collectionName',''),'catalogReference':matches[0].get('trackViewUrl','')}

def discover(row):
 q='"'+row['titolo'].replace('"','')+'" "'+row['artista'].split(',')[0].replace('"','')+'" filetype:audio'
 matches=[a for p in wiki_pages(q) if (a:=accept_audio(row,p))]
 chosen=unique_audio(matches)
 if not chosen:return None
 proof=confirm_metadata(row,chosen)
 if proof is None:return None
 return {**chosen,**proof}

def accept_cover(row,album,page):
 try:
  if page.get('ns')!=6 or page.get('imagerepository')!='local':return None
  info=page['imageinfo'][0];lp=license_proof(info);name=norm(meta(info,'ObjectName'));desc=norm(meta(info,'ImageDescription'));a=norm(album or row['titolo'])
  if not (lp and name in (a+' album cover',a+' cover art','album cover '+a,'cover art '+a) and norm(row['artista']) in desc and a in desc):return None
  if info.get('mime') not in ('image/jpeg','image/png','image/webp') or not 1<=int(info['size'])<=10*1024*1024:return None
  if not re.fullmatch(r'[a-f0-9]{40}',str(info.get('sha1','')).lower()) or not safe_url(info['url'],'upload.wikimedia.org','/wikipedia/commons/') or not safe_url(info['descriptionurl'],'commons.wikimedia.org','/wiki/File:'):return None
  return {**lp,'url':info['url'],'sourceUrl':info['descriptionurl'],'sha1':info['sha1'].lower(),'bytes':int(info['size'])}
 except (KeyError,IndexError,ValueError,TypeError):return None

def discover_cover(row,album):
 if not album:return None
 q='"'+album.replace('"','')+'" "'+row['artista'].split(',')[0].replace('"','')+'" album cover';rows=[x for p in wiki_pages(q,'imageinfo',8) if (x:=accept_cover(row,album,p))];return unique_audio(rows)

def local_source(row,base):
 n=int(row['numero']);name=c.safe(f"{n:02d} - {row['artista']} - {row['titolo']}");folder=base/'sorgenti';matches=[p for p in folder.iterdir() if p.is_file() and p.stem==name and p.suffix.lower() in c.MEDIA_EXT] if folder.is_dir() else []
 if len(matches)!=1:return None
 r={**row,'fonte_audio_autorizzata':str(matches[0]),'autorizzazione_audio':'File audio fornito dall’utente nella cartella sorgenti autorizzate','conferma_registrazione':'SI'}
 cov=base/'copertine';pics=[p for p in cov.iterdir() if p.is_file() and p.stem==name and p.suffix.lower() in ('.jpg','.jpeg','.png','.webp')] if cov.is_dir() else []
 if len(pics)==1:r.update(copertina_autorizzata=str(pics[0]),autorizzazione_copertina='Copertina fornita dall’utente nella cartella autorizzata')
 return r

def read_cache(path):
 try:return json.loads(path.read_text(encoding='utf-8'))
 except (OSError,ValueError):return {}
def resolve_batch(rows,base,provider=discover,now=time.time,on_result=None):
 cache_path=base/'fonti_cache.json';cache=read_cache(cache_path);out=[];blocked=False
 def emit(entry):
  out.append(entry)
  if on_result is not None:on_result(entry)
 for row in rows:
  key=row['numero'];entry={'position':int(key),'title':row['titolo'],'artist':row['artista']};local=local_source(row,base)
  if local:emit({**entry,'status':'local-authorized','row':local});continue
  previous=cache.get(key,{})
  # Only definitive negative results cached; subsequent starts don't repeat wasted queries.
  if previous.get('status')=='no_verified_source' and now()-previous.get('at',0)<86400:emit({**entry,'status':'no_verified_source','cached':True});continue
  if blocked or now()<cache.get('_provider_cooldown_until',0):emit({**entry,'status':'provider_unavailable'});continue
  try:
   print(f"Ricerca autorizzata {key}/68: {row['artista']} — {row['titolo']}",flush=True);source=provider(row)
   # Official public metadata providers: sequential, no flood or automatic repeat.
   if provider is discover:time.sleep(1)
   if source:emit({**entry,'status':'authorized_candidate','source':source})
   else:cache[key]={'status':'no_verified_source','at':now()};emit({**entry,'status':'no_verified_source'})
  except ProviderUnavailable:
   blocked=True;cache['_provider_cooldown_until']=now()+1800;emit({**entry,'status':'provider_unavailable'})
  c.atomic_json(cache_path,cache)
 return out

def download_verified(candidate,target,limit):
 # Already restricted to exact Wikimedia media host by accept_audio/cover.
 if not safe_url(candidate['url'],'upload.wikimedia.org','/wikipedia/commons/'):raise ValueError('Host non autorizzato')
 req=urllib.request.Request(candidate['url'],headers={'User-Agent':'MusicBoxAuthorizedAudio/1.0'})
 sha1=hashlib.sha1();n=0
 try:
  with urllib.request.build_opener(NoRedirect()).open(req,timeout=60) as r,target.open('wb') as f:
   while True:
    b=r.read(131072)
    if not b:break
    n+=len(b)
    if n>limit:raise ValueError('File sopra il limite')
    sha1.update(b);f.write(b)
  if sha1.hexdigest()!=candidate['sha1'] or n!=candidate['bytes']:raise ValueError('File non coincide con hash e dimensione licenziati')
  return c.digest(target)
 except Exception:
  target.unlink(missing_ok=True);raise
