# Avvio Windows prima del PIN: prerequisiti e verifica

**Non installare su altri PC senza completare i controlli qui sotto.** `WindowsSyncService.cs` è il processo host SCM,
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

## Contratto di pubblicazione ristretto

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

Il servizio sul PC di riferimento è stato verificato con un solo runner in Sessione 0 e il task legacy disabilitato. La prova end-to-end sotto SCM non prova l'avvio prima del PIN.

## Collaudo fisico senza alterare PIN o avvio automatico

1. Prima dello spegnimento autorizzato, salvare il valore BootUtc dal rapporto
   in sola lettura **measure-windows-boot.ps1**; verificare servizio attivo,
   Sessione 0, un solo runner e task legacy disabilitato ma ripristinabile.
2. Ottenere conferma esplicita, quindi spegnere normalmente. Da iPhone, a PC
   spento, accodare in Ste un singolo audio di prova autorizzato con un titolo
   univoco. Registrare orario UTC e riferimento della richiesta.
3. Accendere il PC e lasciare la schermata del PIN visibile per il tempo necessario
   al servizio ad avvio ritardato e all'intero ciclo. Non sostituire questa
   sequenza con il blocco di una sessione già aperta. Su iPhone controllare che
   il nuovo brano sia nel catalogo e parta, non soltanto che l'invio sia accettato.
   Registrare l'orario UTC della prima verifica effettiva.
4. Dopo l'accesso, eseguire il rapporto con PreviousBootUtc, QueuedFromPhoneUtc e
   PublishedAndVerifiedUtc. Il rapporto non assume che un servizio in Sessione
   0 sia partito prima del login: servono l'orario del nuovo boot e l'evento
   di accesso interattivo (il registro Security può richiedere elevazione).
   Non abilitare l'audit o modificare configurazioni di sicurezza per forzarlo.
   Corroborare la pubblicazione con lo stesso lavoro, la ricevuta e il file
   audio effettivo. Non usare l'orario di un commit come prova di riproduzione.
5. Il collaudo di pubblicazione diretta da MP3 su iPhone va tenuto separato:
   completare invio e riproduzione mentre il PC resta spento; non confondere
   questo percorso con la coda di conversione Windows.
