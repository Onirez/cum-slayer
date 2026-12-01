#!/usr/bin/env bash
# Vue admin, lecture seule, du site https://cum-slayer-bridge.fly.dev pour les routines.
# Usage : site.sh [<chemin>]   (ex. /, /membres, /membres/<id>, /hall-of-fame ; /aide = liste)
# Passe par remote-tool.sh site (POST /run authentifié par ACT_SHARED_SECRET, jamais affiché).
# Hôte figé sur cum-slayer-bridge.fly.dev, délai max 10 s.
# Sortie : JSON compact (<= 10 000 caractères).
# Codes : 0 ok · 2 chemin refusé/inconnu · 3 membre introuvable · 4 site indisponible
#         1 erreur réseau/serveur · 124 délai de 10 s dépassé
set -euo pipefail
if [[ "${-}" == *x* ]]; then
  echo "erreur: refuse d'executer site.sh avec set -x" >&2
  exit 2
fi
HERE="$(cd "$(dirname "$0")" && pwd)"
TOOL="$HERE/remote-tool.sh"
[[ -x "$TOOL" ]] || TOOL="$HERE/deploy/fly/remote-tool.sh"
P="${1:-/aide}"
case "$P" in
  https://cum-slayer-bridge.fly.dev|https://cum-slayer-bridge.fly.dev/*) P="${P#https://cum-slayer-bridge.fly.dev}"; P="${P:-/}" ;;
  http://*|https://*) echo "erreur: seul https://cum-slayer-bridge.fly.dev est autorisé" >&2; exit 2 ;;
esac
ACT_REMOTE_URL="https://cum-slayer-bridge.fly.dev" exec timeout 10 "$TOOL" site "$P" < /dev/null
