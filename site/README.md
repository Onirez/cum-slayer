# Site de cûm slayer

Site web du bot, réservé aux membres du Royaume (connexion Discord obligatoire).
En production, le site tourne dans le pont Discord. Le mode démo local utilise des données fictives.

## Interface

Même ossature sur toutes les pages (`site/shell.js`) : menu à gauche (jeux, pages ; repliable, choix gardé dans le cookie `cs_rail`, réduit d'office sur une fenêtre étroite), en-tête avec le portefeuille (solde, quotidien, prêt, série, banque, prison), la recherche (jeux, pages, membres) et le compte, pied de page. Sur téléphone, une barre du bas et le menu en tiroir. Une page de jeu met le panneau de mise à gauche et la table à droite (l'inverse, l'un sous l'autre, sur téléphone), avec un mode théâtre, les règles, les parties récentes et les autres jeux.

Couleurs et dessins de cûm slayer : le rose et le jaune de sa bannière sur un fond bleu nuit, les coups de pinceau (`pinceau.svg`), le nom au marqueur (`logo.svg`), les décors 3D (`deco-*.webp`) et les affiches des jeux (`casino-*.webp`). Icônes : une seule planche, `icones.svg`. Gabarits : `site/views.js` (pages), `site/casino-views.js` (casino).

## Pages
| Chemin | Contenu |
|---|---|
| `/login` | Mur d'entrée : connexion Discord (ou connexion démo en maquette) |
| `/` | QG : rang, solde et prochain rang à prendre, les jeux, statut du bot (en ligne, version), compteurs, podium de la semaine, clash le plus voté |
| `/casino` | Accueil du casino : quotidien, banque et tables communes, une affiche par jeu (`site/public/casino-<jeu>.webp`) avec recherche et filtres, puis les dernières parties, les siennes et les classements (plus riches, meilleurs bilans, plus gros gains) |
| `/?redirect=casino` | Lien utilisé par le site Royaume Games : mène à `/casino`, après la connexion s'il le faut |
| `/casino?jeu=blackjack\|mines\|pont\|crash` | Casino : les mêmes parties, soldes et banque que sur Discord (voir plus bas) |
| `/casino?jeu=echecs\|puissance4\|pfc` | Échecs et puissance 4 (contre l'IA ou un membre) et pierre-feuille-ciseaux (contre un membre), avec les récompenses et les mises de `/pfc`, `/echecs` et `/puissance4` |
| `/casino?jeu=casse` | Casse de la banque en équipe, la même que `/casse` |
| `/casino?jeu=roulette\|poker` | Roulette et poker entre membres, les mêmes tables que `/roulette` et `/poker` |
| `/classement?periode=7j\|30j\|tout` | Classement issu de l’historique Discord. Les graphiques d’activité restent basés sur les messages en mémoire. |
| `/membres?q=&tri=activite\|messages\|clashs\|nom` | Trombinoscope avec recherche et tri. Un badge « Fiche » marque les membres qui ont une fiche rédigée. L’onglet `?type=bots` affiche les bots qui ont une activité ou des notes enregistrées. |
| `/membres/<id>` | Fiche d’un membre ou d’un bot avec les notes partagées et les messages des salons accessibles au lecteur (`/fiches/*` redirige ici). Le classement ouvre aussi les fiches des bots. |
| `/moi` | Sa propre fiche ou un état vide si elle n'existe pas |
| `/hall-of-fame` | Clashs élus par les réactions et blagues épinglées dans AGENTS |
| `/hall-of-fame/<id>` | Message original et jusqu’à cinq messages avant et cinq après, chargés depuis Discord |
| `/guide` | Commandes (`/stats`, `/fiche`, `/restart`) et règles |
| `/admin/logs?q=&n=` | **Créateur et admins du site seulement** (`CREATOR_ID` et `SITE_ADMIN_IDS`, vérifiés dans le code ; 404 pour les autres, lien absent du menu). Journal du pont, du plus récent au plus ancien, filtre texte (n = 100, 300 ou 1000 lignes ; plusieurs mots séparés par une barre verticale = ou) et raccourcis (routage, `match=`, blocages, erreurs) |

## Logs admin

Le pont copie sa sortie (stdout/stderr) dans `<DATA_DIR>/logs/current.log` et `previous.log` (2 Mio chacun, rotation) pour que la page `/admin/logs` dépasse les ~100 lignes gardées par Fly. Les jetons Discord, URL de webhook, `Bearer …` et valeurs `key/token/secret/password=…` sont masqués avant écriture. `LOG_STORE=off` désactive le stockage. Les logs contiennent des identifiants Discord : ils ne sont visibles que du créateur et des admins du site.

Suivi : cliquer un `message=ID` filtre tout son parcours (route, durée du webhook, latence de la réponse). Les lignes identiques consécutives sont regroupées (×N), et le nom d’un identifiant connu s’affiche au survol (caches Discord, aucun appel API). La carte Modèle et routage montre la latence p50/p95 par chemin (rapide, OpenRouter, complet) et 7 jours d’activité ; une réponse de 120 s ou plus colore sa ligne et apparaît dans la carte Santé (signal sur le site seulement, jamais de DM). Les compteurs horaires sont gardés 14 jours dans `<DATA_DIR>/log_history.json`.

## Accès aux données

- Les pages membres exigent une session Discord et l'appartenance au Royaume. Le pont revérifie l'appartenance au maximum toutes les 60 secondes et invalide ce cache dès qu'il reçoit le départ d'un membre. Une ancienne session doit être renouvelée après un retour sur le serveur.
- Les membres connectés peuvent lire les notes partagées (décision du propriétaire, 2026-12-01). Les notes ne portent pas d'identifiant de salon d'origine.
- La fiche rédigée d'un membre (personnalité, intérêts, running jokes, relations, anecdotes, angle de roast) vient de `<DATA_DIR>/fiches/<id>.json`, en lecture seule, séparée de `data/users` et `data/memory`. Le site et `/fiche` ne montrent jamais ce qui est marqué « (salon privé) » (ou `prive: true`) ni ce qui ressemble à un numéro de téléphone, une IP ou un e-mail. `/fiche` répond tout de suite avec l'embed de la fiche (avatar, badge Bot le cas échéant, stats, personnalité en description, intérêts, running jokes, relations, anecdotes, angle de roast), sans appel IA ni quota, quand une fiche existe — y compris pour les bots du Royaume. Un bouton « Voir sur le site » pointe vers `/membres/<id>`. Les membres sans fiche gardent le portrait IA habituel (même prompt, même quota).
- Les extraits et les noms de salons exigent les permissions Discord de voir le salon et de lire son historique. Un salon inconnu du pont est masqué. Pour les fils privés, le site exige la permission de gérer les fils.
- Les entrées historiques enregistrées sans texte affichent uniquement leur date et leur salon, avec la mention « Texte non conservé ».
- Le Hall of Fame affiche au plus 50 clashs classés et 50 blagues épinglées. Les compteurs des fiches et du trombinoscope incluent tous les clashs qualifiés encore conservés auxquels le lecteur a accès. Les identités des personnes qui ont réagi restent privées.
- Les membres en opt-out (`users/_optout.json`) n'apparaissent nulle part.
- Le site est en lecture seule sur les données du bot, sauf le casino, qui joue les parties du membre connecté.

## Casino (`site/casino.js`, `site/duels.js`, `site/casse.js`, `site/roulette.js`, `site/poker.js`, et `casino.js`, `duels.js`, `casse.js`, `roulette.js`, `poker.js` dans `site/public/`)

Blackjack, mines, Cascade, Dice, pont et crash dans le navigateur, avec les moteurs de `src/` : mêmes règles, mêmes ROY, même banque, mêmes bilans, et une seule partie par jeu à la fois, Discord et site confondus. Les mises sont prélevées et les gains versés par l'API des ROY (`src/roy.js`, `src/economy.js`) ; sans `ROY_API_KEY`, seules les parties à 0 sont possibles et la page dit pourquoi. Le site tourne dans le pont, donc les parties en mémoire et leur minuterie sont communes. Quotidien et prêt de la banque sont dans le portefeuille de l'en-tête, sur toutes les pages. `/braquage` et boutique restent sur Discord ; les dons sont aussi dans le portefeuille, annoncés ou non dans le salon.

- `POST /casino/api` : `{ jeu, action, … }` en JSON, depuis une page du site seulement (`Origin` vérifié), par un membre connecté. Actions : `etat`, `jouer`, `quotidien`, `pret`, `salle` (dernières parties, les siennes, nombre de joueurs par jeu, banque ; relue toutes les 6 s), et celles du jeu (`case`, `pas`, `tirer`, `rester`, `doubler`, `separer`, `encaisser`). La réponse contient le nouvel état. Une partie de blackjack, de mines ou de pont lancée sur Discord ne se joue pas depuis le site.
- `GET /casino/flux` : flux SSE du crash (une manche commune à Discord et au site, `src/crash.js`). Une page ouverte sur le crash compte son membre comme présent (`crash.viewing`) : il ne peut plus encaisser sur Discord après avoir vu le crash ici. La page anime le multiplicateur elle-même à partir de l'heure de décollage.
- Dernières parties : les 40 dernières parties misées contre la banque ou au poker, de Discord et du site (`recent` dans `data/economy.json`), sans les membres en opt-out ni partis.
- Ce qui est caché (mines, vitre qui tient, carte du croupier, point de crash) n'est envoyé qu'à la fin de la partie.
- Crash : on est payé au multiplicateur affiché au clic. Le crash est annoncé 0,2 s après son heure, et un clic encore en route est payé, au plus au point de crash. Rendu inférieur à 99,5 % même pour un robot (vérifié dans `tests/test-site-casino.js`).
- Échecs et puissance 4 (`site/duels.js`) : une partie est le même objet que sur Discord, chacun la joue d'où il veut. Actions : `membres` (liste des adversaires), `jouer` (`contre` : `ia` ou un id, `niveau`, `couleur`, `mise`), `accepter`, `refuser`, `coup` (`de`, `vers`, `promotion`, ou `colonne`), `nulle`, `repondre`, `abandonner`. La page relit l'état toutes les secondes environ quand elle attend l'autre. Les coups possibles ne sont donnés qu'au joueur au trait. Pièces : `site/public/echecs.webp` (roi, dame, tour, fou, cavalier, pion ; blancs puis noirs).
- Pierre-feuille-ciseaux (`site/duels.js`, id `pfc`) : `coup` (`coup` : `p`, `f` ou `c`). Le coup de l'autre n'est envoyé qu'une fois la manche finie. Mains : `site/public/mains.webp`.
- Casse (`site/casse.js`) : une seule équipe à la fois, Discord et site confondus. Actions : `jouer` (`mise`, `role` : ouvre l'équipe ou la rejoint), `role`, `quitter`, `lancer`, `porte`, `reaction`, `chiffre`, `percer` (`n`), `effacer`, `route` (`route`), `choix` (`choix`). La page ne reçoit ni les portes gardées, ni le code ou le point faible, ni l'indice des autres, ni les choix du partage avant la fin. Dessins : `casse.webp` (objets, 7 par ligne) et `coffre.webp`.
- Roulette (`site/roulette.js`) : une seule table. Actions : `jouer` (`mises` : liste de `[case, montant]`), `lancer`, `reprendre`. Le numéro n'est tiré et envoyé qu'une fois les mises fermées ; la page fait tourner la bille à partir de l'heure de départ. Dessins : `cuvette.webp`, `plateau.webp`, `jetons.webp`.
- Poker (`site/poker.js`) : une seule table, entre membres. Actions : `jouer` (`mise` : la cave, seulement pour ouvrir la table), `quitter`, `coucher`, `suivre` (ou parole), `relancer` (`montant` : mise totale du tour), `tapis`. La page ne reçoit que les cartes de son joueur, et celles des autres à l'abattage.
- Le casse, la roulette et le poker partagent la même mécanique de page (`follow` dans `casino.js`) : l'état est relu à intervalle court, plus vite quand on joue.
- Ce que le site affiche sur Discord, dans le salon du casino : tout jeu à plusieurs lancé ici, avec ses boutons (défis, qui notifient le défié ; manches de crash, casses, roulette et poker, sans ping), puis le message suit la partie ; et les gros gains (sans ping, seuils dans `src/economy.js`). Une manche de crash reprend le message de la précédente tant que personne n'a écrit après. `createSite({ discord: { post, sync } })` les branche ; sans lui (démo), rien n'est envoyé.
- Le casino n'existe que dans le processus du pont (`casino: true`) ou en démo (caisse en mémoire, sans l'API). Lancé seul sur de vraies données, le site ne l'affiche pas.

## Classement historique

Quand le site authentifié et la gateway sont actifs, le pont recense l’historique du Royaume en arrière-plan avec le client Discord existant. Les onglets 7 jours et 30 jours utilisent des fenêtres glissantes à la date du dernier relevé. Un relevé incrémental ajoute les nouveaux messages environ toutes les dix minutes après le relevé précédent. Le premier relevé peut prendre du temps, et le site indique tant qu’il affiche le classement provisoire de la mémoire.

L’index local `<DATA_DIR>/site/ranking-<guild>.sqlite` conserve les totaux par auteur et par salon, les horodatages des 30 derniers jours et les curseurs de reprise. Aucun texte n’y est stocké. Les résultats sont filtrés selon les salons du lecteur et l’opt-out, y compris pour les fils archivés publics accessibles via leur salon parent. Les messages déjà supprimés avant le relevé sont irrécupérables. Le relevé incrémental ajoute les nouveaux messages, sans soustraire la suppression ultérieure d’un message déjà recensé.

## Hall of Fame automatique (`src/halloffame.js`)
Le bot remplit le Hall of Fame tout seul à partir des réactions des membres à **ses** messages.
Chaque signal est dédupliqué par membre humain distinct (bots, le bot lui-même et membres en opt-out ignorés) :

    score = Σ réacteurs (2 si emoji qui rigole 😂🤣💀☠️😭😹…, sinon 1)
          + 2 × membres qui répondent en rigolant (mdr, ptdr, xptdr, lol, jpp, ahah, 💀…)
          + 1 × membres qui en parlent (réponse non rieuse, lien vers le message, citation « > … »)
    personnes = |réacteurs ∪ rieurs ∪ bavards|
    entre au Hall of Fame ⇔ personnes ≥ 2 ET score ≥ 4   (HOF_MIN_PEOPLE, HOF_MIN_SCORE)

Stockage : `<DATA_DIR>/halloffame.json` (canonique via `data_io`, donc Postgres si activé), borné à
300 candidats (`HOF_MAX_CANDIDATES`), 60 membres par signal, 5 emojis par membre ; les candidats non
qualifiés inactifs depuis 14 j partent en premier. Le site n'affiche que des compteurs, jamais qui a réagi.

Le pont active la collecte avec `HALL_OF_FAME=on` :
- intent `GuildMessageReactions` (non privilégié) + partials `Reaction`, `User` ;
- `messageReactionAdd/Remove` sur les messages du bot → `addReaction/removeReaction` ;
- messages du bot → `noteBotMessage` (texte + message auquel il répondait = « victime ») ;
- messages humains → `handleMessage` (réponses au bot, liens, citations).

Le site authentifié recense aussi les épingles des salons textuels et fils actifs d’AGENTS avec le client Discord déjà connecté. Le premier relevé se fait au démarrage puis environ toutes les dix minutes. Une épingle peut entrer dans « Blagues épinglées » si son texte suit un format explicite de blague ou si le même emoji de rire non ambigu a été utilisé au moins deux fois. Une épingle retirée disparaît après le relevé suivant. Aucun point n’est ajouté au classement des clashs.

Un relevé vérifié manuellement peut aussi fournir `<DATA_DIR>/site/hof-reviewed-pins.json`, un objet associant chaque identifiant de message retenu à sa date de dernière édition Discord (ou à sa date de création pour un message intact). Ce fichier ne contient aucun texte. Le pont vérifie que la version correspond encore à une épingle visible dans AGENTS et applique les mêmes filtres de confidentialité.

Le contexte est lu à la demande dans le salon d’origine, après vérification de la session et des permissions sur Discord. Jusqu’à cinq messages sont demandés de chaque côté. Les auteurs en opt-out sont masqués et ce contexte n’est pas stocké. Les photos, GIFs et vidéos joints se consultent dans le fil à partir des [liens signés de Discord](https://docs.discord.com/developers/reference#signed-attachment-cdn-urls). Les [GIFs intégrés](https://docs.discord.com/developers/resources/message#embed-types) et les vidéos directes des CDN pris en charge s’ouvrent aussi dans la visionneuse. Les autres pièces jointes restent consultables sur Discord.

## Trombinoscope : photos de profil
Derrière `SITE_MEMBERS_EXPORT=on` : au démarrage, `guild.members.fetch()` puis toutes les 6 h,
le pont écrit `<DATA_DIR>/site/members.json` (`{ id: { name, avatar, guildAvatar } }`, pas de mémoire).
Le site construit `https://cdn.discordapp.com/avatars/<id>/<hash>.png|gif?size=128` (ou l'avatar de serveur,
ou l'avatar par défaut). Nécessite l'intent privilégié **GUILD_MEMBERS**, déjà activé pour ce bot.
Monté dans le pont, on peut passer `memberInfo(id)` à `createSite()` pour lire le cache discord.js directement.

## Lancer la maquette
```bash
SITE_DEMO=1 node site/server.js      # http://127.0.0.1:8090, données INVENTÉES
node tests/test-site-casino.js       # casino
node tests/test-site-duels.js        # échecs, puissance 4, pierre-feuille-ciseaux
node tests/test-site-casse.js        # casse, et jeux à plusieurs publiés sur Discord
node tests/test-site-tables.js       # roulette et poker
npm run test:site                    # confidentialité, OAuth simulé, scoring Hall of Fame
```
`SITE_DEMO=1` génère un dossier temporaire de fausses données (`site/demo/`) et
active une connexion démo (choix d'un membre bidon). Il ne lit jamais `/app/data`.

## Connexion Discord (prod)
Scopes `identify guilds`. Le callback vérifie que `1095123126746099834` (Le Royaume)
est dans `/users/@me/guilds`, puis pose un cookie signé HMAC (id, pseudo, avatar, dates de session, 7 j).
Le token Discord n'est pas conservé. Après connexion, le site revient à la page demandée, avec ses filtres.

Variables d'env (secrets en env uniquement) :
`DISCORD_CLIENT_ID`, `DISCORD_CLIENT_SECRET`, `SITE_BASE_URL` (redirect = `SITE_BASE_URL/auth/callback`),
`SESSION_SECRET`, optionnel `SITE_GUILD_ID`. Sans eux (et sans `SITE_DEMO`), la connexion est désactivée.

## Intégration dans le pont Fly

`SITE=on` active le site dans le serveur HTTP du pont. En production, la vérification d'accès utilise la gateway existante.
`createSite().handle(req, res)` renvoie `false` pour les chemins qu'il ne gère pas
(`/health`, `/act`, `/run`…).
Même port 8080, même app `cum-slayer-bridge`, aucune dépendance npm en plus.
Les statistiques et les classements sont mis en cache 60 s (`SITE_CACHE_MS`).

Police de l’interface, hébergée localement : Plus Jakarta Sans (licence SIL Open Font License dans `site/public/fonts/`).
