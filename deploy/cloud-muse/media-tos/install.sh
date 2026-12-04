#!/bin/bash
# Install the TOS mover and the episode retrieval service on the cloud server, as root. Run it again to update the scripts.
#   install.sh           copy raw_to_tos.py and media_restore.py, create .media-restore/, install the units, enable the timer and the path unit
#   install.sh --remove  stop and remove the timer, the path unit, their services and the scripts (manifests, index, logs and requests stay)
# It runs neither script. The old /opt/muse/raw-to-tos/raw-to-tos.py is left in place for reference.
set -euo pipefail
HERE=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
DEST=/opt/muse/raw-to-tos
W=/var/lib/muse-cloud/workspace
TOOLS=$W/tools
MR=$W/.media-restore
PY=/srv/muse-workbenches/runtime/jingliu/bin/python
UNITS=/etc/systemd/system
U="muse-raw-to-tos.service muse-raw-to-tos.timer muse-media-restore.service muse-media-restore.path"
[ "$(id -u)" = 0 ] || { echo "STOP: run as root" >&2; exit 1; }
if [ "${1:-}" = --remove ]; then
  systemctl disable --now muse-media-restore.path muse-raw-to-tos.timer 2>/dev/null || true
  for u in $U; do rm -f "$UNITS/$u"; done
  rm -f "$DEST/raw_to_tos.py" "$TOOLS/media_restore.py"
  systemctl daemon-reload
  echo "removed; manifests, the index, $MR and the logs are left as they are"
  exit 0
fi
id muse-cloud >/dev/null || { echo "STOP: no user muse-cloud" >&2; exit 1; }
[ -x "$PY" ] || { echo "STOP: Jingliu runtime $PY missing" >&2; exit 1; }
[ -f /srv/muse-workbenches/config/jingliu/service.env ] || { echo "STOP: Jingliu service.env missing" >&2; exit 1; }
for f in raw_to_tos.py media_restore.py; do "$PY" -I -c 'import ast,sys; ast.parse(open(sys.argv[1], encoding="utf-8").read())' "$HERE/$f"; done
# The workspace belongs to muse-cloud; refuse to chown or chmod through a symlink planted there.
for d in "$TOOLS" "$MR" "$MR/requests" "$MR/incoming" "$MR/done" "$MR/junk"; do [ ! -L "$d" ] || { echo "STOP: $d is a symlink" >&2; exit 1; }; done
install -d -m 0755 "$DEST"
install -m 0755 "$HERE/raw_to_tos.py" "$DEST/raw_to_tos.py"
[ -d "$TOOLS" ] || install -d -o muse-cloud -g muse-cloud -m 0755 "$TOOLS"
install -o root -g root -m 0755 "$HERE/media_restore.py" "$TOOLS/media_restore.py"
install -d -o root -g root -m 0755 "$MR"
# Bots write a request in incoming/ and rename it into requests/, which the path unit watches; junk/ takes what the service clears.
install -d -o muse-cloud -g muse-cloud -m 0770 "$MR/requests"
install -d -o muse-cloud -g muse-cloud -m 0770 "$MR/incoming"
install -d -o root -g root -m 0755 "$MR/done"
install -d -o root -g root -m 0700 "$MR/junk"
for u in $U; do install -m 0644 "$HERE/$u" "$UNITS/$u"; done
systemctl daemon-reload
systemctl enable --now muse-raw-to-tos.timer
systemctl enable --now muse-media-restore.path
echo "timer: $(systemctl is-enabled muse-raw-to-tos.timer), $(systemctl is-active muse-raw-to-tos.timer)"
echo "path: $(systemctl is-enabled muse-media-restore.path), $(systemctl is-active muse-media-restore.path)"
