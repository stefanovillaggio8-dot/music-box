# Riduzione polling Music Box: lettura publisher e futura sveglia Windows

Base app: `7ef1c41be96b53b4b0b74c67478daed41a42679e`. Ramo/patch isolati: produzione, MusicBoxSync, Veloura, Smart Mix, Ascolta insieme, notifiche, librerie, sincronizzazione e import Spotify/ListenBrainz non modificati. Passaggio per OpenCode: limitare l'eventuale integrazione futura ai frammenti `_aggiornaCoda` e `_avviaMonitorCodaPublisher`; non copiare il file app.js intero su rami con altri cambiamenti. Nessuna modifica lato publisher, all'autenticazione o ai batch.

## Publisher: cambiamento collaudato

L'endpoint GET /coda aggiornava il badge ogni 120 s anche a scheda nascosta. Il candidato spegne quel timer in background e offline, interrompe una lettura ormai inutile e riparte subito alla visibilità o al ritorno della rete. C'è sempre al massimo una richiesta in corso per scheda: ritorno/focus/online ravvicinati non si sommano. Le risposte obsolete, per chiave o profilo cambiati, non aggiornano il badge. Si gestiscono anche pagehide e ripristino dalla cache del browser. Il controllo a 120 s resta quando l'app è visibile e online: senza un segnale attendibile dal publisher, rimuoverlo ritarderebbe la visibilità di lavori arrivati da un altro dispositivo.

- Test prima/dopo su HTTP locale reale, stessi frammenti del client, server e dati fittizi. Per il test rapido solo l'intervallo da 120 s è accorciato. Prima 4 richieste in background e 3 con segnale offline, dopo zero in entrambi i casi; verificati anche ripresa dopo HTTP 503, eventi concomitanti, profilo cambiato e pagehide.
- Chromium reale sul banco: prima 4/3, dopo 0/0. In una corsa misurata il badge al ritorno si è aggiornato in circa 33 ms locali; dopo riattivazione effettiva del trasporto circa 22 ms, non misure CDN, iPhone o dati di produzione.
- Dietro al badge non è stata aperta alcuna connessione permanente, aggiunto push, cambiato il Worker o misurato un risparmio di fatturazione.

Riproduzione Node 24+: `node tests/publisher-queue-lifecycle.test.mjs 7ef1c41be96b53b4b0b74c67478daed41a42679e` (opzione `--wall` conserva i 120 secondi reali, circa 4 minuti). Chromium/Playwright: `python3 tests/publisher-queue-lifecycle-browser.py 7ef1c41be96b53b4b0b74c67478daed41a42679e` (opzionale: `CHROMIUM_BIN` specifica il binario già installato). I test del banco simulano gli eventi di ciclo vita del client, con HTTP vero su loopback.

## Windows: non sostituire i 35 s alla cieca

Il 15 dicembre intorno alle 00:17 CET, Cloudflare mostrava per il namespace SyncQueue circa **6.200 richieste e 14,2 GB-s** sul giorno UTC in corso (14 dicembre, circa 0,11% dei 13.000 GB-s gratuiti). Le 6.200 sono tutte le chiamate al namespace, non il conto esatto dei soli heartbeat. Il banco sul percorso corrente ha trovato 103 richieste e 103 salvataggi in un'ora di coda vuota per un profilo collegato.

Un socket normale con accept() può tenere sveglio l'oggetto; un oggetto da 128 MB tenuto attivo 24 ore farebbe circa 10.800 GB-s (83% della quota giornaliera). Con [WebSocket Hibernation](https://developers.cloudflare.com/durable-objects/best-practices/websockets/) sul server, gli eventi ridotti non continuano a consumare durata mentre l'oggetto è inattivo. I messaggi applicativi in ingresso hanno un trattamento 20:1 **solo per la fatturazione**, non per i grafici; i ping del protocollo non sono la stessa cosa di un heartbeat applicativo. [Regole di prezzo](https://developers.cloudflare.com/durable-objects/platform/pricing/).

La sola auto-risposta hibernatable non garantisce la precedenza Windows dopo perdita completa del runtime: il timestamp del socket perso non può essere ricostruito dal database. Conservare prenotazioni, profilo, recuperi e coda come fonte autorevole. Il segnale via socket deve contenere soltanto una notifica di lavoro, inviata dopo il commit; sul primo collegamento e dopo ogni disconnessione il runner deve verificare autorevolmente la coda con la procedura già in uso. Per il primo pilota mantenere durabile la presenza, stessa finestra di 90 secondi, e il fallback 35 s quando il trasporto non è disponibile. Nessun cambiamento del Cron da 10 minuti, della modalità gaming, del publisher, della ripresa o del percorso PC spento. Controllare concorrenza seriale Windows tra profili (non mantenere 'pronto' un profilo mentre il runner è occupato su un altro).

Prima di ogni rollout Windows: Worker autorizzato isolato, nessuna libreria o credenziale reale, A/B accoppiato di durata e invocazioni/SQL, p50/p95 di messa in coda→presa in carico, riconnessione, perdita runtime, replay, deduplicazione e scadenza della precedenza. Non dichiarare una riduzione di GB-s hosted o una sostituzione del runner finché non è verificata; non spegnere il metodo attuale.


### Prova Workerd nativa (locale, con SQLite su disco)

Sei prove superate su Workerd 1.20261211.1. Dopo 11 secondi inattivi lo stesso socket ha ricevuto messaggi dopo il cambio di istanza JavaScript. Sette ping con auto-risposta hanno aggiornato il timestamp senza eseguire un handler JavaScript o scrivere una riga di presenza. Una perdita forzata del processo ha conservato il lavoro già accodato ma ha perso l'ultimo timestamp non salvato: **non usare questa modalità da sola per decidere la precedenza**. Nella variante durabile, 100 messaggi hanno avuto conferma solo dopo il commit SQLite; un arresto forzato ha conservato l'ultimo timestamp esatto. Campione loopback: p50 2,18 ms e p95 4,13 ms per persistenza più conferma. Nessuna misurazione di rete WAN, durata fatturabile con il candidato o tempo end-to-end verso Windows. Il trasporto è un banco autonomo, non una modifica a runner.mjs o al Worker distribuito.

### Confronto a intervallo reale

Prova locale HTTP con **243,3 secondi reali** e intervallo invariato di **120 secondi**: vecchio schedulatore, due chiamate con scheda nascosta e due in offline simulato; candidato, zero in entrambe le condizioni; candidato visibile e online, due chiamate. Il test separato Chromium ha disabilitato realmente il trasporto prima della prova di ritorno online. Non sono quote misurate sull'account Cloudflare dopo un deploy.
