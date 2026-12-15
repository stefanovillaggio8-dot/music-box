import {test} from "node:test";
import assert from "node:assert/strict";
import {normalizeVerifiedPlaylist} from "../cloud/musicbox-sync/playlist-metadata-jobs.mjs";

const id="0123456789ABCDEFGHIJKL",trackId="MLKJIHGFEDCBA987654321";
const cover="https://i.scdn.co/image/testRecordingCover";
const source="authorized-fixture";
function input(row={}, playlist={}){
  return {id,kind:"playlist",link:"https://open.spotify.com/playlist/"+id,source,
    snapshotId:"source-snapshot",complete:true,immutableRevisionProven:true,title:"Fixture",total:1,
    tracks:[{id:trackId,position:1,title:"Recording",artists:["Artist"],album:"Album",durationMs:120000,...row}],
    ...playlist};
}
test("a track image is kept only for an explicitly authorized recording",()=>{
  for(const flag of [undefined,false,"true"]){
    assert.equal(normalizeVerifiedPlaylist(input({cover,coverAuthorized:flag}),id,source).tracks[0].cover,"");
  }
  assert.equal(normalizeVerifiedPlaylist(input({cover,coverAuthorized:true}),id,source).tracks[0].cover,cover);
});
test("an unauthorized malformed image cannot block verified metadata",()=>{
  assert.equal(normalizeVerifiedPlaylist(input({cover:"https://example.invalid/a"}),id,source).tracks[0].cover,"");
  assert.throws(()=>normalizeVerifiedPlaylist(input({cover:"https://example.invalid/a",coverAuthorized:true}),id,source));
});
test("an exact QA UI handoff cannot become a production plan",()=>{
  assert.throws(()=>normalizeVerifiedPlaylist(input({}, {qaOnly:true,publicationAuthorized:false,
    verification:"two-pass-public-ui-agreement"}),id,source),/Unverified provider result/);
});
test("an explicitly nonpublishable read cannot be queued even when revision is valid",()=>{
 assert.throws(()=>normalizeVerifiedPlaylist(input({}, {publicationAuthorized:false}),id,source),/Unverified provider result/);
});
