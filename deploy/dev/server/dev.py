"""Muse development environment on the production host (root; see ../README.zh.md).

The dev environment runs the gateway, the console and the processes beside them that load their code, from one main commit,
with its own users, folders, settings, accounts and test data. A dev release is the production gateway's live release with the
commit's changes applied (the same build production would get) plus the commit's console; promoting copies that same tree to
production. Production differs from dev only in settings.

Modes (root, on the server; dev.sh calls them through the control connection):
  check                       read-only: what exists, the old dev gateway, stray processes, ports, peripheral units
  retire-old                  stop and disable the old muse-dev-accounts.service and move its /var/lib/muse-dev aside
  retire-old-undo             move the old folder back and start the old gateway again
  setup                       users, folders, settings and units (installed, enabled, not started); keeps generated keys
  base                        print the production gateway's live release and its SOURCE_COMMIT (read-only)
  build <c10>                 build a dev release from /opt/muse/dev/incoming/<c10>/ (dev.sh uploads it)
  activate [<release>]        point current at a release (default: the newest), restart the dev units, check them
  smoke                       probe the running dev environment; writes operations/smoke-<release>.json
  status                      read-only summary
  rollback                    activate the release that was current before the last activation
  accounts add <username> [--owner | --admin] [--gateway-admin]   a named dev account (console owner or administrator, gateway
                              administrator flag); its first password goes to /etc/muse-dev/passwords/
  accounts password <username> [--generate]   set a dev account's password from standard input (one line), or make a random
                              one here; the file in passwords/ follows
  accounts disable | enable <username>   stop a dev account signing in and take it off the dev console's administrators, or undo it
  model-key                   read a test model key from standard input into the dev model directory and restart the gateway
  model-key --from-production copy production's 剧变 providers and their one key into the dev model directory, restart the gateway
  spend-record                append the dev gateway's model requests, with the 剧变 request ids they caused, from the journal to
                              /var/lib/muse-dev/spend/jubian-requests.jsonl (muse-dev-spend.timer runs it every 10 minutes)
  nginx-apply | nginx-undo    the dev site (certificate through certbot's webroot, then HTTPS with the door check)
  door-mode basic | open      the door password, or no door (only the gateway's sign-in); door users stay
  door <name> [--generate]    add or replace a door (basic auth) user; the password is read from standard input, or with
                              --generate made here and kept in /etc/muse-dev/passwords/door-<name>
  promote-check <release>     read-only: whether the release may go to production and what changes there
  promote-copy <release>      copy the release's trees into the production release folders and verify them
  promote-activate <release>  copy the production ledger, point the production gateway at the copied tree, restart once, check
  promote-undo                remove the promotion drop-in and restart once onto the release before it
  expected-diff <repo> <base> <commit>   any machine with the repository: the git differences a build must reproduce

Prints states, counts and paths only. It never prints a key, token, password, cookie or environment value; it reads production
environment files never, and the production unit's environment only for variable names and, in model-key --from-production,
the MUSE_MODEL_CONFIG path."""
from __future__ import annotations

import copy
import fcntl
import hashlib
import http.client
import json
import os
import pwd
import re
import secrets
import shutil
import signal
import stat
import subprocess
import sys
import tarfile
import threading
import time
from pathlib import Path
from urllib.parse import urlsplit

HERE = Path(__file__).resolve().parent
TOOLS = HERE.parent                                                   # deploy/dev on a checkout, /opt/muse/dev/tools on the server

# Production facts this tool reads (it writes production only in promote-copy, promote-activate and promote-undo).
PROD_UNIT = 'muse-minimal-accounts.service'
PROD_SUB = 'gateway/services/muse-accounts'
PROD_PORT, PROD_HOST = 19389, 'muse.aigc-pipeline.cn'
PROD_LEDGER = '/var/lib/muse/accounts/credit/credit.sqlite'
PROD_VIDEO = '/var/lib/muse/accounts/video-projects/video-projects.sqlite'
PROD_LEDGER_BACKUPS = '/var/backups/muse-credit'
PROD_GATEWAY_USER = 'muse-gateway'
CLOUD = 'integrations/localminidrama/cloud'                          # the part of integrations the gateway loads at run time
OLD_DEV_UNIT = 'muse-dev-accounts.service'

# The dev environment.
GW, CON, EXP, EXPT, REG, SLICE = ('muse-dev-gateway.service', 'muse-dev-console.service', 'muse-dev-console-export.service',
                                  'muse-dev-console-export.timer', 'muse-dev-registration-credit.service', 'muse-dev.slice')
SPEND, SPENDT = 'muse-dev-spend.service', 'muse-dev-spend.timer'
UNIT_FILES = (SLICE, GW, CON, EXP, EXPT, REG, SPEND, SPENDT)
GW_USER, CON_USER = 'muse-dev-gateway', 'muse-dev-console'
GW_PORT, MODEL_PORT, CON_PORT = 29889, 29810, 29860
COOKIE = '__Host-muse-dev'
PROBES = ('devprobeadmin', 'devprobemember')
CONSOLE_PREFIX = 'services/muse-console/'
CONSOLE_DROPPED = re.compile(r'(\.test\.mjs|^muse-feedback-cli\.mjs)$')   # what release.sh stage deletes from a console release
OPENING_BEFORE = '2026-12-01T00:00:00.000Z'                          # dev accounts are all newer, so none gets the opening grant
SMOKE_WRITES = 24                                                     # parallel writes in the concurrency check
JUBIAN_ORIGIN = 'https://gw.jubianai.net'                            # 剧变; production's 剧变 key goes to no other host
PLACEHOLDER_KEY = 'not-a-real-key-install-one-with-model-key'        # the dev model directory before model-key
SMOKE_CHAT = ('jubian', 'deepseek-v4.1-flash-1017')                  # smoke's one short chat once dev holds a real key
METADATA_MARK = '[muse-model-metadata] '                             # model-request-metadata.mjs logModelRequestMetadata
JUBIAN_REQUEST_ID = re.compile(r'[A-Za-z0-9_-]{8,80}')               # model-request-metadata.mjs UPSTREAM_REQUEST_ID

LOG = None


class Layout:
    """Every path this tool touches, under `root` (`/` on the server; a temporary folder in tests)."""

    def __init__(self, root: str | Path = '/'):
        self.root = Path(root)

    def p(self, path: str) -> Path:
        return self.root / path.lstrip('/')

    @property
    def dev(self): return self.p('/opt/muse/dev')
    @property
    def releases(self): return self.dev / 'releases'
    @property
    def current(self): return self.dev / 'current'
    @property
    def incoming(self): return self.dev / 'incoming'
    @property
    def ops(self): return self.dev / 'operations'
    @property
    def tools(self): return self.dev / 'tools'
    @property
    def data(self): return self.p('/var/lib/muse-dev')
    @property
    def gw_data(self): return self.data / 'gateway'
    @property
    def con_data(self): return self.data / 'console'
    @property
    def shell_import(self): return self.data / 'shell-import'
    @property
    def reg_data(self): return self.data / 'registration-credit'
    @property
    def spend(self): return self.data / 'spend'
    @property
    def etc(self): return self.p('/etc/muse-dev')
    @property
    def passwords(self): return self.etc / 'passwords'
    @property
    def prod_releases(self): return self.p('/opt/muse/platform/releases')
    @property
    def console_releases(self): return self.p('/opt/muse/console/releases')
    @property
    def systemd(self): return self.p('/etc/systemd/system')
    @property
    def nginx_site(self): return self.p('/etc/nginx/sites-enabled/muse-dev.conf')
    @property
    def htpasswd(self): return self.p('/etc/nginx/muse-dev.htpasswd')
    @property
    def acme(self): return self.p('/var/www/muse-acme')


L = Layout()


# ---------------------------------------------------------------- output and small helpers

def say(*parts):
    """Print one line to standard output (best effort: an ssh drop must not stop a running step) and to the operation log."""
    line = ' '.join(str(p) for p in parts)
    try:
        print(line, flush=True)
    except OSError:  # The caller's connection closed; the log keeps the line.
        pass
    if LOG is not None:
        with open(LOG, 'a') as f:
            f.write(time.strftime('%H:%M:%S ') + line + '\n')


def stop(message: str):
    say('STOP: ' + message)
    sys.exit(1)


def run(argv, check=True, **kw):
    return subprocess.run(argv, check=check, text=True, capture_output=True, **kw)


def show(prop: str, unit: str) -> str:
    return run(['systemctl', 'show', unit, '-p', prop, '--value'], check=False).stdout.strip()


def active(unit: str) -> bool:
    return show('ActiveState', unit) in ('active', 'activating', 'reloading')


def cwd_of(pid) -> str | None:
    try:
        return os.readlink(f'/proc/{pid}/cwd')
    except OSError:
        return None


def journal(unit: str, since: str) -> str:
    return run(['journalctl', '-u', unit, '--since', since, '-o', 'cat', '--no-pager'], check=False).stdout


def clean(line: str, n: int = 200) -> str:
    """A journal line with quoted values, query strings and long tokens blanked."""
    line = re.sub(r'"[^"]{0,400}"', '"…"', line)
    line = re.sub(r'\?[^\s"\']+', '?…', line)
    return re.sub(r'[A-Za-z0-9_+=/-]{24,}', '<…>', line)[:n]


def sha256(path: Path) -> str:
    h = hashlib.sha256()
    with open(path, 'rb') as f:
        for block in iter(lambda: f.read(1 << 20), b''):
            h.update(block)
    return h.hexdigest()


def write_text(path: Path, text: str, mode: int = 0o644, owner: str | None = None, group: str | None = None):
    """Write atomically with the given mode and owner."""
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_name(path.name + '.dev-tmp')
    tmp.write_text(text)
    os.chmod(tmp, mode)
    if owner or group:
        shutil.chown(tmp, owner, group)
    os.replace(tmp, path)


def exec_node(unit: str) -> str | None:
    """The interpreter of a unit's ExecStart (argv[0])."""
    m = re.search(r'argv\[\]=(\S+)', show('ExecStart', unit))
    return m.group(1) if m else None


def lock():
    L.ops.mkdir(parents=True, exist_ok=True)
    os.chmod(L.ops, 0o700)
    handle = open(L.ops / '.lock', 'w')
    try:
        fcntl.flock(handle, fcntl.LOCK_EX | fcntl.LOCK_NB)
    except OSError:
        stop('another dev.py step holds the lock')
    return handle


def settings(layout: Layout = None) -> dict:
    """/etc/muse-dev/dev.json: the dev host and how its door is checked."""
    layout = layout or L
    try:
        value = json.loads((layout.etc / 'dev.json').read_text())
    except (OSError, ValueError):
        stop(f'{layout.etc}/dev.json is missing; run setup first')
    if not re.fullmatch(r'[a-z0-9.-]{3,200}', value.get('host', '')) or value.get('door') not in DOORS:
        stop(f'{layout.etc}/dev.json needs a host and door "basic", "ip" or "open"')
    return value


# ---------------------------------------------------------------- rendering (pure)

def render(template: str, host: str) -> str:
    if not re.fullmatch(r'[a-z0-9.-]{3,200}', host):
        raise ValueError('invalid dev host')
    return template.replace('@HOST@', host)


DOORS = ('basic', 'ip', 'open')


def nginx_site(host: str, door: str, allow=(), with_tls: bool = True, *, novel_files: bool = False, hongguo_files: bool = False) -> str:
    """The dev site. `door` "basic" asks for a door password; "ip" lets only `allow` in; "open" leaves only the gateway's own
    sign-in. Without TLS it only answers ACME."""
    template = (TOOLS / 'nginx' / 'muse-dev.conf.in').read_text()
    text = render(template, host)
    if door == 'basic':
        rule = '    auth_basic "Muse dev";\n    auth_basic_user_file /etc/nginx/muse-dev.htpasswd;\n'
    elif door == 'ip':
        if not allow:
            raise ValueError('door "ip" needs at least one address')
        for a in allow:
            if not re.fullmatch(r'[0-9a-fA-F:.]+(/[0-9]{1,3})?', a):
                raise ValueError('invalid address ' + a)
        rule = ''.join(f'    allow {a};\n' for a in allow) + '    deny all;\n'
    elif door == 'open':
        rule = ''
    else:
        raise ValueError('door must be basic, ip or open')
    text = text.replace('    # @DOOR@\n', rule)
    # A later application for another dev route must not publish the private listener.
    before, optional = text.split('    # @NOVEL_FILES_BEGIN@\n')
    location, after = optional.split('    # @NOVEL_FILES_END@\n')
    text = before + (location if novel_files else '') + after
    # The explicit development approval must not follow a changed host or another reader's marker.
    include = '    include /etc/nginx/muse-dev-hongguo.location;\n'
    text = text.replace('    # @HONGGUO_FILES@\n', include if hongguo_files and host == 'dev.muse.aigc-pipeline.cn' else '')
    if not with_tls:
        text = text.split('# @TLS@\n', 1)[0].rstrip() + '\n'
    return text.replace('# @TLS@\n', '')


def dev_registration_config(prod: dict, layout: Layout = None) -> dict:
    """The dev runner's settings: production's activity and trust list, dev's gateway, files and status."""
    layout = layout or L
    for key in ('activity', 'trustedStoreSha256', 'reconcileMs', 'finishGraceMs'):
        if key not in prod:
            raise ValueError(f'the production registration-credit settings have no {key}')
    return {'activity': prod['activity'], 'trustedStoreSha256': prod['trustedStoreSha256'], 'reconcileMs': prod['reconcileMs'],
            'finishGraceMs': prod['finishGraceMs'], 'unit': GW,
            'accountFile': str(Path('/var/lib/muse-dev/gateway/accounts.json')),
            'ledgerFile': str(Path('/var/lib/muse-dev/gateway/credit/credit.sqlite')),
            'statusFile': str(Path('/var/lib/muse-dev/registration-credit/status.json'))}


def promote_dropin_name(existing, release: str) -> str:
    """A drop-in name that sorts after every existing one (one more leading z than the most any has)."""
    most = max((len(n) - len(n.lstrip('z')) for n in existing), default=0)
    return 'z' * (most + 1) + f'-dev-{release}.conf'


def promote_dropin(release_dir: str, node: str, release: str, commit: str) -> str:
    sub = f'{release_dir}/{PROD_SUB}'
    return '\n'.join([f'# Promoted from the dev environment: release {release}, commit {commit[:10]} (deploy/dev/server/dev.py promote-activate,',
                      '# switched on the owner\'s own words). Every earlier drop-in stays; dev.py promote-undo removes this file and restarts once.',
                      '[Service]', f'WorkingDirectory={sub}', 'ExecStart=', f'ExecStart={node} {sub}/gateway.mjs', ''])


# ---------------------------------------------------------------- peripherals

def load_peripherals() -> dict:
    return json.loads((TOOLS / 'config' / 'peripherals.json').read_text())


def unit_texts(layout: Layout = None) -> dict:
    """Installed unit files (with their drop-ins) under /etc/systemd/system, except the dev environment's own."""
    layout = layout or L
    out = {}
    for path in sorted(layout.systemd.glob('*.service')):
        if path.name.startswith('muse-dev-') and path.name != OLD_DEV_UNIT or path.is_symlink() and os.readlink(path) == '/dev/null':
            continue
        text = path.read_text(errors='replace')
        d = path.with_name(path.name + '.d')
        if d.is_dir():
            text += ''.join('\n' + p.read_text(errors='replace') for p in sorted(d.glob('*.conf')))
        out[path.name] = text
    return out


def classify_peripherals(texts: dict, registry: dict) -> dict:
    """Units that load the gateway's or the console's code, or read or write their data, against the registry.
    Returns {'known': [...], 'unknown': [...], 'gone': [...]}; an unknown unit stops smoke until someone classifies it."""
    paths, anchors = registry['match']['paths'], registry['match']['units']
    hits = set()
    for name, text in texts.items():
        if name in anchors or any(p in text for p in paths):
            hits.add(name)
            continue
        for line in text.splitlines():
            if re.match(r'(After|Requires|BindsTo|PartOf|Wants)=', line) and any(a in line.split('=', 1)[1].split() for a in anchors):
                hits.add(name)
                break
    known = sorted(h for h in hits if h in registry['units'])
    return {'known': known, 'unknown': sorted(hits - set(registry['units'])), 'gone': sorted(set(registry['units']) - set(texts))}


def registration_source(registry: dict) -> tuple[str, str]:
    """(production unit, its settings file) of the registry's registration-credit peripheral."""
    for unit, entry in registry['units'].items():
        if entry.get('mirror') == 'registration-credit':
            return unit, entry['config']
    raise ValueError('peripherals.json has no registration-credit mirror')


# ---------------------------------------------------------------- archives and trees

def safe_members(tar: tarfile.TarFile, commit: str | None, prefix: str | None, exact: set | None = None):
    """The archive's files as {relative path: member}. Refuses another commit (git archive's pax comment), absolute paths,
    `..`, links and anything outside `prefix`; with `exact`, the files must be exactly those."""
    if commit is not None and tar.pax_headers.get('comment') != commit:
        raise ValueError(f'the archive is not git archive of {commit[:10]}')
    files = {}
    for m in tar.getmembers():
        parts = m.name.split('/')
        if m.name.startswith('/') or '..' in parts or not (m.isfile() or m.isdir()):
            raise ValueError('unexpected archive member ' + m.name[:120])
        if m.isdir():
            continue
        if prefix is not None:
            if not m.name.startswith(prefix):
                raise ValueError('unexpected archive member ' + m.name[:120])
            files[m.name[len(prefix):]] = m
        else:
            files[m.name[2:] if m.name.startswith('./') else m.name] = m
    if exact is not None and set(files) != exact:
        raise ValueError('the archive must hold exactly ' + ', '.join(sorted(exact))[:400])
    return files


def extract(tar: tarfile.TarFile, files: dict, dest: Path):
    """Write the members under dest as plain files: directories 0755, files 0755 when executable in the archive, else 0644."""
    for rel, m in files.items():
        target = dest / rel
        if os.path.commonpath([str(dest), str(target)]) != str(dest):
            raise ValueError('archive member escapes ' + rel[:120])
        target.parent.mkdir(parents=True, exist_ok=True)
        with tar.extractfile(m) as src, open(target, 'wb') as out:
            shutil.copyfileobj(src, out)
        os.chmod(target, 0o755 if m.mode & 0o111 else 0o644)
    for folder, ds, _ in os.walk(dest):
        ds[:] = [d for d in ds if d != 'node_modules' and not os.path.islink(os.path.join(folder, d))]
        os.chmod(folder, 0o755)


def tree(root: Path) -> dict:
    """{relative path: sha256} of the regular files under root; node_modules and symbolic links are left out."""
    out = {}
    for r, ds, fs in os.walk(root):
        ds[:] = [d for d in ds if d != 'node_modules' and not os.path.islink(os.path.join(r, d))]
        for f in fs:
            p = os.path.join(r, f)
            if not os.path.islink(p):
                out[os.path.relpath(p, root)] = sha256(Path(p))
    return out


def tree_diff(a: dict, b: dict) -> list:
    return sorted([f'changed {p}' for p in a.keys() & b.keys() if a[p] != b[p]] + [f'added {p}' for p in b.keys() - a.keys()]
                  + [f'removed {p}' for p in a.keys() - b.keys()])


def expected_diff(repo: str, base: str, commit: str) -> list:
    """The differences a build of `commit` on a release of `base` must show, as tree_diff lines relative to gateway/."""
    out = run(['git', '-C', repo, 'diff', '--name-status', '--no-renames', base, commit, '--', 'services/muse-accounts', CLOUD]).stdout
    word = {'M': 'changed', 'T': 'changed', 'A': 'added', 'D': 'removed'}
    lines = []
    for line in out.splitlines():
        status, path = line.split('\t', 1)
        if status not in word:
            raise ValueError(f'unexpected git status {status} for {path}')
        lines.append(f'{word[status]} {path}')
    return sorted(lines)


def manifest(root: Path) -> tuple[list, list]:
    """(SHA256SUMS lines, LINKS lines) for every regular file and symbolic link under root, sorted."""
    sums, links = [], []
    for r, ds, fs in os.walk(root):
        ds.sort()
        for name in sorted(ds + fs):
            p = Path(r) / name
            rel = p.relative_to(root).as_posix()
            if p.is_symlink():
                links.append(f'{rel} -> {os.readlink(p)}')
            elif p.is_file():
                sums.append(f'{sha256(p)}  {rel}')
        ds[:] = [d for d in ds if not (Path(r) / d).is_symlink()]
    return sorted(sums, key=lambda s: s[66:]), sorted(links)


def write_manifest(release: Path, parts=('platform', 'console', 'peripherals')):
    sums, links = [], []
    for part in parts:
        s, l = manifest(release / part)
        sums += [f'{x[:64]}  {part}/{x[66:]}' for x in s]
        links += [f'{part}/{x}' for x in l]
    (release / 'SHA256SUMS').write_text('\n'.join(sums) + '\n')
    (release / 'LINKS').write_text('\n'.join(links) + ('\n' if links else ''))


def verify_manifest(release: Path, part: str | None = None, at: Path | None = None) -> list:
    """Problems with the release's files against its SHA256SUMS and LINKS (empty when every file and link matches).
    With `part` and `at`, checks the copy of that part at another path (a promoted tree) instead."""
    want_sums = [l for l in (release / 'SHA256SUMS').read_text().splitlines() if l]
    want_links = [l for l in (release / 'LINKS').read_text().splitlines() if l]
    roots = [part] if part else ['platform', 'console', 'peripherals']
    have_sums, have_links = [], []
    for r in roots:
        base = at if at is not None else release / r
        s, l = manifest(base)
        have_sums += [f'{x[:64]}  {r}/{x[66:]}' for x in s]
        have_links += [f'{r}/{x}' for x in l]
    want_sums = [l for l in want_sums if l[66:].split('/', 1)[0] in roots]
    want_links = [l for l in want_links if l.split('/', 1)[0] in roots]
    problems = []
    a, b = set(want_sums), set(have_sums)
    if a != b:
        problems.append(f'{len(a - b)} files missing or changed, {len(b - a)} unexpected')
    if set(want_links) != set(have_links):
        problems.append('symbolic links differ')
    return problems


def build_tree(*, inputs: Path, base: Path, out: Path, commit: str, base_commit: str, node: str | None, worker_dir: Path | None):
    """Assemble a dev release at `out` (which must not exist) and return its build record. Raises ValueError on a refusal.

    platform/  = a copy of the production release `base` with services/muse-accounts replaced by the commit's (the release's own
                 node_modules kept; a dependency change refuses) and the commit's changed cloud files; the file differences
                 against `base` must equal expected-diff.txt
    console/   = the commit's services/muse-console as release.sh stage lays it out, with download-web/ from the uploaded page
    peripherals/registration-credit/ = the production registration-credit worker's files (dev runs them against dev)"""
    want = sorted(l for l in (inputs / 'expected-diff.txt').read_text().splitlines() if l)
    cloud_paths = {l.split(' ', 1)[1][len(CLOUD) + 1:] for l in want if l.split(' ', 1)[1].startswith(CLOUD + '/') and not l.startswith('removed ')}
    platform, sub = out / 'platform', out / 'platform' / PROD_SUB
    with tarfile.open(inputs / 'muse-accounts.tar') as t_acc, tarfile.open(inputs / 'console.tar') as t_con, \
            tarfile.open(inputs / 'download-web.tar') as t_dl:
        acc = safe_members(t_acc, commit, 'services/muse-accounts/')
        if any('node_modules' in rel.split('/') for rel in acc):
            raise ValueError('the muse-accounts archive holds node_modules')
        con = safe_members(t_con, commit, CONSOLE_PREFIX)
        dl = safe_members(t_dl, None, None)
        if 'index.html' not in dl:
            raise ValueError('the download page archive has no index.html')
        for name in ('package.json', 'package-lock.json'):
            old = base / PROD_SUB / name
            new = acc.get(name)
            if new is None or not old.is_file() or t_acc.extractfile(new).read() != old.read_bytes():
                raise ValueError(f'services/muse-accounts/{name} differs from the production release; the dependencies need npm ci, '
                                 'which this tool does not run')
        cloud_tar = inputs / 'cloud.tar'
        out.mkdir(parents=True)
        run(['cp', '-a', str(base), str(platform)])
        for child in sub.iterdir():
            if child.name != 'node_modules':
                shutil.rmtree(child) if child.is_dir() and not child.is_symlink() else child.unlink()
        extract(t_acc, acc, sub)
        if cloud_paths:
            with tarfile.open(cloud_tar) as t_cloud:
                extract(t_cloud, safe_members(t_cloud, commit, CLOUD + '/', exact=cloud_paths), platform / 'gateway' / CLOUD)
        for line in want:
            kind, path = line.split(' ', 1)
            if kind == 'removed' and path.startswith(CLOUD + '/'):
                (platform / 'gateway' / path).unlink(missing_ok=True)
        (platform / 'SOURCE_COMMIT').write_text(commit + '\n')
        extract(t_con, {k: v for k, v in con.items() if not CONSOLE_DROPPED.search(k.rsplit('/', 1)[-1])}, out / 'console')
        extract(t_dl, dl, out / 'console' / 'download-web')
    os.chmod(out / 'console', 0o755)
    if node:
        bad = []
        for root in (sub, platform / 'gateway' / CLOUD, out / 'console'):
            for r, ds, fs in os.walk(root):
                ds[:] = [d for d in ds if d not in ('node_modules', 'download-web')]
                for f in fs:
                    if f.endswith(('.mjs', '.js', '.cjs')) and run([node, '--check', os.path.join(r, f)], check=False).returncode:
                        bad.append(os.path.relpath(os.path.join(r, f), out))
        if bad:
            raise ValueError('syntax errors: ' + ', '.join(bad[:10]))
    have = tree_diff(tree(base / 'gateway'), tree(platform / 'gateway'))
    (out / 'diff.txt').write_text('\n'.join(have) + '\n')
    if have != want:
        extra, missing = sorted(set(have) - set(want)), sorted(set(want) - set(have))
        raise ValueError('the file differences against the production release are not the git diff (does the production release still '
                         f'match its SOURCE_COMMIT?); extra: {", ".join(extra)[:400]}; missing: {", ".join(missing)[:400]}')
    worker = {}
    if worker_dir is not None:
        dest = out / 'peripherals' / 'registration-credit'
        dest.parent.mkdir(parents=True)
        run(['cp', '-a', str(worker_dir), str(dest)])
        worker = {'source': str(worker_dir), 'files': {p.name: sha256(p) for p in sorted(dest.iterdir()) if p.is_file()}}
    else:
        (out / 'peripherals').mkdir()
    record = {'name': out.name.removesuffix('.partial'), 'commit': commit, 'base': {'release': str(base), 'commit': base_commit}, 'node': node,
              'consoleName': f'20261127-console-{commit[:10]}', 'differences': len(have),
              'cloudFiles': sorted(cloud_paths), 'registrationWorker': worker,
              'inputs': {p.name: sha256(p) for p in sorted(inputs.iterdir()) if p.is_file()},
              'builtAt': time.strftime('%Y-%m-%dT%H:%M:%S%z')}
    (out / 'build.json').write_text(json.dumps(record, ensure_ascii=False, indent=1) + '\n')
    (out / 'SOURCE_COMMIT').write_text(commit + '\n')
    write_manifest(out)
    return record


# ---------------------------------------------------------------- production facts (read-only)

def production_base() -> tuple[Path, str]:
    """(the production gateway's live release folder, its SOURCE_COMMIT)."""
    wd = show('WorkingDirectory', PROD_UNIT)
    if not wd.endswith('/' + PROD_SUB):
        stop(f'{PROD_UNIT} runs from {wd}, not a release folder')
    base = Path(wd[:-len(PROD_SUB) - 1])
    if base.parent != L.prod_releases:
        stop(f'{base} is not under {L.prod_releases}')
    try:
        commit = (base / 'SOURCE_COMMIT').read_text().strip()
    except OSError:
        stop(f'{base} has no SOURCE_COMMIT')
    if not re.fullmatch(r'[0-9a-f]{40}', commit):
        stop(f'{base}/SOURCE_COMMIT is not a commit')
    return base, commit


def as_user(user: str):
    return ['setpriv', f'--reuid={user}', f'--regid={user}', '--init-groups']


def sqlite_value(path: str, sql: str, user: str) -> str | None:
    r = run([*as_user(user), 'sqlite3', '-readonly', '-cmd', '.timeout 5000', path, sql], check=False, timeout=60)
    return r.stdout.strip() if r.returncode == 0 else None


def user_version(path: str, user: str) -> int | None:
    v = sqlite_value(path, 'PRAGMA user_version;', user)
    return int(v) if v and v.isdigit() else None


def worker_dir(registry: dict) -> Path:
    unit, _ = registration_source(registry)
    m = re.search(r'(/opt/muse/platform/releases/[^ ;]+)/registration-credit-worker\.mjs', show('ExecStart', unit))
    if not m:
        stop(f"{unit}'s worker script is not a release file")
    return Path(m.group(1))


def production_registration_settings(registry: dict) -> dict:
    _, config = registration_source(registry)
    try:
        return json.loads(Path(config).read_text())
    except (OSError, ValueError):
        stop(f'{config} does not read')


# ---------------------------------------------------------------- check, retire-old, setup

def check():
    registry = load_peripherals()
    users = {u: _exists_user(u) for u in (GW_USER, CON_USER)}
    old = {'unit': show('ActiveState', OLD_DEV_UNIT), 'enabled': show('UnitFileState', OLD_DEV_UNIT),
           'data': str(L.data) if L.data.exists() else None, 'dataOwner': _owner(L.data)}
    listening = run(['ss', '-ltnH'], check=False).stdout
    ports = {str(p): (f':{p} ' in listening) for p in (GW_PORT, MODEL_PORT, CON_PORT)}
    strays = []
    for pid in os.listdir('/proc'):
        if not pid.isdigit():
            continue
        try:
            cmd = Path(f'/proc/{pid}/cmdline').read_bytes().split(b'\0')
            cg = Path(f'/proc/{pid}/cgroup').read_text()
        except OSError:
            continue
        if len(cmd) > 1 and cmd[0].endswith(b'/node') and '.scope' in cg and 'session-' in cg:
            strays.append({'pid': int(pid), 'user': _owner(Path(f'/proc/{pid}')), 'cwd': cwd_of(pid), 'started': _started(pid)})
    record = {'devUsers': users, 'oldDev': old, 'portsInUse': ports, 'units': {u: show('ActiveState', u) for u in UNIT_FILES},
              'current': os.readlink(L.current) if L.current.is_symlink() else None,
              'nginxSite': L.nginx_site.exists(), 'nodeProcessesOutsideSystemd': strays,
              'peripherals': classify_peripherals(unit_texts(), registry)}
    say(json.dumps(record, ensure_ascii=False))


def _exists_user(name):
    try:
        pwd.getpwnam(name)
        return True
    except KeyError:
        return False


def _owner(path: Path):
    try:
        return pwd.getpwuid(path.stat().st_uid).pw_name
    except (OSError, KeyError):
        return None


def _started(pid):
    return run(['ps', '-o', 'lstart=', '-p', str(pid)], check=False).stdout.strip()


def retire_old():
    record = L.ops / 'retired-old-dev.json'
    if record.exists():
        stop(f'already retired ({record}); retire-old-undo first to repeat')
    if L.data.exists() and (L.data / '.muse-dev-environment').exists():
        stop(f'{L.data} already belongs to the new dev environment')
    aside = L.p(f'/var/lib/muse-dev.retired-r37-{time.strftime("%Y%m%dT%H%M%S")}')
    was = {'active': show('ActiveState', OLD_DEV_UNIT), 'enabled': show('UnitFileState', OLD_DEV_UNIT)}
    run(['systemctl', 'disable', '--now', OLD_DEV_UNIT], check=False)
    if active(OLD_DEV_UNIT):
        stop(f'{OLD_DEV_UNIT} did not stop')
    moved = None
    if L.data.exists():
        os.rename(L.data, aside)
        moved = str(aside)
    write_text(record, json.dumps({'at': time.strftime('%Y-%m-%dT%H:%M:%S%z'), 'unit': OLD_DEV_UNIT, 'before': was, 'dataMovedTo': moved}) + '\n', 0o600)
    say(f'{OLD_DEV_UNIT} stopped and disabled (was {was["active"]}/{was["enabled"]}); old data moved to {moved}')


def retire_old_undo():
    record = L.ops / 'retired-old-dev.json'
    try:
        r = json.loads(record.read_text())
    except (OSError, ValueError):
        stop('nothing retired')
    if r['dataMovedTo']:
        if L.data.exists():
            stop(f'{L.data} exists (the new dev environment?); move it away before putting the old one back')
        os.rename(r['dataMovedTo'], L.data)
    if r['before']['enabled'] == 'enabled':
        run(['systemctl', 'enable', OLD_DEV_UNIT])
    if r['before']['active'] == 'active':
        run(['systemctl', 'start', OLD_DEV_UNIT])
    record.unlink()
    say(f'{OLD_DEV_UNIT} back ({show("ActiveState", OLD_DEV_UNIT)}); data at {L.data}')


FOLDERS = (  # (path attribute or relative, owner, group, mode)
    ('data', 'root', 'root', 0o755),
    ('gw_data', GW_USER, GW_USER, 0o700),
    ('gw_data/credit', GW_USER, GW_USER, 0o700),
    ('reg_data', GW_USER, GW_USER, 0o700),
    ('spend', 'root', 'root', 0o750),
    ('shell_import', GW_USER, CON_USER, 0o2750),
    ('con_data', 'root', 'root', 0o755),
    ('con_data/state', CON_USER, CON_USER, 0o700),
    ('con_data/access', CON_USER, GW_USER, 0o2750),
    ('con_data/quota', CON_USER, GW_USER, 0o2750),
    ('con_data/export', GW_USER, CON_USER, 0o2750),
    ('con_data/scripts', 'root', CON_USER, 0o2750),
    ('etc', 'root', 'root', 0o755),
    ('passwords', 'root', 'root', 0o700),
    ('dev', 'root', 'root', 0o755),
    ('releases', 'root', 'root', 0o755),
    ('incoming', 'root', 'root', 0o700),
    ('ops', 'root', 'root', 0o700),
)


def folder(spec: str) -> Path:
    head, _, rest = spec.partition('/')
    p = getattr(L, head)
    return p / rest if rest else p


def setup(host: str, door: str, allow=()):
    if L.data.exists() and not (L.data / '.muse-dev-environment').exists():
        stop(f'{L.data} exists and is not the new dev environment (owner {_owner(L.data)}); run retire-old first')
    if door == 'ip' and not allow:
        stop('door ip needs --allow <address>[,<address>...]')
    nginx_site(host, door, allow)  # validates the settings before anything is written
    for user in (GW_USER, CON_USER):
        if not _exists_user(user):
            run(['useradd', '--system', '--user-group', '--no-create-home', '--home-dir', '/nonexistent', '--shell', '/usr/sbin/nologin', user])
            say('user', user, 'created')
    for spec, owner, group, mode in FOLDERS:
        p = folder(spec)
        p.mkdir(parents=True, exist_ok=True)
        shutil.chown(p, owner, group)
        os.chmod(p, mode)
    (L.data / '.muse-dev-environment').write_text('deploy/dev\n')
    write_text(L.etc / 'dev.json', json.dumps({'host': host, 'door': door, 'allow': list(allow)}) + '\n')
    for name, group in (('gateway.env', GW_USER), ('console.env', CON_USER)):
        write_text(L.etc / name, render((TOOLS / 'config' / name).read_text(), host), 0o640, 'root', group)
    if not (L.etc / 'services.json').exists():
        write_text(L.etc / 'services.json', '[]\n', 0o640, 'root', CON_USER)
    _generated(L.gw_data / 'connector.key', secrets.token_bytes(32))
    _generated(L.gw_data / 'model.secret', secrets.token_hex(24).encode())
    _generated(L.gw_data / 'model.json.native', json.dumps(synthetic_models()).encode())
    _generated(L.gw_data / 'credit' / 'mode.json', b'{"mode": "enforce"}\n')
    for unit in UNIT_FILES:
        shutil.copyfile(TOOLS / 'units' / unit, L.systemd / unit)
        os.chmod(L.systemd / unit, 0o644)
    run(['systemctl', 'daemon-reload'])
    run(['systemctl', 'enable', GW, CON, REG, EXPT, SPENDT])
    say(f'setup done for {host} (door {door}); units installed and enabled, nothing started; next: build and activate')


def _generated(path: Path, content: bytes):
    """A generated key or file, written once and owned by the dev gateway; an existing one is kept."""
    if path.exists():
        return
    fd = os.open(path, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
    with os.fdopen(fd, 'wb') as f:
        f.write(content)
    shutil.chown(path, GW_USER, GW_USER)


def synthetic_models() -> dict:
    """The dev model directory before a test key is installed: production's model names behind a key that is not real, so
    every model call fails at the provider and nothing is spent."""
    both = ['text', 'image']
    ids = ['deepseek-v4.1-flash-1017', 'deepseek-v4.1-flash', 'deepseek-v4-flash', 'gemini-4-argon', 'gemini-4-carbon', 'gemini-4-hydrogen']
    return {'version': 2, 'revision': 0, 'metadataRevision': 0, 'credentials': {'DEV_TEST_KEY': PLACEHOLDER_KEY},
            'providers': {'jubian': {'api': 'openai-completions', 'baseURL': 'https://gw.jubianai.net/v1', 'apiKeyEnv': 'DEV_TEST_KEY',
                                     'models': [{'id': i, 'input': both} for i in ids]},
                          'volcengine-ark': {'api': 'openai-completions', 'baseURL': 'https://gw.jubianai.net/v1', 'apiKeyEnv': 'DEV_TEST_KEY',
                                             'models': [{'id': 'glm-5.3-flash-260828', 'input': both}]}}}


# ---------------------------------------------------------------- build

def build(c10: str):
    if not re.fullmatch(r'[0-9a-f]{10}', c10):
        stop('build needs the commit\'s first 10 hex characters')
    inputs = L.incoming / c10
    try:
        meta = json.loads((inputs / 'build-input.json').read_text())
    except (OSError, ValueError):
        stop(f'{inputs}/build-input.json is missing; dev.sh uploads it')
    commit, base_commit = meta.get('commit', ''), meta.get('baseCommit', '')
    if not re.fullmatch(r'[0-9a-f]{40}', commit) or commit[:10] != c10:
        stop('build-input.json names another commit')
    if run(['sha256sum', '-c', '--quiet', 'SHA256SUMS'], check=False, cwd=inputs).returncode:
        stop('the uploaded archives do not match their SHA256SUMS')
    base, live_commit = production_base()
    if live_commit != base_commit:
        stop(f'the expected diff was made against {base_commit[:10]}, but production now runs {live_commit[:10]} ({base.name}); run dev.sh build again')
    registry = load_peripherals()
    wdir = worker_dir(registry)
    need = int(run(['du', '-sb', str(base)]).stdout.split()[0]) + (1 << 30)
    if shutil.disk_usage(L.releases).free < need:
        stop(f'{L.releases} has too little free space')
    name = f'{time.strftime("%Y%m%d-%H%M")}-{c10}'
    final, partial = L.releases / name, L.releases / (name + '.partial')
    if final.exists() or partial.exists():
        stop(f'{final} or its .partial exists')
    say(f'building {name} on {base.name} ({base_commit[:10]})')
    try:
        record = build_tree(inputs=inputs, base=base, out=partial, commit=commit, base_commit=base_commit,
                            node=exec_node(PROD_UNIT), worker_dir=wdir)
    except ValueError as e:
        shutil.rmtree(partial, ignore_errors=True)
        stop(str(e))
    os.rename(partial, final)
    say(f'built {final}: {record["differences"]} differences against {base.name}, cloud files {record["cloudFiles"] or "none"}, '
        f'registration worker from {wdir.name}')
    prune()


def prune(keep: int = 6):
    """Remove the oldest releases beyond `keep`, never the current one or the one before it."""
    protected = set()
    if L.current.is_symlink():
        protected.add(Path(os.readlink(L.current)).name)
    try:
        protected.add(json.loads((L.ops / 'activation.json').read_text()).get('previous') or '')
    except (OSError, ValueError):
        pass
    names = sorted(p.name for p in L.releases.iterdir() if p.is_dir() and not p.name.endswith('.partial'))
    for name in names[:-keep]:
        if name not in protected:
            shutil.rmtree(L.releases / name)
            say('pruned', name)


# ---------------------------------------------------------------- activate, rollback

def request(port: int, method: str, path: str, host: str, *, cookie=None, form=None, body=None, timeout=10):
    """One request to a dev service on loopback. Returns (status or None, lower-case headers, body bytes)."""
    c = http.client.HTTPConnection('127.0.0.1', port, timeout=timeout)
    headers = {'Host': host, 'X-Forwarded-Proto': 'https'}
    if cookie:
        headers['Cookie'] = cookie
    data = None
    if form is not None:
        from urllib.parse import urlencode
        data = urlencode(form)
        headers.update({'Origin': f'https://{host}', 'Content-Type': 'application/x-www-form-urlencoded'})
    elif body is not None:
        data = json.dumps(body).encode()
        headers.update({'Origin': f'https://{host}', 'Content-Type': 'application/json'})
    try:
        c.request(method, path, body=data, headers=headers)
        r = c.getresponse()
        return r.status, {k.lower(): v for k, v in r.getheaders()}, r.read()
    except (OSError, http.client.HTTPException):
        return None, {}, b''
    finally:
        c.close()


def wait_for(predicate, timeout: int) -> bool:
    end = time.monotonic() + timeout
    while time.monotonic() < end:
        if predicate():
            return True
        time.sleep(1)
    return False


def releases_sorted() -> list:
    return sorted(p.name for p in L.releases.iterdir() if p.is_dir() and not p.name.endswith('.partial'))


def point_current(name: str):
    tmp = L.dev / 'current.new'
    if tmp.is_symlink() or tmp.exists():
        tmp.unlink()
    os.symlink(f'releases/{name}', tmp)
    os.replace(tmp, L.current)


def refresh_registration_settings(registry: dict):
    config = dev_registration_config(production_registration_settings(registry))
    write_text(L.etc / 'registration-credit.json', json.dumps(config) + '\n', 0o640, 'root', GW_USER)


def store_call(release: Path, script: str, env: dict) -> str:
    """Run a short module script with the release's store.mjs as the dev gateway user (the gateway must be stopped)."""
    sub = release / 'platform' / PROD_SUB
    node = json.loads((release / 'build.json').read_text())['node']
    r = subprocess.run([*as_user(GW_USER), node, '--input-type=module', '-e', script, f'{sub}/store.mjs', str(L.gw_data / 'accounts.json')],
                       capture_output=True, text=True, env={'PATH': '/usr/bin:/bin', **env}, cwd=str(sub), timeout=120)
    if r.returncode:
        lines = (r.stderr or r.stdout).strip().splitlines()
        # Node ends an uncaught error's report with its version line; the thrown message is the last "...Error: ..." line.
        reason = next((l for l in reversed(lines) if re.match(r'\s*\w*Error: ', l)), lines[-1] if lines else 'no output')
        raise RuntimeError('the account store refused: ' + clean(reason.strip()))
    return r.stdout.strip().splitlines()[-1]


CREATE_JS = ("const {openStore}=await import(process.argv[1]);const s=await openStore(process.argv[2]);"
             "const a=await s.create(process.env.U,process.env.P,{admin:process.env.A==='1'});console.log(JSON.stringify({id:a.id}));")
FIND_JS = "const a=s.list().find(a=>a.username===process.env.U);if(!a)throw Error('no dev account '+process.env.U);"
RESET_JS = ("const {openStore}=await import(process.argv[1]);const s=await openStore(process.argv[2]);" + FIND_JS +
            "await s.resetPassword(a.id,process.env.P);console.log(JSON.stringify({id:a.id}));")
DISABLE_JS = ("const {openStore}=await import(process.argv[1]);const s=await openStore(process.argv[2]);" + FIND_JS +
              "if(a.id===process.env.O)throw Error('the dev console owner stays enabled');"
              "await s.setDisabled(a.id,process.env.D==='1');console.log(JSON.stringify({id:a.id}));")


def ensure_probes(release: Path):
    """The two probe accounts smoke signs in with, created once (gateway stopped); passwords in /etc/muse-dev/probe.json."""
    record = L.etc / 'probe.json'
    if record.exists():
        return
    saved = {}
    for name in PROBES:
        password = secrets.token_hex(16)
        out = json.loads(store_call(release, CREATE_JS, {'U': name, 'P': password, 'A': '1' if name.endswith('admin') else '0'}))
        saved[name] = {'id': out['id'], 'password': password}
    write_text(record, json.dumps(saved) + '\n', 0o600)
    update_roles()
    say('probe accounts created')


def update_roles(owner: str | None = None, admin: str | None = None):
    """roles.json for the dev console: the owner (the probe administrator until a named owner is added) and the administrators
    (always including the probe administrator, so smoke can read the administrator pages)."""
    probes = json.loads((L.etc / 'probe.json').read_text())
    path = L.etc / 'roles.json'
    try:
        roles = json.loads(path.read_text())
    except (OSError, ValueError):
        roles = {'owner': probes['devprobeadmin']['id'], 'admins': []}
    if owner:
        roles['owner'] = owner
    admins = set(roles.get('admins', [])) | {probes['devprobeadmin']['id']} | ({admin} if admin else set())
    roles['admins'] = sorted(a for a in admins if a != roles['owner'])
    write_text(path, json.dumps(roles) + '\n', 0o640, 'root', CON_USER)


def gateway_up(host: str, real: Path):
    def ok():
        pid = show('MainPID', GW)
        return pid not in ('', '0') and cwd_of(pid) == str(real / 'platform' / PROD_SUB) and request(GW_PORT, 'GET', '/login', host, timeout=3)[0] == 200
    return ok


def restart_all(name: str, host: str) -> dict:
    """Restart the dev units onto release `name` (current must point at it). Raises RuntimeError when a check fails."""
    real = (L.releases / name).resolve()
    run(['systemctl', 'stop', REG, EXPT], check=False)
    run(['systemctl', 'reset-failed', GW, CON, REG, EXP], check=False)
    run(['systemctl', 'restart', GW])
    if not wait_for(gateway_up(host, real), 90):
        raise RuntimeError(f'the dev gateway did not answer GET /login 200 from {name} within 90 s')
    status = request(GW_PORT, 'GET', '/register', host)[0]
    if status != 403:
        raise RuntimeError(f'GET /register answered {status}, not 403')
    run(['systemctl', 'restart', CON])
    if not wait_for(lambda: request(CON_PORT, 'GET', '/console/healthz', host, timeout=3)[0] == 200, 60):
        raise RuntimeError('the dev console did not answer /console/healthz within 60 s')
    export = run(['systemctl', 'start', EXP], check=False)
    run(['systemctl', 'start', EXPT, REG, SPENDT])
    return {'gatewayPid': int(show('MainPID', GW)), 'consolePid': int(show('MainPID', CON)), 'exportStarted': export.returncode == 0}


def activate(name: str | None = None, *, record_previous=True):
    host = settings()['host']
    names = releases_sorted()
    if not names:
        stop('no built release; run build first')
    name = name or names[-1]
    if name not in names:
        stop(f'no release {name}')
    release = L.releases / name
    problems = verify_manifest(release)
    if problems:
        stop(f'{name} does not match its SHA256SUMS: ' + '; '.join(problems))
    previous = Path(os.readlink(L.current)).name if L.current.is_symlink() else None
    registry = load_peripherals()
    refresh_registration_settings(registry)
    if not (L.etc / 'prices.json').exists():
        write_text(L.etc / 'prices.json', (release / 'console' / 'deploy' / 'prices.example.json').read_text(), 0o640, 'root', CON_USER)
    if not (L.etc / 'probe.json').exists():
        run(['systemctl', 'stop', GW], check=False)
        ensure_probes(release)
    point_current(name)
    say(f'current -> {name} (was {previous}); restarting the dev units')
    try:
        result = restart_all(name, host)
    except RuntimeError as e:
        say(f'activation failed: {e}')
        if previous:
            point_current(previous)
            try:
                restart_all(previous, host)
                say(f'back on {previous}')
            except RuntimeError as again:
                say(f'and {previous} did not come back either: {again}; the dev environment is down')
        stop(f'{name} not activated')
    rec = {'release': name, 'previous': previous if record_previous else _last_previous(), 'at': time.strftime('%Y-%m-%dT%H:%M:%S%z'),
           'since': time.strftime('%Y-%m-%d %H:%M:%S'), **result}
    write_text(L.ops / 'activation.json', json.dumps(rec) + '\n', 0o600)
    say(json.dumps(rec))


def _last_previous():
    try:
        return json.loads((L.ops / 'activation.json').read_text()).get('previous')
    except (OSError, ValueError):
        return None


def rollback():
    try:
        rec = json.loads((L.ops / 'activation.json').read_text())
    except (OSError, ValueError):
        stop('no activation record')
    if not rec.get('previous'):
        stop('no release before the current one')
    activate(rec['previous'])


# ---------------------------------------------------------------- smoke

def sign_in(host: str, name: str, password: str) -> str | None:
    st, h, _ = request(GW_PORT, 'POST', '/login', host, form={'username': name, 'password': password})
    cookie = h.get('set-cookie', '').split(';')[0]
    return cookie if st == 303 and cookie.startswith(COOKIE + '=') else None


def call(host: str, method: str, path: str, cookie: str, body=None, port: int = GW_PORT):
    st, _, raw = request(port, method, path, host, cookie=cookie, body=body, timeout=20)
    try:
        parsed = json.loads(raw) if raw[:1] in (b'{', b'[') else None
    except ValueError:
        parsed = None
    return st, parsed


def concurrent_writes(host: str, admin: str, member: str, member_id: str) -> dict:
    """SMOKE_WRITES writes at once (feedback from the member, 1-fen grants from the administrator) while the registration-credit
    runner opens the ledger: every answer must come back, none 5xx."""
    statuses, lock_ = [], threading.Lock()

    def one(i):
        if i % 2:
            st, _ = call(host, 'POST', '/api/muse.feedback', member, {'category': 'other', 'title': f'dev smoke {i}', 'body': 'dev smoke',
                                                                      'requestId': f'devsmoke-{secrets.token_hex(8)}'})
        else:
            st, _ = call(host, 'POST', '/api/muse/credit/transfer', admin, {'request_id': secrets.token_hex(16), 'from': 'company',
                                                                            'to': 'p:' + member_id, 'fen': 1, 'reason': 'dev smoke'})
        with lock_:
            statuses.append(st)

    threads = [threading.Thread(target=one, args=(i,)) for i in range(SMOKE_WRITES)]
    for t in threads:
        t.start()
    for t in threads:
        t.join(60)
    counts = {}
    for st in statuses:
        counts[str(st)] = counts.get(str(st), 0) + 1
    return counts


def registration_scans(gateway_pid: str, since: str) -> tuple[list, list]:
    scans, problems = [], []
    for line in journal(REG, since).splitlines():
        if line.startswith('[registration-credit-dev] {'):
            try:
                scan = json.loads(line.split(' ', 1)[1])
            except ValueError:
                problems.append(clean(line, 160))
                continue
            if str(scan.get('gatewayPid')) == gateway_pid:
                scans.append(scan)
        elif re.search(r'error|fail|refus|throw|locked', line, re.I):
            problems.append(clean(line, 160))
    return scans, problems


def smoke():
    host = settings()['host']
    if not L.current.is_symlink():
        stop('nothing activated')
    name = Path(os.readlink(L.current)).name
    release = L.releases / name
    build_rec = json.loads((release / 'build.json').read_text())
    act = json.loads((L.ops / 'activation.json').read_text())
    probes = json.loads((L.etc / 'probe.json').read_text())
    steps, notes = {}, {}
    real = release.resolve()
    gw_pid, con_pid = show('MainPID', GW), show('MainPID', CON)
    steps['units-active'] = all(active(u) for u in (GW, CON, REG, EXPT, SPENDT))
    steps['release-identity'] = cwd_of(gw_pid) == str(real / 'platform' / PROD_SUB) and cwd_of(con_pid) == str(real / 'console') \
        and not verify_manifest(release)
    steps['in-dev-slice'] = all(show('Slice', u) == SLICE for u in (GW, CON, REG)) and show('MemoryMax', SLICE) not in ('', 'infinity')
    env_files = ' '.join(show('EnvironmentFiles', u) for u in (GW, CON))
    steps['dev-settings-only'] = '/etc/muse/' not in env_files and show('User', GW) == GW_USER and show('User', CON) == CON_USER
    st, _, page = request(GW_PORT, 'GET', '/login', host)
    steps['login-page'] = st == 200
    steps['register-refused'] = request(GW_PORT, 'GET', '/register', host)[0] == 403
    admin = sign_in(host, 'devprobeadmin', probes['devprobeadmin']['password'])
    member = sign_in(host, 'devprobemember', probes['devprobemember']['password'])
    steps['sign-in'] = bool(admin and member)
    steps['dev-cookie-name'] = steps['sign-in']                         # sign_in accepts only a cookie named COOKIE
    member_id = probes['devprobemember']['id']
    if admin and member:
        st, me = call(host, 'GET', '/api/muse/credit/me', member)
        steps['credit-me'] = st == 200 and isinstance(me, dict) and isinstance(me.get('left_fen'), (int, float))
        st, _ = call(host, 'POST', '/api/muse/credit/transfer', admin, {'request_id': secrets.token_hex(16), 'from': 'company',
                                                                        'to': 'p:' + member_id, 'fen': 100, 'reason': 'dev smoke'})
        steps['grant-to-member'] = st == 201
        notes['grant'] = st
        smoke_start = time.strftime('%Y-%m-%d %H:%M:%S')
        counts = concurrent_writes(host, admin, member, member_id)
        notes['concurrentWrites'] = counts
        steps['concurrent-writes'] = sum(counts.values()) == SMOKE_WRITES and 'None' not in counts \
            and not any(k.startswith('5') for k in counts) and sum(v for k, v in counts.items() if k.startswith('2')) >= SMOKE_WRITES // 2
        locked = [clean(l) for l in journal(GW, smoke_start).splitlines() if re.search(r'database is locked|SQLITE_BUSY|ERR_SQLITE', l)]
        steps['no-ledger-lock-errors'] = not locked
        notes['lockLines'] = locked[:3]
        pages = {}
        for label, cookie, path in (('admin', admin, '/console/admin'), ('quota', admin, '/console/quota'), ('usage', admin, '/console/usage'),
                                    ('member-usage', member, '/console/usage/person'), ('signed-out', None, '/console/quota')):
            pages[label] = request(CON_PORT, 'GET', path, host, cookie=cookie)[0]
        notes['consolePages'] = pages
        steps['console-pages'] = all(pages[k] == 200 for k in ('admin', 'quota', 'usage', 'member-usage')) and pages['signed-out'] != 200
        if PLACEHOLDER_KEY in json.loads((L.gw_data / 'model.json.native').read_text()).get('credentials', {}).values():
            notes['modelChat'] = 'no model key installed'
        else:
            steps['model-chat'], steps['spend-recorded'], notes['modelChat'] = model_chat(host, member)
    steps['console-health'] = request(CON_PORT, 'GET', '/console/healthz', host)[0] == 200
    reg_since = show('ActiveEnterTimestamp', REG)
    wait_for(lambda: len(registration_scans(gw_pid, reg_since)[0]) >= 3, 75)
    scans, problems = registration_scans(gw_pid, reg_since)
    steps['registration-runner'] = len(scans) >= 3 and not problems and show('NRestarts', REG) == '0'
    notes['registrationRunner'] = {'scans': len(scans), 'problems': problems[:3],
                                   'storeTrustedByProduction': scans[-1].get('storeTrustedByProduction') if scans else None}
    steps['export-ran'] = show('Result', EXP) == 'success' and (L.con_data / 'export' / 'export.sqlite').exists()
    crash = [clean(l) for u in (GW, CON, REG) for l in journal(u, act['since']).splitlines()
             if re.search(r'uncaught|unhandled|TypeError|ReferenceError|SyntaxError', l)]
    steps['no-crash-lines'] = not crash
    notes['crashLines'] = crash[:5]
    steps['no-restarts'] = all(show('NRestarts', u) == '0' for u in (GW, CON))
    periph = classify_peripherals(unit_texts(), load_peripherals())
    steps['peripherals-classified'] = not periph['unknown']
    notes['peripherals'] = periph
    notes['promotion'] = promotion_hints(release, build_rec)
    rec = {'at': time.strftime('%Y-%m-%d %H:%M:%S'), 'release': name, 'commit': build_rec['commit'], 'steps': steps, 'notes': notes}
    write_text(L.ops / f'smoke-{name}.json', json.dumps(rec, ensure_ascii=False) + '\n', 0o600)
    say(json.dumps(rec, ensure_ascii=False))
    failed = [k for k, v in steps.items() if v is not True]
    if failed:
        stop('smoke failed: ' + ', '.join(failed))
    say('smoke: all passed')


def promotion_hints(release: Path, build_rec: dict) -> dict:
    """What promoting this release would change beyond the code (recorded by smoke and promote-check, never a failure)."""
    registry = load_peripherals()
    prod_reg = production_registration_settings(registry)
    store = sha256(release / 'platform' / PROD_SUB / 'store.mjs')
    dev_ledger = user_version(str(L.gw_data / 'credit' / 'credit.sqlite'), GW_USER)
    dev_video = user_version(str(L.gw_data / 'video-projects' / 'video-projects.sqlite'), GW_USER)
    return {'storeTrustedByProductionWorker': store in prod_reg.get('trustedStoreSha256', []),
            'ledgerVersion': {'dev': dev_ledger, 'production': user_version(PROD_LEDGER, PROD_GATEWAY_USER)},
            'videoProjectsVersion': {'dev': dev_video, 'production': user_version(PROD_VIDEO, PROD_GATEWAY_USER)},
            'sameNode': exec_node(GW) == exec_node(PROD_UNIT),
            'baseStillLive': str(production_base()[0]) == build_rec['base']['release']}


# ---------------------------------------------------------------- status, accounts, model key

def status():
    current = Path(os.readlink(L.current)).name if L.current.is_symlink() else None
    build_rec = json.loads((L.releases / current / 'build.json').read_text()) if current else {}
    smoke_file = L.ops / f'smoke-{current}.json' if current else None
    smoke_rec = json.loads(smoke_file.read_text()) if smoke_file and smoke_file.exists() else None
    units = {u: {'state': show('ActiveState', u), 'pid': show('MainPID', u), 'memory': show('MemoryCurrent', u)} for u in (GW, CON, REG, EXPT)}
    say(json.dumps({'current': current, 'commit': build_rec.get('commit'), 'base': build_rec.get('base'), 'releases': releases_sorted(),
                    'units': units, 'sliceMemory': show('MemoryCurrent', SLICE), 'sliceMemoryMax': show('MemoryMax', SLICE),
                    'smoke': {'at': smoke_rec['at'], 'failed': [k for k, v in smoke_rec['steps'].items() if v is not True]} if smoke_rec else None},
                   ensure_ascii=False))


def check_username(username: str):
    if not re.fullmatch(r'[A-Za-z0-9_.\-一-鿿]{2,40}', username):
        stop('the username must be 2-40 letters, digits, Chinese characters, _ . or -')


def with_gateway_stopped(work):
    """Run `work(release)` on the account store with the dev gateway and the registration runner stopped, then restart the dev
    units; a RuntimeError from `work` restarts them too and stops this step. Returns what `work` returned."""
    if not L.current.is_symlink():
        stop('nothing activated')
    host = settings()['host']
    release = L.current.resolve()
    run(['systemctl', 'stop', REG, GW])
    try:
        result = work(release)
    except RuntimeError as e:
        restart_all(release.name, host)
        stop(str(e))
    restart_all(release.name, host)
    return result


def accounts_add(username: str, admin: bool, owner: bool, gateway_admin: bool):
    """A named dev account: the console's owner (also a gateway administrator) or one of its administrators, and the gateway's
    administrator flag, as production's roles file and account store give them."""
    check_username(username)
    target = L.passwords / username
    if target.exists():
        stop(f'{target} exists; the account was created before')
    password = secrets.token_urlsafe(12)

    def work(release):
        out = json.loads(store_call(release, CREATE_JS, {'U': username, 'P': password, 'A': '1' if owner or gateway_admin else '0'}))
        write_text(target, password + '\n', 0o600)
        if owner or admin:
            update_roles(owner=out['id'] if owner else None, admin=out['id'] if admin and not owner else None)

    with_gateway_stopped(work)
    role = 'owner' if owner else 'administrator' if admin else 'member'
    say(f'account {username} created ({role}{", gateway administrator" if owner or gateway_admin else ""}); its first password is in {target}')


def accounts_password(username: str, generate: bool = False):
    """Set a dev account's password from standard input (one line), or with `generate` make a random one here;
    /etc/muse-dev/passwords/<username> then holds it."""
    check_username(username)
    if username in PROBES:
        stop('the probe accounts keep their passwords in probe.json')
    password = secrets.token_urlsafe(12) if generate else sys.stdin.readline().rstrip('\n')
    if not 1 <= len(password) <= 128:
        stop('expected one line holding a password of 1-128 characters')

    def work(release):
        store_call(release, RESET_JS, {'U': username, 'P': password})
        write_text(L.passwords / username, password + '\n', 0o600)

    with_gateway_stopped(work)
    say(f'password of {username} set; it is in {L.passwords / username}')


def accounts_disable(username: str, disabled: bool):
    """Disable a dev account, so it no longer signs in, and take it off the dev console's administrators; enabling restores both.
    /etc/muse-dev/disabled.json keeps whether a disabled account was an administrator."""
    check_username(username)
    if username in PROBES:
        stop('smoke signs in with the probe accounts')
    record, roles_file = L.etc / 'disabled.json', L.etc / 'roles.json'
    saved = json.loads(record.read_text()) if record.exists() else {}
    roles = json.loads(roles_file.read_text())

    def work(release):
        account = json.loads(store_call(release, DISABLE_JS, {'U': username, 'D': '1' if disabled else '0', 'O': roles['owner']}))['id']
        admins = set(roles.get('admins', []))
        if disabled:
            saved[username] = {'id': account, 'admin': account in admins}
            admins.discard(account)
        elif saved.pop(username, {}).get('admin'):
            admins.add(account)
        roles['admins'] = sorted(admins)
        write_text(roles_file, json.dumps(roles) + '\n', 0o640, 'root', CON_USER)
        write_text(record, json.dumps(saved) + '\n', 0o600)

    with_gateway_stopped(work)
    say(f'{username} {"disabled and off the dev console administrators" if disabled else "enabled"}')


def write_models(models: dict, source: str, credential: str):
    """Replace the dev model directory, record where its key came from (never the key), and restart the dev units."""
    path = L.gw_data / 'model.json.native'
    tmp = path.with_name(path.name + '.dev-tmp')
    fd = os.open(tmp, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
    with os.fdopen(fd, 'w') as f:
        f.write(json.dumps(models))
    shutil.chown(tmp, GW_USER, GW_USER)
    os.replace(tmp, path)
    write_text(L.ops / 'model-key.json', json.dumps({'at': time.strftime('%Y-%m-%dT%H:%M:%S%z'), 'from': source, 'credential': credential,
                                                     'routes': sorted(models['providers'])}, ensure_ascii=False) + '\n', 0o600)
    restart_all(L.current.resolve().name, settings()['host'])


def model_key():
    """Install a test model key read from standard input (one line, not echoed) behind the synthetic dev providers."""
    key = sys.stdin.readline().strip()
    if not re.fullmatch(r'[\x21-\x7e]{16,512}', key):
        stop('expected one line holding the key')
    current = json.loads((L.gw_data / 'model.json.native').read_text())
    models = synthetic_models()
    models.update(credentials={'DEV_TEST_KEY': key}, revision=int(current.get('revision', 0)) + 1,
                  metadataRevision=int(current.get('metadataRevision', 0)) + 1)
    write_models(models, 'standard input', 'DEV_TEST_KEY')
    say('test model key installed; the dev gateway restarted')


def origin_of(url) -> str:
    u = urlsplit(str(url or ''))
    return f'{u.scheme}://{u.netloc}'


def dev_models_from_production(prod: dict, dev: dict) -> tuple[dict, list]:
    """Dev's model directory from production's: every provider that calls 剧变 (JUBIAN_ORIGIN) and the one credential they share,
    nothing else of production's credentials; dev's own revision counters move on by one. Returns the directory and the production
    routes left out (another host). Raises ValueError when production's 剧变 providers share no single valid key."""
    unknown = sorted(set(prod) - {'version', 'revision', 'metadataRevision', 'credentials', 'providers'})
    if unknown:
        raise ValueError("production's model directory has fields this tool does not copy: " + ', '.join(unknown))
    jubian = {route: p for route, p in prod['providers'].items() if origin_of(p.get('baseURL')) == JUBIAN_ORIGIN}
    refs = {p.get('apiKeyEnv') for p in jubian.values()}
    if len(refs) != 1:
        raise ValueError(f"production's 剧变 providers use {len(refs)} credential references, not one")
    (ref,) = refs
    key = prod['credentials'].get(ref)
    if not isinstance(key, str) or not re.fullmatch(r'[\x21-\x7e]{16,4096}', key):
        raise ValueError(f'production credential {ref} is not one key')
    models = {'version': prod['version'], 'revision': int(dev.get('revision', 0)) + 1, 'metadataRevision': int(dev.get('metadataRevision', 0)) + 1,
              'credentials': {ref: key}, 'providers': copy.deepcopy(jubian)}
    return models, sorted(set(prod['providers']) - set(jubian))


def production_model_file() -> Path:
    """The live production gateway's model directory: its process's MUSE_MODEL_CONFIG with `.native`, as gateway.mjs opens it."""
    pid = show('MainPID', PROD_UNIT)
    if pid in ('', '0'):
        stop(f'{PROD_UNIT} is not running')
    env = Path(f'/proc/{pid}/environ').read_bytes().split(b'\0')
    value = next((e.split(b'=', 1)[1].decode() for e in env if e.startswith(b'MUSE_MODEL_CONFIG=')), '')
    if not value.startswith('/'):
        stop(f'{PROD_UNIT} runs without an absolute MUSE_MODEL_CONFIG')
    return Path(value + '.native')


def model_key_from_production():
    """Owner 12-04: dev calls 剧变 with production's 剧变 key. The key is copied here, root to the dev gateway's 0600 file only."""
    source = production_model_file()
    try:
        models, skipped = dev_models_from_production(json.loads(source.read_text()), json.loads((L.gw_data / 'model.json.native').read_text()))
    except ValueError as e:
        stop(str(e))
    (credential,) = models['credentials']
    write_models(models, str(source), credential)
    say(f"production's 剧变 key ({credential}) copied into the dev model directory with {len(models['providers'])} 剧变 routes"
        + (f'; left out (not 剧变): {", ".join(skipped)}' if skipped else '') + '; the dev gateway restarted')


# ---------------------------------------------------------------- dev spending at 剧变

def spend_records(lines) -> tuple[list, str | None]:
    """Dev's model requests in `journalctl -o json` lines of the dev gateway, one record each with every 剧变 request id it
    caused (the final attempt's, each supplier attempt's and each passed-over model's), and the last journal cursor seen."""
    records, cursor = [], None
    for line in lines:
        try:
            entry = json.loads(line)
        except ValueError:
            continue
        if not isinstance(entry, dict):
            continue
        cursor = entry.get('__CURSOR', cursor)
        message = entry.get('MESSAGE')
        if not isinstance(message, str) or not message.startswith(METADATA_MARK):
            continue
        try:
            r = json.loads(message[len(METADATA_MARK):])
        except ValueError:
            continue
        if not isinstance(r, dict):
            continue
        parts = [r] + [a for key in ('supplier_attempts', 'model_fallbacks') for a in (r.get(key) or []) if isinstance(a, dict)]
        ids = [p.get('upstream_request_id') for p in parts]
        ids = list(dict.fromkeys(i for i in ids if isinstance(i, str) and JUBIAN_REQUEST_ID.fullmatch(i)))
        try:
            at = time.strftime('%Y-%m-%dT%H:%M:%S%z', time.localtime(int(entry['__REALTIME_TIMESTAMP']) / 1e6))
        except (KeyError, TypeError, ValueError):
            at = None
        records.append({'at': at, 'serverRequestId': r.get('server_request_id'), 'route': r.get('route'),
                        'requestedModel': r.get('requested_model'), 'answeredModel': r.get('answered_model') or r.get('response_model'),
                        'clientStatus': r.get('client_status'), 'jubianRequestIds': ids, 'usage': r.get('usage')})
    return records, cursor


def spend_record() -> int:
    """Append the dev gateway's model requests logged since the last run to spend/jubian-requests.jsonl and move the saved
    journal cursor on. This host's journal keeps about two days, so muse-dev-spend.timer runs every 10 minutes. A record can
    repeat after a crash between the append and the cursor write; serverRequestId tells repeats apart. Returns how many were appended."""
    L.spend.mkdir(mode=0o750, exist_ok=True)
    with open(L.spend / '.lock', 'w') as held:
        fcntl.flock(held, fcntl.LOCK_EX)
        cursor_file = L.spend / 'journal-cursor'
        cursor = cursor_file.read_text().strip() if cursor_file.exists() else ''
        r = run(['journalctl', '-u', GW, '-o', 'json', '--no-pager', '-q', *(['--after-cursor', cursor] if cursor else [])], check=False)
        if r.returncode and r.stderr.strip():
            stop('journalctl: ' + clean(r.stderr.strip().splitlines()[-1]))
        records, last = spend_records(r.stdout.splitlines())
        if records:
            fd = os.open(L.spend / 'jubian-requests.jsonl', os.O_WRONLY | os.O_CREAT | os.O_APPEND, 0o640)
            with os.fdopen(fd, 'a') as f:
                f.write(''.join(json.dumps(x, ensure_ascii=False) + '\n' for x in records))
        if last:
            write_text(cursor_file, last + '\n', 0o600)
    return len(records)


def spend_find(server_request_id: str) -> dict | None:
    path = L.spend / 'jubian-requests.jsonl'
    if not server_request_id or not path.exists():
        return None
    for line in reversed(path.read_text().splitlines()):
        try:
            rec = json.loads(line)
        except ValueError:
            continue
        if rec.get('serverRequestId') == server_request_id:
            return rec
    return None


def model_chat(host: str, member: str) -> tuple[bool, bool, dict]:
    """One short chat as the probe member through the desktop model route, then its record in the spending file. Returns whether
    the chat answered, whether its 剧变 request id was recorded, and notes."""
    route, model = SMOKE_CHAT
    st, h, raw = request(GW_PORT, 'POST', f'/api/desktop-models/{route}/direct/chat/completions', host, cookie=member, timeout=120,
                         body={'model': model, 'messages': [{'role': 'user', 'content': '只回复一个字：好'}], 'max_tokens': 16, 'stream': False})
    try:
        answer = json.loads(raw)
    except ValueError:
        answer = None
    answered = st == 200 and isinstance(answer, dict) and bool(answer.get('choices'))
    server_id = h.get('x-muse-server-request-id', '')
    found = None
    if wait_for(lambda: spend_record() >= 0 and (spend_find(server_id) or {}).get('jubianRequestIds'), 30):
        found = spend_find(server_id)
    return answered, bool(found), {'status': st, 'model': model, 'answeredBy': h.get('x-muse-model-answered'),
                                   'jubianRequestIds': (found or {}).get('jubianRequestIds', [])}


# ---------------------------------------------------------------- nginx and the door

def nginx_test_or_restore(previous: str | None) -> bool:
    if run(['nginx', '-t'], check=False).returncode == 0:
        run(['systemctl', 'reload', 'nginx'])
        return True
    if previous is None:
        L.nginx_site.unlink(missing_ok=True)
    else:
        L.nginx_site.write_text(previous)
    say('nginx -t failed; the dev site file is back as it was and nginx was not reloaded')
    return False


def novel_files_enabled(marker: Path) -> bool:
    return delivery_enabled(marker)


def delivery_enabled(marker: Path) -> bool:
    """Only an empty regular file under the deployment owner's control enables the reader."""
    try:
        info = marker.lstat()
    except FileNotFoundError:
        return False
    return (stat.S_ISREG(info.st_mode) and info.st_size == 0
            and info.st_uid == os.geteuid() and not info.st_mode & 0o022)


def nginx_apply():
    s = settings()
    host = s['host']
    if s['door'] == 'basic' and not L.htpasswd.exists():
        stop(f'{L.htpasswd} has no users yet; add one with: dev.py door <name>')
    previous = L.nginx_site.read_text() if L.nginx_site.exists() else None
    backup = L.ops / f'nginx-muse-dev.conf.{time.strftime("%Y%m%dT%H%M%S")}'
    if previous is not None:
        write_text(backup, previous, 0o600)
    cert = L.p(f'/etc/letsencrypt/live/{host}/fullchain.pem')
    if not cert.exists():
        write_text(L.nginx_site, nginx_site(host, s['door'], s.get('allow', ()), with_tls=False))
        if not nginx_test_or_restore(previous):
            stop('nginx refused the ACME-only site')
        r = run(['certbot', 'certonly', '--webroot', '-w', str(L.acme), '-d', host, '--non-interactive', '--keep-until-expiring'], check=False)
        if r.returncode or not cert.exists():
            say('certbot: ' + clean((r.stderr or r.stdout).strip().splitlines()[-1] if (r.stderr or r.stdout).strip() else 'no output'))
            stop(f'no certificate for {host}; does its DNS record point at this server? The ACME-only site stays (it answers only ACME)')
        say(f'certificate for {host} issued')
    write_text(L.nginx_site, nginx_site(host, s['door'], s.get('allow', ()),
                                      novel_files=novel_files_enabled(L.etc / 'novel-files.enabled'),
                                      hongguo_files=delivery_enabled(L.etc / 'hongguo-files.enabled')))
    if not nginx_test_or_restore(previous):
        stop('nginx refused the dev site')
    say(f'dev site live on https://{host}/ (door {s["door"]}); previous file saved as {backup.name if previous is not None else "none"}')


def nginx_undo():
    if not L.nginx_site.exists():
        stop('no dev site')
    write_text(L.ops / f'nginx-muse-dev.conf.removed-{time.strftime("%Y%m%dT%H%M%S")}', L.nginx_site.read_text(), 0o600)
    L.nginx_site.unlink()
    if run(['nginx', '-t'], check=False).returncode:
        stop('nginx -t fails even without the dev site; nothing reloaded')
    run(['systemctl', 'reload', 'nginx'])
    say('dev site removed; nginx reloaded (the certificate stays)')


def door_mode(mode: str):
    """Switch the dev site between the door password ("basic") and no door ("open": only the gateway's sign-in). Door users and
    their password files stay, so switching back takes effect at once. dev.json goes back if nginx refuses the new site."""
    if mode not in ('basic', 'open'):
        stop('door-mode takes basic or open')
    s = settings()
    previous = (L.etc / 'dev.json').read_text()
    write_text(L.etc / 'dev.json', json.dumps({**s, 'door': mode}) + '\n')
    try:
        nginx_apply()
    except SystemExit:
        write_text(L.etc / 'dev.json', previous)
        raise
    say(f'door {s["door"]} -> {mode}' + ('; anyone reaching the site now sees the sign-in page' if mode == 'open' else ''))


def door(name: str, generate: bool = False):
    """Add or replace a door user. The password comes from standard input (one line), or with `generate` is made here and kept
    only in /etc/muse-dev/passwords/door-<name> (root, 0600); nginx keeps its apr1 hash."""
    if not re.fullmatch(r'[A-Za-z0-9_.-]{2,40}', name):
        stop('the door user name must be 2-40 letters, digits, _ . or -')
    if generate:
        password = secrets.token_urlsafe(12)
        write_text(L.passwords / f'door-{name}', password + '\n', 0o600)
    else:
        password = sys.stdin.readline().rstrip('\n')
    if len(password) < 10:
        stop('expected one line holding a password of at least 10 characters')
    hashed = run(['openssl', 'passwd', '-apr1', '-stdin'], input=password + '\n').stdout.strip()
    lines = [l for l in (L.htpasswd.read_text().splitlines() if L.htpasswd.exists() else []) if l and not l.startswith(name + ':')]
    write_text(L.htpasswd, '\n'.join(lines + [f'{name}:{hashed}']) + '\n', 0o640, 'root', 'www-data')
    if L.nginx_site.exists():
        run(['systemctl', 'reload', 'nginx'])
    say(f'door user {name} saved ({len(lines) + 1} users)' + (f'; its password is in {L.passwords}/door-{name}' if generate else ''))


# ---------------------------------------------------------------- promotion

def promote_problems(name: str) -> tuple[list, dict]:
    """Why release `name` may not go to production yet, and its build record."""
    release = L.releases / name
    if not (release / 'build.json').exists():
        return [f'no release {name}'], {}
    rec = json.loads((release / 'build.json').read_text())
    problems = verify_manifest(release)
    try:
        smoke_rec = json.loads((L.ops / f'smoke-{name}.json').read_text())
        if smoke_rec.get('commit') != rec['commit'] or any(v is not True for v in smoke_rec['steps'].values()):
            problems.append(f'the smoke record of {name} does not confirm every check passed')
    except (OSError, ValueError):
        problems.append(f'{name} has no smoke record; activate it in dev and run smoke first')
    base, _ = production_base()
    if str(base) != rec['base']['release']:
        problems.append(f'production now runs {base.name}, not the base {Path(rec["base"]["release"]).name}; build again on the live release')
    for part, target in (('platform', L.prod_releases / name), ('console', L.console_releases / rec['consoleName'])):
        if target.exists() and verify_manifest(release, part, target):
            problems.append(f'{target} exists and differs from the dev tree')
    return problems, rec


def promote_check(name: str):
    problems, rec = promote_problems(name)
    hints = promotion_hints(L.releases / name, rec) if rec else {}
    say(json.dumps({'release': name, 'commit': rec.get('commit'), 'problems': problems, 'hints': hints,
                    'gatewayTarget': str(L.prod_releases / name), 'consoleTarget': str(L.console_releases / rec.get('consoleName', '?'))},
                   ensure_ascii=False))


def promote_copy(name: str):
    problems, rec = promote_problems(name)
    if problems:
        stop('; '.join(problems))
    release = L.releases / name
    for part, target in (('platform', L.prod_releases / name), ('console', L.console_releases / rec['consoleName'])):
        if target.exists():
            say(f'{target} already holds the same tree')
            continue
        partial = target.with_name(target.name + '.partial')
        if partial.exists():
            shutil.rmtree(partial)
        run(['cp', '-a', str(release / part), str(partial)])
        bad = verify_manifest(release, part, partial)
        if bad:
            shutil.rmtree(partial)
            stop(f'the copy of {part} does not match: ' + '; '.join(bad))
        os.rename(partial, target)
        say(f'{part} copied to {target} and verified')
    say(f'next: dev.py promote-activate {name} (gateway), then deploy/console/release.sh stage/switch {rec["commit"][:10]} (console)')


def prod_dropins() -> list:
    return [Path(p).name for p in show('DropInPaths', PROD_UNIT).split()]


def prod_health(expected_sub: str, old_pid: str, timeout: int = 150) -> dict:
    started, forced, last = time.monotonic(), False, None
    while time.monotonic() - started < timeout:
        st, pid = show('ActiveState', PROD_UNIT), show('MainPID', PROD_UNIT)
        if not forced and time.monotonic() - started >= 25 and st == 'deactivating' and pid == old_pid and pid != '0':
            os.kill(int(pid), signal.SIGKILL)
            forced = True
        if st == 'active' and pid not in ('0', old_pid) and cwd_of(pid) == expected_sub:
            last = request(PROD_PORT, 'GET', '/login', PROD_HOST, timeout=3)[0]
            if last == 200:
                reg = request(PROD_PORT, 'GET', '/register', PROD_HOST, timeout=3)[0]
                if reg != 403:
                    raise RuntimeError(f'GET /register answered {reg}, not 403')
                return {'pid': int(pid), 'downSeconds': round(time.monotonic() - started), 'forcedStop': forced}
        time.sleep(1)
    raise RuntimeError(f'the production gateway did not answer GET /login 200 within {timeout} s (last {last})')


def backup_prod_ledger() -> dict:
    folder = Path(PROD_LEDGER_BACKUPS) / time.strftime('%Y%m%dT%H%M%S')
    folder.parent.mkdir(mode=0o755, exist_ok=True)
    folder.mkdir(mode=0o700)
    shutil.chown(folder, PROD_GATEWAY_USER, PROD_GATEWAY_USER)
    dest = folder / 'credit.sqlite'
    r = run([*as_user(PROD_GATEWAY_USER), 'sqlite3', '-cmd', '.timeout 5000', PROD_LEDGER, f"VACUUM INTO '{dest}';"], check=False, timeout=900)
    if r.returncode or not dest.is_file():
        stop(f'the ledger copy to {dest} failed; nothing changed')
    check_ = sqlite_value(str(dest), 'PRAGMA quick_check;', PROD_GATEWAY_USER)
    if check_ != 'ok':
        stop(f'the ledger copy {dest} fails quick_check; nothing changed')
    return {'path': str(dest), 'bytes': dest.stat().st_size, 'sha256': sha256(dest)}


def promote_activate(name: str):
    problems, rec = promote_problems(name)
    target = L.prod_releases / name
    if not target.exists():
        problems.append(f'{target} is missing; run promote-copy first')
    record = L.ops / 'promotion.json'
    if problems:
        stop('; '.join(problems))
    node = exec_node(PROD_UNIT)
    old_sub, old_pid = show('WorkingDirectory', PROD_UNIT), show('MainPID', PROD_UNIT)
    before = {'ledger': user_version(PROD_LEDGER, PROD_GATEWAY_USER), 'video': user_version(PROD_VIDEO, PROD_GATEWAY_USER)}
    say('copying the production ledger before the switch ...')
    backup = backup_prod_ledger()
    d = L.systemd / (PROD_UNIT + '.d')
    path = d / promote_dropin_name([p.name for p in d.glob('*.conf')], name)
    write_text(path, promote_dropin(str(target), node, name, rec['commit']))
    run(['systemctl', 'daemon-reload'])
    new_sub = f'{target}/{PROD_SUB}'
    if show('WorkingDirectory', PROD_UNIT) != new_sub or prod_dropins()[-1:] != [path.name]:
        path.unlink()
        run(['systemctl', 'daemon-reload'])
        stop('after daemon-reload the unit does not point at the promoted release; drop-in removed, nothing restarted')
    state = {'state': 'active', 'release': name, 'commit': rec['commit'], 'dropin': str(path), 'from': old_sub, 'before': before,
             'ledgerCopy': backup, 'at': time.strftime('%Y-%m-%dT%H:%M:%S%z')}
    write_text(record, json.dumps(state) + '\n', 0o600)
    say(f'drop-in {path.name} written; restarting the production gateway once')
    run(['systemctl', 'restart', '--no-block', PROD_UNIT])
    try:
        result = prod_health(new_sub, old_pid)
    except RuntimeError as e:
        say(f'promotion failed: {e}; removing the drop-in')
        path.unlink(missing_ok=True)
        run(['systemctl', 'daemon-reload'])
        after = {'ledger': user_version(PROD_LEDGER, PROD_GATEWAY_USER), 'video': user_version(PROD_VIDEO, PROD_GATEWAY_USER)}
        if after != before:
            say(f'WARNING: the promoted release moved the ledger or video project file from {before} to {after}; the previous release '
                'may refuse them. Use that release\'s own way back (its labels) before restarting it.')
        old_pid2 = show('MainPID', PROD_UNIT)
        run(['systemctl', 'restart', '--no-block', PROD_UNIT])
        try:
            prod_health(old_sub, old_pid2)
            say('back on ' + old_sub)
        except RuntimeError as again:
            say(f'and the previous release did not come back: {again}; THE GATEWAY MAY BE DOWN, needs a person now')
        write_text(record, json.dumps({**state, 'state': 'failed', 'error': str(e)}) + '\n', 0o600)
        stop(f'{name} not promoted')
    state.update(result, after={'ledger': user_version(PROD_LEDGER, PROD_GATEWAY_USER), 'video': user_version(PROD_VIDEO, PROD_GATEWAY_USER)})
    write_text(record, json.dumps(state) + '\n', 0o600)
    say(json.dumps(state))


def promote_undo():
    try:
        state = json.loads((L.ops / 'promotion.json').read_text())
    except (OSError, ValueError):
        stop('no promotion record')
    if state.get('state') != 'active':
        stop(f'the last promotion is {state.get("state")}, not active')
    now = {'ledger': user_version(PROD_LEDGER, PROD_GATEWAY_USER), 'video': user_version(PROD_VIDEO, PROD_GATEWAY_USER)}
    if now != state['before']:
        stop(f'the ledger or video project file moved from {state["before"]} to {now} under the promoted release; the release before it may '
             'refuse them. Label them back the way that release\'s own undo does, then run promote-undo again')
    path = Path(state['dropin'])
    if prod_dropins()[-1:] != [path.name]:
        stop(f'production has switched since this promotion (its last drop-in is not {path.name}); use that switch\'s own way back')
    old_pid = show('MainPID', PROD_UNIT)
    path.unlink(missing_ok=True)
    run(['systemctl', 'daemon-reload'])
    if show('WorkingDirectory', PROD_UNIT) != state['from']:
        stop(f'without the drop-in the unit runs {show("WorkingDirectory", PROD_UNIT)}, not {state["from"]}; nothing restarted')
    run(['systemctl', 'restart', '--no-block', PROD_UNIT])
    result = prod_health(state['from'], old_pid)
    write_text(L.ops / 'promotion.json', json.dumps({**state, 'state': 'undone', 'undo': result}) + '\n', 0o600)
    say(json.dumps({'undone': state['release'], 'backOn': state['from'], **result}))


# ---------------------------------------------------------------- entry

def main(argv):
    global LOG
    if not argv:
        sys.exit(__doc__)
    mode, args = argv[0], argv[1:]
    if mode == 'expected-diff':
        if len(args) != 3:
            sys.exit('usage: dev.py expected-diff <repo> <base commit> <commit>')
        print('\n'.join(expected_diff(*args)))
        return
    if os.geteuid() != 0:
        sys.exit('run as root on the server')
    read_only = {'check': check, 'base': lambda: say(json.dumps(dict(zip(('release', 'commit'), map(str, production_base()))))),
                 'status': status}
    if mode in read_only and not args:
        read_only[mode]()
        return
    if mode == 'promote-check' and len(args) == 1:
        promote_check(args[0])
        return
    if mode == 'spend-record' and not args:
        say(f'{spend_record()} dev model requests appended to {L.spend / "jubian-requests.jsonl"}')
        return
    held = lock()
    LOG = L.ops / f'{time.strftime("%Y%m%d")}-dev.log'
    say(f'== dev.py {mode} {" ".join(args)}')
    if mode == 'retire-old' and not args:
        retire_old()
    elif mode == 'retire-old-undo' and not args:
        retire_old_undo()
    elif mode == 'setup' and args and args[0].startswith('--host='):
        door_kind = next((a.split('=', 1)[1] for a in args if a.startswith('--door=')), 'basic')
        allow = next((a.split('=', 1)[1].split(',') for a in args if a.startswith('--allow=')), [])
        setup(args[0].split('=', 1)[1], door_kind, allow)
    elif mode == 'build' and len(args) == 1:
        build(args[0])
    elif mode == 'activate' and len(args) <= 1:
        activate(args[0] if args else None)
    elif mode == 'smoke' and not args:
        smoke()
    elif mode == 'rollback' and not args:
        rollback()
    elif mode == 'accounts' and len(args) >= 2 and args[0] == 'add' and set(args[2:]) <= {'--admin', '--owner', '--gateway-admin'} \
            and not {'--admin', '--owner'} <= set(args):
        accounts_add(args[1], '--admin' in args, '--owner' in args, '--gateway-admin' in args)
    elif mode == 'accounts' and len(args) in (2, 3) and args[0] == 'password' and args[2:] in ([], ['--generate']):
        accounts_password(args[1], args[2:] == ['--generate'])
    elif mode == 'accounts' and len(args) == 2 and args[0] in ('disable', 'enable'):
        accounts_disable(args[1], args[0] == 'disable')
    elif mode == 'model-key' and not args:
        model_key()
    elif mode == 'model-key' and args == ['--from-production']:
        model_key_from_production()
    elif mode == 'nginx-apply' and not args:
        nginx_apply()
    elif mode == 'nginx-undo' and not args:
        nginx_undo()
    elif mode == 'door-mode' and len(args) == 1:
        door_mode(args[0])
    elif mode == 'door' and (len(args) == 1 or len(args) == 2 and args[1] == '--generate'):
        door(args[0], len(args) == 2)
    elif mode == 'promote-copy' and len(args) == 1:
        promote_copy(args[0])
    elif mode == 'promote-activate' and len(args) == 1:
        promote_activate(args[0])
    elif mode == 'promote-undo' and not args:
        promote_undo()
    else:
        sys.exit(__doc__)
    held.close()


if __name__ == '__main__':
    main(sys.argv[1:])
