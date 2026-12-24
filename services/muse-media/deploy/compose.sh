#!/bin/sh
# Operate the isolated DTK project; do not print its resolved environment.
set -eu
dtk_source=${DTK_SOURCE_DIR:-/opt/muse/dtk/source-v5.1.10}
dtk_env=${DTK_PRIVATE_ENV:-/etc/muse/dtk.env}
set -- --profile browser --profile downloader "$@"
if [ -n "${DTK_BROWSER_BLOCK_DEVICE:-}" ]; then
  case "$DTK_BROWSER_BLOCK_DEVICE" in
    /*) ;;
    *) printf '%s\n' 'DTK_BROWSER_BLOCK_DEVICE must be an absolute host block-device path.' >&2; exit 2 ;;
  esac
  deploy_dir=$(CDPATH= cd "$(dirname "$0")" && pwd)
  set -- -f "$deploy_dir/compose.browser-io.yml" "$@"
fi
exec docker compose --env-file "$dtk_env" -p muse-dtk -f "$dtk_source/docker/compose.yml" "$@"
