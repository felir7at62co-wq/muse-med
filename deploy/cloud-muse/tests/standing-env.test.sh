#!/bin/bash
# Checks missing_standing_env in server/env.sh against a stubbed systemctl. Run by hand: bash tests/standing-env.test.sh
set -euo pipefail
HERE=$(cd "$(dirname "$0")" && pwd)
S=0000000000000000000000000000000000000000
source "$HERE/../server/env.sh"
FAILED=0
UNIT_ENVIRONMENT=
systemctl() { printf '%s\n' "$UNIT_ENVIRONMENT"; }
expect() {  # environment, wanted output
  UNIT_ENVIRONMENT=$1
  local got; got=$(missing_standing_env)
  if [ "$got" = "$2" ]; then echo "ok   [$1]"; else echo "FAIL [$1]: wanted '$2', got '$got'"; FAILED=1; fi
}
expect 'MUSE_CLOUD_RELEASE=/opt/r MUSE_MACHINE_SSH_HOSTS=1 MUSE_VIDEO_SLOTS=8' ''
expect 'MUSE_CLOUD_RELEASE=/opt/r' 'MUSE_MACHINE_SSH_HOSTS=1'
expect 'MUSE_MACHINE_SSH_HOSTS=0' 'MUSE_MACHINE_SSH_HOSTS=1'
expect 'MUSE_MACHINE_SSH_HOSTS=10' 'MUSE_MACHINE_SSH_HOSTS=1'
expect 'X_MUSE_MACHINE_SSH_HOSTS=1' 'MUSE_MACHINE_SSH_HOSTS=1'
exit $FAILED
