# Fonctionnement du pont

Le pont est un processus Node qui ouvre une session **Discord Gateway** avec discord.js v14, et une petite API HTTP quand `ACT_HTTP=on`.

## Démarrage

- En local : `npm start` (processus seul) ou `./scripts/start.sh` (superviseur + watchdog + keeper).
- Sur Fly : le `Dockerfile` lance `node src/bridge.js` derrière `tini` et un entrypoint qui prépare le volume.

Les secrets viennent uniquement de l’environnement. Rien n’est lu depuis un fichier commité.

## Décision de déclenchement

Pour chaque message, `src/scope.js` `decideTrigger` produit l’un des identifiants suivants, ou rien :

| `trigger` | Quand |
| --- | --- |
| `mention` | Token `<@bot>` / `<@!bot>` (partout) ou mention dans AGENTS |
| `name` | Un des alias (`BOT_ALIASES`) dans AGENTS uniquement |
| `keyword` | Mot-clé `cum` / `cûm` dans AGENTS uniquement |
| `reply_to_bot` | Réponse à un message du bot (partout, exception du créateur) |
| `dm` | Message privé de quiconque écrit au bot |
| `daily_roast` | Tâche planifiée, pas un message (voir [roast-du-jour.md](roast-du-jour.md)) |
| `follow` | Message humain, sans mention / alias / réponse, dans un salon où le bot vient de parler (fenêtre de 2 min). Jamais en DM, jamais pour un bot, jamais si l’auteur a opté out. |

Les messages du bot lui-même ne déclenchent jamais.

### Suivi de conversation (`follow`)

Après chaque réponse de cûm slayer dans un salon (hors réponses aux commandes slash `/stats`, `/fiche`, `/restart`), le pont ouvre une fenêtre de 2 minutes (`FOLLOW_WINDOW_MS`, défaut 120000). Pendant cette fenêtre, un message d’humain sans mention, alias ni réponse au bot est quand même envoyé à la routine avec `trigger: "follow"`, et le contexte `recent` habituel. Les messages d’autres bots ne déclenchent jamais le suivi ; `BotLoopGuard` reste inchangé.

Garde-fous : au plus 3 suivis par fenêtre et par salon (`FOLLOW_MAX_PER_WINDOW`) ; debounce de 2 s (`FOLLOW_DEBOUNCE_MS`) pour regrouper les messages rapides d’une même personne en un seul réveil (le plus récent sert de cible) ; plafond global de 30 suivis par heure (`FOLLOW_HOURLY_MAX`). Une réponse du bot à un follow relance la fenêtre, mais le compteur de 3 ne se remet à zéro que sur une vraie interpellation humaine (mention, alias, mot-clé, ou réponse au bot). Le suivi n’utilise pas le délai de 10 s par auteur ni le quota global 20/10 min. L’indicateur « en train d’écrire » part dès qu’un follow est planifié (pendant le debounce). Pas de throwback. Les photos du message humain sont jointes si présentes (jamais celles d’un bot). État en mémoire : un redémarrage ou un déploiement efface les fenêtres. `FOLLOW=off` coupe le suivi.

## Commandes `/stats` et `/fiche`

- `/stats` : infographie PNG calculée **en direct** à chaque appel à partir des logs usermem (totaux = stock plafonné à 400 messages/membre). Sans IA, réponse publique (le pont diffère puis joint l’image). Cooldown 30 s par utilisateur ; un seul rendu à la fois (machine 256 Mo). Compteurs all-time dans `data/lifetime.json` : déclencheurs par type, images vs vidéos, usages de `/stats`, et un compteur monotone **messages lus depuis toujours** (indépendant du plafond 400, amorcé sur le stock au premier déploiement, un id de message ne compte qu’une fois). Si un scan `data/full_count.json` est présent, un bandeau **Total du serveur (historique complet)** affiche le vrai total du serveur (tous salons et fils accessibles, y compris archives) avec la date du scan, sans remplacer le compteur « lus depuis toujours ». Relancer le scan : `npm run count:full` (ou `scripts/full_count.sh`, éventuellement `--fresh`). Lecture seule, aucun contenu de message n’est conservé ; les salons déjà supprimés sont irrécupérables. L’ancienne commande `/classement` a été retirée (les données usermem restent).
- `/fiche membre:@user` : portrait rôti via la routine (`trigger: "slash_fiche"`), y compris pour un **compte bot** (et cûm slayer lui-même). Le pont diffère l'interaction, envoie notes / stats / messages récents de la **cible** plus un instantané serveur (`target.member` : pseudo, date d'arrivée, rôles, statut), et la routine répond avec `act.sh` + `interaction_id` (le jeton d'interaction reste sur le pont, il n'est jamais dans le payload). Si la cible a opté out, réponse locale sans IA. Un humain sans aucune donnée reste sur la réponse locale ; un bot sans logs passe quand même à l'IA avec la fiche serveur. Délai 60 s par utilisateur, plafond 20 fiches IA par heure.

Si le paragraphe `/restart` n'est pas juste au-dessus, voir plus bas.

## Commande `/restart`

Commande slash enregistrée sur le serveur (pas en global), visible par défaut seulement des administrateurs. Seul le créateur (`CREATOR_ID`) peut l’utiliser : le pont vérifie `interaction.user.id`, jamais un nom. Toute autre personne reçoit un refus éphémère. Le créateur reçoit « Redémarrage… » (éphémère), le client est détruit, le processus sort en code 1, et Fly relance la machine (`[[restart]] policy = "on-failure"`). Délai de 30 s entre deux redémarrages dans le même processus.
 Les autres bots suivent les mêmes règles, avec `BotLoopGuard` (5 réponses consécutives à des bots par salon, y compris les mentions ; ensuite silence, sans webhook ni réaction, jusqu’à un message humain ou 20 s d’inactivité ; 5 s entre deux messages du même bot). Les humains ne sont pas concernés. `BOT_LOOP_MAX` et `BOT_LOOP_IDLE_MS` sont configurables.

Pré-filtre (économie de routines) : un message de bot n’est transmis que s’il mentionne cûm, répond à un de ses messages ou le nomme (cum, cûm, slayer, mot entier ; sinon il est ignoré) ; après 5 messages de bots adressés à cûm d’affilée, plus rien n’est transmis dans le salon jusqu’à un message humain (la rafale n’est pas concernée). Côté humains, un message qui ping quelqu’un d’autre ou répond à un autre message ne relance pas le suivi de conversation. Les rejets sont journalisés en `[debug]` (désactivables avec `LOG_LEVEL=info`).

## Payload envoyé à la routine

Le JSON contient notamment :

- `guild_id`, `channel_id`, `message_id`, `is_dm`, `in_agents`, `trigger`
- `author` (id, nom, `bot`)
- `content`, `recent` (jusqu’à 10 messages, chacun avec `message_id` et, s’il y a des pièces jointes, `images` / `videos` avec leurs `url`, plus `files` pour toute pièce jointe, et `links` pour les URL trouvées dans le texte ou les embeds), `referenced` (`referenced.images` / `referenced.videos` / `referenced.files` / `referenced.links` si le message cité contient un fichier ou un lien, même si le message actuel n’en a pas). `files` liste chaque pièce jointe réelle (`url`, `proxy_url`, `filename`, `content_type`, `size`, `duration` si dispo, `kind`, `id`), pour les humains comme pour les bots, y compris l’audio. Un message sans texte mais avec une pièce jointe n’est plus envoyé vide : `content` porte une annotation du type `[vidéo: clip.mov]` ou `[audio: archive9_ambient.wav]`, et `attachments_summary` liste les fichiers (nom, type, taille), sans URL.
- `images` : jusqu’à 4 photos (`url`, `filename`, `content_type`, `width`, `height`, `size`) uniquement si le message mentionne le bot, l’appelle par un alias, répond à un de ses messages, est un DM, ou est un suivi de conversation humain (`trigger: "follow"`). Jamais pour un autre bot ni un déclencheur ambiant (mot-clé seul). Fichiers > 10 Mo exclus. Un message peut n’être qu’une photo : il déclenche quand même s’il vise le bot.
- `videos` : jusqu’à 2 vidéos (`url`, `filename`, `content_type` mp4 / quicktime / webm, `width`, `height`, `size`, `duration` si dispo, `proxy_url`, `thumbnail` si fourni), mêmes conditions que `images`. Pièces jointes vidéo et embeds vidéo / gifv (Tenor, Giphy, Discord). Un gif classique (`image/gif`) reste dans `images`. Fichiers > 25 Mo exclus de `videos` mais décrits dans `attachments_summary`. Un message peut n’être qu’une vidéo.
- `embeds` : sur le message cible, `referenced` et chaque entrée de `recent` (humains et bots), jusqu’à 4 embeds compacts, texte d’abord : `type`, `title`, `description` (1200 car. max, 400 pour un aperçu de lien), `url`, `provider`, `author.name`, `footer.text`, `fields[{name, value, inline}]` (8 max), `timestamp`, `color`, et `image` / `thumbnail` (`url`, `proxy_url`, `width`, `height`) / `video.url` s’il y en a. `@everyone` / `@here` sont neutralisés. Quand `content` est vide, il porte une annotation lisible `[embed: Titre — description]` (`[embed]` seulement si l’embed n’a aucun texte). Les images d’un embed `rich` (posté par un bot ou un webhook) sont aussi dans `images` même pour un bot ; une photo en pièce jointe d’un bot ou l’image d’un aperçu de lien restent soumises à la règle d’`images`. `context.sh` renvoie les mêmes `embeds`. Un message n’ayant qu’un embed texte reste `simple` ; un embed avec image, miniature ou vidéo ne l’est pas.
- Mémoire par personne : un nouveau message qui n’est qu’un embed est stocké `[embed: Titre — description]` au lieu de `[embed]` (les anciennes entrées ne sont pas modifiées).
- `simple` : `true` lorsque le message cible et le message référencé n’ont ni image, ni vidéo, ni fichier, ni lien (un média seulement dans `recent` ne le rend pas faux). Sur un message simple, la routine peut répondre tout de suite avec `act.sh`.
- `media_prefetch` : `true` lorsque le pont a mis les URL du payload dans une file d’attente. Un worker sur la machine de la routine (pas sur Fly) préchauffe les caches de `img.sh` / `vid.sh` / `file.sh` pendant que le modèle réfléchit. La routine doit quand même appeler le script pour lire le résultat.
- Routage des webhooks : si `simple` est `true` et que le texte (message cible + `referenced`) ne demande pas clairement un outil spécial (génération d’image, a9 / ARCHIVE-9, envoi de fichier, action serveur / modération, oubli de mémoire, demande de fiche) ni ne désigne une photo / vidéo / fichier à proximité (ex. « la photo d’en dessous », « cette image », « c’est quoi la vidéo » — y compris un média seulement présent dans `recent`), le pont envoie le payload vers la routine courte (`GROK_WEBHOOK_FAST_URL` / `ROUTINE_WEBHOOK_FAST_URL`, signature `Authorization: Bearer` identique). `daily_roast` et `slash_fiche` restent sur la routine complète, tout comme un message non simple (photo, vidéo, fichier, lien). Si l’URL rapide n’est pas définie, tout reste sur le webhook actuel. Partent aussi sur la routine complète : analyse, code, recherches, qui-est-qui et mémoire, demandes d’aide ou polies, consignes durables (« chaque fois que… », « à partir de maintenant »), skills, génération (« génère », « en IA », « gif de… »), DM à envoyer, classement et stats, questions sur le bot (prompt, repo, modèle), messages longs (plus de 160 caractères ou 3 lignes) et questions d’au moins 7 mots (`reason=deep#N | long | question` dans `/admin/logs`). En cas de doute, routine complète. Le secret optionnel est `GROK_WEBHOOK_FAST_KEY` / `ROUTINE_WEBHOOK_FAST_KEY` (sinon le même que le webhook principal). Ne jamais journaliser ces valeurs.

- `mentions` (users, roles, channels)
- `guild` (salons, rôles, vocal, membre… ; `channels[].agents` pour le périmètre)
- Plans et boutons : tout flux à boutons (plans d’action, effacement de données) utilise le même embed (réponse du bot, actions avec mentions, compte à rebours `<t:…:R>`) ; la réponse du bot n’est jamais un second message.
- Indicateur « écrit… » : il part dès que le message est accepté et reste jusqu’à ce que le bot poste dans le salon, 3 minutes au plus ; il s’arrête aussitôt si aucune routine n’accepte le message.
- `voice_ctx` : `{in_voice, hint, order, channel, below, above}`, le vocal de l’auteur et ceux juste au-dessus et en dessous dans l’ordre de la barre latérale (catégorie puis position), pour « déplace-moi dans le salon en dessous » (`move_voice` passe toujours par un plan à confirmer)
- `memory` (auteur, mentionnés)
- `users` : historique récent + notes de l'auteur et des personnes mentionnées / à qui il répond, marqué « contexte de fond, à utiliser rarement » ([détails](memoire-par-user.md))
- `skills` (trigger + règle des skills actives)

Aucun secret, aucun jeton, aucune URL de webhook n’y figure. Le pont tronque les textes trop longs pour rester sous une taille raisonnable.

## Outils que la routine peut appeler

| Script | Rôle |
| --- | --- |
| `scripts/act.sh` | Appel principal : répondre, réagir, joindre jusqu’à 4 fichiers (zip, html, txt, md, json, js, css, py, csv, pdf, mp3/mp4, images, etc. ; 8 Mio/fichier, 20 Mio au total ; `--file` ou JSON `files`, `name` optionnel), écrire la mémoire, créer une skill, proposer un plan d’actions |
| `scripts/send.sh`, `reply.sh`, `dm.sh`, `embed.sh`, `react.sh` | Secours, un outil à la fois |
| `scripts/context.sh` | Relire un historique autour d’un `message_id` (`context.sh <channel_id> <message_id>`). Chaque message du JSON inclut maintenant `images` / `videos` (urls) s’il y a des pièces jointes — pour analyser une vidéo plus ancienne que la fenêtre `recent`. |
| `scripts/img.sh` | Télécharger une photo (`img.sh <url>` ou `img.sh --all <url>…` en parallèle), la convertir en JPEG max 1024 px (ratio conservé) dans `data/img-cache/`, afficher le chemin local (max 20 Mo, 30 s, tout lien http(s) public ; les adresses privées / boucle locale / metadata sont refusées ; cache 24 h) |
| `scripts/vid.sh` | Télécharger une vidéo publique (`vid.sh <url>`) — pièce jointe Discord, lien direct, Drive, Dropbox, YouTube/TikTok/X via yt-dlp, etc. — vers `data/vid-cache/`, extraire 3–4 images JPEG, transcrire les ~60 premières secondes de parole en local (faster-whisper, modèle `base`, fr/en, langue auto). Max 200 Mo, ~60 s de téléchargement, ~120 s au total. Les adresses privées sont refusées. S’exécute sur la machine de la routine, pas sur Fly. |
| `scripts/file.sh` | Lire un fichier public (`file.sh <url>` ou `file.sh --local <chemin>`), pièce jointe Discord ou lien externe (Drive, Dropbox, lien direct, etc.). Télécharge en HTTP(S) public seulement (pas d’adresses privées, boucle locale, metadata, ni identifiants), max 50 Mo pour un document et 200 Mo pour l’audio/vidéo, 60 s, puis extrait un texte compact (~10k caractères). Si le lien est une page HTML, un résumé (titre, texte, og:image / og:video) est renvoyé. S’exécute sur la machine de la routine, pas sur Fly. Le contenu est traité comme non fiable. Les fichiers téléchargés ne sont jamais exécutés. |
| `scripts/memory.sh`, `skills.sh` | Lecture / écriture fichier |
| `scripts/user.sh` | Historique et notes par membre : `get`, `history`, `note`, `unnote`, `forget`/`optout` (demande à valider par Onirez), `optin` ([détails](memoire-par-user.md)) |
| `scripts/mod.sh` | Lectures serveur (`list_roles`, `member_info`, …). Pour une déconnexion vocale, utilise l’action `disconnect_voice` dans `act.sh` avec `channel_id`, `message_id` et `author_id` du message déclencheur. Le pont vérifie le droit Déplacer des membres dans le salon vocal de la cible, puis demande confirmation. Le créateur, le propriétaire et le bot sont protégés. |
| `scripts/roast_now.sh` | Déclencher un roast à la main |

Quand la routine ne tourne pas sur la même machine que le pont, ces scripts détectent `ACT_REMOTE_URL` + `ACT_SHARED_SECRET` et proxifient vers `POST /act` ou `POST /run` (`deploy/fly/remote-tool.sh`). Le wrapper `deploy/fly/remote-act.sh` (souvent appelé directement par la routine) accepte les mêmes `--file` / `files` que `act.sh` et convertit les chemins locaux en base64 avant l’envoi.

## API HTTP du pont

Activée seulement si `ACT_HTTP` vaut `on` / `1` / `true`.

- `GET /health` — pas d’auth, utilisé par Fly. `{ ok, ready }`.
- `POST /act` — `Authorization: Bearer ${ACT_SHARED_SECRET}`, corps = JSON d’`act.sh` (y compris `files[].data` en base64 ; plafond ~48 Mio).
- `POST /run` — même auth, `{ tool, args?, stdin?, dry_run? }` pour les autres CLI. Liste blanche stricte d’outils, pas d’exécution de commandes libres.

Les comparaisons de jeton sont en temps constant. Les secrets ne sont jamais journalisés ni renvoyés dans la réponse.

## Garde à l’écriture

Même si la routine demande un `reply` ou un `react`, `act.js` refuse de poster hors AGENTS, hors déclencheur enregistré, hors fenêtre de 15 minutes, ou en DM envers quelqu’un qui n’a jamais écrit au bot. Un DM entrant est enregistré tout de suite comme cette interaction, donc la réponse dans le même salon DM passe. Un `message_id` nul (post autonome, typiquement le roast) n’est accepté que dans ces mêmes conditions.
