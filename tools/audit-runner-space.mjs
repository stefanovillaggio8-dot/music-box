import {createHash} from 'node:crypto';
import {open,lstat,readdir} from 'node:fs/promises';
import {join,resolve} from 'node:path';
import {pathToFileURL} from 'node:url';

const historical=/^(?:worker|runner|discovery|push)\.prima-\d{4}(?:-\d{8}-\d{6})?\.mjs$/i;
const snapshot=/^runtime-prima-\d{4}-\d{8}-\d{6}$/i;
const moduleFile=/^(?:worker|runner|discovery|push)\.mjs$/i;
const spool=/^[\da-f]{16}-[\da-f]{40}(?:-\d{1,4})?\.(.+)$/i;
const empty=()=>({files:0,logicalBytes:0});
function add(summary,stat){summary.files++;summary.logicalBytes+=Number(stat.size);}
async function kids(path,optional=false){
 try{
  const stat=await lstat(path);
  if(!stat.isDirectory()||stat.isSymbolicLink())throw Error('Music Box directory is not a plain folder.');
  return await readdir(path,{withFileTypes:true});
 }catch(error){if(optional&&error.code==='ENOENT')return [];throw error;}
}
async function inspectBackup(dir,name,groups,out){
 const path=join(dir,name),before=await lstat(path,{bigint:true});
 if(!before.isFile()||before.isSymbolicLink())return;
 add(out.backups,before);
 if(before.size>1024n*1024n||before.ino===0n||before.nlink!==1n)return;
 // Only exact known .mjs module backup names reach this read. Never read or
 // hash configs, profile keys, job receipts, original audio or browser data.
 const file=await open(path,'r');
 try{
  const during=await file.stat({bigint:true});
  if(during.ino!==before.ino||during.dev!==before.dev||during.size!==before.size||during.mtimeNs!==before.mtimeNs)return;
  const bytes=await file.readFile(),after=await file.stat({bigint:true});
  if(after.mtimeNs!==before.mtimeNs||after.size!==before.size||after.nlink!==1n||BigInt(bytes.length)!==before.size)return;
  const key=createHash('sha256').update(bytes).digest('hex');
  const group=groups.get(key)??{ids:new Set(),size:Number(before.size)};
  group.ids.add(before.dev+':'+before.ino);groups.set(key,group);
 }finally{await file.close();}
}
export async function inspectRunnerSpace(folder){
 const out={scope:'Music Box PC job spool and named local module snapshots only',
  readOnly:true,physicalSpaceMeasured:false,spool:empty(),spoolKinds:{},backups:empty(),
  byteIdenticalBackupCandidates:empty(),autoReclaimableNowBytes:0};
 const groups=new Map();
 for(const entry of await kids(folder)){
  if(entry.isFile()&&historical.test(entry.name))await inspectBackup(folder,entry.name,groups,out);
  if(entry.isDirectory()&&snapshot.test(entry.name)){
   const dir=join(folder,entry.name);
   for(const child of await kids(dir))if(child.isFile()&&moduleFile.test(child.name))await inspectBackup(dir,child.name,groups,out);
  }
  if(entry.isDirectory()&&entry.name==='jobs'){
   const dir=join(folder,'jobs');
   for(const job of await kids(dir)){
    if(!job.isFile())continue;
    const stat=await lstat(join(dir,job.name),{bigint:true});
    if(!stat.isFile()||stat.isSymbolicLink())continue;
    add(out.spool,stat);
    const ext=spool.exec(job.name)?.[1];
    const kind=/^source(?:\.tmp)?$/.test(ext)?'sourceProtected':
      /^(?:partial\.)?mp3$/.test(ext)?'audioProtected':
      /^(?:receipt|ticket|lookup|reused)\.json(?:\.tmp)?$/.test(ext)?'checkpointProtected':'unclassifiedProtected';
    add(out.spoolKinds[kind]??=empty(),stat);
   }
  }
 }
 for(const {ids,size} of groups.values())if(ids.size>1){
  out.byteIdenticalBackupCandidates.files+=ids.size-1;
  out.byteIdenticalBackupCandidates.logicalBytes+=(ids.size-1)*size;
 }
 return out;
}
if(process.argv[1]&&pathToFileURL(resolve(process.argv[1])).href===import.meta.url){
 // No path override for live use. Tests use the exported function with a temporary fixture.
 if(!process.env.LOCALAPPDATA||process.platform!=='win32'||process.argv.length!==2){
  console.error('Use on Windows without arguments.');process.exitCode=2;
 }else{
  try {
   // Walk known Music Box path components only; reject junctions.
   const app=join(process.env.LOCALAPPDATA,'MusicBox');
   for(const dir of [app,join(app,'Sync')]){const s=await lstat(dir);if(!s.isDirectory()||s.isSymbolicLink())throw Error();}
   console.log(JSON.stringify(await inspectRunnerSpace(join(app,'Sync')),null,2));
  }catch{console.error('Music Box inventory unavailable. No files modified.');process.exitCode=1;}
 }
}
