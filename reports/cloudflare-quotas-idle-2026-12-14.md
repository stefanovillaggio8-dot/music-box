# Cloudflare: ripristino monitoraggio e riduzione delle chiamate a vuoto

## Misure reali, 14 dicembre 2026

Il lettore locale mancava dopo il riavvio del computer cloud. Il Cron del monitor continuava a scrivere report autentici, verificati dalla console D1 sia su Windows sia dal browser cloud, senza dipendere da Windows. Il lettore sostitutivo consulta una riga per chiave primaria; il dashboard delle quote è il controllo alternativo. L'automazione resta oraria, con soglie numeriche 70%, 85% e 95%, deduplicate per metrica e periodo UTC. Non invoca Music Box o Veloura per misurarne l'utilizzo.

| Metrica condivisa | Rapporto Cron 23:40:56 CET | Quota giornaliera |
|---|---:|---:|
| Workers | 6.859 | 100.000 (6,859%) |
| Durable Objects: richieste | 5.907 | 100.000 (5,907%) |
| D1: righe lette | 64 | 5.000.000 (0,00128%) |
| D1: righe scritte | 22 | 100.000 (0,022%) |

Tra le richieste Workers del rapporto: 5.953 a Music Box Sync, 552 al publisher, 0 allo store. Il rapporto non attribuisce in modo completo i Durable Objects ai progetti. La dashboard, pochi minuti dopo, mostrava 6.964 Worker, circa 5.960 DO, D1 66 righe lette/23 scritte. Il database preview Veloura era a zero letture/scritture; il suo Worker aveva due invocazioni nelle ultime 24 ore (periodo mobile distinto). Abbonamenti: Workers Free unico attivo, nessun metodo di pagamento. Nessuna modifica di fatturazione.

L'API ufficiale mediante Wrangler conferma le versioni attive di Cron, Sync e publisher; l'accesso diretto D1 con quel token è respinto (Cloudflare 10000, scope D1 assente). Le misure provengono dal rapporto del monitor raccolto con GraphQL e lette nella console ufficiale, non da una lettura CLI indipendente. Il Cron Music Box ha fatto sei passaggi reali a dieci minuti, tutti idle; ultimo osservato 23:42:23 CET. MusicBoxSync era in esecuzione con avvio automatico; osservati commit reali di statistiche sincronizzate fino alle 23:51 CET. In questa verifica non è stato lanciato né pubblicato un nuovo brano. Nessuna sospensione delle importazioni, perché le quote sono tornate verificabili.

## Candidato isolato Music Box (flag spento)

Conserva i sei tick orari, la precedenza Windows di 90 secondi, l'atomicità della prenotazione, recupero, configurazioni e isolamento per profilo. Se non c'è lavoro eleggibile evita la richiesta interna al publisher; se c'è lavoro conserva il controllo del publisher e la rivalidazione atomica. Lavori in transizione, casi esatti di ripresa e versioni miste conservano percorsi protetti. Nessuna modifica al convertitore Windows o all'app.

Contatori A/B del Worker con SQLite locale e dipendenze/tempo simulati: a coda vuota o con lavoro già attivo, da 6 a 0 chiamate di prontezza publisher per ora. Restano 6 accessi al Durable Object e zero scritture di prenotazione in un'ora. Per un tick eleggibile restano 1 controllo publisher, 1 chiamata all'oggetto e 1 scrittura di prenotazione; una lettura locale in più. Questi sono contatori di codice, **non** percentuali di risparmio delle quote Cloudflare: le chiamate interne possono avere regole di contabilizzazione differenti. Nessun risparmio o tempo remoto viene dichiarato prima di un A/B controllato online.

Per riprodurre da un worktree con i moduli Worker: salva il file Worker di ec55376e come BASE e lancia `node tests/musicbox-cron-idle-counter-sqlite.mjs BASE cloud/musicbox-sync/worker.mjs`. Suite mirata: `node --test tests/musicbox-cloudflare-cron-gate.test.mjs tests/worker-live-cron-guard.test.mjs`.

## Passi successivi, senza regressioni

- **Music Box Windows.** L'attuale controllo a coda vuota da un profilo collegato ogni 35 s ha generato 103 chiamate e 103 salvataggi nel banco di un'ora. Non allungare alla cieca la presenza: senza un segnale equivalente il Cron potrebbe perdere una finestra di ripresa. Per un passaggio ad eventi provare una notifica esplicita di lavoro + un meccanismo separato di presenza/ripresa, assicurando gaming, PC-off, notifiche e backlog. Il polling del badge publisher (120 s) è un secondo candidato: sospendere a scheda nascosta, riallineare su apertura/focus/rete e conservare la velocità nel pannello attivo.
- **Veloura.** Il codice locale HelpIdle si ferma già a scheda nascosta/offline e si riallinea a focus/rete; 12 s in uso, poi 60 s e 300 s da visibile inattiva. Tolto quel controllo, oggi un utente passivo non riceverebbe un cambiamento da un altro dispositivo. Le letture di sincronizzazione fanno una sola query sulla PK e omettono il documento invariato. Verificati 4 test e EXPLAIN con SQLite vero (payload fittizio invariato da 300 a 120 byte rispetto alla risposta completa). Con 0 righe D1 in produzione osservate, nessun nuovo indice o cache privata condivisa. Verificare byte esatti e collaborazione offline prima di qualsiasi modifica al client distribuito.
- **Prossima validazione.** Baseline e candidato in QA separato, stessa finestra temporale con coda vuota e 1/10/112 lavori fittizi, misurare p50/p95, esito prenotazioni, ripresa, quote account e per Worker, con conversione autorizzata effettiva nel banco quando necessaria. Non attivare il flag anche se questo collaudo passa fino a verifica sul runtime Cloudflare isolato e piano reversibile; non cambiare Spotify, ListenBrainz, Smart Mix, Ascolta insieme o dati di produzione.
