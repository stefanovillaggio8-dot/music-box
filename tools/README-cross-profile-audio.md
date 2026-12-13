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

## Catalog paths vs Git blob object payload

To audit a real deployment without downloading or opening audio files, pin the
application checkout and save a complete metadata-only Git Trees API response
for the exact media commit referenced by the deployment. Then run:

```text
node tools/audit-git-audio.mjs <media-tree.json> <app.js>
```

This checks the static BUILTIN rows only, including rows that inherit the first
(default) profile. It does not read dynamic online imports or any device's
library, and a missing path in this tree is not by itself a playback verdict.
It never evaluates app code, sends a network request or prints track names or
paths. Only regular MP3 blob paths under songs/ are counted.

When the app has the explicit static alternate route to its own main
repository, add a second, pinned, untruncated Git tree:

```text
node tools/audit-git-audio.mjs <media-tree.json> <app.js> --app-tree <app-tree.json>
```

This mode matches the recognized route in the app source without running it,
counts each catalogue row against its designated repository, and emits only
aggregate numbers and snapshot IDs. It does not use a same-name path in the
wrong repository as a fallback. An unfamiliar route or a truncated snapshot
fails closed. Duplicate groups are kept separate across repositories, even
when object IDs happen to be equal. Neither a Git object identity nor an
HTTP response establishes a recipient grant or licenses an audio copy.

- **Repeated path bytes:** how many extra bytes full copies at each distinct URL
  would add, before compression. Several profiles sharing the same URL do not
  add distinct path bytes.
- **Unique blob bytes:** one payload per Git object identity; Git content
  addressing already shares repeated paths to the same blob. Removing aliases
  would not remove another identical Git blob. Both the Git pack on disk and
  the cached bytes on a phone are separate, unmeasured quantities.

Without verified grants and a live offline reference inventory, keep the old
URLs and the current profile cache boundaries. No registry update, backup
mutation, alias migration, cache deletion or forced re-download is done here.

## Device storage inventory

On Music Box's download screen, use the read-only storage report. Its
`scopeBreakdown` separates this profile's temporary stream/prefetch cache from
explicit downloads, legacy shared fallback, and other profiles. Declared sizes
are incomplete when the browser has opaque or lengthless responses.

With `verifyCopies: true`, `verifiedCopies.bytes` reports byte-exact audio
copies that already have a durable fallback at the exact same URL. No entries
are deleted by the report. An interrupted or budget-limited report is only a
lower bound. It never credits a different profile's private fallback or Git
object aliases. Payload bytes are not an iPhone's physical free-space change.

On Windows, run `node tools/audit-runner-space.mjs` to inventory the job spool
and named module snapshots. Job/source/checkpoint files are always protected;
unknown spool entries are never classed as removable. Only the exact known
module backup naming patterns are compared for equality, and existing hard-link
aliases do not count as extra backing files. A backup candidate still needs
rollback-retention review, so the script reports no automatic deletion target.
Configurations, credentials and actual audio bytes are not read by this tool.
