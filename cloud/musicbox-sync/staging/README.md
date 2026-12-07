# Isolated queue / publisher boot drill

This uses two disposable, randomly named Workers and fresh SQLite Durable
Objects. It must not be pointed at the production queue or publisher. It
creates no KV namespace, R2 bucket, production binding, GitHub content,
real profile, production credential, Windows service, or login change.

Build from the boot grant staging branch. From a new temporary directory,
run the absolute path to this directory's `config.cjs` with nine random hex
digits. It generates short-lived fixture credentials and exact Worker
names. Keep the two JSON secret files and the fixture JSON outside Git.
Use an already-authorized Wrangler account context; do not broaden scopes.

1. `wrangler deploy --config queue.json --secrets-file queue-secrets.json`
2. `wrangler deploy --config publisher.json --secrets-file publisher-secrets.json`
3. Set `MB_DRILL_WORKERS_SUBDOMAIN` to the staging account's workers.dev
   subdomain; run the absolute path to `verify.mjs` from the temp directory.
4. Delete the two exact temporary names, publisher then queue, using their
   configs and `wrangler delete --name <exact name> --force`. Confirm both
   no longer exist using authenticated `wrangler deployments list` and
   unauthenticated HTTPS. Only remove the temporary secret files after
   collecting the non-secret result.

Observed on 2026-12-07: publisher and queue deployed on Cloudflare. Fifteen
checks passed, including authenticated grant issuance, private
WorkerEntrypoint RPC revalidation against an independent live SQL-backed
lease, stage and finish, profile/job/audio/ticket mismatch rejection,
expiration, lease supersession and duplicate finish. Replaying a receipt
did not produce a second dummy write. Both temporary Worker URLs returned
404 after deletion, and the authenticated Worker API returned 10007 for
both names. Wrangler reported optional cleanup-scope errors after deleting
the Workers; the drill did not create KV/container resources.

The writer here only handles dummy bytes and a fixture receipt. Before
production: integrate the existing namespace/job context, service binding
and separately provisioned runner identity; bind actual publisher
publication receipts to the stable job and reconcile uncertain writes.
Then verify against a disposable publication target and test controlled
Windows cold boot. This drill does not install or validate service startup
before PIN, change the existing converter, or deploy the real publisher.
