# Convertitore universale YouTube — laboratorio QA

**Non installato, non attivo in produzione.** Nessun endpoint di produzione, token, costo nuovo, task pianificato o modifica al servizio Windows. La destinazione è un catalogo su disco QA, non Music Box online. Non eseguire questo pilota con dati di produzione. Non contiene download di YouTube: i link identificano le registrazioni.

## Verifica prima dell'intervento
- `cloud/musicbox-sync/runner.mjs` (blob 37c76d245c3040a083c5a52825265a4867487803): già dispone di download autorizzato, FFmpeg, ricevute, progressione `batch-result`, lease e pubblicazione. Il publisher ha un URL di produzione fisso: per questo non viene avviato in questo laboratorio.
- `cloud/musicbox-sync/worker.mjs` (34f5de40df77eb49e82276ea277f156fea8057fe): profili autenticati via `PROFILE_TOKENS`, `cleanManualTrack` perde l'identità YouTube e la prova sorgente, piano a pagine da 6. Non chiamiamo `batch-result` dal client.
- Il pannello YouTube nel frontend attuale invia un URL alla volta, usa un backend diverso dal runner locale.
- Il checkpoint precedente `MusicBox_YouTube_Resolution_QA_20261221.zip` contiene un risolutore review-only con cinque profili fissi e provider di prova. Non lo modifichiamo.
- `converti.py` e `auto_sources.py` provengono dalla copia Andrea v2, derivata dal motore Damiano. Riutilizziamo conversione, FFprobe, verifica decodifica, hash, metadati, copertina e ricerca Wikimedia con prova di licenza. Le sole modifiche al motore sono totale dinamico, album/ISRC e protocol whitelist nella verifica. L'originale non cambia. Il suo vecchio comando CLI resta dedicato ad Andrea; il pilota chiama soltanto `convert_row`.

## Avvio (quando disponibile un ambiente di prova)
Python 3.10+, tkinter, FFmpeg e FFprobe già installati. Nessun download/installatore automatico. Copia `qa-config.example.json` come `qa-config.json` e apri `AVVIA_QA.bat`, oppure `python app.py`. Seleziona un profilo dal registro QA, incolla più link e conferma i diritti. `Converti / riprendi` verifica e pubblica ogni MP3 pronto nel catalogo QA isolato per profilo. Le posizioni originali continuano a figurare nel lotto, anche ripetute. Le righe sconosciute restano in review. Non usare dati reali non verificati.

Il registro QA è un file fidato amministrato dal collaudatore (non dati dichiarati dal client). Ogni chiave `recordings` è un video ID; ogni valore contiene `recordingId`, `title`, `artist`, `duration` (secondi), `profiles` (profili autorizzati); opzionalmente `album`, `isrc`, `audio` (percorso relativo al file config), `audioRights`, `audioSha256`, `cover`, `coverRights`, `coverSha256`. L'audio locale richiede hash e autorizzazione. `allowDiscovery:true` consente la ricerca del motore precedente su Wikimedia e metadata Apple (non download Apple); per difetto resta disattivata, nessuna richiesta esterna. Copertina con autorizzazione separata; se non disponibile, nessuna immagine non autorizzata. La prova locale non autentica un profilo Music Box reale.

## Integrazione ancora necessaria
- Collegare identità video/registrazione verificata al registro nativo autenticato, non usare titolo YouTube arbitrario come prova. In assenza del provider reale i 46 link Andrea non sono importabili automaticamente in questo pilota.
- Introdurre API native QA per profili e accesso, `recordingId` e prova sorgente persistenti attraverso `plan-create` / `plan-write` / lease. Non usare il piano manuale attuale perdendo prove. Adottare il journal/publisher nativo, con concessioni QA isolate e readback, e catalogo reale QA per riuso; non indirizzare questo pilota a produzione. Il motore Python locale non sostituisce il runner Windows installato.
- Il catalogo QA su disco usa ricevute e hash, non è un publisher Cloudflare. Il lock impedisce due conversioni simultanee nello stesso processo; avviare una sola istanza, nessuna garanzia multi-processo. Il registro conserva l'identità e la source receipt; non inferisce nuove corrispondenze da YouTube. Non vengono modificati i lavori Marlon.

## Test
`python -m unittest -v test_universal` crea audio e immagini originali temporanei, senza rete. Nessuna canzone reale o catalogo live viene toccato.
