# Music Box Sync

The SQLite-backed Cloudflare queue is separate from the existing upload Worker;
deploying it does not replace the legacy upload, OAuth or playlist routes. It
receives links from explicitly approved direct audio hosts and independent
track-list jobs. Spotify plans stay metadata-only and cannot be queued as
automatic discovery jobs.

Configure the Worker secrets `PROFILE_TOKENS` (JSON exact profile name to a
separate random token per profile) and `RUNNER_TOKEN` (separate random runner
token). Optionally set `AUTHORIZED_AUDIO_HOSTS` to an exact comma-separated
list of trusted HTTPS audio hosts. Do not copy Cloudflare, GitHub or publishing
keys into the repository. Enable the deploy workflow only after provisioning
the account secrets in its GitHub environment. Use the Cloudflare dashboard
deployment history to roll back to the prior working Worker version.

The Windows runner expects local JSON containing `endpoint`, `profiles`,
`authorizedHosts`, `runnerToken`, `publishKey`, and optionally the absolute
`ffmpeg` command path, `games`, `convertWhileGaming`,
`notifyOnCompletion` and `youtubeDataApiKey`. Keep the local
configuration in a user-only folder below LocalAppData/MusicBox/Sync.
The installer uses a hidden, limited account job at user logon, not a service
running before the PIN. Do not enable it until the Worker, profile credentials
and allowed source list have been verified. No legacy queue is drained.

The runner stages downloaded bytes and converted MP3s locally, serializes jobs,
and continues after a failed network round trip. Completion means accepted by
the existing publisher; it does not confirm availability on Pages. Original
phone uploads are retained in IndexedDB. The phone outbox persists references
only; it resumes in the open PWA, and does not promise iOS background execution.

## Spotify metadata and track association

The app reads the official Spotify endpoint only with its existing Spotify access.
Public playlist previews are not used in this flow: an incomplete public response
can appear complete. Providers may restrict playlist items to the owner or a
collaborator. The app preserves order, duplicates and placeholders for unavailable
entries, and does not store OAuth tokens in the queue. An interrupted metadata
upload can resume at the next missing page if the playlist still has the same
snapshot. The **Importa un elenco da file** form also accepts CSV/TSV, JSON and
Spotify's account export `Playlist*.json`. Missing durations stay unknown.
This creates a metadata plan, not an automatically playable Music Box playlist.
The same link field offers an official oEmbed preview without Spotify login:
title and cover only, with a link back to Spotify. No complete public playlist
rows can be obtained from that endpoint. Optional Spotify technical client
credentials belong only in the queue Worker's secrets and can enrich single
tracks via the Web API; they do not provide access to playlist contents.

YouTube links lead to searches; neither an official channel nor a matching duration
grants permission to reuse the audio. The user can associate an approved direct
file with a specific entry. Windows validates that the resulting file is MP3,
checks duration against Spotify, copies existing MP3 audio without recompression
where possible, and writes title, artist, album and ISRC when supplied.

## Independent list processing

Select **Cerca sorgenti autorizzate per un elenco** under the PC queue. Provide
a CSV, TSV or JSON file assembled from independent title, artist and duration
information, not the Spotify API export. Only Wikimedia Commons audio carrying
CC0, CC BY 3.0 Unported or CC BY 4.0 International, with
a unique high-confidence match and a matching file checksum, can be processed
automatically. For CC BY, the MP3 and receipt include attribution, the original,
the exact license, and a note that the file was converted. Automatic conversion skips YouTube lookup: it cannot authorize audio extraction and
would delay each item without affecting the result. The separate metadata ranking
helper remains available for diagnostics. A CC0 release with no embedded cover keeps
working without one; Spotify artwork is not applied to independent files.

Per-track recorded results let the next run resume without resending accepted
tracks. A stop during publishing reuses the publisher ticket while valid.
Windows avoids starting work if a configured game is active and checks again
while a job is running. Notifications on Windows are opt-in and depend on
Windows notification permissions. The app shows completion while in use.
Playlist creation verifies the profile's published catalog entries and audio
availability first, then uses the playable subset. A profile can opt in to
following a batch across paired devices. Music Box reconstructs and updates
the playlist when foregrounded without opening the queue, preserving other
playlists and local edits. No write to the legacy shared playlist endpoint.
Windows pauses jobs safely if it cannot verify enough free space;
`minFreeBytes` is a runner configuration value (default 512 MiB).

## Optional Recap rhythm sync (v1)

The default Worker stays off. After a private staging check set the Worker
variable RECAP_RHYTHM_V1 to enabled; clients still must opt in explicitly on
each installation. Browsers must support Web Locks to serialize writes from tabs sharing an installation. The existing per-profile bearer and Durable Object
partition are used. Do not copy the aggregates into shared state or GitHub.
No title, artist, track ID, region or exact listening timestamp is accepted.
Only daily counts in four six-hour local-time intervals, a year and a random
per-profile installation ID are accepted. Old local counters are never copied.

Requests piggyback on opening or returning to the Recap, including coming
online while it is visible; no polling. The client throttles successful or
failed attempts to one per ten minutes for the current year unless explicitly
activating. At year boundaries it also sends the previous year once if this installation still has unacknowledged counters; acknowledged previous-year snapshots are not re-sent. Counts and request retries are reconciled via per-installation
bin maxima; different installations contribute separately. Opting out stops
collection locally and deletes that installation's cloud contribution upon
confirmation; deletion can be retried if the network is down. Clients show
the last confirmed aggregate plus any unacknowledged local increments. Changes
from other devices become visible after reopening Recap.

Scope limits: no more than twelve contributing installations per profile
per year; each contact ages out older cloud rows (no perpetual timer). Existing
annual Recap archives are never overwritten or populated with cloud aggregates; the current-year cloud story is a separate overlay. The calendar is local to the
recording device (no timezone or location is transferred). Previous-year
archives are point-in-time snapshots; this is not a retroactive history sync.

### Optional identification clues, not audio sources

A YouTube Data API credential already approved for metadata can be provided as
`youtubeDataApiKey` in the interactive runner's private configuration, or as
`MUSICBOX_YOUTUBE_METADATA_API_KEY` in a hosted runner's private environment.
The latter is off when no dedicated key is configured; do not extend the audio
host allowlist or add public workflow values. The runner only requests hints on
independent rows without an authorized audio source, with one optional alternate
search on a rejected first page and no alternate after provider denial. Only
the fact a video hint matched can reach the review status; video IDs, provider
metadata, and credentials are not published or persisted by the runner.

The hosted path can also consult Kevin MacLeod's published Incompetech inventory
for its own artist and matching recording metadata. This is a review candidate
only. A catalogue title, length, ISRC, or CC notice by itself does not pin the
bytes Music Box would publish. Existing curated audio proofs, the Wikimedia
audio allowlist, and the publication fencing/rollback flow are unchanged.
