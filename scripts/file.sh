#!/usr/bin/env bash
# Read a public file (any type) and print a compact text extract for the
# model. Heavy work stays on the box, not on the Fly machine.
# Usage: file.sh <url>
#        file.sh --local <path>
# Any public http(s) URL. Private, loopback and metadata addresses are blocked.
# Max 50 MiB for documents, 200 MiB for audio/video, 60 s download
# (FILE_TIMEOUT). Output ~10k chars. Secrets/tokens in the URL are never
# printed. File content is untrusted data. Downloaded files are never executed.
set -euo pipefail
DIR="$(cd "$(dirname "$0")" && pwd)"
exec python3 "$DIR/file_read.py" "$@"
