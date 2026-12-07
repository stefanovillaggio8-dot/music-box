import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,mkdir,readFile,rm,writeFile,symlink,link} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {inspectRunnerSpace} from '../tools/audit-runner-space.mjs';

test('sum only known Music Box job and backup scope; identify distinct identical backup file IDs', async t=>{
 const root=await mkdtemp(join(tmpdir(),'mb-runner-space-'));
 t.after(()=>rm(root,{recursive:true,force:true}));
 const jobs=join(root,'jobs'),base='b'.repeat(16)+'-'+'a'.repeat(40);
 await mkdir(jobs);
 await writeFile(join(jobs,base+'.mp3'),Buffer.alloc(7));
 await writeFile(join(jobs,base+'-01.receipt.json'),'123');
 await writeFile(join(jobs,'other.bin'),'??');
 await writeFile(join(root,'runner.prima-6794.mjs'),'identical');
 await writeFile(join(root,'runner.prima-6795.mjs'),'identical');
 await writeFile(join(root,'config.json'),'12345678');
 await writeFile(join(root,'other.prima-6794.mjs'),'ignored');
 await mkdir(join(root,'runtime-prima-6794-20261207-043100'));
 await writeFile(join(root,'runtime-prima-6794-20261207-043100','runner.mjs'),'different');
 await writeFile(join(root,'runtime-prima-6794-20261207-043100','notes.txt'),'ignored');
 const result=await inspectRunnerSpace(root);
 assert.deepEqual(result.spool,{files:3,logicalBytes:12});
 assert.deepEqual(result.spoolKinds,{audioProtected:{files:1,logicalBytes:7},
  checkpointProtected:{files:1,logicalBytes:3},unclassifiedProtected:{files:1,logicalBytes:2}});
 assert.deepEqual(result.backups,{files:3,logicalBytes:27});
 assert.deepEqual(result.byteIdenticalBackupCandidates,{files:1,logicalBytes:9});
 assert.equal(result.autoReclaimableNowBytes,0);
 assert.equal(result.physicalSpaceMeasured,false);
 assert.equal(await readFile(join(root,'config.json'),'utf8'),'12345678');
 assert.equal(JSON.stringify(result).includes(root),false);
});
test('ignore storage aliases and reject a linked root',async t=>{
 const fixture=await mkdtemp(join(tmpdir(),'mb-runner-space-link-'));
 t.after(()=>rm(fixture,{recursive:true,force:true}));
 const root=join(fixture,'sync'),source=join(fixture,'other');
 await mkdir(root);await mkdir(source);
 await writeFile(join(source,'runner.mjs'),'outside');
 await symlink(source,join(root,'runtime-prima-6794-20261207-043100'),'junction');
 await symlink(source,join(root,'jobs'),'junction');
 const a=join(root,'runner.prima-6794.mjs'),b=join(root,'runner.prima-6795.mjs');
 await writeFile(a,'one backing file');await link(a,b);
 const result=await inspectRunnerSpace(root);
 assert.equal(result.spool.files,0);
 assert.equal(result.backups.files,2);
 assert.equal(result.byteIdenticalBackupCandidates.files,0);
 await assert.rejects(inspectRunnerSpace(join(root,'jobs')),/not a plain folder/);
});
