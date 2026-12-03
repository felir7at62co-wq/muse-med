#!/usr/bin/env bash
# Muse development environment on the production host: build, deploy, smoke and promote from this repository. See README.zh.md.
#
#   dev.sh check                          read-only look at the server (tools run from a temporary folder)
#   dev.sh retire-old | retire-old-undo   stop the old muse-dev-accounts gateway and move its data aside (or put it back)
#   dev.sh setup <host> [basic | ip <address>[,<address>...]]   users, folders, settings and units; nothing starts
#   dev.sh deploy [commit]                build, activate and smoke one commit (default: main)
#   dev.sh follow                         deploy main when dev runs another commit (for a scheduled task)
#   dev.sh build [commit] | activate [release] | smoke | status | rollback
#   dev.sh accounts add <username> [--owner | --admin] [--gateway-admin]   a named dev account; its first password stays on the server
#   dev.sh door <name> [--generate]       add a door user; type the password (read from standard input, never echoed), or let the
#                                         server make one and keep it in /etc/muse-dev/passwords/door-<name>
#   dev.sh model-key                      install a test model key read from standard input
#   dev.sh nginx-apply | nginx-undo       the dev site and its certificate
#   dev.sh promote-check <release> | promote-copy <release> | promote-activate <release> | promote-undo
#
# Settings (environment):
#   MUSE_RELEASE_SERVER   ssh destination of the server, as root (default root@118.196.56.250)
#   MUSE_RELEASE_MASTER   control socket of a running master connection (default ~/.ssh/muse-server-control); every command goes
#                         through it with BatchMode and no other login
#   ALLOW_OFF_MAIN=1      allow a commit that is not on main
#
# Git runs here; the server only receives archives, their checksums and the expected file differences. No key, token, password
# or cookie passes through this script except what `door` and `model-key` forward from standard input to the server.
set -euo pipefail
HERE="$(cd "$(dirname "$0")" && pwd)"
REPO="$(cd "$HERE/../.." && pwd)"
HOST="${MUSE_RELEASE_SERVER:-root@118.196.56.250}"
MASTER="${MUSE_RELEASE_MASTER:-$HOME/.ssh/muse-server-control}"
TOOLS=/opt/muse/dev/tools
die(){ echo "STOP: $*" >&2; exit 1; }
ssh -S "$MASTER" -O check "$HOST" >/dev/null 2>&1 || die "no ssh master connection at $MASTER"
SSH=(ssh -S "$MASTER" -o ControlMaster=no -o BatchMode=yes -o ProxyCommand=/usr/bin/false "$HOST")
export COPYFILE_DISABLE=1

safe(){ [[ "$1" =~ ^[A-Za-z0-9_.,:/@+-]+$ || "$1" =~ ^--[a-z]+=[A-Za-z0-9_.,:/@+-]+$ ]] || die "unsafe argument: $1"; }

# A changing step: dev.py under systemd-run on the server, so a dropped connection cannot stop it halfway.
server(){
  local a words=""
  for a in "$@"; do safe "$a"; words="$words '$a'"; done
  "${SSH[@]}" "systemd-run --quiet --wait --pipe --collect --unit=muse-dev-op-\$(date +%s)-\$\$ /usr/bin/python3 -I $TOOLS/server/dev.py$words"
}

# A read-only step.
server_ro(){
  local a words=""
  for a in "$@"; do safe "$a"; words="$words '$a'"; done
  "${SSH[@]}" "/usr/bin/python3 -I $TOOLS/server/dev.py$words"
}

sync_tools(){
  tar -C "$HERE" --exclude=__pycache__ -cf - server config units nginx | "${SSH[@]}" "bash -c 'set -e; install -d -m 0755 /opt/muse/dev; n=$TOOLS.new; rm -rf \$n; mkdir -m 0755 \$n; tar -x --no-same-owner -C \$n; chown -R root:root \$n; chmod -R u=rwX,go=rX \$n; rm -rf $TOOLS.old; if [ -e $TOOLS ]; then mv $TOOLS $TOOLS.old; fi; mv \$n $TOOLS; rm -rf $TOOLS.old'"
}

commit_of(){ git -C "$REPO" rev-parse --verify --end-of-options "$1^{commit}"; }
on_main(){ git -C "$REPO" merge-base --is-ancestor "$1" main || [ "${ALLOW_OFF_MAIN:-}" = 1 ] || die "${1:0:10} is not on main (ALLOW_OFF_MAIN=1 allows it)"; }
last_json(){ python3 -c 'import json,sys; print(json.loads([l for l in sys.stdin.read().splitlines() if l.startswith("{")][-1])[sys.argv[1]] or "")' "$1"; }

# The download page of <commit> as a tar of its files: built here when this checkout is at <commit> with that app unchanged,
# otherwise in a temporary worktree.
download_page(){
  local commit=$1 out=$2 src="$REPO" wt=""
  if [ "$(git -C "$REPO" rev-parse HEAD)" != "$commit" ] || [ -n "$(git -C "$REPO" status --porcelain -- apps/muse-download-web pnpm-lock.yaml)" ]; then
    wt="$(mktemp -d)/download-web-${commit:0:10}"
    git -C "$REPO" worktree add --detach "$wt" "$commit" >/dev/null 2>&1
    src="$wt"
    (cd "$src" && pnpm install --frozen-lockfile --prefer-offline --filter '@deepseek-ai/dsh-muse-download-web...' >/dev/null)
  fi
  (cd "$src" && pnpm --filter @deepseek-ai/dsh-muse-download-web run build >/dev/null)
  tar -C "$src/tmp/muse-download-web" -cf "$out" .
  if [ -n "$wt" ]; then git -C "$REPO" worktree remove --force "$wt"; rmdir "$(dirname "$wt")"; fi
}

build(){
  local commit c10 base_commit cloud
  commit="$(commit_of "${1:-main}")"; c10="${commit:0:10}"
  on_main "$commit"
  sync_tools
  base_commit="$(server_ro base | last_json commit)"
  git -C "$REPO" cat-file -e "$base_commit^{commit}" 2>/dev/null || die "production's release is built from ${base_commit:0:10}, which this repository does not have"
  tmp="$(mktemp -d)"  # global, for the EXIT trap
  trap 'rm -rf "$tmp"' EXIT
  git -C "$REPO" archive --format=tar -o "$tmp/muse-accounts.tar" "$commit" services/muse-accounts
  git -C "$REPO" archive --format=tar -o "$tmp/console.tar" "$commit" services/muse-console
  python3 "$HERE/server/dev.py" expected-diff "$REPO" "$base_commit" "$commit" > "$tmp/expected-diff.txt"
  cloud="$(grep -E '^(changed|added) integrations/localminidrama/cloud/' "$tmp/expected-diff.txt" | cut -d' ' -f2- || true)"
  if [ -n "$cloud" ]; then
    # shellcheck disable=SC2086 # one path per line, none with spaces
    git -C "$REPO" archive --format=tar -o "$tmp/cloud.tar" "$commit" -- $cloud
  fi
  echo "building the download page at $c10 ..."
  download_page "$commit" "$tmp/download-web.tar"
  printf '{"commit":"%s","baseCommit":"%s","madeAt":"%s"}\n' "$commit" "$base_commit" "$(date -u +%FT%TZ)" > "$tmp/build-input.json"
  (cd "$tmp" && shasum -a 256 ./*.tar expected-diff.txt build-input.json | sed 's#  \./#  #' > SHA256SUMS)
  echo "uploading $c10 ($(grep -c . "$tmp/expected-diff.txt") differences against ${base_commit:0:10}) ..."
  tar -C "$tmp" -cf - . | "${SSH[@]}" "bash -c 'set -e; d=/opt/muse/dev/incoming/$c10; rm -rf \$d; install -d -m 0700 \$d; tar -x --no-same-owner -C \$d'"
  rm -rf "$tmp"
  server build "$c10"
}

deploy(){
  build "${1:-main}"
  server activate
  server smoke
}

follow(){
  local want have
  want="$(commit_of main)"
  have="$(server_ro status | last_json commit)"
  if [ "$want" = "$have" ]; then echo "dev already runs main ${want:0:10}"; return 0; fi
  echo "dev runs ${have:0:10}; deploying main ${want:0:10}"
  deploy "$want"
}

check(){
  tar -C "$HERE" --exclude=__pycache__ -cf - server config units nginx | "${SSH[@]}" "bash -c 't=\$(mktemp -d); trap \"rm -rf \$t\" EXIT; tar -x --no-same-owner -C \$t; /usr/bin/python3 -I \$t/server/dev.py check'"
}

case "${1:-}" in
  check) check;;
  retire-old|retire-old-undo|rollback|nginx-apply|nginx-undo|promote-undo|smoke) sync_tools; server "$1";;
  setup)
    [ -n "${2:-}" ] || die "usage: dev.sh setup <host> [basic | ip <address>[,...]]"
    sync_tools
    if [ "${3:-basic}" = ip ]; then server setup "--host=$2" --door=ip "--allow=${4:?addresses}"; else server setup "--host=$2" --door=basic; fi;;
  deploy) deploy "${2:-main}";;
  follow) follow;;
  build) build "${2:-main}";;
  activate) sync_tools; if [ -n "${2:-}" ]; then server activate "$2"; else server activate; fi;;
  status) server_ro status;;
  accounts)
    [ "${2:-}" = add ] && [ -n "${3:-}" ] || die "usage: dev.sh accounts add <username> [--owner | --admin] [--gateway-admin]"
    sync_tools; server accounts add "$3" "${@:4}";;
  door|model-key)
    sync_tools
    if [ "$1" = door ] && [ "${3:-}" = --generate ]; then server door "${2:?name}" --generate </dev/null; exit; fi
    [ -t 0 ] && { stty -echo; trap 'stty echo' EXIT; printf '%s: ' "$( [ "$1" = door ] && echo 'door password' || echo 'test model key')" >&2; }
    if [ "$1" = door ]; then server door "${2:?name}"; else server model-key; fi;;
  promote-check) server_ro promote-check "${2:?release}";;
  promote-copy|promote-activate) sync_tools; server "$1" "${2:?release}";;
  *) sed -n '2,15p' "$0" >&2; exit 2;;
esac
