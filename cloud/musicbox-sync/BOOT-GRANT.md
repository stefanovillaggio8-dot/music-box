# Queue-side restricted upload grant

This is a tested building block, not a deployed endpoint. No Windows service,
credential, Worker route or production setting is created by this module.

* The queue must authenticate a dedicated service runner credential before
  routing `publish-grant` to the exact profile Durable Object. This credential
  must not be accepted by the phone publisher or by any unrelated route. Read
  the active job, plan and pending-receipt bit from trusted storage in the
  same transaction. Pass that evidence as the `context` to `issueBootGrant`.
* The contract uses HS256 with a dedicated randomly generated 32-byte
  `BOOT_GRANT_KEY` stored as a canonical unpadded base64url Worker secret and
  an explicit `BOOT_GRANTS_ENABLED=true` setting. Both defaults fail closed.
  Audience and issuer are constants. The token grants exactly one stage/finish
  operation, job, profile, position, audio SHA-256, filename and, for finish,
  ticket SHA-256. It expires at the earlier of the lease end or 120 seconds.
* A trusted, independently authenticated publisher-to-queue call must
  revalidate the signed claims with `isCurrentBootGrant` against current
  Durable Object state immediately before an operation. The publisher must
  independently verify the signature, audience, issuer, expiry and actual
  authenticated bytes/ticket before calling that revalidation. Give the
  publisher binding only the dedicated revalidation endpoint. Do not let
  either browser or runner invoke this service-only route.
* Verification of a current lease alone is not protection against replay or
  against mutations between validation and commit. Require durable operation
  idempotency at the publisher and bind the staged ticket and actual bytes to
  the exact pending operation. Do not expose `scopedRunnerContract` in either
  health endpoint before these protections and ACLs are tested in isolated
  staging. The legacy runner currently needs a wider signed-token length
  bound than 512 characters; use a firm maximum such as 1800.
