import test from "node:test";
import assert from "node:assert/strict";
import { pinnedLicensedProof, pinnedLicensedSeed, pinnedLicensedSource } from "../cloud/musicbox-sync/licensed-audio-policy.mjs";

const exact = { id: "3DaGnKmAAmyZGIbC0KjmxT", isrc: "USUAN1400037", title: "Carefree", artists: ["Kevin MacLeod"], album: "Calming", durationMs: 205139 };

test("Spotify row with the creator's exact verified ISRC resolves to its exact source", () => {
  const resolved = pinnedLicensedSource(exact, {verified: true});
  assert.ok(resolved);
  assert.equal(resolved.license, "CC-BY-4.0");
  assert.equal(resolved.url, "https://incompetech.com/music/royalty-free/mp3-royaltyfree/Carefree.mp3");
  assert.equal(pinnedLicensedProof(resolved, { spotifyId: exact.id }), true);
  assert.equal(pinnedLicensedProof({ ...resolved, sha256: "0".repeat(64) }, { spotifyId: exact.id }), false);
});

test("unknown ISRC, missing ID, another edition, or an unverified legacy seed fails closed", () => {
  for (const patch of [
    { isrc: "USUAN1400038" }, { isrc: "" }, { id: "" }, { id: "2aAV6kGpLr2Ae9QG41W5B9" },
    { album: "Light (Lighter Faire)" }, { durationMs: 203000 }, { unavailable: true }
  ]) assert.equal(pinnedLicensedSource({ ...exact, ...patch }, {verified: true}), null);
  assert.equal(pinnedLicensedSeed(exact.id), null);
  assert.equal(pinnedLicensedSource(exact), null);
  assert.ok(pinnedLicensedSource({ id: "5RTePJhUghQZNhUF9MsI5a", ...pinnedLicensedSeed("5RTePJhUghQZNhUF9MsI5a") }));
  assert.equal(pinnedLicensedSource({
    id: "5RTePJhUghQZNhUF9MsI5a", ...pinnedLicensedSeed("5RTePJhUghQZNhUF9MsI5a"), isrc: exact.isrc
  }), null);
});
