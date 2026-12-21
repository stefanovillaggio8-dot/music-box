# Handoff — un solo convertitore Music Box

Il pilota locale in questa cartella è una prova ausiliaria, **non** un secondo servizio da installare. La priorità è il percorso nativo già in sviluppo (MusicBoxSync + runner Windows + publisher protetto), con il checkpoint di GianMarlon del 21 dicembre. Non integrare il publisher locale del pilota nella produzione.

## Materiale già verificato
- Commit del pilota: ac76250c470531f009e8a6ab28d3fede4f3e7459; 9 test offline con FFmpeg reale, audio sintetico e copertina originale. I casi A–B–A, ripresa, profilo dinamico, hash errato, profilo non autorizzato e ricevuta mancante possono essere riusati come regressioni.
- Il precedente risolutore QA di GianMarlon dispone di prove su identità, alias, profilo e fonte autorizzata. Consultare il checkpoint più recente prima di ripetere test o modificare sorgenti.

## Obiettivo congiunto
1. Aggiungere una sola UI di lotto YouTube (nessuno Spotify), profili ottenuti dal registro autenticato nativo, consenso diritti e posizione di ogni URL. Non aggiungere credenziali al client.
2. Usare il risolutore nativo attendibile, con recordingId, revisione e sourceWitness conservati fino al runner. Le identità non verificate restano review. Nessun download diretto da streaming o aggiramento di restrizioni.
3. Riutilizzare l'engine di conversione e la pipeline di pubblicazione già approvate da GianMarlon. Riuso dei file nel profilo solo con proof, hash e readback, pubblicazione progressiva ed esattamente una volta. Licenza copertine indipendente.
4. Test di integrazione QA isolati, con endpoint di prova; coprire account futuri, A–B–A, alias, ricevute incerte, perdita lease, interruzione, catalogo parziale, pubblicazione indirizzata al profilo errato. Nessuna pubblicazione reale o modifica alle credenziali, a main o al servizio installato.
5. Congelare il ramo del pilota come fixture; non sviluppare un secondo convertitore. Prima di ulteriori lavori, identificare branch/checkpoint canonico e dividere i cambiamenti per evitare conflitti. Mantenere il PC spento, zero costi extra e QA only. Il pilot Windows reale rimane subordinato alle autorizzazioni già richieste.

Questo file è una consegna asincrona, non conferma che GianMarlon l'abbia già ricevuta o letta.
