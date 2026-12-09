import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const source=readFileSync(process.env.ROOM_EDGE||new URL("../supabase/functions/musicbox-listen-together/index.ts",import.meta.url),"utf8");
const {stripTypeScriptTypes}=await import("node:module");
const executable=stripTypeScriptTypes(source);
const clone=structuredClone;
function fixture({photos=true}={}){
 const rows=new Map();
 let handler;
 const deno={env:{get:n=>n==="SUPABASE_URL"?"http://qa.invalid":"fixture-no-secret"},serve:fn=>{handler=fn}};
 const db=async(url,{method,body})=>{
  const q=new URL(url),id=q.searchParams.get("id")?.slice(3);
  if(q.hostname!=="qa.invalid")throw Error("Unexpected network");
  if(method==="POST"){
   const val=JSON.parse(body);
   const expires_at=new Date(Date.now()+43200000).toISOString();
   rows.set(val.id,{participants:[],library_profiles:null,...(photos?{room_avatars:null}:{}),expires_at,revision:1,...val}); return Response.json([val]);
  }
  if(method==="GET")return Response.json(rows.has(id)?[clone(rows.get(id))]:[]);
  if(method==="PATCH"){
   const current=rows.get(id);
   if(!current||q.searchParams.get("revision")?.slice(3)!==String(current.revision))return Response.json([]);
   Object.assign(current, JSON.parse(body));return Response.json([clone(current)]);
  }
  throw Error("Unexpected DB operation");
 };
 new Function("Deno","fetch",executable)(deno,db);
 const req=async payload=>{
  let r=await handler(new Request("http://room.invalid",{method:"POST",body:JSON.stringify(payload)}));
  return {status:r.status,...await r.json()};
 };
 return {req,rows};
}
const song=(profile,n)=>({profile,file:"songs/track-"+n+".mp3",title:"Track "+n,artist:"Fixture"});
const joinToken="a9".repeat(32);
async function host(f){
 const result=await f.req({action:"create",profile:"Ste",tracks:[song("Ste",1),song("Ste",2)],currentKey:"Ste:songs/track-1.mp3",playing:true,seconds:40});
 assert.equal(result.status,200);
 const room=await f.req({action:"state",id:result.id,token:result.hostToken});
 return {...result,room:room.room};
}
async function join(f,h,profile,tracks,token){
 return f.req({action:"join",id:h.id,token:h.guestToken,profile,tracks,joinToken:token});
}
test("a guest can join without shareable songs; retrying the same device does not take another seat",async()=>{
 const f=fixture(),h=await host(f);
 const a=await join(f,h,"Diego",[],joinToken);
 assert.equal(a.status,200);assert.equal(a.room.participants.length,2);
 assert.equal(a.room.playlist.length,2);assert.equal(a.room.playing,true);
 assert.equal(a.memberToken,joinToken);
 const b=await join(f,h,"Diego",[],joinToken);
 assert.equal(b.status,200);assert.equal(b.memberName,a.memberName);assert.equal(b.room.participants.length,2);
 const c=await join(f,h,"Diego",[],undefined);
 assert.equal(c.status,200);assert.equal(c.room.participants.length,3);
});
test("host can select Diego only, Ste + Diego, then Thomas; the actual current track respects the filter",async()=>{
 const f=fixture(),h=await host(f);
 const d=await join(f,h,"Diego",[song("Diego",3),song("Diego",4)],joinToken);
 assert.equal(d.status,200);
 const t=await join(f,h,"Thomas",[song("Thomas",5)],"cd".repeat(32));
 assert.equal(t.status,200);
 const control=async(token,command,room,extra={})=>f.req({action:"control",id:h.id,token,command,expectedRevision:room.revision,...extra});
 const change=(room,profiles,token=h.hostToken)=>control(token,"library-filter",room,{profiles});
 assert.equal((await change(t.room,["Diego"],d.memberToken)).status,403);
 assert.equal((await change(t.room,["Assente"])).status,400);
 let {room,status}=await change(t.room,["Diego"]);assert.equal(status,200);
 assert.deepEqual(room.libraryProfiles,["Diego"]);
 assert.equal(room.playlist[room.currentIndex].profile,"Diego");assert.equal(room.offset,0);assert.equal(room.playing,true);
 const next=await control(d.memberToken,"next",room);assert.equal(next.status,200);
 assert.equal(next.room.playlist[next.room.currentIndex].profile,"Diego");
 const forbidden=next.room.playlist.findIndex(x=>x.profile==="Thomas");
 assert.equal((await control(h.hostToken,"select",next.room,{index:forbidden})).status,400);
 assert.equal((await control(h.hostToken,"queue-add",next.room,{key:"Thomas:songs/track-5.mp3"})).status,400);
 ({room,status}=await change(next.room,["Ste","Diego"]));
 assert.equal(status,200);assert.deepEqual(room.libraryProfiles,["Ste","Diego"]);
 assert.equal(room.playlist[room.currentIndex].key,next.room.playlist[next.room.currentIndex].key);
 ({room,status}=await change(room,["Thomas"]));
 assert.equal(status,200);assert.equal(room.playlist[room.currentIndex].profile,"Thomas");
 const leave=await f.req({action:"leave",id:h.id,token:t.memberToken});
 assert.equal(leave.status,200);
 // The room already received this song. Leaving revokes the seat, not
 // tracks intentionally added to the room for its duration.
 assert.equal(leave.room.playing,true);
 assert.equal(leave.room.participants.includes("Thomas"),false);
 assert.equal((await f.req({action:"state",id:h.id,token:t.memberToken})).status,403);
 const continued=await control(h.hostToken,"next",leave.room);
 assert.equal(continued.status,200);
 ({room,status}=await change(continued.room,null));
 assert.equal(status,200);assert.equal(room.libraryProfiles,null);assert.equal(room.playlist.length,5);
});

const fiveProfiles=["Ste","Diego","Thomas","Damiano","Emanuele"];
const profileSubsets=Array.from({length:31},(_,i)=>fiveProfiles.filter((_,k)=>((i+1)&1<<k)!==0));
async function createGroup(as) {
 const f=fixture(),songsFor=p=>[song(p,11+fiveProfiles.indexOf(p)*2),song(p,12+fiveProfiles.indexOf(p)*2)];
 const tracks=songsFor(as);
 const h=await f.req({action:"create",profile:as,tracks,currentKey:as+":"+tracks[0].file,playing:true,seconds:18});
 assert.equal(h.status,200);
 const members=new Map();
 let room;
 for(const g of fiveProfiles.filter(p=>p!==as)){
  const device=("ab0123456789"[fiveProfiles.indexOf(g)]+"e").repeat(32);
  const a=await join(f,h,g,songsFor(g),device);
  assert.equal(a.status,200,g);members.set(g,a.memberToken);room=a.room;
 }
 assert.equal(room.participants.length,5);
 const control=(room,command,extra={},token=h.hostToken)=>
   f.req({action:"control",id:h.id,token,command,expectedRevision:room.revision,...extra});
 return {f,h,room,members,control};
}
for(const profile of fiveProfiles){
 test(profile+" host: all 31 selections across five contributed libraries",async()=>{
  const {f,h,room:start,members,control}=await createGroup(profile);
  let room=start;
  for(const scope of profileSubsets){
   const label=scope.join(", ");
   const selection=await control(room,"library-filter",{profiles:scope});
   assert.equal(selection.status,200,label);
   room=selection.room;
   assert.deepEqual(room.libraryProfiles,scope,label);
   assert.ok(scope.includes(room.playlist[room.currentIndex].profile),label);
   assert.equal(room.playlist.length,10,label+" shortened the original queue");
   assert.equal(room.playing,true,label+" unexpectedly paused the room");
   for(const a of ["next","previous","reshuffle"]){
    const res=await control(room,a);
    assert.equal(res.status,200,label+" "+a);
    room=res.room;
    assert.ok(scope.includes(room.playlist[room.currentIndex].profile),label+" "+a+" left scope");
   }
   for(const token of members.values()){
    const reading=await f.req({action:"state",id:h.id,token});
    assert.equal(reading.status,200,label);assert.deepEqual(reading.room.libraryProfiles,scope,label);
    assert.equal(reading.room.playlist[reading.room.currentIndex].key,room.playlist[room.currentIndex].key,label);
   }
  }
  const all=await control(room,"library-filter",{profiles:null});
  assert.equal(all.room.libraryProfiles,null);assert.equal(all.room.playlist.length,10);
 });
}

test("moving an upcoming track swaps its visible neighbor, not an item from a hidden library",async()=>{
 const {f,h,room,control}=await createGroup("Ste");
 const row=f.rows.get(h.id);
 // Keep everything real except the deterministic ordering used in this fixture.
 const key=(p,i)=>row.playlist.filter(t=>t.profile===p)[i].key;
 const p0=key("Ste",0),p1=key("Ste",1),d0=key("Diego",0),t0=key("Thomas",0);
 const pinned=[p0,d0,t0,p1];
 const byKey=new Map(row.playlist.map(x=>[x.key,x]));
 row.playlist=[...pinned.map(k=>byKey.get(k)),...row.playlist.filter(x=>!pinned.includes(x.key))];row.current_index=0;
 const selection=await control(room,"library-filter",{profiles:["Ste","Diego"]});
 assert.equal(selection.status,200);
 let eligible=selection.room.playlist.filter(x=>["Ste","Diego"].includes(x.profile)).map(x=>x.key);
 assert.deepEqual(eligible.slice(0,3),[p0,d0,p1]);
 const moved=await control(selection.room,"queue-move",{key:p1,delta:-1});
 assert.equal(moved.status,200);
 eligible=moved.room.playlist.filter(x=>["Ste","Diego"].includes(x.profile)).map(x=>x.key);
 assert.deepEqual(eligible.slice(0,3),[p0,p1,d0]);
 assert.equal(moved.room.playlist[2].key,t0,"hidden slot should not move");
});

test("owner absence does not hide a library whose tracks were already shared into this room",async()=>{
 const {f,h,room,members,control}=await createGroup("Ste");
 const departed=await f.req({action:"leave",id:h.id,token:members.get("Emanuele")});
 assert.equal(departed.status,200);
 assert.equal(departed.room.participants.includes("Emanuele"),false);
 assert.ok(departed.room.libraryChoices.includes("Emanuele"),"only already-queued Emanuele items should remain selectable");
 const selected=await control(departed.room,"library-filter",{profiles:["Emanuele"]});
 assert.equal(selected.status,200);
 assert.deepEqual(selected.room.libraryProfiles,["Emanuele"]);
 assert.equal(selected.room.playlist[selected.room.currentIndex].profile,"Emanuele");
 const item=selected.room.playlist.find(x=>x.profile==="Emanuele"&&x.key!==selected.room.playlist[selected.room.currentIndex].key);
 const removed=await control(selected.room,"queue-remove",{key:item.key});
 assert.equal(removed.status,200);
 const unshared=await control(removed.room,"queue-add",{key:item.key});
 assert.equal(unshared.status,400,"removed items of a former contributor may not be recovered from their profile");
 assert.equal((await control(removed.room,"library-filter",{profiles:["Assente"]})).status,400);
});

test("modern invitations issue a member token at join; state is scoped to the new member",async()=>{
 const f=fixture(),h=await host(f);
 const attempt=await f.req({action:"state",id:h.id,token:h.guestToken});
 assert.equal(attempt.status,403);
 assert.equal(attempt.room,undefined);
 const member=await join(f,h,"Diego",[song("Diego",3)],joinToken);
 assert.notEqual(member.memberToken,h.guestToken);
 const state=await f.req({action:"state",id:h.id,token:member.memberToken});
 assert.equal(state.status,200);
 assert.equal(state.role,"member");
 assert.equal(state.room.participants.length,2);
});

test("available track counts are unique and limited to the room; broadening its filter preserves playback",async()=>{
 const {f,h,room,control}=await createGroup("Ste");
 const expected=Object.fromEntries(fiveProfiles.map(profile=>[profile,2]));
 assert.deepEqual(room.libraryTrackCounts,expected,
   "each room library count is distinct by key, not queue plus catalog");
 const current=room.playlist[room.currentIndex].key;
 assert.equal(room.playing,true);
 const filtered=await control(room,"library-filter",{profiles:["Ste","Damiano"]});
 assert.equal(filtered.status,200);
 assert.equal(filtered.room.playlist[filtered.room.currentIndex].key,current);
 assert.equal(filtered.room.startedAt,room.startedAt);
 assert.equal(filtered.room.offset,room.offset);
 assert.equal(filtered.room.playing,true);
 assert.deepEqual(filtered.room.libraryTrackCounts,expected);
 const paused=await control(filtered.room,"pause");
 assert.equal(paused.room.playing,false);
 const all=await control(paused.room,"library-filter",{profiles:null});
 assert.equal(all.room.playlist[all.room.currentIndex].key,current);
 assert.equal(all.room.offset,paused.room.offset);
 assert.equal(all.room.playing,false);
 assert.equal(all.room.startedAt,null);
 // Metadata of a private account that has never been contributed is absent.
 assert.equal(Object.hasOwn(all.room.libraryTrackCounts,"Assente"),false);
 assert.equal((await f.req({action:"state",id:h.id,token:h.guestToken})).status,403);
});


const photo="data:image/jpeg;base64,/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAAoHBwgHBgoICAgLCgoLDhgQDg0NDh0VFhEYIx8lJCIfIiEmKzcvJik0KSEiMEExNDk7Pj4+JS5ESUM8SDc9Pjv/2wBDAQoLCw4NDhwQEBw7KCIoOzs7Ozs7Ozs7Ozs7Ozs7Ozs7Ozs7Ozs7Ozs7Ozs7Ozs7Ozs7Ozs7Ozs7Ozs7Ozs7Ozv/wAARCABIAEgDASIAAhEBAxEB/8QAHwAAAQUBAQEBAQEAAAAAAAAAAAECAwQFBgcICQoL/8QAtRAAAgEDAwIEAwUFBAQAAAF9AQIDAAQRBRIhMUEGE1FhByJxFDKBkaEII0KxwRVS0fAkM2JyggkKFhcYGRolJicoKSo0NTY3ODk6Q0RFRkdISUpTVFVWV1hZWmNkZWZnaGlqc3R1dnd4eXqDhIWGh4iJipKTlJWWl5iZmqKjpKWmp6ipqrKztLW2t7i5usLDxMXGx8jJytLT1NXW19jZ2uHi4+Tl5ufo6erx8vP09fb3+Pn6/8QAHwEAAwEBAQEBAQEBAQAAAAAAAAECAwQFBgcICQoL/8QAtREAAgECBAQDBAcFBAQAAQJ3AAECAxEEBSExBhJBUQdhcRMiMoEIFEKRobHBCSMzUvAVYnLRChYkNOEl8RcYGRomJygpKjU2Nzg5OkNERUZHSElKU1RVVldYWVpjZGVmZ2hpanN0dXZ3eHl6goOEhYaHiImKkpOUlZaXmJmaoqOkpaanqKmqsrO0tba3uLm6wsPExcbHyMnK0tPU1dbX2Nna4uPk5ebn6Onq8vP09fb3+Pn6/9oADAMBAAIRAxEAPwDBooor0T5YKKsWNjPqF0tvbpudupPRR6n2rp7PwbAmGvLhpTwdkY2r7jPUj8q5MRjKOH0m9ex14fB1sRrBadzkKK7/AP4RnR/+fP8A8iP/AI1Tu/B9nKS1tNJbkkfKfnUDHbPP61yRzfDydndfL/K51yyjExV1Z/P/ADscZRVzUtLudLnEVwo+YZV15Vvoap16kJxnFSi7pnmThKEnGSs0FFFFUQFWLGxn1C6W3t03O3Unoo9T7VXrr/BtnstZrxl5kbYhK9h1IPoSf/Ha5MZiPq9FzW/Q68Hh/rFZQe3U3bGxg0+1W3t02ovUnqx9T71Yoor4uUnJuUnqfaxiopRitAoooqSiOeCK6geCdA8bjDKe9efavpcul3rROp8piTE/Xcv19fWvRaxfFVn9p0gyquXt2DjC5OOhHsO5+lenluJdGsoPaR5eZYVVqLmviicLRRRX1x8iFd/4Z/5F+2/4H/6Ga4Cuz8H3Zl06W2YkmB8jgYCtzj8w3515ObxcsPddGv8AL9T1soko4mz6p/5/odDRRRXyh9YFFFFABVTVf+QRef8AXB//AEE1brJ8TXZtdFlCkhpiIgQAevXP4A1th4udaMV3RhiJKFGUn2ZwNFFFfdnwgVc0vUpdLvRcRANxtdT/ABL6e3SqdFTOEZxcZK6ZcJyhJSi7NHqEE8V1Ak8Dh43GVYd6krzrS9XudLnDxMWiz88RPyt/geOtdXZ+KtNucLKzW7nAxIPlyfcdh6nFfJ4nLa1F3guZH1eFzKjWVpvlkbVFVP7V07/n/tv+/wAv+NVLvxNpdqSomM7AgEQjd2656frXFHD1Zu0Yv7jtliKMFeUl95qO6xozuwVVGSxOABXA69qzare/LgQRErFgdR6n64H0o1bXrnVX28wwYx5StkH3Prz+VZdfR5fl/sP3lT4vyPnMwzD2/wC7p/D+YUUUV7B44UUUUAFFFFABRRRQAUUUUAFFFFAH/9k=";
test("room avatars are opt-in, tied to the authenticated seat, private, replaceable and do not reset playback",async()=>{
 const f=fixture(),h=await host(f);
 const a=await join(f,h,"Diego",[song("Diego",3)],joinToken);
 const b=await join(f,h,"Diego",[],"bc".repeat(32));
 const call=(token,data)=>f.req({id:h.id,token,...data});
 assert.equal(a.room.canShareAvatar,true);assert.deepEqual(a.room.participantAvatars,{});
 assert.equal((await call(h.guestToken,{action:"avatar",photo})).status,403);
 assert.equal((await call(a.memberToken,{action:"avatar",photo,profile:"Ste"})).status,400);
 for(const invalid of ["https://example.test/a.jpg","data:image/svg+xml;base64,abc=",
   "data:image/jpeg;base64,AAABAA==",photo.repeat(50),42]){
  assert.equal((await call(a.memberToken,{action:"avatar",photo:invalid})).status,400);
 }
 let x=await call(a.memberToken,{action:"avatar",photo});
 assert.equal(x.status,200);assert.equal(x.room.participantAvatars.Diego,photo);
 assert.equal(x.room.participantAvatars.Ste,undefined);
 assert.equal(x.room.startedAt,b.room.startedAt);
 assert.equal(x.room.currentIndex,b.room.currentIndex);
 assert.equal(x.room.playing,true);
 assert.deepEqual(x.room.libraryTrackCounts,b.room.libraryTrackCounts);
 const y=await call(b.memberToken,{action:"avatar",photo});
 assert.equal(y.room.participantAvatars["Diego #2"],photo);
 const gone=await call(a.memberToken,{action:"leave"});
 assert.equal(gone.room.participantAvatars.Diego,undefined);
 assert.equal(gone.room.participantAvatars["Diego #2"],photo);
 assert.deepEqual((await call(b.memberToken,{action:"avatar",photo:null})).room.participantAvatars,{});
 assert.equal((await call(a.memberToken,{action:"state"})).status,403);
 assert.equal((await call(h.hostToken,{action:"avatar",photo})).room.participantAvatars.Ste,photo);
 assert.deepEqual((await call(h.hostToken,{action:"leave"})).room.participantAvatars,{});
});
test("rooms still work when the deployment has no avatar column",async()=>{
 const f=fixture({photos:false}),h=await host(f);
 assert.equal(h.room.canShareAvatar,undefined);
 assert.equal((await f.req({action:"avatar",id:h.id,token:h.hostToken,photo})).status,409);
 assert.equal((await join(f,h,"Diego",[],joinToken)).status,200);
});

test("only an explicit host close ends playback and invalidates the room without deleting its queue",async()=>{
 const f=fixture(),h=await host(f);
 const a=await join(f,h,"Diego",[song("Diego",31)],joinToken);
 assert.equal(a.room.canCloseRoom,true);
 const initial=clone(f.rows.get(h.id));
 for(const token of [h.guestToken,a.memberToken]){
  assert.equal((await f.req({action:"close-room",id:h.id,token})).status,403);
 }
 assert.deepEqual(f.rows.get(h.id),initial,"a non-host cannot modify the room");
 const end=await f.req({action:"close-room",id:h.id,token:h.hostToken});
 assert.equal(end.status,200);assert.equal(end.closed,true);
 assert.equal(end.room,undefined,"no closed playlist data is sent");
 const closed=clone(f.rows.get(h.id));
 assert.deepEqual(closed.playlist,initial.playlist);
 assert.deepEqual(closed.participants,initial.participants);
 assert.equal(closed.expires_at,initial.expires_at);
 assert.equal(closed.playing,false);
 assert.equal(closed.started_at,null);
 assert.equal(closed.revision,initial.revision+1);
 assert.equal(closed.activity.at(-1).action,"close-room");
 for(const [action,token] of [["state",a.memberToken],["join",h.guestToken],["control",a.memberToken],
    ["state",h.hostToken],["host-sync",h.hostToken],["avatar",a.memberToken],["catalog",a.memberToken]]){
  const res=await f.req({action,id:h.id,token,profile:"Thomas",command:"play",photo:null,knownRevision:closed.revision});
  assert.equal(res.status,404,action);assert.equal(res.code,"ROOM_CLOSED",action);
  assert.match(res.error,/Room not found or expired/,"older clients also end their session");
  assert.equal(res.room,undefined);assert.equal(res.unchanged,undefined);
 }
 const stranger=await f.req({action:"state",id:h.id,token:"ff".repeat(32)});
 assert.equal(stranger.status,403);assert.equal(stranger.code,undefined);
 assert.ok((await f.req({action:"close-room",id:h.id,token:h.hostToken})).closed,"retry after an unreceived ack is idempotent");
 assert.deepEqual(f.rows.get(h.id),closed);
});
test("legacy leave remains compatible and polling never closes the room",async()=>{
 const f=fixture({photos:false}),h=await host(f);
 const a=await join(f,h,"Diego",[],joinToken);
 await f.req({action:"leave",id:h.id,token:h.hostToken});
 const state=await f.req({action:"state",id:h.id,token:a.memberToken});
 assert.equal(state.status,200);
 assert.equal(state.room.playing,true);
 assert.equal(state.room.canCloseRoom,true);
 assert.equal(f.rows.get(h.id).activity.at(-1).action,"leave");
});

test("joining mixes both contributed libraries immediately without replacing the current track or playback clock", async () => {
 const f=fixture();
 const a=[1,2,3,4,5].map(n=>song("Ste",n)),b=[21,22,23].map(n=>song("Diego",n));
 const h=await f.req({action:"create",profile:"Ste",tracks:a,currentKey:"Ste:songs/track-1.mp3",playing:true,seconds:40});
 assert.equal(h.status,200);
 const row=f.rows.get(h.id);
 row.playlist.sort((l,r)=>l.key.localeCompare(r.key));row.current_index=0;
 const before=(await f.req({action:"state",id:h.id,token:h.hostToken})).room;
 const d=await join(f,h,"Diego",b,"3a".repeat(32));
 assert.equal(d.status,200);
 const order=r=>[...r.playlist.slice(r.currentIndex),...r.playlist.slice(0,r.currentIndex)];
 assert.deepEqual(order(d.room).map(t=>t.profile),["Ste","Diego","Ste","Diego","Ste","Diego","Ste","Ste"]);
 assert.equal(order(d.room)[0].key,order(before)[0].key);
 assert.equal(d.room.offset,before.offset);assert.equal(d.room.startedAt,before.startedAt);assert.equal(d.room.playing,true);
 assert.equal(new Set(d.room.playlist.map(t=>t.key)).size,8);
 const hView=await f.req({action:"state",id:h.id,token:h.hostToken});
 assert.deepEqual(order(hView.room),order(d.room));
 const next=await f.req({action:"control",id:h.id,token:d.memberToken,command:"next",expectedRevision:d.room.revision});
 assert.equal(next.room.playlist[next.room.currentIndex].profile,"Diego");
});

test("selecting a pair balances only the selected profiles; repeating a filter preserves a manual next pick", async () => {
 const {f,h,room,members,control}=await createGroup("Ste");
 const row=f.rows.get(h.id), current=row.playlist[row.current_index];
 const priority=["Ste","Diego","Thomas","Damiano","Emanuele"];
 row.playlist=[current,...row.playlist.filter(t=>t.key!==current.key).sort((a,b)=>priority.indexOf(a.profile)-priority.indexOf(b.profile))];
 row.current_index=0;
 const hiddenBefore=row.playlist.flatMap((t,i)=>["Ste","Diego"].includes(t.profile)?[]:[[i,t.key]]);
 const r=await control(room,"library-filter",{profiles:["Ste","Diego"]});
 assert.equal(r.status,200);
 const visible=(room)=>[...room.playlist.slice(room.currentIndex),...room.playlist.slice(0,room.currentIndex)].filter(t=>["Ste","Diego"].includes(t.profile));
 assert.deepEqual(visible(r.room).map(t=>t.profile),["Ste","Diego","Ste","Diego"]);
 assert.deepEqual(r.room.playlist.flatMap((t,i)=>["Ste","Diego"].includes(t.profile)?[]:[[i,t.key]]),hiddenBefore);
 const pick=visible(r.room).find(t=>t.profile==="Ste"&&t.key!==current.key);
 const pinned=await control(r.room,"queue-add",{key:pick.key,position:"next"},members.get("Diego"));
 assert.equal(pinned.status,200);
 const again=await control(pinned.room,"library-filter",{profiles:["Diego","Ste"]});
 assert.equal(again.status,200);assert.equal(visible(again.room)[1].key,pick.key);
 const shuffled=await control(again.room,"reshuffle");
 assert.equal(shuffled.status,200);
 assert.deepEqual(visible(shuffled.room).map(t=>t.profile),["Ste","Diego","Ste","Diego"]);
 assert.equal(visible(shuffled.room)[0].key,current.key);
});
