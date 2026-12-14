import assert from "node:assert/strict";
import {test} from "node:test";
import worker,{SyncQueue,checkPublisherGrant} from "../cloud/musicbox-sync/worker.mjs";
import {pinnedLicensedSeed,pinnedLicensedSource} from "../cloud/musicbox-sync/licensed-audio-policy.mjs";
const enc=n=>Buffer.alloc(32,n).toString("base64url");
const id="Q".repeat(22),link="https://open.spotify.com/playlist/"+id;
const trackId="1YegteVYwNgUU3s702praI";
const recording={id:trackId,...pinnedLicensedSeed(trackId)};
const recordingName=recording.artists.join(", ")+" - "+recording.title;
const scopeDigest="a".repeat(64), resultId="b-track-42";
const {sourceUrl,license,licenseUrl,credit,changes}=pinnedLicensedSource(recording);
const attribution={sourceUrl,license,licenseUrl,credit,changes};
function fixtures(enabled=true){
  const workers=new Map(), profileTokens={QA:enc(9),Other:enc(10)};
  let proof=null;
  const env={PROFILE_TOKENS:JSON.stringify(profileTokens),RUNNER_TOKEN:enc(11),BOOT_GRANTS_ENABLED:"true",
    BOOT_GRANT_KEY:enc(12),BOOT_RUNNERS:JSON.stringify({windowstrial:{token:enc(13),profiles:["QA","Other"]}}),
    PLAYLIST_METADATA_V1:"enabled",PLAYLIST_METADATA_PROFILES:"QA,Other",PLAYLIST_METADATA_SOURCE:"trusted-fixture",
    NATIVE_PUBLISHER_FENCE_V1:"enabled",VERIFIED_WINDOWS_SPOTIFY_V1:enabled?"enabled":"off",
    VERIFIED_WINDOWS_SPOTIFY_PROFILES:"QA",VERIFIED_WINDOWS_RUNNERS:"windowstrial",VERIFIED_WINDOWS_PUBLISHER_CONTRACT:"position-fence-v1",
    PLAYLIST_METADATA_PROVIDER:{getVerifiedPlaylist:async()=>({id,link,kind:"playlist",source:"trusted-fixture",
      complete:true,immutableRevisionProven:true,snapshotId:"spotify-revision-1",title:"Ordered fixture",total:112,
      tracks:Array.from({length:112},(_,i)=>i<2?{...recording,position:i+1}:{position:i+1,unavailable:true})})},
    PUBLISHER_PROOF:{lookupCommitted:async scope=>proof&&scope.profile==="QA"&&scope.position===1?
      {...scope,state:"published",sha256:scopeDigest,trackId:resultId,attribution,audioVerified:true,catalogVerified:true}:{state:"missing"}}};
  env.QUEUE={idFromName:name=>name,get(name){
    if(!workers.has(name)){
      let rows=new Map(),chain=Promise.resolve();
      const storage={transaction(fn){
        const run=chain.then(async()=>{
          const copy=structuredClone(rows);
          const ret=await fn({get:async k=>structuredClone(copy.get(k)),put:async(k,v)=>copy.set(k,structuredClone(v)),
            delete:async k=>copy.delete(k),setAlarm:async()=>{}});
          rows=copy;return ret;
        });
        chain=run.catch(()=>{});return run;
      }};
      workers.set(name,new SyncQueue({id:{name},storage},env));
    }
    return {fetch:(url,init)=>workers.get(name).fetch(new Request(url,init))};
  }};
  return {env, commit(){proof=true;}, alarm:()=>workers.get("QA").alarm(), async call(action,extra={},type="paired",profile="QA"){
    const token=type==="paired"?profileTokens[profile]:type==="legacy"?enc(11):enc(13);
    const r=await worker.fetch(new Request("https://qa.invalid/v1",{method:"POST",
      headers:{authorization:"Bearer "+token},body:JSON.stringify({profile,action,...extra})}),env);
    return {status:r.status,...await r.json()};
  }};
}
test("a trusted 112-slot paste autoqueues only an eligible Windows service and keeps verified results exact",async()=>{
  const h=fixtures();
  const preview=await h.call("spotify-preview",{link});
  assert.equal(preview.preview.verifiedWindowsBatch,true,"the paired preview should declare this scoped, configured feature");
  await h.call("playlist-metadata-request",{link,rights:true});
  await h.alarm();
  const status=await h.call("playlist-metadata-status",{id});
  assert.equal(status.job.total,112);
  const planId=status.job.planId;
  const plan=(await h.call("plan-read",{id:planId,page:0})).plan;
  const verifiedRevision=plan.verifiedRevision;
  assert.match(verifiedRevision,/^[a-f0-9]{64}$/);
  assert.equal(plan.origin,"spotify-verified");
  assert.equal((await h.call("batch-queue",{id:planId,verifiedRevision:"f".repeat(64),rights:true})).status,409);
  assert.equal((await h.call("claim",{manualBatchVersion:1,nativeFenceVersion:1,verifiedWindowsBatchVersion:1},"legacy")).job,null);
  assert.equal((await h.call("claim",{manualBatchVersion:1,nativeFenceVersion:1,verifiedWindowsBatchVersion:1},"boot","Other")).job,null);
  assert.equal((await h.call("claim",{manualBatchVersion:1,nativeFenceVersion:1},"boot")).job,null);
  const {job}=await h.call("claim",{manualBatchVersion:1,nativeFenceVersion:1,verifiedWindowsBatchVersion:1},"boot");
  const ctx={id:planId,lease:job.lease,verifiedRevision};
  assert.equal(job.batchOrigin,"spotify-verified");
  assert.equal(job.verifiedRevision,verifiedRevision);
  assert.equal((await h.call("batch-read",{...ctx,page:18},"boot")).tracks.at(-1).position,112);
  assert.equal((await h.call("batch-result",{...ctx,position:1,result:{state:"published",trackId:resultId,audioVerified:true}},"boot")).status,409);
  await h.call("progress",{...ctx,phase:"publish"},"boot");
  const grant=await h.call("publish-grant",{...ctx,position:1,phase:"stage",name:recordingName,sha256:scopeDigest},"boot");
  assert.equal(grant.status,200);
  const claims=JSON.parse(Buffer.from(grant.token.split(".")[1],"base64url"));
  assert.equal(claims.sub,"QA");assert.equal(claims.position,1);assert.match(claims.fence.revision,/^[a-f0-9]{64}$/);
  assert.equal(await checkPublisherGrant(h.env,claims),true);
  assert.equal((await h.call("publish-grant",{...ctx,position:3,phase:"stage",name:"Unavailable",sha256:scopeDigest},"boot")).status,409);
  h.commit();
  assert.equal((await h.call("publisher-recover",{...ctx,position:1},"boot")).result.audioVerified,true);
  assert.equal((await h.call("batch-result",{...ctx,position:2,result:{state:"published",trackId:resultId,reusePosition:1}},"boot")).status,200);
  assert.equal(await checkPublisherGrant(h.env,claims),false);
  assert.equal((await h.call("batch-result",{...ctx,position:3,result:{state:"review",reason:"source",detail:"Unavailable"}},"boot")).status,200);
  const out=await h.call("plan-results",{id:planId,page:0});
  assert.equal(out.verifiedRevision,verifiedRevision);
  assert.deepEqual(out.outcomes.slice(0,4).map(x=>[x.position,x.state,x.audioVerified??null]),
    [[1,"published",true],[2,"published",true],[3,"unavailable",null],[4,"pending",null]]);
  assert.equal((await h.call("finish",{...ctx,ok:true},"boot")).status,409);
});
test("metadata-only paste doesn't enqueue conversion without the Windows feature and publisher opt-in",async()=>{
  const h=fixtures(false);
  assert.notEqual((await h.call("spotify-preview",{link})).preview.verifiedWindowsBatch,true);
  await h.call("playlist-metadata-request",{link,rights:true});
  await h.alarm();
  const meta=await h.call("playlist-metadata-status",{id});
  assert.equal(meta.job.state,"ready");
  assert.equal((await h.call("claim",{manualBatchVersion:1,nativeFenceVersion:1,verifiedWindowsBatchVersion:1},"boot")).job,null);
});
test("a later trusted paste checks the current revision without destroying a previous plan",async()=>{
  const h=fixtures();
  let rev=1;
  const getCurrent=h.env.PLAYLIST_METADATA_PROVIDER.getVerifiedPlaylist;
  h.env.PLAYLIST_METADATA_PROVIDER.getVerifiedPlaylist=async()=>{
    const info=await getCurrent();return {...info,snapshotId:"spotify-revision-"+rev};
  };
  await h.call("playlist-metadata-request",{link,rights:true});
  await h.alarm();
  const prior=(await h.call("playlist-metadata-status",{id})).job.planId;
  rev=2;
  const again=await h.call("playlist-metadata-request",{link,rights:true});
  assert.equal(again.job.state,"pending");
  await h.alarm();
  const next=(await h.call("playlist-metadata-status",{id})).job.planId;
  assert.notEqual(next,prior);
  assert.equal((await h.call("plan-read",{id:prior,page:0})).plan.snapshotId,"spotify-revision-1");
  assert.equal((await h.call("plan-read",{id:next,page:0})).plan.snapshotId,"spotify-revision-2");
});
