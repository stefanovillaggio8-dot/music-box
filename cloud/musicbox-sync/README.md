# Music Box Sync

The SQLite-backed Cloudflare queue is separate from the existing upload Worker;
deploying it does not replace the legacy upload, OAuth or playlist routes. It
receives only links from explicitly approved direct audio hosts. Spotify links
remain metadata-only via the existing Spotify import; authorized matching and
processing of playlists are not implemented by this runner.

Configure the Worker secrets `PROFILE_TOKENS` (JSON exact profile name to a
separate random token per profile) and `RUNNER_TOKEN` (separate random runner
token). Optionally set `AUTHORIZED_AUDIO_HOSTS` to an exact comma-separated
list of trusted HTTPS audio hosts. Do not copy Cloudflare, GitHub or publishing
keys into the repository. Enable the deploy workflow only after provisioning
the account secrets in its GitHub environment. Use the Cloudflare dashboard
deployment history to roll back to the prior working Worker version.

The Windows runner expects local JSON containing `endpoint`, `profiles`,
`authorizedHosts`, `runnerToken`, `publishKey`, and optionally the absolute
`ffmpeg` command path, `games` and `convertWhileGaming`. Keep the local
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
snapshot. This creates a plan, not an automatically playable Music Box playlist.

YouTube links lead to searches; neither an official channel nor a matching duration
grants permission to reuse the audio. The user can associate an approved direct
file with a specific entry. Windows validates that the resulting file is MP3,
checks duration against Spotify, copies existing MP3 audio without recompression
where possible, and writes title, artist, album and ISRC when supplied.
