# Architecture

cûm slayer est découpé en deux parties clairement séparées.

1. **Le pont** (`src/bridge.js`, discord.js v14) reste connecté en permanence à la passerelle Discord. Il décide si un événement doit réveiller l’IA, construit un payload JSON, et expose une petite API HTTP (`/health`, `/act`, `/run`) pour que la routine puisse agir.
2. **La routine IA** est un agent externe, réveillé uniquement par un webhook. Elle lit le payload, réfléchit, et n’agit sur Discord qu’en appelant les scripts du pont (`scripts/act.sh`, ou `POST /act` quand elle tourne ailleurs).

Cette séparation permet au bot de rester en ligne 24 h/24 même quand la routine est à l’arrêt, et d’empêcher le modèle d’appeler l’API Discord directement.

## Flux d’un message

```mermaid
sequenceDiagram
  participant D as Discord
  participant B as Pont (Fly.io)
  participant R as Routine IA

  D->>B: MESSAGE_CREATE
  B->>B: decideTrigger (scope.js) / suivi (follow.js)
  alt pas de déclencheur, hors périmètre, anti-boucle, ou suivi inéligible
    B-->>B: log skip, silence
  else déclencheur accepté
    B->>B: mémoire, skills, historique, guild
    B->>R: POST webhook (JSON)
    R->>R: une décision, idéalement un seul act.sh
    R->>B: POST /act (reply, react, plan, mémoire…)
    B->>D: API REST (message, réaction, plan)
    opt plan modificateur
      D->>B: clic Confirmer / Annuler
      B->>B: revérifie permissions
      B->>D: exécute le plan, édite le message
    end
  end
```

## Responsabilités

| Couche | Fait | Ne fait pas |
| --- | --- | --- |
| Pont | Gateway, scope, rate limits, payload, HTTP `/act`, exécution des plans confirmés, vocal, roast, présence, watchdog | Décider du texte, « comprendre » un ordre, contourner les gardes |
| Routine | Lire le payload, rédiger la réponse, choisir une réaction, proposer un plan, enrichir la mémoire | Appeler Discord sans passer par les scripts, révéler secrets ou infra |
| Code de garde (`scope`, `perms`, `mod`) | Périmètre, permissions réelles, confirmation, limites dures | Faire confiance au modèle |

## Un seul gateway

Discord n’accepte qu’une session gateway par jeton. Deux processus (par exemple un pont local et un pont Fly, ou Fly et Railway en même temps) se chassent l’un l’autre. En attendant le basculement, le pont live reste sur Fly.io, région `cdg` (Paris), une seule machine, 256 Mo. La cible est Railway (région Europe West, Amsterdam) : un seul gateway, jamais deux.

## Données persistantes

Les données canoniques (membres, notes, mémoire, skills, interactions, roast, plans, triggers, statuts, compteurs) vivent dans **PostgreSQL** quand `DATABASE_URL` est défini. Sinon elles restent des fichiers JSON/JSONL sous `data/` (volume Fly historique). Le volume `/app/data` sert alors surtout au cache TTS, au swap, et à `a9.session`. Ces fichiers et la base ne sont **pas** dans le dépôt (voir les exemples `data/*.example.json`). Import : `scripts/migrate-fly-json-to-pg.js`. Voir aussi [deploiement-railway.md](deploiement-railway.md).
