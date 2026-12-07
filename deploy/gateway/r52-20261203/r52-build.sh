#!/bin/bash
# r52b: build /opt/muse/platform/releases/20261204-r52b as a copy of the live r51 release in which gateway/services/muse-accounts
# holds commit COMMIT's services/muse-accounts, and gateway/integrations/localminidrama/cloud holds COMMIT's proxy.mjs,
# security.mjs and tenant-worker.mjs (ba3c1a1a91: the Studio proxy refuses LibTV API, CLI and subtitle submissions and its
# tenant worker stops loading them). The release's own muse-accounts/node_modules is kept (package.json and its lock file are
# unchanged since r51's a7e7e660b5); every other integrations file, studio/ and the shared links are r51's. The gateway loads
# only cloud/ from integrations/localminidrama at run time; compatibility/ and extensions/ patch a Studio build and stay as r51's.
# Root, on the server. Input in $OPS/incoming: muse-accounts-<C10>.tar (git archive COMMIT services/muse-accounts),
# studio-cloud-<C10>.tar (git archive COMMIT of the three cloud files), SHA256SUMS of both, and expected-diff.txt (git diff
# --name-status a7e7e660b5 COMMIT -- services/muse-accounts plus the three cloud files, as changed/added/removed lines relative to
# gateway/). Writes only $NEW (through $NEW.partial) and files under $OPS; never touches the unit, its drop-ins, /etc, /var/lib or
# another release. The earlier builds stay on the server unused: 20261203-r52 (2c03633dfb; main's console sends expected_quote_fen,
# which it refuses), 20261204-r52 (main 249f54a61c; undone 12-04 00:56 because its ledger open blocked the gateway's writes) and
# 20261204-r52b-f0e93a260d (the same ledger fix on 249f54a61c; moved aside on 12-04 so that r52b is rebuilt on main 8894dc448c).
set -euo pipefail
COMMIT=768c46894d2a4e5c04cf6701cff1cd5f1613f408; C10=${COMMIT:0:10}
R=/opt/muse/platform/releases; LIVE=$R/20261202-r51; NEW=$R/20261204-r52b; PARTIAL=$NEW.partial
SUB=gateway/services/muse-accounts; CLOUD=gateway/integrations/localminidrama/cloud
OPS=/opt/muse/platform/operations/gateway-r52b-20261204; IN=$OPS/incoming
TAR=$IN/muse-accounts-$C10.tar; TAR_CLOUD=$IN/studio-cloud-$C10.tar
NODE=/opt/muse/runtime/node-v22.22.0-linux-x64/bin/node
say() { printf '== %s %s\n' "$(TZ=Asia/Shanghai date +%H:%M:%S)" "$*"; }
die() { echo "STOP: $*"; exit 1; }
[ "$(id -u)" = 0 ] || die "run as root"
wd=$(systemctl show muse-minimal-accounts.service -p WorkingDirectory --value)
[ "$wd" = "$LIVE/$SUB" ] || die "the unit runs $wd, not r51"
[ ! -e "$NEW" ] && [ ! -e "$PARTIAL" ] || die "$NEW or $PARTIAL exists"
(cd "$IN" && sha256sum -c --quiet SHA256SUMS) || die "checksum of the incoming archives"
python3 -I - "$TAR" "$TAR_CLOUD" "$COMMIT" <<'PY' || exit 1
import sys, tarfile
CLOUD = {'integrations/localminidrama/cloud/' + n for n in ('proxy.mjs', 'security.mjs', 'tenant-worker.mjs')}
for path, prefix, exact in ((sys.argv[1], ['services', 'muse-accounts'], None), (sys.argv[2], None, CLOUD)):
    with tarfile.open(path) as t:
        if t.pax_headers.get('comment') != sys.argv[3]: sys.exit('STOP: ' + path + ' is not git archive of ' + sys.argv[3][:10])
        files = set()
        for m in t.getmembers():
            parts = m.name.split('/')
            if m.isdir() and (exact is not None or m.name in ('services', 'services/muse-accounts')): continue
            if m.name.startswith('/') or '..' in parts or 'node_modules' in parts or not (m.isfile() or m.isdir()):
                sys.exit('STOP: unexpected archive member ' + m.name[:120])
            if prefix is not None and parts[:2] != prefix: sys.exit('STOP: unexpected archive member ' + m.name[:120])
            if m.isfile(): files.add(m.name)
        if exact is not None and files != exact: sys.exit('STOP: the cloud archive must hold exactly ' + ', '.join(sorted(exact)))
PY
need=$(( $(du -sb "$LIVE" | cut -f1) + 2*1024*1024*1024 )); free=$(df -B1 --output=avail "$R" | tail -1)
[ "$free" -ge "$need" ] || die "$R has $free bytes free, needs $need"
say "copying r51 to $PARTIAL"
cp -a "$LIVE" "$PARTIAL"
find "$PARTIAL/$SUB" -mindepth 1 -maxdepth 1 ! -name node_modules -exec rm -rf -- {} +
X=$OPS/extract; rm -rf "$X"; mkdir -p "$X"
(umask 022; tar --no-same-owner --no-same-permissions -xf "$TAR" -C "$X"; tar --no-same-owner --no-same-permissions -xf "$TAR_CLOUD" -C "$X")
cp -a "$X/services/muse-accounts/." "$PARTIAL/$SUB/"
for f in proxy.mjs security.mjs tenant-worker.mjs; do cp "$X/integrations/localminidrama/cloud/$f" "$PARTIAL/$CLOUD/$f"; chmod 0644 "$PARTIAL/$CLOUD/$f"; done
rm -rf "$X"
echo "$COMMIT" > "$PARTIAL/SOURCE_COMMIT"
say "syntax check"
bad=0
while IFS= read -r -d '' f; do "$NODE" --check "$f" >/dev/null 2>&1 || { echo "syntax error: $f"; bad=1; }; done \
  < <(find "$PARTIAL/$SUB" "$PARTIAL/$CLOUD" -path "$PARTIAL/$SUB/node_modules" -prune -o -type f \( -name '*.mjs' -o -name '*.js' -o -name '*.cjs' \) -print0)
[ "$bad" = 0 ] || die "syntax errors"
say "file differences against r51 (node_modules excluded) must equal the git diff"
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
