# Handoff: isolated private playlist synchronization QA

This branch is not production and must not be merged or deployed to main on the strength of the isolated QA alone.

- Use cloud/musicbox-sync/wrangler.qa.toml, never the production wrangler.toml.
- The QA entrypoint wraps the existing synchronization implementation. It permits only a single generated QAFixture profile, one fixed synthetic playlist, and the private playlist actions; it strips the production environment and rejects browser Origin headers. No publisher, Spotify, push or runner binding is configured.
- The QA Durable Object class is QASyncQueue, with a separate SQLite namespace. The initial config exposes neither workers.dev nor version/preview URLs; no route is configured.
- Before any online test, check that the temporary Worker name is unused, that a dedicated QA hostname is permitted by the domain isolation controls, that the account stays on the free plan, and that no live storage, service, trigger, route or secret is attached. If any control denies the operation, stop; do not bypass it.
- Only after these checks may the operator provision the isolated endpoint using the approved domain procedure. Generate a fresh random 32-byte hexadecimal QA_TOKEN and a QA_UNTIL timestamp in milliseconds, at most two hours ahead. Set these only in the temporary environment, never in the repository or logs. Do not copy production credentials. Deploy only the separate QA config; no deployment from this branch has been attempted by ChatGPT.
- From the checked-out candidate, the operator can run node tools/qa-private-sync-online.mjs with MB_QA_URL, MB_QA_APPROVED_HOST, and MB_QA_TOKEN in the process environment. The script accepts only an explicitly confirmed dedicated musicbox-private-sync-qa hostname, uses HTTPS, rejects redirects, verifies authentication, concurrent revisions, replay and deletion, and does not play audio or test push. Start with a fresh QA namespace.
- After the test, remove the temporary route, Worker and isolated resources and revoke its credential; verify that production was not changed. Record the deployed candidate SHA, request status and cleanup proof without revealing any token.
- The GitHub Actions workflow Private playlist QA candidate runs targeted Node tests only, without deployment credentials. The online smoke, actual phone and PC-off checks are separate and must not be claimed from its result.

No costs, no Spotify emails, and no change to catalog, real profiles or Smart Mix are authorized by this QA.
