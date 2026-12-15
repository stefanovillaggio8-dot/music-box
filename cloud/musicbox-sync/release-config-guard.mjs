// Fail before uploading anything if this repository would change the Cron
// already running on the active production version. Only inspect known
// non-secret configuration switches; never read, log, or copy secrets.
const CRON = ['LICENSED_CLOUD_CRON_GATE_V1', 'LICENSED_CLOUD_CRON_LAUNCHER_V1', 'LICENSED_CLOUD_OIDC_SCHEDULE_V1', 'LICENSED_CLOUD_STE_RELEASE_V1', 'LICENSED_CLOUD_EXACT_PILOT_V1', 'LICENSED_CLOUD_EXACT_RECOVERY_V1', 'LICENSED_CLOUD_EXACT_PUBLICATION_RECOVERY_V1'];
const UNAVAILABLE = ['PLAYLIST_METADATA_V1','SPOTIFY_PKCE_METADATA_V1','SPOTIFY_STE_VAULT_V1','SPOTIFY_STE_ENROLLMENT_V1','VERIFIED_WINDOWS_SPOTIFY_V1'];
const WAKE_OFF = new Map([['WINDOWS_WAKE_HINTS_V1','disabled'], ['WINDOWS_WAKE_DURABLE_V3','disabled'], ['WINDOWS_WAKE_IDLE_CHECK_V3','disabled'], ['WINDOWS_WAKE_DEMAND_V1','disabled'], ['WINDOWS_WAKE_RUNNERS','']]);
const VALUES = new Set(['disabled', 'enabled']);

export function assertCronReleaseCompatibility({ version, live, toml }) {
  if (typeof version !== 'string' || !version || live?.id !== version || !Array.isArray(live.resources?.bindings)) {
    throw new Error('Production version metadata unavailable; Cron compatibility cannot be verified.');
  }
  if (typeof toml !== 'string') throw new Error('Missing production Cron manifest.');
  const declared = new Map([...CRON,...UNAVAILABLE,...WAKE_OFF.keys()].map(name => [name, []]));
  let inVars = false, varsSections = 0;
  for (const raw of toml.split(/\r?\n/)) {
    const line = raw.trim();
    if (line.startsWith('[')) {
      inVars = /^\[vars\]\s*(?:#.*)?$/.test(line);
      if (inVars) varsSections++;
    }
    if (!inVars) continue;
    const match = /^([A-Z0-9_]+)\s*=\s*(.*?)\s*$/.exec(line);
    if (!match || !declared.has(match[1])) continue;
    const literal = /^"(enabled|disabled|)"(?:\s*#.*)?$/.exec(match[2]);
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
  for (const [name, expected] of WAKE_OFF) {
    const current=live.resources.bindings.filter(binding=>binding?.name===name);
    const candidates=declared.get(name);
    if(candidates.length!==1||candidates[0]!==expected||current.length>1||
       (current.length===1&&(current[0].type!=='plain_text'||current[0].text!==expected)))
      throw new Error('Production wake setting '+name+' not in compatibility state; no upload attempted.');
  }
  for(const name of UNAVAILABLE){
    const liveSettings=live.resources.bindings.filter(binding=>binding?.name===name);
    const candidates=declared.get(name);
    if(candidates.length!==1||candidates[0]!=='disabled'||liveSettings.length>1||
       (liveSettings.length===1&&(liveSettings[0].type!=='plain_text'||liveSettings[0].text!=='disabled')))
      throw new Error('Unsupported Spotify route '+name+' changed; no upload attempted.');
  }
}
