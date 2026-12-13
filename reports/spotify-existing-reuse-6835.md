# Music Box 6.835: riuso dei file già nella libreria

In **Playlist Spotify**, su un elenco Spotify completo già salvato, **Crea da brani già in libreria** riconosce le registrazioni esatte del profilo e verifica i file prima di salvare la playlist. Non ricopia MP3, non scarica audio da Spotify e non permette di leggere un altro profilo. Se manca una posizione, il file non è verificato o la corrispondenza è ambigua, non crea una playlist parziale. Conserva l'ordine e le occorrenze duplicate. La playlist così creata è locale a questo dispositivo: non viene inviata all'endpoint storico di condivisione.

- 23 controlli mirati superati, zero falliti. Controllati anche allineamento tra pagina e cache dell'app, deduplicazione, isolamento profilo e gestione degli elenchi incompleti.
- Prova del browser con l'app reale e un elenco salvato di tre posizioni fornito dal test. Due MP3 già pubblicati con licenza, **June 2023 - Instrumental** (Kontext) e **Morning Blue** (Josh Woodward), sono stati effettivamente decodificati e riprodotti. Verificati la ripetizione intenzionale, il passaggio al brano successivo, la riapertura dell'app senza creare un doppione, e zero scritture verso i servizi di produzione durante il test. Il test non interroga Spotify.
- Non attiva il nuovo lettore di playlist lunghe, non modifica Worker, coda o convertitore, non introduce nuove pubblicazioni audio e non prova la sincronizzazione remota né il funzionamento integrale a PC spento.

## Verifica successiva, 6.836

Il controllo remoto di catalogo della 6.835 ha rilevato che i due nuovi identificativi non erano separati dalla classificazione delle copertine. La 6.836 li tratta solo come corrispondenze di registrazione, senza modificare le copertine. Il conteggio nel manifesto è stato aggiornato da 1.280 a 1.282, in linea con le voci già presenti, senza aggiungere o rimuovere brani. Gli audit locali in sola lettura di catalogo e copertine e la prova di creazione e riproduzione nel browser sono passati sulla 6.836.
