#!/bin/bash
# Shared paths for one cloud Muse release, sourced by every server script. Requires S (full commit sha).
# Prints nothing; never reads secret files.
[ -n "${S:-}" ] || { echo "env.sh: S is not set" >&2; exit 64; }
[[ "$S" =~ ^[0-9a-f]{40}$ ]] || { echo "env.sh: S must be a full 40-character commit sha" >&2; exit 64; }
SHORT=${S:0:10}
OPERATIONS=/opt/muse/cloud/operations
OPS=$OPERATIONS/release-main-$SHORT          # this release's scripts, logs, receipts, backups
NODE_DIR=/opt/muse/cloud/runtime/node-v24.21.0
NODE=$NODE_DIR/bin/node
PNPM_DIR=/opt/muse/cloud/toolchain/pnpm-11.28.5
HOME_DIR=/var/lib/muse-cloud/home
PROFILES=$HOME_DIR/profiles
LIVE=$PROFILES/muse-cloud
NEXT=$PROFILES/muse-cloud-next
BEFORE=$PROFILES/muse-cloud.before-$SHORT
OPERATED_PLUGINS=muse-hongguo-download   # their operator updates these in the live profile, outside releases
UNIT=muse-cloud.service
DROPIN_DIR=/etc/systemd/system/muse-cloud.service.d
NEW_DROPIN_NAME=release.conf
CONFIG=/opt/muse/cloud/config/cloud.patch.yml
LOCK=/run/lock/muse-cloud-deploy.lock
WORKSPACE=/var/lib/muse-cloud/workspace
CONTROL="$WORKSPACE/转写生产/.production/control.json"
RUNNER_STATUS="$WORKSPACE/转写生产/.production/status.json"
REHEARSAL_PORT=${REHEARSAL_PORT:-19523}
# The release directory name carries the prepare date (CST); prepare writes it once, later scripts read it.
if [ -f "$OPS/release.path" ]; then RELEASE=$(cat "$OPS/release.path"); else RELEASE=; fi
if [ -n "$RELEASE" ]; then ARCHIVES=/opt/muse/cloud/plugin-archives/$(basename "$RELEASE"); else ARCHIVES=; fi
export PATH=$NODE_DIR/bin:$PNPM_DIR/bin:/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin
umask 022

say() { printf '== %s %s\n' "$(TZ=Asia/Shanghai date +%H:%M:%S)" "$*"; }
die() { printf 'STOP: %s\n' "$*" >&2; exit 1; }
sha() { sha256sum "$1" | cut -c1-64; }

# The small state backup (rollback restores it). It holds the home except what is rebuilt, downloadable or only ever added to.
# file-history (the file tools' old copies of files, only ever added to) is not in it: a rollback leaves file-history as it is.
HOME_BACKUP_EXCLUDES=(--exclude=./profiles --exclude=./attachments --exclude=./dsh-runtimes --exclude=./cache --exclude=./.npm --exclude=./file-history)
TAR=${MUSE_TAR:-tar}                       # GNU tar; a test may point this at another build
HOT_BACKUP_MAX_AGE_S=${HOT_BACKUP_MAX_AGE_S:-21600}
set_backup_paths() { HOT_TAR=$OPS/backup/home-state.hot.tar; DELTA_TAR=$OPS/backup/home-state.delta.tar; FULL_TAR=$OPS/backup/home-state.tar; }
set_backup_paths

# Hot backup: the same tar as the full one, taken while the service runs (low priority), so the stop only has to add what
# changed after it started. `hot.t0` holds the time it started: every file changed after that is in the delta, which also
# repairs any file the hot tar read half-written. tar exits 1 for "a file changed while it was read": expected here.
hot_backup() {
  local t0 rc; t0=$(date +%s)
  mkdir -p "$OPS/backup" "$OPS/logs"
  set +e
  nice -n 19 ionice -c3 "$TAR" -C "$HOME_DIR" "${HOME_BACKUP_EXCLUDES[@]}" -cf "$HOT_TAR.part" . 2> "$OPS/logs/hot-backup.err"
  rc=$?
  set -e
  if [ "$rc" != 0 ] && [ "$rc" != 1 ]; then rm -f "$HOT_TAR.part"; return "$rc"; fi
  mv -f "$HOT_TAR.part" "$HOT_TAR"; chmod 600 "$HOT_TAR"
  printf '%s\n' "$t0" > "$OPS/backup/hot.t0"; chmod 600 "$OPS/backup/hot.t0"
}
# Prints the start time of the hot backup when there is one and it is younger than HOT_BACKUP_MAX_AGE_S; else prints nothing and fails.
usable_hot_backup() {
  local t0; t0=$(cat "$OPS/backup/hot.t0" 2>/dev/null) || return 1
  [[ "$t0" =~ ^[0-9]+$ ]] && [ -f "$HOT_TAR" ] && [ $(( $(date +%s) - t0 )) -lt "$HOT_BACKUP_MAX_AGE_S" ] || return 1
  printf '%s\n' "$t0"
}
# What changed since $1 (epoch seconds, by ctime or mtime, so a renamed or copied-with-old-time file counts too).
delta_backup() {
  local rc
  set +e
  "$TAR" -C "$HOME_DIR" "${HOME_BACKUP_EXCLUDES[@]}" --newer="@$1" -cf "$DELTA_TAR" .
  rc=$?
  set -e
  [ "$rc" = 0 ] || [ "$rc" = 1 ] || return "$rc"
  chmod 600 "$DELTA_TAR"
}
# Restore the small state: the hot backup and then the delta over it, else the one full backup.
restore_home_state() {
  if [ -f "$HOT_TAR" ] && [ -f "$DELTA_TAR" ]; then
    "$TAR" -C "$HOME_DIR" -xpf "$HOT_TAR"; "$TAR" -C "$HOME_DIR" -xpf "$DELTA_TAR"; echo "restored the small state backup: hot backup, then what changed at the stop (file-history stays as it is)"
  elif [ -f "$FULL_TAR" ]; then
    "$TAR" -C "$HOME_DIR" -xpf "$FULL_TAR"; echo "restored the small state backup taken at the stop (file-history stays as it is)"
  else
    return 1
  fi
}
state_backup_present() { [ -f "$FULL_TAR" ] || { [ -f "$HOT_TAR" ] && [ -f "$DELTA_TAR" ]; }; }

# The one drop-in that sets ExecStart (the live release); exactly one must exist.
exec_dropin() {
  local found; found=$(grep -l '^ExecStart=/' "$DROPIN_DIR"/*.conf 2>/dev/null || true)
  [ "$(printf '%s\n' "$found" | grep -c .)" = 1 ] || die "expected exactly one drop-in with ExecStart in $DROPIN_DIR, found: ${found:-none}"
  printf '%s\n' "$found"
}

# Unit environment as NAME=value lines (paths and flags only; the unit holds no secret values).
unit_env() { systemctl show "$UNIT" -p Environment --value | python3 -c 'import shlex,sys; [print(x) for x in shlex.split(sys.stdin.read())]'; }
unit_env_names() { unit_env | cut -d= -f1 | sort; }

# Settings the owner chose for this host. Standing drop-ins beside the release drop-in hold them (README: Standing settings);
# releases never write them, so a rebuilt host lacks them until they are installed again.
STANDING_ENV=(MUSE_MACHINE_SSH_HOSTS=1)
# Each standing NAME=value the unit does not have, one per line; nothing when all are set.
missing_standing_env() { local env kv; env=$(unit_env); for kv in "${STANDING_ENV[@]}"; do printf '%s\n' "$env" | grep -qxF -- "$kv" || printf '%s\n' "$kv"; done; }
# The video-prep folder the unit names (MUSE_VIDEO_PREP_DIR) when its ProtectSystem=strict sandbox cannot write it:
# printed only when no ReadWritePaths entry is that folder or a parent of it; empty when the folder is writable or unset.
unwritable_prep_dir() {
  local dir rw p
  dir=$(unit_env | sed -n 's/^MUSE_VIDEO_PREP_DIR=//p' | tail -n 1)
  [ -n "$dir" ] || return 0
  [ "$(systemctl show "$UNIT" -p ProtectSystem --value)" = strict ] || return 0
  rw=$(systemctl show "$UNIT" -p ReadWritePaths --value)
  for p in $rw; do p=${p#-}; p=${p%/}; case "${dir%/}/" in "$p"/*) return 0;; esac; done
  printf '%s\n' "$dir"
}
