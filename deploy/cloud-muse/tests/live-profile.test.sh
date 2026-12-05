#!/bin/bash
# Checks server/live-profile.sh on throwaway directories. Run by hand: bash tests/live-profile.test.sh
# Linux only: the script and this test use GNU find (-printf) and GNU touch (-d '1 minute'), as on the cloud server.
# Elsewhere, macOS included, it prints SKIP and exits 0.
set -euo pipefail
if ! find --version 2>/dev/null | grep -q GNU || ! touch --version 2>/dev/null | grep -q GNU; then
  echo "SKIP: needs GNU find and GNU touch; run it on Linux (the cloud server or a Linux container)"; exit 0
fi
HERE=$(cd "$(dirname "$0")" && pwd)
ROOT=$(mktemp -d); trap 'rm -rf "$ROOT"' EXIT
OPERATIONS=$ROOT/ops; OPS=$OPERATIONS/release-main-0000000000; LIVE=$ROOT/live; NEXT=$ROOT/next
OPERATED_PLUGINS=muse-hongguo-download
die() { printf 'STOP: %s\n' "$*"; exit 1; }
source "$HERE/../server/live-profile.sh"
FAILED=0

setup() {
  rm -rf "$OPERATIONS" "$LIVE" "$NEXT"; mkdir -p "$OPS/server" "$LIVE/node_modules/.bin"
  local name
  for name in muse-hongguo-download ds-bot; do mkdir -p "$LIVE/node_modules/$name/src"; echo "$name" > "$LIVE/node_modules/$name/src/a b.js"; done
  ln -s ../elsewhere "$LIVE/node_modules/linked"; echo '{}' > "$LIVE/package.json"; echo a > "$LIVE/cordis.yml"; echo a > "$LIVE/cordis.patch.yml"
  cp -a "$LIVE" "$NEXT"; : > "$OPS/live-plugins"; touch "$OPS/server/activate.sh"
  live_print > "$OPS/live-profile.txt"
}
expect() {  # wanted: ok, or a fragment of the refusal
  local wanted=$1 name=$2 out rc
  set +e; out=$(set -e; live_unchanged 2>/dev/null); rc=$?; set -e   # -e must hold inside, as in the switch
  if [ "$wanted" = ok ] && [ "$rc" = 0 ] || { [ "$wanted" != ok ] && [ "$rc" != 0 ] && [[ "$out" == *"$wanted"* ]]; }; then echo "ok   $name"
  else echo "FAIL $name (rc=$rc): $out"; FAILED=1; fi
}

setup; expect ok "an untouched profile passes"
setup; echo b > "$LIVE/cordis.yml"; echo b > "$LIVE/cordis.patch.yml"; touch "$LIVE/package.json"; expect ok "restart files, the owner layer and times do not count"
setup; mv "$LIVE/node_modules/ds-bot" "$ROOT/aside"; mv "$ROOT/aside" "$LIVE/node_modules/ds-bot"; expect ok "a folder put back as it was does not count"
setup; echo b > "$LIVE/node_modules/ds-bot/src/a b.js"; expect "node_modules/ds-bot/src/a b.js" "an edited file is named"
setup; touch "$LIVE/node_modules/ds-bot/new.js"; expect "changed since prepare (1 entries)" "an added file stops it"
setup; rm "$LIVE/node_modules/ds-bot/src/a b.js"; expect "changed since prepare" "a removed file stops it"
setup; ln -sfn ../other "$LIVE/node_modules/linked"; expect "node_modules/linked" "a redirected link stops it"
setup; echo b > "$LIVE/package.json"; expect "package.json" "a changed package.json stops it"
setup; mkdir "$LIVE/node_modules/.muse-hongguo-82-abc"; expect "staged in the live profile" "a staged plugin stops it"
setup; mkdir "$LIVE/node_modules/.muse-hongguo-82-abc"; live_print > "$OPS/live-profile.txt"; expect "staged in the live profile" "also when it was there at prepare"
setup; mkdir -p "$OPERATIONS/x/retry"; touch "$OPERATIONS/x/activate.sh" "$OPERATIONS/x/retry/activate.sh"; touch -d '1 minute' "$OPERATIONS/x/rolled-back.ok"; expect "another operation has not finished" "a waiting retry stops it"
touch -d '1 minute' "$OPERATIONS/x/retry/abandoned.ok" "$OPERATIONS/x/rolled-back.ok"; expect ok "an abandoned retry does not"
setup; mkdir -p "$OPERATIONS/x"; touch "$OPERATIONS/x/activate.sh"; expect "$OPERATIONS/x" "a first attempt without a result stops it"
touch -d '1 minute' "$OPERATIONS/x/activated.ok"; expect ok "a finished one does not"
setup; mkdir -p "$OPERATIONS/x"; touch -d '2 days ago' "$OPERATIONS/x/activated.ok"; touch "$OPERATIONS/x/activate.sh"; expect "another operation has not finished" "an old result does not cover a newer script"
setup; for i in $(seq 4000); do : > "$LIVE/node_modules/ds-bot/new-file-with-a-rather-long-name-$i"; done; expect "changed since prepare (4000 entries)" "a large change still gives its reason"
setup; rm "$OPS/live-profile.txt"; expect "kept no record" "an older prepare stops it"
setup; rm -rf "$LIVE"; expect "cannot read the live profile" "a missing live profile stops it"
setup; echo new > "$NEXT/node_modules/muse-hongguo-download/v"; expect "--carry-live=muse-hongguo-download" "an operated plugin that differs stops it"
echo "replace muse-hongguo-download" > "$OPS/live-plugins"; expect ok "unless this release replaces it"
echo "carry muse-hongguo-download" > "$OPS/live-plugins"; expect "does not hold the live muse-hongguo-download" "a carried plugin must be identical"
rm "$NEXT/node_modules/muse-hongguo-download/v"; expect ok "and passes when it is"
exit $FAILED
