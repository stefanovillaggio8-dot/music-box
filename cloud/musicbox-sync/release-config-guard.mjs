// Fail before uploading anything if this repository would change the Cron
// already running on the active production version. Only inspect known
// non-secret configuration switches; never read, log, or copy secrets.
const CRON = ['LICENSED_CLOUD_CRON_GATE_V1', 'LICENSED_CLOUD_CRON_LAUNCHER_V1', 'LICENSED_CLOUD_OIDC_SCHEDULE_V1', 'LICENSED_CLOUD_STE_RELEASE_V1', 'LICENSED_CLOUD_EXACT_PILOT_V1', 'LICENSED_CLOUD_EXACT_RECOVERY_V1', 'LICENSED_CLOUD_EXACT_PUBLICATION_RECOVERY_V1'];
const UNAVAILABLE = ['PLAYLIST_METADATA_V1','SPOTIFY_PKCE_METADATA_V1','SPOTIFY_STE_VAULT_V1','SPOTIFY_STE_ENROLLMENT_V1','VERIFIED_WINDOWS_SPOTIFY_V1'];
const IDLE = 'LICENSED_CLOUD_IDLE_CRON_FAST_V1';
const VALUES = new Set(['disabled', 'enabled']);

export function assertCronReleaseCompatibility({ version, live, toml }) {
  if (typeof version !== 'string' || !version || live?.id !== version || !Array.isArray(live.resources?.bindings)) {
    throw new Error('Production version metadata unavailable; Cron compatibility cannot be verified.');
  }
  if (typeof toml !== 'string') throw new Error('Missing production Cron manifest.');
  const declared = new Map([...CRON,...UNAVAILABLE,IDLE].map(name => [name, []]));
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
  const idleSettings=live.resources.bindings.filter(binding=>binding?.name===IDLE);
  const idleDeclared=declared.get(IDLE);
  if(idleDeclared.length!==1||idleDeclared[0]!=='disabled'||idleSettings.length>1||
     (idleSettings.length===1&&(idleSettings[0].type!=='plain_text'||idleSettings[0].text!=='disabled')))
    throw new Error('Production idle optimization '+IDLE+' must stay off; no upload attempted.');
  for(const name of UNAVAILABLE){
    const liveSettings=live.resources.bindings.filter(binding=>binding?.name===name);
    const candidates=declared.get(name);
    if(candidates.length!==1||candidates[0]!=='disabled'||liveSettings.length>1||
       (liveSettings.length===1&&(liveSettings[0].type!=='plain_text'||liveSettings[0].text!=='disabled')))
      throw new Error('Unsupported Spotify route '+name+' changed; no upload attempted.');
  }
}
