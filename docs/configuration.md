# Configuration

Tous les réglages passent par l’environnement. `src/config.js` lit ces variables et fournit des valeurs d’exemple correspondant au serveur de production (Le Royaume). Copie `.env.example` vers `.env` (gitignoré) et remplis les secrets.

## Secrets (obligatoires en production)

| Variable | Rôle |
| --- | --- |
| `DISCORD_BOT_TOKEN` | Jeton du bot Discord. Jamais journalisé. |
| `ROUTINE_WEBHOOK_URL` | URL du webhook qui réveille la routine IA. |
| `ROUTINE_WEBHOOK_KEY` | Jeton `Bearer` envoyé avec ce webhook. |
| `ACT_SHARED_SECRET` | Auth de `POST /act` et `POST /run` (Fly). |
| `ROY_API_KEY` | Clé de l’[API des ROY](https://royaume-games.camilledugas.me/api/docs), qui tient les soldes et la banque du Royaume. Côté serveur seulement, jamais dans une page. |

Sans les deux variables de webhook, le pont se connecte quand même à Discord, journalise les déclencheurs, mais n’appelle pas la routine. Sans `ROY_API_KEY`, le casino est fermé : seules les parties à 0 restent possibles. `ROY_API_URL` change l’adresse de l’API (tests).

## Identité et périmètre

| Variable | Défaut d’exemple | Rôle |
| --- | --- | --- |
| `BOT_APP_ID` | id du bot cûm slayer | Identifiant applicatif Discord |
| `CREATOR_ID` | id d’Onirez | Seul utilisateur autorisé aux actions d’admin |
| `GUILD_ID` | Le Royaume | Serveur des outils de modération et du roast |
| `ALLOWED_GUILDS` | même id | Serveurs dont les messages de salon sont acceptés |
| `AGENTS_CATEGORY_ID` | catégorie AGENTS | Périmètre libre |
| `FALLBACK_CHANNEL_ID` | salon agent-1 | Repli pour le roast du jour |
| `BOT_ALIASES` | `cûm slayer,cum slayer,slayer` | Surnoms, AGENTS uniquement |
| `ALLOW_DMS` | `1` | Accepter les DM de quiconque écrit au bot (pas seulement les membres) |
| `AUTO_VOICE` | `on` | Rejoindre le vocal le plus rempli |
| `AUTO_VOICE_DEBOUNCE_MS` | `5000` | Debounce des resync auto-vocal (join/leave d’utilisateurs) |
| `AUTO_VOICE_RETURN_MS` | `1000` | Délai pour revenir dans le salon le plus rempli après un déplacement forcé vers un salon vide, ou un kick |
| `AUTO_VOICE_LEAVE_RETURN_MS` | `400` | Délai pour revenir dans le salon le plus rempli après qu’une personne (souvent tout juste saluée) quitte le salon du bot, ou à la fin de la file de saluts s’il est resté seul |
| `VOICE_GREET` | `on` | Saluer à voix haute ceux qui rejoignent le salon du bot |
| `VOICE_GREET_COOLDOWN_MS` | `0` | Cooldown entre deux saluts d’une même personne et un même salon (0 = désactivé, chaque join/move est salué) |
| `VOICE_GREET_GRACE_MS` | `8000` | Ne pas saluer juste après que le bot ait lui-même rejoint |
| `VOICE_GREET_DELAY_MS` | `1000` | Délai max entre l’arrivée et le son (le temps de join du bot est inclus, pas ajouté) |
| `DAILY_ROAST` | `on` | Activer le roast du jour |

## Limites

| Variable | Défaut | Rôle |
| --- | --- | --- |
| `BOT_LOOP_MAX` | `5` | Réponses consécutives à des bots, par salon |
| `BOT_LOOP_IDLE_MS` | `20000` | Remise à zéro après cette inactivité (20 s). Les messages de bots ignorés pendant la pause ne la prolongent pas. `BOT_LOOP_WINDOW_MS` est un alias conservé. |
| `BOT_AUTHOR_COOLDOWN_MS` | `5000` | Délai entre deux déclencheurs du même bot |
| `USER_COOLDOWN_MS` | `10000` | Délai par auteur (humain ou bot) |
| `GLOBAL_WINDOW_MS` / `GLOBAL_MAX` | 10 min / 20 | Quota global de déclencheurs |
| `WEBHOOK_TIMEOUT_MS` | `15000` | Timeout de l’appel à la routine |
| `FOLLOW` | `on` | `off` coupe le suivi de conversation |
| `FOLLOW_WINDOW_MS` | `120000` | Durée de la fenêtre de suivi après une réponse du bot (2 min) |
| `FOLLOW_MAX_PER_WINDOW` | `3` | Suivis max par fenêtre et par salon. Une réponse du bot relance la fenêtre sans remettre ce compteur à zéro ; seul un déclencheur humain « réel » le réinitialise |
| `FOLLOW_DEBOUNCE_MS` | `4500` | Regroupe les messages rapides d’une même personne en un seul suivi |
| `FOLLOW_HOURLY_MAX` | `30` | Plafond global de suivis par heure |
| `FOLLOW_HOURLY_MS` | `3600000` | Fenêtre glissante du plafond horaire |

## Pont distant et HTTP

| Variable | Rôle |
| --- | --- |
| `ACT_HTTP` | `on` pour écouter `/health`, `/act`, `/run` |
| `PORT` | Port HTTP (8080 sur Fly) |
| `ACT_REMOTE_URL` | Si la routine tourne ailleurs, URL du pont |
| `ACT_SHARED_SECRET` | Bearer pour `/act` et `/run` |
| `DATA_DIR` | Surcharge du répertoire d’état (défaut : `data/` à la racine) |

Les alias historiques `GROK_WEBHOOK_URL` / `GROK_WEBHOOK_KEY` sont encore lus en repli par `src/config.js` s’ils existent déjà dans un environnement, mais les nouveaux déploiements doivent utiliser `ROUTINE_*`.

## Mémoire par utilisateur

| Variable | Défaut | Rôle |
| --- | --- | --- |
| `USERMEM` | `on` | `off` coupe l'enregistrement et le bloc `users` du payload |
| `USERMEM_KEEP` | `400` | Messages gardés par personne |
| `USERMEM_MAX_FILE_BYTES` | `393216` | Taille max d'un log par personne |
| `USERMEM_AUTHOR_LIMIT` | `15` | Messages de l'auteur injectés dans le payload |
| `USERMEM_OTHER_LIMIT` | `6` | Messages par personne mentionnée / citée |
| `USERMEM_DIR` | `data/users` | Dossier des logs et notes |
| `USERMEM_THROWBACK` | `on` | « Vieux message » occasionnel dans `users.author.throwback` |
| `USERMEM_THROWBACK_RATE` | `17` | Environ 1 déclenchement éligible sur N |
| `USERMEM_THROWBACK_COOLDOWN_MS` | `72000000` | Au plus une fois par personne toutes les 20 h |
| `USERMEM_THROWBACK_MIN_AGE_MS` | `259200000` | Message de plus de 3 jours |
