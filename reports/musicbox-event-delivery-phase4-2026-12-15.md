# Music Box — fase 4: consegna durevole, senza allungare il controllo di sicurezza

Candidato Windows/Worker: base fase 2 `5413f6e7ebbcb7a91d43cc8941312143cc88d3c5`. Non eredita il tentativo fase 3 dei 70 s. Isolato, livelli di attivazione disabilitati nel manifesto, nessuna distribuzione e nessuna modifica a Veloura.

## Worker e servizio Windows

- La transazione che rende un lavoro immediatamente pendente registra anche un identificativo persistente di risveglio, senza titoli, credenziali o metadati. Il percorso al termine del recupero metadati usa la stessa transazione. Una notifica può coprire più lavori; non è il lavoro né una sua ricevuta di pubblicazione.
- L'invio avviene dopo il commit. Se non c'è conferma, il Durable Object prova a reinviare dalla stessa registrazione (fino a tre richiami, intervallo nominale 7 s: allarmi e piattaforma possono ritardare). Mantiene l'ultima segnalazione finché confermata; la riconnessione la rilegge dopo un riavvio. Non c'è un timer del Durable Object che giri continuamente a coda vuota; un allarme già armato può ancora scattare se nel frattempo arriva la conferma.
- L'ACK è possibile soltanto sul socket autenticato, su un profilo con un solo runner autorizzato al protocollo v3, per l'identificativo esatto, e il runner lo emette soltanto dopo una risposta HTTP di coda riuscita. Un ACK non prende in carico alcun lavoro e non può cancellare un evento successivo. Lo stesso avviso non fa ripartire una conversione; la presa in carico continua a essere decisa dal Worker mediante il lease HTTP preesistente.
- Opzione indipendente: per il servizio Windows con un solo profilo, dopo che una risposta HTTP conferma l'idoneità, una verifica leggera sul WebSocket anticipa di due secondi la normale scadenza (33 + massimo 2 s). La risposta positiva è consentita soltanto su coda vuota e runner online. Senza risposta, a connessione persa, oppure se esiste un lavoro, si ritorna a HTTP; prima della richiesta effettiva si ricontrollano gioco e disco. Prima presa in carico, riconnessione, job attivi, scadenze dei lease e aggiornamenti Cron restano sui percorsi esistenti.
- Si usa la WebSocket Hibernation API senza timer JavaScript persistenti lato DO. La sonda utile è un messaggio applicativo e può riattivare il DO; non è un pong automatico gratuito. Stesso timestamp di presenza durevole della richiesta originale, non una deduzione basata sul solo socket. Ridurre gli HTTP non equivale a ridurre letture/scritture SQLite. A regime, se la finestra utile passa da 35 a 33 s, le scritture di presenza possono perfino aumentare di circa il 6%. Questo è un gate prima del rilascio, non una riduzione totale del 90% dimostrata.
- Per ridurre scritture senza cambiare arbitrariamente i 90 s di precedenza, la pista da verificare separatamente è una prova di disponibilità quando arriva lavoro reale (dentro la prenotazione Cron, lasciando un limite di recupero), con stato persistente solo su transizioni/decisioni e percorso compatibile con runner precedenti. Un timestamp a memoria o il solo socket aperto non bastano dopo arresti improvvisi.

## Analisi per modalità e per contatore

| Modalità | Traffico da separare | Limite della prova |
|---|---|---|
| App chiusa | Nessun polling del pannello dal client chiuso; runner e Cron nuvola possono continuare per attività autonome | Finestra isolata per il runner, non la fatturazione dell'account |
| Aperta ma inattiva | Letture pannello/follow, avvio/riconciliazione catalogo e Publisher; i messaggi di invalidazione non sono snapshot né ascolti | Candidati separati; test browser locale, verifica reale da fare |
| Riproduzione offline | Le risorse locali non attraversano Cloudflare; traffico eventuale del runner/Cron indipendente dal telefono | Verificare su iPhone con cache reale, reti disattivate e poi ripristino |
| Riproduzione online | Richieste audio/Range e sincronizzazione necessarie da separare dai controlli a vuoto, preservando Smart Mix e Ascolta insieme | Nessuna estrapolazione da coda sintetica a streaming reale |
| Conversioni attive | HTTP claim, progresso, lease, ricevute, fonti audio e pubblicazione rimangono lavoro utile; i retry degli eventi sono solo quando c'è domanda | Una conversione generata, non registrazioni utente né publisher di produzione |

Confronto in produzione consentito solo dopo QA su Windows e iPhone fisici, conferma con il commit esatto OpenCode/ListenBrainz, Cron/PC spento e verifica delle quote. Raccogliere 24 h UTC complete prima e dopo, poi sottofinestre comparabili per ciascuna modalità: Workers HTTP, invocazioni e frame DO, GB-s, letture/scritture SQLite, errori, riavvii, deduplica e p50/p95. La [documentazione Cloudflare](https://developers.cloudflare.com/durable-objects/platform/pricing/) distingue il rapporto di conteggio dei messaggi WebSocket in fatturazione dal traffico grezzo; non convertire questo banco prova in percentuali di quota.

## Rollback

Nuovo percorso disattivato nel manifesto e bloccato dal preflight di compatibilità. Tenere la versione Worker precedente selezionabile e il runner originale con la sua configurazione. Il runner candidato si appoggia alla normale richiesta HTTP con il contratto già esistente se connessione o funzionalità non sono disponibili; non modificare né cancellare le code o la libreria per annullare una prova.

## Prove isolate riproducibili

34 controlli integrati su code, recupero ricevute, Cron, compatibilità, reconnect, ACK e fallback. Il runtime Workerd è reale con SQLite su disco; lo stop forzato è del processo Workerd in laboratorio, non di un PC dell'utente. Il test rivela lo stesso identificativo persistente dopo stop/riavvio, mostra la compatibilità dell'allarme metadati con il ritentativo Windows, registra la presenza e la rilegge dopo un altro arresto del processo. Quest'ultima prova non certifica la compatibilità con il ramo OpenCode attualmente installato.

Con timer reali in due finestre isolate di circa 110 s, il runner in modalità servizio (Windows simulato sul runtime Linux) passa da **3 richieste HTTP a 0 e 3 messaggi WebSocket con risposta** a coda vuota. Workerd ricrea l'istanza del Durable Object senza far cadere il WebSocket. Il nuovo lavoro genera un solo file MP3 decodificabile da 5.640 byte; il WAV è generato e il Publisher è simulato. La sostituzione di trasporto non misura risparmi effettivi SQLite, durata fatturabile o quote dell'account.

Riproduzione: `WORKERD_BIN=/percorso/workerd node --test tests/windows-wake-worker.test.mjs tests/musicbox-windows-wake-runner.test.mjs tests/worker-live-cron-guard.test.mjs tests/musicbox-cloudflare-cron-gate.test.mjs tests/spotify-verified-windows-queue.test.mjs tests/musicbox-cloud-ambiguous-receipt.test.mjs`; per le due finestre usare `MUSICBOX_QA_IDLE=legacy` e `MUSICBOX_QA_IDLE=v3` con `node tests/musicbox-windows-wake-local-chain.mjs`.

Il Publisher e il frontend sono candidati separati. Il Publisher deve emettere un'identità di revisione dopo l'avvenuto salvataggio, autenticare il WebSocket senza passargli una chiave permanente, e mantenere una lettura autorevole di allineamento e il recupero dei cambiamenti esterni. Le letture di panel/startup possono condividere solo dati freschi, in-flight e della stessa sorgente autorizzata; mai tra profili.

Nel singolo confronto di latenza, da inserimento a presa in carico: 29.526 ms → 109 ms; fino al completamento: 30.096 ms → 790 ms. Non sono percentili né misure di rete pubblica. Il momento di inserimento rispetto al tick spiega la parte maggiore del delta.
