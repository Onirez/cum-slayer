# Déploiement Railway

Le pont Discord peut tourner sur Railway avec une **vraie base PostgreSQL** comme source de vérité (membres, notes, mémoire, skills, interactions, roast, plans, triggers, statuts, compteurs). Ce n’est pas un volume de fichiers JSON qui joue le rôle de base.

Le volume `/app/data` reste utile pour le cache TTS, un petit fichier de swap, et `a9.session`. Il complète Postgres, il ne le remplace pas.

## Projet

- Projet : `cum-slayer`
- Environnement : `production`
- Région visée : Europe West (`europe-west4-drams3a`, Amsterdam), proche de l’utilisateur (Europe/Paris) et de l’ancien Fly `cdg`.
- Service Postgres : image officielle Railway Postgres 18, volume dédié.
- Service bot : dépôt GitHub `Onirez/cum-slayer`, même `Dockerfile` que Fly (`deploy/fly/Dockerfile`).

## Variables

À définir sur le service bot (valeurs jamais commitées ni affichées) :

- `DATABASE_URL` — référence `${{Postgres.DATABASE_URL}}` (réseau privé Railway).
- `DISCORD_GATEWAY=off` tant que Fly est encore le gateway live. **Ne pas** mettre `DISCORD_BOT_TOKEN` sur une réplique Railway en cours d’exécution tant que Fly tient la session Discord.
- Les mêmes noms que sur Fly pour le reste : `GROK_WEBHOOK_URL`, `GROK_WEBHOOK_KEY`, `GROK_WEBHOOK_FAST_URL`, `GROK_WEBHOOK_FAST_KEY`, `ACT_SHARED_SECRET`, plus `ACT_HTTP=on`, `PORT=8080`, `TZ=Europe/Paris`, `NODE_OPTIONS=--max-old-space-size=160`.

En mode `DISCORD_GATEWAY=off`, le processus démarre l’HTTP (`/health`) et Postgres, sans `client.login`. `/health` répond `{ ok: true, ready: true, gateway: "off", postgres: "on" }`.

## Migration des données

Les données de production sont aujourd’hui des fichiers JSON sur le volume Fly `bridge_data` (`/app/data`). Le script idempotent :

```
node scripts/migrate-fly-json-to-pg.js --data-dir /chemin/export
```

exige `DATABASE_URL`. Il peut être relancé. `--verify-only` compare les comptes (fichiers vs tables) et quelques ids, sans imprimer le contenu des messages.

Depuis un service Railway déjà connecté à Postgres, on peut aussi poster l’archive (Bearer `ACT_SHARED_SECRET`) sur `POST /import-fly-json`. `GET /pg-status` renvoie les comptes. Ni l’un ni l’autre n’affichent le contenu des messages.

Caches (`tts-cache`, swap) et `a9.session` ne sont pas importés dans Postgres.

## Basculement (cutover)

Ne pas le faire tant que Fly n’est pas arrêté : un second gateway ferait tomber le bot.

1. Re-exporter `/app/data` depuis Fly et relancer le script de migration (données fraîches).
2. Arrêter le machine Fly (`fly machine stop`, pas forcément destroy tout de suite).
3. Mettre `DISCORD_BOT_TOKEN` sur le service Railway, retirer ou passer `DISCORD_GATEWAY=on`, redéployer.
4. Vérifier `/health` (`gateway=on`, `ready=true`), un message mention, et que Fly reste éteint.
5. Pointer le worker de prefetch / `ACT_REMOTE_URL` vers le domaine Railway si besoin.

## Coût (indicatif, tarifs Railway 2026)

Plan Hobby : 5 $/mois, avec 5 $ d’usage inclus. RAM 10 $/Go/mois, CPU 20 $/vCPU/mois, volume 0,15 $/Go/mois. Un Postgres petit + un service always-on ~256 Mo dépassent souvent le crédit inclus (ordre de grandeur 8–15 $/mois selon la RAM réellement consommée et le trafic). Désactiver le sleep (serverless) sur les deux services.
