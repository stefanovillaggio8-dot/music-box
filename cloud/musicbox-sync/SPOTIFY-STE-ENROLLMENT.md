# Spotify per Ste: collegamento in sola lettura
Il candidato riusa il Durable Object della coda di Ste e il redirect HTTPS
di MusicBox Casa già presente nel codice. Non crea un altro servizio o una
migrazione, non legge sessioni di Spotify o token precedenti di altri profili,
e non aggiunge una configurazione per playlist. Tutti i flag dedicati sono
disattivati per impostazione predefinita. Il browser riceve solo un URL di
consenso e uno stato monouso. Token, verifier e identificativo stabile
dell'account rimangono nel Worker e nei record separati cifrati AES-GCM; nessuna
API HTTP restituisce quei dati.

## Prerequisiti del gestore (non per chi importa)
1. Verificare che **lo stesso Client ID** sia ancora abilitato con il tier e
   l'account consentiti e che il Dashboard includa esattamente il redirect
   `https://stefanovillaggio8-dot.github.io/music-box/`, barra inclusa. Il
   sorgente non attesta che la registrazione sia tuttora attiva.
2. Installare il candidato in un ambiente isolato. Impostare solo lì il Client
   ID pubblico già previsto e il segreto Worker `SPOTIFY_STE_VAULT_KEY`: 32 byte
   casuali codificati base64url, non un token. Non stampare o pubblicare il
   segreto, non sostituirlo su un archivio attivo senza una procedura di
   migrazione. Se si conosce già l'identità ufficiale dell'account Spotify di
   Ste, fissare `SPOTIFY_STE_EXPECTED_ACCOUNT_ID`: il flusso confronta
   `/v1/me.account_id`, non il nome visualizzato né l'ID pubblico della playlist.
3. Per la sola finestra di attivazione, le opzioni sono
   `SPOTIFY_STE_VAULT_V1=enabled` e `SPOTIFY_STE_ENROLLMENT_V1=enabled`.
   Senza un browser **già abbinato a Ste**, l'ultima protezione attiva del Service Worker e la pagina HTTPS,
   l'attivazione è irraggiungibile. Non installare il Worker su produzione
   e non aprire questa finestra prima dell'attestazione di ambiente.
4. Abilitare in modo separato il lettore solo con la policy
   `SPOTIFY_METADATA_RIGHTS` già autorizzata. Concedere OAuth non autorizza da
   solo la conservazione di playlist di altri utenti, la copia dei file o
   l'uso delle copertine. Il publisher reale rimane dietro la prova del
   contratto nativo per posizione e la configurazione Windows esplicita;
   questo archivio non modifica quel vincolo o il catalogo.

## L'unica operazione per Ste, quando il pulsante è disponibile
Dal sito HTTPS di Music Box sul PC, aprire **Coda conversioni sul PC** dal
profilo Ste già abbinato, premere **Collega Spotify per Ste** e scegliere il
proprio account nella schermata ufficiale, approvando la sola lettura delle
playlist. Non copiare token, codici o password in Music Box o in chat. Il
browser deve restare nella stessa scheda al ritorno. Al primo collegamento,
se il gestore non aveva già fissato l'identità, riconosci nell'app il nome
dell'account appena approvato. È lo stesso collegamento, non un secondo
consenso Spotify. La pagina OAuth non entra nella cache e non cade sulla
versione precedente dell'app. Il codice non è salvato
nel browser. Se la prima autorizzazione è valida, le importazioni non chiedono
nuovamente accesso: l'API rinnova automaticamente il token. Il refresh del
grant iniziale segue i 180 giorni documentati da Spotify e non estende
quella scadenza; revoca, scadenza o `invalid_grant` fermano il lettore in modo
esplicito. **Scollega** cancella i token del Worker e ferma le letture ancora aperte. Mantiene
il vincolo cifrato all'account precedente per non usare un altro account
per sbaglio. Non revoca l'autorizzazione dal lato Spotify.

Fonti: [PKCE](https://developer.spotify.com/personal/documentation/web-api/concepts/authorization-code-pkce-flow),
[URI di ritorno](https://developer.spotify.com/personal/documentation/web-api/concepts/redirect_uri),
[rinnovo](https://developer.spotify.com/personal/documentation/web-api/concepts/refresh-tokens),
[livelli di accesso](https://developer.spotify.com/business/documentation/web-api/concepts/access-tiers).

## Evidenza locale
Le prove nuove usano risposte Spotify di prova, con cifratura e storage
SQLite reale con chiusura e riapertura. Controllano una sola consumazione
dello stato, isolamento del profilo e del browser, reset, rinnovo
dopo la scadenza del token breve, rifiuto di un'identità non ammessa e il
lettore che usa il token ruotato dopo riapertura, senza un secondo consenso.
Non dimostrano un accesso Spotify, una scrittura su Cloudflare o una
pubblicazione reale. Non è stato eseguito alcun accesso al conto di Ste.
