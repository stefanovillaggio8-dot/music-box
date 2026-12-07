# Private Recap events (staged)

The existing Recap rhythm toggle only shares aggregate time bands. It does not grant consent for this new opt-in. The new view includes only qualified events collected after activation on each device. It is intentionally separate from legacy Recap totals because the old counters already merge between installs without event IDs and cannot be reliably deduplicated against this stream. Annual archives, general listening counters and existing local data are not migrated or rewritten. Deactivation deletes this installation's cloud contribution, but not the local Recap or historical archives.

The Worker route requires the relevant profile bearer (not runner credentials), uses the existing profile Durable Object and is disabled by default unless `RECAP_EVENTS_V1=enabled`. Each event identity is installation-scoped; retries with older durations cannot increase totals, and reuse with another track is rejected. Payload fields are an opaque play identifier, a catalog track identifier, a calendar month and listened milliseconds; they contain no title/artist, exact timestamp or timezone. A catalog ID may still identify a song, hence the separate opt-in. Existing legacy state transport is outside this staged route; do not describe the old transport or previously posted statistics as private based on these tests.

Limits: 12 contributing installations per profile/month, four shards of 900 events (up to 3,600) per installation/month; previous/current calendar years only (server envelope uses UTC−12 and UTC+14 at boundaries). Out-of-window events remain unchanged locally; excluding them from upload never blocks otherwise eligible months. Offline submissions remain local until acknowledged. When the application is open and returns online or to the foreground with Recap closed, only pending events are uploaded; no pending events means no network request. This is not background execution after the application has been closed. Requests on the regular Recap refresh read the current month and outstanding periods; a manual refresh refreshes all months of the current year. When a shard fills, only new events in that shard stay local; older events still accept idempotent updates and other shards still accept new events. Local monthly stats remain available separately. Each peer read accesses up to 48 shard rows; intermediate upload batches skip peer reads. The Cloudflare SQLite Durable Object value limit is 8 MB, while our worst-case serialized shard is below 128 KiB (verified in the Node test). Actual production quota use has not been measured. A browser without Web Locks cannot opt in.

Local proof: `node --test tests/recap-events-worker.test.mjs`; `node tests/recap-events-browser.mjs` requires Playwright Chromium/WebKit. The browser test uses real browser engines and an isolated Worker/test Durable Object with synthetic elapsed listening input. It does not prove a physical iPhone or production deployment.

Production verification: the existing deployment workflow uses a fresh,
short-lived credential for two synthetic namespaces that cannot match a real
profile. It verifies concurrent writes, exact replay, isolation and cleanup
before marking the deployed version verified; the existing rollback remains
in effect. The health check exposes only a boolean indicating independent
credentials for all five profiles. Enrollment is explicit and per device.
The app sends pending-only batches at most once per five-minute listening
window while it remains open and visible, or on reconnect/return to foreground.
No playback activity means no such scheduled request. Revocations are stored
separately so one old device cannot block removal of another device.
