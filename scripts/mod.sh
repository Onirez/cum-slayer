#!/usr/bin/env bash
# Read-only Discord server helpers.
# Usage: mod.sh <list_roles|list_channels|list_members|member_info|list_bans|audit_log|list_emojis> ['{json args}']
# Direct tool (human requester only, never a bot): mod.sh voice_disconnect <user_id> --by <author_id> (disconnect from voice, no plan).
# Other mutating actions only go through act.sh "actions" (plan + confirmation).
set -euo pipefail
SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
ROOT="$(cd "$SCRIPT_DIR/.." && pwd)"
SRC="$ROOT/src"

if [[ -n "${ACT_REMOTE_URL:-}" && -n "${ACT_SHARED_SECRET:-}" ]]; then
  _tool="$(basename "$0" .sh)"
  exec "$ROOT/deploy/fly/remote-tool.sh" "$_tool" "$@"
fi
exec node "$SRC/mod.js" "$@"
