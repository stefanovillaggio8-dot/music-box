import {test} from 'node:test';
import assert from 'node:assert/strict';
import {runnerConfig} from '../cloud/musicbox-sync/github-cloud-runner.mjs';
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

const metadataEnv={
  MUSICBOX_CLOUD_PROFILE:'Ste',
  GITHUB_ACTIONS:'true',
  GITHUB_REF:'refs/heads/main',
  GITHUB_REPOSITORY:'stefanovillaggio8-dot/music-box'
};
const key='AIza'+'X'.repeat(35);
test('the hosted runner uses a dedicated metadata key only when configured',()=>{
  const read=e=>runnerConfig({...metadataEnv,...e},'https://musicbox-sync.test.workers.dev/v1');
  for(const e of [{},{MUSICBOX_YOUTUBE_METADATA_API_KEY:'invalid'}]){
    const config=read(e);
    assert.equal(config.youtubeDataApiKey,undefined);
    assert.deepEqual(config.authorizedHosts,['upload.wikimedia.org']);
  }
  const enabled=read({MUSICBOX_YOUTUBE_METADATA_API_KEY:key});
  assert.equal(enabled.youtubeDataApiKey,key);
  assert.deepEqual(enabled.authorizedHosts,['upload.wikimedia.org']);
});
