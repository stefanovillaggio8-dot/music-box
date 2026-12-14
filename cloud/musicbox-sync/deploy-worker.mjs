import { spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { recapProductionSmoke } from './recap-production-smoke.mjs';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { setTimeout as sleep } from 'node:timers/promises';
import { pushConfig } from './push.mjs';
import { assertCronReleaseCompatibility } from './release-config-guard.mjs';

const WORKER = 'musicbox-sync';
const BASE = 'https://musicbox-sync.stefanovillaggio8.workers.dev';
const PAGES = 'https://stefanovillaggio8-dot.github.io';
const UUID = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;

export function snapshot(payload) {
  const versions = payload?.versions;
  if (!UUID.test(payload?.id ?? '') || !Array.isArray(versions) || versions.length !== 1 ||
      versions[0]?.percentage !== 100 || !UUID.test(versions[0]?.version_id ?? '')) {
    throw new Error('Production deployment is not a single identified version at 100%; refusing to deploy.');
  }
  return { deployment: payload.id, version: versions[0].version_id };
}

export function uploadedVersion(lines) {
  const rows = lines.trim().split('\n').map(line => JSON.parse(line));
  const uploads = rows.filter(r => r.type === 'version-upload');
  if (uploads.length !== 1 || uploads[0].worker_name !== WORKER || !UUID.test(uploads[0].version_id ?? '')) {
    throw new Error('Could not identify the uploaded Worker and version in Wrangler output.');
  }
  return uploads[0].version_id;
}

export async function smoke(fetcher = fetch, { requirePush = false, requireRecap = false, expectedVersion = null, requireSteCron = false } = {}) {
  const options = { redirect: 'error', signal: AbortSignal.timeout(8000), cache: 'no-store' };
  const health = await fetcher(BASE + '/health', options);
  const report = health.ok ? await health.json() : null;
  if (report?.ok !== true || report?.version !== 1) throw new Error('Queue health is not version 1.');
  if (expectedVersion && health.headers.get('x-mb-audit-edge') !== expectedVersion) {
    throw new Error('Public health does not identify the expected active Worker version.');
  }
  if (requireSteCron && (health.headers.get('x-mb-cron-gate') !== 'configured' ||
      health.headers.get('x-mb-ste-licensed-cloud') !== 'enabled')) {
    throw new Error('Existing Ste Cron mode is missing; the candidate is not healthy.');
  }
  if (requirePush && report.push !== true) throw new Error('Configured push is unavailable.');
  if (requireRecap && (report.recapEventsEnabled !== true || report.recapCredentialIsolation !== true)) throw new Error('Recap synchronization or profile credential isolation is not ready.');
  const denied = await fetcher(BASE + '/v1', {
    ...options, signal: AbortSignal.timeout(8000), method: 'POST',
    headers: { origin: PAGES, 'content-type': 'application/json' },
    body: JSON.stringify({ action: 'list', profile: 'Ste' })
  });
  if (denied.status !== 401 || denied.headers.get('access-control-allow-origin') !== PAGES ||
      (await denied.json())?.ok !== false) throw new Error('Queue authentication or CORS check failed.');
}

export async function deploy({ status, preflight = async () => {}, upload, publish, rollback, probe, probeCandidate = probe, record, wait = sleep }) {
  const before = await status();
  await preflight(before);
  // Never claim a bad existing deployment as a verified rollback point.
  await probe(before.version);
  await record({ state: 'preflight-ok', before });
  const candidate = await upload();
  if (!UUID.test(candidate ?? '') || candidate === before.version) throw new Error('No new candidate version identified.');
  await record({ state: 'uploaded', before, candidate });
  const unchanged = await status();
  if (before.deployment !== unchanged.deployment || before.version !== unchanged.version) {
    throw new Error('Production changed during the upload; refusing to overwrite it.');
  }
  try {
    await publish(candidate);
    let after;
    for (let attempt = 0; attempt < 6; attempt++) {
      if (attempt) await wait(5000);
      try {
        const observed = await status();
        if (observed.version === candidate) {
          await probeCandidate(candidate);
          after = observed;
          break;
        }
      } catch { /* edge rollout and status can be briefly unavailable */ }
    }
    if (!after) throw new Error('Candidate did not pass rollout verification.');
    await record({ state: 'verified', before, candidate, after });
  } catch (failure) {
    let current;
    try { current = await status(); } catch { /* unknown means no automatic rollback */ }
    if (current?.version === candidate) {
      try {
        await rollback(before.version);
        let restored;
        for (let attempt = 0; attempt < 6; attempt++) {
          if (attempt) await wait(5000);
          try {
            const observed = await status();
            if (observed.version === before.version) {
              await probe(before.version);
              restored = observed;
              break;
            }
          } catch { /* allow propagation */ }
        }
        if (!restored) throw new Error('Rollback could not be verified.');
        await record({ state: 'rolled-back', before, candidate, restored });
      } catch {
        await record({ state: 'rollback-unverified', before, candidate, current });
      }
    } else {
      await record({ state: 'no-rollback-attempted', before, candidate, current });
    }
    throw failure;
  }
}

async function main() {
  const args = process.argv.slice(2);
  if (args.length === 1 && args[0] === '--probe-only') {
    await smoke();
    console.log('Music Box Worker: live health and protected route verified; no deployment.');
    return;
  }
  if (args.length) throw new Error('Unknown deployment arguments; no deployment attempted.');
  const { CLOUDFLARE_API_TOKEN: token, CLOUDFLARE_ACCOUNT_ID: account, GITHUB_SHA: commit, RUNNER_TEMP: temp } = process.env;
  if (!token || !/^[a-f0-9]{32}$/i.test(account ?? '') || !/^[a-f0-9]{40}$/i.test(commit ?? '') || !temp) {
    throw new Error('Missing CI configuration. Configure the musicbox-sync environment; no deployment attempted.');
  }
  const folder = await mkdtemp(join(tmpdir(), 'mb-worker-'));
  const output = join(folder, 'upload.jsonl');
  const secretsPath = join(folder, 'worker-secrets.json');
  const pushKey = process.env.PUSH_VAPID_PRIVATE_JWK;
  const pushSecrets = pushKey ? {MUSICBOX_PUSH_ENABLED:'true',PUSH_VAPID_PRIVATE_JWK:pushKey,
    PUSH_VAPID_SUBJECT:'https://stefanovillaggio8-dot.github.io/music-box/'} : null;
  const recapConfigured = /^RECAP_EVENTS_V1\s*=\s*"enabled"\s*$/m.test(
    await readFile(new URL('./wrangler.toml', import.meta.url), 'utf8'));
  const recapToken = recapConfigured ? randomBytes(32).toString('hex') : null;
  const journal = join(temp, 'musicbox-sync-deployment.json');
  function wrangler(args, structuredOutput) {
    const env = { ...process.env, CI: 'true', WRANGLER_SEND_METRICS: 'false' };
    delete env.WRANGLER_OUTPUT_FILE_PATH;
    delete env.PUSH_VAPID_PRIVATE_JWK;
    if (structuredOutput) env.WRANGLER_OUTPUT_FILE_PATH = structuredOutput;
    const run = spawnSync('npx', ['--yes', 'wrangler@4.171.0', ...args], { env, encoding: 'utf8', timeout: 90000 });
    if (run.status !== 0) throw new Error('Wrangler command failed: ' + args.slice(0, 2).join(' '));
    return run.stdout;
  }
  async function status() {
    // Official deployment API returns newest deployments first. If a split is
    // live, do not pick a version and risk destroying the operator's rollout.
    const url = 'https://api.cloudflare.com/client/v4/accounts/' + account + '/workers/scripts/' + WORKER + '/deployments';
    const response = await fetch(url, { headers: { authorization: 'Bearer ' + token },
      redirect: 'error', signal: AbortSignal.timeout(10000) });
    if (!response.ok) throw new Error('Could not read the active deployment without changing it.');
    const body = await response.json();
    if (body.success !== true) throw new Error('Cloudflare did not return deployment status.');
    return snapshot(body.result?.deployments?.[0]);
  }
  try {
    if (pushSecrets && !await pushConfig(pushSecrets)) throw new Error('Invalid Web Push configuration; no deployment attempted.');
    await deploy({
      status,
      preflight: async ({ version }) => {
        const url = 'https://api.cloudflare.com/client/v4/accounts/' + account + '/workers/scripts/' + WORKER + '/versions/' + version;
        const response = await fetch(url, { headers: { authorization: 'Bearer ' + token },
          redirect: 'error', signal: AbortSignal.timeout(10000) });
        if (!response.ok) throw new Error('Could not read the active Worker version; no upload attempted.');
        const body = await response.json();
        if (body.success !== true) throw new Error('Cloudflare did not return active Worker version metadata.');
        const toml = await readFile(new URL('./wrangler.toml', import.meta.url), 'utf8');
        assertCronReleaseCompatibility({ version, live: body.result, toml });
      },
      upload: async () => {
        const versionSecrets = {...pushSecrets, ...(recapToken ? {RECAP_PROBE_TOKEN: recapToken,
          RECAP_PROBE_UNTIL: String(Date.now()+15*60000)} : {})};
        const uploadSecrets = Object.keys(versionSecrets).length > 0;
        if(uploadSecrets)await writeFile(secretsPath,JSON.stringify(versionSecrets),{mode:0o600,flag:'wx'});
        wrangler(['versions', 'upload', '--name', WORKER, '--keep-vars', '--strict',
          ...(uploadSecrets ? ['--secrets-file', secretsPath] : []), '--tag', commit.slice(0, 12), '--message', 'Music Box GitHub ' + commit], output);
        return uploadedVersion(await readFile(output, 'utf8'));
      },
      publish: async candidate => wrangler(['versions', 'deploy', candidate + '@100%', '--name', WORKER, '-y']),
      rollback: async prior => wrangler(['rollback', prior, '--name', WORKER, '--message', 'Automatic queue smoke rollback']),
      probe: expectedVersion => smoke(fetch,{expectedVersion,requireSteCron:true}),
      probeCandidate: async expectedVersion => {
        await smoke(fetch,{expectedVersion,requireSteCron:true,requirePush:Boolean(pushSecrets),requireRecap:recapConfigured});
        if(recapToken)await recapProductionSmoke(BASE, PAGES, recapToken);
      },
      record: async data => {
        await writeFile(journal, JSON.stringify({ worker: WORKER, commit, ...data }, null, 2), { mode: 0o600 });
        console.log('Music Box Worker deployment:', data.state);
      }
    });
  } finally { await rm(folder, { recursive: true, force: true }); }
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  main().catch(error => {
    console.error(error.message);
    process.exitCode = 1;
  });
}
