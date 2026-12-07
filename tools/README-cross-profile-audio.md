# Cross-profile audio audit (no writes)

Run `node tools/audit-cross-profile-audio.mjs <audio-root> <manifest.json>`
on an **explicit, local, authorized** snapshot. There is no recursive discovery,
network request, catalog edit, cache cleanup or removal. It only opens the MP3
files named in the input; unverified, missing and out-of-scope files are never
proposed for reuse. The report lists catalog IDs, not filesystem paths or content
hashes. Do not upload the input manifest or report if it contains private data.

Each row contains: `profile`, `trackId`, `file` (MP3 path relative to the root,
with slash separators), `storageScope` (same storage plus distribution/access
scope), `visibility` (public/private/unknown), and optional `grant` with
`license`, `reuse: "cross-profile"`, and `sha256` for these exact bytes.
CC BY 3.0 and 4.0 require the source and credit to be present in the grant.
CC0 1.0 is also supported. Provide grants only from checked evidence; the audit
checks consistency but cannot independently establish ownership or validate what
a signed agreement permits. Unknown cases remain separate. Always apply license
conditions when redistributing, including preserving attribution on every
logical reference independently.

`eligible-additive-only` means that verified, same-scope bytes could share one
published binary *without merging logical tracks*. It does not change library
data or delete anything. `potentialBytes` describes physical duplicates in the
local input only and is **not** an estimate of browser freed space or the Git
repository history. Git already shares matching blob objects within a repository;
different paths can still produce different browsers' offline cache entries.

## Required checks before enabling reuse in production

1. Reuse an immutable audio URL only after digest, positive Range response and
   the same read authorization are verified. Preserve every track ID, playlist
   position, cover, attribution, statistics, and favorite. Don't merge IDs.
2. Keep phone caches and private access controls partitioned per profile until a
   separately tested ownership/index design can verify authorization while
   offline. Browser storage cannot reliably prove that every installed device
   has stopped referencing an old URL.
3. Add aliases before considering removal; verify stream start and seek, offline
   retention, repair, resume, and reversion on real devices across all five
   profiles. Preserve old URLs for existing offline clients. No deletion or
   Git history rewriting is performed by this audit.
