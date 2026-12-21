"""QA-only universal entry point. Never calls a production publisher.
The trusted catalog is supplied by the QA operator, not by pasted links.
"""
import hashlib, json, pathlib, re, threading, urllib.parse, shutil, subprocess
import converti as engine
import auto_sources as sources

ID=re.compile(r'[A-Za-z0-9_-]{11}\Z')
PROFILE=re.compile(r'[\w][\w .-]{0,39}\Z',re.UNICODE)
LOCK=threading.Lock()

def key(*parts):
    return hashlib.sha256(json.dumps(parts,ensure_ascii=False,separators=(',',':')).encode()).hexdigest()

def parse_links(text):
    tokens=text.split()
    if not 1<=len(tokens)<=2200: raise ValueError('Inserisci da 1 a 2200 link YouTube')
    ids=[]
    for token in tokens:
        u=urllib.parse.urlsplit(token)
        if u.scheme!='https' or u.username or u.password or u.port or u.fragment:
            raise ValueError('Link HTTPS YouTube non valido')
        args=urllib.parse.parse_qs(u.query,keep_blank_values=True)
        if u.hostname=='youtu.be' and 'v' not in args: vid=u.path[1:]
        elif u.hostname in ('youtube.com','www.youtube.com','m.youtube.com','music.youtube.com') and u.path=='/watch' and len(args.get('v',[]))==1: vid=args['v'][0]
        else: raise ValueError('Solo link a singoli video YouTube, non Spotify o playlist')
        if not ID.fullmatch(vid): raise ValueError('Identificativo video non valido')
        ids.append(vid)
    return ids

def read(path,default=None):
    return json.loads(path.read_text(encoding='utf-8')) if path.exists() else default

def checked_config(path):
    cfg=read(path)
    if not cfg or cfg.get('environment')!='qa-local': raise ValueError('Configurazione esclusivamente QA locale')
    if set(cfg)-{'environment','profiles','recordings','allowDiscovery'}: raise ValueError('Campo configurazione non ammesso')
    profiles=cfg.get('profiles')
    if not isinstance(profiles,list) or not profiles or any(not isinstance(p,str) or not PROFILE.fullmatch(p) for p in profiles) or len(set(profiles))!=len(profiles): raise ValueError('Registro profili non valido')
    if not isinstance(cfg.get('recordings'),dict): raise ValueError('Registro registrazioni mancante')
    return cfg

def resolve(cfg,vid,profile):
    t=cfg['recordings'].get(vid)
    if not isinstance(t,dict) or profile not in t.get('profiles',[]): return None
    if not all(isinstance(t.get(k),str) and t[k].strip() and len(t[k])<=180 for k in ('recordingId','title','artist')): return None
    if not isinstance(t.get('duration'),(int,float)) or not .25<t['duration']<3600: return None
    return t

def recover(dest,ledger):
    pending=dest/'1.receipt.pending.json'
    if pending.exists():
        r=read(pending)
        p=dest/r['file']
        if p.parent!=dest or not p.is_file() or engine.digest(p)!=r['output_sha256']: raise ValueError('Ricevuta interrotta: controllare i file')
        if ledger.get('1',r)!=r: raise ValueError('Ricevuta incompatibile')
        ledger['1']=r; engine.atomic_json(dest/'ricevute.json',ledger); pending.unlink()

def verified_copy(source,target,expected):
    if engine.digest(source)!=expected: raise ValueError('MP3 non coincide con ricevuta')
    if target.exists():
        if engine.digest(target)!=expected: raise ValueError('Conflitto nel catalogo QA')
        return
    tmp=target.with_suffix('.partial')
    shutil.copyfile(source,tmp)
    if engine.digest(tmp)!=expected: raise ValueError('Copia non verificata')
    tmp.replace(target)

def prepare_source(t,row,base,cache,discover):
    # Only the trusted local manifest can authorize a local file.
    if t.get('audio') and t.get('audioRights') and re.fullmatch('[a-f0-9]{64}',t.get('audioSha256','')):
        path=(base/t['audio']).resolve()
        if not path.is_relative_to(base.resolve()): raise ValueError('Sorgente fuori dal laboratorio')
        row.update(fonte_audio_autorizzata=str(path),autorizzazione_audio=t['audioRights'],conferma_registrazione='SI',sha256_atteso=t['audioSha256'])
        if t.get('cover') and t.get('coverRights') and re.fullmatch('[a-f0-9]{64}',t.get('coverSha256','')):
            pic=(base/t['cover']).resolve()
            if not pic.is_relative_to(base.resolve()) or engine.digest(pic)!=t['coverSha256']: raise ValueError('Copertina non verificata')
            row.update(copertina_autorizzata=str(pic),autorizzazione_copertina=t['coverRights'])
        return row
    if not discover: return None
    x=sources.discover(row)
    if not x or abs(x['duration']-t['duration'])>2: return None
    def obtain(c,limit):
        ext=pathlib.PurePosixPath(urllib.parse.unquote(urllib.parse.urlsplit(c['url']).path)).suffix.lower()
        target=cache/(c['sha1']+ext)
        if not target.exists() or target.stat().st_size!=c['bytes'] or hashlib.sha1(target.read_bytes()).hexdigest()!=c['sha1']:
            tmp=target.with_suffix('.partial');sources.download_verified(c,tmp,limit);tmp.replace(target)
        return target
    audio=obtain(x,engine.MAX_BYTES)
    row.update(fonte_audio_autorizzata=str(audio),autorizzazione_audio=' | '.join(x[k] for k in ('license','licenseUrl','credit','sourceUrl')),conferma_registrazione='SI',sha256_atteso=engine.digest(audio))
    try:
        cover=sources.discover_cover(row,t.get('album',''))
        if cover: row.update(copertina_autorizzata=str(obtain(cover,10*1024*1024)),autorizzazione_copertina=' | '.join(cover[k] for k in ('license','licenseUrl','credit','sourceUrl')))
    except (sources.ProviderUnavailable,ValueError,OSError): pass
    return row

def run(config_path,profile,links,rights,root,on_progress=lambda r:None):
    if rights is not True: raise ValueError('Conferma i diritti')
    cfg=checked_config(config_path)
    if profile not in cfg['profiles']: raise ValueError('Profilo non autorizzato nel registro QA')
    if not engine.locate('ffmpeg') or not engine.locate('ffprobe'): raise RuntimeError('FFmpeg e FFprobe richiesti')
    ids=parse_links(links); root=pathlib.Path(root).resolve()
    if not LOCK.acquire(blocking=False): raise RuntimeError('Conversione già in corso')
    try:
        folder=root/key('profile',profile);folder.mkdir(parents=True,exist_ok=True)
        cache=folder/'cache';cache.mkdir(exist_ok=True)
        published=folder/'catalogo-qa';published.mkdir(exist_ok=True)
        jobs=folder/'lotti';jobs.mkdir(exist_ok=True)
        batch=jobs/(key('batch',profile,ids)+'.json')
        results=[]
        for i,vid in enumerate(ids,1):
            t=resolve(cfg,vid,profile)
            result={'position':i,'videoId':vid,'status':'review','reason':'Identità o autorizzazione non verificata'}
            if t:
                result.update(title=t['title'],artist=t['artist'])
                try:
                    identity=key('recording',t['recordingId'])
                    signature=key(t['title'],t['artist'],t['duration'],t.get('album',''),t.get('isrc',''))
                    receipt=published/(identity+'.json')
                    mp3=published/(identity+'.mp3')
                    old=read(receipt)
                    if old:
                        if old['signature']!=signature or not mp3.is_file() or engine.digest(mp3)!=old['sha256']: raise ValueError('Identità o ricevuta in conflitto')
                        result.update(status='reused',file=mp3.name,sha256=old['sha256'],reason='')
                    else:
                        dest=folder/identity;dest.mkdir(exist_ok=True)
                        fence=dest/'identity.json'
                        if read(fence,signature)!=signature: raise ValueError('Identità registrazione in conflitto')
                        engine.atomic_json(fence,signature)
                        ledger=read(dest/'ricevute.json',{});recover(dest,ledger)
                        prior=ledger.get('1')
                        if prior:
                            if prior['title']!=t['title'] or prior['artist']!=t['artist']: raise ValueError('Metadati in conflitto')
                            data=prior
                        else:
                            row={'numero':'1','totale':1,'titolo':t['title'],'artista':t['artist'],'durata_attesa_secondi':str(t['duration']),'album':t.get('album',''),'ISRC':t.get('isrc','')}
                            row=prepare_source(t,row,config_path.parent,cache,cfg.get('allowDiscovery') is True)
                            if row is None: raise ValueError('Nessuna sorgente autorizzata verificata')
                            for existing_path in published.glob('*.json'):
                                if read(existing_path).get('sourceSha256')==row['sha256_atteso']: raise ValueError('Sorgente già presente con identità diversa: verifica')
                            data=engine.convert_row(row,dest,ledger,engine.locate('ffmpeg'),engine.locate('ffprobe'),base=config_path.parent)
                        source=dest/data['file']
                        # refuse an alias which claims a new ID but has identical authorized bytes
                        for path in published.glob('*.json'):
                            existing=read(path)
                            if existing.get('sourceSha256')==data['source_sha256'] and path!=receipt: raise ValueError('Sorgente già presente con identità diversa: verifica')
                        verified_copy(source,mp3,data['output_sha256'])
                        engine.atomic_json(receipt,{'signature':signature,'sha256':data['output_sha256'],'sourceSha256':data['source_sha256'],'title':t['title'],'artist':t['artist'],'file':mp3.name,'coverSha256':data['cover_sha256']})
                        result.update(status='published-qa',file=mp3.name,sha256=data['output_sha256'],reason='')
                except (ValueError,OSError,RuntimeError,KeyError,TypeError,AttributeError,subprocess.SubprocessError) as e:
                    result['reason']=str(e)[:160]
            results.append(result)
            engine.atomic_json(batch,{'environment':'qa-local','profile':profile,'total':len(ids),'results':results})
            on_progress(result)
        return results
    finally: LOCK.release()
