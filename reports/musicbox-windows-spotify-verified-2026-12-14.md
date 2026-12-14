# Music Box: playlist Spotify verificate nel runner Windows

14 dicembre 2026. Candidato disattivato per impostazione predefinita, integrato selettivamente su `main` `43c057722d0e5324e1bfc4de4f1bddd552b06c4d`. Il ramo ChatGPT non è stato modificato.

## Cosa fa il codice

- Mantiene `spotify-verified` come origine fino al runner. Lo stesso `MusicBoxSync` può prendere il lavoro solo se è un runner Windows nominato, con credenziale limitata al profilo, capacità esplicita, revisione del manifesto e autorizzazione per singola posizione. I vecchi runner e quelli cloud non prendono questi lotti.
- L'importazione chiesta dall'app può accodarsi da sola quando l'elenco completo è stato letto e salvato. Una nuova richiesta esplicita ricontrolla la revisione senza cancellare il piano precedente; richieste in corso si uniscono senza creare una coda parallela.
- Il lettore PKCE usa solo le API ufficiali. Recupera tutte le pagine, conserva l'ordine e gli slot indisponibili, confronta lo snapshot prima e dopo. Il rinnovo usa un grant già registrato nel deposito sicuro per lo stesso profilo, senza allargare lo scope; non avvia login. La lettura di un elenco accessibile di un altro utente non estende automaticamente i diritti di trasferimento e conservazione. Il codice non legge le credenziali da Spotify Desktop né dal vecchio storage del browser.
- Il servizio Windows esistente riusa FFmpeg. Il ramo abilita solo le fonti della libreria di prove autorizzate e fissate a identità, licenza e digest; le altre posizioni sono da rivedere, non scaricate. Ogni pubblicazione può essere confermata soltanto dalla ricevuta del publisher per quel profilo, revisione e posizione. Una ripetizione può riusare una precedente ricevuta identica nello stesso piano, senza inviare un altro MP3. L'app non crea una playlist dichiarata pronta da risultati incompleti e non importa copertine non autorizzate.

## Prove distinte

1. **Windows e audio reali, servizi isolati di prova.** Eseguito il candidato sul PC Windows con due registrazioni originali CC BY, con digest verificati dai canali degli autori. FFmpeg ha prodotto o rimarcato i due MP3 e li ha decodificati integralmente. Quattro posizioni: due registrazioni differenti, un duplicato, una posizione indisponibile. Dopo la perdita della risposta del publisher al primo invio, il processo Windows è stato riavviato con una cartella lavori vuota e ha recuperato la ricevuta: due soli download e due soli file per l'intero lotto. La coda opera sul codice del Worker, ma trasporto, archivio del publisher, metadati Spotify e destinatari sono di prova. Nessuna pubblicazione reale sui servizi di Music Box.
2. **Lettore e rinnovo ufficiali con risposte simulate.** Prova di 125 posizioni (due pagine), duplicati, slot vuoti, cambio di revisione, scope, errore d'accesso e rinnovi concorrenti. Worker: manifesto di 112 posizioni, vincoli del grant, ricezione verificata e rifiuto del runner incompatibile; non sono le 112 tracce di Barbamusica.
3. **App nel browser.** Il ramo app è stato verificato in Chromium con due contesti associati, uno in emulazione mobile, 112 posizioni, ripetizioni e riproduzione effettiva di un file autorizzato; rete, coda e ricevute erano di prova. Non è un iPhone fisico.
4. **Regressioni mirate su main riconciliato:** 61 passate, 0 fallite; due prove opzionali escluse dalla suite offline, una delle quali eseguita separatamente al punto 1. Non è stato rieseguito il precedente gruppo di 182.

## Cosa manca per l'uso normale

Nessuna nuova autorizzazione o accesso Spotify è stato chiesto. Per attivare il lettore va collegata e provata la registrazione già autorizzata con token, ambito e identità del profilo dal deposito attendibile; la configurazione reale di quel deposito non è stata verificata. Va inoltre attestato il publisher per questo nuovo tipo di lotto, perché richiede il vincolo per singola posizione. I provider nuovi restano disattivati fino a questa verifica.

Non sono dimostrati l'importazione live partendo dal link (singola canzone, piccola playlist, 10/25/50/+100 o Barbamusica), la pubblicazione su un catalogo reale, il riuso automatico tra librerie preesistenti di profili diversi o la ricezione di notifiche su un iPhone fisico. Nessuna modifica al servizio Windows installato, alle 1.282 voci, ai cinque profili, a Smart Mix o alla produzione. Nessuna spesa.
