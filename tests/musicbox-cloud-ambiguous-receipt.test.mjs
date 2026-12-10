import assert from "node:assert/strict";
import { test } from "node:test";
import { execFile } from "node:child_process";
import childProcess from "node:child_process";
import { createHash } from "node:crypto";
import fs, { appendFileSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { syncBuiltinESMExports } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

const runner = fileURLToPath(new URL("../cloud/musicbox-sync/runner.mjs", import.meta.url));
const profile = "Fixture", id = "a".repeat(40), lease = "b".repeat(36), trackId = "b-track-42";
const bytes = Buffer.alloc(513, 10); // Only the upload/receipt seam is under test.
const digest = value => createHash("sha256").update(value).digest("hex");
const contract = "musicbox-lease-upload-v1";
const track = {
  position: 1, title: "Cylinder Five", artists: ["Chris Zabriskie"],
  album: "Cylinders", durationMs: 173592, id: "5RTePJhUghQZNhUF9MsI5a"
};
const attribution = {
  license: "CC-BY-4.0", licenseUrl: "https://creativecommons.org/licenses/by/4.0/",
  sourceUrl: "https://chriszabriskie.com/cylinders/", credit: "Chris Zabriskie",
  changes: "Converted to MP3; metadata added."
};

if (process.env.MB_RECEIPT_FIXTURE) {
  const { mode, calls, journal } = JSON.parse(process.env.MB_RECEIPT_FIXTURE);
  const record = (action, data) => appendFileSync(calls, JSON.stringify({ action, ...data }) + "\n");
  Object.defineProperty(process, "platform", { value: "linux" });
  fs.promises.statfs = async () => ({ bsize: 4096n, bavail: 5000000n });
  childProcess.spawn = () => { record("unexpected-conversion"); throw Error("Unexpected codec invocation"); };
  syncBuiltinESMExports();
  globalThis.fetch = async (href, request = {}) => {
    const url = new URL(href);
    if (url.hostname === "fixture.actions.githubusercontent.com") return Response.json({ value: "aaa.bbb.ccc" });
    if (url.pathname === "/health" && url.hostname.endsWith(".workers.dev")) {
      return Response.json({ scopedRunnerContract: contract, licensedCloudOidc: "v1" });
    }
    if (url.hostname === "musicbox-sync.stefanovillaggio8.workers.dev" && url.pathname === "/v1") {
      const { action, ...data } = JSON.parse(request.body);
      assert.equal(data.cloudBatch, "oidc-v1");
      assert.equal(data.profile, profile);
      record(action, data);
      if (action === "claim") return Response.json({ ok: true, job: { id, lease, kind: "manual-batch", recoverReceiptVersion: 2 } });
      assert.equal(data.id, id);
      assert.equal(data.lease, lease);
      if (action === "batch-read") {
        if (mode === "gateway") return new Response("<html>502 Bad Gateway</html>", { status: 502 });
        return Response.json({ ok: true, plan: { origin: "manual", total: 1 }, results: [null],
          tracks: [(mode === "review" || mode === "settle-unknown") ? { ...track, unavailable: true } : track], next: null });
      }
      if (action === "publisher-recover") {
        if (!existsSync(journal)) return Response.json({ ok: true, state: "missing" });
        const evidence = JSON.parse(readFileSync(journal, "utf8"));
        assert.deepEqual(evidence, { trackId, sha256: digest(bytes) });
        record("receipt-adopted", evidence);
        return Response.json({ ok: true, state: "published", result: { state: "published", trackId, attribution } });
      }
      if (action === "publish-grant") {
        assert.equal(data.sha256, digest(bytes));
        return Response.json({ ok: true, contract, token: "c".repeat(45), expires: Date.now() + 30000 });
      }
      if (action === "finish" && mode === "settle-unknown") {
        throw new DOMException("fixture timeout", "TimeoutError");
      }
      return Response.json({ ok: true });
    }
    if (url.hostname === "musicbox-dal-telefono.stefanovillaggio8.workers.dev" && url.pathname === "/aggiungi") {
      const phase = url.searchParams.get("phase");
      record("publisher-" + phase);
      assert.equal(request.headers["x-mb-upload-sha256"], digest(bytes));
      if (phase === "stage") {
        assert.deepEqual(Buffer.from(JSON.parse(request.body).content, "base64"), bytes);
        return Response.json({ ok: true, ticket: "d".repeat(32), until: Date.now() + 90000 });
      }
      assert.equal(request.body, "d".repeat(32));
      if (mode === "deny") return Response.json({ ok: false }, { status: 403 });
      assert.ok(["truncated", "missing-id"].includes(mode));
      assert.ok(!existsSync(journal), "native publisher must not be called twice");
      writeFileSync(journal, JSON.stringify({ trackId, sha256: digest(bytes) }));
      return mode === "truncated" ? new Response("{", { status: 200 }) : Response.json({ ok: true });
    }
    record("unexpected-fetch");
    throw Error("No source discovery, audio or readback fetch is allowed in this fixture");
  };
} else {
  async function fixture(t) {
    const root = await mkdtemp(join(tmpdir(), "mb-ambiguous-receipt-"));
    t.after(() => rm(root, { force: true, recursive: true }));
    const journal = join(root, "publisher-committed.json");
    const run = async (mode, cachedAudio = false) => {
      const dir = await mkdir(join(root, mode), { recursive: false }).then(() => join(root, mode));
      if (cachedAudio) {
        const jobs = join(dir, "jobs");
        await mkdir(jobs);
        await writeFile(join(jobs, digest(profile).slice(0, 16) + "-" + id + "-1.mp3"), bytes);
      } else {
        assert.deepEqual(await readdir(dir), []);
      }
      const calls = join(root, mode + ".jsonl");
      let outcome;
      try {
        outcome = await promisify(execFile)(process.execPath, ["--import", import.meta.url, runner,
          join(dir, "context.json"), "--cloud-oidc-once"], { timeout: 8000, windowsHide: true,
          env: { ...process.env, MB_RECEIPT_FIXTURE: JSON.stringify({ mode, calls, journal }),
            MUSICBOX_CLOUD_PROFILE: profile, GITHUB_ACTIONS: "true", GITHUB_REF: "refs/heads/main",
            GITHUB_REPOSITORY: "stefanovillaggio8-dot/music-box",
            ACTIONS_ID_TOKEN_REQUEST_URL: "https://fixture.actions.githubusercontent.com/token",
            ACTIONS_ID_TOKEN_REQUEST_TOKEN: "mock-envelope-value-not-a-secret" } });
        outcome.code = 0;
      } catch (error) { outcome = error; }
      const entries = (await readFile(calls, "utf8")).trim().split("\n").map(line => JSON.parse(line));
      assert.doesNotMatch(outcome.stdout, /Fixture|Cylinder|b-track-42|[a-f0-9]{40}|mock-envelope/);
      assert.ok(!entries.some(x => x.action.startsWith("unexpected-")));
      return { ...outcome, entries, finish: entries.filter(x => x.action === "finish") };
    };
    return { run, journal };
  }

  for (const mode of ["truncated", "missing-id"]) {
    test("committed 2xx " + mode + " finish reconciles on a fresh process without a second upload", async t => {
      const { run, journal } = await fixture(t);
      const first = await run(mode, true);
      assert.equal(first.code, 0, first.stderr);
      assert.equal(first.finish.length, 1);
      assert.equal(first.finish[0].ok, false);
      assert.equal(first.finish[0].retry, true);
      assert.ok(!first.entries.some(x => x.action === "batch-result"));
      assert.deepEqual(JSON.parse(await readFile(journal, "utf8")), { trackId, sha256: digest(bytes) });
      assert.match(first.stdout, /Music Box cloud outcome: retry-requested/);
      const second = await run("recover");
      assert.equal(second.code, 0, second.stderr);
      assert.deepEqual(second.entries.map(x => x.action), ["claim", "batch-read", "publisher-recover", "receipt-adopted", "finish"]);
      assert.equal(second.finish[0].ok, true);
      assert.match(second.stdout, /Music Box cloud outcome: published/);
    });
  }

  test("definitive publisher denial stays a terminal human review", async t => {
    const { run, journal } = await fixture(t);
    const denied = await run("deny", true);
    assert.equal(denied.code, 0, denied.stderr);
    assert.equal(denied.finish[0].ok, true);
    const result = denied.entries.find(x => x.action === "batch-result").result;
    assert.equal(result.state, "review");
    assert.match(result.detail, /403/);
    assert.equal(existsSync(journal), false);
    assert.match(denied.stdout, /Music Box cloud outcome: review/);
  });

  test("unavailable recording remains review without any publisher write", async t => {
    const { run } = await fixture(t);
    const reviewed = await run("review");
    assert.equal(reviewed.code, 0, reviewed.stderr);
    assert.equal(reviewed.finish[0].ok, true);
    assert.deepEqual(reviewed.entries.map(x => x.action), ["claim", "batch-read", "publisher-recover", "batch-result", "finish"]);
    assert.equal(reviewed.entries.find(x => x.action === "batch-result").result.state, "review");
    assert.match(reviewed.stdout, /Music Box cloud outcome: review/);
  });

  test("HTML 502 from the queue requests retry rather than final failure", async t => {
    const { run } = await fixture(t);
    const retry = await run("gateway");
    assert.equal(retry.code, 0, retry.stderr);
    assert.equal(retry.finish[0].ok, false);
    assert.equal(retry.finish[0].retry, true);
    assert.match(retry.stdout, /Music Box cloud outcome: retry-requested/);
  });

  test("never claims review or requeue when the queue settlement was not acknowledged", async t => {
    const { run } = await fixture(t);
    const uncertain = await run("settle-unknown");
    assert.equal(uncertain.code, 1, uncertain.stderr);
    assert.match(uncertain.stdout, /Music Box cloud outcome: settlement-unconfirmed/);
    assert.doesNotMatch(uncertain.stdout, /outcome: (?:review|published|retry-requested)/);
  });
}
