#!/bin/bash
# Point the cloud workspace's 知识库/ at the exam guard hooks, as root. Run it again to update the script.
#   install.sh           copy kb_guard.py to /opt/muse/kb-guard, write its pre-commit and commit-msg hooks there, and set the
#                        knowledge base's core.hooksPath to them as the knowledge base's owner
#   install.sh --remove  unset that core.hooksPath and remove /opt/muse/kb-guard
#   install.sh --check   print whether the hooks are set and whether the owner can read the fingerprint file
# It stops without changing anything when the knowledge base already has hooks of its own, in .git/hooks or another
# core.hooksPath, since core.hooksPath would silence them.
set -euo pipefail
HERE=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
KB=${MUSE_KB_GUARD_KB:-/var/lib/muse-cloud/workspace/知识库}
DEST=/opt/muse/kb-guard
HOOKS=$DEST/hooks
FINGERPRINTS=/var/lib/muse-console/exam-guard/fingerprints.json
PY=/usr/bin/python3
[ "$(id -u)" = 0 ] || { echo "STOP: run as root" >&2; exit 1; }
[ -d "$KB/.git" ] || { echo "STOP: $KB is not a git repository" >&2; exit 1; }
OWNER=$(stat -c %U "$KB")
GROUP=$(stat -c %G "$KB")
# git as the knowledge base's owner, without system or global config, so the repository's config runs nothing as root.
as_owner() {
  setpriv --reuid="$OWNER" --regid="$GROUP" --init-groups -- env -i PATH=/usr/bin:/bin HOME=/nonexistent LC_ALL=C.UTF-8 \
    GIT_CONFIG_NOSYSTEM=1 GIT_CONFIG_GLOBAL=/dev/null "$@"
}
current=$(as_owner git -C "$KB" config --local --get core.hooksPath || true)
case "${1:-}" in
  --check)
    echo "hooksPath=${current:-none}"
    if as_owner test -r "$FINGERPRINTS"; then echo "fingerprints=readable"; else echo "fingerprints=not-readable-by-$OWNER"; fi
    exit 0;;
  --remove)
    [ "$current" = "$HOOKS" ] && as_owner git -C "$KB" config --local --unset core.hooksPath
    rm -rf "$DEST"
    echo "removed; $KB commits run its own .git/hooks again"
    exit 0;;
  "") ;;
  *) echo "usage: install.sh [--check | --remove]" >&2; exit 2;;
esac
[ -x "$PY" ] || { echo "STOP: $PY missing" >&2; exit 1; }
if [ -n "$current" ] && [ "$current" != "$HOOKS" ]; then echo "STOP: $KB already uses core.hooksPath $current" >&2; exit 1; fi
own=$(find "$KB/.git/hooks" -maxdepth 1 -type f ! -name '*.sample' 2>/dev/null | head -1)
[ -z "$own" ] || { echo "STOP: $KB has its own hook $own" >&2; exit 1; }
install -d -o root -g root -m 0755 "$DEST" "$HOOKS"
install -o root -g root -m 0755 "$HERE/kb_guard.py" "$DEST/kb_guard.py"
printf '#!/bin/sh\nexec %s %s pre-commit --fingerprints %s\n' "$PY" "$DEST/kb_guard.py" "$FINGERPRINTS" > "$HOOKS/pre-commit"
printf '#!/bin/sh\nexec %s %s commit-msg "$1" --fingerprints %s\n' "$PY" "$DEST/kb_guard.py" "$FINGERPRINTS" > "$HOOKS/commit-msg"
chmod 0755 "$HOOKS/pre-commit" "$HOOKS/commit-msg"
as_owner git -C "$KB" config --local core.hooksPath "$HOOKS"
if as_owner test -r "$FINGERPRINTS"; then state=readable; else state="not readable by $OWNER yet"; fi
echo "installed: $KB uses $HOOKS; fingerprints $FINGERPRINTS $state"
