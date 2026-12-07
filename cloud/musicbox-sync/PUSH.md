# Music Box Web Push

The queue Worker can send optional, generic notifications through RFC 8291
encrypted Web Push (RFC 8292 VAPID). Setup is free and does not require joining
the Apple Developer Program. Disable it at any time without changing queue
behavior. The separate phone-upload Worker is not involved. On iPhone, install
the Music Box web app on the Home Screen (iOS/iPadOS 16.4 or newer), then enable
notifications from the app. A browser permission prompt requires a user gesture.

## GitHub deployment

The optional environment secret `PUSH_VAPID_PRIVATE_JWK` is read by the
protected release job. Wrangler attaches the key and enable flag directly
to the new version without changing the prior deployed version. The job
verifies the live capability after rollout; it never sends a push as smoke.
The VAPID contact URI is the public project website.

## Manual configuration (queue Worker only)

1. Generate a dedicated P-256 VAPID key pair in a trusted, isolated environment.
   For an existing managed P-256 key, use its private JWK fields
   `kty, crv, x, y, d`. For a **new** key, in local Node.js WebCrypto use
   `crypto.subtle.generateKey({name:"ECDSA",namedCurve:"P-256"},true,["sign","verify"])`
   and export `crypto.subtle.exportKey("jwk",pair.privateKey)`. Transfer the
   JSON directly through a secure secret input, never a command-line argument,
   committed file, output log, chat, clipboard sync, or GitHub Actions artifact.
2. Store the JSON in the production Worker secret `PUSH_VAPID_PRIVATE_JWK`.
   Use `PUSH_VAPID_SUBJECT` for the operator's release contact
   (`mailto:...`; visible to the push gateway).
3. Set `MUSICBOX_PUSH_ENABLED` to the exact string `true` only after deploying
   compatible code and completing configuration. It may also be a Worker
   secret to avoid adding account-specific variables to tracked wrangler config.
   Verify the deployed version did not remove the three bindings.
4. Sign in to your Music Box profile, enable in the installed app, and test a
   genuine standalone conversion completion, a complete playlist batch, and a
   final non-retryable error. Verify on physical iPhone with the app backgrounded.
   Confirm that the queue history is present even with permissions denied.

## Scope, safety, and limitations

- Existing profile credentials authorize only their own registration and
  removal; there is no device/endpoint list and no public send API. Opt-in is
  per profile; each profile can register up to six devices. The notification
  contains only a category, not profile names, playlist names, tracks, URLs,
  tokens, or error details. A tap opens the Music Box app, not an external URL.
- Only a runner's currently leased, terminal completion or failure triggers a
  send. A batch that completes processing with some unresolved tracks asks for
  attention instead of reporting the full playlist ready. Failures still
  eligible for retry, pauses, cancelled jobs, pending leases, and phone-only
  uploads do not send a push. Queue history remains authoritative.
- Approved vendor endpoints only (Apple push subdomains, FCM and Mozilla
  restricted path formats); no redirects or ambient credentials. Expired
  subscriptions (404/410) are removed. Stale subscriptions for rotated VAPID
  keys are never sent; affected devices must opt in again with a new browser
  subscription. Explicit unsubscribe still works while the feature is off.
- Delivery is best effort after committing the queue result. Per-category
  throttling (30 seconds per profile), provider coalescing, a one-hour TTL,
  and no retry prevent storms. No notification receipt or guaranteed delivery
  time is claimed. Gate off on suspected provider or cryptographic regressions.
- Never add a real VAPID key to these tests. They independently decrypt the
  Web Push message with Node crypto, check VAPID signatures, test profile
  isolation, verify that a stale lease cannot send, and simulate provider
  responses. This is not a physical iPhone test.

