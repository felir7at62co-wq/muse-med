#!/bin/bash
# r52d: build /opt/muse/platform/releases/20261204-r52d as a copy of the live r52b release in which gateway/services/muse-accounts
# holds commit COMMIT's services/muse-accounts (r52b's plus the voice-slots fix 4a6826b0db, the Gemini tool-schema fix abc13b1c53,
# and chat charged at 剧变's amount from its call log). The release's own muse-accounts/node_modules is kept (package.json and its lock file are r52b's); integrations/,
# studio/ and the shared links are r52b's. Root, on the server. Input in $OPS/incoming: muse-accounts-<C10>.tar (git archive COMMIT
# services/muse-accounts), its SHA256SUMS, and expected-diff.txt (git diff --name-status 768c46894d COMMIT -- services/muse-accounts,
# as changed/added/removed lines relative to gateway/). Writes only $NEW (through $NEW.partial) and files under $OPS; never touches
# the unit, its drop-ins, /etc, /var/lib or another release.
set -euo pipefail
COMMIT=fbd43d7edffd8855798f66b95b8eb19b02f12f61; C10=${COMMIT:0:10}
R=/opt/muse/platform/releases; LIVE=$R/20261204-r52b; NEW=$R/20261204-r52d; PARTIAL=$NEW.partial
SUB=gateway/services/muse-accounts
OPS=/opt/muse/platform/operations/gateway-r52d-20261204; IN=$OPS/incoming
TAR=$IN/muse-accounts-$C10.tar
NODE=/opt/muse/runtime/node-v22.22.0-linux-x64/bin/node
say() { printf '== %s %s\n' "$(TZ=Asia/Shanghai date +%H:%M:%S)" "$*"; }
die() { echo "STOP: $*"; exit 1; }
[ "$(id -u)" = 0 ] || die "run as root"
wd=$(systemctl show muse-minimal-accounts.service -p WorkingDirectory --value)
[ "$wd" = "$LIVE/$SUB" ] || die "the unit runs $wd, not r52b"
[ ! -e "$NEW" ] && [ ! -e "$PARTIAL" ] || die "$NEW or $PARTIAL exists"
(cd "$IN" && sha256sum -c --quiet SHA256SUMS) || die "checksum of the incoming archives"
python3 -I - "$TAR" "$COMMIT" <<'PY' || exit 1
import sys, tarfile
for path, prefix, exact in ((sys.argv[1], ['services', 'muse-accounts'], None),):
    with tarfile.open(path) as t:
        if t.pax_headers.get('comment') != sys.argv[2]: sys.exit('STOP: ' + path + ' is not git archive of ' + sys.argv[2][:10])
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
say "copying r52b to $PARTIAL"
cp -a "$LIVE" "$PARTIAL"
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
say "file differences against r52b (node_modules excluded) must equal the git diff"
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
