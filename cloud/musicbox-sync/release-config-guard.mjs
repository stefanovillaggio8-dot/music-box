// Fail before uploading anything if this repository would change the Cron
// already running on the active production version. Only inspect the two
// public configuration values we own; never read, log, or copy secrets.
const CRON = ['LICENSED_CLOUD_CRON_GATE_V1', 'LICENSED_CLOUD_CRON_LAUNCHER_V1'];
const VALUES = new Set(['disabled', 'enabled']);

export function assertCronReleaseCompatibility({ version, live, toml }) {
  if (typeof version !== 'string' || !version || live?.id !== version || !Array.isArray(live.resources?.bindings)) {
    throw new Error('Production version metadata unavailable; Cron compatibility cannot be verified.');
  }
  if (typeof toml !== 'string') throw new Error('Missing production Cron manifest.');
  const declared = new Map(CRON.map(name => [name, []]));
  let inVars = false, varsSections = 0;
  for (const raw of toml.split(/\r?\n/)) {
    const line = raw.trim();
    if (line.startsWith('[')) {
      inVars = /^\[vars\]\s*(?:#.*)?$/.test(line);
      if (inVars) varsSections++;
    }
    if (!inVars) continue;
    const match = /^(LICENSED_CLOUD_CRON_(?:GATE|LAUNCHER)_V1)\s*=\s*(.*?)\s*$/.exec(line);
    if (!match) continue;
    const literal = /^"(enabled|disabled)"(?:\s*#.*)?$/.exec(match[2]);
    declared.get(match[1]).push(literal?.[1] ?? null);
  }
  if (varsSections !== 1) throw new Error('Production Cron manifest must have exactly one [vars] section.');
  for (const name of CRON) {
    const bindings = live.resources.bindings.filter(binding => binding?.name === name);
    const candidates = declared.get(name);
    if (bindings.length !== 1 || bindings[0].type !== 'plain_text' || !VALUES.has(bindings[0].text) ||
        candidates.length !== 1 || !VALUES.has(candidates[0]) || bindings[0].text !== candidates[0]) {
      throw new Error('Cron configuration ' + name + ' differs from the active version or cannot be verified; no upload attempted.');
    }
  }
}
