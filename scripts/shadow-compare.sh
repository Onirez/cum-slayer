#!/usr/bin/env bash
# Comparatif test à blanc : vraie réponse de cûm slayer vs OpenRouter.
# Usage : ./shadow-compare.sh [--last N] [--json]
# Récupère /app/data/shadow-openrouter.jsonl depuis Fly (lecture seule),
# puis lit les vraies réponses via l'API REST Discord (GET seulement).
set -euo pipefail
set +x
export PATH="${HOME}/.fly/bin:/home/box/.fly/bin:${PATH:-}"
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
APP="${FLY_APP:-cum-slayer-bridge}"
OUT_DIR="$ROOT/shadow-results"
mkdir -p "$OUT_DIR"
LOCAL="$OUT_DIR/shadow-openrouter.jsonl"
MACHINE="$(flyctl machines list -a "$APP" --json 2>/dev/null | python3 -c 'import json,sys;m=json.load(sys.stdin);print(m[0]["id"] if m else "")' || true)"
# machine exec passe par l'API (le tunnel ssh WireGuard est parfois indisponible).
if [[ -n "$MACHINE" ]]; then
  flyctl machine exec "$MACHINE" "cat /app/data/shadow-openrouter.jsonl" -a "$APP" > "$LOCAL.tmp" 2>/dev/null || true
fi
if [[ ! -s "$LOCAL.tmp" ]]; then
  flyctl ssh console -a "$APP" -q -C "cat /app/data/shadow-openrouter.jsonl" > "$LOCAL.tmp" 2>/dev/null || true
fi
if [[ -s "$LOCAL.tmp" ]]; then mv "$LOCAL.tmp" "$LOCAL"; else rm -f "$LOCAL.tmp"; echo "warn: JSONL vide ou introuvable sur Fly" >&2; fi
[[ -s "$LOCAL" ]] || { echo "Aucune entrée shadow pour l'instant."; exit 0; }
echo "$(wc -l < "$LOCAL") entrées récupérées -> $LOCAL" >&2
node "$ROOT/scripts/shadow_compare.js" "$LOCAL" "$@" | tee "$OUT_DIR/compare-$(date +%Y%m%d-%H%M).txt"
