# Music Box — fase 5: presenza a domanda e quote separate

Base Windows: fase 4 `2a4a925bc8f19c0a23b7d7683c4ac0d444d8e741`. Candidato isolato, nessuna distribuzione e nessuna modifica a Veloura. Richiede una configurazione esplicita compatibile su Worker e servizio, canarino a profilo singolo e runner univoco. Disattivato nel manifesto e bloccato dal preflight.

## Certificazione negativa a riposo

Dopo un claim autorizzato che accerta **coda senza lavori in attesa o attivi**, il Durable Object abilita una risposta statica sull'API WebSocket Hibernation. In quiete il runner usa un pacchetto in-band: il runtime risponde senza invocare il gestore JavaScript e non rinnova la presenza SQLite. Prima di rendere visibile un lavoro, si invalida la certificazione; in caso di incertezza, attivazione, cambio di stato o risposta assente il runner ritorna a HTTP. La risposta statica non opera come prova di disponibilità a elaborare un lavoro. Lo storico nativo mantiene l'identità di modalità una volta, non il timestamp di ciascun battito. Il runner rivalida periodicamente la capacità dopo 15 minuti (massimo indicativo di 96 rinnovi al giorno per un runner sempre in quiete, non zero assoluto).

Il timeout del singolo socket resta 2 secondi, incluso nella finestra nominale 33 + 2; il timer si ancora alla partenza del controllo, non alla ricezione. Ripiego HTTP già verificato per il precedente percorso esperimentale e contratto applicato a questo percorso; un controllo statico abbandonato ritira la connessione per non prendere per buona una risposta tardiva. Come nella versione storica, tempi del sistema operativo e latenza effettiva non equivalgono a una garanzia di esecuzione entro 35 s.

I segnali durevoli, ACK, ripetizioni, deduplicazione e lease autorizzativo rimangono separati. Nel rilascio Ste programmato, quando il Cron trova un lavoro idoneo e un socket di attuale identità risponde recentemente, rimanda un solo segnale e dà fino a 2 secondi al claim Windows. Poi rivaluta la stessa coppia lavoro/segnale nello stesso ciclo: chi ha il lease vince; presenza vecchia o socket soltanto aperto non bastano a bloccare il cloud. Una risposta da chiave ruotata non conta. Le vie generiche di conversione cloud e i piloti esatti mantengono le regole precedenti. Il cambio di priorità è deliberatamente limitato e ancora non rilasciabile senza PC reale, prova con PC spento, concorrenza reale e rollback.

## Banco prova e contatori

Finestre locali a timer non compressi di 110 secondi, Workerd e SQLite veri a disco e runner reale in modalità servizio su Linux (piattaforma Windows simulata), FFmpeg con tono WAV generato e Publisher sintetico:

| Metrica | Fase 4 | Candidato domanda |
|---|---:|---:|
| HTTP periodici runner | 0 | 0 |
| Messaggi socket in ingresso a riposo | 3 | 3 |
| Gestori JS per quel tipo di battito | 3 | 0 (provato separatamente su 5 risposte native) |
| Letture/Scritture applicative SQLite per i battiti | 3 letture / 3 scritture logiche di presenza | 0 / 0 per il percorso provato |
| Modifica del timestamp persistente nella finestra | sì | no |
| Presa in carico singolo evento campione | 21 ms | 21 ms |
| Conversione completata nel banco sintetico | 683 ms | 550 ms |

Le prove native includono sospensione/nuova istanza con WebSocket mantenuto, arresto forzato Workerd con rigenerazione e outbox recuperato, certificazione negata quando il lavoro diventa visibile e garanzia che solo il claim HTTP assegna il lease. I test unitari del Cron verificano la stessa finestra dopo timeout, chiave ruotata e assegnazione unica. Questi risultati non sono prove su PC o iPhone fisici né percentuali reali di fatturazione.

Per Cloudflare, mantenere *separati*: richieste Worker per script e totali d'account; invocazioni DO per HTTP/RPC/WS e allarmi; frame WS grezzi in ingresso/uscita; durata fatturabile e GB-s; righe e spazio SQLite; esecuzioni Cron; righe e storage D1 per database. Un timer SQLite programmato consuma diversamente dalla sua esecuzione. Il rapporto 20:1 dei frame DO riguarda il conteggio fatturabile applicabile, non i grafici grezzi. I contenuti statici GitHub non sono attribuiti a Cloudflare Workers. Fonti: [prezzi DO](https://developers.cloudflare.com/durable-objects/platform/pricing/), [metriche DO](https://developers.cloudflare.com/durable-objects/observability/metrics-and-analytics/), [metriche D1](https://developers.cloudflare.com/d1/observability/metrics-analytics/).

La lettura oraria delle quote è già fuori dall'app, non dipende dal PC ed effettua una lettura mirata del rapporto, senza aggiungere telemetria ai runner. Un accesso Analytics:Read diretto può sostituire le letture di copia solo quando autorizzato e verificato; nessun nuovo Worker, Cron o database per questo scopo. I valori precedenti sono campioni, non controlli comparabili di questa fase.

## Gate e rollback

La [guida Cloudflare](https://developers.cloudflare.com/changelog/post/2026-10-30-durable-objects-deferred-code-updates/) avverte che un aggiornamento differito può mantenere il socket hibernation aperto anche al cambio di codice. Prima di qualsiasi produzione provare in un ambiente isolato il cambio immediato a una versione precedente, con reale disconnessione osservata e ritorno a HTTP entro il budget, inclusa perdita di un segnale e attività in corso. Non presumere che un cambio versione normale chiuda il socket. Rilascio soltanto dopo queste prove e quelle Windows/iPhone/OpenCode, con 24 ore UTC intere comparabili prima e dopo (più finestre controllate per modalità). L'alleggerimento del Publisher a 120 s resta non rilasciabile perché una modifica Git esterna o un ref accettato seguito da risposta persa può non emettere un avviso.
