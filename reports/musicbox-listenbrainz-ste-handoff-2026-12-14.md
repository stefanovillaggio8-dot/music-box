# Music Box / ListenBrainz: handoff per OpenCode

Candidato derivato da ec55376e2fd4f752c34b2db5beab22a13a5c59ec. Nessun deploy o intervento sul servizio Windows. Entrambe le opzioni ListenBrainz restano disattivate in produzione e il controllo del rilascio blocca un manifest che le abiliti. Cron, namespace dei Durable Object e conversione programmata invariati.

## Riscontro principale

OpenCode ha ottenuto 24 risultati sulla playlist piccola e 63 su Barbamusica con account gratuito. Non sono prova di completezza. [ListenBrainz](https://github.com/metabrainz/listenbrainz-server/blob/882823c330630550c2114108a75aec5b1f82b333/listenbrainz/troi/import_ms.py#L3-L19) chiama Troi, che [pagina la Web API ma riduce ogni posizione a titolo/artista](https://github.com/metabrainz/troi-recommendation-playground/blob/582a0bc1c780a96c6d287fae4003d4c3d37720dc/troi/tools/spotify_lookup.py#L186-L226). Poi [scarta lookup mancanti e può perdere un blocco di lookup fallito](https://github.com/metabrainz/troi-recommendation-playground/blob/582a0bc1c780a96c6d287fae4003d4c3d37720dc/troi/tools/common_lookup.py#L28-L52). La risposta non conserva indice originale, Spotify ID, snapshot o totale. Non attribuire le 49 posizioni mancanti a un singolo stadio senza evidenza precedente.

**Non rilanciare il collaudo remoto per default.** Il GET ufficiale salva una copia su ListenBrainz, [pubblica per impostazione predefinita](https://github.com/metabrainz/troi-recommendation-playground/blob/582a0bc1c780a96c6d287fae4003d4c3d37720dc/troi/playlist.py#L33-L44); anche un timeout può avere creato la copia. Non inserire token in chat, log, sorgenti o riga di comando.

## Contratto del candidato

- Azioni listenbrainz-ste-status/connect/revoke: solo Ste, coppia di autenticazione indipendente e origin esatto Music Box. Connect verifica token e account con l'endpoint ufficiale /validate-token; il DO conserva solo cifrato AES-GCM con chiave dedicata e generazione di revoca.
- Azione listenbrainz-ste-review: disattivata per default; eventuale prova tenuta separata, con conferma esplicita publishPublicCopy:true e URL originale. Nessuna chiamata da anteprima passiva, cron o allarmi; niente retry automatico dopo esito incerto. Risultato sempre complete:false, sourceTotal:null, queued:false; copyPosition si riferisce solo alla copia.
- Nessun piano spotify-verified e nessuna pubblicazione possono derivare dall'anteprima. MBID non dimostra versione della registrazione o diritto d'uso audio.

## Passaggio per OpenCode

Condividere SHA e percorso del provider già sviluppato, senza token, e confrontare il contratto. Una via completa richiede una fonte autorizzata in sola lettura che esponga tutte le posizioni originali prima del mapping e attesti identità, totale, snapshot e continuità. Un cambio a monte dovrebbe restituire anche le posizioni non abbinate, gli ID Spotify e gli indici assoluti. Se c'è già un manifesto integrale autorizzato, usare MusicBrainz soltanto come arricchimento per URL traccia/ISRC verificato e conservare ambigui e indisponibili. Non ricostruire gli indici dalla sola copia e non declassare l'origine a manuale/Embed. Dopo la dimostrazione di completezza, usare l'esistente percorso Worker → MusicBoxSync → publisher con licenze per singola posizione.

Le prove di questo ramo usano risposte ListenBrainz simulate, il router Worker reale e cifratura/SQLite reali in locale; sono separate dall'esperimento remoto riportato da OpenCode.
