import assert from "node:assert/strict";
import { test } from "node:test";
import { createSpotifyAuthorizedReader } from "../cloud/musicbox-sync/spotify-authorized-reader.mjs";
import { normalizeVerifiedPlaylist } from "../cloud/musicbox-sync/playlist-metadata-jobs.mjs";

const id="p".repeat(22), trackId="t".repeat(22), newId="n".repeat(22);
const cover="https://i.scdn.co/image/abc123", entryCover="https://i.scdn.co/image/def456";
const profile="QA", link="https://open.spotify.com/playlist/"+id;
const endpoint="https://api.spotify.com/v1/playlists/"+id;
const scope=["playlist-read-private"];
const grant=(override={})=>({profile,subject:"spotify-subject",grantId:"fixture-grant",
  accessToken:"fixture-valid",scopes:scope,...override});
const rights=(override={})=>({metadata:true,transfer:true,retention:true,expectedOwnerId:"spotify-owner",...override});
const request={profile,id,link};
const row=(extra={})=>({item:{id:trackId,uri:"spotify:track:"+trackId,type:"track",
  name:"Titolo - versione originale",artists:[{name:"Artista Uno"},{name:"Artista Due"}],
  album:{name:"Album Originale",images:[{url:entryCover}]},duration_ms:212345,
  external_ids:{isrc:"ITABC2600012"},...extra},is_local:false});
const next=(offset,pl=id)=>"https://api.spotify.com/v1/playlists/"+pl+"/items?offset="+offset+"&limit=100&additional_types=track%2Cepisode";
const json=(obj,status=200,headers={})=>Response.json(obj,{status,headers});
function setup({
  entries=[row()], grantAt=()=>grant(), refreshed, policy=()=>rights(), getPage, getHeader, getResponse
}={}){
  const calls=[], tokens=[], refreshes=[], approvals=[];
  let heads=0;
  const reader=createSpotifyAuthorizedReader({profile,
    tokenSource:{get:async input=>{tokens.push(input);return grantAt(input)},
      ...(refreshed?{refresh:async input=>{refreshes.push(input);return refreshed(input)}}:{})},
    authorize:async input=>{approvals.push(input);return policy(input)},
    fetcher:async (url,opts)=>{
      const u=new URL(url);
      assert.equal(u.origin,"https://api.spotify.com");
      assert.equal(opts.redirect,"manual");
      assert.equal(opts.credentials,"omit");
      assert.equal(opts.method,"GET");
      const auth=new Headers(opts.headers).get("Authorization");
      calls.push({url:u.href,auth});
      const override=getResponse?.(u,auth);
      if(override)return override;
      if(u.pathname===new URL(endpoint).pathname){
        const header={id,type:"playlist",name:"Barbamusica (fixture) — titolo esatto",
          owner:{id:"spotify-owner"},snapshot_id:"snapshot-1234",items:{total:entries.length},images:[{url:cover}]};
        return json(getHeader?.(header,++heads)??header);
      }
      assert.equal(u.pathname,new URL(endpoint).pathname+"/items");
      const offset=Number(u.searchParams.get("offset")??0);
      assert.equal(u.searchParams.get("additional_types"),"track,episode");
      const items=entries.slice(offset,offset+100);
      const page={offset,limit:100,items,total:entries.length,
        next:offset+items.length<entries.length?next(offset+items.length):null};
      return json(getPage?.(page,offset)??page);
    }
  });
  return {reader,calls,tokens,refreshes,approvals,run:(input=request)=>reader.getVerifiedPlaylist(input)};
}
test("reads 125 raw positions in source order without collapsing repeated recordings",async()=>{
  const entries=Array.from({length:125},()=>row());
  entries[1]=null;
  entries[2]={item:{type:"episode"}};
  entries[3]={...row(),is_local:true};
  entries[4]=row({is_playable:false});
  entries[5]=row({linked_from:{id:newId}});
  entries[100]={track:row().item}; // Legacy field, still source slot 101.
  const h=setup({entries});
  const data=await h.run();
  assert.equal(data.total,125);
  assert.equal(data.snapshotId,"snapshot-1234");
  assert.equal(data.title,"Barbamusica (fixture) — titolo esatto");
  assert.deepEqual(data.tracks.slice(1,6),[2,3,4,5,6].map(position=>({position,unavailable:true})));
  assert.deepEqual(data.tracks.map(t=>t.position),Array.from({length:125},(_,i)=>i+1));
  assert.equal(data.tracks[0].id,data.tracks[100].id);
  assert.equal(data.tracks[124].id,trackId);
  assert.equal(h.calls.length,4);
  assert.equal(h.calls[0].url,h.calls[3].url);
  assert.equal(h.calls[2].url,next(100));
  assert.equal(normalizeVerifiedPlaylist(data,id,data.source).total,125);
});
test("playlist and per-track art require independent explicit approval",async()=>{
  for(const [a,b] of [[false,false],[true,false],[false,true],[true,true]]){
    const h=setup({policy:()=>rights({playlistCover:a,trackCovers:b})}), data=await h.run();
    assert.equal(data.cover,a?cover:"");
    assert.equal(data.coverAuthorized,a);
    assert.equal(data.tracks[0].cover,b?entryCover:"");
    assert.equal(data.tracks[0].coverAuthorized,b);
  }
  const h=setup({entries:[row({album:{name:"Album",images:[{url:"https://others.invalid/image/a"}]}})],
    policy:()=>rights({playlistCover:"true",trackCovers:true})});
  const data=await h.run();
  assert.equal(data.cover,"");
  assert.equal(data.tracks[0].cover,"");
});
test("no request with mismatched profile, missing scope, or insufficient transfer or retention rights",async()=>{
  const h=setup();
  await assert.rejects(h.run({...request,profile:"other"}),{code:"invalid-request"});
  await assert.rejects(h.run({...request,link:link+"?ignored=1"}),{code:"invalid-request"});
  assert.equal(h.tokens.length,0);
  assert.equal(h.calls.length,0);
  for(const alternative of [
    setup({grantAt:()=>null}),
    setup({grantAt:()=>grant({profile:"other"})}),
    setup({grantAt:()=>grant({scopes:["user-read-private"]})}),
    setup({policy:()=>rights({transfer:false})}),
    setup({policy:()=>rights({retention:false})})
  ]){
    await assert.rejects(alternative.run(),{code:"not-authorized"});
    assert.equal(alternative.calls.length,0);
  }
});
test("one 401 refreshes only the originally authorized profile and grants",async()=>{
  const h=setup({refreshed:()=>grant({accessToken:"fixture-rotated"}),
    getResponse:(u,auth)=>auth==="Bearer fixture-valid"?json({},401):null});
  assert.equal((await h.run()).total,1);
  assert.deepEqual(h.refreshes,[{profile,subject:"spotify-subject",grantId:"fixture-grant"}]);
  assert.equal(h.calls[1].auth,"Bearer fixture-rotated");
  const changed=setup({refreshed:()=>grant({subject:"wrong-spotify-account",accessToken:"fixture-rotated"}),
    getResponse:()=>json({},401)});
  await assert.rejects(changed.run(),{code:"not-authorized"});
  assert.equal(changed.calls.length,1);
  const twice=setup({refreshed:()=>grant({accessToken:"fixture-rotated"}),getResponse:()=>json({},401)});
  await assert.rejects(twice.run(),{code:"spotify-unauthorized"});
  assert.equal(twice.refreshes.length,1);
  assert.equal(twice.calls.length,2);
});
test("does not refresh or redirect for 403, 429, and redirections",async()=>{
  for(const [status, code] of [[403,"spotify-forbidden"],[429,"spotify-rate-limited"],[302,"unexpected-response"]]){
    const h=setup({refreshed:()=>grant(),getResponse:()=>json({},status,{Location:"https://other.invalid", "Retry-After":"9"})});
    await assert.rejects(h.run(),error=>error.code===code&&(status!==429||error.retryAfter===9));
    assert.equal(h.calls.length,1);
    assert.equal(h.refreshes.length,0);
  }
});
test("never follows wrong playlist ID, incorrect offset, credentials, or origin in next",async()=>{
  for(const value of [next(100,"x".repeat(22)),next(99),next(100).replace("api.spotify.com","api.spotify.com@elsewhere.invalid"),
    next(100).replace("api.spotify.com","evil.invalid"),next(100)+"&offset=0",
    next(100).replace("additional_types=track%2Cepisode","additional_types=track")]){
    const h=setup({entries:Array.from({length:125},()=>row()),getPage:page=>({...page,next:value})});
    await assert.rejects(h.run(),{code:"invalid-page"});
    assert.equal(h.calls.length,2);
  }
});
test("rejects premature terminal page, inconsistent totals, and changing snapshots/titles",async()=>{
  const a=setup({entries:Array.from({length:125},()=>row()),getPage:page=>({...page,next:null})});
  await assert.rejects(a.run(),{code:"invalid-page"});
  for(const patch of [{total:2},{offset:1},{limit:1},{next:undefined}]){
    const b=setup({getPage:page=>({...page,...patch})});
    await assert.rejects(b.run(),{code:"invalid-page"});
  }
  for(const patch of [{snapshot_id:"different"},{name:"changed"},{items:{total:2}}]){
    const c=setup({getHeader:(header,n)=>n===2?{...header,...patch}:header});
    await assert.rejects(c.run(),{code:"playlist-changed"});
  }
});
test("owner guard and inaccessible playlist fail before any item read",async()=>{
  const denied=setup({getHeader:header=>({...header,owner:{id:"other"}})});
  await assert.rejects(denied.run(),{code:"not-authorized"});
  assert.equal(denied.calls.length,1);
  const editorial=setup({getHeader:header=>({...header,items:undefined})});
  await assert.rejects(editorial.run(),{code:"inaccessible-playlist"});
  assert.equal(editorial.calls.length,1);
});
