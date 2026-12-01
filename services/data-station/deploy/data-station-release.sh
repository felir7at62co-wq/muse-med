#!/usr/bin/env bash
# Data station release (console mode since 2026-11-30). Runs on the release machine (macOS: it uses shasum); every
# server step goes through an SSH master connection to the server as root that the operator opened beforehand:
#   ssh -M -S ~/.ssh/muse-server-control -fN root@<server>
# MUSE_SERVER (default root@118.196.56.250) and MUSE_SSH_MASTER (default ~/.ssh/muse-server-control) override the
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
HOST="${MUSE_SERVER:-root@118.196.56.250}"
MASTER="${MUSE_SSH_MASTER:-$HOME/.ssh/muse-server-control}"
SSH=(ssh -n -S "$MASTER" -o ControlMaster=no -o BatchMode=yes -o ProxyCommand=/usr/bin/false "$HOST")
SSHIN=(ssh -S "$MASTER" -o ControlMaster=no -o BatchMode=yes -o ProxyCommand=/usr/bin/false "$HOST")
BASE=/srv/muse-data-web
STAGE=/root/stage-data-station
PACKWT="${DATA_STATION_PACK_WORKTREE:-$R/.claude/worktrees/data-station-pack}"
remote(){ "${SSHIN[@]}" "bash -s"; }
master(){ ssh -S "$MASTER" -O check "$HOST" >/dev/null 2>&1 || { echo "the SSH master connection ($MASTER) is not running; open it first (see deploy/README.md)" >&2; exit 3; }; }
short(){ git -C "$R" rev-parse --short=10 "$1"; }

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

stage(){
 master; local name; name="$(short "$1")"
 local dir; dir="$(latest_pack)"; test -n "$dir" || { echo "no pack; run pack first" >&2; exit 2; }
 local tarball manifest; tarball="$(ls "$dir"/muse-data-web-*.tar.gz | head -1)"; manifest="$dir/manifest.json"
 grep -q "$(git -C "$R" rev-parse "$1")" "$manifest" || { echo "the pack is not of $1" >&2; exit 2; }
 local sum; sum="$(shasum -a 256 "$tarball" | cut -d' ' -f1)"
 "${SSHIN[@]}" "cat > $BASE/releases/console-$name.tar.gz" < "$tarball"
 { echo "set -euo pipefail"
   echo "echo '$sum  $BASE/releases/console-$name.tar.gz' | sha256sum -c -"
   echo "d=$BASE/app-new-$name; if [ -e \$d ]; then echo staged-exists; else mkdir \$d.tmp; tar --no-same-owner --no-same-permissions --strip-components=1 -xzf $BASE/releases/console-$name.tar.gz -C \$d.tmp; chown -R root:root \$d.tmp; chmod -R u=rwX,go=rX \$d.tmp; mv \$d.tmp \$d; echo staged; fi"
   echo "test -f \$d/dist-server/main.js && $BASE/runtime/node --check \$d/dist-server/main.js && echo syntax-ok"
   echo "mkdir -p $STAGE"
   # Console mode and the Douyin search settings, in a file of our own; server.env is not touched.
   echo "cat > $STAGE/console-mode.env <<'EOF'"
   echo "MUSE_DATA_AUTHENTICATION=console"
   echo "MUSE_DATA_CONSOLE_SOCKET=/run/muse-data/station.sock"
   echo "MUSE_DATA_DOUYIN_SEARCH_CACHE_HOURS=24"
   echo "MUSE_DATA_DOUYIN_SEARCH_PAUSE_MINUTES=360"
   echo "EOF"
   echo "cat > $STAGE/muse-data-web.service <<'EOF'"; git -C "$R" show "$1:services/data-station/deploy/muse-data-web.service"; echo "EOF"
   echo "cat > $STAGE/console-mode.conf <<'EOF'"
   git -C "$R" show "$1:services/data-station/deploy/console-mode.conf.example" | grep -v '^#'
   echo "EOF"
   echo "cat > $STAGE/muse-data.tmpfiles.conf <<'EOF'"; git -C "$R" show "$1:services/data-station/deploy/muse-data.tmpfiles.conf.example"; echo "EOF"
   echo "systemd-analyze verify $STAGE/muse-data-web.service 2>&1 | grep -v 'Unknown key' | tail -3 || true"
   echo "cp -n /etc/systemd/system/muse-data-web.service $STAGE/muse-data-web.service.previous; echo previous-unit-kept"
 } | remote
}

switch(){
 master; local name; name="$(short "$1")"
 cat <<EOS | remote
set -euo pipefail
test -d $BASE/app-new-$name
ts=\$(date -u +%Y%m%dT%H%M%SZ); echo "\$ts" > $STAGE/switched-at
systemctl stop muse-data-web
for i in \$(seq 1 70); do systemctl is-active -q muse-data-web || break; sleep 1; done
systemctl is-active -q muse-data-web && { echo still-running; exit 1; }
pgrep -f "$BASE/app/dist-server/main.js" >/dev/null && { echo process-left; exit 1; }
# Swap the code; the state directory moves with a rename on the same disk, nothing is copied.
mv $BASE/app $BASE/app-old-live-\$ts
mv $BASE/app-new-$name $BASE/app
mv $BASE/app-old-live-\$ts/.data $BASE/app/.data
echo "$BASE/app-old-live-\$ts" > $STAGE/previous-app
install -o root -g muse-data-web -m 0640 $STAGE/console-mode.env $BASE/access/console-mode.env
install -m 0644 $STAGE/muse-data-web.service /etc/systemd/system/muse-data-web.service
install -d -m 0755 /etc/systemd/system/muse-data-web.service.d
install -m 0644 $STAGE/console-mode.conf /etc/systemd/system/muse-data-web.service.d/console-mode.conf
install -m 0644 $STAGE/muse-data.tmpfiles.conf /etc/tmpfiles.d/muse-data.conf
systemd-tmpfiles --create /etc/tmpfiles.d/muse-data.conf
systemctl daemon-reload
systemctl start muse-data-web
for i in \$(seq 1 120); do code=\$(curl -s -o /dev/null -w '%{http_code}' http://127.0.0.1:19617/api/health || true); [ "\$code" = 200 ] && break; sleep 1; done
echo "active=\$(systemctl is-active muse-data-web) health=\$code"
EOS
}

rollback(){
 master
 cat <<'EOS' | sed "s#@BASE@#$BASE#g;s#@STAGE@#$STAGE#g" | remote
set -euo pipefail
prev=$(cat @STAGE@/previous-app); test -d "$prev"
ts=$(date -u +%Y%m%dT%H%M%SZ)
systemctl stop muse-data-web
for i in $(seq 1 70); do systemctl is-active -q muse-data-web || break; sleep 1; done
mv @BASE@/app @BASE@/app-failed-$ts
mv "$prev" @BASE@/app
mv @BASE@/app-failed-$ts/.data @BASE@/app/.data
rm -f /etc/systemd/system/muse-data-web.service.d/console-mode.conf
install -m 0644 @STAGE@/muse-data-web.service.previous /etc/systemd/system/muse-data-web.service
systemctl daemon-reload
systemctl start muse-data-web
for i in $(seq 1 120); do code=$(curl -s -o /dev/null -w '%{http_code}' http://127.0.0.1:19617/api/health || true); [ "$code" = 200 ] && break; sleep 1; done
echo "rolled back active=$(systemctl is-active muse-data-web) health=$code"
EOS
}

stage_code(){
 master; local name; name="$(short "$1")"
 local dir; dir="$(latest_pack)"; test -n "$dir" || { echo "no pack; run pack first" >&2; exit 2; }
 local tarball manifest; tarball="$(ls "$dir"/muse-data-web-*.tar.gz | head -1)"; manifest="$dir/manifest.json"
 grep -q "$(git -C "$R" rev-parse "$1")" "$manifest" || { echo "the pack is not of $1" >&2; exit 2; }
 local sum; sum="$(shasum -a 256 "$tarball" | cut -d' ' -f1)"
 "${SSHIN[@]}" "cat > $BASE/releases/console-$name.tar.gz" < "$tarball"
 { echo "set -euo pipefail"
   echo "echo '$sum  $BASE/releases/console-$name.tar.gz' | sha256sum -c -"
   echo "d=$BASE/app-new-$name; if [ -e \$d ]; then echo staged-exists; else mkdir \$d.tmp; tar --no-same-owner --no-same-permissions --strip-components=1 -xzf $BASE/releases/console-$name.tar.gz -C \$d.tmp; chown -R root:root \$d.tmp; chmod -R u=rwX,go=rX \$d.tmp; mv \$d.tmp \$d; echo staged; fi"
   echo "test -f \$d/dist-server/main.js && $BASE/runtime/node --check \$d/dist-server/main.js && echo syntax-ok"
 } | remote
}

switch_code(){
 master; local name; name="$(short "$1")"
 cat <<EOS | remote
set -euo pipefail
test -d $BASE/app-new-$name
mkdir -p $STAGE
ts=\$(date -u +%Y%m%dT%H%M%SZ)
systemctl stop muse-data-web
for i in \$(seq 1 70); do systemctl is-active -q muse-data-web || break; sleep 1; done
systemctl is-active -q muse-data-web && { echo still-running; exit 1; }
pgrep -f "$BASE/app/dist-server/main.js" >/dev/null && { echo process-left; exit 1; }
mv $BASE/app $BASE/app-old-live-\$ts
mv $BASE/app-new-$name $BASE/app
mv $BASE/app-old-live-\$ts/.data $BASE/app/.data
echo "$BASE/app-old-live-\$ts" > $STAGE/previous-app-code
systemctl start muse-data-web
for i in \$(seq 1 120); do code=\$(curl -s -o /dev/null -w '%{http_code}' http://127.0.0.1:19617/api/health || true); [ "\$code" = 200 ] && break; sleep 1; done
echo "active=\$(systemctl is-active muse-data-web) health=\$code"
EOS
}

rollback_code(){
 master
 cat <<'EOS' | sed "s#@BASE@#$BASE#g;s#@STAGE@#$STAGE#g" | remote
set -euo pipefail
prev=$(cat @STAGE@/previous-app-code); test -d "$prev"
ts=$(date -u +%Y%m%dT%H%M%SZ)
systemctl stop muse-data-web
for i in $(seq 1 70); do systemctl is-active -q muse-data-web || break; sleep 1; done
systemctl is-active -q muse-data-web && { echo still-running; exit 1; }
mv @BASE@/app @BASE@/app-failed-$ts
mv "$prev" @BASE@/app
mv @BASE@/app-failed-$ts/.data @BASE@/app/.data
rm -f @STAGE@/previous-app-code
systemctl start muse-data-web
for i in $(seq 1 120); do code=$(curl -s -o /dev/null -w '%{http_code}' http://127.0.0.1:19617/api/health || true); [ "$code" = 200 ] && break; sleep 1; done
echo "code rolled back active=$(systemctl is-active muse-data-web) health=$code"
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
