# Modifica privata delle playlist riusate: candidato isolato

Base: `48143ae1cab50e549538ea14b02da24cc5549280`. La funzione resta spenta in produzione: richiede entrambi i flag `PRIVATE_PLAYLIST_REUSE_V1` e `PRIVATE_PLAYLIST_REUSE_EDITS_V1` e una credenziale indipendente per il profilo. Nessuna credenziale, libreria, MP3 o playlist di produzione modificata. Non usa le rotte pubbliche di condivisione.

- Una playlist creata da un elenco Spotify completo salvato ha una generazione e una revisione nel Durable Object del profilo. Ogni occorrenza fa riferimento a una posizione originale, non a un nuovo file. Il gestore nel pannello delle playlist supporta rinomina, spostamento, rimozione di una singola occorrenza, ripetizione intenzionale e cancellazione esplicita da tutti i dispositivi associati.
- L'elenco delle modifiche sopravvive ai tentativi di sincronizzazione interrotti. Le azioni compatibili possono essere riproposte sulla revisione corrente senza sovrascrivere a caso il lavoro altrui. La rimozione dell'intera playlist e le variazioni di copertina richiedono una decisione nuova se nel frattempo è cambiata la revisione. Il segnale della cancellazione rimane anche se si rimuove l'elenco sorgente.
- La copertina può essere rimossa o ripristinata solo se già autorizzata dal lettore verificato. Il browser non può inviare un URL arbitrario; le copertine non attestate restano assenti. I riferimenti ai brani vengono di nuovo verificati rispetto ai file leggibili del profilo. Le copie locali preesistenti modificate, non riconciliate con quel piano e quella revisione, non vengono sovrascritte.

## Verifiche e limiti

Il test mirato del Worker controlla revisioni concorrenti, occorrenze duplicate, replay idempotente, separazione dei profili, permanenza della cancellazione e uso esclusivo di copertine provate dal lettore. Il collaudo del browser usa l'app effettiva, due veri contesti Chromium, il sorgente effettivo del Worker e **uno storage transazionale isolato simulato**. Un elenco di prova riproduce due **MP3 reali già pubblicati con licenza**. Nello stesso collaudo una rinomina e una ripetizione scritte offline convivono con un riordino sull'altro dispositivo; la rimozione di una posizione non tocca la sua occorrenza gemella; una cancellazione su revisione vecchia viene fermata finché non viene confermata di nuovo. Nessuna richiesta Spotify o scrittura verso servizi di produzione. Non si dichiara Workerd SQLite verificato per questo secondo candidato, né un iPhone fisico o PC spento.

Comandi: `node --test tests/spotify-private-playlist-edits.test.mjs tests/spotify-existing-playlist-reuse.test.mjs` e `MB_PRIVATE_EDITS_SMOKE=1 node tests/spotify-private-reuse-sync-browser.mjs` con `MB_TEST_AUDIO_DIR` per i due MP3 verificati e `CHROMIUM_PATH` per Chromium; per la prova senza servizi esterni, lasciare `MB_MINIFLARE_DIR` non valorizzato. La creazione privata parte ancora da un piano già salvato: non è un lettore Spotify, non abilita Barbamusica, non consente ancora di aggiungere brani estranei all'elenco salvato o copertine nuove, non sincronizza le playlist pubbliche o le librerie, e non cambia i permessi fra profili.

## Verifica separata del database del Worker

Il Worker V2 è stato eseguito anche su Workerd con SQLite reale isolato, provider esterni bloccati, credenziali fittizie e dati preparati. Due revisioni concorrenti, ripetizioni, isolamento del profilo e tombstone dopo rimozione dell’elenco sorgente sono stati verificati con riavvii del runtime. Nessun HTTP esterno tentato e nessuna scrittura in produzione. Questo controllo del Worker è distinto dal collaudo browser.

Per ripeterlo con Miniflare 4: `MB_MINIFLARE_DIR=/percorso/a/miniflare node tests/spotify-private-playlist-edits-workerd.mjs`.
