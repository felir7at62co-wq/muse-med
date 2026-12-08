#!/usr/bin/env bash
# Data station backup. Runs on the server as root and copies the station's data directory into a mirror while the station
# keeps running: hot passes first (the station keeps writing), then a short pause through the backup socket for the last
# pass, so the files copied inside the pause are the ones the checkpoint left. See docs/backup-pause.md.
#   data-backup.sh run     one backup into $MIRROR/live and $MIRROR/access; $MIRROR/STATE says whether the mirror is consistent
#   data-backup.sh check   every precondition of a backup holds; nothing is copied or written
# Exit codes: 0 done; 1 failed after the copy started (the mirror is marked INCONSISTENT); 3 not started (a precondition
# failed; the mirror is untouched). The script takes the release lock, so it never overlaps a release or another backup.
# Settings come from the environment; the defaults are the cloud's paths.
set -euo pipefail
BASE="${MUSE_BACKUP_BASE:-/srv/muse-data-web}"
DATA="${MUSE_BACKUP_DATA:-$BASE/app/.data/live}"
MIRROR="${MUSE_BACKUP_MIRROR:-$BASE/backups/mirror}"
ACCESS="${MUSE_BACKUP_ACCESS:-$BASE/access}"
SOCKET="${MUSE_BACKUP_SOCKET:-/run/muse-data/backup.sock}"
SERVICE="${MUSE_BACKUP_SERVICE:-muse-data-web}"
PAUSE_SECONDS="${MUSE_BACKUP_PAUSE_SECONDS:-90}"
# A hot pass this short means the next pass is small enough to run inside the pause; no more than HOT_MAX_PASSES are tried.
HOT_TARGET_SECONDS="${MUSE_BACKUP_HOT_TARGET_SECONDS:-10}"
HOT_MAX_PASSES="${MUSE_BACKUP_HOT_MAX_PASSES:-8}"
HOT_GAP_SECONDS="${MUSE_BACKUP_HOT_GAP_SECONDS:-2}"
MIN_FREE_GB="${MUSE_BACKUP_MIN_FREE_GB:-40}"

TMP="$(mktemp -d)"
BODY="$TMP/body"
PAUSED=0
STARTED=0
REASON='backup failed'
IONICE=()
command -v ionice >/dev/null 2>&1 && IONICE=(ionice -c3)

log() { printf '%s %s\n' "$(date '+%F %T')" "$*"; }
refuse() { echo "data-backup: $*" >&2; exit 3; }
fail() { REASON="$*"; echo "data-backup: $*" >&2; exit 1; }
# api METHOD PATH MAX_SECONDS: prints the HTTP status (000 when the socket does not answer); the body is left in $BODY.
api() { curl -sS --max-time "$3" --unix-socket "$SOCKET" -X "$1" -o "$BODY" -w '%{http_code}' "http://localhost$2" 2>/dev/null || true; }

finish() {
  local rc=$?
  if [ "$PAUSED" = 1 ]; then log "the backup stopped while the database was paused; resuming: HTTP $(api POST /backup/resume 30)"; fi
  if [ "$rc" -ne 0 ] && [ "$STARTED" = 1 ]; then
    printf 'INCONSISTENT %s %s\n' "$(date '+%F %T')" "$REASON" > "$MIRROR/STATE" || true
  fi
  rm -rf "$TMP"
  exit "$rc"
}
trap finish EXIT

ready() {
  [ -d "$DATA" ] || refuse "the data directory $DATA is missing"
  [ -d "$(dirname "$MIRROR")" ] || refuse "the directory for the mirror, $(dirname "$MIRROR"), is missing"
  systemctl is-active --quiet "$SERVICE" || refuse "$SERVICE is not active"
  [ -S "$SOCKET" ] || refuse "the backup socket $SOCKET is missing (set MUSE_DATA_BACKUP_SOCKET in the station's environment and restart it)"
  local code free_gb
  code="$(api GET /backup/status 10)"
  [ "$code" = 200 ] || refuse "the backup socket answered HTTP $code"
  grep -q '"state":"idle"' "$BODY" || refuse "the station is not idle: $(head -c 200 "$BODY")"
  free_gb="$(df -Pk "$(dirname "$MIRROR")" | awk 'NR==2 {print int($4/1048576)}')"
  [ "$free_gb" -ge "$MIN_FREE_GB" ] || refuse "only $free_gb GB is free beside the mirror; at least $MIN_FREE_GB is needed"
}

# One copy pass while the station runs; rsync status 24 (a file vanished while it was read) is expected then.
hot_pass() {
  local rc=0
  nice -n 10 ${IONICE[@]+"${IONICE[@]}"} rsync -a --delete "$DATA/" "$MIRROR/live/" || rc=$?
  if [ "$rc" -ne 0 ] && [ "$rc" -ne 24 ]; then fail "a hot copy pass exited with status $rc"; fi
}

# Name, size and whole-second modification time of every file, source against copy; prints a summary, fails on a difference.
compare() {
  python3 - "$DATA" "$MIRROR/live" <<'PY'
import os, sys

def walk(root):
    found = {}
    for directory, _, names in os.walk(root):
        for name in names:
            path = os.path.join(directory, name)
            try:
                status = os.lstat(path)
            except FileNotFoundError:
                continue
            found[os.path.relpath(path, root)] = (status.st_size, int(status.st_mtime))
    return found

source, copy = walk(sys.argv[1]), walk(sys.argv[2])
different = [name for name in sorted(set(source) | set(copy)) if source.get(name) != copy.get(name)]
print(f"files={len(source)} bytes={sum(size for size, _ in source.values())} different={len(different)}")
for name in different[:10]:
    print(f"  differs: {name} source={source.get(name)} copy={copy.get(name)}")
sys.exit(1 if different else 0)
PY
}

run() {
  exec 9>"$BASE/.release.lock"
  flock -n 9 || refuse 'a release or another backup holds the lock'
  ready
  mkdir -p "$MIRROR/live" "$MIRROR/access"
  STARTED=1
  printf 'INCONSISTENT %s backup running\n' "$(date '+%F %T')" > "$MIRROR/STATE"

  local started=$SECONDS pass=0 took marker="$TMP/marker"
  while :; do
    pass=$((pass + 1))
    touch "$marker"
    took=$SECONDS
    hot_pass
    took=$((SECONDS - took))
    log "hot pass $pass: ${took}s"
    if [ "$took" -le "$HOT_TARGET_SECONDS" ]; then break; fi
    if [ "$pass" -ge "$HOT_MAX_PASSES" ]; then fail "the last hot pass still took ${took}s after $pass passes; not pausing"; fi
    sleep "$HOT_GAP_SECONDS"
  done
  local hot_total=$((SECONDS - started))

  local code paused_at summary
  code="$(api POST "/backup/pause?seconds=$PAUSE_SECONDS" $((PAUSE_SECONDS + 90)))"
  [ "$code" = 200 ] || fail "the pause answered HTTP $code: $(head -c 200 "$BODY")"
  PAUSED=1
  paused_at=$SECONDS
  log "database paused: $(head -c 200 "$BODY")"

  # Inside the pause nothing writes: copy the changes since the last hot pass, check the files changed since then by
  # content (a whole-second modification time cannot tell two writes in one second apart), then compare every file.
  local final_started=$SECONDS
  rsync -a --delete --no-whole-file --inplace "$DATA/" "$MIRROR/live/" || fail "the final copy exited with status $?"
  (cd "$DATA" && find . -type f -newer "$marker" -print0) \
    | rsync -a -c --no-whole-file --inplace --from0 --files-from=- "$DATA/" "$MIRROR/live/" || fail "the checksum pass exited with status $?"
  local final_s=$((SECONDS - final_started))
  summary="$(compare)" || { echo "$summary"; fail "the copy differs from the source: $(echo "$summary" | head -3 | tr '\n' ' ')"; }
  log "compared: $summary"

  code="$(api POST /backup/resume 60)"
  PAUSED=0
  [ "$code" = 200 ] || fail "the pause had already ended when the copy was done (resume answered HTTP $code); the copy may hold changes made after it"
  local paused_s=$((SECONDS - paused_at))

  rsync -a --delete "$ACCESS/" "$MIRROR/access/" || fail "copying $ACCESS exited with status $?"
  printf 'CONSISTENT %s database paused %ss for the last pass; compared name+size+mtime; %s\n' "$(date '+%F %T')" "$paused_s" "$summary" > "$MIRROR/STATE"
  log "RESULT hot_passes=$pass hot_total_s=$hot_total final_s=$final_s pause_s=$paused_s $summary verified=1"
}

case "${1:-}" in
  run) run ;;
  check) ready; echo "data-backup: ready (service active, socket idle, enough space)" ;;
  *) echo "usage: data-backup.sh run|check" >&2; exit 2 ;;
esac
