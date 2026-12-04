#!/bin/bash
# Install the cloud Bots' `muse` command on the server, as root. Run it again after the release Node in server/env.sh changes.
#   install.sh           write /usr/local/bin/muse: the launcher beside this file with server/env.sh's Node filled in
#   install.sh --print   print that launcher instead, without root
#   install.sh --remove  remove /usr/local/bin/muse
# It restarts nothing and reads no sign-in or secret file.
set -euo pipefail
HERE=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
DEST=/usr/local/bin/muse
die() { printf 'STOP: %s\n' "$*" >&2; exit 1; }

# The release Node as server/env.sh names it; env.sh needs a commit, and any well-formed one gives the same Node.
node_path() { S=0000000000000000000000000000000000000000 bash -c 'source "$1"; printf %s "$NODE"' _ "$HERE/../server/env.sh"; }
launcher() {
  local node out
  node=$(node_path)
  [[ "$node" == /* ]] || die "server/env.sh names no absolute Node path"
  out=$(sed "s|^NODE=@NODE@\$|NODE=$node|" "$HERE/muse")
  printf '%s\n' "$out" | grep -qx "NODE=$node" || die "the launcher has no NODE=@NODE@ line"
  printf '%s\n' "$out"
}

case ${1:-} in
  --print) launcher; exit 0 ;;
  --remove) [ "$(id -u)" = 0 ] || die "run as root"; rm -f "$DEST"; echo "removed $DEST"; exit 0 ;;
  '') ;;
  *) echo "usage: install.sh [--print|--remove]" >&2; exit 64 ;;
esac
[ "$(id -u)" = 0 ] || die "run as root"
node=$(node_path)
[ -x "$node" ] || die "the release Node $node is missing"
tmp=$(mktemp "$DEST.XXXXXX")
trap 'rm -f "$tmp"' EXIT
launcher > "$tmp"
bash -n "$tmp"
chmod 0755 "$tmp"
mv -f "$tmp" "$DEST"
trap - EXIT
echo "installed $DEST (Node $node)"
