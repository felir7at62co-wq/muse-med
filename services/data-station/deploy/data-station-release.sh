#!/usr/bin/env bash
# Data station release (console mode since 2026-11-30). Runs on the release machine (macOS: it uses shasum); every
# server step goes through an SSH master connection to the server as root that the operator opened beforehand:
#   ssh -M -S ~/.ssh/muse-server-control -fN root@<server>
# MUSE_SERVER_HOST (the server address, or a line MUSE_SERVER_HOST=<address> in ~/.config/muse/server.env; no default), MUSE_SERVER (the whole
# ssh destination instead of root@$MUSE_SERVER_HOST) and MUSE_SSH_MASTER (default ~/.ssh/muse-server-control) set the
# target and the socket. See services/data-station/deploy/README.md (用脚本发版).
#   data-station-release.sh pack <commit>     build and pack services/data-station at <commit> in a clean worktree (Mac only)
#   data-station-release.sh stage <commit>    upload the pack, unpack it beside the live app, stage the env file and unit
#                                             files; nothing live changes
#   data-station-release.sh switch <commit>   stop, swap the code (the state directory is moved, never copied), install the
#                                             unit and drop-in, start, wait for health
#   data-station-release.sh rollback          stop, put the previous code and unit back, move the state back, start
#   data-station-release.sh check             service state, health, socket, the three listeners
# Code-only releases (the unit, drop-in, env files and tmpfiles stay as they are live):
#   data-station-release.sh stage-code <commit>   upload and unpack the pack beside the live app; nothing live changes
#   data-station-release.sh switch-code <commit>  stop, swap the code (the state directory is moved), start, wait for health
#   data-station-release.sh rollback-code         stop, put the code from before the last switch-code back, start
# Never opens, copies or prints /srv/muse-data-web/access/server.env or any other secret or database file. Console mode is
# set in a separate env file of its own (console-mode.env), read after server.env through the drop-in, so the old file
# stays as it is and rollback only removes the drop-in.
# The database schema change from the live code to main is additive (one new table, douyin_search_cache), so the old code
# runs on the same state after a rollback; no state copy is made.
set -euo pipefail
HERE="$(cd "$(dirname "$0")" && pwd)"
R="$(git -C "$HERE" rev-parse --show-toplevel)"
. "$R/deploy/common/server-host.sh"
HOST="$(muse_server_destination "${MUSE_SERVER:-}")" || exit 2
MASTER="${MUSE_SSH_MASTER:-$HOME/.ssh/muse-server-control}"
SSH=(ssh -n -S "$MASTER" -o ControlMaster=no -o BatchMode=yes -o ProxyCommand=/usr/bin/false "$HOST")
SSHIN=(ssh -S "$MASTER" -o ControlMaster=no -o BatchMode=yes -o ProxyCommand=/usr/bin/false "$HOST")
BASE=/srv/muse-data-web
STAGE=/root/stage-data-station
PACKWT="${DATA_STATION_PACK_WORKTREE:-$R/.claude/worktrees/data-station-pack}"
remote(){ "${SSHIN[@]}" "bash -s"; }
master(){ ssh -S "$MASTER" -O check "$HOST" >/dev/null 2>&1 || { echo "the SSH master connection ($MASTER) is not running; open it first (see deploy/README.md)" >&2; exit 3; }; }
short(){ git -C "$R" rev-parse --short=10 "$1"; }

# Serialize the remote unpack, directory checks, swaps, and final health checks.
release_remote(){
 {
  printf 'set -euo pipefail\nBASE=%q\nSTAGE=%q\nRELEASE_NAME=%q\nRELEASE_SUM=%q\n' "$BASE" "$STAGE" "${1:-}" "${2:-}"
  cat <<'EOS'
exec 9>"$BASE/.release.lock"
flock -n 9 || { echo 'release-lock-unavailable' >&2; exit 1; }

real_directory(){ [ -d "$1" ] && [ ! -L "$1" ]; }
missing_path(){ [ ! -e "$1" ] && [ ! -L "$1" ]; }

require_release_files(){
 local file
 for file in "$@"; do
  if [ ! -f "$file" ] || [ ! -r "$file" ] || [ ! -s "$file" ]; then
   printf 'release-file-unavailable path=%s\n' "$file" >&2
   return 1
  fi
 done
}

check_server_entry(){
 local entry="$1/dist-server/main.js"
 require_release_files "$entry"
 "$BASE/runtime/node" --check "$entry"
}

check_swap(){
 local incoming=$1 retired=$2 device directory
 if ! real_directory "$BASE/app" || ! real_directory "$BASE/app/.data" || ! real_directory "$incoming" ||
    ! missing_path "$incoming/.data" || ! missing_path "$retired"; then
  printf 'swap-preflight-failed app=%s incoming=%s retired=%s\n' "$BASE/app" "$incoming" "$retired" >&2
  return 1
 fi
 device=$(stat -c '%d' -- "$BASE")
 for directory in "$BASE/app" "$BASE/app/.data" "$incoming"; do
  if [ "$(stat -c '%d' -- "$directory")" != "$device" ]; then
   printf 'swap-filesystem-mismatch path=%s\n' "$directory" >&2
   return 1
  fi
 done
 check_server_entry "$incoming"
}

stop_service(){
 local i state result
 systemctl stop muse-data-web
 for i in $(seq 1 70); do
  state=$(systemctl show -p ActiveState --value muse-data-web)
  case "$state" in inactive|failed) break;; esac
  sleep 1
 done
 case "$state" in inactive|failed) ;; *) printf 'still-running active=%s\n' "$state" >&2; return 1;; esac
 if pgrep -f -- "$BASE/app/dist-server/main[.]js" >/dev/null; then
  echo 'process-left' >&2
  return 1
 else
  result=$?
 fi
 if [ "$result" -ne 1 ]; then
  printf 'process-check-failed status=%s\n' "$result" >&2
  return 1
 fi
}

restore_app(){
 local incoming=$1 retired=$2
 if ! missing_path "$BASE/app"; then
  mv -T -- "$BASE/app" "$incoming" || return 1
 fi
 if real_directory "$incoming/.data"; then
  mv -T -- "$incoming/.data" "$retired/.data" || return 1
 fi
 real_directory "$retired/.data" && mv -T -- "$retired" "$BASE/app"
}

recover_swap(){
 local result=$1 incoming=$2 retired=$3 directory
 if missing_path "$retired" || restore_app "$incoming" "$retired"; then
  printf 'swap-failed app=%s service-stopped\n' "$BASE/app" >&2
 else
  printf 'swap-recovery-failed app=%s incoming=%s retired=%s service-stopped\n' "$BASE/app" "$incoming" "$retired" >&2
  for directory in "$BASE/app" "$incoming" "$retired"; do
   if real_directory "$directory/.data"; then printf 'state-directory=%s\n' "$directory/.data" >&2; fi
  done
 fi
 exit "$result"
}

# Publish the replacement app only after it contains the live state.
swap_app() (
 local incoming=$1 retired=$2
 trap 'recover_swap "$?" "$incoming" "$retired"' EXIT
 trap 'exit 1' HUP INT TERM
 mv -T -- "$BASE/app" "$retired"
 mv -T -- "$retired/.data" "$incoming/.data"
 mv -T -- "$incoming" "$BASE/app"
 trap - EXIT HUP INT TERM
)

wait_healthy(){
 local prefix=${1:-} i active=unknown code=000
 for i in $(seq 1 120); do
  if ! code=$(curl -s --max-time 2 -o /dev/null -w '%{http_code}' http://127.0.0.1:19617/api/health); then code=000; fi
  if ! active=$(systemctl show -p ActiveState --value muse-data-web); then active=unknown; fi
  if [ "$active" = active ] && [ "$code" = 200 ]; then break; fi
  sleep 1
 done
 printf '%sactive=%s health=%s\n' "$prefix" "$active" "$code"
 [ "$active" = active ] && [ "$code" = 200 ]
}
EOS
  cat
 } | remote
}

pack(){
 local sha; sha="$(git -C "$R" rev-parse "$1")"
 [ -d "$PACKWT" ] || git -C "$R" worktree add --detach "$PACKWT" "$sha" >/dev/null
 git -C "$PACKWT" checkout --detach -q "$sha"
 [ -z "$(git -C "$PACKWT" status --porcelain)" ] || { echo "pack worktree is not clean" >&2; exit 2; }
 # The data station is a pnpm project of its own (its own lockfile), built in its own directory.
 (cd "$PACKWT/services/data-station" && pnpm install --frozen-lockfile --ignore-scripts >/dev/null && pnpm run build >/dev/null)
 test -f "$PACKWT/services/data-station/dist-server/main.js" || { echo "the server build is missing" >&2; exit 2; }
 # The packer builds the /data/ client itself and refuses a dirty checkout or a missing server build.
 (cd "$PACKWT/services/data-station" && node scripts/prepare-cloud-release.mjs)
 ls -t "$PACKWT/services/data-station/artifacts" | head -3
}

latest_pack(){ ls -td "$PACKWT/services/data-station/artifacts"/cloud-release-* | head -1; }

stage_release(){
 master
 local revision=$1 mode=$2 name dir tarball sum
 name="$(short "$revision")"
 dir="$(latest_pack)"; test -n "$dir" || { echo "no pack; run pack first" >&2; exit 2; }
 tarball="$(ls "$dir"/muse-data-web-*.tar.gz | head -1)"
 grep -q "$(git -C "$R" rev-parse "$revision")" "$dir/manifest.json" || { echo "the pack is not of $revision" >&2; exit 2; }
 sum="$(shasum -a 256 "$tarball" | cut -d' ' -f1)"
 "${SSHIN[@]}" "cat > $BASE/releases/console-$name.tar.gz" < "$tarball"
 {
  cat <<'EOS'
archive="$BASE/releases/console-$RELEASE_NAME.tar.gz"
incoming="$BASE/app-new-$RELEASE_NAME"
printf '%s  %s\n' "$RELEASE_SUM" "$archive" | sha256sum -c -
(
 scratch=$(mktemp -d "$BASE/.app-stage-$RELEASE_NAME.XXXXXXXX")
 trap 'rm -rf -- "$scratch"' EXIT
 tar --no-same-owner --no-same-permissions --strip-components=1 -xzf "$archive" -C "$scratch"
 check_server_entry "$scratch"
 echo syntax-ok
 if missing_path "$incoming"; then
  chown -R root:root "$scratch"
  chmod -R u=rwX,go=rX "$scratch"
  mv -T -- "$scratch" "$incoming"
  echo staged
 elif real_directory "$incoming" && diff -qr --no-dereference -- "$scratch" "$incoming" >/dev/null; then
  echo staged-exists
 else
  printf 'staged-app-mismatch path=%s\n' "$incoming" >&2
  exit 1
 fi
)
EOS
  if [ "$mode" = full ]; then
   echo "mkdir -p $STAGE"
   # Console mode and the Douyin search settings, in a file of our own; server.env is not touched.
   echo "cat > $STAGE/console-mode.env <<'EOF'"
   echo "MUSE_DATA_AUTHENTICATION=console"
   echo "MUSE_DATA_CONSOLE_SOCKET=/run/muse-data/station.sock"
   echo "MUSE_DATA_DOUYIN_SEARCH_CACHE_HOURS=24"
   echo "MUSE_DATA_DOUYIN_SEARCH_PAUSE_MINUTES=360"
   echo "EOF"
   echo "cat > $STAGE/muse-data-web.service <<'EOF'"; git -C "$R" show "$revision:services/data-station/deploy/muse-data-web.service"; echo "EOF"
   echo "cat > $STAGE/console-mode.conf <<'EOF'"
   git -C "$R" show "$revision:services/data-station/deploy/console-mode.conf.example" | grep -v '^#'
   echo "EOF"
   echo "cat > $STAGE/muse-data.tmpfiles.conf <<'EOF'"; git -C "$R" show "$revision:services/data-station/deploy/muse-data.tmpfiles.conf.example"; echo "EOF"
   echo "systemd-analyze verify $STAGE/muse-data-web.service 2>&1 | grep -v 'Unknown key' | tail -3 || true"
   echo "cp -n /etc/systemd/system/muse-data-web.service $STAGE/muse-data-web.service.previous; echo previous-unit-kept"
  fi
 } | release_remote "$name" "$sum"
}

stage(){ stage_release "$1" full; }
stage_code(){ stage_release "$1" code; }

switch(){
 master; local name; name="$(short "$1")"
 cat <<'EOS' | release_remote "$name"
ts=$(date -u +%Y%m%dT%H%M%SZ)
incoming="$BASE/app-new-$RELEASE_NAME"
retired="$BASE/app-old-live-$ts"
require_release_files "$STAGE/console-mode.env" "$STAGE/muse-data-web.service" "$STAGE/console-mode.conf" "$STAGE/muse-data.tmpfiles.conf"
check_swap "$incoming" "$retired"
stop_service
swap_app "$incoming" "$retired"
printf '%s\n' "$retired" > "$STAGE/previous-app"
printf '%s\n' "$ts" > "$STAGE/switched-at"
install -o root -g muse-data-web -m 0640 "$STAGE/console-mode.env" "$BASE/access/console-mode.env"
install -m 0644 "$STAGE/muse-data-web.service" /etc/systemd/system/muse-data-web.service
install -d -m 0755 /etc/systemd/system/muse-data-web.service.d
install -m 0644 "$STAGE/console-mode.conf" /etc/systemd/system/muse-data-web.service.d/console-mode.conf
install -m 0644 "$STAGE/muse-data.tmpfiles.conf" /etc/tmpfiles.d/muse-data.conf
systemd-tmpfiles --create /etc/tmpfiles.d/muse-data.conf
systemctl daemon-reload
systemctl start muse-data-web
wait_healthy
EOS
}

rollback(){
 master
 cat <<'EOS' | release_remote
require_release_files "$STAGE/previous-app" "$STAGE/muse-data-web.service.previous"
incoming=$(cat "$STAGE/previous-app")
retired="$BASE/app-failed-$(date -u +%Y%m%dT%H%M%SZ)"
check_swap "$incoming" "$retired"
stop_service
swap_app "$incoming" "$retired"
rm -f /etc/systemd/system/muse-data-web.service.d/console-mode.conf
install -m 0644 "$STAGE/muse-data-web.service.previous" /etc/systemd/system/muse-data-web.service
systemctl daemon-reload
systemctl start muse-data-web
wait_healthy 'rolled back '
EOS
}

switch_code(){
 master; local name; name="$(short "$1")"
 cat <<'EOS' | release_remote "$name"
incoming="$BASE/app-new-$RELEASE_NAME"
retired="$BASE/app-old-live-$(date -u +%Y%m%dT%H%M%SZ)"
check_swap "$incoming" "$retired"
mkdir -p "$STAGE"
stop_service
swap_app "$incoming" "$retired"
printf '%s\n' "$retired" > "$STAGE/previous-app-code"
systemctl start muse-data-web
wait_healthy
EOS
}

rollback_code(){
 master
 cat <<'EOS' | release_remote
require_release_files "$STAGE/previous-app-code"
incoming=$(cat "$STAGE/previous-app-code")
retired="$BASE/app-failed-$(date -u +%Y%m%dT%H%M%SZ)"
check_swap "$incoming" "$retired"
stop_service
swap_app "$incoming" "$retired"
rm -f "$STAGE/previous-app-code"
systemctl start muse-data-web
wait_healthy 'code rolled back '
EOS
}

check(){
 master
 cat <<'EOS' | remote
echo "active=$(systemctl is-active muse-data-web) restarts=$(systemctl show -p NRestarts --value muse-data-web) memory=$(systemctl show -p MemoryCurrent --value muse-data-web)"
curl -s http://127.0.0.1:19617/api/health | head -c 300; echo
ls -l /run/muse-data/ 2>/dev/null
for p in / /api/boards?platform=hongguo /api/service/health /api/muse-client/data/boards?platform=hongguo; do echo "tcp $p $(curl -s -o /dev/null -w '%{http_code}' "http://127.0.0.1:19617$p")"; done
[ -S /run/muse-data/station.sock ] && echo "socket /api/boards $(curl -s -o /dev/null -w '%{http_code}' --unix-socket /run/muse-data/station.sock -H 'X-Muse-Console-Account: release-check' -H 'X-Muse-Console-Role: member' 'http://console/api/boards?platform=hongguo')"
journalctl -u muse-data-web --since '-10 min' --no-pager -o cat | grep -ciE 'error|fatal' || true
EOS
}

case "${1:-}" in
 pack) pack "$2";; stage) stage "$2";; switch) switch "$2";; rollback) rollback;; check) check;;
 stage-code) stage_code "$2";; switch-code) switch_code "$2";; rollback-code) rollback_code;;
 *) echo "usage: $0 pack|stage|switch|stage-code|switch-code <commit> | rollback | rollback-code | check" >&2; exit 2;;
esac
