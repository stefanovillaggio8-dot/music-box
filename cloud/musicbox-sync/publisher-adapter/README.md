# Scoped phone publisher adapter (production integration candidate)

This standalone adapter is **not wired into or deployed to the phone Worker**.
The currently deployed private publisher bundle is not in this checkout. Do
not replace it with a staging fixture or deploy this directory as a Worker.

## Wiring inside the existing publisher

1. Recover and back up the exact active publisher source and record the
   production deployment version. Preserve its route, CORS policy, existing
   authenticated phone behavior, bindings, and GitHub target repositories.
2. Install this module in that private Worker with Worker Node.js compatibility
   (crypto and Buffer). At the entrance of the existing `/aggiungi` handler,
   call `dispatchScopedPublish(request, env)`; return a non-null result before
   any legacy authorization handling. No scoped denial is a reason to fall
   back to the old key. Non-Bearer phone clients remain on the existing path.
3. Add a dedicated publisher Durable Object (new SQLite class and new
   migration tag without renumbering existing migrations) named by
   `BOOT_LEDGER`. Its fetch method calls
   `createScopedPublishHandler({env: this.env, storage: this.ctx.storage, native})`.
   Use the actual queue Worker's private named RPC entrypoint
   `PublisherGate` as `QUEUE_GATE`; only strict true from its `check(claims)`
   permits the branch. Do not add a public HTTP proxy for this binding.
4. Implement the native callbacks directly inside the existing publisher
   bundle. Reuse its native GitHub repository access (already held by
   the publisher) rather than copying the legacy x-chiave/header, wrapping
   the public phone endpoint, or sending GitHub credentials to a PC.
   - `stage({grant, bytes, operationId})`: call the native stage operation with
     the validated profile/name/bytes; securely persist the stable
     operation-to-native-ticket-and-blob association. Return only
     `{ok:true,ticket,until}`.
   - `finish({grant,ticket,operationId})`: call the native finalization using
     the exact associated profile/upload; record the stable operation ID
     with the resulting catalog track. Return only `{ok:true,trackId}`.
   - `findCommitted({grant,input,operationId})`: read only. For stage, prove the
     recorded ticket still identifies the same committed Git blob and matches
     its exact SHA-256, then return `{operationId,profile,sha256,phase,stageBlobVerified:true,receipt}`.
     For finish, independently prove the same operation/ticket, profile,
     exact Git blob SHA-256 and exact committed catalog reference, then return
     `{operationId,profile,sha256,phase,ticketDigest,audioVerified:true,catalogVerified:true,receipt}`.
     If any evidence is absent, partial, mismatched, expired, or ambiguous,
     return null and require explicit operator reconciliation. In particular
     a matching MP3 alone does NOT prove the catalog commit. Never invoke
     native writes from this callback.
5. Provision an independent 32-byte signing secret `BOOT_GRANT_KEY` only into
   the existing two Workers. Scope the dedicated runner credential by PC and
   profile on the queue only. Keep `BOOT_PUBLISHER_ENABLED` and the queue's
   grant flag unset until the checks below pass. Expose `scopedRunnerContract`
   in publisher health only after the installed native callbacks, bindings,
   credentials, and operator cutover have been verified; don't announce it
   based on syntactically valid settings alone.

## Verification and remaining production blockers

Existing remote isolated RPC drill and native GitHub staging checks are
different layers. This candidate adds a local introduction test using real
signing and lease revalidation, fixture native writes and fixture storage; it
does not exercise the private production callback implementations.

Before activation, test both on isolated bindings/refs in one flow: native
stage, finish, loss of a successful response, blob-without-catalog repair,
replay and expiry (including expired stage ticket), Unicode and upper-size
audio on the existing free Worker tier, no duplicate writes, production phone
flow smoke, and an immediate rollback. Verify exact GitHub repository/ref
scopes and physical Windows cutover only afterward.

Pending operations intentionally do not trigger another native call. An
unverifiable or expired stage can therefore require explicit manual review;
no production-ready maintenance/retention mechanism is claimed. Prove a safe
ledger/nonce retention policy that keeps replay and pending evidence before
opening service credentials to unattended use. Do not install the new Windows
service on the strength of the local test.

Official documentation: [Worker service RPC](https://developers.cloudflare.com/workers/runtime-apis/bindings/service-bindings/rpc/),
[Node crypto compatibility](https://developers.cloudflare.com/workers/runtime-apis/nodejs/crypto/),
[Durable Object migrations](https://developers.cloudflare.com/durable-objects/reference/durable-objects-migrations/).
