"""r46 gateway release (owner 2026-12-01 11:31 「现在就关」): main commit COMMIT's services/muse-accounts on a copy of the live r45
release (r46-build.sh) and `MUSE_SELF_REGISTRATION=closed`, so /register answers 403. Feishu login and password login for
existing accounts are unchanged; r45's and kimi-off's drop-ins stay in force. No nginx change.

Root, on the server, except `local-trial`. Modes:
  check          read-only: live unit, r46 release, drop-ins
  stage          start muse-r46-staging.service (127.0.0.1:19400) from the r46 release with its own empty state and key, no live
                 environment files; makes two probe accounts there
  stage-check    probe staging: r44/r45's checks, plus /register refused (GET and POST, no account made) and the start line
  stage-stop     stop staging and delete its state folder
  activate       install the r46 drop-in, restart and check GET /login 200 and GET /register 403; on failure return to r45
  after          read-only: same process, restarts, journal errors, nginx status counts since activation
  undo [--dry-run]  remove the r46 drop-in and restart once onto r45 (registration open again)
  local-trial <muse-accounts dir> <node>   any machine: run that gateway on a free port in a temporary folder and probe it
Prints states and counts only. It never opens an environment file, a key, a token or a database, and never reads the unit's
Environment."""
import http.client, json, os, re, secrets, shutil, signal, socket, subprocess, sys, tempfile, time
from pathlib import Path

COMMIT = '954ac97683dec6a99da6f781f904f98eb0c49074'
UNIT = 'muse-minimal-accounts.service'
R = '/opt/muse/platform/releases'; SUB = 'gateway/services/muse-accounts'
LIVE = f'{R}/20261201-r45'; NEW = f'{R}/20261201-r46'
LIVE_SUB, NEW_SUB = f'{LIVE}/{SUB}', f'{NEW}/{SUB}'
NODE = '/opt/muse/runtime/node-v22.22.0-linux-x64/bin/node'
OPS = Path('/opt/muse/platform/operations/gateway-r46-20261201')
D = Path('/etc/systemd/system/muse-minimal-accounts.service.d')
PREV_DROPIN = 'zzzzzzzzzzzzzzzzzzz-kimi-off-20261201.conf'        # nineteen z, after r45's eighteen
OURS = D / 'zzzzzzzzzzzzzzzzzzzz-r46-20261201.conf'               # twenty z: sorts after kimi-off's
TEXT_ONLY = 'deepseek-v4.1-flash-abliterated'                     # r45's setting, kept by r45's drop-in
IMPORT_ROOT = '/var/lib/muse-shell-import'
CONSOLE = '/console'
PORT, HOST, ORIGIN = 19389, 'muse.aigc-pipeline.cn', 'https://muse.aigc-pipeline.cn'
SUNIT, SPORT, S = 'muse-r46-staging.service', 19400, Path('/var/lib/muse/staging-r46')
STAGE_RECORD, STATE = OPS / 'stage-check.json', OPS / 'activation.json'
STAGE_CHECKS = (
    'login-page', 'login-look', 'sign-in-admin', 'sign-in-member', 'account-page',
    'admin-redirect', 'admin-redirect-head', 'feedback-redirect', 'member-admin-refused',
    'member-feedback-page', 'admin-usage-not-redirected', 'signed-out-admin-to-login',
    'register-page-refused', 'register-form-refused', 'account-list-unchanged', 'start-log',
    'no-crash-lines', 'live-untouched',
)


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
    """The r45 checks (r44's, which must keep passing) against a gateway on 127.0.0.1:port started from `sub` with two probe accounts. Returns {step: bool}."""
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
    st, _, _ = request(port, 'GET', '/register'); steps['register-page-refused'] = st == 403; notes['register-page'] = st
    st, h, _ = request(port, 'POST', '/register', form={'username': 'probenew', 'password': 'probe-' + secrets.token_hex(8)})
    steps['register-form-refused'] = st == 403 and not h.get('set-cookie'); notes['register-form'] = st
    st, _, body = request(port, 'GET', '/api/admin/accounts', cookie=a)
    try:
        accounts = json.loads(body)
    except ValueError:
        accounts = None
    items = accounts.get('items') if isinstance(accounts, dict) else None
    steps['account-list-unchanged'] = st == 200 and isinstance(items, list) and len(items) == 2 and all(
        any(isinstance(row, dict) and row.get('username') == 'probe' + who for row in items)
        for who in ('admin', 'member')
    )
    notes['account-list'] = st
    steps['start-log'] = all(s in log_text for s in ('[muse-connectors] ready', '[jubian-sync] on; manuscripts to ', f'pages go to {CONSOLE}', 'self-registration closed'))
    errors = [clean(l) for l in log_text.splitlines() if re.search(r'uncaught|unhandled|TypeError|ReferenceError|SyntaxError', l)]
    steps['no-crash-lines'] = not errors
    if errors: notes['crashLines'] = errors[:5]
    return steps, notes


def stage_env(state, key, port):
    return {'MUSE_PORT': str(port), 'MUSE_ACCOUNTS_FILE': f'{state}/accounts.json', 'MUSE_PUBLIC_ORIGIN': ORIGIN,
            'MUSE_CONNECTOR_KEY_FILE': str(key), 'MUSE_CONNECTORS_DIR': f'{state}/connectors', 'MUSE_CONSOLE_PAGES': CONSOLE,
            'MUSE_JUBIAN_SYNC': 'on', 'MUSE_JUBIAN_IMPORT_ROOT': f'{state}/import', 'MUSE_TEXT_ONLY_MODELS': TEXT_ONLY, 'MUSE_SELF_REGISTRATION': 'closed'}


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
    with tempfile.TemporaryDirectory(prefix='r46-trial-') as tmp:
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
    """Preconditions shared by check and activate: the unit runs r45 with kimi-off's drop-in last, and r46 is built from COMMIT."""
    P = []
    pid = show('MainPID')
    if show('ActiveState') != 'active' or cwd(pid) != LIVE_SUB: P.append(f'{UNIT} is not active on r45 (pid {pid}, cwd {cwd(pid)})')
    names = dropins()
    if OURS.name in names or OURS.exists(): P.append(f'{OURS.name} already exists')
    elif not names or names[-1] != PREV_DROPIN: P.append(f'the last drop-in is {names[-1] if names else None}, not kimi-off\'s')
    if show('WorkingDirectory') != LIVE_SUB or exec_argv()[-1:] != [f'{LIVE_SUB}/gateway.mjs']: P.append('WorkingDirectory or ExecStart is not r45\'s')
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
                      'lastDropin': (dropins() or [None])[-1], 'r46': NEW, 'r46Built': Path(NEW, 'SOURCE_COMMIT').is_file(),
                      'staging': show('ActiveState', SUNIT), 'stageRecord': json.loads(STAGE_RECORD.read_text()).get('steps') if STAGE_RECORD.exists() else None,
                      'problems': P}, ensure_ascii=False))


def stage():
    if active(SUNIT) or S.exists(): sys.exit('STOP: staging is already set up; run stage-stop first')
    P = [p for p in problems_live() if 'drop-in' not in p]
    if P: sys.exit('STOP: ' + '; '.join(P))
    STAGE_RECORD.unlink(missing_ok=True)
    key, passwords = make_state(S, NODE, NEW_SUB, user='muse-gateway')
    OPS.mkdir(mode=0o700, exist_ok=True)
    secret = OPS / 'staging-passwords.json'; secret.write_text(json.dumps(passwords)); secret.chmod(0o600)
    props = ['User=muse-gateway', 'Group=muse-gateway', f'WorkingDirectory={NEW_SUB}', 'ProtectSystem=strict', f'ReadWritePaths={S}',
             'ProtectHome=yes', 'PrivateTmp=yes', 'NoNewPrivileges=yes', 'MemoryMax=2G', 'UMask=0077']
    env = [f'--setenv={k}={v}' for k, v in stage_env(S, key, SPORT).items()]
    subprocess.run(['systemd-run', '--quiet', '--unit', SUNIT, '--collect', *[f'-p{p}' for p in props], *env, NODE, f'{NEW_SUB}/gateway.mjs'], check=True)
    if not wait_up(SPORT):
        sys.exit('staging did not answer GET /login within 60 s; see journalctl -u ' + SUNIT)
    print('staging started')


def failed_stage_checks(steps):
    return [name for name in dict.fromkeys((*STAGE_CHECKS, *steps)) if steps.get(name) is not True]


def stage_check():
    if not active(SUNIT): sys.exit('STOP: staging is not running; run stage first')
    STAGE_RECORD.unlink(missing_ok=True)
    passwords = json.loads((OPS / 'staging-passwords.json').read_text())
    since = show('ActiveEnterTimestamp', SUNIT)
    steps, notes = probe(SPORT, NEW_SUB, passwords, journal(SUNIT, since))
    steps['live-untouched'] = cwd(show('MainPID')) == LIVE_SUB
    rec = {'at': time.strftime('%Y-%m-%d %H:%M:%S'), 'commit': COMMIT, 'steps': steps, 'notes': notes}
    STAGE_RECORD.write_text(json.dumps(rec, ensure_ascii=False) + '\n')
    print(json.dumps(rec, ensure_ascii=False))
    failed = failed_stage_checks(steps)
    if failed:
        sys.exit('stage-check failed: ' + ', '.join(failed))
    print('stage-check: all passed')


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
            if last == 200:
                if expected == NEW_SUB:
                    registration_status, _, _ = request(PORT, 'GET', '/register')
                    if registration_status != 403:
                        raise RuntimeError(f'r46 registration check expected HTTP 403, received {registration_status}')
                return {'pid': int(pid), 'downSeconds': round(time.monotonic() - started), 'forced': forced}
        time.sleep(1)
    raise RuntimeError(f'health did not recover within {timeout} s, last HTTP {last}')


def dropin():
    return '\n'.join([f'# r46 (commit {COMMIT[:10]}, owner 2026-12-01 11:31): /register refused. Written by r46.py activate. Every earlier drop-in',
                      "# stays (r45's settings and kimi-off's public list still apply). Removing this file returns to r45.",
                      '[Service]', f'WorkingDirectory={NEW_SUB}', 'ExecStart=', f'ExecStart={NODE} {NEW_SUB}/gateway.mjs',
                      'Environment=MUSE_SELF_REGISTRATION=closed']) + '\n'


def start_summary(text):
    lines = text.splitlines()
    pick = lambda prefix: next((clean(l) for l in reversed(lines) if l.startswith(prefix)), None)
    return {'connectors': next((clean(l) for l in lines if l.startswith('[muse-connectors] ready')), None), 'registration': pick('[muse-accounts] self-registration'), 'jubianSync': pick('[jubian-sync] on'), 'consolePages': pick('[muse-accounts] /admin'),
            'jubianLines': sum(l.startswith('[jubian-sync]') for l in lines),
            'errorLines': sum(bool(re.search(r'error|uncaught|unhandled', l, re.I)) for l in lines)}


def activate():
    P = problems_live()
    if active(SUNIT) or S.exists(): P.append('staging is still set up; run stage-stop first')
    try:
        rec = json.loads(STAGE_RECORD.read_text())
    except (OSError, ValueError):
        P.append('no readable stage-check record; run stage and stage-check first')
    else:
        steps = rec.get('steps') if isinstance(rec, dict) and rec.get('commit') == COMMIT else None
        if not isinstance(steps, dict) or failed_stage_checks(steps):
            P.append('the stage-check record is for another commit or does not confirm every check passed')
    if P: sys.exit('STOP: ' + '; '.join(P))
    t, epoch = time.strftime('%Y-%m-%d %H:%M:%S'), int(time.time())
    OURS.write_text(dropin()); OURS.chmod(0o644); reload()
    if show('WorkingDirectory') != NEW_SUB or exec_argv()[-1:] != [f'{NEW_SUB}/gateway.mjs'] or dropins()[-1] != OURS.name:
        OURS.unlink(); reload(); sys.exit('STOP: after daemon-reload the unit does not point at r46; drop-in removed, nothing restarted')
    print(f'drop-in {OURS.name} written; restarting onto r46 (one restart)', flush=True)
    try: res = health(NEW_SUB)
    except Exception as e:
        OURS.unlink(missing_ok=True); reload()
        try: back = health(LIVE_SUB)
        except Exception as e2: sys.exit(f'STOP: r46 did not come up ({e}) AND the way back to r45 failed ({e2}): THE GATEWAY MAY BE DOWN, needs a person now')
        sys.exit(f'STOP: r46 did not come up ({e}); drop-in removed, back on r45: {json.dumps(back)}')
    time.sleep(30)
    res.update(at=t, atEpoch=epoch, rssGB=rss(str(res['pid'])), **start_summary(journal(UNIT, t)))
    STATE.write_text(json.dumps(res, ensure_ascii=False) + '\n'); print(json.dumps(res, ensure_ascii=False), flush=True)
    for k in ('connectors', 'jubianSync', 'consolePages', 'registration'):
        if not res.get(k) or (k == 'connectors' and 'ready' not in res[k]): print(f'WARNING: start line {k} missing or not ready; the gateway itself is healthy. r46.py undo returns to r45.')


ACCESS = re.compile(r'\[(\d{2}/\w{3}/\d{4}:\d{2}:\d{2}:\d{2} [+-]\d{4})\] "([A-Z]+) ([^ ?"]*)[^"]*" (\d{3}) ')
def access_counts(since_epoch):
    from datetime import datetime
    out = {'total': 0, '2xx': 0, '3xx': 0, '401': 0, '403': 0, '404': 0, '4xx-other': 0, '5xx': 0, 'chat': {}, 'providers': {}, 'console5xx': 0}
    try: lines = open('/var/log/nginx/access.log', errors='replace')
    except OSError: return out
    for line in lines:
        m = ACCESS.search(line)
        if not m or datetime.strptime(m.group(1), '%d/%b/%Y:%H:%M:%S %z').timestamp() < since_epoch: continue
        code, path = int(m.group(4)), m.group(3); out['total'] += 1
        key = f'{code // 100}xx' if code // 100 in (2, 3, 5) else str(code) if code in (401, 403, 404) else '4xx-other'; out[key] += 1
        name = 'chat' if path.startswith('/api/desktop-models/') and path.endswith('/chat/completions') else 'providers' if path == '/api/desktop-models/providers' else None
        if name: out[name][str(code)] = out[name].get(str(code), 0) + 1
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
    if not (D / PREV_DROPIN).is_file(): P.append(f"kimi-off's drop-in {PREV_DROPIN} is missing: removing ours would not land on r45 as it runs now")
    if not Path(LIVE_SUB, 'gateway.mjs').is_file(): P.append('the r45 release is missing')
    later = [p.name for p in D.glob('*.conf') if p.name > OURS.name]
    if later: P.append('drop-ins sort after ours: ' + ', '.join(later))
    print(f'{UNIT}: {show("ActiveState")}, pid {show("MainPID")}, runs {show("WorkingDirectory")}')
    print(f'plan: move {OURS.name} to {OPS}/; daemon-reload; check the unit points at r45; restart once; health GET /login 200 from r45. '
          'r45 accepts /register again; everything else is the same.')
    if P: sys.exit('STOP: ' + '; '.join(P))
    if dry: print('dry run: preconditions hold; nothing changed'); return
    OPS.mkdir(mode=0o700, exist_ok=True)
    os.replace(OURS, OPS / f'undone-{time.strftime("%Y%m%dT%H%M%S")}-{OURS.name}'); reload()
    if show('WorkingDirectory') != LIVE_SUB: sys.exit('STOP: after removing the drop-in the unit does not point at r45; nothing restarted; needs a person')
    try: print(json.dumps(health(LIVE_SUB)))
    except Exception as e: sys.exit(f'STOP: undo restarted but health did not recover ({e}): THE GATEWAY MAY BE DOWN, needs a person now')


def main():
    mode = sys.argv[1] if len(sys.argv) > 1 else ''
    if mode == 'local-trial': return local_trial()
    modes = {'check': check, 'stage': stage, 'stage-check': stage_check, 'stage-stop': stage_stop, 'activate': activate, 'after': after, 'undo': undo}
    if mode not in modes: sys.exit(__doc__)
    if os.geteuid() != 0: sys.exit('STOP: run as root')
    modes[mode]()


if __name__ == '__main__': main()
