"""r47 gateway release (owner 2026-12-01 18:24 「现在就上」): main commit COMMIT's services/muse-accounts on a copy of the live r46
release (r47-build.sh), the models-1201 directory (make-models-1201.py) and one drop-in that publishes the owner's six models in
his order, chains them (a refused model hands the request to the next one) and keeps the retired models callable for saved
Sessions; the computer switch becomes a small bubble. r46's and earlier drop-ins stay; this one overrides kimi-off's list.
No nginx change.

Root, on the server, except `local-trial`. Modes:
  check          read-only: live unit, r47 release, models-1201, drop-ins
  stage          start muse-r47-staging.service (127.0.0.1:19401, model relay 19402) from the r47 release with its own empty state
                 and key, a synthetic model directory (fake key, nothing is called) and the r47 settings; makes two probe accounts
  stage-check    probe staging: r46's checks, the start line of the chain, and a member's model list: the six in order, then the
                 retired models marked unavailable
  stage-stop     stop staging and delete its state folder
  activate       install the r47 drop-in, restart and check GET /login 200 and GET /register 403; on failure return to r46
  after          read-only: same process, restarts, journal errors, nginx status counts and model outcomes since activation
  undo [--dry-run]  remove the r47 drop-in and restart once onto r46 (r46's list without kimi, models-1128)
  local-trial <muse-accounts dir> <node>   any machine: run that gateway on a free port in a temporary folder and probe it
Prints states and counts only. It never opens an environment file, a key, a token or a database, and never reads the unit's
Environment."""
import http.client, json, os, re, secrets, shutil, signal, socket, subprocess, sys, tempfile, time
from pathlib import Path

COMMIT = 'becd7076703398dae0b41784b36673f48d8f8023'
UNIT = 'muse-minimal-accounts.service'
R = '/opt/muse/platform/releases'; SUB = 'gateway/services/muse-accounts'
LIVE = f'{R}/20261201-r46'; NEW = f'{R}/20261201-r47'
LIVE_SUB, NEW_SUB = f'{LIVE}/{SUB}', f'{NEW}/{SUB}'
NODE = '/opt/muse/runtime/node-v22.22.0-linux-x64/bin/node'
OPS = Path('/opt/muse/platform/operations/gateway-r47-20261201')
D = Path('/etc/systemd/system/muse-minimal-accounts.service.d')
PREV_DROPIN = 'zzzzzzzzzzzzzzzzzzzz-r46-20261201.conf'             # twenty z
OURS = D / 'zzzzzzzzzzzzzzzzzzzzz-r47-20261201.conf'              # twenty-one z: sorts after r46's
MODELS = Path('/var/lib/muse/accounts/jubian-switch-20261120/models-1201')   # make-models-1201.py write
SIX = ['deepseek-v4.1-flash-1017', 'deepseek-v4.1-flash', 'deepseek-v4-flash', 'gemini-4-argon', 'gemini-4-carbon', 'gemini-4-hydrogen']
RETIRED = ['gpt-6.1-sol', 'gpt-6-astra', 'deepseek-v4.1-flash-abliterated', 'kimi-k3.1-pro', 'kimi-k3.1-pro-highspeed', 'gemini-3.8-flash']
ROLES = ('deepseek-v4.1-flash-1017=默认模型，综合通用|deepseek-v4.1-flash=比 1017 稍弱|deepseek-v4-flash=比 4.1 稍弱'
         '|gemini-4-argon=最稳定，文本功底最强，专门用于写作和编辑|gemini-4-carbon=与 argon 基本相同，argon 用不了时用它，也可以直接选'
         '|gemini-4-hydrogen=与 argon 基本相同')
TEXT_ONLY = 'deepseek-v4.1-flash-abliterated'                     # r45's setting, kept by r45's drop-in
IMPORT_ROOT = '/var/lib/muse-shell-import'
CONSOLE = '/console'
PORT, HOST, ORIGIN = 19389, 'muse.aigc-pipeline.cn', 'https://muse.aigc-pipeline.cn'
SUNIT, SPORT, MPORT, S = 'muse-r47-staging.service', 19401, 19402, Path('/var/lib/muse/staging-r47')
STAGE_RECORD, STATE = OPS / 'stage-check.json', OPS / 'activation.json'
STAGE_CHECKS = (
    'login-page', 'login-look', 'sign-in-admin', 'sign-in-member', 'account-page',
    'admin-redirect', 'admin-redirect-head', 'feedback-redirect', 'member-admin-refused',
    'member-feedback-page', 'admin-usage-not-redirected', 'signed-out-admin-to-login',
    'register-page-refused', 'register-form-refused', 'account-list-unchanged', 'start-log',
    'no-crash-lines', 'live-untouched', 'catalog-six-in-order', 'retired-listed-unavailable', 'six-offered',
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
    steps['start-log'] = all(s in log_text for s in ('[muse-connectors] ready', '[jubian-sync] on; manuscripts to ', f'pages go to {CONSOLE}', 'self-registration closed', '[muse-accounts] model chain: deepseek-v4.1-flash-1017 > '))
    errors = [clean(l) for l in log_text.splitlines() if re.search(r'uncaught|unhandled|TypeError|ReferenceError|SyntaxError', l)]
    steps['no-crash-lines'] = not errors
    if errors: notes['crashLines'] = errors[:5]
    return steps, notes


def stage_env(state, key, port):
    return {'MUSE_PORT': str(port), 'MUSE_ACCOUNTS_FILE': f'{state}/accounts.json', 'MUSE_PUBLIC_ORIGIN': ORIGIN,
            'MUSE_CONNECTOR_KEY_FILE': str(key), 'MUSE_CONNECTORS_DIR': f'{state}/connectors', 'MUSE_CONSOLE_PAGES': CONSOLE,
            'MUSE_JUBIAN_SYNC': 'on', 'MUSE_JUBIAN_IMPORT_ROOT': f'{state}/import', 'MUSE_TEXT_ONLY_MODELS': TEXT_ONLY, 'MUSE_SELF_REGISTRATION': 'closed',
            'MUSE_PUBLIC_MODEL_IDS': ','.join(SIX), 'MUSE_PUBLIC_MODEL_ROLES': ROLES, 'MUSE_MODEL_FALLBACK_CHAIN': ','.join(SIX),
            'MUSE_RETIRED_MODEL_IDS': ','.join(RETIRED)}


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
    with tempfile.TemporaryDirectory(prefix='r47-trial-') as tmp:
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
    """Preconditions shared by check and activate: the unit runs r46 with r46's drop-in last, r47 is built from COMMIT, models-1201 exists."""
    P = []
    pid = show('MainPID')
    if show('ActiveState') != 'active' or cwd(pid) != LIVE_SUB: P.append(f'{UNIT} is not active on r46 (pid {pid}, cwd {cwd(pid)})')
    names = dropins()
    if OURS.name in names or OURS.exists(): P.append(f'{OURS.name} already exists')
    elif not names or names[-1] != PREV_DROPIN: P.append(f'the last drop-in is {names[-1] if names else None}, not r46\'s')
    if show('WorkingDirectory') != LIVE_SUB or exec_argv()[-1:] != [f'{LIVE_SUB}/gateway.mjs']: P.append('WorkingDirectory or ExecStart is not r46\'s')
    for name in ('model-config.json.native', 'release.env'):
        if not (MODELS / name).is_file(): P.append(f'{MODELS}/{name} is missing; run make-models-1201.py write')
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
                      'lastDropin': (dropins() or [None])[-1], 'r47': NEW, 'r47Built': Path(NEW, 'SOURCE_COMMIT').is_file(),
                      'staging': show('ActiveState', SUNIT), 'stageRecord': json.loads(STAGE_RECORD.read_text()).get('steps') if STAGE_RECORD.exists() else None,
                      'problems': P}, ensure_ascii=False))


def stage():
    if active(SUNIT) or S.exists(): sys.exit('STOP: staging is already set up; run stage-stop first')
    P = [p for p in problems_live() if 'drop-in' not in p]
    if P: sys.exit('STOP: ' + '; '.join(P))
    STAGE_RECORD.unlink(missing_ok=True)
    key, passwords = make_state(S, NODE, NEW_SUB, user='muse-gateway')
    both = ['text', 'image']
    native = {'version': 2, 'revision': 0, 'metadataRevision': 0, 'credentials': {'SYNTHETIC': 'synthetic-staging-key-not-real'},
              'providers': {'jubian': {'api': 'openai-completions', 'baseURL': 'https://gw.jubianai.net/v1', 'apiKeyEnv': 'SYNTHETIC',
                                       'models': [{'id': i, 'input': both} for i in SIX + RETIRED + ['gpt-5.2']]}}}
    for name, text in (('model.json.native', json.dumps(native)), ('model.secret', secrets.token_hex(16))):
        p = S / name; p.write_text(text); p.chmod(0o600); shutil.chown(p, 'muse-gateway', 'muse-gateway')
    OPS.mkdir(mode=0o700, exist_ok=True)
    secret = OPS / 'staging-passwords.json'; secret.write_text(json.dumps(passwords)); secret.chmod(0o600)
    props = ['User=muse-gateway', 'Group=muse-gateway', f'WorkingDirectory={NEW_SUB}', 'ProtectSystem=strict', f'ReadWritePaths={S}',
             'ProtectHome=yes', 'PrivateTmp=yes', 'NoNewPrivileges=yes', 'MemoryMax=2G', 'UMask=0077']
    env = [f'--setenv={k}={v}' for k, v in {**stage_env(S, key, SPORT), 'MUSE_MODEL_CONFIG': f'{S}/model.json',
                                           'MUSE_MODEL_SECRET': f'{S}/model.secret', 'MUSE_MODEL_PORT': str(MPORT)}.items()]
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
    st, h, _ = request(SPORT, 'POST', '/login', form={'username': 'probemember', 'password': passwords['member']})
    cookie = h.get('set-cookie', '').split(';')[0] if st == 303 else ''
    models = []
    if cookie:
        c = http.client.HTTPConnection('127.0.0.1', SPORT, timeout=10)
        try:
            c.request('GET', '/api/desktop-models/providers', headers={'Host': HOST, 'Authorization': 'Bearer ' + cookie.split('=', 1)[1]}); r = c.getresponse()
            catalog = json.loads(r.read()) if r.status == 200 else {}
        except (OSError, ValueError, http.client.HTTPException): catalog = {}
        finally: c.close()
        groups = catalog.get('providers') if isinstance(catalog, dict) else None
        models = [m for p in (groups if isinstance(groups, list) else []) if isinstance(p, dict) for m in p.get('models', [])]
    ids = [m.get('id') for m in models]
    notes['catalog'] = [(m.get('id'), (m.get('unavailable') or {}).get('reason'), (m.get('description') or '')[:24]) for m in models]
    steps['catalog-six-in-order'] = ids[:6] == SIX and 'gpt-5.2' not in ids
    steps['retired-listed-unavailable'] = ids[6:] == RETIRED and all((m.get('unavailable') or {}).get('reason') == 'retired' for m in models[6:])
    steps['six-offered'] = all(not m.get('unavailable') and m.get('description') for m in models[:6])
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
                registration_status, _, _ = request(PORT, 'GET', '/register')
                if registration_status != 403:
                    raise RuntimeError(f'registration check expected HTTP 403, received {registration_status}')
                return {'pid': int(pid), 'downSeconds': round(time.monotonic() - started), 'forced': forced}
        time.sleep(1)
    raise RuntimeError(f'health did not recover within {timeout} s, last HTTP {last}')


def dropin():
    return '\n'.join([f'# r47 (commit {COMMIT[:10]}, owner 2026-12-01 17:40 and 18:24): the six models in the owner\'s order, chained, with the',
                      "# retired models kept for saved Sessions; models-1201. Written by r47.py activate. Every earlier drop-in stays; this one",
                      "# overrides kimi-off's list and r40's model directory. Removing this file returns to r46.",
                      '[Service]', f'WorkingDirectory={NEW_SUB}', 'ExecStart=', f'ExecStart={NODE} {NEW_SUB}/gateway.mjs',
                      f'EnvironmentFile={MODELS}/release.env',
                      f'Environment="MUSE_PUBLIC_MODEL_IDS={",".join(SIX)}"', f'Environment="MUSE_PUBLIC_MODEL_ROLES={ROLES}"',
                      f'Environment="MUSE_MODEL_FALLBACK_CHAIN={",".join(SIX)}"', f'Environment="MUSE_RETIRED_MODEL_IDS={",".join(RETIRED)}"']) + '\n'


def start_summary(text):
    lines = text.splitlines()
    pick = lambda prefix: next((clean(l) for l in reversed(lines) if l.startswith(prefix)), None)
    return {'connectors': next((clean(l) for l in lines if l.startswith('[muse-connectors] ready')), None), 'registration': pick('[muse-accounts] self-registration'), 'chain': pick('[muse-accounts] model chain'), 'jubianSync': pick('[jubian-sync] on'), 'consolePages': pick('[muse-accounts] /admin'),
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
    files = re.findall(r'/[^ ;]+', show('EnvironmentFiles'))
    if show('WorkingDirectory') != NEW_SUB or exec_argv()[-1:] != [f'{NEW_SUB}/gateway.mjs'] or dropins()[-1] != OURS.name or not files or files[-1] != f'{MODELS}/release.env':
        OURS.unlink(); reload(); sys.exit('STOP: after daemon-reload the unit does not point at r47 with models-1201 last; drop-in removed, nothing restarted')
    print(f'drop-in {OURS.name} written; restarting onto r47 (one restart)', flush=True)
    try: res = health(NEW_SUB)
    except Exception as e:
        OURS.unlink(missing_ok=True); reload()
        try: back = health(LIVE_SUB)
        except Exception as e2: sys.exit(f'STOP: r47 did not come up ({e}) AND the way back to r46 failed ({e2}): THE GATEWAY MAY BE DOWN, needs a person now')
        sys.exit(f'STOP: r47 did not come up ({e}); drop-in removed, back on r46: {json.dumps(back)}')
    time.sleep(30)
    res.update(at=t, atEpoch=epoch, rssGB=rss(str(res['pid'])), **start_summary(journal(UNIT, t)))
    STATE.write_text(json.dumps(res, ensure_ascii=False) + '\n'); print(json.dumps(res, ensure_ascii=False), flush=True)
    for k in ('connectors', 'jubianSync', 'consolePages', 'registration', 'chain'):
        if not res.get(k) or (k == 'connectors' and 'ready' not in res[k]): print(f'WARNING: start line {k} missing or not ready; the gateway itself is healthy. r47.py undo returns to r46.')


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


def model_outcomes(text):
    """Per requested model: answers by status, how many a later model answered, and the passed-over refusal codes."""
    out = {}
    for line in text.splitlines():
        if not line.startswith('[muse-model-metadata] '): continue
        try: r = json.loads(line.split('] ', 1)[1])
        except ValueError: continue
        row = out.setdefault(r.get('requested_model') or '?', {'status': {}, 'answeredBy': {}, 'passedOver': {}})
        row['status'][str(r.get('client_status'))] = row['status'].get(str(r.get('client_status')), 0) + 1
        if r.get('answered_model'): row['answeredBy'][r['answered_model']] = row['answeredBy'].get(r['answered_model'], 0) + 1
        for f in r.get('model_fallbacks') or []:
            k = f'{f.get("model")}:{f.get("code")}'; row['passedOver'][k] = row['passedOver'].get(k, 0) + 1
    return out


def after():
    s = json.loads(STATE.read_text()); pid = show('MainPID'); text = journal(UNIT, s['at'])
    print(json.dumps({'samePid': str(s['pid']) == pid, 'pid': pid, 'NRestarts': show('NRestarts'), 'cwd': cwd(pid), 'rssGB': rss(pid),
                      **start_summary(text), 'nginx': access_counts(s['atEpoch']), 'models': model_outcomes(text)}, ensure_ascii=False))


def undo():
    dry = '--dry-run' in sys.argv
    P = []
    if not OURS.exists(): P.append(f'{OURS.name} is not installed: nothing to undo')
    if not (D / PREV_DROPIN).is_file(): P.append(f"r46's drop-in {PREV_DROPIN} is missing: removing ours would not land on r46")
    if not Path(LIVE_SUB, 'gateway.mjs').is_file(): P.append('the r46 release is missing')
    later = [p.name for p in D.glob('*.conf') if p.name > OURS.name]
    if later: P.append('drop-ins sort after ours: ' + ', '.join(later))
    print(f'{UNIT}: {show("ActiveState")}, pid {show("MainPID")}, runs {show("WorkingDirectory")}')
    print(f'plan: move {OURS.name} to {OPS}/; daemon-reload; check the unit points at r46; restart once; health GET /login 200 from r46. '
          'r46 offers its old list (no kimi, no 1017 or Gemini 4) from models-1128 and has no model chain.')
    if P: sys.exit('STOP: ' + '; '.join(P))
    if dry: print('dry run: preconditions hold; nothing changed'); return
    OPS.mkdir(mode=0o700, exist_ok=True)
    os.replace(OURS, OPS / f'undone-{time.strftime("%Y%m%dT%H%M%S")}-{OURS.name}'); reload()
    if show('WorkingDirectory') != LIVE_SUB: sys.exit('STOP: after removing the drop-in the unit does not point at r46; nothing restarted; needs a person')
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
