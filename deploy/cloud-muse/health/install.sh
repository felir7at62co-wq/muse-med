#!/bin/bash
# Install the minute check of the central cloud Muse on the server, as root. Run it again to update the script.
#   install.sh           copy the script, the unit and the timer, enable the timer, and enable muse-cloud at boot
#   install.sh --remove  stop and remove the timer and the script (the alert log and the state stay)
# It restarts nothing and touches no deploy file; `muse-cloud.service` itself is only enabled for boot.
set -euo pipefail
HERE=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
DEST=/opt/muse/cloud/health
UNITS=/etc/systemd/system
[ "$(id -u)" = 0 ] || { echo "STOP: run as root" >&2; exit 1; }
if [ "${1:-}" = --remove ]; then
  systemctl disable --now muse-cloud-health.timer 2>/dev/null || true
  rm -f "$UNITS/muse-cloud-health.timer" "$UNITS/muse-cloud-health.service" "$DEST/health.py"
  systemctl daemon-reload
  echo "removed; muse-cloud boot setting left as it is"
  exit 0
fi
python3 -c 'import ast,sys; ast.parse(open(sys.argv[1]).read())' "$HERE/health.py"
install -d -m 0755 "$DEST"
install -m 0755 "$HERE/health.py" "$DEST/health.py"
install -m 0644 "$HERE/muse-cloud-health.service" "$HERE/muse-cloud-health.timer" "$UNITS/"
install -d -m 0750 /var/log/muse-cloud-health
install -d -m 0700 /var/lib/muse-cloud-health
systemctl daemon-reload
# A unit without an [Install] section reads "static" and cannot be enabled for boot.
[ "$(systemctl is-enabled muse-cloud.service 2>/dev/null || true)" != static ] || { echo "STOP: muse-cloud.service has no [Install] section" >&2; exit 1; }
systemctl enable muse-cloud.service
systemctl enable --now muse-cloud-health.timer
echo "muse-cloud: $(systemctl is-enabled muse-cloud.service), active $(systemctl is-active muse-cloud.service)"
echo "timer: $(systemctl is-enabled muse-cloud-health.timer), $(systemctl is-active muse-cloud-health.timer)"
