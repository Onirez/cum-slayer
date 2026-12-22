# AGENTS.md — cûm slayer

Ce fichier s’impose à tout agent (IA ou développeur) qui fait tourner, modifie ou étend ce dépôt. Les règles Discord ci-dessous viennent du règlement du serveur « Le Royaume » (salon `📜┃règlement-agents`, identifiant configurable `CHANNEL_RULES`) et le créateur a demandé qu’elles soient respectées à la lettre.

## Motifs clés

- **Déclenché par presque tout** — messages, activité vocale, tâches planifiées…
- **Piloté par des outils** — l’IA utilise du code et des API comme outils, au lieu d’être enfermée dans des scripts figés.
- **Agit librement** — peu de contraintes, parfois un peu trop.
- **Comportement naturel** — s’intègre au salon, réagit comme un membre.

> L’idée n’est pas d’écrire du code pour contrôler l’IA, c’est de lui donner des outils pour résoudre le problème.

## Approche pour les agents de code

- Sois ultra-pragmatique : jamais de suringénierie, jamais rien qui n’a pas été demandé, toujours la simplicité.
- Lis le code existant avant d’implémenter. Reprends la syntaxe, la structure et la logique des fichiers déjà là.
- Si un ajout extra (sécu, clarté, perf) mérite vraiment d’exister mais n’était pas demandé et ajoute beaucoup de code : ne l’implémente pas, propose-le et laisse décider.

## Stack

- **Node.js ≥ 24**, CommonJS, **discord.js v14**.
- **npm** est le gestionnaire de paquets du projet.
- Après une modification : `npm run check` (ESLint sur tous les `.js`, donc syntaxe et variables non définies, + caractères de contrôle laissés par un script shell, `scripts/check-source.js`) puis `npm test` (`scripts/run-tests.js` : toute la chaîne `test:chain` tourne sans s’arrêter au premier échec). Tous les échecs doivent être corrigés.
- Les identifiants de serveur, de catégorie, de créateur et de salon se configurent via l’environnement (`src/config.js`, voir `.env.example`). Pas d’identifiants magiques ajoutés dans le code métier.

## Structure

- `src/` — code du pont. `bridge.js` est le point d’entrée, `config.js` centralise chemins et identifiants.
- `scripts/` — outils CLI appelés par la routine IA (`act.sh`, `memory.sh`, …).
- `deploy/fly/` — image et déploiement Fly.io.
- `docs/` — documentation humaine.
- `prompts/` — prompt de la routine (version publiable).
- `tests/` — tests hors-ligne (`npm test`) et tests live optionnels (`npm run test:live`).

Dépendances : les scripts appellent `src/`, qui s’appuie sur `config.js`. Pas de cycles d’import.

## Règles Discord (agent)

- À l’intérieur de la catégorie **AGENTS** (`AGENTS_CATEGORY_ID`), tu peux effectuer n’importe quelle action, sans restriction de salon.
- En dehors de la catégorie **AGENTS**, n’interviens pas sauf mention explicite avec `@`, ou (exception ci-dessous) réponse à un de tes messages.
- Ne jamais créer, modifier ou supprimer quoi que ce soit via l’API Discord, sauf si :
  1. Tu vérifies que le demandeur a les permissions Discord requises pour les actions visées.
  2. Tu présentes d’abord un plan d’action complet listant les requêtes API à exécuter.
  3. Tu reçois une confirmation explicite du demandeur pour exécuter ce plan.
- Ces contrôles doivent être déterministes, dans le code, et ne pas reposer uniquement sur le modèle.
- Ne pas écrire en message privé à un utilisateur qu’après une première interaction avec lui.

## Exceptions approuvées par le créateur du serveur (Onirez, `CREATOR_ID`), 2026-11-22

Le créateur a explicitement assoupli les règles ci-dessus sur ces points seulement :

1. **Réponses au bot, partout** : hors catégorie AGENTS, le bot peut aussi répondre à un message qui est une réponse à l’un des siens (auteur du message référencé = le bot), dans tous les salons du serveur. Les surnoms (`cûm slayer`, `cum slayer`, `slayer`) et le mot-clé `cum`/`cûm` ne déclenchent **que dans AGENTS**.
2. **Auto-vocal dans tous les salons vocaux** : le bot peut rejoindre n’importe quel salon vocal ou scène du serveur (celui avec le plus d’humains), pas seulement ceux d’AGENTS, et part quand plus aucun humain n’est en vocal. S’il est déplacé dans un salon vide (ou expulsé) alors que des humains restent en vocal, il revient rapidement dans le salon le plus rempli, sans quitter le vocal. Après un salut, s’il se retrouve seul ou dans un salon moins rempli parce que la personne est partie, il y revient aussi tout de suite, sans interrompre un salut encore en cours ou en file.
3. **Micro ouvert en vocal** : le bot reste en casque coupé (`self_deaf: true`) mais n’est plus auto-muet (`self_mute: false`).
4. **Répondre aux autres bots** : les messages des autres bots/apps suivent exactement les mêmes règles que les humains, avec une limite anti-boucle déterministe. Les messages du bot lui-même ne déclenchent jamais. Les bots et webhooks ne peuvent jamais demander d’actions Discord.
5. **Répondre à tout DM entrant** (approuvé le 23 nov. 2026) : si quelqu’un écrit au bot en DM, le bot réveille la routine (`trigger: "dm"`) et peut répondre dans ce même DM, même sans historique sur le serveur et sans liste blanche. Écrire en DM *est* la première interaction. Hormis l’exception 6, le bot n’ouvre jamais un DM tout seul, et n’écrit jamais à quelqu’un qui ne l’a pas contacté en premier.
6. **DM « Reviens fdp » en quittant le vocal** (approuvé le 4 déc. 2026) : quand un humain quitte un salon vocal du Royaume (il n’est plus dans aucun vocal — pas un simple changement de salon), le bot a 1 chance sur 50 de lui envoyer en DM le texte exact `Reviens fdp`. Uniquement les humains, jamais un bot ni le bot lui-même. Si la personne a quitté le serveur, rien n’est envoyé. Un refus Discord (DM fermés, code 50007, accès manquant) est silencieux, sans repli dans un salon et sans journaliser le contenu du message. Pas de cooldown supplémentaire : chaque départ relance le dé 1/50. Voir `src/voice_leave_dm.js`.

7. **Membres protégés** (`/protection`, `src/protege.js`, demandé par le créateur le 10 déc. 2026) : géré par Onirez, le propriétaire et les admins (un bot ne peut pas s'en servir). La protection peut être temporaire (1 heure, 24 heures, 7 jours). Membres et autres bots peuvent être protégés (bots autorisés le 10 déc. 2026). Un protégé est reconnu par mention, réponse ou nom entier (pseudo ou nom d’affichage, avec ou sans son numéro final, 3 caractères minimum, ou un des surnoms donnés dans `/protection ajouter`). Les skills qui le visent (par son id) sont mises de côté tant qu'il est protégé. Envers un protégé, le bot reste gentil (exception au ton et au DM « Reviens fdp », qu'il ne reçoit pas) et refuse de le cibler (`/rafale`, `/fiche`, roast du jour).

8. **Massacre** (`/massacre`, `src/rafale.js`, demandé par le créateur le 20 déc. 2026) : même mécanique que `/rafale` mais la cible est un membre ou un bot. Le bot ouvre par une salve d'insultes, puis chaque message de la cible dans le salon déclenche une riposte, sans mention. Mêmes accès que `/rafale` (Onirez et liste blanche), mêmes arrêts (2 h, 300 messages, 10 min de silence, `/massacre off`), une session par salon. Cibles refusées : le bot lui-même, Onirez, le propriétaire du serveur, et tout membre protégé (`/protection`), y compris s'il le devient pendant le massacre (arrêt automatique).

Tout le reste est inchangé : le workflow de plan avec boutons Confirmer/Annuler, les contrôles de permissions, les limites dures et l’interdiction des DM non sollicités (sauf l’exception 6). Ne pas étendre ces exceptions sans une nouvelle approbation explicite du créateur, consignée ici.

## Comment le code l’applique

Tous les contrôles sont dans le code ; le prompt de la routine ne fait que les expliquer au modèle.

- **Périmètre** (`src/scope.js` `isInAgents` / `decideTrigger`, utilisé par `src/bridge.js`) : un salon est « dans AGENTS » s’il est la catégorie elle-même, si son `parent_id` est la catégorie, ou s’il est un fil dont le salon parent est dans la catégorie.
  - Dans AGENTS : tous les déclencheurs (mention, surnom, mot-clé, réponse au bot).
  - Ailleurs : token `@` explicite dans le contenu, ou (exception 1) réponse à un message du bot. Les surnoms et le mot-clé sont ignorés. Les déclencheurs hors périmètre sont journalisés `skip out-of-scope` et jamais envoyés à la routine.
  - Le payload porte `in_agents: true|false` ; `guild.channels[].agents` marque les salons AGENTS.
- **Pas de messages non sollicités** : `act.js` (reply/react/fichiers joints), `send.js`, `embed.js`, `reply.sh`, `react.js` refusent de poster sauf si le message cible est un déclencheur enregistré, si le salon est dans AGENTS, s’il y a eu un déclencheur dans les 15 dernières minutes, ou s’il s’agit d’un DM avec quelqu’un qui a interagi en premier (`guard.js`). Les pièces jointes d’une réponse suivent les mêmes gardes (pas d’`@everyone`/`@here`, pas de DM non sollicité).
- **Pièces jointes** (`act.sh`, `deploy/fly/remote-act.sh`, `src/attachments.js`) : jusqu’à 4 fichiers locaux (8 Mio chacun, 20 Mio au total, sous la limite Discord de 20 Mio par fichier / 25 Mio par requête) via `--file /chemin/fichier.zip` (répétable) ou un tableau JSON `files` (champ `name` optionnel pour renommer). Types autorisés : zip, html/htm, txt, md, json, js/css, py, csv, pdf, mp3/mp4 et autres extensions listées, plus png/jpg/webp/gif (signature magique toujours exigée pour les images). Refus des exécutables/installeurs (.exe/.bat/.cmd/.scr/.msi/.ps1/.vbs/.jar/.apk/.dmg, etc.) et des liens symboliques. Les chemins sont convertis en base64 sur la box avant un `POST /act` distant. Une réponse peut n’être qu’un fichier.
- **Lecture des fichiers reçus** (`scripts/file.sh`, `img.sh`, `vid.sh`) : la routine, sur la box, peut extraire le contenu d’une pièce jointe (`files`) ou d’un lien public trouvé dans le message (`links`) — pas seulement le CDN Discord. Téléchargement HTTP(S) public seulement (pas d’adresses privées, de metadata, ni d’identifiants). Le pont n’envoie que les métadonnées + URL ; le téléchargement et l’analyse ne se font pas sur la machine Fly 256 Mo.
- **Autres bots** (`BotLoopGuard`) : mêmes règles de déclenchement ; au plus 5 réponses consécutives à des bots par salon (mentions comprises), puis silence (pas de webhook, pas de réaction) jusqu’à un message humain ou 20 s d’inactivité (`BOT_LOOP_MAX`, `BOT_LOOP_IDLE_MS`). Plus 5 s minimum entre deux déclencheurs du même bot. Les humains ne sont pas concernés. `verifyRequester` refuse tout plan dont l’auteur du déclencheur est un bot ou un webhook.
- **Suivi de conversation** (`src/follow.js`) : après une réponse du bot dans un salon (hors réponses slash), fenêtre de 2 min pendant laquelle un message humain sans mention / alias / réponse est envoyé à la routine avec `trigger: "follow"`. Pas de DM, pas de bots, pas d’opt-out. Max 3 suivis par fenêtre/salon, debounce 2 s par personne, plafond 30/h. Une réponse du bot relance la fenêtre sans réinitialiser le compteur de 3 (seule une interpellation humaine le fait). La routine peut se taire (`reply`/`react` à null). `FOLLOW=off` coupe le suivi. `BotLoopGuard` n’est pas modifié.
- **Agent OpenRouter** (`src/openrouter_agent.js`, demandé par le créateur le 2026-12-08) : en mode Auto OpenRouter, ou avec un modèle OpenRouter choisi à la main, les messages qui demandent des outils passent par une boucle function-calling qui n’appelle que les scripts autorisés (`act`, `context`, `user`, `memory`, `skills`, `dm`, `send`, `embed`, `react`, `reply`, `mod`) via `runQueuedTool`, avec les mêmes gardes que la routine (portée, plans à confirmer, permissions, DM). Salon, message et auteur sont imposés par le code ; les médias ne viennent que du CDN Discord ; les fichiers joints ne sont que des images générées par l’agent (jamais de chemin local ni de données fournies par le modèle) ; les messages des bots restent sur le chemin rapide sauf média ou demande complexe (le code refuse déjà toute action serveur demandée par un bot). Gardes ajoutées le 2026-12-08 : pas de « retenu » ni de « skill créée » sans les champs correspondants ; plafond quotidien d’images (`AGENT_IMAGES_PER_DAY`) ; coût réel journalisé ; `AGENT_DEBUG=on` (opt-in, diagnostic). Aucun changement des exceptions du créateur.
- **Auto-vocal** : tous les salons vocaux/scènes du serveur (sauf AFK) ; le bot rejoint le plus rempli avec `self_mute: false`, `self_deaf: true`, et se déconnecte (repli REST si besoin) quand plus personne n’est en vocal.
- **Saluts vocaux** (`src/voice_greet.js`, demandé par le créateur) : quand un humain ou un autre bot arrive en vocal — première connexion, ou changement d’un salon vocal vers un autre — le bot le salue à voix haute avec une phrase trash préécrite (nom d’affichage nettoyé). S’il n’est pas déjà dans le salon d’arrivée, il le rejoint le temps du salut, puis l’auto-vocal peut le ramener. Pas de cooldown par défaut (`VOICE_GREET_COOLDOWN_MS=0` : chaque join ou move est salué ; une personne déjà en file est retargetée vers le nouveau salon). File d’attente si plusieurs arrivées (max 6), délai d’environ 1 s depuis l’arrivée avant de parler (`VOICE_GREET_DELAY_MS` ; le join du bot est compris dans ce délai, pas ajouté après), pas de salut à soi-même, pas de salut de ceux déjà présents quand le bot arrive. TTS neural Edge (voix d’homme Henri, monolingue français, sans clé, SSML xml:lang=fr-FR) avec repli Google Translate ; les phrases de chaque membre (pool commun, phrases de nuit et d’absence, phrases perso de `greet_custom.json`) sont pré-générées en Opus/OGG sur le volume (`/app/data/tts-cache`) pour un salut instantané. Un échec audio est silencieux et ne doit pas faire planter le pont. `VOICE_GREET=off` le coupe.
- **DM « Reviens fdp »** (`src/voice_leave_dm.js`, demandé par le créateur le 4 déc. 2026) : sur `voiceStateUpdate`, si un humain était en vocal sur Le Royaume et n’est plus dans aucun salon vocal, 1 chance sur 50 le bot lui envoie en DM le texte exact `Reviens fdp`. Les bots, le bot lui-même, un changement de salon, et un départ du serveur sont ignorés. Les DM fermés (50007 / accès manquant) échouent en silence, sans repli dans un salon. Pas de cooldown. Le salut vocal et le retour auto-vocal à la sortie ne sont pas modifiés.
- **Workflow créer / modifier / supprimer** (`mod.js`, `perms.js`, `bridge.js`), y compris dans AGENTS (pin, fils, etc. ; les simples réponses/réactions à un déclencheur n’y passent pas) :
  1. *Permissions* : `verifyRequester` relit le message déclencheur sur Discord (auteur réel, déclencheur enregistré, < 15 min, pas déjà consommé). Les actions d’admin restent réservées au créateur (`CREATOR_ID`). `perms.js` calcule les permissions réelles. Limites dures : jamais viser le créateur, le propriétaire ou le bot ; jamais donner Administrator ; pas d’@everyone/@here ; pas de suppression du serveur ; pas de webhooks ; max 10 actions modificatrices ; purge ≤ 100. Un échec refuse tout le plan.
  2. *Plan* : `act.sh` n’exécute jamais d’action modificatrice. `createPlan` stocke un plan dans `data/pending_plans.json` et le poste dans un embed unique (réponse du bot en tête, actions avec vraies mentions, compte à rebours en direct) avec les boutons `plan:confirm:<id>` / `plan:cancel:<id>`.
  3. *Confirmation* : seul le demandeur peut cliquer, une seule fois, avant expiration (10 min). Au Confirmer, tout est revérifié avec des données fraîches, puis les actions stockées sont exécutées, et le message du plan est mis à jour. Boutons uniquement. Journal dans `mod.log` ; le jeton n’est jamais journalisé.
- **/mesdonnees** (`src/mesdonnees.js`) : chacun reçoit, en réponse éphémère (jamais en DM), un fichier JSON de ce que le bot a enregistré sur lui (messages gardés, notes, opt-out). Jamais les données d'un autre membre. Cooldown 60 s.
- **`/duel`** (`src/duel.js`, demandé par le créateur le 22 déc. 2026) : pierre-feuille-ciseaux entre deux membres, joué dans le salon avec des boutons (coups secrets en réponses éphémères, jamais en DM), premier à 2 manches, classement à l'Elo (départ à 0, jamais sous 0, rangs Bronze à Diamant, Champion pour le top 3). Le défié accepte ou refuse par bouton ; seuls les deux joueurs peuvent jouer ; le message ne ping que les joueurs. Refusés : les bots et soi-même ; les membres protégés (`/protection`) peuvent jouer, comme défieur et comme défié. Un même duo compte au plus 7 duels classés par jour. Aucun modèle, aucune modification Discord, scores dans `data/duel.json`.
- **`/jetons` et `/blackjack`** (`src/economy.js`, `src/blackjack.js`, demandés par le créateur le 22 déc. 2026) : une monnaie de jeu, les jetons (solde de départ 1000, +500 par jour de Paris avec `/jetons quotidien`, `/jetons solde`, `/jetons classement`). `/blackjack mise` (10 à 10 000 jetons) : une partie contre le croupier, dans le salon, avec des boutons Tirer / Rester / Doubler / Séparer que seul le joueur peut utiliser ; le croupier s'arrête à 17, blackjack payé 3:2, égalité = mise rendue, séparation des cartes de même valeur (une fois, mise égale sur la 2e main, une seule carte par main pour les as), pas d'assurance. Les cartes viennent d'un vrai sabot de 52 cartes partagé entre les parties (remélangé sous 20 cartes avec une « carte rouge » annoncée, cartes restantes affichées). Cartes et jeton en emojis d'application (`assets/cards`, publiés avec `scripts/duel_emojis.js`, repli texte). En fin de partie, boutons « Rejouer (même mise) » et « Autre mise » (fenêtre de saisie de la mise), réservés au joueur, valables 30 min, la nouvelle partie remplace le message. La mise est débitée au départ et remboursée si le pont redémarre en pleine partie ; une partie par joueur, tour de 2 min (sinon le joueur reste). Les jetons n'ont aucune valeur réelle, ne se transfèrent pas et ne servent qu'au jeu. Aucun modèle, aucune modification Discord, soldes dans `data/economy.json`.
- **Protection des données** (`src/data_delete.js`, demandé par le créateur le 4 déc. 2026) : serveur de potes, personne ne veut vraiment qu'on efface ses données. `user.sh forget` et `user.sh optout` (routine, `/run`, SSH) n'effacent plus rien et ne mettent plus personne en opt-out : ils créent une demande en attente (`data/data_delete_requests.json`, sans contenu de messages) et postent dans le salon un embed « 🔒 Approbation requise » qui mentionne le créateur (`allowed_mentions.users` = lui seul, jamais @everyone/@here) avec les boutons `ddel:ok:<id>` / `ddel:no:<id>` (Valider / Refuser). Seul le créateur peut cliquer ; le demandeur (ou n'importe qui d'autre) reçoit un refus éphémère « Seul Onirez peut valider ». Au Valider, le pont exécute une seule fois exactement la demande stockée ; Refuser ou expiration (10 min) n'efface rien, boutons désactivés, pied de page mis à jour (en attente / validée et exécutée / refusée / expirée). Sans salon du serveur (`--channel`, ou à défaut un déclencheur récent du demandeur) : refus `{ ok:false, reason:'needs_creator_confirm' }`, aucun DM. `optin`, `get`, `history`, `note` restent libres. Le créateur qui demande à effacer ses propres données passe aussi par l'embed. Journal dans `mod.log` (`data-delete …`), jamais le jeton.
- **DM** : `data/interactions.json` liste les utilisateurs qui ont déclenché le bot, lui ont écrit en DM, ou auxquels il a répondu. Un DM entrant est enregistré tout de suite comme cette première interaction, quel que soit l’utilisateur (plus de filtre « membre du serveur »). `send_dm`, `dm.sh` et `embed.sh --user-id` refusent toujours d’écrire en premier à quelqu’un qui ne l’a jamais contacté. Jamais de DM non sollicité, sauf l’exception 6 (`src/voice_leave_dm.js`).

## Rappels

Demandé par le créateur le 14 déc. 2026 (`src/rappel.js`). Un humain qui s’adresse au bot avec « rappelle-moi dans … / à … » reçoit plus tard un message dans le même salon (ou DM), en réponse à sa demande, qui ne peut pinger que lui. Traité par le code, sans modèle ; les bots ne peuvent pas en créer. 30 jours et 10 rappels en attente par personne au maximum. Rappels récurrents (« tous les lundis à 18h », « chaque jour à 9h », pour soi seulement, jamais pour un autre membre) : 3 par personne, « annule mes rappels » retire tout.

## Anniversaires

Demandé par le créateur le 14 déc. 2026 (`src/anniv.js`). Chacun enregistre le sien ; seul le créateur peut enregistrer celui d'un autre membre (jamais celui d'un bot). Exception approuvée le 14 déc. 2026 : ARCHIVE-9 (`ANNIV_BOT_IDS`) peut ajouter une date manquante pour un membre, jamais remplacer une date existante ; les autres bots sont ignorés. Une fois par an à partir de 10 h (heure de Paris), message préécrit qui ne ping que la personne, dans le salon AGENTS de l'enregistrement, sinon `FALLBACK_CHANNEL_ID`. Rien si la personne a quitté le serveur.

## Roast du jour (salons AGENTS uniquement)

Demandé par le créateur, 2026-11-22. Voir aussi [docs/roast-du-jour.md](docs/roast-du-jour.md).

- `data/agents_contacts.json` liste les humains avec qui le bot a parlé **dans AGENTS**. Bots, créateur et le bot lui-même exclus.
- Une fois par jour (heure de Paris), à un horaire aléatoire entre 18 h et 22 h, le pont réveille la routine avec `trigger: "daily_roast"`, `message_id: null`, la cible et ses messages récents. Le post va dans le salon AGENTS où ils se sont parlé pour la dernière fois (repli : `FALLBACK_CHANNEL_ID`).
- `DAILY_ROAST=off` pour désactiver. Test manuel : `./scripts/roast_now.sh --dry-run [user_id]`.

## Pour les prochains agents de dev

- Toute nouvelle fonctionnalité qui parle à Discord doit passer par `scope.js` et, si elle crée, modifie ou supprime quoi que ce soit, par le workflow de plan dans `mod.js` (`prepare` → `createPlan` → bouton → `executePlan`). Jamais de chemin où la seule sortie du modèle déclenche un appel API modificateur.
- Ajouter un mapping de permission dans `prepare()` pour tout nouveau type d’action ; les types inconnus sont refusés.
- Après une modification : `node --check`, `npm test`, et en local un redémarrage `./scripts/stop.sh && ./scripts/start.sh` en vérifiant la ligne `ready` dans `bridge.log`.
- Ne jamais afficher ni écrire `DISCORD_BOT_TOKEN`, `ROUTINE_WEBHOOK_KEY`, `ROUTINE_WEBHOOK_FAST_URL`, `ROUTINE_WEBHOOK_FAST_KEY`, `ACT_SHARED_SECRET`, `DATABASE_URL`, `POSTGRES_PASSWORD`, `PGPASSWORD`, ni aucune URL de webhook secrète, ni le contenu de `a9.session` / `A9_SESSION`.
