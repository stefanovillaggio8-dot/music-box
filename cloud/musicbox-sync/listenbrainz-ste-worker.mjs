import {handleListenBrainzReview,validateListenBrainzToken} from './listenbrainz-review.mjs';
import {listenBrainzSteVaultEnabled,listenBrainzSteVaultEpoch,listenBrainzSteVaultStatus,setListenBrainzSteToken,
  readListenBrainzSteToken,revokeListenBrainzSteToken} from './listenbrainz-ste-vault.mjs';

export const LISTENBRAINZ_ACTIONS=new Set(['listenbrainz-ste-status','listenbrainz-ste-connect','listenbrainz-ste-revoke','listenbrainz-ste-review']);
export function listenBrainzWorkerEnabled(env,profile,action){
  return LISTENBRAINZ_ACTIONS.has(action)&&listenBrainzSteVaultEnabled(env,profile)&&
    (action!=='listenbrainz-ste-review'||env.LISTENBRAINZ_STE_REVIEW_V1==='enabled');
}
export async function listenBrainzWorkerRequest({storage,env,body,normalizeLink,fetcher=fetch}){
  if(!listenBrainzWorkerEnabled(env,body.profile,body.action))return {status:404,message:'ListenBrainz di Ste non attivo'};
  const scope={profile:body.profile,account:env.LISTENBRAINZ_STE_ACCOUNT};
  const ok=stored=>({data:{ok:true,stored}});
  try{
    if(body.action==='listenbrainz-ste-review')
      return await handleListenBrainzReview({storage,env,profile:scope.profile,link:body.link,publishPublicCopy:body.publishPublicCopy,normalizeLink,fetcher,
        readToken:readListenBrainzSteToken,vaultStatus:listenBrainzSteVaultStatus,vaultEpoch:listenBrainzSteVaultEpoch});
    if(body.action==='listenbrainz-ste-status')return ok((await listenBrainzSteVaultStatus(storage,env,scope)).stored);
    if(body.action==='listenbrainz-ste-revoke'){await revokeListenBrainzSteToken(storage,env,scope);return ok(false);}
    const expectedEpoch=(await listenBrainzSteVaultStatus(storage,env,scope)).epoch;
    if(!await validateListenBrainzToken({token:body.lbToken,account:scope.account,fetcher}))
      return {status:403,message:'Token ListenBrainz non verificato per il profilo Ste'};
    await setListenBrainzSteToken(storage,env,{...scope,token:body.lbToken,expectedEpoch});
    return ok(true);
  }catch{return {status:409,message:'Operazione ListenBrainz non confermata'};}
}