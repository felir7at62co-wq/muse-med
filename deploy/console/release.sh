#!/usr/bin/env bash
# Muse console (services/muse-console) release on the cloud server. See README.zh.md.
#   release.sh stage <commit>    copy services/muse-console at <commit> into a new release folder with the download page,
#                                stage config and units, check the syntax and load the config as muse-console
#   release.sh switch <commit>   install config and units, point current at the release, run the export once, restart
#   release.sh rollback          point current back at the release before the last switch, restart
#   release.sh check             service state, answer codes and the last log lines
#   release.sh watch [minutes]   every 3 minutes: release, state, restarts, error lines since the start, public answer
#   release.sh connectors-on | connectors-off   flip the 连接器 page on the server, restart
# Run it on the machine that holds this repository. It needs ssh and git; the server uses flock and sha256sum.
#
# Settings (environment):
#   MUSE_SERVER_HOST      the server address (or a line MUSE_SERVER_HOST=<address> in ~/.config/muse/server.env); there is no default
#   MUSE_RELEASE_SERVER   the whole ssh destination instead of root@$MUSE_SERVER_HOST
#   MUSE_RELEASE_MASTER   ssh control socket of a running master connection (default ~/.ssh/muse-server-control).
#                         When it runs, every command goes through it with BatchMode and no fallback login.
#   MUSE_RELEASE_DIRECT=1 log in with your own ssh key instead, when no master connection runs
#   CONNECTORS            true|false for MUSE_CONSOLE_CONNECTORS (default true)
#   SHELL_IMPORT_ROOT     剧壳 import folder on the server (default /var/lib/muse-shell-import)
#   DATA_SOCKET           data station socket on the server (default /run/muse-data/station.sock)
#   DOWNLOAD_DIR          built download page (default <repo>/tmp/muse-download-web; build it from the same commit first)
#   ROLES_FILE            a local roles.json to install; without it the server's installed /etc/muse-console/roles.json stays
#
# No key, token, password or cookie is in this folder or passes through this script. Secrets live only on the server, in
# files this script never reads: /etc/muse/console.env and the gateway's own files.
set -euo pipefail
HERE="$(cd "$(dirname "$0")" && pwd)"
REPO="$(cd "$HERE/../.." && pwd)"
. "$HERE/../common/server-host.sh"
HOST="$(muse_server_destination "${MUSE_RELEASE_SERVER:-}")" || exit 2
MASTER="${MUSE_RELEASE_MASTER:-$HOME/.ssh/muse-server-control}"
STAGE=/root/stage-console
# Units and the knowledge copy script, staged from services/muse-console/deploy/ at the commit being released.
UNIT_FILES="muse-console-scripts-copy.service muse-console-scripts-copy.timer muse-console-export.service muse-console-knowledge-copy.service muse-console-knowledge-copy.timer knowledge-copy.sh"
if ssh -S "$MASTER" -O check "$HOST" >/dev/null 2>&1; then
 SSH=(ssh -S "$MASTER" -o ControlMaster=no -o BatchMode=yes -o ProxyCommand=/usr/bin/false "$HOST")
elif [ "${MUSE_RELEASE_DIRECT:-}" = 1 ]; then
 SSH=(ssh -o BatchMode=yes "$HOST")
else
 echo "no ssh master connection at $MASTER; start one, or set MUSE_RELEASE_DIRECT=1 to log in with your own key" >&2; exit 3
fi
remote(){ "${SSH[@]}" "bash -s" ; }

commit_of(){ git -C "$REPO" rev-parse --verify --end-of-options "$1^{commit}"; }
name_of(){ echo "20261127-console-$(git -C "$REPO" rev-parse --short=10 "$1")"; }

release_lock(){
 cat <<EOS
mkdir -p $STAGE
exec 9>$STAGE/.release.lock
flock -w 60 -x 9 || { echo 'another console release action holds the lock' >&2; exit 1; }
EOS
}

health_check(){
 cat <<'EOS'
wait_for_console(){
 local code=000 active=unknown i
 for i in 1 2 3 4 5 6 7 8 9 10; do
  code=$(curl -s --max-time 3 -o /dev/null -w '%{http_code}' http://127.0.0.1:19460/console/scripts) || code=000
  if active=$(systemctl is-active muse-console) && [ "$active" = active ] && [ "$code" = 401 ]; then
   echo "active=$active local=$code"
   return 0
  fi
  sleep 1
 done
 echo "console health check failed: active=$active local=$code" >&2
 return 1
}
EOS
}

stage(){
 local sha name staged download="${DOWNLOAD_DIR:-$REPO/tmp/muse-download-web}"
 sha="$(commit_of "$1")"; name="$(name_of "$sha")"; staged="$STAGE/$sha"
 test -f "$download/index.html" || { echo "no download page at $download: run pnpm --filter @deepseek-ai/dsh-muse-download-web run build at the same commit first" >&2; exit 2; }
 echo "release $name"
 git -C "$REPO" archive --format=tar "$sha" services/muse-console | "${SSH[@]}" "bash -c 'set -e; d=/opt/muse/console/releases/$name; if [ -e \$d ]; then cat >/dev/null; echo exists; exit 0; fi; mkdir -p \$d.tmp; tar -x -C \$d.tmp --strip-components=2; find \$d.tmp \( -name \"*.test.mjs\" -o -name muse-feedback-cli.mjs \) -delete; chown -R root:root \$d.tmp; chmod -R u=rwX,go=rX \$d.tmp; mv \$d.tmp \$d; echo copied'"
 tar -C "$download" -cf - . | "${SSH[@]}" "bash -c 'set -e; d=/opt/muse/console/releases/$name; if [ -e \$d/download-web ]; then cat >/dev/null; echo download-exists; exit 0; fi; mkdir \$d/download-web.tmp; tar -x -C \$d/download-web.tmp; chown -R root:root \$d/download-web.tmp; chmod -R u=rwX,go=rX \$d/download-web.tmp; mv \$d/download-web.tmp \$d/download-web; echo download-copied'"
 # Stage config and units next to each other; nothing here is active until switch.
 { echo "set -euo pipefail"
   release_lock
   echo "mkdir -p $staged; cd $staged; rm -f verified-commit"
   echo "cat > console.env <<'EOF'"
   sed "s/^MUSE_CONSOLE_CONNECTORS=.*/MUSE_CONSOLE_CONNECTORS=${CONNECTORS:-true}/" "$HERE/console.env" | grep -v '^MUSE_CONSOLE_\(SHELL_IMPORT_ROOT\|DOWNLOAD_ROOT\|DATA_SOCKET\)='
   echo "MUSE_CONSOLE_SHELL_IMPORT_ROOT=${SHELL_IMPORT_ROOT:-/var/lib/muse-shell-import}"
   echo "MUSE_CONSOLE_DOWNLOAD_ROOT=/opt/muse/console/current/download-web"
   echo "MUSE_CONSOLE_DATA_SOCKET=${DATA_SOCKET:-/run/muse-data/station.sock}"
   echo "EOF"
   if [ -n "${ROLES_FILE:-}" ]; then echo "cat > roles.json <<'EOF'"; cat "$ROLES_FILE"; echo "EOF"
   else echo "cp /etc/muse-console/roles.json roles.json"; fi
   echo "cat > 20-console-v2.conf <<'EOF'"; cat "$HERE/20-console-v2.conf"; echo "EOF"
   echo "cat > knowledge-sources.json <<'EOF'"; cat "$HERE/knowledge-sources.json"; echo "EOF"
   for file in $UNIT_FILES; do
    echo "cat > $file <<'EOF'"; git -C "$REPO" show "$sha:services/muse-console/deploy/$file"; echo "EOF"
   done
   echo "chmod 0640 console.env roles.json knowledge-sources.json; chgrp muse-console console.env roles.json knowledge-sources.json; chmod 0750 $staged; chgrp muse-console $staged"
   echo "node=/opt/muse/runtime/node/bin/node; \$node --check /opt/muse/console/releases/$name/server.mjs; echo syntax-ok"
   # Load the config the way systemd will (original env file, then the new one) as muse-console; prints only ok or the
   # error, never values.
   echo 'roles_check=$(mktemp /etc/muse-console/.roles.check.XXXXXXXX); knowledge_check=$(mktemp /etc/muse-console/.knowledge.check.XXXXXXXX)'
   echo 'trap '\''rm -f console.check.env "$roles_check" "$knowledge_check"'\'' EXIT'
   echo 'install -o root -g muse-console -m 0640 roles.json "$roles_check"; install -o root -g muse-console -m 0640 knowledge-sources.json "$knowledge_check"'
   echo 'sed -e "s#^MUSE_CONSOLE_ROLES_FILE=.*#MUSE_CONSOLE_ROLES_FILE=$roles_check#" -e "s#^MUSE_CONSOLE_KNOWLEDGE_SOURCES=.*#MUSE_CONSOLE_KNOWLEDGE_SOURCES=$knowledge_check#" console.env > console.check.env'
   echo "systemd-run --quiet --wait --pipe --collect -p User=muse-console -p Group=muse-console -p EnvironmentFile=/etc/muse/console.env -p EnvironmentFile=$staged/console.check.env --working-directory=/opt/muse/console/releases/$name \$node -e \"import('./config.mjs').then(m=>{m.loadConfig();console.log('config-ok')}).catch(()=>{console.error('config-error');process.exitCode=1})\""
   echo "sha256sum console.env roles.json 20-console-v2.conf knowledge-sources.json $UNIT_FILES > checksums"
   echo "printf '%s\\n' '$sha' > verified-commit"
   echo "echo \"live now: \$(readlink /opt/muse/console/current)\""
 } | remote
}

switch(){
 local sha name staged
 sha="$(commit_of "$1")"; name="$(name_of "$sha")"; staged="$STAGE/$sha"
 cat <<EOS | remote
set -euo pipefail
$(release_lock)
$(health_check)
if [ ! -f "$staged/verified-commit" ] || [ "\$(cat "$staged/verified-commit")" != "$sha" ] ||
   ! (cd "$staged" && sha256sum --check --status checksums); then
 echo "no verified staging for $sha; run stage $sha before switching" >&2
 exit 1
fi
test -d /opt/muse/console/releases/$name
prev=\$(readlink /opt/muse/console/current); echo "\$prev" > $STAGE/previous; echo "previous \$prev"
install -d -o muse-console -g muse-console -m 0700 /var/lib/muse-console/state
install -d -o muse-console -g muse-gateway -m 2750 /var/lib/muse-console/quota /var/lib/muse-console/access
install -d -o muse-console -g muse-cloud -m 2750 /var/lib/muse-console/exam-guard
install -o root -g muse-console -m 0640 $staged/console.env /etc/muse-console/console.env
install -o root -g muse-console -m 0640 $staged/roles.json /etc/muse-console/roles.json
install -o root -g muse-console -m 0640 $staged/knowledge-sources.json /etc/muse-console/knowledge-sources.json
install -d -m 0755 /etc/systemd/system/muse-console.service.d
install -m 0644 $staged/20-console-v2.conf /etc/systemd/system/muse-console.service.d/20-console-v2.conf
install -m 0644 $staged/muse-console-scripts-copy.service $staged/muse-console-scripts-copy.timer /etc/systemd/system/
install -m 0644 $staged/muse-console-knowledge-copy.service $staged/muse-console-knowledge-copy.timer /etc/systemd/system/
# Outside the release folders, so a rollback keeps the copy script that the installed unit runs.
install -d -o root -g root -m 0755 /opt/muse/console/libexec
install -o root -g root -m 0755 $staged/knowledge-copy.sh /opt/muse/console/libexec/knowledge-copy.sh
systemctl daemon-reload
systemctl start muse-console-scripts-copy.service && echo scripts-copied \$(ls /var/lib/muse-console/scripts | wc -l) || echo scripts-copy-failed
systemctl enable --now muse-console-scripts-copy.timer >/dev/null 2>&1 && echo timer-on || echo timer-failed
systemctl start muse-console-knowledge-copy.service && echo knowledge-copied \$(find /var/lib/muse-console/knowledge/company -name .git -prune -o -name '*.md' -print 2>/dev/null | wc -l) || echo knowledge-copy-failed
systemctl enable --now muse-console-knowledge-copy.timer >/dev/null 2>&1 && echo knowledge-timer-on || echo knowledge-timer-failed
# Point current at the new release first: the new export.mjs runs with the old unit's options too.
ln -sfn releases/$name /opt/muse/console/current.new && mv -T /opt/muse/console/current.new /opt/muse/console/current
unit=\$(systemctl show -p FragmentPath --value muse-console-export.service); echo "\$unit" > $STAGE/export-unit-path
[ -f $STAGE/muse-console-export.service.previous ] || cp "\$unit" $STAGE/muse-console-export.service.previous
install -m 0644 $staged/muse-console-export.service "\$unit"
systemctl daemon-reload
systemctl start muse-console-export.service && echo export-ran || echo export-failed
systemctl restart muse-console
wait_for_console
EOS
}

# Back to the release that was live before the last switch; config and units stay as that switch installed them.
rollback(){
 cat <<EOS | remote
set -euo pipefail
$(release_lock)
$(health_check)
prev=\$(cat $STAGE/previous); test -d "/opt/muse/console/\$prev"
ln -sfn "\$prev" /opt/muse/console/current.new && mv -T /opt/muse/console/current.new /opt/muse/console/current
systemctl restart muse-console
wait_for_console
echo "rolled back to \$prev"
EOS
}

connectors(){
 cat <<EOS | remote
set -euo pipefail
$(release_lock)
$(health_check)
sed -i 's/^MUSE_CONSOLE_CONNECTORS=.*/MUSE_CONSOLE_CONNECTORS=$1/' /etc/muse-console/console.env
grep -q '^MUSE_CONSOLE_CONNECTORS=' /etc/muse-console/console.env || echo 'MUSE_CONSOLE_CONNECTORS=$1' >> /etc/muse-console/console.env
systemctl restart muse-console
wait_for_console
echo "connectors=$1"
EOS
}

check(){
 cat <<'EOS' | remote
echo "current=$(readlink /opt/muse/console/current) active=$(systemctl is-active muse-console) timer=$(systemctl is-active muse-console-scripts-copy.timer 2>/dev/null) knowledge=$(systemctl is-active muse-console-knowledge-copy.timer 2>/dev/null)"
for p in /console /console/scripts /console/api/scripts; do echo "$p $(curl -s -o /dev/null -w '%{http_code}' http://127.0.0.1:19460$p)"; done
echo "public $(curl -s -o /dev/null -w '%{http_code}' https://muse.aigc-pipeline.cn/console/download)"
journalctl -u muse-console --since '-10 min' --no-pager -o cat | tail -5
EOS
}

watch(){
 local minutes="${1:-15}" since; since="$("${SSH[@]}" "date '+%F %T'")"
 echo "watching from $since for $minutes minutes"
 for ((i=0;i<minutes/3;i++)); do
  sleep 180
  "${SSH[@]}" "echo \$(date +%H:%M) \$(readlink /opt/muse/console/current | sed s,releases/,,) \$(systemctl is-active muse-console) restarts=\$(systemctl show -p NRestarts --value muse-console) errors=\$(journalctl -u muse-console --since '$since' --no-pager -o cat -p err | grep -c .) public=\$(curl -s -o /dev/null -w %{http_code} https://muse.aigc-pipeline.cn/console/download)" || echo "$(date +%H:%M) server did not answer"
 done
}

case "${1:-}" in
 stage) stage "${2:?commit}";; switch) switch "${2:?commit}";; rollback) rollback;; check) check;; watch) watch "${2:-15}";;
 connectors-on) connectors true;; connectors-off) connectors false;;
 *) echo "usage: $0 stage <commit> | switch <commit> | rollback | check | watch [minutes] | connectors-on | connectors-off" >&2; exit 2;;
esac
