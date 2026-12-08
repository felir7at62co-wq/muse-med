#!/bin/bash
# The small state backup of a release: a hot backup during prepare, only what changed at the stop, and the restore on rollback.
# Needs GNU tar (MUSE_TAR=gtar on a Mac) and ionice (a stand-in is put on PATH here). Run: bash tests/state-backup.test.sh
set -euo pipefail
HERE=$(cd "$(dirname "$0")" && pwd)
TAR_BIN=${MUSE_TAR:-tar}
if ! "$TAR_BIN" --version 2>/dev/null | grep -q GNU; then
  if command -v gtar >/dev/null 2>&1; then TAR_BIN=gtar; else echo "SKIP: no GNU tar (set MUSE_TAR)"; exit 0; fi
fi
T=$(mktemp -d); trap 'rm -rf "$T"' EXIT
mkdir -p "$T/bin"; printf '#!/bin/sh\nshift 1\nexec "$@"\n' > "$T/bin/ionice"; chmod +x "$T/bin/ionice"
export PATH="$T/bin:$PATH"
export S=aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa MUSE_TAR=$TAR_BIN
ORIG_PATH=$PATH
# shellcheck disable=SC1091
source "$HERE/../server/env.sh"
PATH="$T/bin:$ORIG_PATH"   # env.sh sets the server's PATH
OPS=$T/ops; HOME_DIR=$T/home; set_backup_paths
mkdir -p "$OPS/backup" "$OPS/logs" "$HOME_DIR/sessions/a" "$HOME_DIR/profiles/x" "$HOME_DIR/file-history/f" "$HOME_DIR/attachments"
echo one > "$HOME_DIR/state.json"; echo s > "$HOME_DIR/sessions/a/old.txt"; echo p > "$HOME_DIR/profiles/x/p"; echo h > "$HOME_DIR/file-history/f/1.bak"; echo z > "$HOME_DIR/attachments/z"

fail() { echo "FAIL: $*"; exit 1; }
has() { "$TAR_BIN" -tf "$1" | grep -q -- "$2"; }

state_backup_present && fail "present before any backup"
usable_hot_backup >/dev/null && fail "usable before any hot backup"

hot_backup
has "$HOT_TAR" 'state.json' || fail "hot backup lacks state.json"
has "$HOT_TAR" 'sessions/a/old.txt' || fail "hot backup lacks the session file"
has "$HOT_TAR" 'profiles/x' && fail "hot backup holds profiles"
has "$HOT_TAR" 'file-history' && fail "hot backup holds file-history"
has "$HOT_TAR" 'attachments' && fail "hot backup holds attachments"
T0=$(usable_hot_backup) || fail "the fresh hot backup is not usable"
[[ "$T0" =~ ^[0-9]+$ ]] || fail "hot.t0 is not a number: $T0"
state_backup_present && fail "present with only a hot backup (no delta yet)"

sleep 2
echo two > "$HOME_DIR/state.json"; echo n > "$HOME_DIR/new.txt"; rm "$HOME_DIR/sessions/a/old.txt"; echo h2 > "$HOME_DIR/file-history/f/2.bak"
delta_backup "$T0"
has "$DELTA_TAR" 'state.json' || fail "delta lacks the changed file"
has "$DELTA_TAR" 'new.txt' || fail "delta lacks the new file"
has "$DELTA_TAR" 'file-history' && fail "delta holds file-history"
"$TAR_BIN" -tf "$DELTA_TAR" | grep -q 'sessions/a/old.txt' && fail "delta holds a file that did not change"
state_backup_present || fail "hot + delta is not counted as a state backup"
[ "$(stat -c %a "$HOT_TAR" 2>/dev/null || stat -f %Lp "$HOT_TAR")" = 600 ] || fail "hot backup is not root-only (600)"

# rollback: the live home lost its files; restore puts the hot state back and the delta over it; file-history is left alone
rm -rf "$HOME_DIR/state.json" "$HOME_DIR/new.txt" "$HOME_DIR/sessions"
restore_home_state | grep -q 'file-history stays' || fail "restore did not say file-history stays"
[ "$(cat "$HOME_DIR/state.json")" = two ] || fail "the delta did not win over the hot copy"
[ -f "$HOME_DIR/new.txt" ] || fail "the new file is not back"
[ -f "$HOME_DIR/sessions/a/old.txt" ] || fail "a file deleted after the hot backup is not back (the hot copy holds it)"
[ -f "$HOME_DIR/file-history/f/2.bak" ] || fail "restore touched file-history"

# no usable hot backup: too old, or none -> the caller takes the full one
echo $(( $(date +%s) - 90000 )) > "$OPS/backup/hot.t0"
usable_hot_backup >/dev/null && fail "a day-old hot backup is still usable"
rm -f "$OPS/backup/hot.t0"
usable_hot_backup >/dev/null && fail "usable without hot.t0"

# the full backup path restores too
rm -f "$HOT_TAR" "$DELTA_TAR"
"$TAR_BIN" -C "$HOME_DIR" "${HOME_BACKUP_EXCLUDES[@]}" -cf "$FULL_TAR" .
state_backup_present || fail "the full backup is not counted"
rm -rf "$HOME_DIR/state.json"
restore_home_state >/dev/null || fail "restore from the full backup failed"
[ "$(cat "$HOME_DIR/state.json")" = two ] || fail "full restore wrong"
rm -f "$FULL_TAR"
restore_home_state >/dev/null 2>&1 && fail "restore succeeded with no backup"
echo "PASS: state backup (hot, delta, restore)"
