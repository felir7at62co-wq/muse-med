#!/bin/bash
# Checks the cloud Bots' `muse` launcher against a stand-in release that links this checkout's built packages.
# Needs `pnpm run build:artifacts` (muse-account's lib/types). Run by hand: bash tests/muse-cli.test.sh
set -uo pipefail
HERE=$(cd "$(dirname "$0")" && pwd)
ROOT=$(cd "$HERE/../../.." && pwd)
T=$(mktemp -d)
trap 'rm -rf "$T"' EXIT
FAILED=0
check() {  # name, wanted exit code, wanted text (empty: any), got exit code, got output
  if [ "$4" = "$2" ] && { [ -z "$3" ] || printf '%s' "$5" | grep -qF -- "$3"; }; then echo "ok   $1"
  else echo "FAIL $1: wanted exit $2 with '$3', got exit $4: $5"; FAILED=1; fi
}

[ -f "$ROOT/packages/host/muse-account/lib/types/cli/bin.js" ] || { echo "FAIL: build muse-account first (pnpm run build:artifacts)"; exit 1; }
mkdir -p "$T/release" "$T/bin" "$T/home"
ln -s "$ROOT/packages" "$T/release/packages"
printf '0123456789abcdef0123456789abcdef01234567\n' > "$T/release/SOURCE_COMMIT"
printf '{"broken"' > "$T/home/session.json"

printed=$(bash "$HERE/../cli/install.sh" --print); code=$?
check 'install.sh --print fills in the release Node' 0 'NODE=/opt/muse/cloud/runtime/' "$code" "$printed"
printf '%s\n' "$printed" | sed "s|^NODE=.*|NODE=$(command -v node)|" > "$T/muse"
chmod +x "$T/muse"
bash -n "$T/muse"; check 'the launcher parses' 0 '' "$?" ''

# systemd as the launcher sees it: a release in the unit environment, or none.
printf '#!/bin/sh\nprintf "%%s\\n" "${UNIT_ENVIRONMENT:-}"\n' > "$T/bin/systemctl"
chmod +x "$T/bin/systemctl"
run() { env -i PATH="$T/bin:/usr/bin:/bin" HOME="$T/home" "$@" "$T/muse" "${ARGS[@]}" 2>&1; }

ARGS=(--version)
out=$(run MUSE_CLOUD_RELEASE="$T/release"); check 'names the release commit as its version' 0 'muse cloud 0123456789' "$?" "$out"
out=$(run UNIT_ENVIRONMENT="LANG=C MUSE_CLOUD_RELEASE=$T/release"); check 'finds the release through systemd when the variable is unset' 0 'muse cloud 0123456789' "$?" "$out"

ARGS=(usage --json)
out=$(run MUSE_CLOUD_RELEASE="$T/release" MUSE_SESSION_FILE="$T/home/session.json")
check 'refuses outside a Muse turn without reading the named sign-in file' 4 '只在 Muse 的一轮里用' "$?" "$out"
ARGS=(usage --json --session "$T/home/session.json")
out=$(run MUSE_CLOUD_RELEASE="$T/release" MUSE_CLI_TURN_ONLY=0)
check 'a caller cannot turn the switch off' 4 '只在 Muse 的一轮里用' "$?" "$out"
out=$(run UNIT_ENVIRONMENT='LANG=C')
check 'stops when no release is named anywhere' 3 '"code":"unavailable"' "$?" "$out"
out=$(run MUSE_CLOUD_RELEASE="$T/missing")
check 'stops when the named release has no command' 3 '"code":"unavailable"' "$?" "$out"
exit $FAILED
