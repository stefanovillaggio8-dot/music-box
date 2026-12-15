"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const read = file=>fs.readFileSync(path.resolve(__dirname,"..",file),"utf8");
test("release JSON, displayed build, page assets and service worker share one version", ()=>{
  const {versione}=JSON.parse(read("versione.json"));
  assert.match(versione,/^\d+\.\d+$/);
  const stamp=versione.replace(".","");
  const app=read("app.js"),html=read("index.html"),sw=read("sw.js");
  assert.equal(app.match(/\bconst APP_VERSION\s*=\s*"([^"]+)"/)?.[1],versione);
  assert.equal(sw.match(/\bconst CACHE\s*=\s*"[^"]*-v(\d+)(?:-steoauth1)?"/)?.[1],stamp);
  for (const asset of ["app.js","style.css","upload-outbox.js","playlist-file.js","spotify-plan.js","mix-intelligente.js"]){
    const src=html.match(new RegExp(asset.replace(".","\\.")+'\\?v=([^"]+)'))?.[1]?.replaceAll("&amp;","&");
    assert.ok(src?.startsWith(stamp),"missing current HTML query for "+asset);
    assert.ok(sw.includes('"./'+asset+'?v='+src+'"'),"missing exact shell URL for "+asset);
  }
});
test("manual update uses one handler and forced navigation bypasses stale HTTP shell cache", ()=>{
  const app=read("app.js"),sw=read("sw.js");
  assert.match(app,/a\.textContent = "Aggiorna ora";\s*a\.addEventListener\("click", event => \{\s*event\.preventDefault\(\);\s*void _aggiornaMusicBoxDaVersione\(\);/);
  const entry=app.slice(app.indexOf("async function _aggiornaMusicBoxDaVersione"),app.indexOf('$("btnRefresh").addEventListener'));
  assert.doesNotMatch(entry,/caches\.delete|unregister\(|indexedDB\.deleteDatabase/);
  assert.match(entry,/worker\.postMessage\(\{ type:"SKIP_WAITING" \}\)/);
  assert.match(sw,/searchParams\.has\("forza"\)/);
  assert.match(sw,/fetchShellWithDeadline\(event\.request,forced\?9500:4500,\{reload:forced\}\)/);
});
