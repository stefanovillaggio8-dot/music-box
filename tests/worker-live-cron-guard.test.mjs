import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { assertCronReleaseCompatibility } from '../cloud/musicbox-sync/release-config-guard.mjs';
import { deploy } from '../cloud/musicbox-sync/deploy-worker.mjs';

const version = 'f5d13160-6f12-4b25-b9c9-27c8db665d2e';
const observed = { id: version, resources: { bindings: [
  { type: 'plain_text', name: 'LICENSED_CLOUD_CRON_GATE_V1', text: 'enabled' },
  { type: 'plain_text', name: 'LICENSED_CLOUD_CRON_LAUNCHER_V1', text: 'enabled' },
  ...Object.entries({LICENSED_CLOUD_OIDC_SCHEDULE_V1:'disabled',LICENSED_CLOUD_STE_RELEASE_V1:'enabled',
   LICENSED_CLOUD_EXACT_PILOT_V1:'disabled',LICENSED_CLOUD_EXACT_RECOVERY_V1:'disabled',
   LICENSED_CLOUD_EXACT_PUBLICATION_RECOVERY_V1:'disabled'}).map(([name,text])=>({name,text,type:'plain_text'})),
  { type: 'secret_text', name: 'PROFILE_TOKENS' }
] } };
const toml = await readFile(new URL('../cloud/musicbox-sync/wrangler.toml', import.meta.url), 'utf8');
test('the former repository manifest may not turn off either live Cron gate', () => {
  assert.throws(() => assertCronReleaseCompatibility({ version, live: observed, toml: toml.replace('LICENSED_CLOUD_CRON_GATE_V1 = "enabled"','LICENSED_CLOUD_CRON_GATE_V1 = "disabled"') }), /LICENSED_CLOUD_CRON_GATE_V1/);
});
test('a same-version manifest preserving both active Cron gates is permitted', () => {
  const aligned = toml.replace(/(LICENSED_CLOUD_CRON_(?:GATE|LAUNCHER)_V1\s*=\s*)"disabled"/g, '$1"enabled"');
  assert.doesNotThrow(() => assertCronReleaseCompatibility({ version, live: observed, toml: aligned }));
});
test('an absent, duplicate, or unreadable live gate must not silently pass', () => {
  const aligned = toml;
  for (const live of [{id:version}, {...observed, id:'other'}, {id:version,resources:{bindings:[...observed.resources.bindings,{type:'secret_text',name:'LICENSED_CLOUD_CRON_GATE_V1'}]}}]) {
    assert.throws(() => assertCronReleaseCompatibility({ version, live, toml: aligned }), /Cron|version/);
  }
  assert.throws(() => assertCronReleaseCompatibility({version,live:observed,toml:aligned.replace('[vars]', '[vars]\nLICENSED_CLOUD_CRON_GATE_V1 = "disabled"')}), /LICENSED_CLOUD_CRON_GATE_V1/);
  assert.throws(() => assertCronReleaseCompatibility({version,live:observed,toml:aligned.replace(/LICENSED_CLOUD_CRON_GATE_V1[^\n]*\n/,'')}), /LICENSED_CLOUD_CRON_GATE_V1/);
});
test('the deploy orchestrator cannot upload or probe after a failed configuration check', async () => {
  const calls = [];
  const before = { deployment: '0e212420-42d2-48ea-99c5-b26ce6cf8f08', version };
  await assert.rejects(deploy({
    status: async () => { calls.push('status'); return before; },
    preflight: async snapshot => { calls.push('preflight'); assert.deepEqual(snapshot,before); throw Error('Cron drift present'); },
    probe: async () => { calls.push('probe'); },
    upload: async () => { calls.push('upload'); },
    publish: async () => { calls.push('publish'); },
    rollback: async () => { calls.push('rollback'); },
    record: async () => { calls.push('record'); },
  }), /Cron drift present/);
  assert.deepEqual(calls, ['status','preflight']);
});

test('compatibility rollout must not activate or preconfigure the Windows wake channel', () => {
  const clean = toml.includes('WINDOWS_WAKE_HINTS_V1')
    ? toml : toml.replace('[vars]', '[vars]\nWINDOWS_WAKE_HINTS_V1 = "disabled"\nWINDOWS_WAKE_DURABLE_V3 = "disabled"\nWINDOWS_WAKE_IDLE_CHECK_V3 = "disabled"\nWINDOWS_WAKE_DEMAND_V1 = "disabled"\nWINDOWS_WAKE_RUNNERS = ""');
  assert.doesNotThrow(() => assertCronReleaseCompatibility({version,live:observed,toml:clean}));
  for (const bad of [
    clean.replace('WINDOWS_WAKE_HINTS_V1 = "disabled"','WINDOWS_WAKE_HINTS_V1 = "enabled"'),
    clean.replace('WINDOWS_WAKE_RUNNERS = ""','WINDOWS_WAKE_RUNNERS = "one"'),
    clean.replace('WINDOWS_WAKE_DURABLE_V3 = "disabled"','WINDOWS_WAKE_DURABLE_V3 = "enabled"'),
    clean.replace('WINDOWS_WAKE_DURABLE_V3 = "disabled"',''),
    clean.replace('WINDOWS_WAKE_IDLE_CHECK_V3 = "disabled"','WINDOWS_WAKE_IDLE_CHECK_V3 = "enabled"'),
    clean.replace('WINDOWS_WAKE_DEMAND_V1 = "disabled"','WINDOWS_WAKE_DEMAND_V1 = "enabled"'),
    clean.replace('WINDOWS_WAKE_RUNNERS = ""',''),
    clean.replace('[vars]','[vars]\nWINDOWS_WAKE_RUNNERS = ""'),
  ]) assert.throws(() => assertCronReleaseCompatibility({version,live:observed,toml:bad}), /WINDOWS_WAKE/);
  for (const binding of [
    {name:'WINDOWS_WAKE_HINTS_V1',type:'plain_text',text:'enabled'},
    {name:'WINDOWS_WAKE_RUNNERS',type:'plain_text',text:'one'},
    {name:'WINDOWS_WAKE_RUNNERS',type:'secret_text'},
  ]) {
    const live={...observed,resources:{bindings:[...observed.resources.bindings,binding]}};
    assert.throws(() => assertCronReleaseCompatibility({version,live,toml:clean}), /WINDOWS_WAKE/);
  }
  assert.throws(() => assertCronReleaseCompatibility({version,live:observed,toml:clean.replace('WINDOWS_WAKE_HINTS_V1 = "disabled"','')}), /WINDOWS_WAKE/);
});
