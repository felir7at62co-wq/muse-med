"""r50 gateway release (owner's standing approval 2026-12-01 20:52 「现在弄的都能上，搞好了就上」): r49 plus three changes from
main — accounts without a creation time get the opening grant too; the feedback inbox has no daily cap (owner 2026-12-02 09:26
「不限制意见提交数量」; a 30-per-minute burst guard stays); the read-only owner wallet check is tracked in the repository. Main commit
COMMIT's services/muse-accounts on a copy of the live r49 release (r50-build.sh). The drop-in only points the unit at r50: r49's
drop-in (ledger settings) and every earlier one stay, and the ledger's mode file is not touched. No nginx change.

Root, on the server, except `local-trial`. Modes:
  check          read-only: live unit, r50 release, models-1201, the ledger mode file, drop-ins
  mode [record|enforce|off]   read or set the ledger mode file (no restart; the gateway rereads it within 30 s)
  stage          start muse-r50-staging.service (127.0.0.1:19407, model relay 19408) from the r50 release with its own empty state,
                 key, ledger folder (mode record) and a synthetic model directory; makes two probe accounts
  stage-check    verify the legacy account grant and its replay, and 30 feedback writes followed by a 429
  stage-stop     stop staging and delete its state folder
  activate       install the r50 drop-in, restart once and check GET /login 200 and GET /register 403; on failure return to r49
  after          read-only: same process, restarts, journal errors, nginx counts, model outcomes and ledger lines since activation
  undo [--dry-run]  verify the r49 drop-in, then switch back to r49 and check health; retain the shared ledger and feedback
  local-trial <muse-accounts dir> <node>   any machine: run that gateway on a free port in a temporary folder and probe it
The trial replays the grant in its own ledger. Live operations use systemd and leave ledger data and mode alone except for
an explicit `mode` command. The mode controls paid calls; the scheduled grant batch still runs."""
import http.client, json, os, re, secrets, shutil, signal, socket, subprocess, sys, tempfile, time
from pathlib import Path

COMMIT = '546c8d68db0b952b69e026ab29ed5d999f46b7a6'
UNIT = 'muse-minimal-accounts.service'
R = '/opt/muse/platform/releases'; SUB = 'gateway/services/muse-accounts'
LIVE = f'{R}/20261201-r49'; NEW = f'{R}/20261202-r50'
LIVE_SUB, NEW_SUB = f'{LIVE}/{SUB}', f'{NEW}/{SUB}'
NODE = '/opt/muse/runtime/node-v22.22.0-linux-x64/bin/node'
OPS = Path('/opt/muse/platform/operations/gateway-r50-20261202')
D = Path('/etc/systemd/system/muse-minimal-accounts.service.d')
PREV_DROPIN = 'zzzzzzzzzzzzzzzzzzzzzzz-r49-20261201.conf'          # twenty-three z
OURS = D / 'zzzzzzzzzzzzzzzzzzzzzzzz-r50-20261202.conf'           # twenty-four z: sorts after r49's
CREDIT = Path('/var/lib/muse/accounts/credit')                     # the gateway's default ledger folder (<accounts dir>/credit)
START_MODE = 'record'                                              # staging's own ledger only; live keeps its mode file
TRIAL_CUTOFF = '2000-01-01T00:00:00.000Z'
OPENING_FEN = 500_000
OPENING_WAIT = 135                                                 # the gateway schedules the first batch after 120 seconds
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
SUNIT, SPORT, MPORT, S = 'muse-r50-staging.service', 19407, 19408, Path('/var/lib/muse/staging-r50')
STAGE_RECORD, STATE = OPS / 'stage-check.json', OPS / 'activation.json'
TRIAL_CHECKS = (
    'login-page', 'login-look', 'sign-in-admin', 'sign-in-member', 'account-page',
    'admin-redirect', 'admin-redirect-head', 'feedback-redirect', 'member-admin-refused',
    'member-feedback-page', 'admin-usage-not-redirected', 'signed-out-admin-to-login',
    'register-page-refused', 'register-form-refused', 'account-list-unchanged', 'start-log',
    'no-crash-lines', 'credit-ready', 'credit-me', 'credit-opening', 'credit-opening-idempotent',
    'feedback-no-daily-cap', 'feedback-burst-limit',
)
STAGE_CHECKS = (*TRIAL_CHECKS, 'live-untouched', 'catalog-six-in-order', 'retired-listed-unavailable', 'six-offered',
                'same-staging-invocation')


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


def request(port, method, path, *, cookie=None, bearer=None, form=None, payload=None, timeout=10):
    c = http.client.HTTPConnection('127.0.0.1', port, timeout=timeout)
    headers = {'Host': HOST}
    if cookie: headers['Cookie'] = cookie
    if bearer: headers['Authorization'] = f'Bearer {bearer}'
    body = None
    if form is not None:
        from urllib.parse import urlencode
        body = urlencode(form); headers.update({'Origin': ORIGIN, 'Content-Type': 'application/x-www-form-urlencoded'})
    if payload is not None:
        body = json.dumps(payload).encode()
        headers.update({'Origin': ORIGIN, 'Content-Type': 'application/json'})
    try:
        c.request(method, path, body=body, headers=headers); r = c.getresponse()
        return r.status, {k.lower(): v for k, v in r.getheaders()}, r.read()
    except (OSError, http.client.HTTPException): return None, {}, b''
    finally: c.close()


def login_status(port): return request(port, 'GET', '/login', timeout=3)[0]


def probe(port, sub, passwords, log_text):
    """Check the shared trial routes and return results, observations and the signed-in probe cookies."""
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
    if not all(cookies.values()): return steps, notes, cookies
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
    return steps, notes, cookies


FEEDBACK_BURST = 30
FEEDBACK_WINDOW = 60


def feedback_probe(port, cookie):
    """Check the former daily limit and the current burst limit in one bounded sequence."""
    started, day = time.monotonic(), time.gmtime().tm_yday
    statuses = []
    for i in range(FEEDBACK_BURST + 1):
        remaining = FEEDBACK_WINDOW - (time.monotonic() - started)
        if remaining <= 0:
            break
        payload = {'category': 'other', 'title': f'r50 staging probe {i + 1}', 'body': 'staging only'}
        st, _, _ = request(port, 'POST', '/api/muse.feedback', cookie=cookie, payload=payload, timeout=min(10, remaining))
        statuses.append(st)
    elapsed = time.monotonic() - started
    same_day = time.gmtime().tm_yday == day
    steps = {
        'feedback-no-daily-cap': elapsed < FEEDBACK_WINDOW and same_day and statuses[:21] == [201] * 21,
        'feedback-burst-limit': elapsed < FEEDBACK_WINDOW and statuses == [201] * FEEDBACK_BURST + [429],
    }
    return steps, {'statuses': statuses, 'seconds': round(elapsed, 2), 'sameUtcDay': same_day}


def stage_env(state, key, port):
    return {'MUSE_PORT': str(port), 'MUSE_ACCOUNTS_FILE': f'{state}/accounts.json', 'MUSE_PUBLIC_ORIGIN': ORIGIN,
            'MUSE_CONNECTOR_KEY_FILE': str(key), 'MUSE_CONNECTORS_DIR': f'{state}/connectors', 'MUSE_CONSOLE_PAGES': CONSOLE,
            'MUSE_JUBIAN_SYNC': 'on', 'MUSE_JUBIAN_IMPORT_ROOT': f'{state}/import', 'MUSE_TEXT_ONLY_MODELS': TEXT_ONLY, 'MUSE_SELF_REGISTRATION': 'closed',
            'MUSE_PUBLIC_MODEL_IDS': ','.join(SIX), 'MUSE_PUBLIC_MODEL_ROLES': ROLES, 'MUSE_MODEL_FALLBACK_CHAIN': ','.join(SIX),
            'MUSE_RETIRED_MODEL_IDS': ','.join(RETIRED), 'MUSE_CREDIT_OPENING_BEFORE': TRIAL_CUTOFF,
            'MUSE_MONEY_TREE_FILE': f'{state}/money-tree.json'}


ACCOUNTS_JS = """
const {readFile,writeFile}=await import('node:fs/promises');
const [modulePath,file]=process.argv.slice(1);
const {openStore}=await import(modulePath);
const store=await openStore(file);
await store.create('probeadmin',process.env.P_ADMIN,{admin:true});
const member=await store.create('probemember',process.env.P_MEMBER);
const data=JSON.parse(await readFile(file,'utf8'));
delete data.accounts.find(account=>account.id===member.id).createdAt;
await writeFile(file,JSON.stringify(data));
"""

REPLAY_OPENING_JS = """
const [sub,base,before]=process.argv.slice(1);
const {openStore}=await import(sub+'/store.mjs');
const {openCreditStore}=await import(sub+'/credit-store.mjs');
const {createCredit}=await import(sub+'/credit.mjs');
const accounts=await openStore(base+'/accounts.json');
const store=await openCreditStore(base+'/credit/credit.sqlite');
try {
  const credit=createCredit({accounts,store,mode:()=> 'record'});
  console.log(JSON.stringify(credit.opening({before:Date.parse(before)})));
} finally {
  store.close();
}
"""


def trial_node(node, code, args, user=None):
    run = [node, '--input-type=module', '-e', code, *args]
    return ['setpriv', f'--reuid={user}', f'--regid={user}', '--init-groups', *run] if user else run


def make_state(state, node, sub, user=None):
    state.mkdir(mode=0o700, parents=True)
    (state / 'connectors').mkdir(mode=0o700)
    ledger = state / 'credit'
    ledger.mkdir(mode=0o700)
    mode_file = ledger / 'mode.json'
    mode_file.write_text(json.dumps({'mode': START_MODE}) + '\n')
    mode_file.chmod(0o600)
    key = state / 'connector.key'; key.write_bytes(secrets.token_bytes(32)); key.chmod(0o600)
    passwords = {'admin': secrets.token_hex(16), 'member': secrets.token_hex(16)}
    if user:
        for p in [state, state / 'connectors', key, ledger, mode_file]:
            shutil.chown(p, user, user)
    run = trial_node(node, ACCOUNTS_JS, [f'{sub}/store.mjs', f'{state}/accounts.json'], user)
    subprocess.run(run, check=True, env={'PATH': '/usr/bin:/bin', 'P_ADMIN': passwords['admin'], 'P_MEMBER': passwords['member']}, cwd=sub, timeout=15)
    return key, passwords


def wait_up(port, timeout=60):
    end = time.monotonic() + timeout
    while time.monotonic() < end:
        if login_status(port) == 200: return True
        time.sleep(1)
    return False


def get_json(port, path, **headers):
    status, _, body = request(port, 'GET', path, **headers)
    if status == 200:
        try:
            value = json.loads(body)
        except ValueError:
            return {}
        if isinstance(value, dict):
            return value
    return {}


def credit_me(port, cookie):
    return get_json(port, '/api/muse/credit/me', cookie=cookie, timeout=3)


def opening_receipt(port, cookie):
    receipt = get_json(port, '/api/muse/credit/transfers', cookie=cookie, timeout=3)
    wallet, items = receipt.get('wallet'), receipt.get('items')
    if not isinstance(wallet, str) or not wallet.startswith('p:') or not isinstance(items, list) or len(items) != 1:
        return None
    item = items[0]
    if (isinstance(item, dict) and type(item.get('seq')) is int and item.get('to') == wallet
            and item.get('via') == 'opening' and item.get('actor') == 'system'
            and item.get('requestKey') == 'opening:' + wallet[2:] and item.get('fen') == OPENING_FEN):
        return item
    return None


def balance_is(me, fen):
    amounts = [me.get(field) for field in ('total_fen', 'left_fen', 'used_fen')]
    return me.get('mode') == START_MODE and all(type(value) is int for value in amounts) and amounts == [fen, fen, 0]


def opening_probe(port, cookies, state, node, sub, user=None):
    """Observe the gateway grant, then replay the grant code in the trial ledger and re-read the same transfer."""
    member, admin = cookies['member'], cookies['admin']
    deadline = time.monotonic() + OPENING_WAIT
    me = credit_me(port, member)
    while balance_is(me, 0) and time.monotonic() < deadline:
        time.sleep(min(1, max(0, deadline - time.monotonic())))
        me = credit_me(port, member)
    control = credit_me(port, admin)
    receipt = opening_receipt(port, member) if balance_is(me, OPENING_FEN) else None
    granted = receipt is not None and balance_is(control, 0)
    replay = None
    unchanged = False
    if granted:
        run = trial_node(node, REPLAY_OPENING_JS, [str(sub), str(state), TRIAL_CUTOFF], user)
        try:
            result = subprocess.run(run, capture_output=True, text=True, timeout=15, cwd=sub,
                                    env={'PATH': '/usr/bin:/bin'})
            replay = json.loads(result.stdout) if result.returncode == 0 else {'exit': result.returncode}
        except (OSError, ValueError, subprocess.TimeoutExpired) as error:
            replay = {'error': type(error).__name__}
        unchanged = (replay == {'granted': 0, 'skipped': 2} and balance_is(credit_me(port, member), OPENING_FEN)
                     and balance_is(credit_me(port, admin), 0) and opening_receipt(port, member) == receipt)
    steps = {'credit-me': bool(me) and bool(control), 'credit-opening': granted, 'credit-opening-idempotent': unchanged}
    return steps, {'memberFen': me.get('left_fen'), 'adminFen': control.get('left_fen'), 'replay': replay}


def trial_checks(port, sub, node, state, passwords, log_text, user=None, *, reuse_member=False):
    started = time.monotonic()
    steps, notes, cookies = probe(port, sub, passwords, log_text)
    steps['credit-ready'] = f'[muse-credit] ready; mode {START_MODE}' in log_text
    if all(cookies.values()):
        results, notes['opening'] = opening_probe(port, cookies, state, node, sub, user)
        steps.update(results)
        if reuse_member:
            # The same staging member may still have writes in its previous window.
            remaining = FEEDBACK_WINDOW - (time.monotonic() - started)
            if remaining > 0:
                time.sleep(remaining)
        results, notes['feedback'] = feedback_probe(port, cookies['member'])
        steps.update(results)
    return steps, notes, cookies


def local_trial():
    if len(sys.argv) != 4:
        sys.exit('Usage: r50.py local-trial <muse-accounts dir> <node>')
    sub, node = Path(sys.argv[2]).resolve(), shutil.which(sys.argv[3])
    if node is None:
        sys.exit('STOP: could not find the trial Node executable')
    node = str(Path(node).resolve())
    with tempfile.TemporaryDirectory(prefix='r50-trial-') as tmp:
        state = Path(tmp).resolve() / 'state'
        key, passwords = make_state(state, node, sub)
        with socket.socket() as sock:
            sock.bind(('127.0.0.1', 0))
            port = sock.getsockname()[1]
        env = {'PATH': os.environ.get('PATH', '/usr/bin:/bin'), **stage_env(state, key, port)}
        with Path(tmp, 'gateway.log').open('w+') as log:
            p = subprocess.Popen([node, 'gateway.mjs'], cwd=sub, env=env, stdout=log, stderr=log, umask=0o077)
            try:
                up = wait_up(port)
                log.seek(0)
                text = log.read()
                if up:
                    steps, notes, _ = trial_checks(port, sub, node, state, passwords, text)
                else:
                    steps, notes = {'up': False}, {'log': [clean(line) for line in text.splitlines()[-8:]]}
            finally:
                p.terminate()
                try:
                    p.wait(10)
                except subprocess.TimeoutExpired:
                    p.kill()
                    p.wait()
    print(json.dumps({'steps': steps, 'notes': notes}, ensure_ascii=False))
    sys.exit(1 if failed_stage_checks(steps, TRIAL_CHECKS) else 0)


def read_ledger_mode():
    try:
        value = json.loads((CREDIT / 'mode.json').read_text())
    except (OSError, ValueError):
        return None
    for mode in ('record', 'enforce', 'off'):
        if value == {'mode': mode}:
            return mode
    return None


def release_argv(sub):
    return [NODE, f'{sub}/gateway.mjs']


def problems_live():
    """Preconditions shared by check and activate: the unit runs r49 with r49's drop-in last, r50 is built from COMMIT, models-1201 exists, and the ledger's mode file is valid."""
    P = []
    pid = show('MainPID')
    if show('ActiveState') != 'active' or cwd(pid) != LIVE_SUB: P.append(f'{UNIT} is not active on r49 (pid {pid}, cwd {cwd(pid)})')
    names = dropins()
    if OURS.name in names or OURS.exists(): P.append(f'{OURS.name} already exists')
    elif not names or names[-1] != PREV_DROPIN: P.append(f'the last drop-in is {names[-1] if names else None}, not r49\'s')
    if show('WorkingDirectory') != LIVE_SUB or exec_argv() != release_argv(LIVE_SUB): P.append('WorkingDirectory or ExecStart is not r49\'s')
    if read_ledger_mode() is None: P.append(f'{CREDIT}/mode.json is missing or invalid')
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
                      'lastDropin': (dropins() or [None])[-1], 'ledgerMode': (CREDIT / 'mode.json').read_text().strip() if (CREDIT / 'mode.json').exists() else None, 'r50': NEW, 'r50Built': Path(NEW, 'SOURCE_COMMIT').is_file(),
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
                                           'MUSE_MODEL_SECRET': f'{S}/model.secret', 'MUSE_MODEL_PORT': str(MPORT),
                                           'MUSE_MODEL_HOST': '127.0.0.1'}.items()]
    subprocess.run(['systemd-run', '--quiet', '--unit', SUNIT, '--collect', *[f'-p{p}' for p in props], *env, NODE, f'{NEW_SUB}/gateway.mjs'], check=True)
    if not wait_up(SPORT):
        sys.exit('staging did not answer GET /login within 60 s; see journalctl -u ' + SUNIT)
    print('staging started')


def failed_stage_checks(steps, required=STAGE_CHECKS):
    return [name for name in dict.fromkeys((*required, *steps)) if steps.get(name) is not True]


def stage_check():
    if not active(SUNIT): sys.exit('STOP: staging is not running; run stage first')
    STAGE_RECORD.unlink(missing_ok=True)
    passwords = json.loads((OPS / 'staging-passwords.json').read_text())
    since = show('ActiveEnterTimestamp', SUNIT)
    invocation = show('InvocationID', SUNIT)
    steps, notes, cookies = trial_checks(SPORT, NEW_SUB, NODE, S, passwords, journal(SUNIT, since),
                                         user='muse-gateway', reuse_member=True)
    steps['live-untouched'] = cwd(show('MainPID')) == LIVE_SUB
    cookie = cookies['member']
    bearer = cookie.partition('=')[2] if cookie else ''
    catalog = get_json(SPORT, '/api/desktop-models/providers', bearer=bearer) if bearer else {}
    groups = catalog.get('providers')
    models = [m for p in (groups if isinstance(groups, list) else []) if isinstance(p, dict) for m in p.get('models', [])]
    ids = [m.get('id') for m in models]
    notes['catalog'] = [(m.get('id'), (m.get('unavailable') or {}).get('reason'), (m.get('description') or '')[:24]) for m in models]
    steps['catalog-six-in-order'] = ids[:6] == SIX and 'gpt-5.2' not in ids
    steps['retired-listed-unavailable'] = ids[6:] == RETIRED and all((m.get('unavailable') or {}).get('reason') == 'retired' for m in models[6:])
    steps['six-offered'] = all(not m.get('unavailable') and m.get('description') for m in models[:6])
    steps['same-staging-invocation'] = bool(invocation) and show('InvocationID', SUNIT) == invocation and active(SUNIT)
    rec = {'at': time.strftime('%Y-%m-%d %H:%M:%S'), 'commit': COMMIT, 'steps': steps, 'notes': notes}
    atomic_text(STAGE_RECORD, json.dumps(rec, ensure_ascii=False) + '\n')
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
    return '\n'.join([f'# r50 (commit {COMMIT[:10]}, owner standing approval 2026-12-01 20:52): r49 plus the opening grant for accounts without a',
                      "# creation time and no daily feedback cap. Written by r50.py activate. Every earlier drop-in stays (r49's ledger settings,",
                      "# r47's models and chain). Use r50.py undo to return to r49 and retain the shared ledger.",
                      '[Service]', f'WorkingDirectory={NEW_SUB}', 'ExecStart=', f'ExecStart={NODE} {NEW_SUB}/gateway.mjs']) + '\n'


def atomic_text(path, data, mode=0o600):
    """Replace a file with complete content and permissions from the same directory."""
    temporary = None
    try:
        with tempfile.NamedTemporaryFile('w', encoding='utf-8', dir=path.parent, prefix=f'.{path.name}.', delete=False) as f:
            temporary = Path(f.name)
            f.write(data)
            f.flush()
            os.fchmod(f.fileno(), mode)
            os.fsync(f.fileno())
        os.replace(temporary, path)
    finally:
        if temporary is not None:
            temporary.unlink(missing_ok=True)


def require_config(sub, name):
    files = re.findall(r'/[^ ;]+', show('EnvironmentFiles'))
    names = dropins()
    expected = [PREV_DROPIN, name] if name == OURS.name else [name]
    if (show('WorkingDirectory') != sub or exec_argv() != release_argv(sub)
            or names[-len(expected):] != expected or files[-1:] != [f'{MODELS}/release.env']):
        raise RuntimeError(f'systemd does not select {sub} with {name} and models-1201')


def require_r49_dropin():
    """Check the saved r49 file before changing the effective unit configuration."""
    fields = {'WorkingDirectory': [], 'ExecStart': []}
    service = False
    for line in (D / PREV_DROPIN).read_text().splitlines():
        line = line.strip()
        if line.startswith('['):
            service = line == '[Service]'
        name, equal, value = line.partition('=')
        if service and equal and name.strip() in fields:
            fields[name.strip()].append(value.strip())
    if fields != {'WorkingDirectory': [LIVE_SUB], 'ExecStart': ['', ' '.join(release_argv(LIVE_SUB))]}:
        raise RuntimeError(f'{PREV_DROPIN} does not select the r49 working directory and startup command')


def require_no_later_dropin():
    later = sorted({p.name for p in D.glob('*.conf') if p.name > OURS.name}
                   | {name for name in dropins() if name > OURS.name})
    if later:
        raise RuntimeError('drop-ins sort after r50: ' + ', '.join(later))


def set_dropin(content):
    if content is None:
        OURS.unlink(missing_ok=True)
    else:
        atomic_text(OURS, content, 0o644)


def switch_release(content, original, archive=None):
    """Restore the original drop-in when a switch fails and verify the previous release."""
    sub, name = (LIVE_SUB, PREV_DROPIN) if content is None else (NEW_SUB, OURS.name)
    previous, previous_name = (LIVE_SUB, PREV_DROPIN) if original is None else (NEW_SUB, OURS.name)
    restart_attempted = False
    try:
        set_dropin(content)
        reload()
        require_config(sub, name)
        print(f'restarting onto {sub}', flush=True)
        restart_attempted = True
        return health(sub)
    except (Exception, KeyboardInterrupt) as failure:
        try:
            set_dropin(original)
            reload()
            require_config(previous, previous_name)
            if restart_attempted:
                health(previous)
            elif (show('ActiveState') != 'active' or cwd(show('MainPID')) != previous
                  or login_status(PORT) != 200 or request(PORT, 'GET', '/register')[0] != 403):
                raise RuntimeError(f'gateway health did not confirm {previous}')
        except (Exception, KeyboardInterrupt) as recovery_failure:
            saved = f'Original r50 drop-in: {archive}.' if archive else f'Original r49 drop-in: {D / PREV_DROPIN}.'
            sys.exit(f'STOP: switch failed ({failure!r}); recovery failed ({recovery_failure!r}). '
                     f'Gateway state is unverified. {saved} Inspect the effective unit before switching again.')
        sys.exit(f'STOP: switch failed ({failure!r}); restored and verified {previous}')


def start_summary(text):
    lines = text.splitlines()
    pick = lambda prefix: next((clean(l) for l in reversed(lines) if l.startswith(prefix)), None)
    return {'connectors': next((clean(l) for l in lines if l.startswith('[muse-connectors] ready')), None), 'registration': pick('[muse-accounts] self-registration'), 'chain': pick('[muse-accounts] model chain'), 'credit': pick('[muse-credit] ready'), 'jubianSync': pick('[jubian-sync] on'), 'consolePages': pick('[muse-accounts] /admin'),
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
    require_no_later_dropin()
    require_r49_dropin()
    require_config(LIVE_SUB, PREV_DROPIN)
    t, epoch = time.strftime('%Y-%m-%d %H:%M:%S'), int(time.time())
    mode = read_ledger_mode()
    if mode is None:
        sys.exit(f'STOP: {CREDIT}/mode.json is missing or invalid')
    print(f'ledger mode: {mode}', flush=True)
    res = switch_release(dropin(), original=None)
    time.sleep(30)
    res.update(at=t, atEpoch=epoch, rssGB=rss(str(res['pid'])), **start_summary(journal(UNIT, t)))
    try:
        atomic_text(STATE, json.dumps(res, ensure_ascii=False) + '\n')
    except OSError as error:
        sys.exit(f'STOP: r50 passed health and is running, but activation receipt {STATE} could not be saved ({error})')
    print(json.dumps(res, ensure_ascii=False), flush=True)
    for k in ('connectors', 'jubianSync', 'consolePages', 'registration', 'chain', 'credit'):
        if not res.get(k) or (k == 'connectors' and 'ready' not in res[k]): print(f'WARNING: start line {k} missing or not ready; the gateway itself is healthy. r50.py undo returns to r49.')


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


def set_mode():
    """Read the ledger mode, or set it (record, enforce, off) with an atomic write as the gateway user."""
    mode_file = CREDIT / 'mode.json'
    want = sys.argv[2] if len(sys.argv) > 2 else None
    if want is None: print(mode_file.read_text().strip() if mode_file.exists() else 'absent'); return
    if want not in ('record', 'enforce', 'off'): sys.exit('STOP: mode must be record, enforce or off')
    if not CREDIT.is_dir(): sys.exit(f'STOP: {CREDIT} is missing')
    tmp = CREDIT / '.mode.json.set'; tmp.write_text(json.dumps({'mode': want}) + '\n'); tmp.chmod(0o600); shutil.chown(tmp, 'muse-gateway', 'muse-gateway')
    os.replace(tmp, mode_file)
    print(f'{time.strftime("%Y-%m-%d %H:%M:%S")} mode file now {mode_file.read_text().strip()}; the gateway picks it up within 30 s')


def ledger_lines(text):
    """The ledger's own journal lines since activation, by kind, plus how many requests the gateway refused with 402."""
    out = {'opening': [], 'notSettled': 0, 'reminderRefused': 0, 'otherCredit': 0, 'client402': 0}
    for line in text.splitlines():
        if line.startswith('[muse-credit] opening grants'): out['opening'].append(clean(line, 80))
        elif line.startswith('[muse-credit]') and 'not settled' in line: out['notSettled'] += 1
        elif line.startswith('[muse-credit] Feishu reminder refused'): out['reminderRefused'] += 1
        elif line.startswith('[muse-credit]') and not line.startswith('[muse-credit] ready'): out['otherCredit'] += 1
        elif line.startswith('[muse-model-metadata] ') and '"client_status":402' in line: out['client402'] += 1
    return out


def after():
    s = json.loads(STATE.read_text()); pid = show('MainPID'); text = journal(UNIT, s['at'])
    print(json.dumps({'samePid': str(s['pid']) == pid, 'pid': pid, 'NRestarts': show('NRestarts'), 'cwd': cwd(pid), 'rssGB': rss(pid),
                      **start_summary(text), 'ledger': ledger_lines(text), 'nginx': access_counts(s['atEpoch']), 'models': model_outcomes(text)}, ensure_ascii=False))


def undo():
    dry = '--dry-run' in sys.argv
    if not OURS.is_file():
        sys.exit(f'STOP: {OURS.name} is not installed')
    if not Path(LIVE_SUB, 'gateway.mjs').is_file():
        sys.exit('STOP: the r49 release is missing')
    require_no_later_dropin()
    require_config(NEW_SUB, OURS.name)
    require_r49_dropin()
    original = OURS.read_text()
    print(f'plan: save {OURS.name}, reload without it, verify the effective r49 configuration, and restart onto r49. '
          'Existing opening transfers and feedback remain in the shared state.')
    if dry:
        print('dry run: checked the current configuration and r49 drop-in; no changes made')
        return
    OPS.mkdir(mode=0o700, exist_ok=True)
    archive = OPS / f'undone-{time.strftime("%Y%m%dT%H%M%S")}-{secrets.token_hex(4)}-{OURS.name}'
    atomic_text(archive, original)
    res = switch_release(None, original, archive)
    print(json.dumps({**res, 'savedDropin': str(archive)}))


def main():
    mode = sys.argv[1] if len(sys.argv) > 1 else ''
    if mode == 'local-trial': return local_trial()
    modes = {'check': check, 'mode': set_mode, 'stage': stage, 'stage-check': stage_check, 'stage-stop': stage_stop,
             'activate': activate, 'after': after, 'undo': undo}
    if mode not in modes: sys.exit(__doc__)
    if os.geteuid() != 0: sys.exit('STOP: run as root')
    modes[mode]()


if __name__ == '__main__': main()
