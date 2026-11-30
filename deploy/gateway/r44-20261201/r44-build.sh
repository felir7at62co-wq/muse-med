#!/bin/bash
# r44: build /opt/muse/platform/releases/20261201-r44 as a copy of the live r43 release whose gateway/services/muse-accounts holds
# main commit COMMIT's services/muse-accounts. The release's own muse-accounts/node_modules is kept (package.json and the lock file
# are unchanged since r43's fae4fe9446); integrations/localminidrama, studio/ and the shared links are r43's, also unchanged.
# Root, on the server. Input in $OPS/incoming: muse-accounts-<C10>.tar (git archive COMMIT services/muse-accounts), SHA256SUMS and
# expected-diff.txt (git diff --name-status fae4fe9446 COMMIT -- services/muse-accounts, as changed/added/removed lines).
# Writes only $NEW (through $NEW.partial) and files under $OPS; never touches the unit, its drop-ins, /etc, /var/lib or another release.
set -euo pipefail
COMMIT=3beecfb4623ef1b8a40fb3599b0e7288942b9966; C10=${COMMIT:0:10}
R=/opt/muse/platform/releases; LIVE=$R/20261128-r43; NEW=$R/20261201-r44; PARTIAL=$NEW.partial
SUB=gateway/services/muse-accounts
OPS=/opt/muse/platform/operations/gateway-r44-20261201; IN=$OPS/incoming; TAR=$IN/muse-accounts-$C10.tar
NODE=/opt/muse/runtime/node-v22.22.0-linux-x64/bin/node
say() { printf '== %s %s\n' "$(TZ=Asia/Shanghai date +%H:%M:%S)" "$*"; }
die() { echo "STOP: $*"; exit 1; }
[ "$(id -u)" = 0 ] || die "run as root"
wd=$(systemctl show muse-minimal-accounts.service -p WorkingDirectory --value)
[ "$wd" = "$LIVE/$SUB" ] || die "the unit runs $wd, not r43"
[ ! -e "$NEW" ] && [ ! -e "$PARTIAL" ] || die "$NEW or $PARTIAL exists"
(cd "$IN" && sha256sum -c --quiet SHA256SUMS) || die "checksum of $TAR"
python3 -I - "$TAR" "$COMMIT" <<'PY' || exit 1
import sys, tarfile
with tarfile.open(sys.argv[1]) as t:
    if t.pax_headers.get('comment') != sys.argv[2]: sys.exit('STOP: the archive is not git archive of ' + sys.argv[2][:10])
    for m in t.getmembers():
        parts = m.name.split('/')
        if m.isdir() and m.name in ('services', 'services/muse-accounts'): continue
        if m.name.startswith('/') or '..' in parts or parts[:2] != ['services', 'muse-accounts'] or 'node_modules' in parts or not (m.isfile() or m.isdir()):
            sys.exit('STOP: unexpected archive member ' + m.name[:120])
PY
need=$(( $(du -sb "$LIVE" | cut -f1) + 2*1024*1024*1024 )); free=$(df -B1 --output=avail "$R" | tail -1)
[ "$free" -ge "$need" ] || die "$R has $free bytes free, needs $need"
say "copying r43 to $PARTIAL"
cp -a "$LIVE" "$PARTIAL"
# r43's own receipts and Studio settings stay with r43: r44 keeps MUSE_STUDIO_CONFIG on r43's file through r43's drop-in.
rm -f "$PARTIAL/r43-manifest.sha256" "$PARTIAL/studio-config.json"
find "$PARTIAL/$SUB" -mindepth 1 -maxdepth 1 ! -name node_modules -exec rm -rf -- {} +
X=$OPS/extract; rm -rf "$X"; mkdir -p "$X"
(umask 022; tar --no-same-owner --no-same-permissions -xf "$TAR" -C "$X")
cp -a "$X/services/muse-accounts/." "$PARTIAL/$SUB/"
rm -rf "$X"
echo "$COMMIT" > "$PARTIAL/SOURCE_COMMIT"
say "syntax check"
bad=0
while IFS= read -r -d '' f; do "$NODE" --check "$f" >/dev/null 2>&1 || { echo "syntax error: $f"; bad=1; }; done \
  < <(find "$PARTIAL/$SUB" -path "$PARTIAL/$SUB/node_modules" -prune -o -type f \( -name '*.mjs' -o -name '*.js' -o -name '*.cjs' \) -print0)
[ "$bad" = 0 ] || die "syntax errors"
say "file differences against r43 (node_modules excluded) must equal the git diff"
python3 -I - "$LIVE/gateway" "$PARTIAL/gateway" "$OPS/diff.txt" "$IN/expected-diff.txt" <<'PY' || exit 1
import hashlib, os, sys
def tree(root):
    out = {}
    for r, ds, fs in os.walk(root, followlinks=False):
        ds[:] = [d for d in ds if d != 'node_modules' and not os.path.islink(os.path.join(r, d))]
        for f in fs:
            p = os.path.join(r, f)
            if not os.path.islink(p): out[os.path.relpath(p, root)] = hashlib.sha256(open(p, 'rb').read()).hexdigest()
    return out
a, b = tree(sys.argv[1]), tree(sys.argv[2])
lines = sorted([f'changed {p}' for p in a.keys() & b.keys() if a[p] != b[p]] + [f'added {p}' for p in b.keys() - a.keys()] + [f'removed {p}' for p in a.keys() - b.keys()])
open(sys.argv[3], 'w').write('\n'.join(lines) + '\n')
want = sorted(l for l in open(sys.argv[4]).read().splitlines() if l)
print(f"{len(lines)} differences ({sum(l.startswith('changed') for l in lines)} changed, {sum(l.startswith('added') for l in lines)} added, {sum(l.startswith('removed') for l in lines)} removed)")
if lines != want:
    print('STOP: differences are not the git diff; extra: ' + ', '.join(sorted(set(lines) - set(want)))[:600] + '; missing: ' + ', '.join(sorted(set(want) - set(lines)))[:600]); sys.exit(1)
PY
mv "$PARTIAL" "$NEW"
say "built $NEW from ${C10}"
