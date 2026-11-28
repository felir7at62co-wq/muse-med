"""剧壳 import timer: runs services/muse-accounts/shell-import.mjs every 4 hours as muse-gateway, with the owner's saved connector
tokens (account e09df2b74ccdc10c, owner 2026-11-28). Root, on the server. The job runs from its own copy of services/muse-accounts
at one main commit C, not from the gateway release; the gateway never imports these files, and moving the job to a newer commit
restarts nothing.
 shell-import-timer.py prepare C | trial C | check C | install C | status | run-now | remove
prepare  verifies incoming/muse-accounts-<C>.tar against incoming/SHA256SUMS and that it is a git archive of C, extracts it (regular
         files, root 0644/0755) into /opt/muse/platform/releases/shell-import-<C>, and imports the job's modules as muse-gateway.
trial    one run of C as muse-gateway with the live key and connector folder for an account that has no tokens: it must stop at
         `not-ready:nexus:none` before any upstream call. It opens shell-imports.sqlite and drama_spend.sqlite, creating them when
         absent; when C's SHELL_IMPORT_RULES differ from the database's, that open forgets the job's matches, file checks and hashes.
check    prerequisites and the two unit files install would write for C; changes nothing.
install  creates /var/lib/muse-shell-import (muse-gateway:muse-console 2750) when absent, writes muse-shell-import.service (running C)
         and .timer, daemon-reload, enables the timer. The timer is Persistent: when a slot passed while it was off (as after
         `remove` or a disabled timer), one run starts at install; otherwise the next run is the next 4-hour slot.
status   timer state, the commit the service runs, next and last run, and the last runs' summary lines (counts only).
run-now  starts one run and waits for it (at most 3 hours), then prints its summary line.
remove   disables the timer and deletes both unit files; the import folder and shell-imports.sqlite stay.
C is a full or at least 10-character commit id. Never opens the connector key file (lstat only), the connector databases or any env
file; prints counts and states only."""
import grp, os, pwd, re, stat, subprocess, sys, time
from pathlib import Path

COMMIT = sys.argv[2] if len(sys.argv) > 2 else ''
if COMMIT and not re.fullmatch(r'[0-9a-f]{10,40}', COMMIT): sys.exit('STOP: the commit must be 10 to 40 lowercase hex characters')
SHORT = COMMIT[:10]
RELEASE = f'/opt/muse/platform/releases/shell-import-{SHORT}'
OPS = Path('/opt/muse/platform/operations/shell-import')
TAR = OPS / 'incoming' / f'muse-accounts-{SHORT}.tar'
SUMS = OPS / 'incoming' / 'SHA256SUMS'
SUB = f'{RELEASE}/gateway/services/muse-accounts'
NODE = '/opt/muse/runtime/node-v22.22.0-linux-x64/bin/node'
USER, GROUP = 'muse-gateway', 'muse-console'
ACCOUNT = 'e09df2b74ccdc10c'
ROOT = Path('/var/lib/muse-shell-import')
CONNECTORS = Path('/var/lib/muse/accounts/connectors')
CKEY, CKEY_ID = Path('/etc/muse/connector.key'), 'connector-key'
SERVICE, TIMER = 'muse-shell-import.service', 'muse-shell-import.timer'
UNIT_DIR = Path('/etc/systemd/system')
GATEWAY = 'muse-minimal-accounts.service'
# The owner accepted plain http for both connectors on 2026-11-28 (「认可明文，照开」); the same bases as the gateway's r41.1 drop-in.
BASES = [('MUSE_NEXUS_BASE', 'http://nexus.tjhaozew.top/prod-api'), ('MUSE_DRAMA_SHELL_BASE', 'http://drama-web.jubianai.net/api/v1'),
         ('MUSE_CONNECTOR_PLAINTEXT_ALLOWED', 'nexus,drama-shell')]

SERVICE_TEXT = f"""# 剧壳 import (shell-import.mjs): high-spend dramas' 剧壳 scripts into {ROOT} for the console. Written by shell-import-timer.py.
[Unit]
Description=Muse 剧壳 import
After=network-online.target {GATEWAY}
Wants=network-online.target

[Service]
Type=oneshot
User={USER}
WorkingDirectory={SUB}
ExecStart={NODE} --max-old-space-size=768 {SUB}/shell-import.mjs
LoadCredential={CKEY_ID}:{CKEY}
Environment=MUSE_CONNECTOR_KEY_FILE=/run/credentials/{SERVICE}/{CKEY_ID}
Environment=MUSE_CONNECTORS_DIR={CONNECTORS}
Environment=MUSE_SHELL_IMPORT_ACCOUNT={ACCOUNT}
Environment=MUSE_SHELL_IMPORT_ROOT={ROOT}
""" + ''.join(f'Environment={n}={v}\n' for n, v in BASES) + f"""UMask=0027
Nice=10
CPUWeight=20
IOWeight=20
MemoryMax=1G
TimeoutStartSec=3h
ProtectSystem=strict
ProtectHome=yes
PrivateTmp=yes
NoNewPrivileges=yes
ReadWritePaths={CONNECTORS} {ROOT}
"""
TIMER_TEXT = f"""# Every 4 hours (Beijing time 02:20, 06:20, …). Written by shell-import-timer.py.
[Unit]
Description=Muse 剧壳 import every 4 hours

[Timer]
OnCalendar=*-*-* 02/4:20:00 Asia/Shanghai
RandomizedDelaySec=10min
Persistent=true
Unit={SERVICE}

[Install]
WantedBy=timers.target
"""
SUMMARY = re.compile(r'\[shell-import\] (\{"result":"[^"]{0,80}"(?:,"(?:considered|imported|unchanged|skipped)":\d+)*\})')


def show(prop, unit): return subprocess.run(['systemctl', 'show', unit, '-p', prop, '--value'], capture_output=True, text=True).stdout.strip()
def reload(): subprocess.run(['systemctl', 'daemon-reload'], check=True)
def write(path, text):
    tmp = path.with_name(path.name + '.tmp'); tmp.write_text(text, encoding='utf-8'); os.chmod(tmp, 0o644); os.replace(tmp, path)


def checks():
    """(ok, line) for every prerequisite."""
    out = []
    def add(ok, line): out.append((ok, line))
    for path in (NODE, f'{SUB}/shell-import.mjs', f'{SUB}/script-text.mjs', f'{SUB}/connector-store.mjs'):
        add(os.path.isfile(path), f'{path}: {"present" if os.path.isfile(path) else "ABSENT"}')
    try: uid = pwd.getpwnam(USER).pw_uid; add(True, f'user {USER}: uid {uid}')
    except KeyError: uid = None; add(False, f'user {USER}: ABSENT')
    try: gid = grp.getgrnam(GROUP).gr_gid; add(True, f'group {GROUP}: gid {gid}')
    except KeyError: gid = None; add(False, f'group {GROUP}: ABSENT (the console reads the import folder through it)')
    try:
        st = os.lstat(CKEY); mode = stat.S_IMODE(st.st_mode)
        add(stat.S_ISREG(st.st_mode) and st.st_uid == 0 and mode == 0o600, f'{CKEY}: uid {st.st_uid} mode {mode:o} {st.st_size} bytes; contents never read')
    except FileNotFoundError: add(False, f'{CKEY}: ABSENT')
    try:
        st = os.lstat(CONNECTORS)
        add(stat.S_ISDIR(st.st_mode) and st.st_uid == uid and stat.S_IMODE(st.st_mode) == 0o700, f'{CONNECTORS}: uid {st.st_uid} mode {stat.S_IMODE(st.st_mode):o} (expect {USER} 700)')
    except FileNotFoundError: add(False, f'{CONNECTORS}: ABSENT')
    try:
        st = os.lstat(ROOT); mode = stat.S_IMODE(st.st_mode)
        add(stat.S_ISDIR(st.st_mode) and st.st_uid == uid and st.st_gid == gid and mode == 0o2750, f'{ROOT}: uid {st.st_uid} gid {st.st_gid} mode {mode:o} (expect {USER}:{GROUP} 2750)')
    except FileNotFoundError: add(True, f'{ROOT}: absent; install creates it {USER}:{GROUP} 2750')
    add(True, f'gateway runs from {show("WorkingDirectory", GATEWAY)}; the import runs from its own copy {SUB}')
    return out


def check():
    results = checks()
    for ok, line in results: print(('  ok   ' if ok else '  FAIL ') + line)
    print(f'\n--- {UNIT_DIR / SERVICE}\n{SERVICE_TEXT}\n--- {UNIT_DIR / TIMER}\n{TIMER_TEXT}')
    return all(ok for ok, _ in results)


def install():
    if not check(): sys.exit('STOP: a prerequisite failed; nothing written')
    if not ROOT.exists():
        os.mkdir(ROOT, 0o750); os.chown(ROOT, pwd.getpwnam(USER).pw_uid, grp.getgrnam(GROUP).gr_gid); os.chmod(ROOT, 0o2750)
        print(f'created {ROOT} {USER}:{GROUP} 2750')
    write(UNIT_DIR / SERVICE, SERVICE_TEXT); write(UNIT_DIR / TIMER, TIMER_TEXT); reload()
    r = subprocess.run(['systemd-analyze', 'verify', str(UNIT_DIR / SERVICE), str(UNIT_DIR / TIMER)], capture_output=True, text=True)
    if r.returncode:
        (UNIT_DIR / SERVICE).unlink(); (UNIT_DIR / TIMER).unlink(); reload()
        sys.exit('STOP: systemd-analyze verify refused the units; both removed:\n' + r.stderr[-600:])
    subprocess.run(['systemctl', 'enable', '--now', TIMER], check=True)
    print(f'installed; timer {show("ActiveState", TIMER)}, next run {show("NextElapseUSecRealtime", TIMER) or "?"}')


def summaries(since='-7d', n=6):
    out = subprocess.run(['journalctl', '-u', SERVICE, '--since', since, '-o', 'short-iso', '--no-pager'], capture_output=True, text=True).stdout
    rows = []
    for line in out.splitlines():
        m = SUMMARY.search(line)
        if m: rows.append(line.split(' ', 1)[0] + ' ' + m.group(1))
    return rows[-n:]


def status():
    for unit in (TIMER, SERVICE):
        print(f'{unit}: {show("LoadState", unit)} / {show("ActiveState", unit)} / unit file {show("UnitFileState", unit) or "-"}')
    runs = re.search(r'releases/shell-import-([0-9a-f]{10})/', show('ExecStart', SERVICE))
    print(f'the service runs {runs.group(1) if runs else show("WorkingDirectory", SERVICE) or "-"}')
    print(f'next run {show("NextElapseUSecRealtime", TIMER) or "-"}; last run {show("LastTriggerUSec", TIMER) or "-"}; last result {show("Result", SERVICE) or "-"}')
    rows = summaries()
    print('last runs:' if rows else 'no run summaries in the last 7 days')
    for row in rows: print('  ' + row)
    try: print(f'{ROOT}: {sum(1 for p in ROOT.iterdir() if p.name.startswith("剧壳-"))} drama folders')
    except FileNotFoundError: print(f'{ROOT}: absent')


def run_now():
    if show('LoadState', SERVICE) != 'loaded': sys.exit('STOP: not installed')
    start = time.strftime('%Y-%m-%d %H:%M:%S')
    r = subprocess.run(['systemctl', 'start', SERVICE], timeout=3 * 3600 + 120)
    print(f'run ended: exit {r.returncode}, result {show("Result", SERVICE)}')
    for row in summaries(since=start, n=1): print('  ' + row)


def remove():
    subprocess.run(['systemctl', 'disable', '--now', TIMER], capture_output=True)
    subprocess.run(['systemctl', 'stop', SERVICE], capture_output=True)
    for path in (UNIT_DIR / SERVICE, UNIT_DIR / TIMER):
        if path.exists(): path.unlink(); print(f'removed {path}')
    reload(); print(f'kept {ROOT} and {CONNECTORS}/shell-imports.sqlite')


def prepare():
    import hashlib, tarfile
    if os.path.exists(RELEASE): sys.exit(f'STOP: {RELEASE} exists')
    want = [l.split()[0] for l in SUMS.read_text().splitlines() if l.endswith(TAR.name)]
    h = hashlib.sha256()
    with open(TAR, 'rb') as f:
        for chunk in iter(lambda: f.read(1 << 20), b''): h.update(chunk)
    if want != [h.hexdigest()]: sys.exit('STOP: tarball sha256 differs from SHA256SUMS')
    prefix, base = 'services/muse-accounts/', Path(RELEASE) / 'gateway/services/muse-accounts'
    with tarfile.open(TAR, 'r:') as tf:
        full = tf.pax_headers.get('comment', '')
        if not full.startswith(COMMIT): sys.exit(f'STOP: the tarball is not a git archive of {COMMIT}')
        files = []
        for m in tf.getmembers():
            name = m.name.rstrip('/'); parts = name.split('/')
            if name.startswith('/') or '..' in parts or '' in parts: sys.exit('STOP: unsafe entry name')
            if m.isdir(): continue
            if not name.startswith(prefix) or not m.isreg(): sys.exit(f'STOP: unexpected entry {name[:80]}')
            files.append((name[len(prefix):], tf.extractfile(m).read(), bool(m.mode & 0o111)))
    partial = Path(RELEASE + '.partial')
    if partial.exists(): sys.exit(f'STOP: {partial} exists')
    for rel, data, x in files:
        target = partial / 'gateway/services/muse-accounts' / rel
        target.parent.mkdir(parents=True, exist_ok=True, mode=0o755)
        fd = os.open(target, os.O_WRONLY | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW, 0o600)
        with os.fdopen(fd, 'wb') as out: out.write(data)
        os.chmod(target, 0o755 if x else 0o644)
    for here, dirs, _ in os.walk(partial):
        for d in dirs: os.chmod(os.path.join(here, d), 0o755)
    os.chmod(partial, 0o755); (partial / 'SOURCE_COMMIT').write_text(full + '\n'); os.chmod(partial / 'SOURCE_COMMIT', 0o644)
    os.rename(partial, RELEASE)
    print(f'{RELEASE}: {len(files)} files from {full[:12]}')
    js = ("import {pathToFileURL} from 'node:url';for(const f of ['shell-import.mjs','script-text.mjs','connectors-http.mjs','connector-store.mjs','connector-upstreams.mjs'])"
          "await import(pathToFileURL(" + repr(str(base) + '/') + "+f).href);"
          "const t=new TextDecoder('gb18030',{fatal:true}).decode(Buffer.from([0xc4,0xe3,0xba,0xc3]));console.log('imports ok; gb18030 '+(t==='\\u4f60\\u597d'?'ok':'WRONG'));")
    r = subprocess.run(['systemd-run', '--quiet', '--wait', '--pipe', '--collect', f'--unit=muse-shell-import-prepare-{os.getpid()}', '--working-directory=/',
                        '-p', f'User={USER}', '-p', 'ProtectSystem=strict', '-p', 'PrivateTmp=yes', '-p', 'PrivateNetwork=yes', '-p', 'NoNewPrivileges=yes',
                        '-p', 'RuntimeMaxSec=60', NODE, '--input-type=module'], input=js, capture_output=True, text=True, timeout=120)
    print((r.stdout.strip() or r.stderr.strip()[-300:]) + f' (exit {r.returncode})')
    if r.returncode or 'gb18030 ok' not in r.stdout: sys.exit('STOP: the job\'s modules did not load; nothing installed')


def trial():
    code = (f"import {{pathToFileURL}} from 'node:url';const {{main}}=await import(pathToFileURL('{SUB}/shell-import.mjs').href);"
            "process.exitCode=await main({...process.env,MUSE_CONNECTOR_KEY_FILE:process.env.CREDENTIALS_DIRECTORY+'/" + CKEY_ID + "'});")
    cmd = ['systemd-run', '--quiet', '--wait', '--pipe', '--collect', f'--unit=muse-shell-import-trial-{os.getpid()}', '--working-directory=/',
           '-p', f'User={USER}', '-p', 'ProtectSystem=strict', '-p', 'PrivateTmp=yes', '-p', 'PrivateNetwork=yes', '-p', 'NoNewPrivileges=yes',
           '-p', 'RuntimeMaxSec=120', '-p', f'ReadWritePaths={CONNECTORS}', '-p', f'LoadCredential={CKEY_ID}:{CKEY}',
           '-p', 'Environment=MUSE_SHELL_IMPORT_ACCOUNT=trial-no-tokens', '-p', 'Environment=MUSE_SHELL_IMPORT_ROOT=/tmp/shell-import-trial',
           '-p', f'Environment=MUSE_CONNECTORS_DIR={CONNECTORS}'] + [x for n, v in BASES for x in ('-p', f'Environment={n}={v}')] + [NODE, '--input-type=module']
    r = subprocess.run(cmd, input=code, capture_output=True, text=True, timeout=180)
    said = SUMMARY.findall(r.stderr)
    print(f'trial: exit {r.returncode}, summary {said or r.stderr.strip()[-200:]}; spend table {(CONNECTORS / "drama_spend.sqlite").exists()}')
    if r.returncode or said != ['{"result":"not-ready:nexus:none"}']: sys.exit('STOP: trial did not stop where it should')
    print('trial passed')

if __name__ == '__main__':
    if os.geteuid() != 0: sys.exit('run as root')
    cmd = sys.argv[1] if len(sys.argv) > 1 else ''
    if cmd in ('prepare', 'trial', 'check', 'install') and not COMMIT: sys.exit(f'STOP: {cmd} needs the commit: shell-import-timer.py {cmd} <commit>')
    {'prepare': prepare, 'trial': trial, 'check': lambda: sys.exit(0 if check() else 1), 'install': install, 'status': status, 'run-now': run_now, 'remove': remove}.get(
        cmd, lambda: sys.exit(__doc__))()
