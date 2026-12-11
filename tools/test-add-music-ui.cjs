"use strict";
const assert = require("node:assert/strict");
const fs = require("node:fs");
const html = fs.readFileSync("index.html","utf8"), app=fs.readFileSync("app.js","utf8"), css=fs.readFileSync("style.css","utf8");
for (const id of ["fab","fabMenu","fabChiudi","fabImporta","fabYouTube","fabSpotify","fabGuide",
  "fabCercaTitolo","fabProfiloNome","btnAggiungiMusica","btnImport","btnSpotify","btnAiuto"]) {
  assert.equal((html.match(new RegExp('id="' + id + '"',"g"))||[]).length,1,id + " assente o duplicato");
}
assert(html.includes("File audio dal telefono"),"File non distinguibile");
assert(html.includes('id="ytImportaFile"'),"Manca importazione diretta da File nel pannello YouTube");
assert(html.includes('Samplecut — conversione direttamente sul server'),"Motore cloud Samplecut non visibile nel pannello YouTube");
assert(html.includes('Samplecut: importazione automatica online'),"Samplecut non visibile nel menu +");
assert(!html.includes('https://cobalt.tools/'),"Il vecchio link Cobalt non deve comparire come percorso principale");
assert(html.includes("non devi salvare nessun file nell'app File"),"Manca spiegazione import cloud senza memoria iPhone");
assert(app.includes('$("ytImportaFile").addEventListener("click"') && app.includes("fileInput.click();"),"Scelta file non collegata");
assert(css.includes(".yt-file-fallback-actions") && css.includes(".fab-file-walkthrough"),"Stili non presenti");

assert(html.includes("Riconosci titoli da uno screenshot"),"Screenshot confuso con MP3");
assert(html.includes("La pubblicazione online riesce solo") || html.includes("La pubblicazione online riesce solo"),
  "Manca avviso sulla pubblicazione");
assert(html.includes("non significa") && html.includes("MP3"),"Spiegazioni import incomplete");
assert(app.includes('const prof = $("fabProfiloNome")') && app.includes("prof.textContent = profile"),"Profilo del menu non dinamico");
assert(app.includes('$("btnAggiungiMusica").addEventListener'),"Azione menu Altro non collegata");
const spotifyMenuMarker='$("fabSpotify").addEventListener("click", () => {';
const spotifyGuideMarker='$("fabGuide").addEventListener("click"';
const spotifyStart=app.indexOf(spotifyMenuMarker), spotifyEnd=app.indexOf(spotifyGuideMarker,spotifyStart);
assert(spotifyStart>=0 && spotifyEnd>spotifyStart,"Spotify non collegato");
function openSpotifyMenu(paired){
  let click, closes=0, cloud=0, legacy=0, focus=0;
  const form={hidden:true}, panel={open:false};
  const controls={fabSpotify:{addEventListener(type,fn){assert.equal(type,"click");click=fn;}},
    pcSpotifyLink:{focus(){focus++;}},pcSpotifyForm:form,pcSyncPanel:panel,cloudPanel:{},
    btnSpotify:{click(){legacy++;}}};
  const evaluate=new Function("$","LS","_pcKey","profile","_chiudiFabMenu","_apriCloudSetup",app.slice(spotifyStart,spotifyEnd));
  evaluate(id=>controls[id],{get:()=>paired?"paired":""},name=>name,"Fixture",()=>closes++,()=>cloud++);
  click();
  return {closes,cloud,legacy,focus,hidden:form.hidden,open:panel.open};
}
assert.deepEqual(openSpotifyMenu(true),{closes:1,cloud:1,legacy:0,focus:1,hidden:false,open:true});
assert.deepEqual(openSpotifyMenu(false),{closes:1,cloud:0,legacy:1,focus:0,hidden:true,open:false});
assert(app.includes('$("fabGuide").addEventListener') && app.includes("_apriAiuto()"),"Guida non collegata");
assert(css.includes(".fab-sheet-options") && css.includes(".aiuto-guida-grid"),"Stili menu/guida assenti");
assert(!app.includes('await caches.delete('),"Cancellazione non sicura trovata nel lettore");
console.log("OK: aggiunta da File/YouTube/Spotify, profilo attivo, aiuto, menu coerenti");
