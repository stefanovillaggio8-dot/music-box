# Distribuzione del Worker Music Box Sync

Questa procedura riguarda solo il Worker `musicbox-sync`, non GitHub Pages,
il Worker che riceve gli MP3 dal telefono o i dati dei profili. Non attiva un
servizio a pagamento né richiede che il PC resti acceso.

## Prima attivazione

1. Crea un token Cloudflare dedicato con il ruolo **Editor** soltanto sul
   Worker `musicbox-sync` e con una scadenza appropriata. Non usare l'OAuth
   della CLI, token globali o credenziali dei profili.
2. In GitHub, nell'ambiente **musicbox-sync**, limita le distribuzioni al
   branch **main**. Aggiungi i segreti d'ambiente **CLOUDFLARE_API_TOKEN** e
   **CLOUDFLARE_ACCOUNT_ID** senza scriverli nel repository o nei log. Se
   imposti revisori obbligatori, ogni pubblicazione attenderà la loro
   approvazione.
3. Avvia **Music Box Sync** dal branch main lasciando **Pubblica in produzione**
   disattivato. Esegue i test e controlla il Worker live senza credenziali e
   senza scritture. Poi ripeti con **Pubblica in produzione** attivo.
   Se il controllo remoto e il rilascio riescono, puoi impostare la variabile
   di repository **MUSICBOX_SYNC_AUTO_DEPLOY=true**. Con variabile assente,
   i push non pubblicano il Worker; i test continuano a funzionare.

La pubblicazione automatica scatta solo quando cambiano il codice del Worker,
i suoi moduli di produzione, la configurazione o la procedura di rilascio.
L'agente di conversione Windows e la pagina non richiedono un rilascio
Cloudflare. Le modifiche a route, trigger o migrazioni di risorse non sono
gestite da questa procedura: richiedono una migrazione separata e una verifica
della compatibilità del rollback. Aggiungi al filtro del workflow ogni nuovo
modulo importato dal Worker.

## Verifica e rollback

Prima della messa online, la procedura verifica che esista già un solo
rilascio al 100%, controlla l'endpoint pubblico e carica una versione nuova
senza mandarci traffico. Salva nel report gli identificativi immutabili della
versione precedente e della candidata. Dopo aver attivato la candidata,
verifica di nuovo lo stato di Cloudflare e le risposte `/health` e `/v1`:
`/v1` è sondato con una lettura senza credenziali, che deve essere respinta.
Nessuna prova crea o cancella richieste o brani.

Se i controlli falliscono, la procedura tenta di tornare alla versione
precedente soltanto quando Cloudflare indica inequivocabilmente che la
candidata è ancora attiva. In caso di rilascio concorrente, split di traffico
o versione non identificabile, non tenta un rollback alla cieca. Controlla
l'artefatto **musicbox-sync-deployment-…** del job fallito (30 giorni) anche
se il ripristino automatico riesce: il job segnala comunque la regressione.

Per un ripristino manuale, verifica prima la versione in produzione, poi usa
il campo `before.version` dell'artefatto con `wrangler rollback` dalla
cartella del Worker, oppure seleziona quella versione nella dashboard
Cloudflare. Verifica gli stessi endpoint dopo il ripristino. Il rollback
del codice **non è un backup di Durable Objects, MP3 o playlist**; le
risorse e i dati non sono ripristinati da questo workflow.

Riferimenti ufficiali:
[Cloudflare Worker-scoped tokens](https://developers.cloudflare.com/workers/authorization/workers/),
[Wrangler](https://developers.cloudflare.com/workers/wrangler/commands/workers/),
[rollback e limiti di retention](https://developers.cloudflare.com/workers/versions-and-deployments/rollbacks/).
