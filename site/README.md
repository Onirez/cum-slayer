# Site de cûm slayer (maquette)

Site web du bot, réservé aux membres du Royaume (connexion Discord obligatoire).
**Statut : maquette locale.** Rien n'est déployé.

## Pages
| Chemin | Contenu |
|---|---|
| `/login` | Mur d'entrée : connexion Discord (ou connexion démo en maquette) |
| `/` | QG : statut (en ligne, version), compteurs, podium de la semaine, clash le plus voté |
| `/classement?periode=7j\|30j\|tout` | Classement des messages, heures/jours de pointe, déclencheurs, salons |
| `/fiches`, `/fiches/<id>` | Fiches publiques ; sur **sa propre** fiche on voit sa mémoire complète |
| `/moi` | Redirige vers sa fiche |
| `/hall-of-fame` | Meilleurs clashs (fichier `data/site/halloffame.json`) |
| `/guide` | Commandes (`/stats`, `/fiche`, `/memoire voir`, `/restart`) et règles |

## Règles de confidentialité (codées dans `site/data.js`)
- La mémoire privée (notes + historique) n'est lisible que par son propriétaire (`privateMemory(viewer, id)` refuse sinon).
- Les fiches publiques ne contiennent que des compteurs/salons, jamais de texte de message ni de notes.
- Les membres en opt-out (`users/_optout.json`) n'apparaissent nulle part.
- Le site est en lecture seule sur les données du bot.

## Lancer la maquette
```bash
SITE_DEMO=1 node site/server.js      # http://127.0.0.1:8090, données INVENTÉES
node tests/test-site.js              # tests confidentialité + OAuth simulé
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
