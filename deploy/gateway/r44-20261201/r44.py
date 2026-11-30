"""r44 gateway release: main commit COMMIT's services/muse-accounts on a copy of the live r43 release (r44-build.sh), plus
`MUSE_CONSOLE_PAGES=/console` (the /admin page and administrators' /feedback page go to the console), the 剧变 sync
(`MUSE_JUBIAN_SYNC=on`, manuscripts into the 剧壳 import folder) and two nginx edits (/console/ read timeout 90 s; the /data/ web
entry removed, its service, Muse client and health APIs kept).

Root, on the server, except `local-trial`. Modes:
  check          read-only: live unit, r44 release, drop-ins, nginx files, import folder
  stage          start muse-r44-staging.service (127.0.0.1:19396) from the r44 release with its own empty state and key, no live
                 environment files; makes two probe accounts there
  stage-check    probe staging: sign-in page and its look, sign-in, /account, the /admin and /feedback redirects, the start log
  stage-stop     stop staging and delete its state folder
  activate       write the r44 drop-in, daemon-reload, restart once, health GET /login 200 from r44; on failure back to r43
  after          read-only: same process, restarts, journal errors, nginx status counts since activation
  undo [--dry-run]  remove the r44 drop-in and restart once onto r43
  nginx-check    write the two edited nginx files under OPS/nginx and test them with nginx -t against a copy of nginx.conf
  nginx-apply    back up and replace the two files, nginx -t, reload (no restart); restores the backup when -t fails
  nginx-undo     put the backed-up files back, nginx -t, reload
  local-trial <muse-accounts dir> <node>   any machine: run that gateway on a free port in a temporary folder and probe it
Prints states and counts only. It never opens an environment file, a key, a token or a database, never reads the unit's
Environment, and masks the data station key when it shows the nginx change."""
import http.client, json, os, re, secrets, shutil, signal, socket, subprocess, sys, tempfile, time
from pathlib import Path

COMMIT = '3beecfb4623ef1b8a40fb3599b0e7288942b9966'
UNIT = 'muse-minimal-accounts.service'
R = '/opt/muse/platform/releases'; SUB = 'gateway/services/muse-accounts'
LIVE = f'{R}/20261128-r43'; NEW = f'{R}/20261201-r44'
LIVE_SUB, NEW_SUB = f'{LIVE}/{SUB}', f'{NEW}/{SUB}'
NODE = '/opt/muse/runtime/node-v22.22.0-linux-x64/bin/node'
OPS = Path('/opt/muse/platform/operations/gateway-r44-20261201')
D = Path('/etc/systemd/system/muse-minimal-accounts.service.d')
R43_DROPIN = 'zzzzzzzzzzzzzzzz-r43-20261128.conf'                 # sixteen z
OURS = D / 'zzzzzzzzzzzzzzzzz-r44-20261201.conf'                  # seventeen z: sorts after r43's
IMPORT_ROOT = '/var/lib/muse-shell-import'
CONSOLE = '/console'
PORT, HOST, ORIGIN = 19389, 'muse.aigc-pipeline.cn', 'https://muse.aigc-pipeline.cn'
SUNIT, SPORT, S = 'muse-r44-staging.service', 19396, Path('/var/lib/muse/staging-r44')
STAGE_RECORD, STATE = OPS / 'stage-check.json', OPS / 'activation.json'
SITE = Path('/etc/nginx/sites-enabled/muse.aigc-pipeline.cn.conf')
DATA = Path('/srv/muse-data-web/access/proxy-location.conf')
PINS = {SITE: '53f24d2394780ddd70b432243caaf21bebc097da8bd1908d855b33e08dd5592e', DATA: '1bf847c298b45dc97077437b7eaff75fb4321dcfb23899bc51fc815a22aa18e6'}
NG = OPS / 'nginx'


def show(prop, unit=UNIT): return subprocess.check_output(['systemctl', 'show', unit, '-p', prop, '--value'], text=True).strip()
def cwd(pid):
    try: return os.readlink(f'/proc/{pid}/cwd')
    except OSError: return None
def rss(pid):
    try: t = open(f'/proc/{pid}/status').read(); return round(int(t.split('VmRSS:')[1].split()[0]) / 1048576, 2)
    except (OSError, IndexError, ValueError): return None
def sha(path):
    import hashlib
    return hashlib.sha256(Path(path).read_bytes()).hexdigest()
def clean(line, n=200):
    line = re.sub(r'"[^"]{0,400}"', '"…"', line); line = re.sub(r'\?[^\s"\']+', '?…', line)
    return re.sub(r'[A-Za-z0-9_+=-]{24,}', '<…>', line)[:n]
def reload(): subprocess.run(['systemctl', 'daemon-reload'], check=True)
def active(unit): return show('ActiveState', unit) in ('active', 'activating', 'reloading', 'deactivating')
def dropins(): return [Path(p).name for p in show('DropInPaths').split()]
def exec_argv():
    m = re.search(r'argv\[\]=([^;]*);', show('ExecStart'))
    return m.group(1).split() if m else []
def journal(unit, since):
    return subprocess.run(['journalctl', '-u', unit, '--since', since, '-o', 'cat', '--no-pager'], capture_output=True, text=True).stdout


def request(port, method, path, *, cookie=None, form=None, timeout=10):
    c = http.client.HTTPConnection('127.0.0.1', port, timeout=timeout)
    headers = {'Host': HOST}
    if cookie: headers['Cookie'] = cookie
    body = None
    if form is not None:
        from urllib.parse import urlencode
        body = urlencode(form); headers.update({'Origin': ORIGIN, 'Content-Type': 'application/x-www-form-urlencoded'})
    try:
        c.request(method, path, body=body, headers=headers); r = c.getresponse()
        return r.status, {k.lower(): v for k, v in r.getheaders()}, r.read()
    except (OSError, http.client.HTTPException): return None, {}, b''
    finally: c.close()


def login_status(port): return request(port, 'GET', '/login', timeout=3)[0]


def probe(port, sub, passwords, log_text):
    """The r44 checks against a gateway on 127.0.0.1:port started from `sub` with two probe accounts. Returns {step: bool}."""
    steps, notes = {}, {}
    st, _, body = request(port, 'GET', '/login'); page = body.decode('utf-8', 'replace')
    steps['login-page'] = st == 200 and '/assets/site-shell.css' in page
    st, _, css = request(port, 'GET', '/assets/site-shell.css')
    steps['login-look'] = st == 200 and css == Path(sub, 'site-shell.css').read_bytes()
    cookies = {}
    for who in ('admin', 'member'):
        st, h, _ = request(port, 'POST', '/login', form={'username': 'probe' + who, 'password': passwords[who]})
        cookies[who] = h.get('set-cookie', '').split(';')[0] if st == 303 else None
        steps[f'sign-in-{who}'] = bool(cookies[who])
    if not all(cookies.values()): return steps, notes
    a, m = cookies['admin'], cookies['member']
    st, _, body = request(port, 'GET', '/account', cookie=a)
    steps['account-page'] = st == 200 and '/account-data.css' in body.decode('utf-8', 'replace')
    for name, method, path, cookie, want, location in [('admin-redirect', 'GET', '/admin', a, 302, CONSOLE + '/admin'),
                                                       ('admin-redirect-head', 'HEAD', '/admin', a, 302, CONSOLE + '/admin'),
                                                       ('feedback-redirect', 'GET', '/feedback', a, 302, CONSOLE + '/feedback'),
                                                       ('member-admin-refused', 'GET', '/admin', m, 403, None),
                                                       ('member-feedback-page', 'GET', '/feedback', m, 200, None),
                                                       ('admin-usage-not-redirected', 'GET', '/admin/usage', a, None, None),
                                                       ('signed-out-admin-to-login', 'GET', '/admin', None, 303, None)]:
        st, h, _ = request(port, method, path, cookie=cookie)
        steps[name] = (st == want if want else st not in (None, 302)) and h.get('location') == location if location or want == 302 else (st == want if want else st not in (None, 302)) and st != 302
        notes[name] = st
    steps['start-log'] = all(s in log_text for s in ('[muse-connectors] ready', '[jubian-sync] on; manuscripts to ', f'pages go to {CONSOLE}'))
    errors = [clean(l) for l in log_text.splitlines() if re.search(r'uncaught|unhandled|TypeError|ReferenceError|SyntaxError', l)]
    steps['no-crash-lines'] = not errors
    if errors: notes['crashLines'] = errors[:5]
    return steps, notes


def stage_env(state, key, port):
    return {'MUSE_PORT': str(port), 'MUSE_ACCOUNTS_FILE': f'{state}/accounts.json', 'MUSE_PUBLIC_ORIGIN': ORIGIN,
            'MUSE_CONNECTOR_KEY_FILE': str(key), 'MUSE_CONNECTORS_DIR': f'{state}/connectors', 'MUSE_CONSOLE_PAGES': CONSOLE,
            'MUSE_JUBIAN_SYNC': 'on', 'MUSE_JUBIAN_IMPORT_ROOT': f'{state}/import'}


ACCOUNTS_JS = "const {openStore}=await import(process.argv[1]);const s=await openStore(process.argv[2]);" \
              "await s.create('probeadmin',process.env.P_ADMIN,{admin:true});await s.create('probemember',process.env.P_MEMBER);"


def make_state(state, node, sub, user=None):
    state.mkdir(mode=0o700, parents=True); (state / 'connectors').mkdir(mode=0o700)
    key = state / 'connector.key'; key.write_bytes(secrets.token_bytes(32)); key.chmod(0o600)
    passwords = {'admin': secrets.token_hex(16), 'member': secrets.token_hex(16)}
    if user:
        for p in [state, state / 'connectors', key]: shutil.chown(p, user, user)
    run = (['setpriv', f'--reuid={user}', f'--regid={user}', '--init-groups'] if user else []) + \
          [node, '--input-type=module', '-e', ACCOUNTS_JS, f'{sub}/store.mjs', f'{state}/accounts.json']
    subprocess.run(run, check=True, env={'PATH': '/usr/bin:/bin', 'P_ADMIN': passwords['admin'], 'P_MEMBER': passwords['member']}, cwd=sub)
    return key, passwords


def wait_up(port, timeout=60):
    end = time.monotonic() + timeout
    while time.monotonic() < end:
        if login_status(port) == 200: return True
        time.sleep(1)
    return False


def local_trial():
    sub, node = Path(sys.argv[2]).resolve(), sys.argv[3]
    with tempfile.TemporaryDirectory(prefix='r44-trial-') as tmp:
        state = Path(tmp).resolve() / 'state'; key, passwords = make_state(state, node, sub)    # resolved: the gateway refuses a state path behind a link
        s = socket.socket(); s.bind(('127.0.0.1', 0)); port = s.getsockname()[1]; s.close()
        log = open(Path(tmp, 'gateway.log'), 'w+')
        env = {'PATH': os.environ.get('PATH', '/usr/bin:/bin'), 'HOME': tmp, **stage_env(state, key, port)}
        p = subprocess.Popen([node, 'gateway.mjs'], cwd=sub, env=env, stdout=log, stderr=log, preexec_fn=lambda: os.umask(0o077))
        try:
            up = wait_up(port); time.sleep(2); log.seek(0); text = log.read()
            steps, notes = probe(port, sub, passwords, text) if up else ({'up': False}, {'log': [clean(l) for l in text.splitlines()[-8:]]})
        finally:
            p.send_signal(signal.SIGTERM)
            try: p.wait(10)
            except subprocess.TimeoutExpired: p.kill()
    print(json.dumps({'steps': steps, 'notes': notes}, ensure_ascii=False))
    sys.exit(0 if all(steps.values()) else 1)


def problems_live():
    """Preconditions shared by check and activate: the unit runs r43 with r43's drop-in last, and r44 is built from COMMIT."""
    P = []
    pid = show('MainPID')
    if show('ActiveState') != 'active' or cwd(pid) != LIVE_SUB: P.append(f'{UNIT} is not active on r43 (pid {pid}, cwd {cwd(pid)})')
    names = dropins()
    if OURS.name in names or OURS.exists(): P.append(f'{OURS.name} already exists')
    elif not names or names[-1] != R43_DROPIN: P.append(f'the last drop-in is {names[-1] if names else None}, not r43\'s')
    if show('WorkingDirectory') != LIVE_SUB or exec_argv()[-1:] != [f'{LIVE_SUB}/gateway.mjs']: P.append('WorkingDirectory or ExecStart is not r43\'s')
    try: built = Path(NEW, 'SOURCE_COMMIT').read_text().strip()
    except OSError: built = None
    if built != COMMIT: P.append(f'{NEW} is not built from {COMMIT[:10]} (SOURCE_COMMIT {built})')
    if not Path(NEW_SUB, 'gateway.mjs').is_file(): P.append(f'{NEW_SUB}/gateway.mjs is missing')
    st = os.stat(IMPORT_ROOT) if os.path.isdir(IMPORT_ROOT) else None
    import pwd, grp
    if not st or pwd.getpwuid(st.st_uid).pw_name != 'muse-gateway' or grp.getgrgid(st.st_gid).gr_name != 'muse-console' or (st.st_mode & 0o7777) != 0o2750:
        P.append(f'{IMPORT_ROOT} is not muse-gateway:muse-console 2750')
    return P


def check():
    P = problems_live()
    pid = show('MainPID')
    print(json.dumps({'unit': show('ActiveState'), 'pid': pid, 'cwd': cwd(pid), 'NRestarts': show('NRestarts'), 'since': show('ActiveEnterTimestamp'),
                      'lastDropin': (dropins() or [None])[-1], 'r44': NEW, 'r44Built': Path(NEW, 'SOURCE_COMMIT').is_file(),
                      'staging': show('ActiveState', SUNIT), 'stageRecord': json.loads(STAGE_RECORD.read_text()).get('steps') if STAGE_RECORD.exists() else None,
                      'nginxPins': {str(p): sha(p) == h for p, h in PINS.items()}, 'problems': P}, ensure_ascii=False))


def stage():
    if active(SUNIT) or S.exists(): sys.exit('STOP: staging is already set up; run stage-stop first')
    P = [p for p in problems_live() if 'drop-in' not in p]
    if P: sys.exit('STOP: ' + '; '.join(P))
    key, passwords = make_state(S, NODE, NEW_SUB, user='muse-gateway')
    OPS.mkdir(mode=0o700, exist_ok=True)
    secret = OPS / 'staging-passwords.json'; secret.write_text(json.dumps(passwords)); secret.chmod(0o600)
    props = ['User=muse-gateway', 'Group=muse-gateway', f'WorkingDirectory={NEW_SUB}', 'ProtectSystem=strict', f'ReadWritePaths={S}',
             'ProtectHome=yes', 'PrivateTmp=yes', 'NoNewPrivileges=yes', 'MemoryMax=2G', 'UMask=0077']
    env = [f'--setenv={k}={v}' for k, v in stage_env(S, key, SPORT).items()]
    subprocess.run(['systemd-run', '--quiet', '--unit', SUNIT, '--collect', *[f'-p{p}' for p in props], *env, NODE, f'{NEW_SUB}/gateway.mjs'], check=True)
    print('staging started' if wait_up(SPORT) else 'staging did not answer GET /login within 60 s; see journalctl -u ' + SUNIT)


def stage_check():
    if not active(SUNIT): sys.exit('STOP: staging is not running; run stage first')
    passwords = json.loads((OPS / 'staging-passwords.json').read_text())
    since = show('ActiveEnterTimestamp', SUNIT)
    steps, notes = probe(SPORT, NEW_SUB, passwords, journal(SUNIT, since))
    steps['live-untouched'] = cwd(show('MainPID')) == LIVE_SUB
    rec = {'at': time.strftime('%Y-%m-%d %H:%M:%S'), 'commit': COMMIT, 'steps': steps, 'notes': notes}
    STAGE_RECORD.write_text(json.dumps(rec, ensure_ascii=False) + '\n')
    print(json.dumps(rec, ensure_ascii=False))
    print('stage-check: ' + ('all passed' if all(steps.values()) else 'FAILED ' + ' '.join(k for k, v in steps.items() if not v)))


def stage_stop():
    if active(SUNIT): subprocess.run(['systemctl', 'stop', SUNIT], check=True)
    if S.exists(): shutil.rmtree(S)
    (OPS / 'staging-passwords.json').unlink(missing_ok=True)
    print(f'staging stopped; {S} removed')


def health(expected, timeout=150, kill_after=25):
    old, invocation = show('MainPID'), show('InvocationID')
    subprocess.run(['systemctl', 'reset-failed', UNIT], capture_output=True)
    subprocess.run(['systemctl', 'restart', '--no-block', UNIT], check=True)
    started, forced, last = time.monotonic(), False, None
    while time.monotonic() - started < timeout:
        st, substate, pid = show('ActiveState'), show('SubState'), show('MainPID')
        current = show('InvocationID')
        if current and current != invocation and (st == 'failed' or substate == 'auto-restart'):
            raise RuntimeError(f'the new process failed at start ({st}/{substate})')
        if not forced and time.monotonic() - started >= kill_after and st == 'deactivating' and pid == old and pid != '0':
            os.kill(int(pid), signal.SIGKILL); forced = True
        if st == 'active' and pid not in ('0', old) and cwd(pid) == expected:
            last = login_status(PORT)
            if last == 200: return {'pid': int(pid), 'downSeconds': round(time.monotonic() - started), 'forced': forced}
        time.sleep(1)
    raise RuntimeError(f'health did not recover within {timeout} s, last HTTP {last}')


def dropin():
    return '\n'.join([f'# r44 (commit {COMMIT[:10]}): /admin and administrators\' /feedback page go to the console, the 剧变 sync on with manuscripts',
                      f'# into {IMPORT_ROOT}, 我的账户 and sign-in pages in the console\'s look. Written by r44.py activate. Every earlier drop-in stays;',
                      "# MUSE_STUDIO_CONFIG stays on r43's studio-config.json (r43's drop-in). Removing this file returns to r43.",
                      '[Service]', f'WorkingDirectory={NEW_SUB}', 'ExecStart=', f'ExecStart={NODE} {NEW_SUB}/gateway.mjs',
                      f'Environment=MUSE_CONSOLE_PAGES={CONSOLE}', 'Environment=MUSE_JUBIAN_SYNC=on', f'Environment=MUSE_JUBIAN_IMPORT_ROOT={IMPORT_ROOT}']) + '\n'


def start_summary(text):
    lines = text.splitlines()
    pick = lambda prefix: next((clean(l) for l in reversed(lines) if l.startswith(prefix)), None)
    return {'connectors': pick('[muse-connectors]'), 'jubianSync': pick('[jubian-sync] on'), 'consolePages': pick('[muse-accounts] /admin'),
            'jubianLines': sum(l.startswith('[jubian-sync]') for l in lines),
            'errorLines': sum(bool(re.search(r'error|uncaught|unhandled', l, re.I)) for l in lines)}


def activate():
    P = problems_live()
    if active(SUNIT) or S.exists(): P.append('staging is still set up; run stage-stop first')
    try: rec = json.loads(STAGE_RECORD.read_text())
    except (OSError, ValueError): rec = None; P.append('no stage-check record; run stage and stage-check first')
    if rec and (rec.get('commit') != COMMIT or not all(rec.get('steps', {}).values())): P.append('the stage-check record is for another commit or did not pass')
    if P: sys.exit('STOP: ' + '; '.join(P))
    t, epoch = time.strftime('%Y-%m-%d %H:%M:%S'), int(time.time())
    OURS.write_text(dropin()); OURS.chmod(0o644); reload()
    if show('WorkingDirectory') != NEW_SUB or exec_argv()[-1:] != [f'{NEW_SUB}/gateway.mjs'] or dropins()[-1] != OURS.name:
        OURS.unlink(); reload(); sys.exit('STOP: after daemon-reload the unit does not point at r44; drop-in removed, nothing restarted')
    print(f'drop-in {OURS.name} written; restarting onto r44 (one restart)', flush=True)
    try: res = health(NEW_SUB)
    except Exception as e:
        OURS.unlink(missing_ok=True); reload()
        try: back = health(LIVE_SUB)
        except Exception as e2: sys.exit(f'STOP: r44 did not come up ({e}) AND the way back to r43 failed ({e2}): THE GATEWAY MAY BE DOWN, needs a person now')
        sys.exit(f'STOP: r44 did not come up ({e}); drop-in removed, back on r43: {json.dumps(back)}')
    time.sleep(30)
    res.update(at=t, atEpoch=epoch, rssGB=rss(str(res['pid'])), **start_summary(journal(UNIT, t)))
    STATE.write_text(json.dumps(res, ensure_ascii=False) + '\n'); print(json.dumps(res, ensure_ascii=False), flush=True)
    for k in ('connectors', 'jubianSync', 'consolePages'):
        if not res.get(k) or (k == 'connectors' and 'ready' not in res[k]): print(f'WARNING: start line {k} missing or not ready; the gateway itself is healthy. r44.py undo returns to r43.')


ACCESS = re.compile(r'\[(\d{2}/\w{3}/\d{4}:\d{2}:\d{2}:\d{2} [+-]\d{4})\] "([A-Z]+) ([^ ?"]*)[^"]*" (\d{3}) ')
def access_counts(since_epoch):
    from datetime import datetime
    out = {'total': 0, '2xx': 0, '3xx': 0, '401': 0, '403': 0, '404': 0, '4xx-other': 0, '5xx': 0, 'admin': {}, 'feedback': {}, 'data': {}, 'console5xx': 0}
    try: lines = open('/var/log/nginx/access.log', errors='replace')
    except OSError: return out
    for line in lines:
        m = ACCESS.search(line)
        if not m or datetime.strptime(m.group(1), '%d/%b/%Y:%H:%M:%S %z').timestamp() < since_epoch: continue
        code, path = int(m.group(4)), m.group(3); out['total'] += 1
        key = f'{code // 100}xx' if code // 100 in (2, 3, 5) else str(code) if code in (401, 403, 404) else '4xx-other'; out[key] += 1
        for name, prefix in (('admin', '/admin'), ('feedback', '/feedback'), ('data', '/data')):
            if path == prefix or path.startswith(prefix + '/'): out[name][str(code)] = out[name].get(str(code), 0) + 1
        if code >= 500 and path.startswith('/console'): out['console5xx'] += 1
    return out


def after():
    s = json.loads(STATE.read_text()); pid = show('MainPID')
    print(json.dumps({'samePid': str(s['pid']) == pid, 'pid': pid, 'NRestarts': show('NRestarts'), 'cwd': cwd(pid), 'rssGB': rss(pid),
                      **start_summary(journal(UNIT, s['at'])), 'nginx': access_counts(s['atEpoch'])}, ensure_ascii=False))


def undo():
    dry = '--dry-run' in sys.argv
    P = []
    if not OURS.exists(): P.append(f'{OURS.name} is not installed: nothing to undo')
    if not (D / R43_DROPIN).is_file(): P.append(f"r43's drop-in {R43_DROPIN} is missing: removing ours would not land on r43")
    if not Path(LIVE_SUB, 'gateway.mjs').is_file(): P.append('the r43 release is missing')
    later = [p.name for p in D.glob('*.conf') if p.name > OURS.name]
    if later: P.append('drop-ins sort after ours: ' + ', '.join(later))
    print(f'{UNIT}: {show("ActiveState")}, pid {show("MainPID")}, runs {show("WorkingDirectory")}')
    print(f'plan: move {OURS.name} to {OPS}/; daemon-reload; check the unit points at r43; restart once; health GET /login 200 from r43. '
          'r43 keeps no /admin or /feedback redirect, no 剧变 sync (jubian.sqlite and 剧变-* folders stay, unread) and the old 我的账户 look.')
    if P: sys.exit('STOP: ' + '; '.join(P))
    if dry: print('dry run: preconditions hold; nothing changed'); return
    OPS.mkdir(mode=0o700, exist_ok=True)
    os.replace(OURS, OPS / f'undone-{time.strftime("%Y%m%dT%H%M%S")}-{OURS.name}'); reload()
    if show('WorkingDirectory') != LIVE_SUB: sys.exit('STOP: after removing the drop-in the unit does not point at r43; nothing restarted; needs a person')
    try: print(json.dumps(health(LIVE_SUB)))
    except Exception as e: sys.exit(f'STOP: undo restarted but health did not recover ({e}): THE GATEWAY MAY BE DOWN, needs a person now')


# ---------------------------------------------------------------- nginx
CONSOLE_OLD = '    location ^~ /console/ { proxy_pass http://127.0.0.1:19460; proxy_set_header Host $host; proxy_set_header X-Forwarded-Proto https; }\n'
CONSOLE_NEW = '    location ^~ /console/ { proxy_pass http://127.0.0.1:19460; proxy_set_header Host $host; proxy_set_header X-Forwarded-Proto https; proxy_http_version 1.1; proxy_read_timeout 90s; }\n'
DATA_EXACT_OLD = 'location = /data {\n    return 308 /data/;\n}\n'
DATA_BLOCK = re.compile(r'location \^~ /data/ \{\n(.*?)\n\}\n', re.S)
DATA_PASS = '    proxy_pass http://127.0.0.1:19617/;'


def nginx_candidates():
    for p, h in PINS.items():
        if sha(p) != h: sys.exit(f'STOP: {p} changed since r44.py was written (sha256 differs); review the file again before editing it')
    site = SITE.read_text()
    if site.count(CONSOLE_OLD) != 1: sys.exit('STOP: the /console/ location line is not there exactly once')
    site = site.replace(CONSOLE_OLD, CONSOLE_NEW)
    data = DATA.read_text()
    blocks = DATA_BLOCK.findall(data)
    if data.count(DATA_EXACT_OLD) != 1 or len(blocks) != 1 or blocks[0].count(DATA_PASS) != 1: sys.exit('STOP: the /data locations are not as expected')
    body = blocks[0]
    def loc(match, upstream): return f'location {match} {{\n' + body.replace(DATA_PASS, f'    proxy_pass http://127.0.0.1:19617{upstream};') + '\n}\n'
    new_locations = ('# r44: the data station web page is gone; only its service, Muse client and health APIs stay. Other /data/api/ paths answer 404,\n'
                     '# other /data/ pages go to the console\'s 数据榜.\n'
                     + loc('^~ /data/api/service/', '/api/service/') + '\n' + loc('^~ /data/api/muse-client/', '/api/muse-client/') + '\n'
                     + loc('= /data/api/health', '/api/health') + '\n'
                     + 'location ^~ /data/api/ {\n    return 404;\n}\n\nlocation ^~ /data/ {\n    return 302 /console/data;\n}\n')
    data = data.replace(DATA_EXACT_OLD, 'location = /data {\n    return 302 /console/data;\n}\n')
    data = DATA_BLOCK.sub(lambda _: new_locations, data, count=1)
    return site, data


def masked(text): return re.sub(r'(X-Muse-Data-Key\s+)"[^"]*"', r'\1"<hidden>"', text)


def nginx_test(site_path, data_path):
    """nginx -t on a copy of nginx.conf whose sites-enabled include names the candidate site file, which includes the candidate data file."""
    main = Path('/etc/nginx/nginx.conf').read_text()
    if main.count('include /etc/nginx/sites-enabled/*;') != 1: sys.exit('STOP: nginx.conf does not include sites-enabled/* exactly once')
    test_site = NG / 'test-site.conf'
    text = Path(site_path).read_text()
    if text.count(f'include {DATA};') != 1: sys.exit('STOP: the site file does not include the data file exactly once')
    test_site.write_text(text.replace(f'include {DATA};', f'include {data_path};')); test_site.chmod(0o600)
    test_main = NG / 'nginx-test.conf'; test_main.write_text(main.replace('include /etc/nginx/sites-enabled/*;', f'include {test_site};')); test_main.chmod(0o600)
    r = subprocess.run(['nginx', '-t', '-c', str(test_main)], capture_output=True, text=True)
    return r.returncode == 0, [clean(l, 300) for l in masked(r.stderr).splitlines()]


def nginx_check():
    site, data = nginx_candidates()
    NG.mkdir(parents=True, mode=0o700, exist_ok=True)
    for name, text in (('site.conf', site), ('data.conf', data)): (NG / name).write_text(text); (NG / name).chmod(0o600)
    ok, out = nginx_test(NG / 'site.conf', NG / 'data.conf')
    import difflib
    for path, new in ((SITE, site), (DATA, data)):
        print(f'--- {path} (data station key shown as <hidden>)')
        sys.stdout.writelines(difflib.unified_diff(masked(path.read_text()).splitlines(True), masked(new).splitlines(True), n=1))
    print('nginx -t on the candidates: ' + ('ok' if ok else 'FAILED'), *out, sep='\n')
    if not ok: sys.exit(1)


def curl(path):
    r = subprocess.run(['curl', '-s', '-o', '/dev/null', '-w', '%{http_code} %{redirect_url}', '--max-time', '10', '--resolve', f'{HOST}:443:127.0.0.1', f'https://{HOST}{path}'],
                       capture_output=True, text=True)
    return r.stdout.strip()


def nginx_apply():
    site, data = nginx_candidates()
    if not ((NG / 'site.conf').read_text() == site and (NG / 'data.conf').read_text() == data): sys.exit('STOP: run nginx-check first')
    stamp = time.strftime('%Y%m%dT%H%M%S'); backup = Path(f'/root/nginx-backup-{stamp}-r44'); backup.mkdir(mode=0o700)
    shutil.copy2(SITE, backup / 'site.conf'); shutil.copy2(DATA, backup / 'data.conf')
    (NG / 'applied.json').write_text(json.dumps({'at': stamp, 'backup': str(backup)}) + '\n')
    for path, text in ((SITE, site), (DATA, data)):
        tmp = path.with_name('.' + path.name + '.r44'); tmp.write_text(text); shutil.copymode(path, tmp); shutil.chown(tmp, 'root', 'root'); os.replace(tmp, path)
    r = subprocess.run(['nginx', '-t'], capture_output=True, text=True)
    if r.returncode != 0:
        shutil.copy2(backup / 'site.conf', SITE); shutil.copy2(backup / 'data.conf', DATA)
        sys.exit('STOP: nginx -t failed on the installed files; both put back, nginx not reloaded:\n' + '\n'.join(clean(l, 300) for l in masked(r.stderr).splitlines()))
    master = subprocess.run(['systemctl', 'show', 'nginx', '-p', 'MainPID', '--value'], capture_output=True, text=True).stdout.strip()
    subprocess.run(['systemctl', 'reload', 'nginx'], check=True); time.sleep(2)
    print(json.dumps({'backup': str(backup), 'nginxActive': show('ActiveState', 'nginx'), 'sameMaster': show('MainPID', 'nginx') == master,
                      'probes': {p: curl(p) for p in ('/data', '/data/', '/data/x', '/data/api/boards', '/data/api/health', '/data/api/muse-client/data/boards', '/console/', '/login')}}))


def nginx_undo():
    rec = json.loads((NG / 'applied.json').read_text()); backup = Path(rec['backup'])
    shutil.copy2(backup / 'site.conf', SITE); shutil.copy2(backup / 'data.conf', DATA)
    if sha(SITE) != PINS[SITE] or sha(DATA) != PINS[DATA]: print('note: the restored files differ from the pinned originals')
    r = subprocess.run(['nginx', '-t'], capture_output=True, text=True)
    if r.returncode != 0: sys.exit('STOP: nginx -t fails on the restored files; nginx not reloaded; needs a person')
    subprocess.run(['systemctl', 'reload', 'nginx'], check=True); time.sleep(2)
    print(json.dumps({'restoredFrom': str(backup), 'nginxActive': show('ActiveState', 'nginx'), 'probes': {p: curl(p) for p in ('/data/', '/data/api/health', '/console/')}}))


def main():
    mode = sys.argv[1] if len(sys.argv) > 1 else ''
    if mode == 'local-trial': return local_trial()
    modes = {'check': check, 'stage': stage, 'stage-check': stage_check, 'stage-stop': stage_stop, 'activate': activate, 'after': after, 'undo': undo,
             'nginx-check': nginx_check, 'nginx-apply': nginx_apply, 'nginx-undo': nginx_undo}
    if mode not in modes: sys.exit(__doc__)
    if os.geteuid() != 0: sys.exit('STOP: run as root')
    modes[mode]()


if __name__ == '__main__': main()
