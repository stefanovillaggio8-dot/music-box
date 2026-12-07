# Prova di rollback isolata

Non eseguire questo collaudo sul Worker della coda di produzione. Creare un
Worker gratuito separato con un nome casuale del tipo
`musicbox-rollback-drill-<12 cifre esadecimali>`, senza route, domini, binding,
segreti, trigger, Durable Objects o dati degli utenti. Usare una directory
temporanea e un file Wrangler distinto, mai la configurazione di produzione.
Il ruolo Editor del Worker di produzione non puo creare un nuovo Worker:
non estendere il token GitHub per eseguire il collaudo.

1. Pubblicare una risposta sintetica `/health` con un marcatore A e
   `Cache-Control: no-store`. Registrare la versione immutabile e verificare
   la risposta HTTPS pubblica.
2. Cambiare esclusivamente il marcatore in B, pubblicare di nuovo e verificare
   una versione diversa e la risposta B.
3. Eseguire `wrangler rollback <UUID-di-A> --config <config-isolato> --yes`. Usare
   una query univoca per ogni richiesta di verifica; attendere la propagazione
   e verificare che lo stesso endpoint torni a rispondere con A.
4. Eliminare soltanto l'esatto Worker temporaneo e verificarne l'assenza
   con `wrangler deployments list --name <nome-temporaneo> --json`.
   Senza permessi KV, Wrangler puo segnalare un errore nella sua pulizia
   successiva anche se lo script e stato eliminato: distinguere tale errore
   dal riscontro di assenza riportato dall'API Workers (codice 10007).
5. Verificare che il Worker di produzione continui a rispondere. Il test
   dimostra il rollback di codice su Cloudflare, non il ripristino di dati.

Riferimento ufficiale: [Rollback Cloudflare Workers](https://developers.cloudflare.com/workers/versions-and-deployments/rollbacks/).
