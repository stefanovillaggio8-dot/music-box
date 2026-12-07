#!/usr/bin/env node
"use strict";

// Read-only review of non-Spotify artwork gaps. Never updates covers.json,
// app.js or the MP3s. Plain invocation (including old CI) does not use network.
const fs = require("node:fs/promises");
const path = require("node:path");

function fold(value) {
  return String(value || "").normalize("NFKC").toLowerCase().trim().replace(/\s+/gu, " ");
}
function norm(value) {
  return String(value || "").normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase()
    .replace(/\([^)]*(?:feat|ft|visual|official|audio)[^)]*\)/gi, " ")
    .replace(/[^a-z0-9]+/g, "");
}

function readCatalog(app, manifest) {
  const count = manifest?.brani;
  if (!Number.isSafeInteger(count) || count < 1 || !/^\d+\.\d+$/.test(manifest?.versione || "")) {
    throw Error("versione.json non valido");
  }
  const block = app.match(/^\s*const BUILTIN = \[\s*\r?\n([\s\S]*?)^\s*\];\s*$/m)?.[1];
  if (!block) throw Error("Catalogo non trovato");
  const rows = [];
  let comment = false;
  for (const raw of block.split(/\r?\n/)) {
    const line = raw.trim();
    if (comment || line.startsWith("/*")) { comment = !line.endsWith("*/"); continue; }
    if (!line || line.startsWith("//")) continue;
    // The catalog stores flat literal rows. Convert only unquoted keys,
    // leaving string literals intact; never execute application source.
    let entry;
    const keys = new Set();
    try {
      const json = line.replace(/"(?:[^"\\]|\\.)*"|([A-Za-z_$][\w$]*)\s*:/g, (match, key) => {
        if (!key) return match;
        if (keys.has(key)) throw Error("duplicate key");
        keys.add(key);
        return JSON.stringify(key) + ":";
      }).replace(/,\s*$/, "");
      entry = JSON.parse(json);
    } catch { throw Error("Riga del catalogo non valida"); }
    if (!entry || Array.isArray(entry) || !/^songs\/[A-Za-z0-9._-]+\.mp3$/i.test(entry.file || "") ||
        typeof entry.title !== "string" || !entry.title.trim() ||
        Object.values(entry).some(x => x !== null && typeof x === "object")) {
      throw Error("Riga del catalogo non valida");
    }
    rows.push(entry);
  }
  if (comment || rows.length !== count) throw Error("Attesi " + count + " brani, trovati " + rows.length);
  return rows;
}

function safeLocalCover(value) {
  return typeof value === "string" && /^(?:[\w-]+\/)*[\w.-]+\.(?:png|webp|jpe?g|avif)$/i.test(value) &&
    !value.split("/").some(part => part === "." || part === "..");
}
async function hasExistingCatalogCover(root, cover, access) {
  if (typeof cover !== "string") return false;
  try {
    const u = new URL(cover);
    if (u.protocol === "https:" && !u.username && !u.password) return true;
  } catch {}
  if (!safeLocalCover(cover)) return false;
  try { await access(path.resolve(root, cover)); return true; } catch { return false; }
}

async function candidateReport({songs, known, root, access = fs.access}) {
  if (!known || typeof known !== "object" || Array.isArray(known)) throw Error("covers.json non valido");
  const missing = new Map(), conflicts = new Set();
  for (const t of songs) {
    if (t.spotifyId || !t.artist || !t.title) continue;
    const key = norm(t.artist + " " + t.title);
    if (!key) continue;
    if (await hasExistingCatalogCover(root, t.cover, access)) continue;
    if (Object.hasOwn(known, key)) {
      const old = known[key];
      if (!old?.cover || fold(old.artist) !== fold(t.artist) || fold(old.title) !== fold(t.title)) conflicts.add(key);
      // Existing records are protected even when stale or uncertain.
      continue;
    }
    const record = missing.get(key);
    if (!record) missing.set(key, t);
    else if (fold(record.artist) !== fold(t.artist) || fold(record.title) !== fold(t.title)) conflicts.add(key);
  }
  return {candidates:[...missing].filter(([key]) => !conflicts.has(key)).map(([key,t]) =>
    ({key,title:t.title,artist:t.artist})), protectedConflicts:conflicts.size};
}

async function main(args = process.argv.slice(2), root = process.cwd()) {
  if (args.some(arg => arg !== "--dry-run")) throw Error("Uso: node tools/fill-other-covers.cjs [--dry-run]");
  const [app, manifest, covers] = await Promise.all(["app.js","versione.json","covers.json"].map(file =>
    fs.readFile(path.join(root,file), "utf8")));
  const version = JSON.parse(manifest), known = JSON.parse(covers);
  const songs = readCatalog(app, version);
  const report = await candidateReport({songs,known,root});
  return {readOnly:true, network:false, version:version.versione, catalogCount:songs.length,
    coverRecords:Object.keys(known).length, candidates:report.candidates.length,
    protectedConflicts:report.protectedConflicts, sample:report.candidates.slice(0,20)};
}

if (require.main === module) main().then(report => console.log(JSON.stringify(report,null,2)))
  .catch(e => { console.error(e.message); process.exitCode = 1; });
module.exports = {readCatalog,candidateReport,main};
