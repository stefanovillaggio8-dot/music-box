# Music Box: continuità del candidato playlist Spotify

Il candidato è integrato sulla versione pubblica senza cambiare la versione, i dati delle librerie, la configurazione Cloudflare o il convertitore. La nuova funzione resta spenta in produzione.

## Evidenza e confini

- Le quattro esecuzioni GitHub indicate nell'handoff sono riuscite. Le prime due hanno interrogato la pagina pubblica in QA; il terzo test ha messo metadati reali in una coda isolata da produzione; l'ultimo usa un lettore simulato e prova Worker e interfaccia. Le due letture coincidono ma non provano una revisione immutabile.
- Il lettore DOM di QA non è il metodo Embed citato nell'autorizzazione fornita. Non usarlo per una nuova lettura, né inserirlo nel Worker o usare il relativo secret di collaudo come soluzione operativa.
- In produzione il lettore deve essere un binding dedicato, abilitato esplicitamente solo per profili consentiti. Deve attestare link, origine, revisione effettiva, posizioni complete e copertina se autorizzata. Il link è il payload di ogni richiesta, non un secret. Una risposta sintetica o un hash locale non costituiscono una revisione Spotify.
- La copertina della playlist e quella di ciascuna registrazione richiedono attestazioni indipendenti del lettore fidato: `coverAuthorized: true` sull’elenco e, se consentito, su ogni singola riga. Una copertina senza attestazione viene omessa, non semplicemente accettata in base all’host.
- Il Worker non promuove i metadati a piano audio e non aggiunge una via parallela di pubblicazione. La vista usa il riscontro esatto e i permessi già presenti del profilo; in caso di conflitto, di file non verificato o di diritti ignoti, non copia né pubblica.

## Prove di regressione

- Test mirati: `node --test tests/spotify-verified-metadata.test.mjs tests/spotify-verified-reuse.test.mjs`.
- Smoke opzionale locale con Miniflare/workerd e Durable Object SQLite, provider sintetico e rete esterna respinta: `node tests/spotify-verified-workerd-smoke.mjs`. Dipendenza Miniflare 4.20260730.0. Il modulo può essere fornito tramite `MB_MINIFLARE_MODULE`.
- Smoke locale dell'interfaccia con Chromium, stessi isolamento e vincoli: `node tests/spotify-verified-browser-smoke.mjs`. Richiede Playwright e Chromium; `CHROMIUM_PATH` permette di indicare il binario.
- Nessun test rappresenta una conversione reale, un test su iPhone fisico, la consegna di notifiche push reali o un test a PC fisicamente spento.

## Condizioni per il rilascio

Prima un lettore consentito deve recuperare Barbamusica integralmente dal link originale senza login o Premium. Poi, sullo stesso piano verificato, servono le prove di disponibilità e licenza per ogni registrazione, il riuso delle sole copie autorizzate, la conferma di pubblicazione audio quando applicabile, e la playlist sincronizzata con ordine e duplicati. L'anteprima o una coda di soli metadati non bastano.
