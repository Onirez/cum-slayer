# L’Arène du Royaume

Les jeux de duel et de société, avec leur propre bot et leur propre zone du site (`/arene`). Même serveur Fly, mêmes ROY.

## Mise en route

1. Sur https://discord.com/developers/applications : « New Application » nommée **L’Arène du Royaume**. Avatar et bannière dans « General Information » / « Bot ». Aucun « Privileged Gateway Intent » à cocher.
2. Dans « Bot » : « Reset Token », puis le poser soi-même comme secret (ne jamais l’envoyer dans un salon) :
   `flyctl secrets set ARENA_BOT_TOKEN=... -a cum-slayer-bridge`
3. Inviter le bot (remplacer `APP_ID` par l’« Application ID ») :
   `https://discord.com/oauth2/authorize?client_id=APP_ID&scope=bot+applications.commands&permissions=0`
   Sans permission à l’invitation : lui donner ensuite un rôle avec « Voir les salons », « Envoyer des messages » et « Intégrer des liens ».
4. Publier les emojis des jeux sur cette application, depuis le serveur (le jeton n’en sort pas) :
   `flyctl ssh console -a cum-slayer-bridge -C "sh -c 'cd /app && DISCORD_BOT_TOKEN=$ARENA_BOT_TOKEN node scripts/duel_emojis.js --arene'"`
   puis `flyctl apps restart cum-slayer-bridge` (sinon le bot les reprend dans la demi-heure).
5. Essayer les commandes : le casino les a encore aussi, rien n’a bougé.
6. Séparer : dans `deploy/fly/fly.toml`, `ARENA_SPLIT = "on"` et `ARENA_CHANNEL_ID` (le salon de L’Arène), puis `node scripts/deploy.js`.

## Revenir en arrière

Retirer `ARENA_SPLIT` et redéployer : le casino reprend toutes ses commandes et ses pages.

La connexion au site reste celle du casino : aucune nouvelle application OAuth.
