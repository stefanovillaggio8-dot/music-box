# Restricted Windows boot publication (disabled by default)

The interactive runner is unchanged. The Windows service must use its own
credential, never the main GitHub token, the legacy runner token, a browser
profile token, or the long-lived phone publisher token. Do not copy secret
values into Git, logs, diagnostics, or a chat.

- Provision a separate random 32-byte value, in unpadded base64url, for each
  PC. Store the allowlist as the Cloudflare secret `BOOT_RUNNERS` (queue only),
  with shape `{"your-pc":{"token":"<random value>","profiles":["Ste"]}}`.
  Enroll only profiles intended for that particular PC. The service receives
  only its own value through the restricted Windows installation process.
- Generate a different independent 32-byte signing value with the same
  encoding for the queue and publisher (`BOOT_GRANT_KEY` on this Worker).
  Obtain the publisher Worker configuration separately. Its private service
  binding `QUEUE_GATE` must point to `musicbox-sync`, named entrypoint
  `PublisherGate`. There is no public HTTP route for lease revalidation.
- Keep `BOOT_GRANTS_ENABLED` absent or false until both Workers and their
  minimum-permission backing storage are provisioned and the signed
  upload round trip has passed against isolated bindings. Standard
  production deploy and old clients do not require any of these credentials.
- Short-lived upload grants are tied to the exact profile, job, live lease,
  action, content digest and name (and upload ticket for finalization). The
  queue verifies the authenticated runner still owns that lease; the
  publisher verifies the token signature and calls the bound queue to reject
  stale/revoked grants. For authorized direct jobs the Windows service only
  claims the configured Wikimedia upload host. Independent batches may
  request a grant only for an unresolved position. The grant checks job
  scope and bytes, not whether an external site's license is authentic.
  The normal conversion-side source/license criteria still apply.
- Remove the PC entry (or rotate its token) to revoke outstanding grants;
  when disabling all scoped uploads, switch off both Workers. An already
  active lease can expire normally and be reclaimed by the existing queue.
  Do not remove the durable queue or modify its migration tag.
- Before enabling the Windows automatic service, verify the existing
  launcher lock/transition, authorized upload in an isolated profile, and
  scheduled run at boot without signing in. The Node suite validates the
  routing and durable state logic in memory only, not Windows, real Worker
  RPC, production credentials, or remote publication.
