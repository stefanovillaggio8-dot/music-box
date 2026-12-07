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
