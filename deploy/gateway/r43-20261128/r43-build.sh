#!/bin/bash
# Build r43 = the live r42 release with services/muse-accounts and muse-libtv-cli.mjs taken from commit 75ff437b25, in a NEW release
# directory with a Studio of its own. Since r42 (106b56917e): Retry-After on a supplier out of money (6feab8931f), 剧变's request id
# kept with its own attempt (18b5d6aa16), a damaged feedback record skipped at start (8f1ecb9ede), and a 剧壳 drama created once per
# request id with its records in shell-creates.mjs's creates.sqlite (3c0712d5b8, started again by ce68e21002); the 剧壳 import fixes
# in that commit reach the import through its own timer (shell-import-timer.py), not through this release.
# Studio: the copied studio/backend-node and studio/frontweb/dist must equal r23's file by file; the backend's node_modules link into
# r5 becomes a real copy of r5's, checked file by file; no link under studio/ may leave the release; studio-config.json is r23's
# Studio settings with only backendRoot and webDistRoot moved into r43, checked as muse-gateway by the release's own loader.
# Root, on the server. Reads r23's Studio settings and r5's node_modules; never touches the live unit, its drop-ins, /etc, /var/lib,
# r5, r23 or the r42 release; never restarts anything.
#
# Inputs, uploaded by the gateway session into $OPS/incoming/ (made on the Mac, where git runs):
#   muse-accounts-75ff437b25.tar   git archive of services/muse-accounts at 75ff437b25
#   muse-libtv-cli-75ff437b25.tar  git archive of integrations/localminidrama/compatibility/muse-libtv-cli.mjs at 75ff437b25
#   SHA256SUMS                     shasum -a 256 of both tarballs
# Exact commands on the Mac (zsh):
#   R="/Users/Admin/工作间/aa muse-med dev"; O="$R/.artifacts/gateway-r43/ops/out"; C=75ff437b25
#   mkdir -p "$O" && git -C "$R" cat-file -e "$C^{commit}"
#   # C must contain r42's commit, or r42's gateway changes silently go back:
#   git -C "$R" merge-base --is-ancestor 106b56917e "$C" || exit 1
#   git -C "$R" archive --format=tar -o "$O/muse-accounts-$C.tar" "$C" services/muse-accounts
#   git -C "$R" archive --format=tar -o "$O/muse-libtv-cli-$C.tar" "$C" integrations/localminidrama/compatibility/muse-libtv-cli.mjs
#   cd "$O" && shasum -a 256 "muse-accounts-$C.tar" "muse-libtv-cli-$C.tar" > SHA256SUMS && cat SHA256SUMS
#
# Output: $NEW (renamed from $NEW.partial only when every step passed), $NEW/r43-manifest.sha256 (sha256 of every shipped file,
# paths relative to $NEW), $NEW/SOURCE_COMMIT, a copy of the manifest in $OPS, the file-level diff against r42 in $OPS/r43-diff.txt,
# $NEW/studio-config.json (0600, owned like r23's) and the sha256 of r23's Studio files in $OPS/r23-studio.sha256.
set -euo pipefail
OPS=/opt/muse/platform/operations/gateway-r43-20261128
R=/opt/muse/platform/releases
SRC=$R/20261128-r42                # the live release: r41.1's real files with muse-accounts from 106b56917e
LIVE=$R/20261128-r42
NEW=$R/20261128-r43
SUB=gateway/services/muse-accounts
LIBTV=gateway/integrations/localminidrama/compatibility/muse-libtv-cli.mjs
NODE=/opt/muse/runtime/node-v22.22.0-linux-x64/bin/node
R23=$R/20261115-r23-tool-finish     # MUSE_STUDIO_CONFIG names $R23/studio-config.json today (drop-in 99-muse-studio.conf)
R5_MODULES=$R/20261113-r5/studio/backend-node/node_modules    # where r23's and r42's backend-node/node_modules links point
BACKEND=studio/backend-node
WEB=studio/frontweb/dist
C=75ff437b25
C_FULL=75ff437b254d8abf7e9b8c1eea3b6a7d64911fb1
IN=$OPS/incoming
TAR_A=$IN/muse-accounts-$C.tar
TAR_L=$IN/muse-libtv-cli-$C.tar
PARTIAL=$NEW.partial
CREATED=0
cleanup() {
  rc=$?
  if [ "$rc" != 0 ] && [ "$CREATED" = 1 ] && [ "$PARTIAL" = "$R/20261128-r43.partial" ] && [ -d "$PARTIAL" ]; then
    rm -rf -- "$PARTIAL"; echo "build failed (exit $rc): removed $PARTIAL"
  fi
}
trap cleanup EXIT

[ "$(id -u)" = 0 ] || { echo "STOP: run as root"; exit 1; }
EXEC=$(systemctl show muse-minimal-accounts -p ExecStart --value)
case "$EXEC" in *"$LIVE/$SUB/gateway.mjs"*) ;; *) echo "STOP: the live ExecStart is not $LIVE"; exit 1;; esac
ENVS=$(systemctl show muse-minimal-accounts -p Environment --value)    # matched, never printed
case " $ENVS " in *" MUSE_STUDIO_CONFIG=$R23/studio-config.json "*) ;; *) echo "STOP: the unit's MUSE_STUDIO_CONFIG is not $R23/studio-config.json"; exit 1;; esac
unset ENVS
[ -f "$R23/studio-config.json" ] && [ ! -L "$R23/studio-config.json" ] && [ "$(stat -c %a "$R23/studio-config.json")" = 600 ] || { echo "STOP: $R23/studio-config.json is not a regular 0600 file"; exit 1; }
[ -d "$R5_MODULES" ] && [ ! -L "$R5_MODULES" ] || { echo "STOP: $R5_MODULES is not a folder"; exit 1; }
[ -L "$SRC/$BACKEND/node_modules" ] && [ "$(readlink "$SRC/$BACKEND/node_modules")" = "$R5_MODULES" ] || { echo "STOP: $SRC/$BACKEND/node_modules is not the link to $R5_MODULES"; exit 1; }
[ ! -e "$NEW" ] || { echo "STOP: $NEW exists"; exit 1; }
[ ! -e "$PARTIAL" ] || { echo "STOP: $PARTIAL exists (left by an interrupted build; look at it, then remove it by hand)"; exit 1; }
[ -f "$SRC/$LIBTV" ] || { echo "STOP: r42 has no $LIBTV"; exit 1; }
for f in "$TAR_A" "$TAR_L" "$IN/SHA256SUMS"; do [ -f "$f" ] || { echo "STOP: missing $f"; exit 1; }; done
for f in "muse-accounts-$C.tar" "muse-libtv-cli-$C.tar"; do grep -q "  $f\$" "$IN/SHA256SUMS" || { echo "STOP: SHA256SUMS does not list $f"; exit 1; }; done
echo "--- tarball sha256 (made on the Mac)"
(cd "$IN" && sha256sum --strict -c SHA256SUMS) || { echo "STOP: tarball sha256 differs from SHA256SUMS"; exit 1; }

echo "--- load and space before"
cat /proc/loadavg; df -h "$R" | tail -1; "$NODE" --version
NEED=$(( $(du -sb "$SRC" | cut -f1) + $(du -sb "$R5_MODULES" | cut -f1) + 2147483648 ))
FREE=$(( $(df -B1 --output=avail "$R" | tail -1) ))
[ "$FREE" -ge "$NEED" ] || { echo "STOP: $R has $FREE bytes free; the copy of r42 and r5's node_modules need $NEED with 2 GiB to spare"; exit 1; }

ionice -c3 nice -n19 cp -a "$SRC" "$PARTIAL"
CREATED=1
rm -f -- "$PARTIAL/r42-manifest.sha256"       # r42's own record; this release writes r43-manifest.sha256
# The steps below write only into $SUB, next to $LIBTV, into $BACKEND (its node_modules) and studio-config.json at the top. Each must
# resolve inside the copy: a link on any of these paths would write through into another release (this happened once with a linked
# source). The release's other links (shared node_modules, deployment, third_party) are never written.
for p in "$PARTIAL/$SUB" "$(dirname "$PARTIAL/$LIBTV")" "$PARTIAL/$LIBTV" "$PARTIAL/studio" "$PARTIAL/$BACKEND" "$PARTIAL/$WEB"; do
  real=$(realpath -m "$p"); case "$real" in "$PARTIAL"/*) ;; *) echo "STOP: $p resolves outside the copy ($real)"; exit 1;; esac
  [ ! -L "$p" ] || { echo "STOP: $p is a link"; exit 1; }
done
[ -d "$PARTIAL/$SUB" ] || { echo "STOP: copy has no $SUB"; exit 1; }
# Replace the contents of muse-accounts, keeping only the release's own node_modules (fflate lives there).
find "$PARTIAL/$SUB" -mindepth 1 -maxdepth 1 ! -name node_modules -exec rm -rf -- {} +

echo "--- extract $C (regular files only, root-owned 0644/0755) and write the manifest"
python3 -I - "$TAR_A" "$TAR_L" "$C_FULL" "$PARTIAL" "$SUB" "$LIBTV" <<'PY'
import hashlib, os, sys, tarfile
acc_tar, lib_tar, commit, release, sub, lib = sys.argv[1:7]
def members(path, prefix):
    with tarfile.open(path, 'r:') as tf:
        ms = tf.getmembers()
        full = tf.pax_headers.get('comment', '')
        if full != commit:
            sys.exit(f'STOP: {os.path.basename(path)} is not a git archive of {commit} (pax comment {full[:12] or "missing"})')
        files = {}
        for m in ms:
            name = m.name.rstrip('/')
            parts = name.split('/')
            if name.startswith('/') or '..' in parts or '' in parts:
                sys.exit(f'STOP: {os.path.basename(path)} has an unsafe entry name')
            if m.isdir() and (prefix.startswith(name + '/') or (name + '/').startswith(prefix)):
                continue    # git archive also lists the leading directories of the path
            if not (name + '/').startswith(prefix):
                sys.exit(f'STOP: {os.path.basename(path)} has an entry outside {prefix}')
            if not m.isreg():
                sys.exit(f'STOP: {name} is not a regular file (type {m.type!r})')
            files[name[len(prefix):]] = (tf.extractfile(m).read(), bool(m.mode & 0o111))
        return full, files
full, acc = members(acc_tar, 'services/muse-accounts/')
full_l, libs = members(lib_tar, 'integrations/localminidrama/compatibility/')
if full_l != full: sys.exit('STOP: the two tarballs come from different commits')
if set(libs) != {'muse-libtv-cli.mjs'}: sys.exit('STOP: the libtv tarball must hold exactly muse-libtv-cli.mjs')
if any(rel.split('/')[0] == 'node_modules' for rel in acc): sys.exit('STOP: the tarball carries node_modules')
for need in ('gateway.mjs', 'gen-relay.mjs', 'gen-access.mjs', 'tos-client.mjs', 'volc-mediakit.mjs', 'package.json', 'connector-store.mjs', 'connector-upstreams.mjs', 'connectors-http.mjs', 'model-errors.mjs', 'connectors-shell-write.mjs', 'shell-import.mjs', 'script-text.mjs', 'shell-creates.mjs'):
    if need not in acc: sys.exit(f'STOP: the tarball has no {need}')
def put(path, data, executable):
    fd = os.open(path, os.O_WRONLY | os.O_CREAT | os.O_TRUNC | os.O_NOFOLLOW, 0o600)
    with os.fdopen(fd, 'wb') as handle:
        handle.write(data)
    os.chown(path, 0, 0); os.chmod(path, 0o755 if executable else 0o644)
base = os.path.join(release, sub)
for rel, (data, x) in sorted(acc.items()):
    target = os.path.join(base, rel)
    parent = os.path.dirname(target)
    os.makedirs(parent, mode=0o755, exist_ok=True)
    if os.path.islink(parent): sys.exit(f'STOP: {parent} is a link')
    put(target, data, x)
lib_path = os.path.join(release, lib)
if os.path.islink(lib_path) or not os.path.isfile(lib_path): sys.exit(f'STOP: {lib} is not a regular file in the copy')
put(lib_path, libs['muse-libtv-cli.mjs'][0], False)
rows = [(f'{sub}/{rel}', hashlib.sha256(data).hexdigest()) for rel, (data, _) in acc.items()] + [(lib, hashlib.sha256(libs['muse-libtv-cli.mjs'][0]).hexdigest())]
with open(os.path.join(release, 'r43-manifest.sha256'), 'w') as handle:
    handle.write(''.join(f'{h}  {p}\n' for p, h in sorted(rows)))
with open(os.path.join(release, 'SOURCE_COMMIT'), 'w') as handle:
    handle.write(full + '\n')
print(f'commit {full}: {len(acc)} files in muse-accounts, muse-libtv-cli.mjs replaced; manifest {len(rows)} files')
PY
chmod 0644 "$PARTIAL/r43-manifest.sha256" "$PARTIAL/SOURCE_COMMIT"
echo "--- manifest against the files on disk"
(cd "$PARTIAL" && sha256sum --quiet --strict -c r43-manifest.sha256) || { echo "STOP: files on disk differ from the manifest"; exit 1; }
echo "manifest ok"
stat -c '%a %U:%G %n' "$PARTIAL/$SUB/gateway.mjs" "$PARTIAL/$SUB/gen-relay.mjs" "$PARTIAL/$LIBTV"
find "$PARTIAL/$SUB" -path "$PARTIAL/$SUB/node_modules" -prune -o \( -name '*.orig' -o -name '*.rej' \) -print | grep . && { echo "STOP: leftovers"; exit 1; } || true

echo "--- syntax on Node $("$NODE" --version)"
bad=0; n=0
while IFS= read -r -d '' f; do
  n=$((n+1)); "$NODE" --check "$f" >/dev/null 2>&1 || { echo "syntax error: ${f#$PARTIAL/}"; bad=1; }
done < <(find "$PARTIAL/$SUB" -path "$PARTIAL/$SUB/node_modules" -prune -o -type f \( -name '*.mjs' -o -name '*.js' -o -name '*.cjs' \) -print0; printf '%s\0' "$PARTIAL/$LIBTV")
[ "$bad" = 0 ] || { echo "STOP: syntax errors"; exit 1; }
echo "syntax ok: $n files"

echo "--- import graph as muse-gateway (sandbox: read-only system, no network; gateway.mjs is imported, not run)"
systemd-run --quiet --wait --pipe --collect --unit="muse-r43-build-import-$$" -p User=muse-gateway -p ProtectSystem=strict \
  -p PrivateTmp=yes -p PrivateNetwork=yes -p NoNewPrivileges=yes -p RuntimeMaxSec=120 -p MemoryMax=2G \
  -p "Environment=R41_DIR=$PARTIAL/$SUB" --working-directory=/ "$NODE" --input-type=module <<'JS'
import {pathToFileURL} from 'node:url';
import {createRequire} from 'node:module';
const dir=process.env.R41_DIR;let bad=0;
for(const file of ['gateway.mjs','connectors-http.mjs','connectors-shell-write.mjs','shell-creates.mjs','shell-import.mjs','script-text.mjs','connector-store.mjs','connector-upstreams.mjs','runtime.mjs','asr-service.mjs','asr-provider.mjs','asr-gateway-storage.mjs','asr-storage.mjs','yunying-bootstrap.mjs','production-source.mjs','production-board.mjs']){
 try{await import(pathToFileURL(dir+'/'+file).href);console.log('import ok '+file);}
 catch(error){bad=1;console.log('import FAILED '+file+' ('+String(error?.code??error?.name??'error')+')');}
}
const require=createRequire(dir+'/gateway.mjs');
for(const name of ['@volcengine/tos-sdk','fflate','ws']){
 try{require.resolve(name);console.log('resolve ok '+name);}
 catch(error){if(error?.code==='MODULE_NOT_FOUND')bad=1;console.log('resolve '+(error?.code==='MODULE_NOT_FOUND'?'FAILED ':'warning ')+name+' ('+String(error?.code??'error')+')');}
}
process.exit(bad);
JS

echo "--- Studio of its own: $BACKEND and $WEB equal to r23's, node_modules copied from r5, studio-config.json for r43"
python3 -I - "$R23" "$PARTIAL" "$BACKEND" "$WEB" "$OPS/r23-studio.sha256" <<'PY'
import hashlib, os, stat, sys
r23, part, backend, web, out = sys.argv[1:6]
def sha(path):
    h = hashlib.sha256()
    with open(path, 'rb') as handle:
        for chunk in iter(lambda: handle.read(1 << 20), b''): h.update(chunk)
    return h.hexdigest()
def tree(root, skip):
    """sha256 of every file and 'folder' for every folder under root, without following links; `skip` names left out at the top."""
    found = {}
    for here, dirs, files in os.walk(root):
        for name in dirs + files:
            if here == root and name in skip: continue
            path = os.path.join(here, name); st = os.lstat(path)
            if stat.S_ISLNK(st.st_mode): sys.exit(f'STOP: {path} is a link')
            if stat.S_ISDIR(st.st_mode): found[os.path.relpath(path, root)] = 'folder'
            elif stat.S_ISREG(st.st_mode): found[os.path.relpath(path, root)] = sha(path)
            else: sys.exit(f'STOP: {path} is not a file or a folder')
        if here == root: dirs[:] = [d for d in dirs if d not in skip]
    return found
rows, bad = [], []
for rel, skip in ((backend, {'node_modules'}), (web, set())):
    a, b = tree(os.path.join(r23, rel), skip), tree(os.path.join(part, rel), skip)
    rows += [f'{h}  {rel}/{p}\n' for p, h in sorted(a.items()) if h != 'folder']
    differ = sorted(p for p in a.keys() | b.keys() if a.get(p) != b.get(p))
    if differ: bad.append(f'{rel}: {len(differ)} entries ({", ".join(differ[:5])})')
    print(f'{rel}: {sum(h != "folder" for h in a.values())} files and {sum(h == "folder" for h in a.values())} folders in r23; '
          + ('the copy has the same' if not differ else 'the copy DIFFERS'))
fd = os.open(out, os.O_WRONLY | os.O_CREAT | os.O_TRUNC | os.O_NOFOLLOW, 0o600)
with os.fdopen(fd, 'w') as handle: handle.write(''.join(rows))
if bad: sys.exit("STOP: the copied Studio files differ from r23's: " + '; '.join(bad))
PY
COPY="$PARTIAL/$BACKEND/.node_modules.r43-copy"
[ -L "$PARTIAL/$BACKEND/node_modules" ] && [ "$(readlink "$PARTIAL/$BACKEND/node_modules")" = "$R5_MODULES" ] || { echo "STOP: the copy's $BACKEND/node_modules is not the link to $R5_MODULES"; exit 1; }
[ ! -e "$COPY" ] && [ ! -L "$COPY" ] || { echo "STOP: $COPY exists"; exit 1; }
ionice -c3 nice -n19 cp -a "$R5_MODULES" "$COPY"
python3 -I - "$R5_MODULES" "$COPY" <<'PY'
import hashlib, os, stat, sys
src, dst = sys.argv[1:3]
def sha(path):
    h = hashlib.sha256()
    with open(path, 'rb') as handle:
        for chunk in iter(lambda: handle.read(1 << 20), b''): h.update(chunk)
    return h.hexdigest()
def entry(path):
    st = os.lstat(path); mode, owner = stat.S_IMODE(st.st_mode), (st.st_uid, st.st_gid)
    if stat.S_ISLNK(st.st_mode): return ('link', os.readlink(path), owner)
    if stat.S_ISDIR(st.st_mode): return ('folder', mode, owner)
    if stat.S_ISREG(st.st_mode): return ('file', mode, owner, st.st_size, sha(path))
    sys.exit(f'STOP: {path} is not a file, a folder or a link')
def tree(root):
    found = {'.': entry(root)}
    for here, dirs, files in os.walk(root):
        for name in dirs + files: found[os.path.relpath(os.path.join(here, name), root)] = entry(os.path.join(here, name))
    return found
a, b = tree(src), tree(dst)
differ = sorted(p for p in a.keys() | b.keys() if a.get(p) != b.get(p))
if differ: sys.exit(f"STOP: the copy of node_modules differs from r5's in {len(differ)} entries ({', '.join(differ[:5])})")
kinds = {k: sum(v[0] == k for v in a.values()) for k in ('file', 'folder', 'link')}
print(f"node_modules copied from r5: {kinds['file']} files, {kinds['folder']} folders, {kinds['link']} links, "
      f"{sum(v[3] for v in a.values() if v[0] == 'file')} bytes, owners {' '.join(sorted({f'{v[2][0]}:{v[2][1]}' for v in a.values()}))}; "
      "every entry has r5's type, sha256, mode and owner")
PY
rm -- "$PARTIAL/$BACKEND/node_modules"    # the link into r5, checked above
mv -T -- "$COPY" "$PARTIAL/$BACKEND/node_modules"
python3 -I - "$PARTIAL" <<'PY'
import os, sys
part = sys.argv[1]; real, top, n, bad = os.path.realpath(sys.argv[1]), os.path.join(sys.argv[1], 'studio'), 0, []
if os.path.islink(top): sys.exit(f'STOP: {top} is a link')
for here, dirs, files in os.walk(top):
    for name in dirs + files:
        path = os.path.join(here, name)
        if not os.path.islink(path): continue
        n += 1; target = os.path.realpath(path)
        if not os.path.exists(path) or not (target == real or target.startswith(real + os.sep)): bad.append(os.path.relpath(path, part))
if bad: sys.exit(f'STOP: {len(bad)} links under studio/ leave the release or point nowhere: ' + ', '.join(bad[:10]))
print(f'links under studio/: {n}, none leaving the release')
PY
python3 -I - "$R23/studio-config.json" "$PARTIAL" "$NEW" "$BACKEND" "$WEB" <<'PY'
import json, os, sys
src, part, new, backend, web = sys.argv[1:6]
r23, st = os.path.dirname(src), os.lstat(src)
with open(src, 'rb') as handle: value = json.loads(handle.read())    # r23's private settings, copied, never printed
if not isinstance(value, dict) or value.get('backendRoot') != f'{r23}/{backend}' or value.get('webDistRoot') != f'{r23}/{web}':
    sys.exit(f'STOP: {src} does not name {r23}/{backend} and {r23}/{web} as its roots')
others = lambda v: {k: x for k, x in v.items() if k not in ('backendRoot', 'webDistRoot')}
def put(path, root):
    data = (json.dumps(dict(value, backendRoot=f'{root}/{backend}', webDistRoot=f'{root}/{web}'), ensure_ascii=False, indent=2) + '\n').encode()
    fd = os.open(path, os.O_WRONLY | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW, 0o600)
    with os.fdopen(fd, 'wb') as handle:
        handle.write(data); os.fchown(handle.fileno(), st.st_uid, st.st_gid); os.fchmod(handle.fileno(), 0o600)
    with open(path, 'rb') as handle: back = json.loads(handle.read())
    if others(back) != others(value) or (back['backendRoot'], back['webDistRoot']) != (f'{root}/{backend}', f'{root}/{web}'):
        sys.exit(f'STOP: {path} does not read back as written')
target = os.path.join(part, 'studio-config.json')
if os.path.lexists(target):
    if os.path.islink(target) or not os.path.isfile(target): sys.exit(f'STOP: {target}, carried from r42, is not a regular file')
    os.unlink(target); print("removed the studio-config.json carried from r42; r43 writes its own from r23's")
put(target, new)
put(os.path.join(part, '.studio-config.check.json'), part)    # the same settings with roots in this unrenamed copy, for the check below
print(f"{target}: r23's settings with roots {new}/{backend} and {new}/{web}, uid {st.st_uid} gid {st.st_gid}, 0600")
PY
echo "--- Studio settings as muse-gateway (sandbox: read-only system, no network) through the release's own loader"
systemd-run --quiet --wait --pipe --collect --unit="muse-r43-build-studio-$$" -p User=muse-gateway -p ProtectSystem=strict \
  -p PrivateTmp=yes -p PrivateNetwork=yes -p NoNewPrivileges=yes -p RuntimeMaxSec=120 -p MemoryMax=2G \
  -p "Environment=STUDIO_LOADER=$PARTIAL/gateway/integrations/localminidrama/cloud/config.mjs" \
  -p "Environment=STUDIO_FILE=$PARTIAL/.studio-config.check.json" -p "Environment=STUDIO_ROOT=$PARTIAL" \
  --working-directory=/ "$NODE" --input-type=module <<'JS'
import {pathToFileURL} from 'node:url';
import {createRequire} from 'node:module';
import {join} from 'node:path';
import {execFileSync} from 'node:child_process';
const {STUDIO_LOADER:loader,STUDIO_FILE:file,STUDIO_ROOT:root}=process.env;
const why=error=>error instanceof SyntaxError?'invalid JSON':[error?.code,error?.path??error?.message??String(error)].filter(Boolean).join(' ').replace(/"[^"]*"/g,'"…"').replace(/\s+/g,' ').slice(0,160);
let bad=0;
try{
 const {loadStudioConfig}=await import(pathToFileURL(loader).href);
 const config=await loadStudioConfig(file);
 if(config.backendRoot!==root+'/studio/backend-node'||config.webDistRoot!==root+'/studio/frontweb/dist'){bad=1;console.log('studio settings FAILED: roots '+config.backendRoot+' and '+config.webDistRoot);}
 else console.log('studio settings ok: backend '+config.backendRoot+', web '+config.webDistRoot+', tenants '+config.tenantRoot+', Studio node '+config.nodeExecutable);
 const require=createRequire(join(config.backendRoot,'package.json'));
 for(const name of ['js-yaml','better-sqlite3']){try{require(name);console.log('require ok '+name);}catch(error){bad=1;console.log('require FAILED '+name+' ('+why(error)+')');}}
 // The native part loads with the first database: reported here, required by r43.py stage-check (studio-config).
 try{const Database=require('better-sqlite3');new Database(':memory:').close();console.log('in-memory database ok in '+process.execPath);}
 catch(error){console.log('in-memory database FAILED in '+process.execPath+' ('+why(error)+')');}
 try{execFileSync(config.nodeExecutable,['-e',"const D=require(process.argv[1]);new D(':memory:').close()",require.resolve('better-sqlite3')],{stdio:['ignore','ignore','pipe'],timeout:60000});console.log('in-memory database ok in '+config.nodeExecutable);}
 catch(error){console.log('in-memory database FAILED in '+config.nodeExecutable+' (exit '+error.status+': '+why({message:String(error.stderr??'').split('\n').find(line=>/Error/.test(line))??error.message})+')');}
}catch(error){bad=1;console.log('studio settings FAILED ('+why(error)+')');}
process.exit(bad);
JS
rm -f -- "$PARTIAL/.studio-config.check.json"
stat -c '%a %U:%G %s %n' "$PARTIAL/studio-config.json"

echo "--- differences against r42 (node_modules excluded); full list in $OPS/r43-diff.txt"
python3 -I - "$SRC" "$PARTIAL" "$SUB" "$LIBTV" "$OPS/r43-diff.txt" <<'PY'
import hashlib, os, sys
old, new, sub, lib, out = sys.argv[1:6]
EXPECTED_REMOVED = set()   # r43 removes nothing from r42
def tree(root):
    found = {}
    top = os.path.join(root, sub)
    for here, dirs, files in os.walk(top):
        dirs[:] = [d for d in dirs if not (here == top and d == 'node_modules') and not os.path.islink(os.path.join(here, d))]
        for name in files:
            path = os.path.join(here, name)
            if os.path.islink(path): continue
            with open(path, 'rb') as handle: found[os.path.relpath(path, root)] = hashlib.sha256(handle.read()).hexdigest()
    with open(os.path.join(root, lib), 'rb') as handle: found[lib] = hashlib.sha256(handle.read()).hexdigest()
    return found
a, b = tree(old), tree(new)
manifest = {line.split('  ', 1)[1].rstrip('\n') for line in open(os.path.join(new, 'r43-manifest.sha256'))}
extra = sorted(set(b) - manifest)
if extra: sys.exit('STOP: files in the release that are not in the manifest: ' + ', '.join(extra[:20]))
changed = sorted(p for p in a.keys() & b.keys() if a[p] != b[p]); added = sorted(b.keys() - a.keys()); removed = sorted(a.keys() - b.keys())
with open(out, 'w') as handle:
    handle.write(''.join(f'changed {p}\n' for p in changed) + ''.join(f'added {p}\n' for p in added) + ''.join(f'removed {p}\n' for p in removed))
test = lambda p: p.endswith('.test.mjs') or '/expected/' in p or p.endswith(('.md', '.yaml', '.yml'))
print(f'{len(changed)} changed ({sum(not test(p) for p in changed)} non-test), {len(added)} added ({sum(not test(p) for p in added)} non-test), {len(removed)} removed')
print('changed non-test: ' + ' '.join(os.path.basename(p) for p in changed if not test(p)))
print('added non-test: ' + ' '.join(p[len(sub) + 1:] if p.startswith(sub) else p for p in added if not test(p)))
print('removed: ' + (' '.join(removed) or 'none'))
unexpected = [p for p in removed if p not in EXPECTED_REMOVED]
print('UNEXPECTED removals (read before staging): ' + ' '.join(unexpected) if unexpected else 'unexpected removals: none')
PY
cp "$PARTIAL/r43-manifest.sha256" "$OPS/r43-manifest.sha256"; chmod 0600 "$OPS/r43-manifest.sha256"
mv "$PARTIAL" "$NEW"; CREATED=0
echo "--- built $NEW from $(cat "$NEW/SOURCE_COMMIT")"
echo "manifest sha256 $(sha256sum "$NEW/r43-manifest.sha256" | cut -c1-16) ($(wc -l < "$NEW/r43-manifest.sha256") files); copy in $OPS"
cat /proc/loadavg
