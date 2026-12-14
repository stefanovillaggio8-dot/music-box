import test from 'node:test';
import assert from 'node:assert/strict';
import { deploy, smoke, snapshot, uploadedVersion } from '../cloud/musicbox-sync/deploy-worker.mjs';

const prior = { deployment: '10000000-1000-1000-1000-100000000000', version: '20000000-2000-2000-2000-200000000000' };
const candidate = '30000000-3000-3000-3000-300000000000';
const newer = { deployment: '40000000-4000-4000-4000-400000000000', version: candidate };
const outsider = { deployment: '50000000-5000-5000-5000-500000000000', version: '60000000-6000-6000-6000-600000000000' };

test('only a distinct identified single production version can serve as rollback base', () => {
  const valid = { id: prior.deployment, versions: [{ version_id: prior.version, percentage: 100 }] };
  assert.deepEqual(snapshot(valid), prior);
  for (const bad of [null, { ...valid, id: 'invalid' }, { ...valid, versions: [{ percentage: 80, version_id: prior.version }] },
    { ...valid, versions: [valid.versions[0], { version_id: candidate, percentage: 20 }] }]) {
    assert.throws(() => snapshot(bad), /refusing/);
  }
  const output = JSON.stringify({ type: 'version-upload', worker_name: 'musicbox-sync', version_id: candidate });
  assert.equal(uploadedVersion(output + '\n'), candidate);
  assert.throws(() => uploadedVersion(output.replace('musicbox-sync', 'other-worker')));
  assert.throws(() => uploadedVersion(output + '\n' + output));
});

test('smoke touches active public Worker health and read-only route with no authorization', async () => {
  const calls = [];
  await smoke(async (url, opts) => {
    calls.push({ url, opts });
    return url.endsWith('/health') ? Response.json({ ok: true, version: 1 }) :
      Response.json({ ok: false }, { status: 401, headers: { 'access-control-allow-origin': 'https://stefanovillaggio8-dot.github.io' } });
  });
  assert.equal(calls.length, 2);
  assert.equal(calls[1].opts.headers.authorization, undefined);
  assert.equal(JSON.parse(calls[1].opts.body).action, 'list');
  await assert.rejects(() => smoke(async url => Response.json(url.endsWith('/health') ? { ok: true, version: 1 } : { ok: true })), /authentication/);
});

function setup(mode) {
  let active = prior;
  const actions = [], records = [];
  const deps = {
    status: async () => active,
    upload: async () => {
      actions.push('upload');
      if (mode === 'race') active = outsider;
      return candidate;
    },
    publish: async version => { assert.equal(version, candidate); actions.push('publish'); active = newer; },
    rollback: async version => { assert.equal(version, prior.version); actions.push('rollback'); active = prior; },
    probe: async () => {
      if (mode === 'preflight' || mode === 'smoke' && active === newer) throw new Error('smoke failed');
      if (mode === 'external' && active === newer) { active = outsider; throw new Error('smoke failed'); }
    },
    record: async journal => records.push(journal),
    wait: async () => {}
  };
  return { actions, records, deps };
}

test('successful upload, release and smoke record both immutable versions', async () => {
  const t = setup('ok');
  await deploy(t.deps);
  assert.deepEqual(t.actions, ['upload', 'publish']);
  assert.deepEqual(t.records.at(-1), { state: 'verified', before: prior, candidate, after: newer });
});

test('failed baseline never uploads and concurrent operator deployment is preserved', async () => {
  const broken = setup('preflight');
  await assert.rejects(() => deploy(broken.deps));
  assert.deepEqual(broken.actions, []);
  const race = setup('race');
  await assert.rejects(() => deploy(race.deps), /changed during/);
  assert.deepEqual(race.actions, ['upload']);
});

test('failed candidate rolls back only if CI candidate is still current', async () => {
  const failure = setup('smoke');
  await assert.rejects(() => deploy(failure.deps), /verification/);
  assert.deepEqual(failure.actions, ['upload', 'publish', 'rollback']);
  assert.equal(failure.records.at(-1).state, 'rolled-back');
  const external = setup('external');
  await assert.rejects(() => deploy(external.deps), /verification/);
  assert.deepEqual(external.actions, ['upload', 'publish']);
  assert.equal(external.records.at(-1).state, 'no-rollback-attempted');
});

test('production rollout needs the expected edge version and the existing Cron headers', async () => {
  const edge=(id,cron='configured',ste='enabled')=>async url=>url.endsWith('/health')?
    Response.json({ok:true,version:1},{headers:{'X-MB-Audit-Edge':id,'X-MB-Cron-Gate':cron,'X-MB-Ste-Licensed-Cloud':ste}}):
    Response.json({ok:false},{status:401,headers:{'access-control-allow-origin':'https://stefanovillaggio8-dot.github.io'}});
  const options={expectedVersion:candidate,requireSteCron:true};
  await smoke(edge(candidate),options);
  await assert.rejects(() => smoke(edge(prior.version),options),/active Worker version/);
  await assert.rejects(() => smoke(edge(candidate,'passive'),options),/Cron/);
  await assert.rejects(() => smoke(edge(candidate,'configured','off'),options),/Cron/);
});
