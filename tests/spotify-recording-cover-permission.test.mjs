import test from "node:test";
import assert from "node:assert/strict";
import {normalizeVerifiedPlaylist} from "../cloud/musicbox-sync/playlist-metadata-jobs.mjs";

const playlistId="0123456789ABCDEFGHIJKL";
const trackId="0123456789abcdefghijkl";
const playlistArt="https://i.scdn.co/image/PlaylistOnly";
const recordingArt="https://i.scdn.co/image/TrackOnly";
const source="approved-reader";
function fixture({coverAuthorized=true,trackAuthorization,trackCover=recordingArt}={}){
  return {
    id:playlistId, kind:"playlist", source, complete:true, total:3,
    link:`https://open.spotify.com/playlist/${playlistId}`,
    snapshotId:"upstream-revision", immutableRevisionProven:true, title:"Mix",
    cover:playlistArt, coverAuthorized,
    tracks:[
      {position:1,id:trackId,title:"Track",artists:["Artist"],album:"Album",durationMs:191122,cover:trackCover,
        ...(trackAuthorization===undefined?{}:{coverAuthorized:trackAuthorization})},
      {position:2,unavailable:true},
      {position:3,id:trackId,title:"Track",artists:["Artist"],album:"Album",durationMs:191122}
    ]
  };
}

test("playlist art permission does not authorize the recording's cover",()=>{
  for(const trackAuthorization of [undefined,false,"true"]){
    const plan=normalizeVerifiedPlaylist(fixture({trackAuthorization}),playlistId,source);
    assert.equal(plan.cover,playlistArt);
    assert.equal(plan.tracks[0].cover,"");
    assert.deepEqual(plan.tracks.map(({position,id})=>[position,id]),[[1,trackId],[2,undefined],[3,trackId]]);
  }
});

test("explicit recording cover permission is independent of playlist art permission",()=>{
  const plan=normalizeVerifiedPlaylist(fixture({coverAuthorized:false,trackAuthorization:true}),playlistId,source);
  assert.equal(plan.cover,"");
  assert.equal(plan.tracks[0].cover,recordingArt);
  assert.deepEqual(plan.tracks[1],{position:2,unavailable:true});
});

test("unapproved recording art is ignored, but approved art must still pass URL validation",()=>{
  const unexpected="https://example.test/unapproved";
  assert.equal(normalizeVerifiedPlaylist(fixture({trackCover:unexpected}),playlistId,source).tracks[0].cover,"");
  assert.throws(()=>normalizeVerifiedPlaylist(fixture({trackCover:unexpected,trackAuthorization:true}),playlistId,source),/Invalid cover/);
});
