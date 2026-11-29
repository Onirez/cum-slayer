#!/usr/bin/env bash
# Poll Fly for media prefetch jobs and warm the local img/vid/file caches
# while the routine is still thinking. Never prints secrets or source URLs.
set -euo pipefail
DIR="$(cd "$(dirname "$0")" && pwd)"
if [[ -x "$DIR/img.sh" ]]; then
  ROOT="$DIR"
elif [[ -x "$DIR/../img.sh" ]]; then
  ROOT="$(cd "$DIR/.." && pwd)"
else
  ROOT="$DIR"
fi
FLY_TOOLS="$ROOT/deploy/fly"
if [[ ! -d "$FLY_TOOLS" && -d "$DIR/../deploy/fly" ]]; then
  FLY_TOOLS="$(cd "$DIR/../deploy/fly" && pwd)"
fi
URL="${ACT_REMOTE_URL:-https://cum-slayer-bridge.fly.dev}"
if [[ -z "${ACT_SHARED_SECRET:-}" && -f "$FLY_TOOLS/.act_secret" ]]; then
  ACT_SHARED_SECRET="$(tr -d '\r\n' < "$FLY_TOOLS/.act_secret")"
  export ACT_SHARED_SECRET
fi
if [[ -z "${ACT_SHARED_SECRET:-}" ]]; then
  echo "error: ACT_SHARED_SECRET is not set" >&2
  exit 1
fi

DATA="${PREFETCH_DATA_DIR:-$ROOT/data}"
mkdir -p "$DATA"
LOG="$DATA/prefetch-worker.log"
LOCK="$DATA/prefetch-worker.lock"
exec 9>"$LOCK"
if ! flock -n 9; then
  echo "$(date '+%Y-%m-%dT%H:%M:%S%z') [prefetch] already running" >> "$LOG"
  exit 0
fi

pick_script() {
  local name="$1"
  if [[ -x "$ROOT/$name" ]]; then
    printf '%s\n' "$ROOT/$name"
  elif [[ -x "$DIR/$name" ]]; then
    printf '%s\n' "$DIR/$name"
  else
    printf '\n'
  fi
}

IMG_SH="$(pick_script img.sh)"
VID_SH="$(pick_script vid.sh)"
FILE_SH="$(pick_script file.sh)"

python3 - "$URL" "$IMG_SH" "$VID_SH" "$FILE_SH" "$LOG" << 'PY' &
import json, os, sys, time, subprocess, urllib.request
from datetime import datetime, timezone, timedelta

base, img, vid, file_sh, log_path = sys.argv[1:6]
secret = os.environ["ACT_SHARED_SECRET"]
PARIS = timezone(timedelta(hours=1))
SCRIPTS = {"image": img, "video": vid, "file": file_sh}

def log(msg):
    ts = datetime.now(PARIS).isoformat(timespec="seconds")
    with open(log_path, "a", encoding="utf-8") as f:
        f.write(f"{ts} [prefetch] {msg}\n")

def claim():
    url = base.rstrip("/") + "/prefetch?limit=1"
    req = urllib.request.Request(url, method="GET", headers={
        "Authorization": "Bearer " + secret,
        "Accept": "application/json",
    })
    try:
        with urllib.request.urlopen(req, timeout=8) as res:
            data = json.loads(res.read().decode("utf-8", "replace") or "{}")
    except Exception as err:
        return None, f"error:{type(err).__name__}"
    jobs = data.get("jobs") if isinstance(data, dict) else None
    if not jobs:
        return None, "empty"
    job = jobs[0] if isinstance(jobs[0], dict) else None
    if not job or job.get("kind") not in SCRIPTS or not job.get("url"):
        return None, "empty"
    return job, "ok"

def run(job):
    script = SCRIPTS.get(job["kind"])
    if not script or not os.path.isfile(script):
        log(f"skip kind={job['kind']} (script missing)")
        return
    t0 = time.monotonic()
    log(f"start kind={job['kind']}")
    try:
        r = subprocess.run(
            [script, job["url"]],
            stdout=subprocess.DEVNULL,
            stderr=subprocess.DEVNULL,
            timeout=130,
            check=False,
        )
        ms = int((time.monotonic() - t0) * 1000)
        log(f"done kind={job['kind']} status={r.returncode} elapsed_ms={ms}")
    except subprocess.TimeoutExpired:
        log(f"timeout kind={job['kind']}")
    except Exception as err:
        log(f"error kind={job['kind']} ({type(err).__name__})")

def main():
    log("started")
    empty_streak = 0
    last_err_log = 0.0
    while True:
        job, state = claim()
        if state == "ok" and job:
            empty_streak = 0
            run(job)
            continue
        if state and state.startswith("error:"):
            now = time.monotonic()
            if now - last_err_log >= 60:
                log(f"poll failed ({state.split(':', 1)[1]})")
                last_err_log = now
        empty_streak += 1
        time.sleep(0.8 if empty_streak < 3 else 1.5)

if __name__ == "__main__":
    main()
PY
PY_PID=$!
cleanup() {
  if [[ -n "${PY_PID:-}" ]]; then
    kill "$PY_PID" 2>/dev/null || true
    wait "$PY_PID" 2>/dev/null || true
  fi
}
trap cleanup EXIT INT TERM
wait "$PY_PID"
