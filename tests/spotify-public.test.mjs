"use strict";
import test from "node:test";
import assert from "node:assert/strict";
import {readPublicSpotify,SpotifyPublicError} from "../cloud/musicbox-sync/spotify-public.mjs";

const track="4cOdK2wGLETKBW3PvgPWqT";
const playlists=["76psMBJ2hckeIVMvENeXez","2HFZ1BfFTMvJKMk4rjxEI7"];
const base="https://open.spotify.com";
const secrets={SPOTIFY_CLIENT_ID:"test-spotify-client",SPOTIFY_CLIENT_SECRET:"test-spotify-secret"};

test("official oEmbed does not turn a public playlist into a complete plan",async ()=>{
  const seen=[];
  const result=await readPublicSpotify(base+"/intl-it/playlist/"+playlists[0]+"?si=discard#top",secrets,
    {fetchImpl:async(url,options)=>{
      seen.push(url);
      assert.equal(options.redirect,"manual");
      assert(!options.headers.authorization);
      return Response.json({title:"Playlist",provider_name:"Spotify",html:"<iframe>not retained</iframe>",
        thumbnail_url:"https://mosaic.scdn.co/640/a",tracks:[{title:"Do not trust"}],total:10});
    }});
  assert.equal(new URL(seen[0]).searchParams.get("url"),base+"/playlist/"+playlists[0]);
  assert.equal(seen.length,1);
  assert.deepEqual(result,{kind:"playlist",id:playlists[0],url:base+"/playlist/"+playlists[0],title:"Playlist",
    cover:"https://mosaic.scdn.co/640/a",complete:false,total:null,tracks:[],method:"oembed",reason:"playlist-items-not-public"});
});

test("normalizes the Spotify track URI and never returns arbitrary thumbnails or embed HTML",async ()=>{
  const result=await readPublicSpotify("spotify:track:"+track,{}, {fetchImpl:async()=>Response.json({
    title:"Example",provider_name:"Spotify",thumbnail_url:"https://i.scdn.co.evil.example/a",html:"<img onerror=alert(1)>"
  })});
  assert.equal(result.kind,"track");assert.equal(result.cover,"");assert.equal(result.total,null);
  assert.equal(result.reason,"track-details-not-configured");
  assert(!("html" in result));
});

test("optional official track detail uses technical credentials only server-side and coalesces token calls",async ()=>{
  const seen=[];
  const auth={...secrets};
  const fetchImpl=async(url,options)=>{
    seen.push({url,headers:options.headers});
    if(url.endsWith("/api/token")){
      assert.equal(options.method,"POST");
      assert.equal(options.body,"grant_type=client_credentials");
      assert.equal(options.headers.authorization,"Basic "+btoa(auth.SPOTIFY_CLIENT_ID+":"+auth.SPOTIFY_CLIENT_SECRET));
      return Response.json({access_token:"x".repeat(32),expires_in:3600});
    }
    assert.equal(url,"https://api.spotify.com/v1/tracks/"+track);
    assert.equal(options.headers.authorization,"Bearer "+"x".repeat(32));
    return Response.json({id:track,name:"Original recording",type:"track",artists:[{name:"Artist"},{name:"Collaborator"}],
      album:{name:"Album",images:[{url:"https://i.scdn.co/image/safe"}]},duration_ms:212345,
      external_ids:{isrc:"GBAYE8700079"},preview_url:"https://p.scdn.co/audio"});
  };
  const result=await Promise.all(Array.from({length:3},()=>readPublicSpotify(base+"/track/"+track,auth,{fetchImpl})));
  assert.equal(seen.filter(x=>x.url.endsWith("/api/token")).length,1);
  assert.equal(result[0].method,"web-api");assert.equal(result[0].complete,true);assert.equal(result[0].total,1);
  assert.deepEqual(result[0].tracks[0],{position:1,id:track,title:"Original recording",artists:["Artist","Collaborator"],
    album:"Album",durationMs:212345,cover:"https://i.scdn.co/image/safe",isrc:"GBAYE8700079",url:base+"/track/"+track});
  assert(!JSON.stringify(result).includes(auth.SPOTIFY_CLIENT_SECRET));
  assert(!JSON.stringify(result).includes("preview_url"));
});

test("restricts domains and resource paths before network and degrades safely when service credentials fail",async ()=>{
  for(const s of ["https://open.spotify.com.bad.example/track/"+track, "http://open.spotify.com/track/"+track,
    base+"/embed/track/"+track,"https://user@open.spotify.com/track/"+track,base+"/artist/"+track]){
    await assert.rejects(readPublicSpotify(s,secrets,{fetchImpl:()=>assert.fail("invalid inputs must not initiate network")}),
      e=>e instanceof SpotifyPublicError&&e.status===400);
  }
  const seen=[];
  const r=await readPublicSpotify(base+"/track/"+track,{...secrets},{fetchImpl:async(url,o)=>{
    seen.push({url,auth:!!o.headers.authorization});
    return url.includes("accounts.spotify.com")
      ? new Response("",{status:401})
      : Response.json({provider_name:"Spotify",title:"Fallback"});
  }});
  assert.equal(r.reason,"track-details-unavailable");
  assert.deepEqual(seen.map(x=>x.auth),[true,false]);
  for(const status of [404,429,500]){
    await assert.rejects(readPublicSpotify(base+"/track/"+track,{},{fetchImpl:async()=>new Response("",{status})}),
      e=>e instanceof SpotifyPublicError&&e.status===(status===500?503:status));
  }
});

test("live official oEmbed: single track and two real playlists, without authentication",
  {skip:process.env.MB_LIVE_SPOTIFY_PUBLIC!=="1"},async ()=>{
    for(const [kind,id] of [["track",track],...playlists.map(p=>["playlist",p])]){
      const r=await readPublicSpotify(base+"/"+kind+"/"+id).catch(error=>{
        if(kind==="playlist"&&error instanceof SpotifyPublicError&&error.status===404)return null;
        throw error;
      });
      if(!r)continue; // Spotify may withhold a public preview altogether.
      assert.equal(r.method,"oembed");
      assert.equal(r.complete,false);
      assert.equal(r.total,null);
      assert.deepEqual(r.tracks,[]);
      assert(r.title);
    }
  });

const sampleTrack={uri:"spotify:track:"+track,title:"Song",subtitle:"Tyler, The Creator",duration:149000,
  entityType:"track",isPlayable:true,audioPreview:{url:"https://audio.example.invalid/private"}};
const page=(rows,id=playlists[0])=>'<script id="__NEXT_DATA__" type="application/json">'+
  JSON.stringify({props:{pageProps:{state:{data:{entity:{title:"Embed playlist",type:"playlist",
    uri:"spotify:playlist:"+id,trackList:rows}}}}}})+'</script>';
const html=s=>new Response(s,{headers:{"content-type":"text/html; charset=utf-8"}});
const playlistLink=base+"/playlist/"+playlists[0];

test("Cloudflare manual redirect mode keeps Spotify redirect destinations unfetched",async()=>{
 const observed=[];
 await assert.rejects(readPublicSpotify(base+"/playlist/"+playlists[0],{}, {fetchImpl:async(url,options)=>{
   assert.equal(options.redirect,"manual");
   observed.push(new URL(url).hostname);
   return new Response(null,{status:302,headers:{location:"https://example.test/never-fetch"}});
 }}),e=>e instanceof SpotifyPublicError&&e.status===503);
 assert.deepEqual(observed,["open.spotify.com"]);
});

test("a synthetic 20-row playlist cannot become complete or cause any request outside public oEmbed",async()=>{
  const seen=[];
  const rows=Array.from({length:20},(_,i)=>({...sampleTrack,title:"Synthetic song "+(i+1)}));
  const result=await readPublicSpotify(playlistLink+"?si=discard",secrets,{fetchImpl:async(url,init)=>{
    seen.push({url,credentials:init.credentials,hasAuth:Object.keys(init.headers).some(x=>x.toLowerCase()==="authorization")});
    // This is a local regression fixture only. It simulates the old HTML branch
    // succeeding without allowing the test to contact Spotify.
    if(new URL(url).pathname.startsWith("/embed/"))return html(page(rows));
    return Response.json({title:"20 points fixture",provider_name:"Spotify",trackList:rows,total:20,
      thumbnail_url:"https://i.scdn.co/image/safe"});
  }});
  assert.equal(result.method,"oembed");
  assert.deepEqual(seen,[{url:base+"/oembed?url="+encodeURIComponent(playlistLink),
    credentials:"omit",hasAuth:false}]);
  assert.equal(result.title,"20 points fixture");
  assert.equal(result.complete,false);
  assert.equal(result.total,null);
  assert.deepEqual(result.tracks,[]);
  assert.equal("trackCount" in result,false);
  assert.equal(JSON.stringify(result).includes("audio.example.invalid"),false);
});

test("playlist errors remain single unauthenticated oEmbed requests regardless of server credentials",async()=>{
  for(const [status,expected] of [[404,404],[429,429],[500,503]]){
    const paths=[];
    await assert.rejects(readPublicSpotify(playlistLink,secrets,{fetchImpl:async(url,init)=>{
      paths.push([new URL(url).pathname,init.headers.authorization]);
      return new Response(null,{status});
    }}),e=>e instanceof SpotifyPublicError&&e.status===expected);
    assert.deepEqual(paths,[["/oembed",undefined]]);
  }
});
