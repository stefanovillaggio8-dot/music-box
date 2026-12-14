# Local-only Workerd fixture
Do not deploy. The fixed fake test credentials are public and cannot protect a network endpoint. The harness binds exclusively to loopback, uses a disposable data directory, and never opens a production host or repo.

Requires Node 24+ and the local Workerd 1.20261211.1 binary (Linux case tested, pin the platform package to that version and verify its registry integrity). From the repository root:

    WORKERD_BIN=/path/to/verified/workerd node --test tests/qa-musicbox-wake-local/test.mjs

The test deliberately kills and restarts **its own local child process**, not a service, to compare auto-response liveness with commit-acknowledged SQLite liveness, connection isolation, and recovery. No claims this is the production queue implementation.
