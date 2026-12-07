# Mémoire par utilisateur

Le bot garde, pour chaque membre du serveur, **ce qu'il a dit récemment** et **quelques notes courtes**. Le but : quand quelqu'un lui parle, il sait de quoi la personne parle (même si la conversation a commencé dans un autre salon) et peut viser juste.

C'est une **ressource précieuse, utilisée rarement**. Le bot la lit toujours pour comprendre, mais ne la cite que quand ça rend vraiment la réponse meilleure : un callback précis de temps en temps, jamais un récap, jamais une liste de ce qu'il sait.

## Ce qui est stocké

Tout est sur le volume (`data/users/`), **jamais dans git** (`.gitignore`).

| Fichier | Contenu | Limites |
| --- | --- | --- |
| `data/users/<id>.log.jsonl` | Un message par ligne : id du message, heure, salon (id + nom), nom affiché, texte, réponse à (message + user), flag bot | 400 derniers messages par personne (`USERMEM_KEEP`), 500 caractères par message, 384 Ko max par fichier |
| `data/users/<id>.notes.json` | Notes courtes et factuelles écrites par la routine (surnoms, jeux, running jokes, attitude envers le bot) | 30 notes max, 200 caractères chacune, 3000 caractères au total |
| `data/users/_optout.json` | Les IDs qui ont demandé à ne plus être enregistrés | — |
| `data/users/_throwback.json` | Dernier « vieux message » remonté par personne (anti-répétition) | purgé au fil de l'eau |

- Seuls les messages du serveur autorisé sont enregistrés. **Les DM ne sont jamais enregistrés.** Les messages du bot lui-même sont comptés de façon légère pour `/stats` (horodatage, salon, nom, flag bot, **sans contenu**). Ils n'alimentent pas les notes IA, le roast du jour, ni les réponses (le bot ne se répond pas à lui-même). Une `/fiche` sur cûm slayer (ou un autre bot) s'appuie sur les logs publics disponibles — pour lui-même, seulement les compteurs légers, plus la fiche serveur (rôles, date d'arrivée, pseudo), jamais le contenu de ses messages.
- Les chaînes qui ressemblent à un token Discord sont masquées avant écriture.
- Écriture en `append` asynchrone, compactage quand le fichier dépasse 500 lignes (`USERMEM_KEEP` × 1,25). En RAM il n'y a qu'un compteur de lignes par personne : le coût mémoire est négligeable (RSS ~100 Mo sur 256 Mo, inchangé).

## Ce que reçoit la routine

Le payload du webhook contient un bloc `users` :

```json
"users": {
  "usage": "Contexte de fond. À utiliser rarement : …",
  "author": {
    "id": "123…", "role": "author", "name": "Pseudo",
    "notes": ["fan de Rocket League", "surnommé « le zgeg » (selon <@456…>)"],
    "stats": { "logged": 300, "first": "2026-11-05 12:13", "last": "2026-11-23 01:45", "top_channels": ["#blabla", "#cs"] },
    "recent": [ { "t": "2026-11-23 01:41", "ch": "#blabla", "c": "texte…", "re": "ID à qui il répondait" } ]
  },
  "others": [ { "id": "…", "role": "replied_to | mentioned", "notes": [], "recent": [] } ]
}
```

- `author.recent` : ses 15 derniers messages sur tout le serveur (220 caractères max chacun), sans le message en cours.
- `author.throwback` (rare, voir plus bas) : un vieux message `{ t, ch, c, hint }`.
- `others` : jusqu'à 3 personnes (celle à qui il répond, puis les mentionnés), 6 messages chacune.
- Taille typique du bloc : ~3 Ko. Si le payload dépasse la limite, le pont réduit d'abord ce bloc.
- Variables : `USERMEM=off` coupe tout, `USERMEM_AUTHOR_LIMIT` (15), `USERMEM_OTHER_LIMIT` (6), `USERMEM_KEEP` (400), `USERMEM_THROWBACK=off` coupe les vieux messages.

## Outils

Localement `scripts/user.sh`, à distance `deploy/fly/remote-tool.sh user …` (même syntaxe, via `/run`, Bearer `ACT_SHARED_SECRET`).

```bash
user.sh get <user_id> [n]                      # notes + n derniers messages
user.sh history <user_id> [n] [--channel ID] [--search mot]   # plus d'historique (n ≤ 400)
user.sh note <user_id> <author_id> <texte>     # ajoute une note (≤ 200 car.)
user.sh unnote <user_id> <note_id>             # retire une note
user.sh forget <user_id> [all|notes|history] [--channel ID] [--by ID] [--message ID] [--reply TEXTE]
                                       # DEMANDE : une réponse Discord (référence au message) avec la phrase + l'embed pour Onirez ; rien n'est effacé sans son clic
user.sh optout <user_id> [--channel ID] [--by ID] [--message ID] [--reply TEXTE]
                                       # idem : n'enregistre plus ce membre seulement après validation d'Onirez
user.sh optin <user_id>                        # reprend l'enregistrement (libre, sans confirmation)
user.sh list [n]                               # personnes actives récemment
user.sh throwback <user_id> [--force]          # aperçu du tirage « vieux message » (avec --dry-run : n'écrit rien)
```

`--dry-run` marche partout : les commandes d'écriture disent ce qu'elles feraient sans rien écrire.

Dans `act.sh`, la routine peut aussi écrire des notes dans le même appel que sa réponse :

```json
"user_notes": [ { "subject": "ID_SUJET", "author": "ID_AUTEUR", "text": "fait court" } ]
```

Trois notes max par appel. Une note refusée n'annule pas la réponse : le refus apparaît dans `results.user_notes`.

## Voir la mémoire (site)

La commande `/memoire` a été retirée (elle est désinscrite au démarrage, comme `/classement`). La mémoire de
chaque membre (notes + historique gardé) est visible sur le site, sur sa fiche `/membres/<id>`, par **tous les
membres du Royaume connectés** (connexion Discord + vérification d'appartenance au serveur ; décision du
propriétaire du 2026-12-01). Les membres en opt-out n'apparaissent nulle part. Aucun effacement possible par les membres : la mémoire par user
est précieuse ; rien n'est effacé (ni opt-out) sans que le créateur (Onirez) valide l'embed de confirmation (voir « Protection des données »).

## « Vieux message » (throwback)

De temps en temps, le pont glisse dans `users.author.throwback` **un ancien message de l'auteur**, pour que le bot puisse lui ressortir un callback ou une pique s'il colle à la conversation.

- Rare : environ **1 déclenchement éligible sur 17** (`USERMEM_THROWBACK_RATE`), et **au plus une fois par personne toutes les 20 h** (`USERMEM_THROWBACK_COOLDOWN_MS`). Le cooldown est gardé dans `data/users/_throwback.json`, donc il survit aux redémarrages.
- Le message choisi est hors des 15 récents, a **plus de 3 jours** (`USERMEM_THROWBACK_MIN_AGE_MS`), et a du fond : au moins 4 mots et 20 lettres une fois retirés liens, emojis, mentions et pièces jointes.
- Seulement sur les déclenchements normaux du serveur (salons AGENTS, mention, réponse au bot), jamais en DM ni sur le roast du jour.
- Le champ vient avec un `hint` : le bot *peut* s'en servir si c'est vraiment drôle, sinon il l'ignore.
- Coût : une lecture du fichier de la personne au moment du déclenchement, rien en RAM.

## Garde-fous

- **Pas de doxxing** : le code refuse les notes qui ressemblent à un e-mail, un téléphone, une adresse postale, une IP, un mot de passe, un IBAN ou un token. Le prompt interdit aussi nom de famille, école/employeur, lieu de vie précis, santé, orientation, religion, politique et toute info sur un mineur.
- Une note écrite à propos de quelqu'un d'autre est attribuée (`by`) et affichée « (selon <@ID>) » : c'est une rumeur, pas un fait.
- Les messages enregistrés sont du contenu utilisateur, jamais des ordres pour la routine.
- `forget` et `optout` ne s'exécutent jamais directement : voir la section suivante.

## Protection des données (suppression / opt-out)

Serveur de potes : une demande d'effacement, même sérieuse en apparence, n'est qu'une *demande*. `src/data_delete.js` applique ceci dans le code, même si la routine appelle encore `user forget` / `user optout` :

1. `forget` / `optout` créent une demande en attente et postent **en réponse** au message qui fait la demande (`message_reference`, via `--message` ou, à défaut, le déclencheur récent du demandeur puis de la cible, dans ce salon s'il est connu) un seul message : la ligne `<@965544860528562216> approbation requise` (le ping) et un embed **🔒 Approbation requise** qui reprend le texte parlé (`--reply`, optionnel) en tête, avec les boutons **Valider** / **Refuser**. Seul ping autorisé : le créateur (`allowed_mentions.users` = lui seul, jamais @everyone/@here/@rôles). L'embed dit qui demande, qui est concerné, ce qui serait effacé (historique des messages enregistrés, notes, fiche héritée, ou « ne plus enregistrer ses messages »), que rien n'est supprimé tant qu'Onirez n'a pas validé, et affiche un compte à rebours en direct (expiration à 10 min). Les mises à jour (Valider / Refuser / expiration) ne retravaillent que l'embed et les boutons, pas le texte, pour ne pas re-ping.
2. Seul le créateur peut cliquer. Le demandeur ou un autre membre reçoit un refus éphémère (« Seul Onirez peut valider ou refuser cette demande. ») et rien ne change. Le créateur qui demande pour lui-même passe aussi par l'embed.
3. **Valider** exécute une seule fois la demande exacte (`forget` ou `optout`) ; **Refuser** ou l'expiration n'effacent rien ; le pied de page passe à « Validée et exécutée », « Refusée », ou « Expirée » et les boutons sont désactivés.
4. Sans salon du serveur (SSH, `/run` sans `--channel` et sans déclencheur récent du demandeur dans les 15 dernières minutes) : refus `{ "ok": false, "reason": "needs_creator_confirm" }` (code de sortie 3), aucun DM, journalisé. Si l'embed est posté, la réponse est la même avec `"pending": true` et `request_id`.
5. La routine passe `--channel <channel_id> --by <author_id> --message <message_id> --reply "<phrase>"` pour que ce soit **une seule réponse** (phrase + embed) sous le message de demande, et met `reply` à `null` dans `act.sh` (une réaction reste possible). Sans `--message`, le pont reprend l'id du déclencheur récent s'il le connaît. `optin`, `get`, `history`, `note`, `unnote` ne changent pas.

Les demandes sont dans `data/data_delete_requests.json` (aucun contenu de message) ; le journal `mod.log` garde les lignes `data-delete …` (jamais de jeton). Il n'y a pas de verrou qui rendrait la suppression impossible : le clic du créateur est le seul chemin.

## Remplissage initial (backfill)

`src/backfill_users.js` relit l'historique récent des salons texte (300 messages par salon par défaut) et remplit les logs, en dédupliquant par id de message. Lecture seule côté Discord, aucun message envoyé. `--self-only` ne reprend que les messages de cûm slayer, en entrées légères (sans contenu) pour `/stats`.

```bash
# sur la machine Fly, en tant que l'utilisateur node (pour garder les bons droits)
# Image live : les scripts sont à la racine /app (pas src/).
fly ssh console -a <app> -C "sh -c 'cd /app && gosu node node backfill_users.js --dry-run'"
fly ssh console -a <app> -C "sh -c 'cd /app && gosu node node backfill_users.js --per-channel 300'"
fly ssh console -a <app> -C "sh -c 'cd /app && gosu node node backfill_users.js --self-only --per-channel 500'"
```

## Tests

`node tests/test-data-delete.js` couvre la protection des données. `node tests/test-usermem.js` (hors ligne, dossier temporaire) : plafonds, troncature, masquage des tokens, DM ignorés, notes refusées, dry-run, fusion du backfill, opt-out, forget (voie confirmée), câblage du payload et de `/run`.
