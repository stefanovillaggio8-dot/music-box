// Private playlist snapshots contain positions in the saved plan, not audio IDs or URLs.
const OCCURRENCE=/^(?:p[1-9]\d{0,3}|r[a-f0-9]{32})$/;
const OPERATION=/^[a-f0-9]{32}$/;
const COVER=/^https:\/\/i\.scdn\.co\/image\/[a-zA-Z0-9]+$/;
const MAX=2200,RECEIPTS=64,NAME_MAX=160;
export const reuseRecordKey=(id,created)=>"private-playlist-reuse:"+id+":"+created;

export function approvedReuseCover(plan,verifiedOrigin){
  return plan?.origin===verifiedOrigin&&typeof plan.source==="string"&&plan.source&&
    typeof plan.snapshotId==="string"&&plan.snapshotId&&typeof plan.cover==="string"&&
    plan.cover.length<=320&&COVER.test(plan.cover)?plan.cover:"";
}
export function initialReuseRecord(plan,verifiedOrigin){
  const cover=approvedReuseCover(plan,verifiedOrigin);
  return {id:plan.id,created:plan.created,revision:0,deleted:false,name:plan.title,cover,approvedCover:cover,
    order:Array.from({length:plan.total},(_,i)=>["p"+(i+1),i+1]),receipts:[]};
}
export function publicReuseRecord(row){
  const {id,created,revision,deleted,name,cover,order,approvedCover}=row;
  return {id,created,revision,deleted,...(!deleted?{name,cover,order,...(approvedCover?{originalCover:approvedCover}:{})}:{})};
}
const fields=(value,...allowed)=>Object.keys(value).length===allowed.length&&allowed.every(k=>Object.hasOwn(value,k));
const occurrence=v=>typeof v==="string"&&OCCURRENCE.test(v);
const name=v=>typeof v==="string"&&v.trim().length>=1&&v.trim().length<=NAME_MAX&&!/[\u0000-\u001f\u007f]/.test(v)?v.trim():"";
function command(c){
  if(!c||typeof c!=="object"||Array.isArray(c))return null;
  switch(c.type){
    case "rename":{
      if(!fields(c,"type","name","from")||!name(c.name)||!name(c.from))return null;
      return {type:c.type,name:name(c.name),from:name(c.from)};
    }
    case "cover":
      return fields(c,"type","mode")&&["none","original"].includes(c.mode)?{type:c.type,mode:c.mode}:null;
    case "delete":return fields(c,"type")?{type:c.type}:null;
    case "remove":return fields(c,"type","occurrence")&&occurrence(c.occurrence)?{type:c.type,occurrence:c.occurrence}:null;
    case "move":
    case "repeat":
      return fields(c,"type","occurrence","before")&&occurrence(c.occurrence)&&
        (c.before===null||occurrence(c.before))&&c.before!==c.occurrence?
        {type:c.type,occurrence:c.occurrence,before:c.before}:null;
    default:return null;
  }
}
export function editReuseRecord(row,req){
  const op=command(req.command);
  if(!op||typeof req.opId!=="string"||!OPERATION.test(req.opId)||
     !Number.isSafeInteger(req.revision)||req.revision<0)return {message:"Modifica playlist non valida",status:400};
  const fingerprint=JSON.stringify(op);
  const old=row.receipts.find(x=>x[0]===req.opId);
  if(old)return old[1]===fingerprint?{data:{ok:true,existing:true,snapshot:publicReuseRecord(row)}}:
    {message:"ID modifica già utilizzato in modo diverso",status:409};
  if(req.revision!==row.revision)return {data:{ok:true,conflict:true,snapshot:publicReuseRecord(row)}};
  if(row.deleted)return {message:"La playlist è stata eliminata",status:409};
  let next={...row};
  if(op.type==="delete"){
    // Only the deletion operation needs to survive; do not retain private prior edits.
    next={id:row.id,created:row.created,revision:row.revision,deleted:true,receipts:[]};
  }else if(op.type==="rename"){
    if(row.name!==op.from&&row.name!==op.name)
      return {data:{ok:true,conflict:true,reason:"name-changed",snapshot:publicReuseRecord(row)}};
    next.name=op.name;
  }else if(op.type==="cover"){
    if(op.mode==="original"&&!row.approvedCover)return {message:"Copertina originale non autorizzata",status:409};
    next.cover=op.mode==="original"?row.approvedCover:"";
  }else{
    const index=row.order.findIndex(x=>x[0]===op.occurrence);
    if(op.type==="remove"){
      if(index>=0)next.order=row.order.filter(x=>x[0]!==op.occurrence);
    }else{
      const repeatedId="r"+req.opId;
      if(op.type==="repeat"&&row.order.some(x=>x[0]===repeatedId))
        return {data:{ok:true,existing:true,snapshot:publicReuseRecord(row)}};
      if(index<0||op.before!==null&&!row.order.some(x=>x[0]===op.before))
        return {data:{ok:true,conflict:true,reason:"occurrence-changed",snapshot:publicReuseRecord(row)}};
      if(op.type==="repeat"&&row.order.length>=MAX)return {message:"La playlist è già al limite di posizioni",status:409};
      next.order=[...row.order];
      const item=op.type==="move"?next.order.splice(index,1)[0]:[repeatedId,row.order[index][1]];
      const before=op.before===null?next.order.length:next.order.findIndex(x=>x[0]===op.before);
      if(before<0)return {data:{ok:true,conflict:true,reason:"occurrence-changed",snapshot:publicReuseRecord(row)}};
      next.order.splice(before,0,item);
    }
  }
  next.revision++;
  next.receipts=[...next.receipts.slice(1-RECEIPTS),[req.opId,fingerprint]];
  return {data:{ok:true,applied:true,snapshot:publicReuseRecord(next)},record:next};
}
