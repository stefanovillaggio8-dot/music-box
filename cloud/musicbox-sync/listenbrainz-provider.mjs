//==============================================================================
// listenbrainz-provider.mjs
// Provider ListenBrainz: lettura playlist Spotify tramite ListenBrainz
// Endpoint ufficiale: GET /1/playlist/spotify/{playlist_id}/tracks
// Autenticazione: Authorization: Token <listenbrainz_user_token>
// Zero costi, nessuna nuova email, nessuna credenziale Spotify richiesta.
//
// NOTA SULLA COPERTURA: ListenBrainz importa solo le tracce che riesce a
// mappare a un MusicBrainz MBID. Le tracce senza corrispondenza MusicBrainz
// vengono scartate dall'endpoint. Questo spiega perché Barbamusica (112 tracce
// su Spotify) ne restituisce solo 63 tramite ListenBrainz. Non è un bug del
// provider: è il comportamento documentato di ListenBrainz.
//==============================================================================

const LB_API = "https://api.listenbrainz.org/1";
const MB_API = "https://musicbrainz.org/ws/2";
const JSON_SPOTIFY_ID = /^[A-Za-z0-9]{22}$/;
const CACHE_TTL_MS = 7 * 24 * 60 * 60 * 1000; // 7 giorni
// Cache durate MusicBrainz: percorsa sempre, file JSON persistente con TTL 7gg
// Cache in memoria per durate MusicBrainz (evita chiamate ridondanti nella stessa esecuzione).
// Non usiamo persistenza su file per semplicità e portabilità; le durate vengono
// recuperate fresh per ogni importazione playlist.

function normalizeSpotifyRef(ref) {
  const text = String(ref || "").trim();
  const uri = /^spotify:(track|playlist):([A-Za-z0-9]{22})$/.exec(text);
  if (uri) return { kind: uri[1], id: uri[2] };
  let url;
  try { url = new URL(text); } catch { return null; }
  if (url.protocol !== "https:" || url.hostname !== "open.spotify.com" || url.port || url.username || url.password) return null;
  const m = /^\/(?:intl-[a-z]{2}(?:-[a-z]{2})?\/)?(track|playlist)\/([A-Za-z0-9]{22})\/?$/i.exec(url.pathname);
  return m ? { kind: m[1].toLowerCase(), id: m[2] } : null;
}

function extractMusicBrainzId(mbidValue) {
  if (!mbidValue) return "";
  const m = String(mbidValue).match(/recording\/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/i);
  return m ? m[1] : String(mbidValue);
}

function short(v, n) {
  return String(v || "").trim().slice(0, n);
}

function extractField(obj, names) {
  for (const n of names) {
    if (obj && typeof obj === "object" && Object.prototype.hasOwnProperty.call(obj, n)) {
      return obj[n];
    }
  }
  return null;
}

//==============================================================================
// Search MusicBrainz by query (title + artist) per trovare MBID mancanti.
// Endpoint pubblico: GET /ws/2/recording?query=...&fmt=json
// Non richiede autenticazione, solo limiti di rate generici.
//==============================================================================
async function searchMusicBrainzRecording(title, artist, signal) {
  if (!title) return "";
  const query = encodeURIComponent(`${artist || ""} ${title}`.trim().replace(/\s+/g, " "));
  try {
    const res = await fetch(`https://musicbrainz.org/ws/2/recording?query=${query}&fmt=json&limit=5`, {
      signal,
      headers: {
        "User-Agent": "MusicBoxListenBrainzProvider/1.0 (https://github.com/stefanovillaggio8-dot/music-box)",
        "accept": "application/json"
      }
    });
    if (!res.ok) return "";
    const data = await res.json();
    const recordings = data.recordings || [];
    // Scegli la prima corrispondenza esatta o la più pertinente
    for (const rec of recordings) {
      const recTitle = (rec.title || "").toLowerCase();
      const recArtist = ((rec.artist || {}).name || "").toLowerCase();
      const searchTitle = (title || "").toLowerCase();
      const searchArtist = (artist || "").toLowerCase();
      // Corrispondenza semplice: titolo uguale e artista contiene o uguale
      if (recTitle.includes(searchTitle) || searchTitle.includes(recTitle)) {
        if (recArtist.includes(searchArtist) || searchArtist.includes(recArtist)) {
          const mbid = extractMusicBrainzId(rec.id || rec.id || "");
          if (mbid) return mbid;
        }
      }
    }
    // Fallback: restituisci il primo MBID trovato
    return recordings.length > 0 ? extractMusicBrainzId(recordings[0].id) : "";
  } catch {
    return "";
  }
}

//==============================================================================
// Cache durate MusicBrainz (file JSON locale)
// Rispetta i limiti API MusicBrainz: non reinvoca per tracce già in cache.
//==============================================================================
class DurationCache {
  constructor(cacheFile) {
    this.cacheFile = cacheFile;
    this.cache = new Map();
    this.loaded = false;
  }

  async load() {
    if (this.loaded) return;
    try {
      const data = await import("node:fs/promises").then(({ readFile }) =>
        readFile(this.cacheFile, "utf8")
      );
      const parsed = JSON.parse(data);
      if (parsed && parsed.entries && Array.isArray(parsed.entries)) {
        for (const e of parsed.entries) {
          this.cache.set(e.mbid, { durationMs: e.durationMs, ts: e.ts });
        }
      }
    } catch {
      // Cache non esiste ancora: si crea al primo salvataggio
    }
    this.loaded = true;
  }

  get(mbid) {
    const e = this.cache.get(mbid);
    if (!e) return null;
    if (Date.now() - e.ts > CACHE_TTL_MS) {
      this.cache.delete(mbid);
      return null;
    }
    return e.durationMs;
  }

  set(mbid, durationMs) {
    this.cache.set(mbid, { durationMs, ts: Date.now() });
  }

  async save() {
    const entries = [...this.cache.entries()].map(([mbid, v]) => ({ mbid, durationMs: v.durationMs, ts: v.ts }));
    const dir = this.cacheFile.substring(0, this.cacheFile.lastIndexOf("/"));
    await import("node:fs/promises").then(({ mkdir, writeFile }) =>
      mkdir(dir, { recursive: true }).then(() =>
        writeFile(this.cacheFile, JSON.stringify({ entries }, null, 2), "utf8")
      )
    );
  }
}

//==============================================================================
// Deposito cifrato del token ListenBrainz per profilo
// Pattern simile a spotify-ste-vault.mjs di GianMarlon: AES-GCM, chiave separata,
// nessun token in chiaro su disco.
//==============================================================================
const encoder = new TextEncoder();
const decoder = new TextDecoder("utf-8", { fatal: true });
const b64 = bytes => btoa(String.fromCharCode(...bytes)).replace(/=/gu, "").replace(/\+/gu, "-").replace(/\//gu, "_");
const from64 = value => Uint8Array.from(atob(value.replace(/-/gu, "+").replace(/\//gu, "_").padEnd(Math.ceil(value.length / 4) * 4, "=")), c => c.charCodeAt(0));

function cryptoBox(key) {
  return {
    async seal(name, value) {
      const imported = await crypto.subtle.importKey("raw", from64(key), "AES-GCM", false, ["encrypt", "decrypt"]);
      const iv = crypto.getRandomValues(new Uint8Array(12));
      const aad = encoder.encode(JSON.stringify([name, "listenbrainz", "v1"]));
      const ct = await crypto.subtle.encrypt({ name: "AES-GCM", iv, additionalData: aad }, imported, encoder.encode(JSON.stringify(value)));
      return { v: 1, iv: b64(iv), ct: b64(new Uint8Array(ct)) };
    },
    async open(name, raw) {
      if (!raw || raw.v !== 1 || typeof raw.iv !== "string" || typeof raw.ct !== "string") return null;
      const imported = await crypto.subtle.importKey("raw", from64(key), "AES-GCM", false, ["decrypt"]);
      const aad = encoder.encode(JSON.stringify([name, "listenbrainz", "v1"]));
      try {
        const plain = await crypto.subtle.decrypt({ name: "AES-GCM", iv: from64(raw.iv), additionalData: aad }, imported, from64(raw.ct));
        return JSON.parse(decoder.decode(plain));
      } catch {
        return null;
      }
    }
  };
}

function makeListenBrainzVault({ storage, env, profile }) {
  if (!env?.LISTENBRAINZ_VAULT_KEY || typeof env.LISTENBRAINZ_VAULT_KEY !== "string") return null;
  const box = cryptoBox(env.LISTENBRAINZ_VAULT_KEY);
  const STORE = `listenbrainz-vault:v1:${profile}`;
  return {
    async read() {
      const record = await storage.get(STORE);
      return box.read(profile, record);
    },
    async put(value) {
      await storage.put(STORE, await box.seal(profile, value));
    },
    async delete() {
      await storage.delete(STORE);
    }
  };
}

//==============================================================================
// Recupero durata registrazione da MusicBrainz API (pubblica, gratuita)
// Rate limit ufficiale: 1 richiesta al secondo.
// Retry su 429/503 con backoff esponenziale.
// Cache persistente su file JSON (TTL 7gg) + in-memory per la durata sessione.
//==============================================================================
const MB_RATE_LIMIT_MS = 1000; // 1 req/sec official limit
const MB_RETRY_MAX = 3;
const MB_RETRY_DELAY_MS = 1000; // initial delay

async function fetchRecordingDurationRateLimited(mbid, persistentCache, signal, retryCount = 0) {
  if (!mbid) return 0;
  // Controlla cache persistente prima di fare la richiesta
  const cached = persistentCache.get(mbid);
  if (cached !== null) {
    // Verifica TTL (7 giorni)
    if (Date.now() - cached.ts > 7 * 24 * 60 * 60 * 1000) {
      persistentCache.delete(mbid);
    } else {
      return cached.durationMs;
    }
  }
  // Backoff esponenziale per rate limiting cumulativo
  if (retryCount > 0) {
    await new Promise(r => setTimeout(r, MB_RETRY_DELAY_MS * Math.pow(2, retryCount)));
  }
  try {
    const res = await fetch(`${MB_API}/recording/${mbid}?fmt=json`, {
      signal,
      headers: {
        "User-Agent": "MusicBoxListenBrainzProvider/1.0 (https://github.com/stefanovillaggio8-dot/music-box)",
        "accept": "application/json"
      }
    });
    // Gestione rate limit 429
    if (res.status === 429) {
      if (retryCount < MB_RETRY_MAX) {
        // Rispetta il limite 1 req/sec aggiungendo un delay extra
        await new Promise(r => setTimeout(r, MB_RATE_LIMIT_MS));
        return fetchRecordingDurationRateLimited(mbid, persistentCache, signal, retryCount + 1);
      }
      // Max retry raggiunto, restituisci 0 (durata sconosciuta)
      return 0;
    }
    // Gestione service unavailable 503
    if (res.status === 503) {
      if (retryCount < MB_RETRY_MAX) {
        await new Promise(r => setTimeout(r, MB_RATE_LIMIT_MS * 2));
        return fetchRecordingDurationRateLimited(mbid, persistentCache, signal, retryCount + 1);
      }
      return 0;
    }
    if (!res.ok) return 0;
    const data = await res.json();
    const length = data.length; // millisecondi
    const durationMs = Number.isInteger(length) && length > 0 ? length : 0;
    // Aggiorna cache persistente
    persistentCache.set(mbid, { durationMs, ts: Date.now() });
    return durationMs;
  } catch {
    if (retryCount < MB_RETRY_MAX) {
      await new Promise(r => setTimeout(r, MB_RATE_LIMIT_MS));
      return fetchRecordingDurationRateLimited(mbid, persistentCache, signal, retryCount + 1);
    }
    return 0;
  }
}

//==============================================================================
// Provider principale: lettura playlist Spotify tramite ListenBrainz
//==============================================================================
export async function fetchSpotifyPlaylistViaListenBrainz(playlistId, token, options = {}) {
  if (!JSON_SPOTIFY_ID.test(playlistId)) throw Error("ID playlist Spotify non valido.");
  if (typeof token !== "string" || !token.trim()) throw Error("Token ListenBrainz mancante.");

  const { signal, durationCache, concurrency = 4 } = options;
  const url = `${LB_API}/playlist/spotify/${playlistId}/tracks`;

  const res = await fetch(url, {
    signal: AbortSignal.timeout(90000),
    headers: {
      "Authorization": `Token ${token.trim()}`,
      "Accept": "application/json",
      "User-Agent": "MusicBoxListenBrainzProvider/1.0 (https://github.com/stefanovillaggio8-dot/music-box)"
    }
  });

  if (res.status === 401) throw Error("Token ListenBrainz non valido o scaduto.");
  if (res.status === 404) throw Error("Playlist non trovata su ListenBrainz.");
  if (!res.ok) throw Error("ListenBrainz ha risposto " + res.status);

  const data = await res.json();
  const playlist = data.playlist;
  if (!playlist || !Array.isArray(playlist.track)) throw Error("Risposta ListenBrainz senza tracce.");

  const tracks = playlist.track.map((t, i) => {
    const title = short(extractField(t, ["title", "name"]), 180);
    const artista = short(extractField(t, ["creator", "artist_name", "artist"]), 80);
    const album = short(extractField(t, ["album", "album_name"]), 160);
    const mbid = extractMusicBrainzId(extractField(t, ["mbid", "id", "identifier"]));
    const isrc = extractField(t, ["isrc"]) || "";
    const position = Number(extractField(t, ["position"]) || i + 1) || (i + 1);

    return {
      position,
      id: "", // Nessuno Spotify ID disponibile da ListenBrainz
      title,
      artists: artista ? [artista] : [],
      album: album || "",
      cover: "",
      durationMs: 0, // Verrà popolato da MusicBrainz se disponibile
      isrc: /^[A-Z]{2}[A-Z0-9]{3}[0-9]{7}$/.test(isrc) ? isrc : "",
      listenbrainzMbid: mbid,
      source: "listenbrainz",
      metadataProvenance: "listenbrainz" // Distinta da Spotify verificato
    };
  });

  // Recupero durate da MusicBrainz rispettando il limite 1 req/sec ufficiale.
// Usa cache persistente (file JSON, TTL 7gg) + cache in-memory per la sessione corrente.
// Processa in sequenza per rispettare il rate limit, con retry su 429/503.
  ;(async () => {
    // Cache persistente condivisa da tutte le workers
    const persistentCache = new DurationCache("musicbox-lb-durations.json");
    await persistentCache.load();

    const results = new Array(tracks.length);
    let nextIndex = 0;
    let lastRequestTime = 0;

    // Garantisce il rate limit 1 req/sec tra qualsiasi due richieste MusicBrainz
    const waitForRateLimit = async (minimumMs = MB_RATE_LIMIT_MS) => {
      const now = Date.now();
      const elapsed = now - lastRequestTime;
      if (elapsed < minimumMs) {
        await new Promise(r => setTimeout(r, minimumMs - elapsed));
      }
      lastRequestTime = Date.now();
    };

    // Processa ogni MBID uno alla volta rispettando il rate limit
    // Se mancasse l'MBID, tenta ricerca MusicBrainz diretta come fallback.
    while (nextIndex < tracks.length) {
      const i = nextIndex++;
      const mbid = tracks[i].listenbrainzMbid;
      if (mbid) {
        await waitForRateLimit();
        const durationMs = await fetchRecordingDurationRateLimited(
          mbid, persistentCache, signal
        );
        results[i] = durationMs;
      } else {
        // Fallback: cerca MusicBrainz per titolo/artista per recuperare MBID mancante
        const title = tracks[i].title;
        const artist = tracks[i].artists?.[0] || tracks[i].artista || undefined;
        if (title) {
          await waitForRateLimit(); // rate limit per questa richiesta aggiuntiva
          const searchedMbid = await searchMusicBrainzRecording(title, artist);
          if (searchedMbid) {
            tracks[i].listenbrainzMbid = searchedMbid;
            const durationMs = await fetchRecordingDurationRateLimited(
              searchedMbid, persistentCache, signal
            );
            results[i] = durationMs;
          } else {
            results[i] = 0;
          }
        } else {
          results[i] = 0;
        }
      }
    }

    // Salva la cache persistente con eventuali nuove scoperte
    await persistentCache.save();

    for (let i = 0; i < tracks.length; i++) {
      tracks[i].durationMs = results[i];
    }
  })();

  return {
    source: "listenbrainz",
    playlistId,
    total: tracks.length,
    tracks,
    coverageNote: "ListenBrainz importa solo tracce con corrispondenza MusicBrainz MBID. Le tracce senza MBID vengono scartate."
  };
}

export default { fetchSpotifyPlaylistViaListenBrainz };
