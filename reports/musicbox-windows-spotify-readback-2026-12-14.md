# Music Box: verifica audio del runner Spotify su Windows

Data: 14 dicembre 2026. Base: music-box `43c057722d0e5324e1bfc4de4f1bddd552b06c4d`. Il runner di base ha lo stesso blob del candidato Spotify e del ramo di sincronizzazione ChatGPT.

## Risultato verificato

- Sul PC Windows, `MusicBoxSync` risulta avviato automaticamente e in esecuzione. Il task interattivo precedente è disabilitato. Coda e publisher rispondono su `/health` e dichiarano `musicbox-lease-upload-v1`; questa è una verifica in sola lettura.
- La nuova prova ha eseguito il vero Node Windows in modalità `--windows-service` e FFmpeg/FFprobe Windows con una registrazione di prova originale WAV. Coda, permesso di pubblicazione e risposte HTTP sono simulati in modo chiuso, con credenziali fittizie. Il servizio installato non è stato riavviato né sostituito.
- Prima della patch, un publisher che accettava il file bastava a far risultare l'importazione riuscita. Dopo la patch, il primo processo riceve l'accettazione ma incontra un 404 alla verifica del file e rinvia. Al riavvio del processo, prende la ricevuta dallo spool e verifica il digest del MP3 senza ripetere download, stage o pubblicazione. Conserva due posizioni riferite allo stesso MP3 e segnala separatamente una terza posizione non disponibile. Il MP3 si decodifica integralmente.
- Regressione mirata: 8 passati, 0 falliti, 1 prova facoltativa con Commons live esclusa di proposito. La prova gaming è simulata, non una sessione di gioco fisica.

Riproduzione della nuova regressione su Windows con Node e FFmpeg/FFprobe già installati:
```powershell
node --test tests/musicbox-windows-spotify-readback.test.mjs tests/musicbox-sync-runner.test.mjs
```

## Confini e integrazione successiva

La patch rinforza i batch già riconosciuti come `spotify-embed`; non innalza il limite dell'Embed. Nessun caricamento, download da Spotify, pubblicazione su catalogo reale, nuova sincronizzazione di un dispositivo o notifica effettiva è stato collaudato. Non è stato modificato il servizio installato, il catalogo, un profilo, Smart Mix o un ramo di ChatGPT.

Il candidato `48143ae1cab50e549538ea14b02da24cc5549280` conserva manifesti `spotify-verified` e revisioni, ma il runner e le autorizzazioni per singola posizione non accettano ancora questo tipo di batch. Non cambiare l'etichetta in manuale o Embed. La futura connessione richiede un lettore autorizzato dell'elenco completo e una capacità Windows esplicita, vincolata a profilo, revisione e singola posizione; vanno provati il recupero della pubblicazione dopo risposta persa, l'isolamento tra profili e il flusso avviato dal telefono. Nessun canale completo autorizzato per Barbamusica è stato verificato.
