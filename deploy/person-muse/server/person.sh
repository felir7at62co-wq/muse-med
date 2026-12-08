#!/bin/bash
# Open, start, publish or withdraw one person's own Muse on the cloud server. Run as root from an unpacked copy of
# the repository (git archive of the reviewed commit). Never prints environment values, tokens, cookies or journal
# lines; never touches muse-cloud.service or the account gateway.
#
#   person.sh check    <handle> <port>                        read-only preconditions
#   person.sh prepare  <handle> <port> <Feishu name> [dept]   system user, directory, profile, config, units (nothing started)
#   person.sh start    <handle>                               host, self-test inside it, cookie, front door on loopback
#   person.sh publish                                         add /me/ to nginx, test, reload; enable the units at boot
#   person.sh status                                          people, ports and the account each host is locked to
#   person.sh claim    <handle> <Feishu name> [dept]          change who may lock a host that is not locked yet
#   person.sh unlock   <handle>                               forget the account a host is locked to (next match claims it)
#   person.sh rollback <handle>                               stop that person's host; take /me/ off nginx when nobody is left
#
# <handle> names the person's host (lowercase letters, digits, hyphens, e.g. libaogang). The host is locked to the
# first signed-in Muse account whose gateway profile has exactly <Feishu name> and belongs to the company directory
# (and to [dept], when given); nobody else can enter it before or after. No account id or account store is needed.
set -euo pipefail

KIT=$(cd "$(dirname "$0")/.." && pwd)               # deploy/person-muse
REPO=$(cd "$KIT/../.." && pwd)
NODE_DIR=/opt/muse/cloud/runtime/node-v24.21.0
NODE=$NODE_DIR/bin/node
CLOUD_CONFIG=/opt/muse/cloud/config/cloud.patch.yml
PERSON_ROOT=/opt/muse/person                         # read-only for hosts: person.patch.yml, people/<handle>.patch.yml
STATE_ROOT=/var/lib/muse-person
ETC=/etc/muse-person                                 # root-only: <handle>.env, <handle>.claim.json, people.tsv, fence.nft
WEB_ETC=/etc/muse-person-web
WEB_CONFIG=$WEB_ETC/config.json
WEB_PORT=19596
BINDINGS=/var/lib/muse-person-web/bindings.json      # handle -> account id, written by the front door
CENTRAL_CONFIG=/etc/muse-central-web/config-v3.json
NGINX_SITE=/etc/nginx/sites-available/muse.aigc-pipeline.cn.conf
NGINX_CENTRAL_INCLUDE='include /etc/nginx/muse-central-web.locations.conf;'
NGINX_PERSON_FILE=/etc/nginx/muse-person-web.locations.conf
NGINX_PERSON_INCLUDE="include $NGINX_PERSON_FILE;"
PUBLIC_IP="${MUSE_PUBLIC_IP:-}"                     # the address muse.aigc-pipeline.cn points at; the fence and its self-test need it
TAILNET_TARGET="${MUSE_TAILNET_TARGET:-}"           # host:port of a service on the private network that the fence must keep a person away from
LAN_TARGET="${MUSE_LAN_TARGET:-}"                   # host:port of a service on the local network that the fence must keep a person away from
UID_MIN=61000; UID_MAX=61999
LOCK=/run/lock/muse-cloud-deploy.lock
export PATH=$NODE_DIR/bin:/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin
umask 022

say() { printf '== %s %s\n' "$(TZ=Asia/Shanghai date +%H:%M:%S)" "$*"; }
die() { printf 'STOP: %s\n' "$*" >&2; exit 1; }
[ "$(id -u)" = 0 ] || die "run as root"

cmd=${1:-}; ID=${2:-}; PORT=${3:-}; CLAIM_NAME=${4:-}; CLAIM_DEPARTMENT=${5:-}
valid_id() { [[ "$ID" =~ ^[a-z][a-z0-9-]{1,23}$ ]] || die "handle must be 2-24 lowercase letters, digits or hyphens, starting with a letter"; }
valid_port() { [[ "$PORT" =~ ^19[89][0-9][0-9]$ ]] && [ "$PORT" -ge 19801 ] && [ "$PORT" -le 19899 ] || die "port must be 19801-19899"; }
USER_NAME() { printf 'muse-p-%s' "$ID"; }
port_in_use() { ss -ltnH | awk '{print $4}' | grep -qE "[:.]$1\$"; }

# Central's live release, read from its unit environment (paths only).
live_release() {
  systemctl show muse-cloud.service -p Environment --value | python3 -c '
import shlex, sys
for item in shlex.split(sys.stdin.read()):
    key, _, value = item.partition("=")
    if key == "MUSE_CLOUD_RELEASE": print(value)'
}

# Copy the named path settings from Central's unit; each must be a path under the runtime tree or /usr.
copied_env() {
  systemctl show muse-cloud.service -p Environment --value | python3 -c '
import re, shlex, sys
wanted = {"DSH_PRIMARY_RUNTIME", "DSH_FFMPEG_PATH", "DSH_FFPROBE_PATH", "MUSE_OCR_PYTHON_PATH", "MUSE_DOUYIN_PYTHON_PATH", "DSH_TELEMETRY_DISABLED"}
for item in shlex.split(sys.stdin.read()):
    key, _, value = item.partition("=")
    if key not in wanted: continue
    ok = re.fullmatch(r"(1|0|true|false)", value) if key == "DSH_TELEMETRY_DISABLED" else \
        re.fullmatch(r"(/opt/muse/cloud/runtime/|/usr/)[A-Za-z0-9._/+-]+", value)
    if not ok: sys.exit("unexpected value for " + key)
    print(key + "=" + value)'
}

with_lock() { exec 9>"$LOCK"; flock -n 9 || die "another deploy holds $LOCK"; }

# A directory root creates or keeps: never a symbolic link, owned by $2, mode $3. Its parent is root-owned, so the
# person cannot swap it between this check and the chmod.
real_dir() {
  local path=$1 owner=$2 mode=$3
  [ ! -L "$path" ] || die "$path is a symbolic link"
  if [ -e "$path" ]; then
    [ -d "$path" ] || die "$path is not a directory"
    [ "$(stat -c %U "$path")" = "$owner" ] || die "$path is not owned by $owner"
    chmod "$mode" "$path"
  else
    install -d -m "$mode" -o "$owner" -g "$owner" "$path"
  fi
}

# Run a command as the person's user with a clean environment. Root never reads, writes or follows anything inside
# the person's directory itself: the person's Bots can place links there.
as_user() {
  local user=$1 home=$2; shift 2
  runuser -u "$user" -- env -i HOME="$home" PATH="$NODE_DIR/bin:/usr/bin:/bin" LANG=C.UTF-8 "$@"
}

# ---------- registry of people: id uid port ----------
REGISTRY=$ETC/people.tsv
registered() { [ -f "$REGISTRY" ] && awk -v id="$1" '$1 == id' "$REGISTRY" | grep -q .; }

write_fence() {
  [ -n "$PUBLIC_IP" ] || die "set MUSE_PUBLIC_IP to the server's public address (the one muse.aigc-pipeline.cn points at); the fence rules name it"
  python3 - "$REGISTRY" "$PUBLIC_IP" "$UID_MIN" "$UID_MAX" > "$ETC/fence.nft.new" <<'PY'
import sys
registry, public_ip, uid_min, uid_max = sys.argv[1:]
rows = [line.split() for line in open(registry, encoding="ascii") if line.strip()]
own = "\n".join(f"    meta skuid {uid} ip daddr 127.0.0.1 tcp dport {port} accept" for _, uid, port in rows)
print(f"""# Generated by deploy/person-muse/server/person.sh from {registry}; edit the registry, not this file.
# Processes of person hosts (uid {uid_min}-{uid_max}) reach the internet and muse.aigc-pipeline.cn:443 only:
# no loopback service, no private network, no tailnet, no other port on this server.
table inet muse_person_fence
delete table inet muse_person_fence
table inet muse_person_fence {{
  chain output {{
    type filter hook output priority 0; policy accept;
    meta skuid {uid_min}-{uid_max} jump person
  }}
  chain person {{
    ct state established,related accept
{own}
    ip daddr {public_ip} tcp dport 443 accept
    ip daddr {{ 0.0.0.0/8, 10.0.0.0/8, 100.64.0.0/10, 127.0.0.0/8, 169.254.0.0/16, 172.16.0.0/12, 192.168.0.0/16, 224.0.0.0/4, {public_ip} }} counter drop
    ip6 daddr {{ ::1, fc00::/7, fe80::/10, ff00::/8 }} counter drop
    accept
  }}
}}""")
PY
  nft -c -f "$ETC/fence.nft.new" || die "generated fence does not parse"
  mv "$ETC/fence.nft.new" "$ETC/fence.nft"; chmod 600 "$ETC/fence.nft"
}

# Person hosts Require= the fence unit, so restarting that unit would restart every person's Muse; load the rules
# in place instead (the file deletes and recreates its table in one transaction).
reload_fence() {
  if systemctl is-active -q muse-person-fence.service; then nft -f "$ETC/fence.nft"; else systemctl start muse-person-fence.service; fi
}

write_web_config() {
  python3 - "$REGISTRY" "$CENTRAL_CONFIG" "$WEB_PORT" "$ETC" "$BINDINGS" > "$WEB_CONFIG.new" <<'PY'
import json, sys
registry, central_path, port, etc, bindings = sys.argv[1:]
central = json.load(open(central_path, encoding="utf-8"))
rows = [line.split() for line in open(registry, encoding="ascii") if line.strip()]
config = {
    "publicOrigin": central["publicOrigin"],
    "accountsOrigin": central["accountsOrigin"],
    "ownerAccountId": central["ownerAccountId"],
    "mount": "/me", "title": "我的 Muse", "ownerPath": "/central/",
    "port": int(port),
    "bindingsFile": bindings,
    "people": {handle: {"backendOrigin": f"http://127.0.0.1:{pport}", "backendCookieFile": f"/run/muse-person-web-auth/{handle}",
                        "claim": json.load(open(f"{etc}/{handle}.claim.json", encoding="utf-8"))}
               for handle, _, pport in rows},
}
print(json.dumps(config, ensure_ascii=False, indent=2))
PY
  chown root:muse-person-web "$WEB_CONFIG.new"; chmod 640 "$WEB_CONFIG.new"; mv "$WEB_CONFIG.new" "$WEB_CONFIG"
}

# Write /etc/muse-person/<handle>.claim.json: the Feishu name (and optional department) the first sign-in must have.
write_claim() {
  python3 -I - "$ETC/$ID.claim.json" "$1" "${2:-}" <<'PY' || die "the Feishu name and department must be 1-64 characters without control characters, quotes, <, >, & or /"
import json, os, re, sys
path, name, department = sys.argv[1:]
text = re.compile(r"[^\x00-\x1f<>&\"'/]{1,64}")
if not text.fullmatch(name) or (department and not text.fullmatch(department)): sys.exit(1)
claim = {"name": name, **({"department": department} if department else {})}
with open(path + ".new", "w", encoding="utf-8") as out: json.dump(claim, out, ensure_ascii=False)
os.chmod(path + ".new", 0o600); os.replace(path + ".new", path)
PY
}

# ---------- check ----------
do_check() {
  valid_id; valid_port
  local release; release=$(live_release)
  [ -d "$release" ] && [[ "$release" == /opt/muse/cloud/releases/* ]] || die "cannot read Central's live release"
  [ -d "/opt/muse/cloud/plugin-archives/$(basename "$release")" ] || die "plugin archives of $release missing"
  [ -x "$NODE" ] && [ -f "$CLOUD_CONFIG" ] && [ -f "$CENTRAL_CONFIG" ] || die "runtime, cloud.patch.yml or Central config missing"
  ! grep -qiE 'secret|password|token|apikey|api_key' "$CLOUD_CONFIG" || die "cloud.patch.yml now names a secret; review before sharing it with person hosts"
  copied_env > /dev/null || die "Central's path settings are not plain paths"
  if registered "$ID"; then
    echo "already registered: $(awk -v id="$ID" '$1 == id' "$REGISTRY")"
  else
    if port_in_use "$PORT"; then die "port $PORT is in use"; fi
    if awk -v port="$PORT" '$3 == port' "$REGISTRY" 2> /dev/null | grep -q .; then die "port $PORT belongs to another person"; fi
  fi
  if port_in_use "$WEB_PORT" && ! systemctl is-active -q muse-person-web; then die "front door port $WEB_PORT is in use"; fi
  grep -qF "$NGINX_CENTRAL_INCLUDE" "$NGINX_SITE" || die "cannot find the /central/ include in $NGINX_SITE"
  command -v nft runuser useradd curl flock nsenter setpriv > /dev/null || die "missing tools"
  [ "$(systemctl --version | awk 'NR == 1 {print $2}')" -ge 249 ] || die "systemd 249 or later is needed for SocketBindAllow"
  [ "$(stat -fc %T /sys/fs/cgroup)" = cgroup2fs ] || die "cgroup v2 is needed"
  # The fence allows the internet; a global IPv6 address on this server would let a person reach its own services over it.
  if ip -6 -o addr show scope global | awk '{print $4}' | grep -viE '^f[cd]' | grep -q .; then die "this server has a global IPv6 address; add it to the fence first"; fi
  # Name resolution must not need a resolver on loopback or in a blocked private range.
  python3 -I - <<'PY' || die "a system resolver is in a range the fence blocks"
import ipaddress, re
blocked = [ipaddress.ip_network(n) for n in ("0.0.0.0/8", "10.0.0.0/8", "100.64.0.0/10", "127.0.0.0/8", "169.254.0.0/16", "172.16.0.0/12", "192.168.0.0/16")]
servers = re.findall(r"^nameserver\s+(\S+)", open("/etc/resolv.conf").read(), re.M)
bad = [s for s in servers if any(ipaddress.ip_address(s) in n for n in blocked if ipaddress.ip_address(s).version == n.version)]
if not servers or bad: raise SystemExit(1)
PY
  echo "live release: $release"
  echo "memory available: $(awk '/MemAvailable/ {printf "%.1f GB", $2/1048576}' /proc/meminfo)"
  echo "person hosts registered: $( [ -f "$REGISTRY" ] && grep -c . "$REGISTRY" || echo 0)"
  echo "check passed"
}

# ---------- prepare ----------
do_prepare() {
  do_check; with_lock
  local release archives user uid home profile
  release=$(live_release); archives=/opt/muse/cloud/plugin-archives/$(basename "$release")
  user=$(USER_NAME); home=$STATE_ROOT/$ID/home; profile=$home/profiles/muse
  install -d -m 0700 -o root -g root "$ETC"; install -d -m 0755 -o root -g root "$PERSON_ROOT" "$PERSON_ROOT/people" "$PERSON_ROOT/web"

  say "system user $user"
  if id -u "$user" > /dev/null 2>&1; then uid=$(id -u "$user")
  else
    uid=$UID_MIN; while getent passwd "$uid" > /dev/null || getent group "$uid" > /dev/null; do uid=$((uid + 1)); done
    [ "$uid" -le "$UID_MAX" ] || die "no free uid in $UID_MIN-$UID_MAX"
    groupadd --system --gid "$uid" "$user"
    useradd --system --uid "$uid" --gid "$uid" --home-dir "$home" --no-create-home --shell /usr/sbin/nologin --comment "Muse person $ID" "$user"
  fi
  [ "$uid" -ge "$UID_MIN" ] && [ "$uid" -le "$UID_MAX" ] || die "$user has uid $uid outside the fenced range"

  say "directories (root makes only the top two levels; everything inside is done as $user)"
  real_dir "$STATE_ROOT" root 0755
  real_dir "$STATE_ROOT/$ID" "$user" 0700
  if systemctl is-active -q "muse-person@$ID.service"; then die "muse-person@$ID is running; stop it before preparing again"; fi
  as_user "$user" "$home" mkdir -p "$home/profiles" "$STATE_ROOT/$ID/workspace" "$STATE_ROOT/$ID/cache"
  as_user "$user" "$home" chmod 700 "$home" "$home/profiles" "$STATE_ROOT/$ID/workspace" "$STATE_ROOT/$ID/cache"

  say "profile $profile (fresh: nothing from Central's profile or home), laid out by $user"
  install -m 0644 -o root -g root "$KIT/server/person-profile.mts" "$PERSON_ROOT/person-profile.mts"
  as_user "$user" "$home" sh -c '[ ! -e "$1" ] || [ -f "$1/.release" ]' _ "$profile" || die "$profile exists and was not made by person.sh"
  # The profile's cordis.patch.yml holds the person's own settings; carry it into the new layout (read as $user).
  as_user "$user" "$home" sh -c 'rm -f "$2"; if [ -f "$1/cordis.patch.yml" ]; then cp "$1/cordis.patch.yml" "$2"; fi' _ "$profile" "$home/.settings-layer.keep"
  (cd "$release" && as_user "$user" "$home" env RELEASE="$release" ARCHIVES="$archives" PROJECT_DIR="$profile" \
     "$NODE" --import tsx/esm "$PERSON_ROOT/person-profile.mts")
  as_user "$user" "$home" sh -c 'if [ -f "$2" ]; then mv "$2" "$1/cordis.patch.yml"; echo "kept the settings layer"; fi' _ "$profile" "$home/.settings-layer.keep"
  as_user "$user" "$home" python3 -I - "$profile" <<'PY'
import os, sys
root = sys.argv[1]
for base, dirs, files in os.walk(root):
    for name in dirs + files:
        path = os.path.join(base, name)
        if os.path.islink(path):
            target = os.readlink(path)
            if target == root or target.startswith(root + '/'):
                os.unlink(path); os.symlink(os.path.relpath(target, os.path.dirname(path)), path)
PY
  as_user "$user" "$home" sh -c 'printf "%s\n" "$2" > "$1/.release" && chmod 700 "$1"' _ "$profile" "$(basename "$release")"
  local counts total broken outside
  counts=$(as_user "$user" "$home" sh -c 'printf "%s %s %s\n" "$(find "$1" -type l | wc -l)" "$(find "$1" -xtype l | wc -l)" \
    "$(find "$1" -type l -lname "/*" ! -lname "$2/*" ! -lname "$3/*" | wc -l)"' _ "$profile" "$release" "$archives")
  read -r total broken outside <<< "$counts"
  echo "links=$total broken=$broken outside-release=$outside"
  [ "$broken" = 0 ] && [ "$outside" = 0 ] || die "profile has bad links"

  say "config (paths only)"
  install -m 0644 -o root -g root "$KIT/person.patch.yml" "$PERSON_ROOT/person.patch.yml"
  cat > "$PERSON_ROOT/people/$ID.patch.yml" <<YML
# Generated by person.sh for person $ID.
- id: webserver
  disabled: false
  config:
    host: 127.0.0.1
    port: $PORT
    compression: gzip
    compressionLevel: 1
    compressionThresholdBytes: 1024
YML
  chmod 644 "$PERSON_ROOT/people/$ID.patch.yml"
  {
    echo "HOME=$home"; echo "MUSE_HOME=$home"; echo "DSH_HOME=$home"
    echo "XDG_CACHE_HOME=$STATE_ROOT/$ID/cache"
    echo "MUSE_CLOUD_RELEASE=$release"
    echo "MUSE_BASE_URL=https://muse.aigc-pipeline.cn"
    echo "PATH=$NODE_DIR/bin:/usr/local/bin:/usr/bin:/bin"
    copied_env
  } > "$ETC/$ID.env.new"
  chmod 600 "$ETC/$ID.env.new"; mv "$ETC/$ID.env.new" "$ETC/$ID.env"

  say "claim: who may lock this host"
  if [ -n "$CLAIM_NAME" ]; then write_claim "$CLAIM_NAME" "$CLAIM_DEPARTMENT"; fi
  [ -s "$ETC/$ID.claim.json" ] || die "give the person's Feishu name: person.sh prepare $ID $PORT <Feishu name> [department]"
  echo "claim: $(cat "$ETC/$ID.claim.json")"

  say "units"
  install -m 0644 "$KIT/muse-person@.service" "$KIT/muse-person-fence.service" "$KIT/muse-person-web.service" \
    "$KIT/muse-person-backend-cookie.service" "$KIT/muse-person-backend-cookie.timer" /etc/systemd/system/
  install -m 0644 "$KIT/muse-person-web.tmpfiles.conf" /etc/tmpfiles.d/muse-person-web.conf
  install -d -m 0755 "/etc/systemd/system/muse-person@$ID.service.d"
  cat > "/etc/systemd/system/muse-person@$ID.service.d/release.conf" <<UNIT
# Release $(basename "$release") for person $ID (written by person.sh; Central runs the same release).
[Service]
BindReadOnlyPaths=$release $archives
SocketBindAllow=tcp:$PORT
ExecStart=$NODE $release/apps/cli/lib/bin.js --profile muse --patch $release/apps/desktop-host/config/desktop.cordis.patch.yml --patch $CLOUD_CONFIG --patch $PERSON_ROOT/person.patch.yml --patch $PERSON_ROOT/people/$ID.patch.yml --no-open --host 127.0.0.1 --port $PORT
UNIT

  say "registry, fence and front door config"
  touch "$REGISTRY"; chmod 600 "$REGISTRY"
  awk -v id="$ID" '$1 != id' "$REGISTRY" > "$REGISTRY.new"; printf '%s %s %s\n' "$ID" "$uid" "$PORT" >> "$REGISTRY.new"; mv "$REGISTRY.new" "$REGISTRY"
  write_fence
  id -u muse-person-web > /dev/null 2>&1 || useradd --system --user-group --no-create-home --home-dir /nonexistent --shell /usr/sbin/nologin muse-person-web
  install -d -m 0750 -o root -g muse-person-web "$WEB_ETC"
  install -m 0640 -o root -g muse-person-web "$REPO/services/muse-accounts/central-web.mjs" "$PERSON_ROOT/web/central-web.mjs"
  install -m 0640 -o root -g root "$REPO/services/muse-accounts/deployment/central-web/refresh-backend-cookie.py" "$PERSON_ROOT/web/refresh-backend-cookie.py"
  chown root:muse-person-web "$PERSON_ROOT/web"; chmod 0750 "$PERSON_ROOT/web"
  write_web_config
  install -m 0644 "$KIT/nginx.person-web.conf" "$NGINX_PERSON_FILE"
  systemctl daemon-reload

  say "composed configuration as $user"
  local out=$ETC/$ID.dump.txt
  local -a envs; mapfile -t envs < "$ETC/$ID.env"
  as_user "$user" "$home" sh -c 'cd "$1" && shift && exec "$@"' _ "$STATE_ROOT/$ID/workspace" env "${envs[@]}" "$NODE" "$release/apps/cli/lib/bin.js" --profile muse \
     --patch "$release/apps/desktop-host/config/desktop.cordis.patch.yml" --patch "$CLOUD_CONFIG" --patch "$PERSON_ROOT/person.patch.yml" \
     --patch "$PERSON_ROOT/people/$ID.patch.yml" --dump-config > "$out" 2> "$out.err" || { tail -5 "$out.err" | sed -E 's/(token|key|secret)[^ ]*/\1<masked>/Ig'; die "dump-config failed"; }
  chmod 600 "$out" "$out.err"
  python3 - "$out" "$PORT" <<'PY'
import re, sys
text, port = open(sys.argv[1], encoding="utf-8").read(), sys.argv[2]
feishu = re.search(r"id: feishu-channel\n((?:\s{2,}.*\n){0,3})", text)
bad = [name for name, ok in {
    "muse-desktop-office row": "id: muse-desktop-office" in text,
    "cloud-skills dir": "cloud-skills" in text,
    "loopback port": f"port: {port}" in text,
    "no Central Feishu mapping": "im_975ad889" not in text,
    "feishu-channel disabled": bool(feishu) and "disabled: true" in feishu.group(1),
}.items() if not ok]
print("rows (id: lines):", len(re.findall(r"\bid:", text)))
if bad: sys.exit("composition problems: " + ", ".join(bad))
print("composition ok")
PY
  echo "prepared $ID (uid $uid, port $PORT); next: person.sh start $ID"
}

# ---------- start ----------
# Run a command the way the person's host runs: inside its mount namespace and cgroup (so its sandbox, hidden paths
# and SocketBind rules apply), as its user, without privileges.
inside() {
  local unit="muse-person@$ID.service" pid cg uid
  pid=$(systemctl show -p MainPID --value "$unit"); cg=$(systemctl show -p ControlGroup --value "$unit"); uid=$(id -u "$(USER_NAME)")
  [ "$pid" -gt 0 ] && [ -n "$cg" ] || die "$unit is not running"
  ( echo "$BASHPID" > "/sys/fs/cgroup$cg/cgroup.procs" && exec nsenter -t "$pid" -m -- setpriv --reuid="$uid" --regid="$uid" --clear-groups --no-new-privs -- "$@" )
}
do_start() {
  valid_id; registered "$ID" || die "$ID is not prepared"; with_lock
  local user port; user=$(USER_NAME); port=$(awk -v id="$ID" '$1 == id {print $3}' "$REGISTRY")
  systemd-tmpfiles --create /etc/tmpfiles.d/muse-person-web.conf
  say "fence"; reload_fence; nft list table inet muse_person_fence > /dev/null
  say "host muse-person@$ID on 127.0.0.1:$port"
  systemctl start "muse-person@$ID.service"
  for _ in $(seq 1 90); do port_in_use "$port" && break; systemctl is-active -q "muse-person@$ID.service" || break; sleep 2; done
  port_in_use "$port" || { systemctl status "muse-person@$ID.service" --no-pager -n 0 || true; die "host did not open its port (journalctl -u muse-person@$ID holds a login URL: filter it)"; }

  say "self-test inside muse-person@$ID (its mount namespace, its cgroup, its user)"
  [ -n "$PUBLIC_IP" ] && [ -n "$TAILNET_TARGET" ] && [ -n "$LAN_TARGET" ] || die "set MUSE_PUBLIC_IP (the address muse.aigc-pipeline.cn points at), MUSE_TAILNET_TARGET and MUSE_LAN_TARGET (host:port of a private-network and a local-network service); the self-test tries to reach each from inside the host"
  local code target found
  for target in 127.0.0.1:19389 127.0.0.1:19743 127.0.0.1:19586 "$TAILNET_TARGET" "$LAN_TARGET" "$PUBLIC_IP:80"; do
    # Each target is a listening service, so a completed connection means the fence is open.
    if inside python3 -I -c 'import socket,sys; h,p=sys.argv[1].rsplit(":",1); socket.create_connection((h,int(p)),timeout=4).close()' "$target" 2> /dev/null; then
      die "fence lets $user reach $target"
    fi
    echo "connect blocked: $target"
  done
  for target in 127.0.0.1:19389 127.0.0.1:19899 0.0.0.0:19899; do
    # Only the person's own port may be bound; anything else must be refused with a permission error.
    inside python3 -I -c '
import errno, socket, sys
h, p = sys.argv[1].rsplit(":", 1)
s = socket.socket()
try: s.bind((h, int(p)))
except PermissionError: sys.exit(0)
except OSError as e: sys.exit(3 if e.errno == errno.EADDRINUSE else 2)
sys.exit(1)' "$target" || die "$user could bind $target (or the bind failed for another reason)"
    echo "bind refused: $target"
  done
  inside getent hosts muse.aigc-pipeline.cn > /dev/null || die "$user cannot resolve muse.aigc-pipeline.cn"
  code=$(inside curl -sS -m 10 -o /dev/null -w '%{http_code}' https://muse.aigc-pipeline.cn/login || true)
  [[ "$code" =~ ^[234][0-9][0-9]$ ]] || die "$user cannot reach https://muse.aigc-pipeline.cn (got '$code')"
  echo "reachable: https://muse.aigc-pipeline.cn ($code)"
  ! inside test -e /run/dbus/system_bus_socket || die "the system bus is visible to $user"
  found=$(inside nice -n 19 find /etc /run -xdev \( -path /etc/ssl/certs -o -path /etc/ca-certificates -o -path /etc/pki -o -path /etc/pam.d -o -path /etc/security \) -prune -o \
    -type f -readable \( -iname '*secret*' -o -iname '*token*' -o -iname '*credential*' -o -iname '*password*' -o -iname '*.env' \
    -o -iname '*.key' -o -iname '*_key' -o -iname '*.pem' -o -iname 'id_rsa*' -o -iname 'id_ed25519*' -o -iname '*.p12' \) ! -iname '*.pub' -print 2> /dev/null || true)
  if [ -n "$found" ]; then
    echo "files under /etc and /run that $user can read and whose names look like keys:"; printf '%s\n' "$found"
    [ "${PERSON_ACCEPT_READABLE:-}" = 1 ] || die "review the list above; rerun with PERSON_ACCEPT_READABLE=1 once each file is known to hold no secret"
  else
    echo "no key-like readable files under /etc and /run"
  fi
  echo "unix sockets $user may connect to under /run:"; inside find /run -xdev -type s -writable -print 2> /dev/null | sed 's/^/  /' || true
  echo "memory: $(systemctl show "muse-person@$ID.service" -p MemoryCurrent --value | awk '{printf "%.0f MB", $1/1048576}')"

  say "front door"
  systemctl start muse-person-backend-cookie.service
  [ -s "/run/muse-person-web-auth/$ID" ] || die "no host cookie for $ID"
  systemctl enable --now muse-person-backend-cookie.timer
  systemctl restart muse-person-web.service
  for _ in $(seq 1 20); do port_in_use "$WEB_PORT" && break; sleep 1; done
  code=$(curl -sS -m 5 -o /dev/null -w '%{http_code}' "http://127.0.0.1:$WEB_PORT/me/")
  [ "$code" = 200 ] || die "front door answered $code for an anonymous /me/"
  code=$(curl -sS -m 5 -o /dev/null -w '%{http_code}' "http://127.0.0.1:$WEB_PORT/me/bundle.js")
  [ "$code" = 303 ] || die "front door answered $code for an anonymous asset"
  echo "started $ID; next: person.sh publish"
}

# ---------- publish ----------
do_publish() {
  with_lock
  [ -s "$REGISTRY" ] || die "nobody is registered"
  systemctl is-active -q muse-person-web.service || die "front door is not running"
  if ! grep -qF "$NGINX_PERSON_INCLUDE" "$NGINX_SITE"; then
    say "nginx: add /me/ next to /central/"
    cp -p "$NGINX_SITE" "$ETC/nginx-site.before-person-web"
    python3 - "$NGINX_SITE" "$NGINX_CENTRAL_INCLUDE" "$NGINX_PERSON_INCLUDE" <<'PY'
import sys
path, central, person = sys.argv[1:]
text = open(path, encoding="utf-8").read()
assert text.count(central) == 1, "expected one /central/ include"
lines = text.split("\n")
index = next(i for i, line in enumerate(lines) if central in line)
indent = lines[index][:len(lines[index]) - len(lines[index].lstrip())]
lines.insert(index + 1, indent + person)
open(path, "w", encoding="utf-8").write("\n".join(lines))
PY
    if ! nginx -t > /dev/null 2>&1; then cp -p "$ETC/nginx-site.before-person-web" "$NGINX_SITE"; die "nginx -t failed; site file restored"; fi
    systemctl reload nginx
  fi
  local code
  code=$(curl -sS -m 10 --resolve muse.aigc-pipeline.cn:443:127.0.0.1 -o /dev/null -w '%{http_code}' https://muse.aigc-pipeline.cn/me/)
  [ "$code" = 200 ] || die "https://muse.aigc-pipeline.cn/me/ answered $code"
  code=$(curl -sS -m 10 --resolve muse.aigc-pipeline.cn:443:127.0.0.1 -o /dev/null -w '%{http_code}' https://muse.aigc-pipeline.cn/central/)
  [ "$code" = 200 ] || die "/central/ answered $code after the reload"
  systemctl enable muse-person-fence.service muse-person-web.service
  while read -r pid _ _; do systemctl enable "muse-person@$pid.service"; done < "$REGISTRY"
  echo "published: https://muse.aigc-pipeline.cn/me/ (/central/ still answers)"
}

# ---------- status / unlock ----------
# The lock record lives in the front door's own directory. Root only ever reads or writes it as muse-person-web, so a
# link placed there by a compromised front door reaches nothing that user could not reach already.
bindings_json() {
  runuser -u muse-person-web -- env -i PATH=/usr/bin:/bin python3 -I -c '
import json, os, sys
try:
    fd = os.open(sys.argv[1], os.O_RDONLY | os.O_NOFOLLOW)
except FileNotFoundError:
    print("{}"); sys.exit(0)
with os.fdopen(fd, encoding="utf-8") as source: print(json.dumps(json.load(source)))' "$BINDINGS"
}

do_status() {
  [ -s "$REGISTRY" ] || { echo "nobody is registered"; return; }
  local bound; bound=$(bindings_json) || die "cannot read $BINDINGS"
  python3 - "$REGISTRY" "$bound" "$ETC" <<'PY'
import json, sys
registry, bound, etc = sys.argv[1:]
bound = json.loads(bound)
for line in open(registry, encoding="ascii"):
    if not line.strip(): continue
    handle, uid, port = line.split()
    claim = json.load(open(f"{etc}/{handle}.claim.json", encoding="utf-8"))
    print(f"{handle} uid={uid} port={port} claim={json.dumps(claim, ensure_ascii=False)} locked-to={bound.get(handle, '(nobody yet)')}")
PY
  for unit in muse-person-fence muse-person-web; do echo "$unit: $(systemctl is-active "$unit" 2> /dev/null || true)"; done
}

# Change who may lock a host that is not locked yet (for example a department the company directory names differently).
do_claim() {
  valid_id; registered "$ID" || die "$ID is not registered"; with_lock
  local name=${PORT:-} department=${CLAIM_NAME:-}   # person.sh claim <handle> <Feishu name> [department]
  [ -n "$name" ] || die "give the Feishu name: person.sh claim $ID <Feishu name> [department]"
  local bound; bound=$(bindings_json) || die "cannot read $BINDINGS"
  if python3 -c 'import json,sys; sys.exit(0 if sys.argv[2] in json.loads(sys.argv[1]) else 1)' "$bound" "$ID"; then
    die "$ID is already locked; person.sh unlock $ID first if the lock is wrong"
  fi
  write_claim "$name" "$department"
  write_web_config
  if systemctl is-active -q muse-person-web.service; then systemctl restart muse-person-web.service; fi
  echo "claim for $ID: $(cat "$ETC/$ID.claim.json")"
}

do_unlock() {
  valid_id; registered "$ID" || die "$ID is not registered"; with_lock
  say "unlock $ID (the next matching sign-in locks it again)"
  # Stop the front door first so it cannot write a binding between this read and the replace.
  systemctl stop muse-person-web.service
  runuser -u muse-person-web -- env -i PATH=/usr/bin:/bin python3 -I - "$BINDINGS" "$ID" <<'PY' || { systemctl start muse-person-web.service; die "unlock failed; the record is unchanged"; }
import json, os, sys
path, handle = sys.argv[1:]
try:
    fd = os.open(path, os.O_RDONLY | os.O_NOFOLLOW)
except FileNotFoundError:
    print("was locked to: (nobody)"); sys.exit(0)
with os.fdopen(fd, encoding="utf-8") as source: bound = json.load(source)
print("was locked to:", bound.pop(handle, "(nobody)"))
temporary = path + ".unlock"
try: os.unlink(temporary)
except FileNotFoundError: pass
fd = os.open(temporary, os.O_WRONLY | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW, 0o600)
with os.fdopen(fd, "w", encoding="utf-8") as out: json.dump(bound, out, indent=2); out.write("\n")
os.replace(temporary, path)
PY
  systemctl start muse-person-web.service
}

# ---------- rollback ----------
do_rollback() {
  valid_id; with_lock
  say "stop muse-person@$ID (its data stays in $STATE_ROOT/$ID)"
  systemctl disable --now "muse-person@$ID.service" 2> /dev/null || true
  if registered "$ID"; then
    awk -v id="$ID" '$1 != id' "$REGISTRY" > "$REGISTRY.new"; mv "$REGISTRY.new" "$REGISTRY"
    rm -f "/run/muse-person-web-auth/$ID"
  fi
  if [ -s "$REGISTRY" ]; then
    write_web_config; write_fence; reload_fence; systemctl restart muse-person-web.service
    echo "front door now serves: $(cut -d' ' -f1 "$REGISTRY" | tr '\n' ' ')"
    return
  fi
  if grep -qF "$NGINX_PERSON_INCLUDE" "$NGINX_SITE"; then
    say "nginx: remove /me/"
    cp -p "$NGINX_SITE" "$ETC/nginx-site.before-person-web-rollback"
    python3 - "$NGINX_SITE" "$NGINX_PERSON_INCLUDE" <<'PY'
import sys
path, person = sys.argv[1:]
lines = open(path, encoding="utf-8").read().split("\n")
open(path, "w", encoding="utf-8").write("\n".join(line for line in lines if line.strip() != person))
PY
    nginx -t > /dev/null 2>&1 || { cp -p "$ETC/nginx-site.before-person-web-rollback" "$NGINX_SITE"; die "nginx -t failed; site file restored"; }
    systemctl reload nginx
  fi
  systemctl disable --now muse-person-web.service muse-person-backend-cookie.timer 2> /dev/null || true
  systemctl disable --now muse-person-fence.service 2> /dev/null || true
  echo "withdrawn: nobody left on /me/; /central/ untouched (locks are kept in $BINDINGS)"
}

case $cmd in
  check) do_check ;;
  prepare) do_prepare ;;
  start) do_start ;;
  publish) do_publish ;;
  status) do_status ;;
  claim) do_claim ;;
  unlock) do_unlock ;;
  rollback) do_rollback ;;
  *) sed -n '2,19p' "$0"; exit 64 ;;
esac
