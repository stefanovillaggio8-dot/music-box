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

## Native publishing + real GitHub readback (separate drill)

The earlier remote two-Worker drill uses a deliberately dummy writer. This
secondary staging drill runs the recovered deployed `catalog-blob-resume-7`
publisher module in a local Node process, rather than deploying the native
publisher source or copying its credentials. The signing, queue revalidation,
scoped publisher ingress and test ledger execute locally; the native GitHub
blob, tree, commit, contents update, and byte readback use the real GitHub API.

On the authorized Windows PC use the protected, previously recovered source
bundle (never add that bundle or a credential to Git) and the existing signed-in
GitHub CLI. Opt in by setting `MB_NATIVE_STAGE_RUN=YES-STAGING-ONLY`. Set
`MB_NATIVE_PUBLISHER_SOURCE` to the protected bundle's absolute path and execute
`node cloud/musicbox-sync/staging/native-publisher-drill.mjs` with FFmpeg on PATH.
The script refuses all other upstream requests and translates the native
publisher's two virtual repository targets to two random orphan staging refs
containing fixtures only. The live main ref is read for an invariant, never
a write target. The test removes the precisely matched refs in a finally block.

Observed: one 6,536-byte locally synthesized MP3, one blob preparation, one
audio ref commit, one catalog update, identical stage/finish receipts on
retry, native duplicate detection on repeat, matching SHA-256 and Git blob
identity on readback, and a successful full FFmpeg decode. Both temporary
refs returned HTTP 404 after cleanup; main did not change.
The test did not use an iPhone, run at Windows boot, activate a production
capability, or validate automatic durable reconciliation in production.

Optional failure drill: set `MB_NATIVE_STAGE_FAULT=LOSE-AUDIO-ACK`. It discards
the successful GitHub response after the isolated audio ref update and checks
that the scoped route refuses to repeat an uncertain write. After independently
checking the audio SHA-256 and unchanged catalog, a local operator-side native
replay fills the missing catalog reference without uploading or committing the
audio again. This is a staged manual recovery proof, not an installed automatic
reconciler; the isolated ledger remains fail-closed.
