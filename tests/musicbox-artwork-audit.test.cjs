"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const {readCatalog,candidateReport,main} = require("../tools/fill-other-covers.cjs");
const source = rows => "const BUILTIN = [\n" + rows.join("\n") + "\n];\n";
const line = (title, file) => "{ title: " + JSON.stringify(title) + ", file: " + JSON.stringify(file) + " },";
const manifest = {versione:"6.797",brani:2};

test("count comes from the release manifest, not the pre-1278 catalog", () => {
  const app = source([line('a fake field "profile: Ste" and closing ];', "songs/one.mp3"),line("Beta","songs/two.mp3")]);
  assert.equal(readCatalog(app, manifest).length,2);
  assert.throws(() => readCatalog(app,{...manifest,brani:3}), /Attesi 3 brani/);
  assert.throws(() => readCatalog(app,{...manifest,versione:""}), /versione\.json non valido/);
});

test("rejects malformed or executable rows and duplicate fields instead of evaluating them", () => {
  for (const row of [
    '{ title: "Hello", file: "songs/a.mp3", file: "songs/b.mp3" },',
    '{ title: (globalThis.auditRun = true), file: "songs/a.mp3" },',
    '{ title: "Outside", file: "songs/../else.mp3" },'
  ]) {
    assert.throws(() => readCatalog(source([row]),{versione:"6.797",brani:1}), /Riga/);
  }
  assert.equal(globalThis.auditRun,undefined);
});

test("inventory protects existing, Spotify, local and colliding cover records", async () => {
  const accessed = [];
  const report = await candidateReport({
    root:process.cwd(),
    known:{artsong:{title:"Different Song",artist:"Art",cover:"https://cover.example/protected.png"}},
    songs:[
      {title:"Song",artist:"Art"},
      {title:"Spotify",artist:"A",spotifyId:"id"},
      {title:"Working",artist:"A",cover:"images/art.webp"},
      {title:"Remote",artist:"A",cover:"https://cover.example/keep.webp"},
      {title:"Outside",artist:"A",cover:"../private.png"},
      {title:"Foo Bar",artist:"B"},
      {title:"Foobar",artist:"B"}
    ],
    access:async p=>{accessed.push(path.relative(process.cwd(),p));}
  });
  assert.deepEqual(accessed,[path.join("images","art.webp")]);
  assert.deepEqual(report.candidates,[{key:"aoutside",title:"Outside",artist:"A"}]);
  assert.equal(report.protectedConflicts,2);
});

test("default and explicit runs use no network and do not write any files", async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(),"mb-artwork-readonly-"));
  t.after(() => fs.rm(root,{recursive:true,force:true}));
  const files = {"app.js":source([line("A","songs/one.mp3"),line("B","songs/two.mp3")]),
    "versione.json":JSON.stringify(manifest),"covers.json":"{}\n"};
  await Promise.all(Object.entries(files).map(([name,value])=>fs.writeFile(path.join(root,name),value)));
  const old = globalThis.fetch;
  globalThis.fetch = () => { throw Error("Unexpected network access"); };
  try {
    assert.deepEqual(await main([],root),await main(["--dry-run"],root));
    await assert.rejects(main(["--apply"],root), /Uso/);
    assert.deepEqual((await fs.readdir(root)).sort(),Object.keys(files).sort());
    for (const [file,original] of Object.entries(files)) {
      assert.equal(await fs.readFile(path.join(root,file),"utf8"),original);
    }
  } finally { globalThis.fetch = old; }
});
