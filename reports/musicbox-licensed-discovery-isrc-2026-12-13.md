# Verifica reale della ricerca audio autorizzata, 13 dicembre 2026

**Ambiente:** Dot Cloud, senza usare il PC dell'utente. Solo letture di cataloghi pubblici autorizzati e conversione locale nel cloud. Nessun input da Spotify, job di produzione, file pubblicato, playlist sincronizzata o test su iPhone fisico.

## Caso corretto: The Voices

- Registrazione indipendente: **The Voices**, Kevin MacLeod, ISRC `USUAN1100046`.
- Il risolutore precedente restituiva `no-authorized-source`: Commons usa il suffisso `(ISRC USUAN1100046)` anche in ObjectName. Il catalogo dell'autore confermava già la registrazione e 255 s, ma non autorizzava da solo il file.
- Il risolutore corretto ha restituito `ready` su risposta reale. Conferma indipendente dal [catalogo dell'autore](https://incompetech.com/music/royalty-free/pieces.json) e dalla [scheda Commons con licenza CC BY 3.0](https://commons.wikimedia.org/wiki/File:The_Voices_(ISRC_USUAN1100046).mp3). I metadati indicano 255.060 s. Il risultato mantiene URL e licenza Commons, credito attribuito e SHA-1.
- Scaricamento diretto del file autorizzato: HTTP 200, 10.341.142 byte. SHA-1 `170105b465dc8885da531ccf0c7f665b4e20e5db` coincide con l'API Commons. SHA-256 `6b6faf6291ac9bfe800b4ac22ce9252a87a03488ed12d2d5730bffb968827b77`. Decodifica completa FFmpeg: 255.059592 s, nessun errore. L'ultima lettura del risolutore ha confermato lo stesso digest senza riscaricare il file.
- Il fallback non si applica senza ISRC esplicito, senza catalogo dell'autore, su una versione differente, su un diritto incompatibile, se esiste già un risultato valido o una corrispondenza plausibile che va verificata. Due byte diversi idonei rimangono ambigui. Nessun permesso Cloudflare o regola del convertitore è stata ampliata.

## Controllo indipendente della conversione

Il percorso già esistente ha scelto automaticamente **Carefree**, Kevin MacLeod, come [OGG con licenza CC BY 3.0](https://commons.wikimedia.org/wiki/File:Kevin_MacLeod_-_Carefree.ogg), con SHA-1 `c35c07c3ea9d5c0f610c9f119e1041f9d2ab4244` verificato sul contenuto. L'input misurato era 205.139592 s, stereo 44,1 kHz. Usando nel Dot Cloud le stesse opzioni FFmpeg e i controlli del convertitore esistente, l'uscita MP3 è durata 205.165714 s, stereo 44,1 kHz a 201.721 bit/s, 5.173.894 byte. SHA-256 `d2c664e01e25f02349c5b0ae40bf761499252fe1c46d0a7ba7b367d8723cdbaa`. Decodifica integrale e tag di attribuzione verificati. Non è stato avviato il job cloud di produzione.

## Verifiche di regressione

`node --test tests/musicbox-sync-discovery.test.mjs`: 35/35 test mirati. Il singolo nuovo test ha prima riprodotto il mancato riconoscimento e poi verificato il nuovo comportamento e i casi negativi. I 182 test del precedente rapporto non sono stati rieseguiti.
