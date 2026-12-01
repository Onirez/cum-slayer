# Site de cûm slayer (maquette)

Site web du bot, réservé aux membres du Royaume (connexion Discord obligatoire).
**Statut : maquette locale.** Rien n'est déployé.

## Pages
| Chemin | Contenu |
|---|---|
| `/login` | Mur d'entrée : connexion Discord (ou connexion démo en maquette) |
| `/` | QG : statut (en ligne, version), compteurs, podium de la semaine, clash le plus voté |
| `/classement?periode=7j\|30j\|tout` | Classement des messages, heures/jours de pointe, déclencheurs, salons |
| `/membres?q=&tri=activite\|messages\|clashs\|nom` | Trombinoscope : tous les membres suivis, photo de profil Discord, stats publiques, recherche/tri |
| `/membres/<id>` | Fiche d'un membre avec sa mémoire complète (notes + messages gardés), visible par tout membre connecté (`/fiches/*` redirige ici) |
| `/moi` | Redirige vers sa fiche |
| `/hall-of-fame` | Clashs élus automatiquement par les réactions des membres (`src/halloffame.js`) |
| `/guide` | Commandes (`/stats`, `/fiche`, `/restart`) et règles |

## Règles de confidentialité (codées dans `site/data.js`)
- Tout le site exige une connexion Discord ET l'appartenance au Royaume (vérifiée à la connexion) ; aucun accès anonyme, aucune API JSON publique.
- La mémoire de chaque membre (notes + historique gardé) est visible par **tous les membres connectés** (décision du propriétaire, 2026-12-01) via `memoryFor(viewer, id)`, qui refuse sans session.
- Le trombinoscope et le Hall of Fame ne montrent que des compteurs ; jamais qui a réagi.
- Les membres en opt-out (`users/_optout.json`) n'apparaissent nulle part.
- Le site est en lecture seule sur les données du bot.

## Hall of Fame automatique (`src/halloffame.js`)
Le bot remplit le Hall of Fame tout seul à partir des réactions des membres à **ses** messages.
Chaque signal est dédupliqué par membre humain distinct (bots, le bot lui-même et membres en opt-out ignorés) :

    score = Σ réacteurs (2 si emoji qui rigole 😂🤣💀☠️😭😹…, sinon 1)
          + 2 × membres qui répondent en rigolant (mdr, ptdr, xptdr, lol, jpp, ahah, 💀…)
          + 1 × membres qui en parlent (réponse non rieuse, lien vers le message, citation « > … »)
    personnes = |réacteurs ∪ rieurs ∪ bavards|
    entre au Hall of Fame ⇔ personnes ≥ 3 ET score ≥ 6   (HOF_MIN_PEOPLE, HOF_MIN_SCORE)

Stockage : `<DATA_DIR>/halloffame.json` (canonique via `data_io`, donc Postgres si activé), borné à
300 candidats (`HOF_MAX_CANDIDATES`), 60 membres par signal, 5 emojis par membre ; les candidats non
qualifiés inactifs depuis 14 j partent en premier. Le site n'affiche que des compteurs, jamais qui a réagi.

Branchement dans le pont : `site/bridge/halloffame-and-members.patch` (non appliqué), derrière `HALL_OF_FAME=on` :
- intent `GuildMessageReactions` (non privilégié) + partials `Reaction`, `User` ;
- `messageReactionAdd/Remove` sur les messages du bot → `addReaction/removeReaction` ;
- messages du bot → `noteBotMessage` (texte + message auquel il répondait = « victime ») ;
- messages humains → `handleMessage` (réponses au bot, liens, citations).

## Trombinoscope : photos de profil
Derrière `SITE_MEMBERS_EXPORT=on` (même patch) : au démarrage, `guild.members.fetch()` puis toutes les 6 h,
le pont écrit `<DATA_DIR>/site/members.json` (`{ id: { name, avatar, guildAvatar } }`, pas de mémoire).
Le site construit `https://cdn.discordapp.com/avatars/<id>/<hash>.png|gif?size=128` (ou l'avatar de serveur,
ou l'avatar par défaut). Nécessite l'intent privilégié **GUILD_MEMBERS**, déjà activé pour ce bot.
Monté dans le pont, on peut passer `memberInfo(id)` à `createSite()` pour lire le cache discord.js directement.

## Lancer la maquette
```bash
SITE_DEMO=1 node site/server.js      # http://127.0.0.1:8090, données INVENTÉES
npm run test:site                    # confidentialité, OAuth simulé, scoring Hall of Fame
```
`SITE_DEMO=1` génère un dossier temporaire de fausses données (`site/demo/`) et
active une connexion démo (choix d'un membre bidon). Il ne lit jamais `/app/data`.

## Connexion Discord (prod)
Scopes `identify guilds`. Le callback vérifie que `1095123126746099834` (Le Royaume)
est dans `/users/@me/guilds`, puis pose un cookie signé HMAC (id, pseudo, avatar, 7 j).
Le token Discord n'est pas conservé.

Variables d'env (secrets en env uniquement) :
`DISCORD_CLIENT_ID`, `DISCORD_CLIENT_SECRET`, `SITE_BASE_URL` (redirect = `SITE_BASE_URL/auth/callback`),
`SESSION_SECRET`, optionnel `SITE_GUILD_ID`. Sans eux (et sans `SITE_DEMO`), la connexion est désactivée.

## Brancher dans le pont Fly (plus tard)
`createSite().handle(req, res)` renvoie `false` pour les chemins qu'il ne gère pas
(`/health`, `/act`, `/run`…). Dans `src/act_http.js`, juste avant le 404 final :
```js
if (site && await site.handle(req, res)) return;
```
avec `const site = process.env.SITE === 'on' ? require('../site/server').createSite({ dataDir: DATA_DIR, health: getHealth, version: process.env.FLY_IMAGE_REF }) : null;`
Même port 8080, même app `cum-slayer-bridge`, aucune dépendance npm en plus.
Les stats sont mises en cache 60 s (`SITE_CACHE_MS`) pour tenir dans les 256 Mo.

Polices : Permanent Marker et Comic Neue (SIL Open Font License).
