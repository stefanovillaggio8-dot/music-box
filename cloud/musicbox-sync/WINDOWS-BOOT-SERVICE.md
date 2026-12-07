# Avvio Windows prima del PIN: prerequisiti e verifica

**Non installare ancora il servizio.** `WindowsSyncService.cs` è il processo host SCM,
non un installer. Il percorso interattivo esistente usa la chiave del publisher del telefono:
non c'è una verifica lato server che la limiti a questo PC, ai profili autorizzati
e a un lavoro preso in carico. Il vecchio task non va modificato finché manca questa
protezione. `check-windows-boot-service.ps1` controlla stato e privilegi senza
leggere configurazioni, mostrare credenziali o modificare Windows.

## Criteri prima dell’installazione

- La coda deve poter emettere un'autorizzazione di breve durata per upload e
  finalizzazione soltanto per il profilo e il lavoro della lease attiva. Sul
  publisher il token non deve permettere altri percorsi, profili o operazioni;
  verificare i rifiuti con lease scaduta, job/profilo altrui e replay.
- Il runner in modalità servizio deve rifiutare la chiave ampia, anche se
  accidentalmente presente. Il segreto limitato alla coda non va passato sulla
  riga di comando, messo nel repository o stampato nei log.
- Provisioning amministrativo una tantum, senza modifiche a PIN, accesso
  automatico, account utente, antivirus o firewall. Registrare un servizio SCM
  dedicato `MusicBoxSync` come `NT AUTHORITY\LocalService`, non LocalSystem,
  con [SID di servizio ristretto](https://learn.microsoft.com/windows/win32/api/winsvc/ns-winsvc-service_sid_info).
- Host, Node, FFmpeg/FFprobe e sorgenti verificati nella cartella di installazione
  protetta sotto Program Files. Niente PATH di un utente, collegamenti o codice
  eseguibile dalle cartelle di lavoro. Verificare che un utente standard non possa
  rinominare o sostituire file o cartelle antenate. Il SID del servizio legge
  applicazione e configurazione e modifica solo `jobs` (e l’eventuale temp privato).
  Eliminare l'ereditarietà indesiderata su config e spool; non rendere accessibile
  l'intero profilo Windows. Mettere i percorsi assoluti di FFmpeg/FFprobe in config.
- Il [Job Object Windows](https://learn.microsoft.com/windows/win32/procthread/job-objects)
  contiene Node prima che inizi a eseguirsi e arresta anche FFmpeg quando SCM
  ferma il servizio. Se Node termina da solo, l'host segnala errore a SCM;
  configurare recupero con ritardo, senza raffiche di tentativi.

## Contratto di pubblicazione ristretto (client preparato, server da integrare)

La modalità `--windows-service` parte unicamente dopo che i due endpoint
HTTPS definiti nel codice dichiarano `scopedRunnerContract: musicbox-lease-upload-v1`
su `/health`. Il servizio rifiuta configurazioni con `publishKey`, chiavi non
previste, URL alternativi ed eseguibili esterni alla cartella protetta. Non
esegue gli script di notifica del profilo interattivo.

Prima di ogni stage/finish il client chiede `publish-grant` alla coda, allegando
profilo, job, lease, posizione, SHA-256, fase e nome. Per finish allega anche
lo SHA-256 del ticket, non il ticket. Il grant dura al massimo 180 secondi e
viene passato al publisher solo in Authorization, mai salvato. Stage/finish
del telefono continuano a usare il loro flusso attuale fino a una migrazione
separata.

I server non devono annunciare il contratto finché non soddisfano questi requisiti:

1. Una chiave di runner revocabile, diversa dalla chiave interattiva e da quella
   del publisher, ha soltanto azioni di conversione e i profili configurati.
2. La coda controlla la lease attiva, lo stato della posizione e il nome della
   traccia; firma un grant con fase, job, posizione, profilo, digest, nome, audience,
   identificativo univoco e scadenza non superiore a quella della lease.
3. Il publisher verifica il grant usando i dati effettivi della richiesta e
   riconvalida la lease. Per stage calcola il digest dei byte ricevuti; per finish
   verifica che il ticket rimandi agli stessi byte e allo stesso job/posizione.
   Controlla i limiti prima di processare i dati e non concede privilegi agli altri
   endpoint. Un retry dello stesso job/posizione/digest deve ottenere la ricevuta
   precedente, non creare un doppione. Cambi di digest o riproduzione su un altro
   profilo devono essere respinti.
4. Collaudare tutto in staging senza segreti, storage, catalogo o playlist di
   produzione. Verificare anche lease scaduta, cambio profilo o posizione,
   ticket modificato, concorrenza stage/finish, ripresa dopo arresto e
   revoca/rotazione della chiave. Solo dopo si può pianificare la pubblicazione
   lato server e l'installazione in Windows.

Su questo PC la copia locale del publisher è in
`Documents/Default Project/cloudflare/musicbox-up/src/index.js`, ma è una
versione precedente: non contiene la versione di fase e il relay indicati
dalla produzione. **Non distribuirla.** Prima recuperare la sorgente della
versione attiva (revisionata e recuperabile), senza esportare i suoi segreti.

## Passaggio e rollback

1. Preparare il servizio disabilitato. Esportare la definizione del task
   `Music Box Sync` a fini di rollback, senza includere i suoi file chiave.
2. Quando la coda è inattiva, disattivare il task **prima** di fermarlo, attendere
   conferma che il suo processo e tutti i figli siano terminati. Non avviare il
   servizio se la verifica fallisce. Non cancellare le copie di lavoro, il task,
   i risultati o le ricevute. Migrare le ricevute pendenti solo dopo averne
   convalidato schema/provenienza e riconciliato la relativa lease sul Worker.
3. Provare sotto SCM con autorizzazione di test e un profilo/una risorsa di prova:
   rete HTTPS prima del login, occupazione del job, scrittura soltanto nello
   spool, assenza della seconda istanza e arresto dell'albero. Verificare
   separatamente la rilevazione dei giochi dalla sessione 0. Solo dopo passare
   ad avvio automatico e profili reali.
4. Per il rollback, disabilitare il servizio **prima** di fermarlo; aspettare sia
   servizio sia figli terminati, poi riattivare il task originale senza riscriverne
   le credenziali. Il PIN e i download non entrano nella migrazione.
5. Il collaudo richiede un riavvio concordato con l'utente: non digitare il PIN
   finché un job autorizzato di prova non arriva a esito verificabile da un altro
   dispositivo. Sessione 0 o schermo bloccato non dimostrano un avvio a freddo.

Esito di questa fase: sorgente host compilabile; nessun servizio, ACL, token,
task legacy o dato modificato.

## Operatore: interblocco verificabile

`install-windows-boot-service.ps1` in modalita predefinita `-Mode Check` e
sola lettura: non apre la configurazione, non richiede privilegi e non
registra avvii. Le altre modalita richiedono PowerShell 7 come amministratore
e si eseguono nel seguente ordine solo dopo la messa online del contratto
ristretto e una prova reale di scrittura in un catalogo isolato:

1. Preparare separatamente il bundle sotto `%ProgramFiles%\MusicBoxSync`
   con i nomi esatti richiesti da `Validate-Bundle` e il file
   `verified-files.json` (oggetto nome file -> SHA-256 in esadecimale;
   verificare prima la provenienza di binari e sorgenti). Non dare
   accesso a `Users` o a tutta `LocalService`: usare il SID restituito da
   `sc.exe showsid MusicBoxSync`. I proprietari dei percorsi sono
   amministratori o SYSTEM; ereditarieta disabilitata, nessun link.
   Dare lettura/esecuzione al SID per bundle e configurazione e modifica
   solo in `%ProgramData%\MusicBoxSync\jobs`. La configurazione protetta
   usa il token dedicato del servizio; non copiare quella legacy.
2. Con entrambe le code inattive, avviare lo script con
   `-Mode Cutover -VerifyCanary -ConfirmIdle`. Gli switch sono attestazioni
   esplicite dell'operatore, non prove automatiche. Dopo controllo sanitario
   dei due Worker, ACL, hash e azione legacy attesa, registra il servizio
   **disabilitato**, esporta il task e memorizza lo stato, poi disabilita
   il task e verifica che non esistano processi legacy, neppure un orfano.
   Solo allora avvia il servizio **manuale**, mai automatico al cutover.
3. Produrre e confermare un nuovo canary autorizzato mediante il servizio:
   ricezione, conversione, ricevuta verificata e lettura pubblicata.
   Solo dopo usare `-Mode EnableAtBoot -VerifyCanary`; rifiuta se il task
   legacy e attivo o se il servizio non e il canary manuale esclusivo.
4. Concordare il riavvio a parte. Usare un secondo dispositivo per
   verificare un altro canary effettivo prima del PIN. Nessuna modalita
   dello script riavvia, spegne Windows o cambia accesso, PIN e password.
5. Con `-Mode Rollback`, anche se i Worker non rispondono, il servizio viene
   disabilitato e fermato **prima** di ripristinare lo stato del task legacy.
   Se un orfano non termina, lo script si ferma senza riabilitare una
   seconda istanza. Non cancella la registrazione disabilitata, le
   ricevute, lo spool o le copie. Conservare il backup XML nel bundle
   protetto; la modalita legacy install non modifica il task mentre
   esiste il servizio.

Test non invasivi: `tests/test-musicbox-boot-transition.ps1` esercita le
transizioni tramite adattatori fittizi, incluso un orfano da ogni lato.
`tests/test-musicbox-windows-sync-service.ps1` verifica il Job Object
con figli locali innocui. Nessuno dei due installa il servizio.
