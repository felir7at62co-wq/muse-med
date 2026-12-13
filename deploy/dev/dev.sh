#!/usr/bin/env bash
# Muse development environment on the production host: build, deploy, smoke and promote from this repository. See README.zh.md.
#
#   dev.sh check                          read-only look at the server (tools run from a temporary folder)
#   dev.sh retire-old | retire-old-undo   stop the old muse-dev-accounts gateway and move its data aside (or put it back)
#   dev.sh setup <host> [basic | ip <address>[,<address>...]]   users, folders, settings and units; nothing starts
#   dev.sh deploy [commit]                build, activate and smoke one commit (default: main)
#   dev.sh follow                         deploy main when main has moved since it last reached dev; a commit deployed by hand
#                                         stays until then
#   dev.sh schedule-on <HH:MM> | schedule-off   run `follow` every day at <HH:MM> on this Mac's clock under launchd, from a copy of
#                                         deploy/dev and deploy/common/server-host.sh in ~/.muse-dev/follow (or remove the schedule and copy)
#   dev.sh build [commit] | activate [release] | smoke | status | rollback
#   dev.sh accounts add <username> [--owner | --admin] [--gateway-admin]   a named dev account; its first password stays on the server
#   dev.sh accounts password <username> [--generate]   set a dev account's password (typed without echo, or one line on
#                                         standard input), or let the server make one and keep it in /etc/muse-dev/passwords/
#   dev.sh accounts disable | enable <username>   stop a dev account signing in and take it off the console administrators, or undo
#   dev.sh door <name> [--generate]       add a door user; type the password (read from standard input, never echoed), or let the
#                                         server make one and keep it in /etc/muse-dev/passwords/door-<name>
#   dev.sh model-key [--from-production]  install a test model key read from standard input, or copy production's 剧变 key on
#                                         the server (owner's choice, 12-04)
#   dev.sh spend-record                   record the dev gateway's 剧变 request ids now (muse-dev-spend.timer does it every 10 min)
#   dev.sh nginx-apply | nginx-undo       the dev site and its certificate
#   dev.sh door-mode basic | open         the door password, or no door (only the gateway's sign-in); door users stay
#   dev.sh promote-check <release> | promote-copy <release> | promote-activate <release> | promote-undo
#
# Settings (environment):
#   MUSE_SERVER_HOST      the server address (or a line MUSE_SERVER_HOST=<address> in ~/.config/muse/server.env); there is no default
#   MUSE_RELEASE_SERVER   the whole ssh destination instead of root@$MUSE_SERVER_HOST
#   MUSE_RELEASE_MASTER   control socket of a running master connection (default ~/.ssh/muse-server-control); every command goes
#                         through it with BatchMode and no other login
#   ALLOW_OFF_MAIN=1      allow a commit that is not on main
#   MUSE_DEV_REPO         the checkout git reads (default: the one holding this script); the daily copy sets the main checkout
#
# Git runs here and only reads commits or adds a temporary worktree, so no checkout, branch or main moves; the server only
# receives archives, their checksums and the expected file differences. No key, token, password
# or cookie passes through this script except what `door`, `accounts password` and `model-key` forward from standard input to
# the server.
set -euo pipefail
HERE="$(cd "$(dirname "$0")" && pwd)"
REPO="${MUSE_DEV_REPO:-$(cd "$HERE/../.." && pwd)}"
die(){ echo "STOP: $*" >&2; exit 1; }

# Pin the daily copy before loading its destination helper.
FOLLOW_HELPER=deploy/common/server-host.sh
has_follow_helper(){ [[ -f "$1/$FOLLOW_HELPER" && -r "$1/$FOLLOW_HELPER" && ! -L "$1/$FOLLOW_HELPER" ]]; }
if [ "${1:-}" = schedule-on ]; then
  FOLLOW_TOP="$(git -C "$HERE" rev-parse --show-toplevel)"
  FOLLOW_HEAD="$(git -C "$FOLLOW_TOP" rev-parse HEAD)"
  FOLLOW_INPUTS=(deploy/dev "$FOLLOW_HELPER")
  has_follow_helper "$FOLLOW_TOP" || die "missing or invalid $FOLLOW_HELPER"
  git -C "$FOLLOW_TOP" cat-file -e "$FOLLOW_HEAD:$FOLLOW_HELPER" || die "$FOLLOW_HELPER must be committed"
  untracked="$(git -C "$FOLLOW_TOP" ls-files --others --exclude-standard -- "${FOLLOW_INPUTS[@]}")"
  [ -z "$untracked" ] && git -C "$FOLLOW_TOP" diff --quiet "$FOLLOW_HEAD" -- "${FOLLOW_INPUTS[@]}" \
    || die "deploy/dev or $FOLLOW_HELPER has uncommitted changes; the daily copy takes committed files only"
fi
. "$HERE/../common/server-host.sh"
HOST="$(muse_server_destination "${MUSE_RELEASE_SERVER:-}")" || exit 2
MASTER="${MUSE_RELEASE_MASTER:-$HOME/.ssh/muse-server-control}"
TOOLS=/opt/muse/dev/tools
FOLLOW_LABEL=cn.muse.dev-follow
FOLLOW_DIR="$HOME/.muse-dev/follow"
FOLLOW_PLIST="$HOME/Library/LaunchAgents/$FOLLOW_LABEL.plist"
FOLLOW_LOG="$HOME/Library/Logs/muse-dev-follow.log"
FOLLOWED="$HOME/.muse-dev/followed-main"  # the last main commit that reached dev
case "${1:-}" in
  schedule-on|schedule-off|scheduled-follow) ;;
  *) ssh -S "$MASTER" -O check "$HOST" >/dev/null 2>&1 || die "no ssh master connection at $MASTER";;
esac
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

# The download page of <commit> as a tar of its files, built in a temporary worktree inside $tmp and removed afterwards.
download_page(){
  local commit=$1 out=$2
  wt="$tmp/download-web"  # global, for cleanup
  git -C "$REPO" worktree add --quiet --detach "$wt" "$commit"
  (cd "$wt" && pnpm install --frozen-lockfile --prefer-offline --filter '@deepseek-ai/dsh-muse-download-web...' >/dev/null \
    && pnpm --filter @deepseek-ai/dsh-muse-download-web run build >/dev/null)
  tar -C "$wt/tmp/muse-download-web" -cf "$out" .
  git -C "$REPO" worktree remove --force "$wt"
  wt=""
}

# The EXIT trap of build: the temporary worktree, then the temporary folder.
cleanup(){
  if [ -n "${wt:-}" ]; then git -C "$REPO" worktree remove --force "$wt" 2>/dev/null || true; fi
  if [ -n "${tmp:-}" ]; then rm -rf "$tmp"; fi
}

build(){
  local commit c10 base_commit cloud
  commit="$(commit_of "${1:-main}")"; c10="${commit:0:10}"
  on_main "$commit"
  command -v pnpm >/dev/null || die "pnpm is not on PATH, so the download page cannot be built; run dev.sh from a login shell (zsh -l), as the daily follow does"
  sync_tools
  base_commit="$(server_ro base | last_json commit)"
  git -C "$REPO" cat-file -e "$base_commit^{commit}" 2>/dev/null || die "production's release is built from ${base_commit:0:10}, which this repository does not have"
  tmp="$(mktemp -d)"  # global, for cleanup
  trap cleanup EXIT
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

record_followed(){ mkdir -p "$(dirname "$FOLLOWED")"; echo "$1" > "$FOLLOWED"; }

deploy(){
  local commit
  commit="$(commit_of "${1:-main}")"
  build "$commit"
  server activate
  server smoke
  if [ "$commit" = "$(commit_of main)" ]; then record_followed "$commit"; fi
}

follow(){
  local want have
  want="$(commit_of main)"
  have="$(server_ro status | last_json commit)"
  if [ "$want" = "$have" ]; then record_followed "$want"; echo "dev already runs main ${want:0:10}"; return 0; fi
  if [ "$want" = "$(cat "$FOLLOWED" 2>/dev/null || true)" ]; then
    echo "dev runs ${have:0:10}; main ${want:0:10} has not moved since it last reached dev, so dev stays (dev.sh deploy main replaces it)"
    return 0
  fi
  echo "dev runs ${have:0:10}; deploying main ${want:0:10}"
  deploy "$want"
}

# launchd runs `scheduled-follow` from the pinned copy, with git reading the main checkout.
schedule_on(){
  local top="$FOLLOW_TOP" head="$FOLLOW_HEAD" main_checkout hour minute
  [[ "${1:-}" =~ ^([01][0-9]|2[0-3]):([0-5][0-9])$ ]] || die "usage: dev.sh schedule-on <HH:MM> (this Mac's clock)"
  hour=$((10#${BASH_REMATCH[1]})); minute=$((10#${BASH_REMATCH[2]}))
  [ "$(uname)" = Darwin ] || die "schedule-on needs launchd (macOS)"
  main_checkout="$(cd "$top" && cd "$(git rev-parse --git-common-dir)/.." && pwd)"
  [[ "$main_checkout$FOLLOW_DIR$FOLLOW_LOG" != *[\&\<\>]* ]] || die "a path has &, < or >, which the launchd file cannot hold as written"
  [ ! -e "$FOLLOW_DIR" ] || [ -f "$FOLLOW_DIR/deploy/dev/dev.sh" ] || die "$FOLLOW_DIR exists and is not an earlier copy"
  rm -rf "$FOLLOW_DIR.new"
  mkdir -p "$FOLLOW_DIR.new" "$(dirname "$FOLLOW_PLIST")" "$(dirname "$FOLLOW_LOG")"
  git -C "$top" archive --format=tar "$head" -- "${FOLLOW_INPUTS[@]}" | tar -x -C "$FOLLOW_DIR.new"
  if ! has_follow_helper "$FOLLOW_DIR.new"; then
    rm -rf "$FOLLOW_DIR.new"
    die "daily archive lacks a regular $FOLLOW_HELPER"
  fi
  rm -rf "$FOLLOW_DIR"
  mv "$FOLLOW_DIR.new" "$FOLLOW_DIR"
  cat > "$FOLLOW_PLIST" <<EOF
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key><string>$FOLLOW_LABEL</string>
  <key>ProgramArguments</key>
  <array><string>/bin/zsh</string><string>-lc</string><string>exec "\$0" scheduled-follow</string><string>$FOLLOW_DIR/deploy/dev/dev.sh</string></array>
  <key>EnvironmentVariables</key>
  <dict><key>MUSE_DEV_REPO</key><string>$main_checkout</string></dict>
  <key>StartCalendarInterval</key>
  <dict><key>Hour</key><integer>$hour</integer><key>Minute</key><integer>$minute</integer></dict>
  <key>StandardOutPath</key><string>$FOLLOW_LOG</string>
  <key>StandardErrorPath</key><string>$FOLLOW_LOG</string>
</dict>
</plist>
EOF
  launchctl bootout "gui/$(id -u)/$FOLLOW_LABEL" 2>/dev/null || true
  launchctl bootstrap "gui/$(id -u)" "$FOLLOW_PLIST"
  echo "dev follows main every day at $1 (this Mac's clock) with deploy/dev from ${head:0:10}; log: $FOLLOW_LOG"
}

schedule_off(){
  [ "$(uname)" = Darwin ] || die "schedule-off needs launchd (macOS)"
  launchctl bootout "gui/$(id -u)/$FOLLOW_LABEL" 2>/dev/null || true
  rm -f "$FOLLOW_PLIST"
  if [ -f "$FOLLOW_DIR/deploy/dev/dev.sh" ]; then rm -rf "$FOLLOW_DIR"; fi
  echo "daily follow removed; its log stays at $FOLLOW_LOG"
}

check(){
  tar -C "$HERE" --exclude=__pycache__ -cf - server config units nginx | "${SSH[@]}" "bash -c 't=\$(mktemp -d); trap \"rm -rf \$t\" EXIT; tar -x --no-same-owner -C \$t; /usr/bin/python3 -I \$t/server/dev.py check'"
}

case "${1:-}" in
  check) check;;
  retire-old|retire-old-undo|rollback|nginx-apply|nginx-undo|promote-undo|smoke|spend-record) sync_tools; server "$1";;
  door-mode) sync_tools; server door-mode "${2:?basic or open}" </dev/null;;
  setup)
    [ -n "${2:-}" ] || die "usage: dev.sh setup <host> [basic | ip <address>[,...]]"
    sync_tools
    if [ "${3:-basic}" = ip ]; then server setup "--host=$2" --door=ip "--allow=${4:?addresses}"; else server setup "--host=$2" --door=basic; fi;;
  deploy) deploy "${2:-main}";;
  follow) follow;;
  schedule-on) schedule_on "${2:-}";;
  schedule-off) schedule_off;;
  scheduled-follow)
    echo "== $(date '+%F %T') follow"
    if ! "$0" follow; then
      osascript -e 'display notification "See ~/Library/Logs/muse-dev-follow.log" with title "Muse dev did not update"' >/dev/null 2>&1 || true
      exit 1
    fi;;
  build) build "${2:-main}";;
  activate) sync_tools; if [ -n "${2:-}" ]; then server activate "$2"; else server activate; fi;;
  status) server_ro status;;
  accounts)
    case "${2:-}:${3:-}" in
      add:?*) sync_tools; server accounts add "$3" "${@:4}";;
      password:?*)
        sync_tools
        if [ "${4:-}" = --generate ]; then server accounts password "$3" --generate </dev/null; exit; fi
        [ -t 0 ] && { stty -echo; trap 'stty echo' EXIT; printf 'password for %s: ' "$3" >&2; }
        server accounts password "$3";;
      disable:?*|enable:?*) sync_tools; server accounts "$2" "$3" </dev/null;;
      *) die "usage: dev.sh accounts add <username> [--owner | --admin] [--gateway-admin] | password <username> [--generate] | disable <username> | enable <username>";;
    esac;;
  door|model-key)
    sync_tools
    if [ "$1" = door ] && [ "${3:-}" = --generate ]; then server door "${2:?name}" --generate </dev/null; exit; fi
    if [ "$1" = model-key ] && [ "${2:-}" = --from-production ]; then server model-key --from-production </dev/null; exit; fi
    [ -t 0 ] && { stty -echo; trap 'stty echo' EXIT; printf '%s: ' "$( [ "$1" = door ] && echo 'door password' || echo 'test model key')" >&2; }
    if [ "$1" = door ]; then server door "${2:?name}"; else server model-key; fi;;
  promote-check) server_ro promote-check "${2:?release}";;
  promote-copy|promote-activate) sync_tools; server "$1" "${2:?release}";;
  *) sed -n '2,24p' "$0" >&2; exit 2;;
esac
