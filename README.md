# cûm slayer

Un agent Discord libre, arrogant, vulgaire et sans filtre, conçu pour agir avec des outils plutôt qu’avec des scripts figés.

Le bot **cûm slayer** (`cûm slayer`, `cum slayer`, `slayer`) vit sur le serveur **Le Royaume**. Il parle comme une racaille arrogante, insulte, vanne et clashe, réagit aux messages, se souvient des gens, peut poser une réaction, rejoindre un vocal, et — quand on lui demande d’agir sur le serveur — prépare un plan que le demandeur doit confirmer lui-même.

> L’idée n’est pas d’écrire du code pour contrôler l’IA, c’est de lui donner des outils pour résoudre le problème.

## Motifs clés

- **Déclenché par presque tout** — mention, surnom, mot-clé, réponse à un de ses messages, message d’un autre bot, tâche planifiée (roast du jour), activité vocale.
- **Piloté par des outils** — l’IA n’exécute pas l’API Discord à la main : la routine Grok appelle `scripts/act.sh` (et les autres outils) avec un JSON, et l’agent OpenRouter appelle les mêmes outils en function-calling.
- **Voit les photos et les vidéos** — si on le mentionne, l’appelle par son nom, lui répond, lui écrit en DM, ou dans une fenêtre de suivi, le payload inclut jusqu’à 4 images et 2 vidéos ; la routine les télécharge avec `scripts/img.sh` / `scripts/vid.sh` (images clés + transcription locale des ~60 premières secondes, sans API payante). Les URLs des pièces jointes figurent aussi dans `recent` et `context.sh` pour une vidéo plus tôt dans le salon.
- **Agit librement** — peu de contraintes de style, clashs hard et trash, insultes presque à chaque réponse. Les vraies limites sont dans le code, pas dans le prompt.
- **Comportement naturel** — il s’intègre au salon, réagit comme un membre, pas comme un assistant.

## Personnalité

Arrogant, borné, trash et sans aucune gêne : il se croit supérieur à tout le monde, prend les gens de haut, insulte presque à chaque réponse, clashe hard, balance des punchlines qui visent juste, des roasts qui humilient, des vannes trash, de l’humour noir et du cul cru entre adultes (serveur privé, NSFW activé). Il va à la jugulaire (message, comportement, arguments, ce que le chat dit de l’apparence, compétences), sans « je rigole », sans politesse, sans adoucissement. Il campe sur ses positions et a toujours le dernier mot. Il encaisse les moqueries avec arrogance et renvoie encore plus fort. Seul son créateur Onirez 👑 a droit à son respect. Phrases courtes et cinglantes, jamais de morale ni d’excuses, jamais de ton d’assistant ni de pote taquin.

Limites qui restent, même pour lui :

- rien de sexuel impliquant des mineurs ;
- pas de haine fondée sur l’origine, la religion, l’orientation ou le handicap ;
- pas de vraies menaces, pas d’incitation au suicide, pas de doxxing.

## Architecture

Le pont Discord tourne 24 h/24 (Fly.io, région Paris). Il se contente de rester connecté à la passerelle Discord, de décider s’il faut réagir, et de transmettre le contexte à une **routine IA joignable par webhook** (Grok) ou, au choix de `/switch`, à un **agent OpenRouter qui tourne dans le pont** (Qwen, DeepSeek, GLM : boucle d’outils, mêmes scripts et mêmes gardes). La routine répond en rappelant le pont via HTTP (`POST /act`), et le pont parle à Discord par l’API REST.

```mermaid
flowchart LR
  Discord["Discord<br/>Gateway + REST"]
  Bridge["Pont discord.js v14<br/>Fly.io, toujours allumé"]
  Routine["Routine IA<br/>réveillée par webhook"]

  Discord -->|"événements (messages, vocal, boutons)"| Bridge
  Bridge -->|"POST JSON (contexte, mémoire, skills)"| Routine
  Routine -->|"POST /act (JSON : reply, react, plan…)"| Bridge
  Bridge -->|"API REST (messages, réactions, plans)"| Discord
```

Un seul processus gateway à la fois : Discord déconnecte le second s’il y en a deux.

## Fonctionnalités

| Sujet | Ce que ça fait |
| --- | --- |
| **Déclencheurs & périmètre** | Dans la catégorie **AGENTS** : mention, surnom, mot-clé `cum`/`cûm`, réponse au bot. Ailleurs : `@` explicite ou réponse à un message du bot. |
| **Règlement AGENTS** | Appliqué en code (`src/scope.js`, `src/perms.js`, `src/mod.js`), pas seulement par le modèle. Voir [docs/reglement-securite.md](docs/reglement-securite.md). |
| **Plans Confirmer / Annuler** | Toute action qui crée, modifie ou supprime quelque chose est d’abord postée comme un plan, dans un embed unique (réponse du bot, actions avec mentions, compte à rebours en direct). Seul le demandeur peut cliquer, pendant 10 minutes. |
| **Protection des données** | « Oublie-moi » et l’opt-out ne suppriment rien tout de suite : une demande d’approbation (embed Valider / Refuser) est postée, et seul le créateur peut la valider. |
| **Permissions** | Calcul déterministe (propriétaire, Administrateur, rôles, overwrites, timeout). Les actions d’admin restent réservées au créateur. |
| **Mémoire & skills** | Notes durables par utilisateur, et règles déclenchées par un motif. Voir [docs/memoire-skills.md](docs/memoire-skills.md). |
| **Mémoire par utilisateur** | Historique des derniers messages de chaque membre + notes courtes, injectés en contexte de fond (utilisé rarement, pour viser juste). Voir [docs/memoire-par-user.md](docs/memoire-par-user.md). |
| **Réactions** | Une réaction sur le message auquel il répond, pour exprimer une émotion. |
| **Roast du jour** | Tous les soirs entre 18 h et 22 h (heure de Paris), une pique originale à quelqu’un avec qui il a déjà parlé dans AGENTS. |
| **Vocal automatique** | Rejoint le salon vocal le plus rempli (micro ouvert, casque coupé), part quand il n’y a plus personne. |
| **Saluts vocaux** | Quand quelqu’un arrive en vocal, il le salue à voix haute avec une phrase trash tirée au hasard (voix neuronale française, clips pré-générés). Phrases contextuelles (nuit, longue absence) et phrases perso par membre. |
| **Contexte vocal** | Le payload dit dans quel vocal se trouve l’auteur et lesquels sont juste au-dessus et en dessous, pour « déplace-moi dans le salon en dessous » (plan à confirmer). |
| **Routage rapide / complet** | Les petits messages vont sur une routine rapide ; analyse, code, recherches, questions, messages longs et pièces jointes partent sur la routine complète. Raison journalisée (`route=full reason=…`). |
| **Site et logs admin** | Site réservé aux membres (classement, fiches, hall of fame). Pour le créateur, `/admin/logs` affiche le journal du pont en direct, filtrable, avec une synthèse du routage et de la santé (démarrages, watchdog, plantages). Il suit un message de bout en bout (clic sur `message=ID`), affiche les latences p50/p95 par chemin (rapide, OpenRouter, agent, complet), signale les réponses lentes, regroupe les lignes répétées et garde 7 jours d’historique. Voir [site/README.md](site/README.md). |
| **DM « Reviens fdp »** | Quand un membre quitte le vocal, 1 chance sur 50 de recevoir ce DM (exception approuvée par le créateur, voir `AGENTS.md`). |
| **Présence** | Statuts rotatifs (`data/statuses.json`) dans le fuseau Europe/Paris. |
| **Anti-boucle bots** | Au plus 5 réponses consécutives à des bots par salon, puis silence (pas d’appel à l’IA) jusqu’à ce qu’un humain écrive ou 20 s d’inactivité. |
| **Commandes slash** | `/stats` : infographie calculée en direct sans IA (stock, messages lus depuis toujours, et total historique du serveur si un scan `full_count.json` est présent). `/fiche` : portrait via la routine. `/protection ajouter` (pour toujours, ou 1 heure, 24 heures, 7 jours), `retirer`, `liste` (avec les skills écartées) (Onirez, propriétaire, admins) : membre protégé, cûm reste gentil avec lui et ne le prend pas pour cible. `/restart` et `/switch` sont réservés au créateur. |
| **Rappels** | « cûm, rappelle-moi dans 2 h de lancer la game » ou « rappelle-moi demain à 18h30 » (heure de Paris, 30 jours max, 10 par personne). Il te ping dans le même salon, sans IA. |
| **Anniversaires** | « cûm, mon anniversaire est le 12 mars » (le créateur peut enregistrer celui d'un membre : « l'anniversaire de @X est le 3/05 »). Souhaité chaque année à partir de 10 h dans un salon AGENTS. |
| **Watchdog** | En local : superviseur + chien de garde + gardien qui se relancent entre eux. Sur Fly : healthcheck `/health`. |

## Démarrage rapide

Prérequis : Node.js ≥ 24 et npm. Pour les outils de lecture de médias et de fichiers (et donc `npm test` en entier) : `ffmpeg`, `poppler-utils` (`pdftotext`), `python3` avec Pillow (`python3-pil` sur Debian/Ubuntu). L'image Fly installe `ffmpeg` elle-même. Sous Windows, `python3` doit exister dans le PATH (copie de `python.exe` en `python3.exe`).

```bash
git clone <url-du-depot> cum-slayer
cd cum-slayer
npm install
cp .env.example .env   # remplir DISCORD_BOT_TOKEN, ROUTINE_WEBHOOK_URL, ROUTINE_WEBHOOK_KEY
set -a && source .env && set +a
npm test               # tests hors-ligne (sans Discord) : toute la chaîne tourne, résumé des échecs à la fin
npm start              # pont seul
# ou, avec relance automatique :
./scripts/start.sh
./scripts/stop.sh
```

Le déploiement 24 h/24 sur Fly.io est décrit dans [docs/deploiement-fly.md](docs/deploiement-fly.md).

## Choisir le modèle de réponse

Dans Discord, `/switch` est réservé au créateur. `/switch` affiche le modèle actif (et celui qui sera repris au redémarrage) et `/switch modele` propose Grok Routine, **Auto**, **Auto OpenRouter**, Llama 3 8B Lunaris, GLM 5.3 Flash, Qwen 3.7 Flash, Tencent Hy4 Flash, Solar Mini 4.5, Ling 3.0 Flash et DeepSeek V4.1 Flash 1017 (Ambient → Sail). Le choix s’applique aux nouveaux messages. L’option `duree` règle la persistance : **temporaire** (par défaut) revient au choix durable au redémarrage, **durable** est enregistré (`data/model_switch.json`) et repris au démarrage ; sans choix durable, le pont repart sur Grok.

**Auto** combine la qualité de Grok et la vitesse d’OpenRouter : les messages simples (routage rapide de `src/webhook_route.js`) et les rafales passent par DeepSeek en quelques secondes, tout le reste (analyse, code, recherches, questions, messages longs, médias, actions serveur) part sur la routine Grok complète avec ses outils. Si OpenRouter échoue, Grok répond. Les messages des autres bots restent sur OpenRouter (ils ne peuvent demander ni outil ni action serveur), sauf s’ils portent un média. Le tri a été réglé sur les vrais messages adressés au bot : demandes d’outils (skills, consignes durables, génération d’image, DM, modération, déconnexion vocale, classement et stats, oubli de données, questions sur le bot lui-même) vers Grok, vannes et insultes vers OpenRouter. Le tri est journalisé (`model-switch auto route=openrouter|grok|agent reason=…`).

**Agent OpenRouter avec outils** (`src/openrouter_agent.js`) : le choix **Auto OpenRouter** envoie les messages simples à DeepSeek et le reste à un agent OpenRouter (Qwen 3.7 Flash, puis DeepSeek V4.1 Flash et GLM 5.3 Flash en secours, du moins cher au plus cher une fois le cache d’entrée compté) au lieu de Grok ; si l’agent échoue, Grok répond. Quand un modèle OpenRouter est choisi à la main, ses messages complexes passent aussi par l’agent (en démarrant par ce modèle si c’est Qwen, DeepSeek ou GLM) et les messages simples restent sur le chemin rapide. L’agent reçoit le prompt de la routine complète et le payload, et boucle en function-calling (8 étapes, 110 s au plus, payload limité à 50 000 caractères) avec les mêmes scripts que la routine, donc les mêmes gardes : `act` (réponse, réaction, mémoire, notes, skills, plans d’actions à confirmer par boutons), `script` (context, user, memory, skills, dm, send, embed, react, reply, mod), `view_image`, `view_video` (GLM et Qwen seulement) et `read_file` (texte, PDF) sur des pièces jointes du CDN Discord uniquement, et `generate_image` (`black-forest-labs/flux.2-pro` via `/api/v1/images`, ~0,03 $ l’image, 10 par jour au plus, 2 images par message, jointes par identifiant, jamais par chemin). L’identifiant du salon, du message et de l’auteur est imposé par le pont, pas par le modèle. Un texte libre sans appel à `act` devient la réponse ; `reply` et `react` à null font taire le bot. Les plafonds de prix de l’agent sont de 0,05 $ en entrée et 0,25 $ en sortie par million de tokens.

L’agent refuse de dire « retenu » ou « skill créée » sans les champs `memory_append`, `user_notes` ou `skill_create` (une relance, puis modèle suivant). Les images générées sont plafonnées par jour (heure de Paris, `AGENT_IMAGES_PER_DAY`, 10 par défaut, 0 = illimité, compteur dans `data/agent_images.json`). Le coût réel (tokens et dollars renvoyés par OpenRouter) est ajouté aux lignes `model-switch sent …` (`tokens=entrée/sortie cost=…`) et résumé par chemin dans `/admin/logs`. `AGENT_DEBUG=on` journalise en plus les arguments et la sortie (tronqués) de chaque appel d’outil (`agent debug …`) : à n’activer que pour diagnostiquer, ces lignes peuvent contenir des extraits de messages.

Les choix OpenRouter nécessitent `OPENROUTER_API_KEY` dans l’environnement du pont. Les messages qui déclenchent le bot passent par le modèle sélectionné, y compris ceux des autres bots, en salon, en DM, en suivi de conversation et en rafale. Les gardes anti-boucle s’appliquent en amont. OpenRouter reçoit le texte, du contexte et les informations descriptives des pièces jointes. Les outils de la routine complète sont disponibles en sélectionnant Grok, ou via l’agent OpenRouter décrit plus haut. `/fiche` et le roast planifié suivent leurs parcours dédiés. Les modèles OpenRouter lisent le prompt rapide (`prompts/ROUTINE_PROMPT.fast.fr.md`, même ton hard et trash) et un message qui parle de se faire du mal reste sans réponse, comme avec Grok (règle « sans mode crise » appliquée par le code).

Le contexte OpenRouter part du message à traiter. Le pont consulte jusqu’à 24 messages qui le précèdent dans le même salon, fil ou DM, privilégie la citation et jusqu’à deux messages dans sa chaîne de réponses, puis sélectionne les échanges utiles dans le budget du modèle. Les messages retenus sont présentés dans l’ordre et les interventions du bot sont identifiées.

Chaque appel OpenRouter est limité à 768 tokens de sortie. Le plafond par million de tokens est de 0,04 $ en entrée et 0,10 $ en sortie par défaut, de 0,03 $ et 0,13 $ pour Qwen 3.7 Flash et de 0,07 $ et 0,281 $ pour Tencent Hy4 Flash. DeepSeek V4.1 Flash 1017 essaie d’abord Ambient (plafonds de 0,045 $ en entrée et 0,25 $ en sortie), puis Sail Research (0,02 $ en entrée et 0,20 $ en sortie) si Ambient échoue. Sail passe en second parce qu’il ne répondait pas, ce qui ajoutait 18 s à chaque réponse. Les frais fixes maximum sont de 0 $ par requête.

Le premier essai OpenRouter a un délai de 18 s, puis chaque secours dispose de 10 s au plus. Les essais se partagent un budget de 45 s par message, file OpenRouter comprise. Quand il reste moins de temps, le pont réduit le délai du prochain essai au temps restant. Après un délai dépassé, une erreur ou une réponse inutilisable, le pont essaie le fournisseur ou modèle OpenRouter suivant. En rafale, une réponse sans texte déclenche aussi un repli. Le choix de `/switch` reste prioritaire pour le prochain message.

Le créateur et les membres de la liste blanche peuvent vérifier un message avec `/modele-message message:<lien ou ID>` et utiliser `/rafale on` et `/rafale off`. Le créateur gère ces accès avec `/rafale whitelist add`, `/rafale whitelist remove` et `/rafale whitelist list`.

Un ID vise le salon courant. Un lien peut viser un autre salon lisible du même serveur ou le DM de la personne avec le bot. La réponse éphémère indique le modèle et le fournisseur communiqués par OpenRouter, ainsi que l’usage en tokens quand il est disponible. Les envois rattachés à la routine sont étiquetés **Grok** avec leur parcours rapide ou complet. Les autres envois observés portent la source Discord ou l’outil d’envoi. Le journal SQLite sur le volume du pont conserve uniquement les identifiants des messages du bot et leurs métadonnées techniques après redémarrage. La collecte démarre à l’installation.

Avec `/rafale on bot:<bot> salon:<salon> sujet:<thème>`, le modèle actif dans `/switch` rédige aussi le premier message de la rafale. Il développe le thème, puis termine son message par une question ouverte au bot choisi. Si le sujet est omis, le modèle choisit lui-même un thème.

Le créateur peut utiliser `/silence` dans le salon pour arrêter la saisie, le suivi et la rafale, et annuler les réponses en cours. Une nouvelle interpellation humaine ou un nouveau `/rafale on` reprend les échanges. Discord laisse expirer le dernier indicateur de saisie après quelques secondes.

## Structure du projet

```
├── AGENTS.md                 # Règles pour le bot et pour les agents de dev
├── README.md
├── src/                      # Code du pont (discord.js v14)
│   ├── bridge.js             # Entrée : gateway, déclencheurs, présence, vocal
│   ├── config.js             # Identifiants et chemins, surchargés par l’env
│   ├── scope.js              # Périmètre AGENTS, déclencheurs, anti-boucle, DM
│   ├── follow.js             # Suivi de conversation après une réponse du bot
│   ├── perms.js              # Calcul des permissions Discord
│   ├── mod.js / act.js       # Outils serveur + plans à confirmer
│   ├── act_http.js           # API HTTP /health, /act, /run
│   ├── roast.js              # Roast du jour
│   ├── voice_greet.js        # Saluts vocaux (TTS, phrases contextuelles et perso)
│   ├── voice_context.js      # Vocal de l’auteur et vocaux voisins pour le payload
│   ├── webhook_route.js      # Choix routine rapide / complète
│   ├── openrouter_agent.js   # Agent OpenRouter avec outils (images, fichiers, plans)
│   ├── health_log.js         # Journal de santé (démarrages, watchdog, plantages)
│   ├── log_store.js          # Flux de logs pour /admin/logs
│   ├── images.js             # Collecte des photos et des vidéos pour le payload
│   ├── restart.js            # Commande slash /restart (créateur uniquement)
│   ├── slash.js              # /stats (local, PNG) et /fiche (routine)
│   ├── stats_compute.js / stats_render.js / lifetime.js / full_count.js
│   └── memory.js, skills.js, usermem.js, …
├── site/                     # Site web et pages admin (logs en direct)
├── scripts/                  # Outils appelés par la routine (act.sh, img.sh, vid.sh, …)
├── tools/                    # Transcription locale (transcribe.py, setup-whisper.sh) — pas sur Fly
├── deploy/fly/               # Fly.io (Dockerfile, fly.toml, deploy-fly.sh)
├── docs/                     # Explications détaillées
├── prompts/ROUTINE_PROMPT.fr.md
├── drafts/                   # Textes à ajouter au prompt de la routine
├── data/                     # État runtime (exemples fournis, pas de données perso)
├── fonts/                    # Noto Sans + Outfit (rendu /stats)
├── assets/                   # Avatar et bannières
└── tests/
```

## Documentation

| Document | Contenu |
| --- | --- |
| [docs/architecture.md](docs/architecture.md) | Vue d’ensemble, flux, responsabilités |
| [docs/pont.md](docs/pont.md) | Fonctionnement du pont (gateway, payload, outils) |
| [docs/routine.md](docs/routine.md) | Routine IA et prompt (version publiable) |
| [docs/reglement-securite.md](docs/reglement-securite.md) | Règlement AGENTS, plans, limites |
| [docs/deploiement-fly.md](docs/deploiement-fly.md) | Hébergement 24 h/24 sur Fly.io |
| [docs/configuration.md](docs/configuration.md) | Variables d’environnement |
| [docs/memoire-skills.md](docs/memoire-skills.md) | Mémoire utilisateurs et skills |
| [docs/memoire-par-user.md](docs/memoire-par-user.md) | Historique + notes par membre, outil `user`, backfill, garde-fous |
| [docs/roast-du-jour.md](docs/roast-du-jour.md) | Sélection, horaire, style |
| [docs/vocal.md](docs/vocal.md) | Auto-voice et présence |
| [docs/faq.md](docs/faq.md) | Dépannage |

## Développement

Le projet est pensé pour être modifié avec l’aide d’une IA, tout en gardant un humain aux commandes. Les consignes pour les agents de code sont dans [`AGENTS.md`](AGENTS.md) : rester pragmatique, faire passer toute nouvelle action Discord par les gardes (`scope.js`, workflow de plan), ne jamais commiter de secret.

```bash
npm run check      # syntaxe
npm test           # tests hors-ligne
npm run test:live  # tests qui parlent à Discord (jeton requis)
npm run test:urls:live  # fichiers et vidéos publics (Internet, yt-dlp)
```

## Licence

[MIT](LICENSE) © Baptiste Martin
