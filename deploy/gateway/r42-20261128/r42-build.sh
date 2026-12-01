#!/bin/bash
# Build r42 = the live r41.1 release with services/muse-accounts and muse-libtv-cli.mjs taken from commit 106b56917e, in a NEW release
# directory. Since r41.1: 剧变 request ids (edbecd5bd4), unlimited chat (f56b9cadd3), supplier-credit refusals (8c69daf8a4),
# 剧壳 import command (dd7d07af4d), 剧壳 upload routes (dd356842e7) and their own write limit (106b56917e).
# Root, on the server. Never touches the live unit, its drop-ins, /etc, /var/lib or the r41.1 release; never restarts anything.
#
# Inputs, uploaded by the gateway session into $OPS/incoming/ (made on the Mac, where git runs):
#   muse-accounts-106b56917e.tar   git archive of services/muse-accounts at 106b56917e
#   muse-libtv-cli-106b56917e.tar  git archive of integrations/localminidrama/compatibility/muse-libtv-cli.mjs at 106b56917e
#   SHA256SUMS                     shasum -a 256 of both tarballs
# Exact commands on the Mac (zsh):
#   R="/Users/Admin/工作间/aa muse-med dev"; O="$R/.artifacts/gateway-r42/ops/out"; C=106b56917e
#   mkdir -p "$O" && git -C "$R" cat-file -e "$C^{commit}"
#   # C must contain r41.1's commit, or r41.1's gateway changes silently go back:
#   git -C "$R" merge-base --is-ancestor 5d95dc4224 "$C" || exit 1
#   git -C "$R" archive --format=tar -o "$O/muse-accounts-$C.tar" "$C" services/muse-accounts
#   git -C "$R" archive --format=tar -o "$O/muse-libtv-cli-$C.tar" "$C" integrations/localminidrama/compatibility/muse-libtv-cli.mjs
#   cd "$O" && shasum -a 256 "muse-accounts-$C.tar" "muse-libtv-cli-$C.tar" > SHA256SUMS && cat SHA256SUMS
#
# Output: $NEW (renamed from $NEW.partial only when every step passed), $NEW/r42-manifest.sha256 (sha256 of every shipped file,
# paths relative to $NEW), $NEW/SOURCE_COMMIT, a copy of the manifest in $OPS, the file-level diff against r41.1 in $OPS/r42-diff.txt.
set -euo pipefail
OPS=/opt/muse/platform/operations/gateway-r42-20261128
R=/opt/muse/platform/releases
SRC=$R/20261128-r41.1              # the live release: r41's real files with muse-accounts from 5d95dc4224
LIVE=$R/20261128-r41.1
NEW=$R/20261128-r42
SUB=gateway/services/muse-accounts
LIBTV=gateway/integrations/localminidrama/compatibility/muse-libtv-cli.mjs
NODE=/opt/muse/runtime/node-v22.22.0-linux-x64/bin/node
C=106b56917e
C_FULL=106b56917ee03649faf8cbfb8a03b6b374365b06
IN=$OPS/incoming
TAR_A=$IN/muse-accounts-$C.tar
TAR_L=$IN/muse-libtv-cli-$C.tar
PARTIAL=$NEW.partial
CREATED=0
cleanup() {
  rc=$?
  if [ "$rc" != 0 ] && [ "$CREATED" = 1 ] && [ "$PARTIAL" = "$R/20261128-r42.partial" ] && [ -d "$PARTIAL" ]; then
    rm -rf -- "$PARTIAL"; echo "build failed (exit $rc): removed $PARTIAL"
  fi
}
trap cleanup EXIT

[ "$(id -u)" = 0 ] || { echo "STOP: run as root"; exit 1; }
EXEC=$(systemctl show muse-minimal-accounts -p ExecStart --value)
case "$EXEC" in *"$LIVE/$SUB/gateway.mjs"*) ;; *) echo "STOP: the live ExecStart is not $LIVE"; exit 1;; esac
[ ! -e "$NEW" ] || { echo "STOP: $NEW exists"; exit 1; }
[ ! -e "$PARTIAL" ] || { echo "STOP: $PARTIAL exists (left by an interrupted build; look at it, then remove it by hand)"; exit 1; }
[ -f "$SRC/$LIBTV" ] || { echo "STOP: r41.1 has no $LIBTV"; exit 1; }
for f in "$TAR_A" "$TAR_L" "$IN/SHA256SUMS"; do [ -f "$f" ] || { echo "STOP: missing $f"; exit 1; }; done
for f in "muse-accounts-$C.tar" "muse-libtv-cli-$C.tar"; do grep -q "  $f\$" "$IN/SHA256SUMS" || { echo "STOP: SHA256SUMS does not list $f"; exit 1; }; done
echo "--- tarball sha256 (made on the Mac)"
(cd "$IN" && sha256sum --strict -c SHA256SUMS) || { echo "STOP: tarball sha256 differs from SHA256SUMS"; exit 1; }

echo "--- load and space before"
cat /proc/loadavg; df -h "$R" | tail -1; "$NODE" --version

ionice -c3 nice -n19 cp -a "$SRC" "$PARTIAL"
CREATED=1
rm -f -- "$PARTIAL/r41.1-manifest.sha256"     # r41.1's own record; this release writes r42-manifest.sha256
# The steps below write only into $SUB and next to $LIBTV. Both must resolve inside the copy: a link on either path would write
# through into another release (this happened once with a linked source). The release's other links (shared node_modules, deployment,
# third_party) are never written.
for p in "$PARTIAL/$SUB" "$(dirname "$PARTIAL/$LIBTV")" "$PARTIAL/$LIBTV"; do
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
for need in ('gateway.mjs', 'gen-relay.mjs', 'gen-access.mjs', 'tos-client.mjs', 'volc-mediakit.mjs', 'package.json', 'connector-store.mjs', 'connector-upstreams.mjs', 'connectors-http.mjs', 'model-errors.mjs', 'connectors-shell-write.mjs', 'shell-import.mjs', 'script-text.mjs'):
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
with open(os.path.join(release, 'r42-manifest.sha256'), 'w') as handle:
    handle.write(''.join(f'{h}  {p}\n' for p, h in sorted(rows)))
with open(os.path.join(release, 'SOURCE_COMMIT'), 'w') as handle:
    handle.write(full + '\n')
print(f'commit {full}: {len(acc)} files in muse-accounts, muse-libtv-cli.mjs replaced; manifest {len(rows)} files')
PY
chmod 0644 "$PARTIAL/r42-manifest.sha256" "$PARTIAL/SOURCE_COMMIT"
echo "--- manifest against the files on disk"
(cd "$PARTIAL" && sha256sum --quiet --strict -c r42-manifest.sha256) || { echo "STOP: files on disk differ from the manifest"; exit 1; }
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
systemd-run --quiet --wait --pipe --collect --unit="muse-r42-build-import-$$" -p User=muse-gateway -p ProtectSystem=strict \
  -p PrivateTmp=yes -p PrivateNetwork=yes -p NoNewPrivileges=yes -p RuntimeMaxSec=120 -p MemoryMax=2G \
  -p "Environment=R41_DIR=$PARTIAL/$SUB" --working-directory=/ "$NODE" --input-type=module <<'JS'
import {pathToFileURL} from 'node:url';
import {createRequire} from 'node:module';
const dir=process.env.R41_DIR;let bad=0;
for(const file of ['gateway.mjs','connectors-http.mjs','connectors-shell-write.mjs','shell-import.mjs','script-text.mjs','connector-store.mjs','connector-upstreams.mjs','runtime.mjs','asr-service.mjs','asr-provider.mjs','asr-gateway-storage.mjs','asr-storage.mjs','yunying-bootstrap.mjs','production-source.mjs','production-board.mjs']){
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

echo "--- differences against r41.1 (node_modules excluded); full list in $OPS/r42-diff.txt"
python3 -I - "$SRC" "$PARTIAL" "$SUB" "$LIBTV" "$OPS/r42-diff.txt" <<'PY'
import hashlib, os, sys
old, new, sub, lib, out = sys.argv[1:6]
EXPECTED_REMOVED = set()   # r42 removes nothing from r41.1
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
manifest = {line.split('  ', 1)[1].rstrip('\n') for line in open(os.path.join(new, 'r42-manifest.sha256'))}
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
cp "$PARTIAL/r42-manifest.sha256" "$OPS/r42-manifest.sha256"; chmod 0600 "$OPS/r42-manifest.sha256"
mv "$PARTIAL" "$NEW"; CREATED=0
echo "--- built $NEW from $(cat "$NEW/SOURCE_COMMIT")"
echo "manifest sha256 $(sha256sum "$NEW/r42-manifest.sha256" | cut -c1-16) ($(wc -l < "$NEW/r42-manifest.sha256") files); copy in $OPS"
cat /proc/loadavg
