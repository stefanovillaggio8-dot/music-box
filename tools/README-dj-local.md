# Precalcolo Smart Mix da MP3 locali

Lo strumento esistente `dj-deep-index.py` accetta anche un lotto locale
di 1–75 file. Usa lo stesso analizzatore della pipeline pubblicata
(librosa 0.11, NumPy e un decoder MP3 disponibile), senza interrogare
Spotify o GitHub. Non invia audio e non scrive nella libreria.

```powershell
python tools/dj-deep-index.py --local-manifest "input.json" --output "dj-staging.json"
```

`input.json` è un elenco di oggetti con `key` (chiave esatta dell'indice,
per esempio `audio/songs/bassi/brano.mp3`), `sha` (Git blob SHA-1 atteso)
e `file` (percorso MP3 assoluto o relativo al manifest). Il comando
rifiuta un MP3 diverso da quello indicato, non pubblica nulla e non
sovrascrive i risultati di un altro lotto.

Il JSON di staging contiene solo l'identità delle registrazioni e dati musicali
misurati, non file audio o percorsi locali. Prima di incorporare risultati
nell'indice servito all'app, verificare gli hash e mantenere le prove di
transizione già presenti per ogni registrazione immutata. L'analisi di un
brano, da sola, non dimostra l'allineamento di una specifica coppia.
