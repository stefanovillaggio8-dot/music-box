"""Andrea G. / conversione locale di sorgenti autorizzate.
Adattamento separato del flusso Damiano (CSV → FFmpeg → MP3 → report).
Non avvia code Music Box, non pubblica, non scarica tool o video YouTube.
"""
import csv, pathlib, shutil, subprocess, tempfile, urllib.request, urllib.parse, hashlib, json, os, re, sys, unicodedata, ipaddress
BASE=pathlib.Path(__file__).resolve().parent
DEST=BASE/'Andrea G. music-box'
TOOLS=BASE/'strumenti'
MEDIA_EXT={'.mp3','.wav','.flac','.ogg','.m4a','.opus','.aac'}
MAX_BYTES=100*1024*1024

def digest(p):
 h=hashlib.sha256()
 with open(p,'rb') as f:
  for b in iter(lambda:f.read(1024*1024),b''): h.update(b)
 return h.hexdigest()

def safe(s): return re.sub(r'[<>:"/\\|?*\x00-\x1f]','_',s).rstrip(' .')[:180]
def locate(name):
 for n in (name+'.exe',name):
  p=TOOLS/n
  if p.is_file():return str(p)
 return shutil.which(name)
def atomic_json(path,data):
 tmp=path.with_suffix(path.suffix+'.tmp');tmp.write_text(json.dumps(data,ensure_ascii=False,indent=2),encoding='utf-8');os.replace(tmp,path)
def load_tracks(path,manifest_path):
 manifest=json.loads(manifest_path.read_text(encoding='utf-8'))
 assert manifest['profile']=='Andrea G.' and manifest['total_originale']==68
 truth={str(t['position']):(t['title'],t['artist'],t['youtube_url']) for t in manifest['tracks']}
 with path.open(encoding='utf-8-sig',newline='') as f: rows=list(csv.DictReader(f,delimiter=';'))
 if len(rows)!=46 or len(truth)!=46 or [r['numero'] for r in rows]!=list(truth) or any((r['titolo'],r['artista'],r['url_riferimento_youtube'])!=truth[r['numero']] for r in rows):raise ValueError('Ordine o identificazione modificati: ripristina le colonne originali del CSV.')
 return rows

def validated_source(row):
 src=str(row.get('fonte_audio_autorizzata','')).strip()
 if not src or not str(row.get('autorizzazione_audio','')).strip() or str(row.get('conferma_registrazione','')).strip().upper() not in ('SI','SÌ'):
  raise ValueError('Fonte audio, autorizzazione e conferma della registrazione richieste.')
 if re.match(r'^https?://',src,re.I):
  u=urllib.parse.urlsplit(src);host=(u.hostname or '').lower()
  if u.scheme!='https' or u.username or u.password or u.fragment or u.port not in (None,443) or not host or host in {'localhost','127.0.0.1'}:raise ValueError('URL HTTPS diretto richiesto.')
  if host.endswith(('.local','.localhost','.internal')) or '.' not in host:raise ValueError('Usare un host HTTPS pubblico autorizzato.')
  try: literal=ipaddress.ip_address(host)
  except ValueError:literal=None
  if literal is not None and not literal.is_global:raise ValueError('Indirizzo privato o riservato non ammesso.')
  if any(host==x or host.endswith('.'+x) for x in ('youtube.com','youtu.be','googlevideo.com','spotify.com','soundcloud.com','deezer.com','music.apple.com')):raise ValueError('Il riferimento streaming non è un file audio autorizzato scaricabile.')
  if pathlib.PurePosixPath(urllib.parse.unquote(u.path)).suffix.lower() not in MEDIA_EXT:raise ValueError('Usare URL HTTPS di un file audio diretto, non una pagina.')
  return src,True
 p=pathlib.Path(src)
 if p.suffix.lower() not in MEDIA_EXT:raise ValueError('Formato locale non supportato.')
 return src,False
class NoRedirect(urllib.request.HTTPRedirectHandler):
 def redirect_request(self,req,fp,code,msg,headers,newurl):raise ValueError('Reindirizzamento non autorizzato: inserisci l’URL diretto definitivo.')
def acquire(src,remote,dest,base):
 if remote:
  req=urllib.request.Request(src,headers={'User-Agent':'AndreaMusicBoxAuthorizedAudio/1.0','Accept':'audio/*, application/ogg, application/octet-stream'})
  with urllib.request.build_opener(NoRedirect()).open(req,timeout=60) as r,dest.open('wb') as f:
   ct=r.headers.get('Content-Type','').split(';')[0].lower();cl=r.headers.get('Content-Length')
   if not (ct.startswith('audio/') or ct in ('application/ogg','application/octet-stream')):raise ValueError('La sorgente non restituisce audio.')
   if cl and int(cl)>MAX_BYTES:raise ValueError('Sorgente troppo grande.')
   n=0
   while True:
    b=r.read(1024*1024)
    if not b:break
    n+=len(b)
    if n>MAX_BYTES:raise ValueError('Sorgente troppo grande.')
    f.write(b)
 else:
  p=pathlib.Path(src).expanduser();p=p if p.is_absolute() else base/p
  if not p.is_file() or p.stat().st_size>MAX_BYTES:raise ValueError('File locale mancante o troppo grande.')
  shutil.copyfile(p,dest)
 if dest.stat().st_size==0:raise ValueError('Sorgente vuota.')

def probe(p,ffprobe):
 args=[ffprobe,'-v','error','-protocol_whitelist','file,pipe','-show_entries','stream=codec_type,codec_name,duration:format=duration:format_tags=title,artist,track,album,ISRC','-of','json',str(p)]
 result=subprocess.run(args,capture_output=True,text=True,check=True,timeout=30)
 out=json.loads(result.stdout); audio=[x for x in out.get('streams',[]) if x.get('codec_type')=='audio']
 if not audio:raise ValueError('Nessuna traccia audio leggibile.')
 duration=float(out.get('format',{}).get('duration',0));
 if not 0.25<duration<3600:raise ValueError('Durata audio non valida.')
 return duration,audio[0].get('codec_name',''),out.get('format',{}).get('tags',{})
def norm(s):return ''.join(x for x in unicodedata.normalize('NFKD',str(s)).casefold() if x.isalnum())
def cover_path(row,base):
 path=str(row.get('copertina_autorizzata','')).strip()
 if not path:return None
 if not str(row.get('autorizzazione_copertina','')).strip():raise ValueError('La copertina richiede autorizzazione distinta.')
 p=pathlib.Path(path).expanduser();p=p if p.is_absolute() else base/p
 if p.suffix.lower() not in ('.jpg','.jpeg','.png','.webp') or not p.is_file() or p.stat().st_size>10*1024*1024:raise ValueError('Copertina locale non valida.')
 return p

def convert_row(row,dest,ledger,ff,ffprobe,base=BASE):
 src,remote=validated_source(row);n=int(row['numero']);title=row['titolo'];artist=row['artista'];key=str(n)
 total=int(row.get('totale',68)); name=safe(f'{n:02d} - {artist} - {title}');target=dest/(name+'.mp3');old=ledger.get(key,{})
 expected=str(row.get('sha256_atteso','')).strip().lower();dur=str(row.get('durata_attesa_secondi','')).strip().replace(',','.')
 if expected and not re.fullmatch(r'[a-f0-9]{64}',expected):raise ValueError('SHA-256 atteso non valido.')
 cover=cover_path(row,base);cover_hash=digest(cover) if cover else ''
 if target.exists():
  if old.get('output_sha256')==digest(target) and old.get('title')==title and old.get('artist')==artist and old.get('source')==src and old.get('cover_sha256','')==cover_hash and (not expected or old.get('source_sha256')==expected):
   _,codec,tags=probe(target,ffprobe)
   if codec=='mp3' and tags.get('title')==title and tags.get('artist')==artist:return {'status':'reused_verified',**{k:v for k,v in old.items() if k!='status'}}
  raise ValueError('MP3 già presente senza ricevuta coincidente; non sovrascritto.')
 with tempfile.TemporaryDirectory(prefix='.andrea-',dir=dest) as d:
  tmp=pathlib.Path(d);source=tmp/('source'+(pathlib.PurePosixPath(urllib.parse.urlsplit(src).path).suffix if remote else pathlib.Path(src).suffix));acquire(src,remote,source,base)
  sh=digest(source)
  if expected and sh!=expected:raise ValueError('SHA-256 sorgente diverso da quello atteso.')
  sd,sc,stags=probe(source,ffprobe)
  if dur and abs(sd-float(dur))>max(2,min(6,float(dur)*.035)):raise ValueError('Durata sorgente diversa dalla registrazione attesa.')
  # Metadata present on input is checked, never silently relabel a conflicting recording.
  if stags.get('title') and norm(stags['title'])!=norm(title):raise ValueError('Titolo della fonte diverso da quello atteso: verifica la registrazione.')
  if stags.get('artist') and norm(stags['artist'])!=norm(artist):raise ValueError('Artista della fonte diverso da quello atteso: verifica la registrazione.')
  # No automatic thumbnails: artwork has independent permission.
  out=tmp/'tagged.mp3';cmd=[ff,'-nostdin','-hide_banner','-loglevel','error','-y','-protocol_whitelist','file,pipe','-i',str(source)]
  if cover:cmd+=['-i',str(cover),'-map','0:a:0','-map','1:v:0','-c:v','mjpeg','-disposition:v','attached_pic']
  else:cmd+=['-map','0:a:0','-vn']
  cmd+=['-map_metadata','-1','-c:a',('copy' if sc=='mp3' else 'libmp3lame')]
  if sc!='mp3':cmd+=['-q:a','2']
  cmd+=['-id3v2_version','3','-metadata','title='+title,'-metadata','artist='+artist,'-metadata',f'track={n}/{total}','-metadata','comment=Fonte verificata dal proprietario; solo uso autorizzato',str(out)]
  for k in ('album','ISRC'):
   if row.get(k):cmd[-1:-1]=['-metadata',k+'='+row[k]]
  subprocess.run(cmd,check=True,timeout=180);od,codec,tags=probe(out,ffprobe)
  if codec!='mp3' or abs(od-sd)>0.25 or tags.get('title')!=title or tags.get('artist')!=artist or tags.get('track')!=f'{n}/{total}':raise ValueError('MP3 finale o metadati non corrispondenti.')
  subprocess.run([ff,'-nostdin','-v','error','-xerror','-i',str(out),'-map','0:a:0','-f','null','-'],check=True,timeout=180)
  if cover:
   pic=json.loads(subprocess.run([ffprobe,'-v','error','-select_streams','v','-show_entries','stream=codec_name:stream_disposition=attached_pic','-of','json',str(out)],capture_output=True,text=True,check=True,timeout=30).stdout)
   if not any(x.get('disposition',{}).get('attached_pic')==1 for x in pic.get('streams',[])):raise ValueError('Copertina non incorporata.')
  # Same recording should never be recreated under a different title/position inadvertently.
  for k,v in ledger.items():
   if k!=key and v.get('source_sha256')==sh:raise ValueError('Stessa sorgente già usata per un’altra posizione: verifica i duplicati.')
  if target.exists():raise ValueError('File comparso durante la conversione: non sovrascritto.')
  receipt={'title':title,'artist':artist,'position':n,'source':src,'source_sha256':sh,'output_sha256':digest(out),'cover_sha256':cover_hash,'duration_seconds':od,'file':target.name,'identity_basis':'conferma utente, tag sorgente se presenti; durata/hash attesi se forniti','authorization_audio':row.get('autorizzazione_audio',''),'authorization_cover':row.get('autorizzazione_copertina','') if cover else ''}
  # persist a pending proof before publishing locally; final receipt commits after rename
  pending=dest/(key+'.receipt.pending.json');atomic_json(pending,receipt)
  if os.name=='nt':out.rename(target)  # Windows rename fails if destination already exists.
  else:os.link(out,target);out.unlink()  # atomic no-overwrite on the QA cloud host.
  ledger[key]=receipt;atomic_json(dest/'ricevute.json',ledger);pending.unlink(missing_ok=True)
  return {'status':'converted',**receipt}

def main():
 rows=load_tracks(BASE/'playlist.csv',BASE/'manifest-originale.json');DEST.mkdir(exist_ok=True)
 led=DEST/'ricevute.json';ledger=json.loads(led.read_text(encoding='utf-8')) if led.exists() else {}
 # Recover an atomic local move that completed before the receipt commit.
 for pending in DEST.glob('*.receipt.pending.json'):
  try:
   v=json.loads(pending.read_text(encoding='utf-8'));k=str(v['position']);p=DEST/v['file'];
   if p.parent!=DEST or not p.is_file() or digest(p)!=v['output_sha256'] or (k in ledger and ledger[k]!=v):continue
   ledger[k]=v;atomic_json(led,ledger);pending.unlink()
  except Exception:continue
 ff=locate('ffmpeg');fp=locate('ffprobe');results=[]
 for r in rows:
  entry={'position':int(r['numero']),'title':r['titolo'],'artist':r['artista']};print(f"[{r['numero']}/68] {r['artista']} - {r['titolo']}")
  try:
   validated_source(r)
   if not ff or not fp:raise RuntimeError('FFmpeg e FFprobe non trovati: usa quelli già installati o copiali in strumenti.')
   entry.update(convert_row(r,DEST,ledger,ff,fp));print('  '+entry['status'])
  except Exception as e:entry.update(status='waiting_or_failed',reason=str(e));print('  IN ATTESA:',e)
  results.append(entry);atomic_json(BASE/'risultato.json',{'profile':'Andrea G.','positions_originale':68,'results':results,'published':False})
 ok=sum(x['status'] in ('converted','reused_verified') for x in results);lines=[f'Pronti: {ok}/46','Nessun invio a Music Box.']+[f"{x['position']:02d} - {x['artist']} - {x['title']}: {x['status']} {x.get('reason','')}" for x in results];(BASE/'risultato.txt').write_text('\n'.join(lines)+'\n',encoding='utf-8');print(lines[0]);return 0 if ok==46 else 2
if __name__=='__main__':
 try:sys.exit(main())
 except Exception as exc:print('Errore iniziale:',exc);sys.exit(1)
