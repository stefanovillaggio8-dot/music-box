# Animazioni Music Box

- **Eva**. Ricostruzione orizzontale 16:9 da 6,76 secondi del [Canvas Spotify della registrazione](https://open.spotify.com/track/29nqe5lhK8JmNcVXum7UuA). Mantiene lo sfondo, la mela con il serpente e la sfocatura laterale. Le iscrizioni, le corone frastagliate e i sigilli rossi sono disegnati per il loop e seguono le apparizioni osservate fotogramma per fotogramma. I simboli sono semitrasparenti per lasciare vedere lo sfondo durante le apparizioni.
- **Sintetico**. Montaggio orizzontale 16:9 da 5,4 secondi con la foto autentica [Kid Yugi.jpg](https://commons.wikimedia.org/wiki/File:Kid_Yugi.jpg) di Riccardobusato (CC0 1.0). Gli interni dell’auto, il garage, la portiera e gli stacchi VHS seguono il [Canvas Spotify](https://open.spotify.com/track/3NLdcu14EPntcZIn3mxSR7) come riferimento. Il ritratto usa i pixel del fotografo. Per questa registrazione è disponibile anche il [visual ufficiale](https://www.youtube.com/watch?v=umdg7hCEGI8).

I file contengono soltanto video.

## Scene in canvas

Il montaggio Music Box riprende il ritmo di 81 anteprime già associate alle registrazioni di Ste nell'[audit visivo](../audits/ste-canvas-visual-references-2026-11-24.json). Per alcuni brani di Kid Yugi include una seconda inquadratura originale. I riferimenti sono stati osservati attraverso le anteprime associate all'URI Spotify del brano e [la galleria Kid Yugi](https://www.canvasdownloader.com/artists/kid-yugi-pkca). Per le voci senza riscontro resta l'ambientazione del brano con il nuovo movimento della scena.

Per Lilith, Donna, Mostro, Per te che Lotto, Il Ferro di Čechov e Sentire La Musica la corrispondenza è stata verificata anche su più passaggi di audio, a partire dalle anteprime Spotify e dai file effettivi di Ste.

Il secondo atlante di Ste è richiesto soltanto quando parte una scena dei nuovi brani, tra cui NON MI RICONOSCO di MACE, Nessuna di Luchè e Prima che di nayt.

## Altri riferimenti Ste

- **QUANTO FORTE TI PENSAVO**. Display digitale blu con separatore intermittente.
- **Per una notte insieme**. Biglietti colorati con fiori e cuori si sovrappongono in un loop di sette secondi.
- **Star Shopping**. Titolo verticale tra bagliori argentati, in un loop di sette secondi.

35 brani usano le nuove scene dell’atlante, caricato al bisogno. I disegni e i fotogrammi sono stati creati per Music Box usando come riferimento i Canvas o le anteprime dei videoclip associati nell'audit.

## 6.766 · Nuove animazioni in 16:9 per Ste

I nove MP4 qui sotto sono montaggi originali Music Box, non copie dei Canvas ufficiali. I riferimenti sono stati osservati per inquadratura e atmosfera, senza incorporare riprese, ritratti o audio delle fonti. I tratti nitidi sono verso sinistra, con una sfumatura dietro al testo. Il Filmografo, Gym e gli sfondi già attivi non sono stati modificati.

| Brano | Loop | Riferimento |
| --- | --- | --- |
| Kid Yugi · Sintetico | Abitacolo, fari nel garage, specchietto. Bianco e nero con stacchi VHS, senza ritratti estranei. | [Canvas Spotify](https://open.spotify.com/track/3NLdcu14EPntcZIn3mxSR7) e [visual](https://youtu.be/umdg7hCEGI8) |
| Modà · Non è mai abbastanza | Portafinestra, luce calda e diffusione da pellicola. | [Videoclip](https://youtu.be/7NRQgnsKl9Q) |
| LP · Lost On You | Tenda retroilluminata, vetro freddo e movimento discreto. | [Versione importata](https://youtu.be/KDoTQrQ2Fhs) |
| Modà · Favola (Live) | Microfono vuoto, luci da palco e piccoli riflessi del pubblico. | [Versione live](https://youtu.be/deOUAFZP_Kk) |
| yungest Moonstar, Neffa, tha Supreme · uNa DiReZioNe giUsTa | Stratificazioni animate, arancio e sole disegnato. | [Visual di riferimento](https://youtu.be/T17CP3bU7Ds) |
| 3D e Nayt · Senza armi | Falena incisa su fondo scuro, con ali in movimento. | [Versione importata](https://youtu.be/wHblJtYzqus) e [sito di 3D](https://prodby3d.it/) |
| Antonello Venditti · Alta marea | Linea d'orizzonte e onde turchesi. | [Versione importata](https://youtu.be/Osxwh-qQLu4) |
| Coldplay · Fix You | Galleria notturna, punti luce caldi in prospettiva. | [Video ufficiale](https://www.coldplay.com/song/fix-you-video/) |
| Dominic Fike · WHITE KEYS | Cielo cobalto e montagne ocra, con piani in parallasse. | [Versione importata](https://youtu.be/75qIYkMUGVE) |

Riproducibilità: `python tools/render-ste-canvas-6766.py`. I loop sono H.264, 768×432, senza traccia audio; le corrispondenze cloud sono legate all'ID del video, non alla sola somiglianza del titolo. I Canvas personali già salvati continuano ad avere precedenza.

## 6.767 · Canvas esistenti su iPhone

- **Eva** sceglie in verticale un montaggio 2:3 (432×648, 5,83 s, 29 fps), dalla ricostruzione Music Box già pubblicata. Il soggetto resta intero e più grande, i sigilli sono più chiari e scorrono più rapidamente. In modalità testo il video resta un riflesso sfocato. La versione orizzontale è invariata.
- **QUANTO FORTE TI PENSAVO**, **Per una notte insieme**, **Star Shopping** e i nove loop 16:9 pubblicati in 6.766 hanno maschere per schermi verticali meno invasive. Nessun cambio a Il Filmografo, a Gym o ai Canvas personali.

Per rigenerare il montaggio verticale dal file orizzontale già nel repository:

```sh
ffmpeg -i immersive-loops/eva.mp4 \
  -vf 'crop=384:576:0:0,scale=432:648:flags=lanczos,eq=contrast=1.09:brightness=0.024:saturation=1.19:gamma=1.07,setpts=N/(29*TB)' \
  -an -c:v libx264 -preset slow -crf 20 -pix_fmt yuv420p -r 29 -movflags +faststart immersive-loops/eva-ritratto.mp4
```
