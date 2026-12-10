import {test} from 'node:test';
import assert from 'node:assert/strict';
const mod=await import('../cloud/musicbox-sync/github-cloud-oidc.mjs').catch(e=>{if(e.code!=='ERR_MODULE_NOT_FOUND')throw e;return {};});
const check=mod.cloudOidcProfile||(()=>"");
const profile='Ste'; const env={BOOT_GRANTS_ENABLED:'true',LICENSED_CLOUD_GITHUB_PROFILE:profile,BOOT_GRANT_KEY:'A'.repeat(43),LICENSED_CLOUD_OIDC_V1:'enabled',INDEPENDENT_TRACK_PROFILES:'Ste'};
const attached={Ste:'user-token-shaped-placeholder'};
test('GitHub cloud authorization is disabled unless explicitly enabled for a paired named pilot',()=>{
 assert.equal(check(env,attached),'Ste');
 for(const e of [{...env,LICENSED_CLOUD_OIDC_V1:'disabled'},{...env,LICENSED_CLOUD_OIDC_V1:''},{...env,INDEPENDENT_TRACK_PROFILES:'Thomas'},{...env,INDEPENDENT_TRACK_PROFILES:'Ste,Other'},{...env,BOOT_GRANT_KEY:'invalid'}])assert.equal(check(e,attached),'');
 assert.equal(check(env,{}),'');
});
test('authorized workflow points only to the actual existing repository default branch',()=>{
 assert.equal(mod.OIDC?.workflow,'stefanovillaggio8-dot/music-box/.github/workflows/musicbox-licensed-cloud.yml@refs/heads/main');
 assert.equal(mod.OIDC?.environment,'musicbox-licensed-cloud');
});