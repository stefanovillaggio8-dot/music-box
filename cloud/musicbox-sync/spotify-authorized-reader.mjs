// Official Spotify Web API; does not implement login, storage or audio import.
// Sources: Spotify's Get Playlist / Get Playlist Items and Refresh Tokens docs.
// Bind this factory to one verified Music Box profile. The authenticated caller
// must pass that same profile on every request; do not install it as a global
// Worker binding until the trusted job dispatcher propagates the verified profile.
const API = "https://api.spotify.com";
const SOURCE = "spotify-web-api-pkce";
const PAGE_SIZE = 100;
const MAX_TOTAL = 2200; // Existing Music Box candidate manifest's supported size.
const ITEMS = "track,episode";
const HEAD_FIELDS = "id,type,owner(id),name,snapshot_id,items(total),tracks(total),images(url)";
const ID = /^[A-Za-z0-9]{22}$/u;
const SCOPE = "playlist-read-private";

function fail(code, retryAfter) {
  const err = Object.assign(new Error(code), { code });
  if (retryAfter !== undefined) err.retryAfter = retryAfter;
  return err;
}
const isText = (value, max) => typeof value === "string" && value.trim().length > 0 &&
  value.length <= max && !/[\u0000-\u001f\u007f]/u.test(value);
const canonical = id => "https://open.spotify.com/playlist/" + id;
const artwork = images => Array.isArray(images)
  ? images.map(i => i?.url).find(url => typeof url === "string" && url.length <= 320 &&
    /^https:\/\/i\.scdn\.co\/image\/[a-zA-Z0-9]+$/u.test(url)) ?? ""
  : "";

function checkGrant(value, profile, expected) {
  if (!value || value.profile !== profile || !isText(value.subject, 160) ||
      !isText(value.grantId, 160) || typeof value.accessToken !== "string" ||
      !/^[A-Za-z0-9._~+/=-]{1,4096}$/u.test(value.accessToken) ||
      !Array.isArray(value.scopes) || !value.scopes.includes(SCOPE) ||
      (expected && (expected.subject !== value.subject || expected.grantId !== value.grantId)))
    throw fail("not-authorized");
  return value;
}
function header(data, id, rights) {
  const ownerId = data?.owner?.id;
  if (data?.id !== id || data?.type !== "playlist" || !isText(ownerId, 160) ||
      !isText(data?.snapshot_id, 256) || !isText(data?.name, 160))
    throw fail("inaccessible-playlist");
  if (ownerId !== rights.expectedOwnerId) throw fail("not-authorized");
  const total = data?.items?.total ?? data?.tracks?.total;
  if (!Number.isInteger(total) || total < 1 || total > MAX_TOTAL)
    throw fail("inaccessible-playlist");
  return { ownerId, total, title:data.name, snapshotId:data.snapshot_id,
    cover:rights.playlistCover === true ? artwork(data.images) : "" };
}
function itemSlot(raw, position, rights) {
  const missing = { position, unavailable:true };
  if (!raw || typeof raw !== "object" || raw.is_local === true) return missing;
  const item = Object.hasOwn(raw, "item") ? raw.item : raw.track;
  if (!item || item.type !== "track" || item.is_local === true ||
      item.is_playable === false || item.restrictions?.reason ||
      (item.linked_from?.id && item.linked_from.id !== item.id) ||
      !ID.test(item.id || "") || (item.uri && item.uri !== "spotify:track:" + item.id) ||
      !isText(item.name, 180) || !isText(item.album?.name, 160) ||
      !Array.isArray(item.artists) || item.artists.length < 1 || item.artists.length > 12 ||
      item.artists.some(a => !isText(a?.name, 80)) ||
      !Number.isInteger(item.duration_ms) || item.duration_ms < 1 || item.duration_ms > 86400000)
    return missing;
  const isrc = /^[A-Z]{2}[A-Z0-9]{3}[0-9]{7}$/u.test(item.external_ids?.isrc || "")
    ? item.external_ids.isrc : "";
  const coverAuthorized = rights.trackCovers === true;
  return { position, id:item.id, title:item.name, artists:item.artists.map(a=>a.name),
    album:item.album.name, durationMs:item.duration_ms, isrc, coverAuthorized,
    cover:coverAuthorized ? artwork(item.album.images) : "" };
}
function checkedNext(raw, path, offset) {
  let u;
  try { if (typeof raw === "string") u = new URL(raw); } catch { /* reject below */ }
  if (!u || u.origin !== API || u.username || u.password || u.hash || u.pathname !== path ||
      !["offset","limit","additional_types"].every(key=>u.searchParams.getAll(key).length===1) ||
      u.searchParams.size !== 3 || u.searchParams.get("offset") !== String(offset) ||
      u.searchParams.get("limit") !== String(PAGE_SIZE) || u.searchParams.get("additional_types") !== ITEMS)
    throw fail("invalid-page");
  return u.href;
}
async function fromDependency(call, input) {
  try { return await call(input); } catch { throw fail("not-authorized"); }
}

/**
 * createSpotifyAuthorizedReader({
 *   profile, fetcher, tokenSource:{ get, refresh? }, authorize
 * }).getVerifiedPlaylist({profile, id, link})
 *
 * The trusted token source supplies {profile,subject,grantId,accessToken,scopes}.
 * It owns PKCE token issuance/rotation, expiry, revocation and secure storage.
 * refresh receives only {profile,subject,grantId}, once per traversal after 401.
 * authorize receives {profile,subject,grantId,id,link} and attests explicit
 * {metadata:true,transfer:true,retention:true,expectedOwnerId,
 *  playlistCover?:true,trackCovers?:true}; no rights inferred from OAuth scope.
 * Transport is mandatory and injected; fixtures never use global fetch. Importing
 * this module or constructing it performs no I/O. No tool hooks up live traffic.
 */
export function createSpotifyAuthorizedReader({profile, tokenSource, authorize, fetcher} = {}) {
  if (!isText(profile, 80) || typeof tokenSource?.get !== "function" ||
      typeof authorize !== "function" || typeof fetcher !== "function")
    throw fail("not-authorized");
  return Object.freeze({async getVerifiedPlaylist(input) {
    const id = input?.id;
    if (input?.profile !== profile || typeof id !== "string" || !ID.test(id) || input.link !== canonical(id))
      throw fail("invalid-request");
    const link = input.link;
    let grant = checkGrant(await fromDependency(tokenSource.get.bind(tokenSource), {profile}), profile);
    const identity = Object.freeze({profile,subject:grant.subject,grantId:grant.grantId});
    const policy = await fromDependency(authorize, {...identity,id,link});
    if (policy?.metadata !== true || policy?.transfer !== true || policy?.retention !== true ||
        !isText(policy.expectedOwnerId, 160)) throw fail("not-authorized");
    const rights = Object.freeze({expectedOwnerId:policy.expectedOwnerId,
      playlistCover:policy.playlistCover===true,trackCovers:policy.trackCovers===true});

    let usedRefresh = false;
    async function get(url) {
      let response;
      try {
        response = await fetcher(url, {method:"GET", redirect:"manual", credentials:"omit",
          cache:"no-store", referrerPolicy:"no-referrer", signal:AbortSignal.timeout(6000),
          headers:{accept:"application/json",authorization:"Bearer "+grant.accessToken}});
      } catch { throw fail("spotify-unreachable"); }
      if (!response || response.redirected || (response.url && response.url!==url) ||
          response.status < 200 || (response.status >= 300 && response.status < 400))
        throw fail("unexpected-response");
      if (response.status === 401) {
        if (usedRefresh || typeof tokenSource.refresh !== "function") throw fail("spotify-unauthorized");
        usedRefresh = true;
        grant = checkGrant(await fromDependency(tokenSource.refresh.bind(tokenSource), identity), profile, identity);
        return get(url);
      }
      if (response.status === 403) throw fail("spotify-forbidden");
      if (response.status === 404) throw fail("inaccessible-playlist");
      if (response.status === 429) {
        const raw = response.headers?.get("Retry-After") || "";
        const delay = /^\d{1,8}$/u.test(raw) ? Number(raw) : undefined;
        throw fail("spotify-rate-limited", delay);
      }
      if (response.status !== 200 || !response.ok) throw fail("unexpected-response");
      try { return await response.json(); } catch { throw fail("unexpected-response"); }
    }

    const playlistPath = "/v1/playlists/" + id;
    const metadata = new URL(API + playlistPath);
    metadata.searchParams.set("fields", HEAD_FIELDS);
    const first = header(await get(metadata.href), id, rights);
    const itemsPath = playlistPath + "/items";
    const start = new URL(API + itemsPath);
    start.searchParams.set("limit", String(PAGE_SIZE));
    start.searchParams.set("offset", "0");
    start.searchParams.set("additional_types", ITEMS);
    const tracks = [];
    let pageUrl = start.href;
    while (pageUrl) {
      const expectedOffset = tracks.length;
      const response = await get(pageUrl), expectedLength=Math.min(PAGE_SIZE,first.total-expectedOffset);
      if (expectedLength < 1 || response?.offset !== expectedOffset ||
          response?.limit !== PAGE_SIZE || response?.total !== first.total ||
          !Array.isArray(response.items) || response.items.length !== expectedLength)
        throw fail("invalid-page");
      for (let i=0;i<response.items.length;i++)
        tracks.push(itemSlot(response.items[i], expectedOffset+i+1, rights));
      if (tracks.length === first.total) {
        if (response.next !== null) throw fail("invalid-page");
        pageUrl = null;
      } else {
        pageUrl = checkedNext(response.next, itemsPath, tracks.length);
      }
    }
    const last = header(await get(metadata.href), id, rights);
    if (last.snapshotId !== first.snapshotId || last.title !== first.title ||
        last.total !== first.total || last.cover !== first.cover) throw fail("playlist-changed");
    // Same exact upstream version both sides of a complete, contiguous traversal.
    // The Web API does not expose a page request pinned to a snapshot; do not
    // imply that bracketing is an atomic fetch of the full playlist.
    return { kind:"playlist", source:SOURCE, id, link, complete:true, immutableRevisionProven:true,
      snapshotId:first.snapshotId, title:first.title, total:first.total,
      coverAuthorized:rights.playlistCover, cover:first.cover, tracks };
  }});
}
