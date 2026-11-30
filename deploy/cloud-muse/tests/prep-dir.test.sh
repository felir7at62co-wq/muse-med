#!/bin/bash
# Checks unwritable_prep_dir in server/env.sh against a stubbed systemctl. Run by hand: bash tests/prep-dir.test.sh
set -euo pipefail
HERE=$(cd "$(dirname "$0")" && pwd)
S=0000000000000000000000000000000000000000
source "$HERE/../server/env.sh"
FAILED=0
ENVIRONMENT= PROTECT= RW=
systemctl() {  # systemctl show UNIT -p NAME --value
  case $4 in Environment) printf '%s\n' "$ENVIRONMENT";; ProtectSystem) printf '%s\n' "$PROTECT";; ReadWritePaths) printf '%s\n' "$RW";; esac
}
expect() {  # environment, ProtectSystem, ReadWritePaths, wanted output
  ENVIRONMENT=$1 PROTECT=$2 RW=$3
  local got; got=$(unwritable_prep_dir)
  if [ "$got" = "$4" ]; then echo "ok   [$1 | $2 | $3]"; else echo "FAIL [$1 | $2 | $3]: wanted '$4', got '$got'"; FAILED=1; fi
}
P=MUSE_VIDEO_PREP_DIR=/opt/muse/cloud/state/video-prep
expect "$P" strict '/var/lib/muse-cloud' /opt/muse/cloud/state/video-prep
expect "$P" strict '/var/lib/muse-cloud /opt/muse/cloud/state/video-prep' ''
expect "$P" strict '/var/lib/muse-cloud -/opt/muse/cloud/state/video-prep' ''
expect "$P" strict '/opt/muse/cloud/state' ''
expect "$P" strict '/opt/muse/cloud/state/' ''
expect "$P" strict '/opt/muse/cloud/state/video' /opt/muse/cloud/state/video-prep
expect "$P" full '/var/lib/muse-cloud' ''
expect "$P" '' '' ''
expect 'MUSE_CLOUD_RELEASE=/opt/r' strict '/var/lib/muse-cloud' ''
expect 'MUSE_VIDEO_PREP_DIR=' strict '/var/lib/muse-cloud' ''
expect 'MUSE_VIDEO_PREP_DIR=/var/lib/muse-cloud/prep' strict '/var/lib/muse-cloud' ''
exit $FAILED
