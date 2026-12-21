import unittest, tempfile, pathlib, subprocess, json, hashlib
import universal as u
A='AAAAAAAAAAA';B='BBBBBBBBBBB';C='CCCCCCCCCCC'
def url(id): return 'https://youtu.be/'+id
class Universal(unittest.TestCase):
 def setUp(self):
  self.temp=tempfile.TemporaryDirectory();self.addCleanup(self.temp.cleanup)
  self.base=pathlib.Path(self.temp.name);self.conf=self.base/'config.json';self.root=self.base/'qa'
  self.cfg={'environment':'qa-local','profiles':['Ste','Andrea G.','Nuovo'],'recordings':{}}
  for id,freq in [(A,440),(B,550)]:
   audio=self.base/(id+'.wav')
   subprocess.run(['ffmpeg','-v','error','-f','lavfi','-i',f'sine=frequency={freq}:duration=1','-y',str(audio)],check=True)
   self.cfg['recordings'][id]={'recordingId':id,'title':'Titolo '+id[0],'artist':'Artista QA','duration':1,'profiles':['Andrea G.','Nuovo'],'audio':audio.name,'audioRights':'Audio sintetico originale QA','audioSha256':u.engine.digest(audio)}
  pic=self.base/'cover.ppm';pic.write_bytes(b'P6\n16 16\n255\n'+bytes([20,140,200])*256)
  cover=self.base/'cover.png';subprocess.run(['ffmpeg','-v','error','-i',str(pic),'-y',str(cover)],check=True)
  self.cfg['recordings'][A].update(cover=cover.name,coverRights='Immagine originale generata QA',coverSha256=u.engine.digest(cover))
  self.save()
 def save(self): self.conf.write_text(json.dumps(self.cfg))
 def runbatch(self,ids,profile='Andrea G.',rights=True):return u.run(self.conf,profile,'\n'.join(url(i) for i in ids),rights,self.root)
 def test_batch_resume_cover(self):
  r=self.runbatch([A,B,A]);self.assertEqual([x['status'] for x in r],['published-qa','published-qa','reused']);self.assertEqual(r[0]['file'],r[2]['file'])
  self.assertEqual(len(list(self.root.rglob('catalogo-qa/*.mp3'))),2)
  resumed=self.runbatch([A,B,A]);self.assertEqual([x['status'] for x in resumed],['reused']*3)
  p=next(iter(self.root.rglob('catalogo-qa/'+r[0]['file'])))
  tags=json.loads(subprocess.check_output(['ffprobe','-v','error','-show_streams','-show_format','-of','json',str(p)]))
  self.assertEqual(tags['format']['tags']['title'],'Titolo A');self.assertTrue(any(x['disposition']['attached_pic'] for x in tags['streams']))
 def test_profile_isolation_and_dynamic(self):
  self.assertEqual(self.runbatch([A],'Ste')[0]['status'],'review')
  self.assertEqual(self.runbatch([A],'Nuovo')[0]['status'],'published-qa')
  self.assertEqual(self.runbatch([A])[0]['status'],'published-qa')
  self.assertEqual(len(list(self.root.rglob('catalogo-qa/*.mp3'))),2)
 def test_missing_and_rights(self):
  self.assertEqual(self.runbatch([C])[0]['status'],'review')
  with self.assertRaises(ValueError):self.runbatch([A],rights=False)
  with self.assertRaises(ValueError):self.runbatch([A],'unknown')
 def test_bad_links(self):
  for x in ['https://open.spotify.com/track/123','https://youtube.com.evil/watch?v='+A,'https://youtube.com/watch?v='+A+'&v='+B,'https://youtube.com/playlist?list=x']:
   with self.assertRaises(ValueError):u.parse_links(x)
  self.assertEqual(u.parse_links(url(A)+' https://www.youtube.com/watch?v='+B+'&list=abc'),[A,B])
 def test_corruption(self):
  r=self.runbatch([A]);p=next(self.root.rglob('catalogo-qa/'+r[0]['file']));p.write_bytes(b'corrupt')
  self.assertEqual(self.runbatch([A])[0]['status'],'review');self.assertEqual(p.read_bytes(),b'corrupt')
 def test_missing_publication_receipt(self):
  r=self.runbatch([A]);p=next(self.root.rglob('catalogo-qa/'+r[0]['file']));p.with_suffix('.json').unlink()
  self.assertEqual(self.runbatch([A])[0]['status'],'published-qa');self.assertEqual(u.engine.digest(p),r[0]['sha256'])
 def test_hash_failure(self):
  self.cfg['recordings'][A]['audioSha256']='a'*64;self.save()
  self.assertEqual(self.runbatch([A])[0]['status'],'review')
 def test_alias(self):
  self.cfg['recordings'][C]=dict(self.cfg['recordings'][A]);self.save()
  self.assertEqual([x['status'] for x in self.runbatch([A,C])],['published-qa','reused'])
 def test_no_production_config(self):
  self.cfg['environment']='production';self.save()
  with self.assertRaises(ValueError):self.runbatch([A])
if __name__=='__main__':unittest.main()
