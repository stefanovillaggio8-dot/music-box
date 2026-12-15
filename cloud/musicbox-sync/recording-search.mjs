// Automatic recording search system for Music Box Sync
// Partendo da titolo, artista, durata ed eventuale ISRC:
// - Cerca registrazioni mancanti nelle librerie esistenti (isolamento per profilo)
// - Trova fonti audio autorizzate (Commons, YouTube identificazione, altre fonti)
// - Distingue versioni: originale, remix, live, cover, remaster
// - Verifica qualità audio tramite FFprobe/FFmpeg, non solo metadati dichiarati
// - Prepara integrazione con convertitore esistente (runner.mjs)
// - Gestisce automaticamente errori, tentativi alternativi, cache e ripresa
//
// Zero costi, nessuna regressione. Non tocca vault, Worker produzione, Cron,
// servizio Windows installato.

import { discoverSources, commonsRecordingContradicts } from "./discovery.mjs";
import { spawn } from "node:child_process";
import { mkdir, readFile, writeFile, stat, unlink } from "node:fs/promises";
import path from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { createHash } from "node:crypto";

// ── Version type classification ──────────────────────────────────────
const VERSION_MARKERS = [
  { type: 'remix',   regex: /\b(remix|remix edit|club mix|extended remix|dub remix|vip mix)\b/iu },
  { type: 'live',    regex: /\b(live|in concerto|en vivo|ao vivo|in concert|live version|live recording|live at)\b/iu },
  { type: 'cover',   regex: /\b(cover|cover version|tribute|cover by|cover of)\b/iu },
  { type: 'remaster',regex: /\b(remaster\w*|remastered|remastering|remastered version)\b/iu },
  { type: 'original',regex: /\b(original|original mix|original version|album version|radio edit|single version)\b/iu },
];

export function classifyVersion(title, sourceTitle) {
  const text = `${safeString(title)} ${safeString(sourceTitle)}`.toLowerCase();
  for (const { type, regex } of VERSION_MARKERS) {
    if (regex.test(text)) return type;
  }
  return 'unknown';
}

// ── Duration verification ────────────────────────────────────────────
export function verifyDuration(expectedMs, foundMs) {
  if (!Number.isFinite(expectedMs) || !Number.isFinite(foundMs)) return false;
  if (expectedMs < 1000 || foundMs < 1000) return false;
  const gap = Math.abs(foundMs - expectedMs);
  const allowed = Math.min(3500, Math.max(500, expectedMs * 0.075));
  return gap <= allowed;
}

// ── Audio quality verification via FFprobe ───────────────────────────
// Verifica la qualità audio effettiva di un file locale usando FFprobe.
// Restituisce oggetto con codec, bitrate, sampleRate, channels, duration, verified.

export async function verifyAudioQualityLocal(filePath, ffmpegPath = "ffmpeg") {
  const result = {
    codec: null,
    bitrate: null,
    sampleRate: null,
    channels: null,
    durationMs: null,
    verified: false,
    issues: []
  };

  try {
    const { stdout } = await promisifyExec(
      ffmpegPath,
      ["-v", "error", "-select_streams", "a:0", "-show_entries",
       "stream=codec_name,sample_rate,channels,bit_rate:format=duration",
       "-of", "json", filePath],
      { timeout: 30000 }
    );
    const data = JSON.parse(stdout);
    const stream = data.streams?.[0];
    const format = data.format;

    if (stream) {
      result.codec = stream.codec_name || null;
      result.sampleRate = Number(stream.sample_rate) || null;
      result.channels = Number(stream.channels) || null;
      result.bitrate = Number(stream.bit_rate) || null;
    }
    if (format && Number.isFinite(Number(format.duration))) {
      result.durationMs = Math.round(Number(format.duration) * 1000);
    }

    // Qualità minima accettabile: codec audio noto, durata > 1s
    if (result.codec && result.durationMs && result.durationMs >= 1000) {
      result.verified = true;
    } else {
      result.issues.push(result.codec ? 'short-duration' : 'unknown-codec');
    }
  } catch (error) {
    result.issues.push('ffprobe-error: ' + String(error.message || error));
  }

  return result;
}

// ── Helper: promisified execFile ─────────────────────────────────────
const { promisify } = await import("node:util");
const { execFile } = await import("node:child_process");
const promisifyExec = promisify(execFile);

// ── Helper functions ─────────────────────────────────────────────────
function safeString(s) { return typeof s === 'string' ? s : ''; }

function normalizeTitle(t) {
  return safeString(t)
    .toLowerCase()
    .replace(/[\[\]\(\)\{\}]/g, ' ')
    .replace(/feat\.?|featuring|ft\.?/g, ' ')
    .replace(/[^\p{L}\p{N}\s]/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function normalizeArtist(a) {
  return safeString(a)
    .toLowerCase()
    .replace(/feat\.?|featuring|ft\.?|x|&|and|e/g, ' ')
    .replace(/[^\p{L}\p{N}\s]/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function normalizeIsrc(isrc) {
  return safeString(isrc).toUpperCase().replace(/[^A-Z0-9]/g, '');
}

function titlesApproximatelyEqual(t1, t2) {
  if (!t1 || !t2) return false;
  const words1 = new Set(t1.split(' ').filter(Boolean));
  const words2 = new Set(t2.split(' ').filter(Boolean));
  if (words1.size === 0 || words2.size === 0) return false;
  const overlap = [...words1].filter(w => words2.has(w)).length;
  return overlap / Math.max(words1.size, words2.size) >= 0.8;
}

function artistsApproximatelyEqual(a1, a2) {
  if (!a1 || !a2) return false;
  const words1 = new Set(a1.split(' ').filter(Boolean));
  const words2 = new Set(a2.split(' ').filter(Boolean));
  if (words1.size === 0 || words2.size === 0) return false;
  const overlap = [...words1].filter(w => words2.has(w)).length;
  return overlap / Math.max(words1.size, words2.size) >= 0.7;
}

// ── Recording match verification ─────────────────────────────────────
export function verifyRecordingMatch(track, candidate) {
  const expectedTitle = normalizeTitle(track.title);
  const foundTitle = normalizeTitle(candidate.title || '');
  const expectedArtists = (track.artists || []).map(a => normalizeArtist(a));
  const foundArtists = normalizeArtist(candidate.artist || '');

  let titleMatch = expectedTitle === foundTitle || titlesApproximatelyEqual(expectedTitle, foundTitle);
  let artistMatch = expectedArtists.some(a => foundArtists.includes(a) || artistsApproximatelyEqual(a, foundArtists));

  let isrcMatch = 'unknown';
  if (track.isrc && candidate.isrc) {
    isrcMatch = normalizeIsrc(track.isrc) === normalizeIsrc(candidate.isrc) ? 'exact' : 'conflict';
    if (isrcMatch === 'exact') {
      titleMatch = true;
      artistMatch = true;
    }
  }

  return {
    titleMatch,
    artistMatch,
    isrcMatch,
    overall: titleMatch && artistMatch && isrcMatch !== 'conflict',
    details: {
      expectedTitle,
      foundTitle,
      expectedArtists,
      foundArtists,
      expectedIsrc: normalizeIsrc(track.isrc) || null,
      foundIsrc: normalizeIsrc(candidate.isrc) || null
    }
  };
}

// ── Persistent cache per profilo ─────────────────────────────────────
// I risultati di ricerca vengono salvati per profilo per permettere la
// ripresa dopo interruzioni e evitare ricerche duplicate.

const CACHE_DIR_NAME = "recording-search-cache";

export function getCacheDir(jobsDir, profile) {
  return path.join(jobsDir, CACHE_DIR_NAME, profile);
}

function cacheKey(track) {
  const hashInput = `${track.title}|${track.artists.join(",")}|${track.durationMs || 0}|${track.isrc || ""}`;
  return createHash("sha256").update(hashInput).digest("hex").substring(0, 16);
}

export async function readSearchCache(cacheDir, track) {
  try {
    const key = cacheKey(track);
    const file = path.join(cacheDir, `${key}.json`);
    const data = await readFile(file, "utf8");
    return JSON.parse(data);
  } catch { return null; }
}

export async function writeSearchCache(cacheDir, track, result) {
  try {
    await mkdir(cacheDir, { recursive: true });
    const key = cacheKey(track);
    const file = path.join(cacheDir, `${key}.json`);
    const payload = { ...result, cachedAt: new Date().toISOString() };
    await writeFile(file, JSON.stringify(payload, null, 2), { flush: true });
  } catch { /* cache write non è critica */ }
}

// ── Enhanced discovery with multiple providers ───────────────────────
// Usa discoverSources esistente (Commons + Incompetech) e aggiunge
// YouTube per l'identificazione (non per il download diretto).
// Le fonti autorizzate per il convertitore passano solo attraverso
// canali con licenza verificata (Commons CC-BY/CC0, Incompetech).

async function searchWithRetry(providerFn, track, options, maxRetries = 3) {
  let lastError = null;
  for (let attempt = 0; attempt < maxRetries; attempt++) {
    try {
      return await providerFn(track, options);
    } catch (error) {
      lastError = error;
      const msg = String(error.message || error);
      if (msg.includes('429') || msg.includes('503') || msg.includes('rate-limited')) {
        await sleep(1000 * (attempt + 1)); // exponential backoff
        continue;
      }
      break; // errore non recuperabile
    }
  }
  throw lastError;
}

// ── Main search entry point ──────────────────────────────────────────
export async function searchRecording(track, options = {}) {
  const result = {
    found: false,
    source: null,
    version: 'unknown',
    quality: null,
    match: null,
    error: null,
    providers: {},
    fromCache: false,
    retryCount: 0
  };

  if (!track || !track.title || !track.artists || !Array.isArray(track.artists) || track.artists.length === 0) {
    result.error = 'missing-track-data';
    return result;
  }

  const normalizedTrack = {
    title: safeString(track.title),
    artists: track.artists.filter(a => typeof a === 'string' && a.trim().length > 0),
    durationMs: typeof track.durationMs === 'number' ? track.durationMs : 0,
    album: safeString(track.album || ''),
    isrc: safeString(track.isrc || ''),
    origin: track.origin || 'manual',
    listenbrainzMbid: safeString(track.listenbrainzMbid || ''),
    spotifyId: safeString(track.id || '')
  };

  if (normalizedTrack.artists.length === 0) {
    result.error = 'no-artists';
    return result;
  }

  // 1. Controlla cache persistente (ripresa dopo interruzione)
  const cacheDir = options.cacheDir || path.join(options.jobsDir || '', CACHE_DIR_NAME, normalizedTrack.origin || 'manual');
  if (options.useCache !== false) {
    const cached = await readSearchCache(cacheDir, normalizedTrack);
    if (cached && cached.found && cached.source) {
      result.found = true;
      result.source = cached.source;
      result.version = cached.version || 'unknown';
      result.quality = cached.quality || null;
      result.match = cached.match || null;
      result.fromCache = true;
      result.providers = cached.providers || {};
      return result;
    }
  }

  try {
    // 2. Chiama discoverSources esistente (Commons + Incompetech + YouTube hint)
    const discoveryOptions = {
      includeVideoHints: options.includeVideoHints !== false,
      youtubeKey: options.youtubeKey || undefined,
      reviewVideoOnly: options.reviewVideoOnly !== false,
      videoFallback: options.videoFallback !== false,
      includeOfficialCatalog: options.includeOfficialCatalog !== false,
      signal: options.signal,
      fetchImpl: options.fetchImpl
    };

    let lookup;
    try {
      lookup = await searchWithRetry(() => discoverSources(normalizedTrack, discoveryOptions), normalizedTrack, discoveryOptions);
    } catch (error) {
      const msg = String(error.message || error);
      if (msg.includes('429') || msg.includes('503') || msg.includes('rate-limited')) {
        result.error = 'provider-limited';
      } else {
        result.error = 'discovery-error: ' + msg;
      }
      await writeSearchCache(cacheDir, normalizedTrack, result);
      return result;
    }

    result.providers.commons = lookup.commons;
    result.providers.youtube = lookup.youtube;
    result.providers.catalogue = lookup.catalogue;

    // 3. Determina la fonte autorizzata migliore
    const authorized = lookup.authorized;
    if (authorized && authorized.url) {
      result.source = authorized;
      result.found = true;
      result.version = classifyVersion(normalizedTrack.title, authorized.title || '');
      result.match = verifyRecordingMatch(normalizedTrack, authorized);

      // 4. Verifica qualità tramite metadati dichiarati
      result.quality = verifyQuality(authorized);

      // 5. Verifica durata
      if (normalizedTrack.durationMs > 0 && authorized.durationMs) {
        if (!verifyDuration(normalizedTrack.durationMs, authorized.durationMs)) {
          result.quality.issues.push('duration-mismatch');
          result.found = false;
          result.error = 'duration-mismatch';
        }
      }

      // 6. Se FFmpeg/FFprobe disponibile e percorso file noto, verifica qualità effettiva
      if (result.found && options.ffmpegPath) {
        try {
          // Nota: authorized.url è un URL Commons, non un file locale.
          // La verifica FFprobe avviene dopo il download nel runner.
          // Qui annotiamo che la verifica locale sarà fatta nel convertitore.
          result.quality.ffprobePending = true;
        } catch { /* non critica */ }
      }
    } else {
      result.error = lookup.status === 'ambiguous' ? 'ambiguous-sources' : 'no-authorized-source';
    }

    // 7. Salva in cache (anche i negativi per evitare ricerche ripetute)
    await writeSearchCache(cacheDir, normalizedTrack, result);
  } catch (error) {
    const msg = String(error.message || error);
    if (msg.includes('429') || msg.includes('503') || msg.includes('rate-limited')) {
      result.error = 'provider-limited';
    } else if (msg.includes('network') || msg.includes('fetch') || msg.includes('timeout')) {
      result.error = 'network-error';
    } else {
      result.error = 'discovery-error: ' + msg;
    }
    await writeSearchCache(cacheDir, normalizedTrack, result);
  }

  return result;
}

// ── Quality verification (declared metadata) ─────────────────────────
export function verifyQuality(source) {
  const quality = {
    bitrate: null,
    sampleRate: null,
    channels: null,
    durationMs: null,
    verified: false,
    issues: [],
    ffprobePending: false
  };

  if (!source) {
    quality.issues.push('missing-source');
    return quality;
  }

  quality.durationMs = source.durationMs || null;

  if (quality.durationMs && (quality.durationMs < 1000 || quality.durationMs > 3600000)) {
    quality.issues.push('invalid-duration');
  }

  if (source.license && typeof source.license === 'string' && source.license.length > 0) {
    quality.issues.push('has-license');
  } else {
    quality.issues.push('missing-license');
  }

  if (source.authorized === true || (source.status === 'ready' && source.authorized)) {
    quality.issues.push('authorized-source');
  } else {
    quality.issues.push('not-authorized');
  }

  quality.verified = !quality.issues.some(i =>
    i === 'invalid-duration' || i === 'missing-license' || i === 'not-authorized'
  );

  return quality;
}

// ── Batch search ─────────────────────────────────────────────────────
export async function searchRecordingsBatch(tracks, options = {}) {
  const results = [];
  const concurrency = Math.max(1, options.concurrency || 1);

  for (let i = 0; i < tracks.length; i += concurrency) {
    const batch = tracks.slice(i, i + concurrency);
    const batchResults = await Promise.all(
      batch.map(track => searchRecording(track, options))
    );
    results.push(...batchResults);

    if (i + concurrency < tracks.length) {
      await sleep(1000); // rate limit: 1 req/sec
    }
  }

  return results;
}

// ── Integration adapter for runner.mjs ───────────────────────────────
export function adaptToRunnerFormat(searchResult) {
  if (!searchResult.found || !searchResult.source) {
    return {
      status: searchResult.error || 'no-authorized-source',
      authorized: null,
      videoHint: false,
      catalogueHint: false,
      version: searchResult.version || 'unknown',
      match: searchResult.match || null,
      quality: searchResult.quality || null
    };
  }

  const source = searchResult.source;
  return {
    status: 'ready',
    authorized: source,
    videoHint: searchResult.providers.youtube?.status === 'matched' || false,
    catalogueHint: searchResult.providers.catalogue?.status === 'candidate' || false,
    version: searchResult.version || 'unknown',
    match: searchResult.match || null,
    quality: searchResult.quality || null
  };
}

export { VERSION_MARKERS };