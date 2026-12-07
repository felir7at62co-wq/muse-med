"""r52b gateway release (scope 主脑 2026-12-03 and 12-04; every switch waits for the owner's own words): commit COMMIT on a copy of
the live r51 release (r52-build.sh). Since r51's a7e7e660b5: the ledger charges nothing for a call that returned nothing, gives every
charge a basis, books refunds as corrections and charges each model the chain moved past on its own; a person's 部门 is the nearest
Feishu department ending in 「部」; video clips are signed and held per job and generation holds are reconciled on restart; the video
project routes reach the account server; the company CLI route is gone; and COMMIT's Studio cloud files refuse LibTV API, CLI and
subtitle submissions at the Studio proxy. COMMIT is on main 8894dc448c, so r52b also carries the reviewed fixes merged after the
first r52 build (2c03633dfb): a video submit accepts the console's expected_quote_fen and answers 409 quote_changed when the price
moved, generation admission is recorded before the hold, zero-output refunds are capped inside the write, summaries carry micro-yuan
and priced/unpriced counts, charge pages carry a tie-break key, a person's transfers can be read by request_id, and episode shots
page. It also carries main's 对照考试名单 reader (exam-list.mjs, with grader_bots), which holds no drama while the unit sets no
MUSE_EXAM_FILE; the live unit sets none, and the list's console and gateway switch together later.
r52b adds the ledger fix after r52 (20261204-r52) was undone on 12-04: every ledger write waits up to 5 s for another connection's
write lock, and only the gateway migrates or backfills; the registration-credit worker loads the live gateway's credit-store.mjs, and
r52's version rescanned every charge under the write lock at each of the worker's opens, so the gateway's holds and settles failed.
The drop-in only points the unit at r52b; every earlier drop-in stays; the ledger's mode file is not touched. No nginx change.

Root, on the server, except `local-trial`. Modes:
  check          read-only: live unit, r52 release, models-1201, the ledger mode file, drop-ins
  mode [record|enforce|off]   read or set the ledger mode file (no restart; the gateway rereads it within 30 s)
  stage          while the live unit runs r51 or r52b (after activate, to stage a console beside it),
                 start muse-r52-staging.service (127.0.0.1:19415, model relay 19416) from the r52b release with its own empty state,
                 key, ledger folder (mode enforce), a synthetic model directory, two probe accounts and one Feishu sign-up that
                 the live registration activity counts; the live registration-credit worker's scan against its files as
                 muse-r52-staging-registration-credit.service (registration-drill.mjs, every second); then COMMIT's
                 console as muse-r52-console-staging.service (127.0.0.1:29620) with its own folders under
                 /var/lib/muse-console-staging-r52, reaching only the staging gateway (the probe administrator is its owner)
  stage-check    probe staging: r51's checks, the member's video project list, a company grant to the member that the ledger's own
                 answers report alike, the staging worker's scans, the console (its health, which pages answer whom, where the
                 member's grant shows), and lock-drill.mjs on a copy of the live ledger (about 640,000 charges): a second process
                 scans it like the worker (opens it without migrating, calls transfer, closes) and holds the write lock 250 ms at
                 a time while the gateway's connection holds and settles; every hold, settle and scan must succeed. The copy is
                 deleted afterwards.
  stage-stop     stop the staging units and delete their folders
  console-refresh <commit> <tar>   replace the staging console's app with git archive of <commit>, keeping its state, and restart it
  reset-probe <admin|member>       give one staging probe account a fresh password kept in staging-passwords.json and restart
  activate       copy the live ledger to /var/backups/muse-credit/<time>/ (VACUUM INTO, quick_check; path in activation.json);
                 install the r52b drop-in, label the ledger 2 and remove its one-time marks (so r52b re-stamps departments and
                 backfills bases r51 left), label the video project file 3 when it has r52's columns; restart once and check
                 GET /login 200 and GET /register 403; on failure remove the drop-in, label both files for r51 and return to r51.
                 Only with --asr-cap=<jobs>,<seconds> (the owner's decision): before the drop-in, set the ASR configuration's two
                 per-account daily limits (UTC day), which the restart then reads; every failure above puts the old ones back
  after          read-only: same process, restarts, journal errors, nginx counts, model outcomes and ledger lines since activation
  undo [--dry-run]  remove the ledger's one-time marks and label it 1, label the video project file 2, remove the r52b drop-in and
                 restart once onto r51 (same ledger rows and settings). The ledger's quick undo needs no restart: `mode record` or
                 `mode off`; the gateway rereads the mode file within 30 s.
  asr-cap [<jobs> <seconds> | off]   print the ASR configuration's two per-account daily limits, or rewrite them (off = no
                 limit, as since 11-28 22:02); the gateway reads them only when it starts. undo leaves them as they are
  lock-drill [r51]   stage-check's lock drill alone (prints its JSON line); with r51, r51's credit-store.mjs on the same copy
  local-trial <muse-accounts dir> <node>   any machine: run that gateway on a free port in a temporary folder and probe it
r52 opens the ledger at user_version 1 and moves it to 2, which only adds the meta and corrections tables; r51 refuses to start on a
ledger above 1, and r52 refuses a ledger labelled 1 that already has those tables. So every way back to r51 sets user_version=1
first, and activate sets it to 2 again when an earlier undo left it labelled 1. Likewise r52 moves the video project file from 2 to
3 by adding two columns that r51 ignores; r51 refuses 3 and r52 cannot add the columns twice, so undo labels it 2 and activate 3.
Prints states and counts only. It never opens an environment file, a key or a token, writes a live database only in the labels and
marks above (and the two ASR limits, only when asked), reads the ledger only to copy it, and never reads the unit's Environment."""
import http.client, json, os, re, secrets, shutil, signal, socket, subprocess, sys, tempfile, time
from pathlib import Path

COMMIT = '768c46894d2a4e5c04cf6701cff1cd5f1613f408'
UNIT = 'muse-minimal-accounts.service'
R = '/opt/muse/platform/releases'; SUB = 'gateway/services/muse-accounts'
LIVE = f'{R}/20261202-r51'; NEW = f'{R}/20261204-r52b'
LIVE_SUB, NEW_SUB = f'{LIVE}/{SUB}', f'{NEW}/{SUB}'
NODE = '/opt/muse/runtime/node-v22.22.0-linux-x64/bin/node'
CONSOLE_NODE = '/opt/muse/runtime/node/bin/node'                   # the node the live console runs on
OPS = Path('/opt/muse/platform/operations/gateway-r52b-20261204')
D = Path('/etc/systemd/system/muse-minimal-accounts.service.d')
PREV_DROPIN = 'zzzzzzzzzzzzzzzzzzzzzzzzz-r51-20261202.conf'         # twenty-five z
OURS = D / 'zzzzzzzzzzzzzzzzzzzzzzzzzz-r52b-20261204.conf'        # twenty-six z: sorts after r51's
CREDIT = Path('/var/lib/muse/accounts/credit')                     # the gateway's default ledger folder (<accounts dir>/credit)
LEDGER = CREDIT / 'credit.sqlite'
LEDGER_MARKS = ('dept_rule', 'basis_backfill')                     # one-time passes r52b runs again when its mark is missing
LEDGER_BACKUPS = Path('/var/backups/muse-credit')                  # activate's copies, one folder per activation
VIDEO = Path('/var/lib/muse/accounts/video-projects/video-projects.sqlite')
WORKER_UNIT, WORKER_CONFIG = 'muse-registration-credit-week-20261203.service', Path('/etc/muse/registration-credit-week-20261203.json')
ASR_DIR = Path('/var/lib/muse/accounts/asr-pool-20261015')         # the live ASR configuration's folder; it holds one asr-*.json
ASR_UNLIMITED = 9007199254740991                                   # Number.MAX_SAFE_INTEGER, the two daily limits since 11-28 22:02 (no limit)
R52_UNDONE = '2026-12-04T00:56:13+08:00'                           # r52's undo; charges written after it carry r51's department labels
START_MODE = 'enforce'                                             # staging's own ledger only (enforce, so a video submit without credit answers 402); live keeps its mode file
MODELS = Path('/var/lib/muse/accounts/jubian-switch-20261120/models-1201')   # make-models-1201.py write
JUBIAN = ['deepseek-v4.1-flash-1017', 'deepseek-v4.1-flash', 'deepseek-v4-flash', 'gemini-4-argon', 'gemini-4-carbon', 'gemini-4-hydrogen']
GLM = 'volcengine-ark/glm-5.3-flash-260828'                        # 剧变's volcengine-ark route; the model id keeps its date suffix
GLM_ROLE = '综合通用，deepseek 用不了时先换它'
PUBLIC = JUBIAN[:3] + [GLM] + JUBIAN[3:]                           # the owner's order: deepseek, GLM-5.3-Flash, gemini
RETIRED = ['gpt-6.1-sol', 'gpt-6-astra', 'deepseek-v4.1-flash-abliterated', 'kimi-k3.1-pro', 'kimi-k3.1-pro-highspeed', 'gemini-3.8-flash']
ROLES = ('deepseek-v4.1-flash-1017=默认模型，综合通用|deepseek-v4.1-flash=比 1017 稍弱|deepseek-v4-flash=比 4.1 稍弱'
         f'|{GLM}={GLM_ROLE}'
         '|gemini-4-argon=最稳定，文本功底最强，专门用于写作和编辑|gemini-4-carbon=与 argon 基本相同，argon 用不了时用它，也可以直接选'
         '|gemini-4-hydrogen=与 argon 基本相同')
TEXT_ONLY = 'deepseek-v4.1-flash-abliterated'                     # r45's setting, kept by r45's drop-in
IMPORT_ROOT = '/var/lib/muse-shell-import'
CONSOLE = '/console'
PORT, HOST, ORIGIN = 19389, 'muse.aigc-pipeline.cn', 'https://muse.aigc-pipeline.cn'
SUNIT, SPORT, MPORT, S = 'muse-r52-staging.service', 19415, 19416, Path('/var/lib/muse/staging-r52')
# COMMIT's console beside the staging gateway, laid out like /var/lib/muse-console and reaching only the staging gateway.
CUNIT, CPORT, CS = 'muse-r52-console-staging.service', 29620, Path('/var/lib/muse-console-staging-r52')
CONSOLE_TAR = OPS / 'incoming' / f'muse-console-{COMMIT[:10]}.tar'
WUNIT = 'muse-r52-staging-registration-credit.service'               # the live worker's code against the staging gateway
GRANT_FEN = 10000                                                  # ¥100 the probe administrator grants the member from the company wallet
STAGE_RECORD, STATE = OPS / 'stage-check.json', OPS / 'activation.json'
STAGE_LIVE = OPS / 'stage-live.json'                               # the live unit's pid and folder when stage ran; stage-check wants them unchanged
STAGE_CHECKS = (
    'login-page', 'login-look', 'sign-in-admin', 'sign-in-member', 'account-page',
    'admin-redirect', 'admin-redirect-head', 'feedback-redirect', 'member-admin-refused',
    'member-feedback-page', 'admin-usage-not-redirected', 'signed-out-admin-to-login',
    'register-page-refused', 'register-form-refused', 'account-list-unchanged', 'start-log',
    'no-crash-lines', 'live-untouched', 'catalog-six-in-order', 'glm-offered', 'retired-listed-unavailable', 'six-offered', 'chain-order',
    'credit-ready', 'credit-me', 'feedback-no-daily-cap', 'video-projects-listed', 'grant-to-member', 'one-number', 'console-up',
    'registration-worker', 'lock-drill',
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


def ledger_sql(sql, readonly=True, timeout=60):
    """One statement on the live ledger as the gateway user (so its WAL files keep their owner). Returns stdout, or None on failure."""
    r = subprocess.run(['setpriv', '--reuid=muse-gateway', '--regid=muse-gateway', '--init-groups', 'sqlite3', *(['-readonly'] if readonly else []),
                        '-cmd', '.timeout 5000', str(LEDGER), sql], capture_output=True, text=True, timeout=timeout)
    return r.stdout.strip() if r.returncode == 0 else None


def ledger_state():
    """(user_version, whether r52's meta and corrections tables exist), or (None, None) when the ledger does not read."""
    v = ledger_sql('PRAGMA user_version;')
    t = ledger_sql("SELECT count(*) FROM sqlite_master WHERE type='table' AND name IN ('meta','corrections');")
    return (int(v), t == '2') if v and v.isdigit() and t in ('0', '2') else (None, None)


def ledger_label(want):
    """Set the ledger's user_version to `want` (1 for r51, 2 for r52) when r52's tables exist; a ledger r52 never opened stays 1.
    Returns the version now, or None when it does not read."""
    v, tables = ledger_state()
    if v is not None and tables and v != want:
        if ledger_sql(f'PRAGMA user_version={want};', readonly=False) is None: return None
        v, _ = ledger_state()
    return v


def ledger_unmark():
    """Delete LEDGER_MARKS from the ledger's meta table; True when done or when r52 never added the table."""
    if not ledger_state()[1]: return True
    keys = ','.join(f"'{k}'" for k in LEDGER_MARKS)
    return ledger_sql(f'DELETE FROM meta WHERE key IN ({keys});', readonly=False) is not None


def ledger_marks():
    out = ledger_sql("SELECT group_concat(key) FROM meta WHERE key IN (%s);" % ','.join(f"'{k}'" for k in LEDGER_MARKS)) if ledger_state()[1] else ''
    return None if out is None else [k for k in out.split(',') if k]


def video_sql(sql, readonly=True):
    """One statement on the live video project file as the gateway user. Returns stdout, or None on failure."""
    r = subprocess.run(['setpriv', '--reuid=muse-gateway', '--regid=muse-gateway', '--init-groups', 'sqlite3', *(['-readonly'] if readonly else []),
                        '-cmd', '.timeout 5000', str(VIDEO), sql], capture_output=True, text=True, timeout=60)
    return r.stdout.strip() if r.returncode == 0 else None


def video_state():
    """(user_version, whether r52's two columns exist), or (None, None) when the file does not read."""
    v = video_sql('PRAGMA user_version;')
    c = video_sql("SELECT (SELECT count(*) FROM pragma_table_info('clips') WHERE name='shot_seconds_json')+(SELECT count(*) FROM pragma_table_info('episodes') WHERE name='shot_page_rev');")
    return (int(v), c == '2') if v and v.isdigit() and c in ('0', '1', '2') else (None, None)


def video_label(want):
    """Set the video project file's user_version to `want` (2 for r51, 3 for r52b) when r52's columns exist; returns the version."""
    v, columns = video_state()
    if v is not None and columns and v != want:
        if video_sql(f'PRAGMA user_version={want};', readonly=False) is None: return None
        v, _ = video_state()
    return v


def backup_ledger():
    """Copy the live ledger to LEDGER_BACKUPS/<time>/credit.sqlite as the gateway user (VACUUM INTO: one consistent snapshot that
    the gateway's writes neither block nor restart) and check the copy. Returns its record for activation.json; exits before any
    change when the copy fails."""
    size = sum(p.stat().st_size for p in CREDIT.glob('credit.sqlite*'))
    LEDGER_BACKUPS.mkdir(mode=0o755, exist_ok=True)
    if shutil.disk_usage(LEDGER_BACKUPS).free < 2 * size + (1 << 30): sys.exit(f'STOP: {LEDGER_BACKUPS} has too little free space for the ledger copy; nothing changed')
    folder = LEDGER_BACKUPS / time.strftime('%Y%m%dT%H%M%S'); folder.mkdir(mode=0o700); shutil.chown(folder, 'muse-gateway', 'muse-gateway')
    dest = folder / 'credit.sqlite'
    if ledger_sql(f"VACUUM INTO '{dest}';", timeout=900) is None or not dest.is_file(): sys.exit(f'STOP: the ledger copy to {dest} failed; nothing changed')
    q = lambda sql: subprocess.run(['setpriv', '--reuid=muse-gateway', '--regid=muse-gateway', '--init-groups', 'sqlite3', '-readonly', str(dest), sql],
                                   capture_output=True, text=True, timeout=600).stdout.strip()
    check = q('PRAGMA quick_check;')
    if check != 'ok': sys.exit(f'STOP: the ledger copy {dest} fails quick_check ({check[:80]}); nothing changed')
    counts = dict(zip(('wallets', 'charges', 'transfers'), map(int, q('SELECT (SELECT count(*) FROM wallets),(SELECT count(*) FROM charges),(SELECT count(*) FROM transfers);').split('|'))))
    return {'path': str(dest), 'bytes': dest.stat().st_size, 'sha256': sha(dest), 'quickCheck': check, 'counts': counts}


def request(port, method, path, *, cookie=None, form=None, timeout=10):
    c = http.client.HTTPConnection('127.0.0.1', port, timeout=timeout)
    headers = {'Host': HOST}
    if cookie: headers['Cookie'] = cookie
    body = None
    if form is not None:
        from urllib.parse import urlencode
        body = urlencode(form); headers.update({'Origin': f'http://127.0.0.1:{port}', 'Content-Type': 'application/x-www-form-urlencoded'})
    try:
        c.request(method, path, body=body, headers=headers); r = c.getresponse()
        return r.status, {k.lower(): v for k, v in r.getheaders()}, r.read()
    except (OSError, http.client.HTTPException): return None, {}, b''
    finally: c.close()


def login_status(port): return request(port, 'GET', '/login', timeout=3)[0]


def probe(port, sub, passwords, log_text, expected_accounts=2):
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
    steps['account-list-unchanged'] = st == 200 and isinstance(items, list) and len(items) == expected_accounts and all(
        any(isinstance(row, dict) and row.get('username') == 'probe' + who for row in items)
        for who in ('admin', 'member')
    )
    notes['account-list'] = st
    steps['start-log'] = all(s in log_text for s in ('[muse-connectors] ready', '[jubian-sync] on; manuscripts to ', f'pages go to {CONSOLE}', 'self-registration closed'))
    # The chain line names every entry in the owner's order: GLM-5.3-Flash sits between deepseek and gemini.
    steps['chain-order'] = ('[muse-accounts] model chain: ' + ' > '.join(entry.split('/')[-1] for entry in PUBLIC)) in log_text
    errors = [clean(l) for l in log_text.splitlines() if re.search(r'uncaught|unhandled|TypeError|ReferenceError|SyntaxError', l)]
    steps['no-crash-lines'] = not errors
    if errors: notes['crashLines'] = errors[:5]
    return steps, notes


FEEDBACK_POSTS = 21                                                # the old daily cap was 20; the burst guard is 30 a minute


def feedback_no_cap(port, cookie):
    """Post FEEDBACK_POSTS entries as one member within a minute; r49 refused the 21st (daily cap), r50 and later accept all. Returns the status counts."""
    counts = {}
    for i in range(FEEDBACK_POSTS):
        body = json.dumps({'category': 'other', 'title': f'staging probe {i + 1}', 'body': 'staging only'}).encode()
        c = http.client.HTTPConnection('127.0.0.1', port, timeout=10)
        try:
            c.request('POST', '/api/muse.feedback', body=body, headers={'Host': HOST, 'Cookie': cookie, 'Origin': f'http://127.0.0.1:{port}', 'Content-Type': 'application/json'})
            r = c.getresponse(); r.read(); st = str(r.status)
        except (OSError, http.client.HTTPException): st = 'none'
        finally: c.close()
        counts[st] = counts.get(st, 0) + 1
    return counts


def stage_env(state, key, port):
    return {'MUSE_PORT': str(port), 'MUSE_ACCOUNTS_FILE': f'{state}/accounts.json', 'MUSE_PUBLIC_ORIGIN': f'http://127.0.0.1:{port}',
            'MUSE_MODEL_HOST': '127.0.0.1',                          # the live unit gets this from its environment file
            'MUSE_CONNECTOR_KEY_FILE': str(key), 'MUSE_CONNECTORS_DIR': f'{state}/connectors', 'MUSE_CONSOLE_PAGES': CONSOLE,
            'MUSE_JUBIAN_SYNC': 'on', 'MUSE_JUBIAN_IMPORT_ROOT': f'{state}/import', 'MUSE_TEXT_ONLY_MODELS': TEXT_ONLY, 'MUSE_SELF_REGISTRATION': 'closed',
            'MUSE_PUBLIC_MODEL_IDS': ','.join(PUBLIC), 'MUSE_PUBLIC_MODEL_ROLES': ROLES, 'MUSE_MODEL_FALLBACK_CHAIN': ','.join(PUBLIC),
            'MUSE_RETIRED_MODEL_IDS': ','.join(RETIRED)}


# With a Feishu application id, also one Feishu sign-up through the store's new-identity branch, which the registration activity
# for that application counts while it runs.
ACCOUNTS_JS = "const {openStore}=await import(process.argv[1]);const s=await openStore(process.argv[2]);" \
              "const a=await s.create('probeadmin',process.env.P_ADMIN,{admin:true}),m=await s.create('probemember',process.env.P_MEMBER);" \
              "const f=process.argv[3]?await s.resolveFeishuIdentity({appId:process.argv[3],openId:'ou_r52b_staging_signup',name:'r52b staging sign-up'}):null;" \
              "console.log(JSON.stringify({admin:a.id,member:m.id,...f?{signup:f.id}:{}}));"


def make_state(state, node, sub, user=None, feishu_app=None):
    state.mkdir(mode=0o700, parents=True); (state / 'connectors').mkdir(mode=0o700)
    key = state / 'connector.key'; key.write_bytes(secrets.token_bytes(32)); key.chmod(0o600)
    passwords = {'admin': secrets.token_hex(16), 'member': secrets.token_hex(16)}
    if user:
        for p in [state, state / 'connectors', key]: shutil.chown(p, user, user)
    run = (['setpriv', f'--reuid={user}', f'--regid={user}', '--init-groups'] if user else []) + \
          [node, '--input-type=module', '-e', ACCOUNTS_JS, f'{sub}/store.mjs', f'{state}/accounts.json', *([feishu_app] if feishu_app else [])]
    out = subprocess.run(run, check=True, capture_output=True, text=True, env={'PATH': '/usr/bin:/bin', 'P_ADMIN': passwords['admin'], 'P_MEMBER': passwords['member']}, cwd=sub).stdout
    return key, passwords, json.loads(out.strip().splitlines()[-1])


def wait_up(port, timeout=60):
    end = time.monotonic() + timeout
    while time.monotonic() < end:
        if login_status(port) == 200: return True
        time.sleep(1)
    return False


def local_trial():
    sub, node = Path(sys.argv[2]).resolve(), sys.argv[3]
    with tempfile.TemporaryDirectory(prefix='r52-trial-') as tmp:
        state = Path(tmp).resolve() / 'state'; key, passwords, _ = make_state(state, node, sub)    # resolved: the gateway refuses a state path behind a link
        s = socket.socket(); s.bind(('127.0.0.1', 0)); port = s.getsockname()[1]; s.close()
        log = open(Path(tmp, 'gateway.log'), 'w+')
        env = {'PATH': os.environ.get('PATH', '/usr/bin:/bin'), 'HOME': tmp, **stage_env(state, key, port)}
        p = subprocess.Popen([node, 'gateway.mjs'], cwd=sub, env=env, stdout=log, stderr=log, preexec_fn=lambda: os.umask(0o077))
        try:
            up = wait_up(port); time.sleep(2); log.seek(0); text = log.read()
            steps, notes = probe(port, sub, passwords, text) if up else ({'up': False}, {'log': [clean(l) for l in text.splitlines()[-8:]]})
            if up:
                st, h, _ = request(port, 'POST', '/login', form={'username': 'probemember', 'password': passwords['member']})
                counts = feedback_no_cap(port, h.get('set-cookie', '').split(';')[0]) if st == 303 else {}
                steps['feedback-no-daily-cap'] = counts == {'201': FEEDBACK_POSTS}; notes['feedback'] = counts
        finally:
            p.send_signal(signal.SIGTERM)
            try: p.wait(10)
            except subprocess.TimeoutExpired: p.kill()
    print(json.dumps({'steps': steps, 'notes': notes}, ensure_ascii=False))
    sys.exit(0 if all(steps.values()) else 1)


def problems_live():
    """Preconditions shared by check and activate: the unit runs r51 with r51's drop-in last, and problems_release() holds none."""
    P = []
    pid = show('MainPID')
    if show('ActiveState') != 'active' or cwd(pid) != LIVE_SUB: P.append(f'{UNIT} is not active on r51 (pid {pid}, cwd {cwd(pid)})')
    names = dropins()
    if OURS.name in names or OURS.exists(): P.append(f'{OURS.name} already exists')
    elif not names or names[-1] != PREV_DROPIN: P.append(f'the last drop-in is {names[-1] if names else None}, not r51\'s')
    if show('WorkingDirectory') != LIVE_SUB or exec_argv()[-1:] != [f'{LIVE_SUB}/gateway.mjs']: P.append('WorkingDirectory or ExecStart is not r51\'s')
    return P + problems_release()


def problems_release():
    """Preconditions of stage and activate that do not depend on the release the unit runs: r52b is built from COMMIT, models-1201
    exists, the ledger's mode file is valid, and the 剧壳 import folder is owned as the gateway expects."""
    P = []
    mode_file = CREDIT / 'mode.json'
    try: current = json.loads(mode_file.read_text())
    except (OSError, ValueError): current = None
    if current not in ({'mode': 'record'}, {'mode': 'enforce'}, {'mode': 'off'}): P.append(f'{mode_file} is missing or not a valid mode; look before releasing')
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
                      'lastDropin': (dropins() or [None])[-1], 'ledgerMode': (CREDIT / 'mode.json').read_text().strip() if (CREDIT / 'mode.json').exists() else None,
                      'ledgerVersion': ledger_state()[0], 'ledgerMarks': ledger_marks(), 'videoVersion': video_state()[0], 'asrDailyCaps': asr_caps(),
                      'registrationWorker': show('ActiveState', WORKER_UNIT), 'r52b': NEW, 'r52bBuilt': Path(NEW, 'SOURCE_COMMIT').is_file(),
                      'staging': show('ActiveState', SUNIT), 'stagingWorker': show('ActiveState', WUNIT), 'consoleStaging': show('ActiveState', CUNIT),
                      'stageRecord': json.loads(STAGE_RECORD.read_text()).get('steps') if STAGE_RECORD.exists() else None, 'problems': P}, ensure_ascii=False))


def make_console(ids):
    """COMMIT's console under CS, with folders owned like /var/lib/muse-console: state for the console alone, access and quota
    written by the console and read by the gateway's group, export written by the gateway user and read by the console's group."""
    import tarfile
    CS.mkdir(mode=0o755)
    for name, owner, group, mode in (('app', 'root', 'root', 0o755), ('config', 'root', 'muse-console', 0o750), ('state', 'muse-console', 'muse-console', 0o700),
                                     ('access', 'muse-console', 'muse-gateway', 0o2750), ('quota', 'muse-console', 'muse-gateway', 0o2750),
                                     ('export', 'muse-gateway', 'muse-console', 0o2750), ('import', 'root', 'root', 0o755)):
        p = CS / name; p.mkdir(); shutil.chown(p, owner, group); p.chmod(mode)
    prefix = 'services/muse-console/'
    with tarfile.open(CONSOLE_TAR) as t:
        if t.pax_headers.get('comment') != COMMIT: sys.exit('STOP: the console archive is not git archive of ' + COMMIT[:10])
        for m in t.getmembers():
            parts = m.name.split('/')
            if m.isdir() and (m.name + '/').startswith(('services/', prefix)): continue
            if m.name.startswith('/') or '..' in parts or not m.isfile() or not m.name.startswith(prefix):
                sys.exit('STOP: unexpected console archive member ' + m.name[:120])
            target = CS / 'app' / m.name[len(prefix):]
            target.parent.mkdir(parents=True, exist_ok=True); target.write_bytes(t.extractfile(m).read()); target.chmod(0o644)
    for folder, _, _ in os.walk(CS / 'app'): os.chmod(folder, 0o755)
    for name, text in (('roles.json', json.dumps({'owner': ids['admin'], 'admins': []})), ('services.json', '[]'),
                       ('prices.json', (CS / 'app' / 'deploy' / 'prices.example.json').read_text())):
        p = CS / 'config' / name; p.write_text(text if text.endswith('\n') else text + '\n'); p.chmod(0o640); shutil.chown(p, 'root', 'muse-console')


def export_once():
    """Copy the staging gateway's usage metadata into the staging console's export database, as the live timer does. Returns (exit code, last line)."""
    r = subprocess.run(['setpriv', '--reuid=muse-gateway', '--regid=muse-gateway', '--init-groups', CONSOLE_NODE, f'{CS}/app/export.mjs',
                        '--source', f'{S}/model-usage/requests.sqlite', '--target', f'{CS}/export/export.sqlite',
                        '--gen-source', f'{S}/generations/generations.sqlite', '--calls-source', f'{S}/connectors/calls.sqlite',
                        '--spend-source', f'{S}/connectors/drama_spend.sqlite', '--jubian-source', f'{S}/connectors/jubian.sqlite'],
                       capture_output=True, text=True, env={'PATH': '/usr/bin:/bin'}, cwd=f'{CS}/app', timeout=120)
    lines = (r.stdout + r.stderr).strip().splitlines()
    return r.returncode, clean(lines[-1]) if lines else ''


def console_up(timeout=60):
    end = time.monotonic() + timeout
    while time.monotonic() < end:
        if request(CPORT, 'GET', CONSOLE + '/healthz', timeout=3)[0] == 200: return True
        time.sleep(1)
    return False


def stage():
    if active(SUNIT) or active(CUNIT) or active(WUNIT) or S.exists() or CS.exists(): sys.exit('STOP: staging is already set up; run stage-stop first')
    P = problems_release()
    live = {'pid': show('MainPID'), 'cwd': cwd(show('MainPID'))}
    if show('ActiveState') != 'active' or live['cwd'] not in (LIVE_SUB, NEW_SUB): P.append(f'{UNIT} is not active on r51 or r52b (pid {live["pid"]}, cwd {live["cwd"]})')
    if not CONSOLE_TAR.is_file(): P.append(f'{CONSOLE_TAR} is missing')
    if P: sys.exit('STOP: ' + '; '.join(P))
    if not WORKER_CONFIG.is_file(): sys.exit(f'STOP: {WORKER_CONFIG} is missing')
    STAGE_RECORD.unlink(missing_ok=True)
    key, passwords, ids = make_state(S, NODE, NEW_SUB, user='muse-gateway', feishu_app=json.loads(WORKER_CONFIG.read_text())['activity']['appId'])
    ledger = S / 'credit'; ledger.mkdir(mode=0o700); shutil.chown(ledger, 'muse-gateway', 'muse-gateway')
    m = ledger / 'mode.json'; m.write_text(json.dumps({'mode': START_MODE}) + '\n'); m.chmod(0o600); shutil.chown(m, 'muse-gateway', 'muse-gateway')
    both = ['text', 'image']
    native = {'version': 2, 'revision': 0, 'metadataRevision': 0, 'credentials': {'SYNTHETIC': 'synthetic-staging-key-not-real'},
              'providers': {'jubian': {'api': 'openai-completions', 'baseURL': 'https://gw.jubianai.net/v1', 'apiKeyEnv': 'SYNTHETIC',
                                       'models': [{'id': i, 'input': both} for i in JUBIAN + RETIRED + ['gpt-5.2']]},
                            'volcengine-ark': {'api': 'openai-completions', 'baseURL': 'https://gw.jubianai.net/v1', 'apiKeyEnv': 'SYNTHETIC',
                                               'models': [{'id': 'glm-5.3-flash-260828', 'input': both,
                                                           'reasoningEfforts': {'low': 'low', 'high': 'high', 'max': 'max'},
                                                           'defaultReasoningEffort': 'max'}]}}}
    for name, text in (('model.json.native', json.dumps(native)), ('model.secret', secrets.token_hex(16))):
        p = S / name; p.write_text(text); p.chmod(0o600); shutil.chown(p, 'muse-gateway', 'muse-gateway')
    make_console(ids)
    OPS.mkdir(mode=0o700, exist_ok=True)
    secret = OPS / 'staging-passwords.json'; secret.write_text(json.dumps({**passwords, 'ids': ids})); secret.chmod(0o600)
    STAGE_LIVE.write_text(json.dumps(live) + '\n')
    props = ['User=muse-gateway', 'Group=muse-gateway', f'WorkingDirectory={NEW_SUB}', 'ProtectSystem=strict', f'ReadWritePaths={S}',
             'ProtectHome=yes', 'PrivateTmp=yes', 'NoNewPrivileges=yes', 'MemoryMax=2G', 'UMask=0077']
    env = [f'--setenv={k}={v}' for k, v in {**stage_env(S, key, SPORT), 'MUSE_MODEL_CONFIG': f'{S}/model.json',
                                           'MUSE_MODEL_SECRET': f'{S}/model.secret', 'MUSE_MODEL_PORT': str(MPORT),
                                           'MUSE_CREDIT_OPENING_BEFORE': opening_cutoff(), 'MUSE_MONEY_TREE_FILE': f'{CS}/access/money-tree.json',
                                           'MUSE_QUOTA_BLOCKED_FILE': f'{CS}/quota/blocked.json', 'MUSE_GEN_VIEWERS_FILE': f'{CS}/access/viewers.json'}.items()]
    subprocess.run(['systemd-run', '--quiet', '--unit', SUNIT, '--collect', *[f'-p{p}' for p in props], *env, NODE, f'{NEW_SUB}/gateway.mjs'], check=True)
    if not wait_up(SPORT):
        sys.exit('staging did not answer GET /login within 60 s; see journalctl -u ' + SUNIT)
    print('staging gateway started on 127.0.0.1:%d (model relay %d)' % (SPORT, MPORT), flush=True)
    print('export: exit %d %s' % export_once(), flush=True)
    start_worker()
    print('staging registration-credit worker started (%s)' % WUNIT, flush=True)
    start_console()


def start_worker():
    """registration-drill.mjs (beside this file): the live registration-credit worker's scan, from its release, against the
    staging gateway's account file and ledger once a second, run like the live unit (gateway user, no network, writes only
    under S). The live worker finds its gateway's files through the gateway's environment, which must also name a Feishu login
    file; the staging gateway has none, so the drill names the staging files and checks store.mjs against the worker's trusted
    digests itself. The staging Feishu sign-up qualifies, so every scan calls the ledger's transfer (one grant, then repeats)."""
    m = re.search(r'(/opt/muse/platform/releases/[^ ;]+/registration-credit-worker\.mjs)', show('ExecStart', WORKER_UNIT))
    if not m: sys.exit(f"STOP: {WORKER_UNIT}'s worker script is missing")
    folder = S / 'registration-credit'; folder.mkdir(mode=0o700); shutil.chown(folder, 'muse-gateway', 'muse-gateway')
    config = {**json.loads(WORKER_CONFIG.read_text()), 'gatewayUnit': SUNIT, 'statusFile': str(folder / 'status.json'), 'reconcileMs': 1000}
    conf = folder / 'config.json'; conf.write_text(json.dumps(config)); conf.chmod(0o600); shutil.chown(conf, 'muse-gateway', 'muse-gateway')
    script = folder / 'registration-drill.mjs'; shutil.copyfile(Path(__file__).with_name('registration-drill.mjs'), script)
    script.chmod(0o600); shutil.chown(script, 'muse-gateway', 'muse-gateway')
    props = ['User=muse-gateway', 'Group=muse-gateway', 'ProtectSystem=strict', f'ReadWritePaths={S}', 'ProtectHome=yes', 'PrivateTmp=yes',
             'NoNewPrivileges=yes', 'RestrictAddressFamilies=AF_UNIX', 'MemoryMax=256M', 'UMask=0077']
    subprocess.run(['systemd-run', '--quiet', '--unit', WUNIT, '--collect', *[f'-p{p}' for p in props], NODE, '--no-warnings', str(script),
                    m.group(1), str(conf), NEW_SUB, f'{S}/accounts.json', f'{S}/credit/credit.sqlite', show('MainPID', SUNIT)], check=True)


def worker_scans():
    """The staging worker's scans of the staging gateway since it started, and its other journal lines that report a problem."""
    if not active(WUNIT): return [], ['the staging worker is not running']
    pid, scans, problems = show('MainPID', SUNIT), [], []
    for line in journal(WUNIT, show('ActiveEnterTimestamp', WUNIT)).splitlines():
        m = re.match(r'\[registration-credit\] (\{.*\})$', line)
        if m:
            try: scan = json.loads(m.group(1))
            except ValueError: problems.append(clean(line, 160)); continue
            if str(scan.get('gatewayPid')) == pid: scans.append(scan)
        elif re.search(r'error|fail|reject|refus|untrusted|throw', line, re.I): problems.append(clean(line, 160))
    return scans, problems


def lock_drill(seconds=20, release='r52b'):
    """lock-drill.mjs (beside this file) with r52b's credit-store.mjs, or r51's for comparison, on a VACUUM INTO copy of the live
    ledger in a private folder under /var/tmp, labelled 2 for r52b when the live ledger is r51's 1 with r52's tables; the copy is
    deleted afterwards. r52b's re-stamp labels each account from its newest charge before R52_UNDONE, as r52 left it, so it
    rewrites what r51 labelled since. Returns the drill's JSON line with the release, or {'error': ...}."""
    from datetime import datetime
    if release not in ('r52b', 'r51'): return {'error': 'release is r52b or r51'}
    if release == 'r51' and ledger_state()[0] != 1: return {'error': 'r51 opens only a ledger labelled 1'}
    store, cut = f'{NEW_SUB if release == "r52b" else LIVE_SUB}/credit-store.mjs', int(datetime.fromisoformat(R52_UNDONE).timestamp() * 1000)
    folder = Path(tempfile.mkdtemp(prefix='r52b-lock-drill-', dir='/var/tmp'))
    as_gateway = ['setpriv', '--reuid=muse-gateway', '--regid=muse-gateway', '--init-groups']
    try:
        shutil.chown(folder, 'muse-gateway', 'muse-gateway'); folder.chmod(0o700)
        script = folder / 'lock-drill.mjs'; shutil.copyfile(Path(__file__).with_name('lock-drill.mjs'), script); shutil.chown(script, 'muse-gateway', 'muse-gateway')
        copy = folder / 'credit.sqlite'
        if ledger_sql(f"VACUUM INTO '{copy}';", timeout=900) is None: return {'error': 'the ledger copy failed'}
        if release == 'r52b' and ledger_state() == (1, True):
            subprocess.run([*as_gateway, 'sqlite3', str(copy), 'PRAGMA user_version=2;'], check=True, capture_output=True, timeout=60)
        r = subprocess.run([*as_gateway, NODE, '--no-warnings', str(script), store, str(copy), str(seconds), 'lock', str(cut)],
                           capture_output=True, text=True, timeout=seconds + 600)
        try: return {'release': release, **json.loads(r.stdout.strip().splitlines()[-1])}
        except (ValueError, IndexError): return {'error': clean(r.stderr or r.stdout or 'no output', 200)}
    finally: shutil.rmtree(folder, ignore_errors=True)


def start_console():
    """Run the staging console from CS/app on CPORT, reaching only the staging gateway."""
    cprops = ['User=muse-console', 'Group=muse-console', f'WorkingDirectory={CS}/app', 'ProtectSystem=strict',
              f'ReadWritePaths={CS}/state {CS}/access {CS}/quota', 'ProtectHome=yes', 'PrivateTmp=yes', 'NoNewPrivileges=yes', 'MemoryMax=1G', 'UMask=0027']
    cenv = {'MUSE_CONSOLE_PORT': str(CPORT), 'MUSE_CONSOLE_GATEWAY_ORIGIN': f'http://127.0.0.1:{SPORT}', 'MUSE_CONSOLE_PUBLIC_ORIGIN': f'http://127.0.0.1:{CPORT}',
            'MUSE_CONSOLE_STATE_DB': f'{CS}/state/state.sqlite', 'MUSE_CONSOLE_ROLES_FILE': f'{CS}/config/roles.json',
            'MUSE_CONSOLE_ORGANIZATION_FILE': f'{CS}/state/organization.json', 'MUSE_CONSOLE_EXPORT_DB': f'{CS}/export/export.sqlite',
            'MUSE_CONSOLE_PRICES_FILE': f'{CS}/config/prices.json', 'MUSE_CONSOLE_SERVICES_FILE': f'{CS}/config/services.json',
            'MUSE_CONSOLE_STOP_LIST_FILE': f'{CS}/quota/blocked.json', 'MUSE_CONSOLE_VIEWERS_FILE': f'{CS}/access/viewers.json',
            'MUSE_CONSOLE_MONEY_TREE_FILE': f'{CS}/access/money-tree.json', 'MUSE_CONSOLE_SHELL_IMPORT_ROOT': f'{CS}/import',
            'MUSE_CONSOLE_QUOTA_ENFORCED': 'false', 'MUSE_CONSOLE_CONNECTORS': 'false'}
    subprocess.run(['systemd-run', '--quiet', '--unit', CUNIT, '--collect', *[f'-p{p}' for p in cprops], *[f'--setenv={k}={v}' for k, v in cenv.items()],
                    CONSOLE_NODE, f'{CS}/app/server.mjs'], check=True)
    if not console_up():
        sys.exit('the staging console did not answer GET /console/healthz within 60 s; see journalctl -u ' + CUNIT)
    print('staging console started on 127.0.0.1:%d, reaching only the staging gateway' % CPORT)


def console_refresh():
    """Replace the staging console's app with git archive of <commit>, keeping its state, and restart it on CPORT.
    usage: r52.py console-refresh <commit> <tar>"""
    import re, tarfile
    if len(sys.argv) < 4: sys.exit('usage: r52.py console-refresh <commit> <tar>')
    commit, archive = sys.argv[2], Path(sys.argv[3])
    if not re.fullmatch('[0-9a-f]{40}', commit): sys.exit('STOP: the commit must be 40 lowercase hex characters')
    if not active(CUNIT) or not CS.exists(): sys.exit('STOP: the staging console is not running; run stage first')
    if not archive.is_file(): sys.exit(f'STOP: {archive} is missing')
    subprocess.run(['systemctl', 'stop', CUNIT], check=True)
    app = CS / 'app'
    shutil.rmtree(app)
    app.mkdir(mode=0o755)
    prefix = 'services/muse-console/'
    with tarfile.open(archive) as t:
        if t.pax_headers.get('comment') != commit: sys.exit('STOP: the console archive is not git archive of ' + commit[:10])
        for m in t.getmembers():
            parts = m.name.split('/')
            if m.isdir() and (m.name + '/').startswith(('services/', prefix)): continue
            if m.name.startswith('/') or '..' in parts or not m.isfile() or not m.name.startswith(prefix):
                sys.exit('STOP: unexpected console archive member ' + m.name[:120])
            target = app / m.name[len(prefix):]
            target.parent.mkdir(parents=True, exist_ok=True)
            target.write_bytes(t.extractfile(m).read()); target.chmod(0o644)
    for folder, _, _ in os.walk(app): os.chmod(folder, 0o755)
    print('export: exit %d %s' % export_once(), flush=True)
    start_console()
    print('staging console refreshed from ' + commit[:10])


def failed_stage_checks(steps):
    return [name for name in dict.fromkeys((*STAGE_CHECKS, *steps)) if steps.get(name) is not True]


def call(port, method, path, *, cookie=None, body=None, timeout=20):
    """One JSON call to a staging service; returns (status, parsed body or None, raw text)."""
    c = http.client.HTTPConnection('127.0.0.1', port, timeout=timeout)
    headers = {'Host': HOST}
    if cookie: headers['Cookie'] = cookie
    data = None
    if body is not None:
        data = json.dumps(body).encode(); headers.update({'Origin': f'http://127.0.0.1:{port}', 'Content-Type': 'application/json'})
    try:
        c.request(method, path, body=data, headers=headers); r = c.getresponse(); raw = r.read()
        try: parsed = json.loads(raw) if raw[:1] in (b'{', b'[') else None
        except ValueError: parsed = None
        return r.status, parsed, raw.decode('utf-8', 'replace')
    except (OSError, http.client.HTTPException): return None, None, ''
    finally: c.close()


def stage_check():
    if not active(SUNIT): sys.exit('STOP: staging is not running; run stage first')
    STAGE_RECORD.unlink(missing_ok=True)
    saved = json.loads((OPS / 'staging-passwords.json').read_text()); passwords, ids = saved, saved['ids']
    since = show('ActiveEnterTimestamp', SUNIT)
    steps, notes = probe(SPORT, NEW_SUB, passwords, journal(SUNIT, since), expected_accounts=len(ids))
    live = json.loads(STAGE_LIVE.read_text())
    steps['live-untouched'] = {'pid': show('MainPID'), 'cwd': cwd(show('MainPID'))} == live
    cookies = {}
    for who in ('admin', 'member'):
        st, h, _ = request(SPORT, 'POST', '/login', form={'username': 'probe' + who, 'password': passwords[who]})
        cookies[who] = h.get('set-cookie', '').split(';')[0] if st == 303 else ''
    cookie = cookies['member']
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
    ids_seen = [m.get('id') for m in models]
    notes['catalog'] = [(m.get('id'), (m.get('unavailable') or {}).get('reason'), (m.get('description') or '')[:24]) for m in models]
    steps['catalog-six-in-order'] = ids_seen[:6] == JUBIAN and 'gpt-5.2' not in ids_seen
    glm = next((m for m in models if m.get('id') == 'glm-5.3-flash-260828'), {})
    steps['glm-offered'] = bool(glm) and glm.get('description') == GLM_ROLE and not glm.get('unavailable')
    steps['retired-listed-unavailable'] = ids_seen[6:12] == RETIRED and all((m.get('unavailable') or {}).get('reason') == 'retired' for m in models[6:12])
    steps['six-offered'] = all(not m.get('unavailable') and m.get('description') for m in models[:6])
    steps['credit-ready'] = f'[muse-credit] ready; mode {START_MODE}' in journal(SUNIT, since)
    st, me, _ = call(SPORT, 'GET', '/api/muse/credit/me', cookie=cookie) if cookie else (None, None, '')
    steps['credit-me'] = st == 200 and isinstance(me, dict) and isinstance(me.get('left_fen'), (int, float))
    notes['creditMe'] = {k: me.get(k) for k in ('left_fen', 'total_fen', 'used_fen', 'mode') if k in me} if isinstance(me, dict) else st
    counts = feedback_no_cap(SPORT, cookie) if cookie else {}
    steps['feedback-no-daily-cap'] = counts == {'201': FEEDBACK_POSTS}; notes['feedback'] = counts
    st, vp, _ = call(SPORT, 'GET', '/api/muse/video-projects/projects', cookie=cookie) if cookie else (None, None, '')
    steps['video-projects-listed'] = st == 200 and vp == {'projects': []}; notes['videoProjects'] = st
    # A member with nothing allocated submits a video in enforce mode: the ledger refuses it (402) before any job or upstream call.
    st, gv, _ = call(SPORT, 'POST', '/api/muse/gen/video', cookie=cookie, body={'request_id': secrets.token_hex(16), 'carded': True,
        'model': 'doubao-seedance-2-0-fast-260128', 'prompt': '测试', 'duration_sec': 5, 'resolution': '480p'}) if cookie else (None, None, '')
    notes['videoSubmitWithoutCredit'] = {'status': st, **{k: gv.get(k) for k in ('error_code', 'code', 'quota_kind') if isinstance(gv, dict) and k in gv}}
    # The probe administrator grants the member GRANT_FEN from the company wallet; the member's own answer and the administrator's
    # wallet list must then report the same money.
    st, grant, raw = call(SPORT, 'POST', '/api/muse/credit/transfer', cookie=cookies['admin'], body={'request_id': secrets.token_hex(16), 'from': 'company',
        'to': 'p:' + ids['member'], 'fen': GRANT_FEN, 'reason': 'staging probe'}) if cookies['admin'] else (None, None, '')
    steps['grant-to-member'] = st == 201; notes['grant'] = st if st == 201 else {'status': st, 'answer': clean(raw, 160)}
    _, me, _ = call(SPORT, 'GET', '/api/muse/credit/me', cookie=cookie) if cookie else (None, None, '')
    _, wallets, _ = call(SPORT, 'GET', '/api/muse/credit/wallets', cookie=cookies['admin']) if cookies['admin'] else (None, None, '')
    items = wallets if isinstance(wallets, list) else (wallets or {}).get('items') if isinstance(wallets, dict) else None
    row = next((w for w in items or [] if isinstance(w, dict) and w.get('id') == 'p:' + ids['member']), None)
    left_me = me.get('left_fen') if isinstance(me, dict) else None
    notes['oneNumber'] = {'me': left_me, 'walletsRow': row.get('left_fen') if isinstance(row, dict) else None}
    # Both reads must report the same money, which includes this transfer; repeated stage-checks add another grant each run.
    steps['one-number'] = isinstance(left_me, (int, float)) and isinstance(row, dict) and row.get('left_fen') == left_me and left_me >= GRANT_FEN
    # The console: up, and which pages answer whom; where the member's ¥100.00 shows is recorded, not required.
    steps['console-up'] = active(CUNIT) and request(CPORT, 'GET', CONSOLE + '/healthz', timeout=5)[0] == 200
    drill = lock_drill()
    holder = drill.get('holder') or {}
    steps['lock-drill'] = drill.get('failures') == 0 and drill.get('ops', 0) >= 1000 and holder.get('locks', 0) >= 20 \
        and holder.get('scans', 0) >= 20 and not holder.get('errors')
    notes['lockDrill'] = drill
    # The live worker's scan ran against the staging gateway every second while the checks above wrote to its ledger: it granted
    # the staging Feishu sign-up once and found that grant on every later scan. It may have started seconds before this check.
    end = time.monotonic() + 30
    while True:
        scans, problems = worker_scans()
        if len(scans) >= 10 or problems or time.monotonic() > end: break
        time.sleep(2)
    steps['registration-worker'] = len(scans) >= 10 and not problems and sum(s.get('newlyGranted', 0) for s in scans) == 1 \
        and all(s.get('eligible') == 1 and s.get('newlyGranted', 0) + s.get('alreadyGranted', 0) == 1 for s in scans)
    notes['registrationWorker'] = {'scans': len(scans), 'problems': problems[:3], 'granted': sum(s.get('newlyGranted', 0) for s in scans),
                                   'last': {k: scans[-1].get(k) for k in ('eligible', 'newlyGranted', 'alreadyGranted')} if scans else None}
    notes['export'] = export_once()
    amount = '¥%s' % format(GRANT_FEN / 100, ',.2f')
    pages = {}
    for label, who, path in (('signed-out quota', None, '/quota'), ('owner quota', 'admin', '/quota'), ('owner usage', 'admin', '/usage'),
                             ('owner accounts', 'admin', '/admin'), ('owner feedback', 'admin', '/feedback'), ('owner tasks', 'admin', '/tasks'),
                             ('owner graph', 'admin', '/graph'), ('owner scripts', 'admin', '/scripts'), ('member usage', 'member', '/usage/person'),
                             ('member quota', 'member', '/quota'), ('member accounts', 'member', '/admin')):
        st, h, body = request(CPORT, 'GET', CONSOLE + path, cookie=cookies.get(who) if who else None)
        text = body.decode('utf-8', 'replace')
        pages[label] = {'status': st, 'location': h.get('location'), 'showsGrant': amount in text} if st else {'status': None}
    notes['consolePages'] = pages
    st, h, body = request(SPORT, 'GET', '/account', cookie=cookie)
    notes['gatewayAccountPage'] = {'status': st, 'showsGrant': amount in body.decode('utf-8', 'replace')}
    clog = journal(CUNIT, show('ActiveEnterTimestamp', CUNIT))
    notes['consoleErrors'] = [clean(l) for l in clog.splitlines() if re.search(r'"level":"error"|uncaught|unhandled|TypeError|ReferenceError', l)][:6]
    rec = {'at': time.strftime('%Y-%m-%d %H:%M:%S'), 'commit': COMMIT, 'steps': steps, 'notes': notes}
    STAGE_RECORD.write_text(json.dumps(rec, ensure_ascii=False) + '\n')
    print(json.dumps(rec, ensure_ascii=False))
    failed = failed_stage_checks(steps)
    if failed:
        sys.exit('stage-check failed: ' + ', '.join(failed))
    print('stage-check: all passed')


def stage_stop():
    for unit in (CUNIT, WUNIT, SUNIT):
        if active(unit): subprocess.run(['systemctl', 'stop', unit], check=True)
    for folder in (CS, S):
        if folder.exists(): shutil.rmtree(folder)
    (OPS / 'staging-passwords.json').unlink(missing_ok=True); STAGE_LIVE.unlink(missing_ok=True)
    print(f'staging stopped; {S} and {CS} removed')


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


def opening_cutoff():
    """The opening grant's cutoff: this minute, ISO UTC (accounts created before it get the one-time grant)."""
    return time.strftime('%Y-%m-%dT%H:%M:00.000Z', time.gmtime())


def dropin():
    return '\n'.join([f'# r52b (commit {COMMIT[:10]}, 主脑 2026-12-03/04, switched on the owner\'s own words): r51 plus the ledger fixes since a7e7e660b5,',
                      '# per-job video clip holds, the video project routes on the account server, no company CLI route, LibTV submissions refused',
                      '# at the Studio proxy, and ledger writes that wait for the registration-credit worker. Written by r52.py activate. Every',
                      "# earlier drop-in stays (r49's ledger settings, r47's models and chain). Return to r51 with r52.py undo, which labels the",
                      '# ledger 1 and the video project file 2 first: removing only this file leaves r51 unable to open either. The ledger\'s quick',
                      '# undo is r52.py mode record|off (no restart).',
                      '[Service]', f'WorkingDirectory={NEW_SUB}', 'ExecStart=', f'ExecStart={NODE} {NEW_SUB}/gateway.mjs']) + '\n'


def start_summary(text):
    lines = text.splitlines()
    pick = lambda prefix: next((clean(l) for l in reversed(lines) if l.startswith(prefix)), None)
    return {'gen': pick('[muse-gen] ready'), 'connectors': next((clean(l) for l in lines if l.startswith('[muse-connectors] ready')), None), 'registration': pick('[muse-accounts] self-registration'), 'chain': pick('[muse-accounts] model chain'), 'credit': pick('[muse-credit] ready'), 'jubianSync': pick('[jubian-sync] on'), 'consolePages': pick('[muse-accounts] /admin'),
            'jubianLines': sum(l.startswith('[jubian-sync]') for l in lines),
            'errorLines': sum(bool(re.search(r'error|uncaught|unhandled', l, re.I)) for l in lines)}


def asr_file():
    files = sorted(ASR_DIR.glob('asr-*.json'))
    return files[0] if len(files) == 1 else None


def asr_caps():
    """The ASR configuration's per-account daily limits as [jobs, seconds], or None; no other field is read out."""
    f = asr_file()
    try: c = json.loads(f.read_text()) if f else None
    except (OSError, ValueError): c = None
    return [c.get('maxDailyJobs'), c.get('maxDailySeconds')] if isinstance(c, dict) else None


def set_asr_caps(jobs, seconds):
    """Rewrite the ASR configuration's two per-account daily limits (UTC day) in place, every other byte unchanged, after r52b's
    and r51's resolveAsrConfig both accept the result (a refused file stops the gateway at its next start): a private temporary
    file in the same folder with the old owner and mode, renamed over the old one. The gateway reads the file only when it starts.
    Returns the previous [jobs, seconds]; exits before any change when a check fails."""
    if not all(isinstance(v, int) and 0 < v <= ASR_UNLIMITED for v in (jobs, seconds)): sys.exit('STOP: ASR limits are positive whole numbers')
    f = asr_file()
    if not f: sys.exit(f'STOP: {ASR_DIR} does not hold exactly one asr-*.json; nothing changed')
    text = f.read_text(); before, new = json.loads(text), text
    for key, value in (('maxDailyJobs', jobs), ('maxDailySeconds', seconds)):
        pattern = re.compile(r'("%s"\s*:\s*)(\d+)' % key)
        if len(pattern.findall(new)) != 1: sys.exit(f'STOP: {key} does not appear exactly once in the ASR configuration; nothing changed')
        new = pattern.sub(lambda m: m.group(1) + str(value), new)
    after, keys = json.loads(new), ('maxDailyJobs', 'maxDailySeconds')
    if [after.get(k) for k in keys] != [jobs, seconds] or {k: v for k, v in after.items() if k not in keys} != {k: v for k, v in before.items() if k not in keys}:
        sys.exit('STOP: the rewritten ASR configuration differs in more than the two limits; nothing changed')
    js = ("let t='';process.stdin.setEncoding('utf8');for await(const c of process.stdin)t+=c;"
          "const {resolveAsrConfig}=await import(process.argv[1]);resolveAsrConfig(JSON.parse(t));console.log('accepted');")
    for sub in (NEW_SUB, LIVE_SUB):
        r = subprocess.run([NODE, '--no-warnings', '--input-type=module', '-e', js, f'{sub}/asr-service.mjs'], input=new, capture_output=True, text=True,
                           timeout=60, cwd=sub, env={'PATH': '/usr/bin:/bin'})
        if r.stdout.strip() != 'accepted': sys.exit(f'STOP: {sub}/asr-service.mjs refused the rewritten ASR configuration; nothing changed')
    st, tmp = f.stat(), f.with_name(f'.{f.name}.{secrets.token_hex(6)}.tmp')
    try:
        fd = os.open(tmp, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
        os.fchown(fd, st.st_uid, st.st_gid); os.fchmod(fd, st.st_mode & 0o7777)
        with os.fdopen(fd, 'w') as h: h.write(new); h.flush(); os.fsync(h.fileno())
        os.replace(tmp, f)
    finally: tmp.unlink(missing_ok=True)
    return [before.get('maxDailyJobs'), before.get('maxDailySeconds')]


def restore_asr_caps(previous):
    """activate's way back: put the previous limits back, or print that they stayed."""
    if previous is None: return
    try: set_asr_caps(*previous)
    except SystemExit as e: print(f'WARNING: the ASR daily limits stay {asr_caps()} ({e}); `r52.py asr-cap {previous[0]} {previous[1]}` puts them back', flush=True)


def asr_cap():
    """`asr-cap`: print the limits; `asr-cap <jobs> <seconds>` or `asr-cap off`: rewrite them (effective at the next gateway start)."""
    args = sys.argv[2:]
    if args:
        if args == ['off']: jobs, seconds = ASR_UNLIMITED, ASR_UNLIMITED
        elif len(args) == 2 and all(a.isdigit() for a in args): jobs, seconds = int(args[0]), int(args[1])
        else: sys.exit('usage: r52.py asr-cap [<jobs> <seconds> | off]')
        before = set_asr_caps(jobs, seconds)
        print(json.dumps({'asrDailyCaps': {'before': before, 'after': asr_caps()}, 'effective': 'at the next gateway start'}))
    else: print(json.dumps({'asrDailyCaps': asr_caps(), 'unlimited': ASR_UNLIMITED}))


def asr_cap_arg():
    """activate's optional --asr-cap <jobs>,<seconds>, or None."""
    for a in sys.argv[2:]:
        m = re.fullmatch(r'--asr-cap=?(\d+),(\d+)', a)
        if m: return int(m.group(1)), int(m.group(2))
        if a.startswith('--asr-cap'): sys.exit('usage: r52.py activate [--asr-cap=<jobs>,<seconds>]')
    return None


def back_to_r51_labels():
    """Label the video project file 2 and the ledger 1 for r51. Returns whether the ledger reads as 1, without which r51 does not
    start; a video project file left at 3 only keeps r51's video project routes at 503, which is printed."""
    v = video_label(2)
    if v != 2: print(f'WARNING: the video project file reads as user_version {v}; r51 answers its routes 503', flush=True)
    return ledger_label(1) == 1


def activate():
    cap = asr_cap_arg()
    P = problems_live()
    if active(SUNIT) or active(CUNIT) or active(WUNIT) or S.exists() or CS.exists(): P.append('staging is still set up; run stage-stop first')
    try:
        rec = json.loads(STAGE_RECORD.read_text())
    except (OSError, ValueError):
        P.append('no readable stage-check record; run stage and stage-check first')
    else:
        steps = rec.get('steps') if isinstance(rec, dict) and rec.get('commit') == COMMIT else None
        if not isinstance(steps, dict) or failed_stage_checks(steps):
            P.append('the stage-check record is for another commit or does not confirm every check passed')
    version, tables = ledger_state()
    if version not in (1, 2) or (version == 2 and not tables): P.append(f'{LEDGER} does not read as user_version 1 or 2 (version {version})')
    vversion, _ = video_state()
    if vversion not in (2, 3): P.append(f'{VIDEO} does not read as user_version 2 or 3 (version {vversion})')
    if cap and asr_caps() is None: P.append(f'{ASR_DIR} does not hold exactly one readable asr-*.json')
    if P: sys.exit('STOP: ' + '; '.join(P))
    print('ledger mode (unchanged): ' + (CREDIT / 'mode.json').read_text().strip(), flush=True)
    print('copying the ledger before the switch ...', flush=True)
    backup = backup_ledger()
    print('ledger copy: ' + json.dumps(backup), flush=True)
    asr = None
    if cap:
        asr = {'before': set_asr_caps(*cap)}; asr['after'] = asr_caps()
        print(f"ASR daily limits per account: {asr['before']} -> {asr['after']} (read when the gateway starts)", flush=True)
    t, epoch = time.strftime('%Y-%m-%d %H:%M:%S'), int(time.time())
    OURS.write_text(dropin()); OURS.chmod(0o644); reload()
    files = re.findall(r'/[^ ;]+', show('EnvironmentFiles'))
    if show('WorkingDirectory') != NEW_SUB or exec_argv()[-1:] != [f'{NEW_SUB}/gateway.mjs'] or dropins()[-1] != OURS.name or not files or files[-1] != f'{MODELS}/release.env':
        OURS.unlink(); reload(); restore_asr_caps(asr and asr['before'])
        sys.exit('STOP: after daemon-reload the unit does not point at r52b with models-1201 last; drop-in removed, ASR limits as before, nothing restarted')
    if ledger_label(2) not in (1, 2) or (tables and ledger_state()[0] != 2) or not ledger_unmark() or video_label(3) not in (2, 3):
        OURS.unlink(); reload(); back_to_r51_labels(); restore_asr_caps(asr and asr['before'])
        sys.exit('STOP: the ledger or video project file could not be labelled for r52b; drop-in removed, labels back for r51, ASR limits as before, nothing restarted')
    print(f'drop-in {OURS.name} written; ledger user_version {ledger_state()[0]}, marks {ledger_marks()}; video project file user_version '
          f'{video_state()[0]}; restarting onto r52b (one restart)', flush=True)
    try: res = health(NEW_SUB)
    except Exception as e:
        OURS.unlink(missing_ok=True); reload(); restore_asr_caps(asr and asr['before'])
        if not back_to_r51_labels(): sys.exit(f'STOP: r52b did not come up ({e}) and the files could not be labelled for r51; drop-in removed, nothing restarted: THE GATEWAY MAY BE DOWN, needs a person now')
        try: back = health(LIVE_SUB)
        except Exception as e2: sys.exit(f'STOP: r52b did not come up ({e}) AND the way back to r51 failed ({e2}): THE GATEWAY MAY BE DOWN, needs a person now')
        sys.exit(f'STOP: r52b did not come up ({e}); drop-in removed, back on r51: {json.dumps(back)}')
    time.sleep(30)
    res.update(at=t, atEpoch=epoch, rssGB=rss(str(res['pid'])), ledgerBackup=backup, asrDailyCaps=asr, **start_summary(journal(UNIT, t)))
    STATE.write_text(json.dumps(res, ensure_ascii=False) + '\n'); print(json.dumps(res, ensure_ascii=False), flush=True)
    for k in ('connectors', 'jubianSync', 'consolePages', 'registration', 'chain', 'credit'):
        if not res.get(k) or (k == 'connectors' and 'ready' not in res[k]): print(f'WARNING: start line {k} missing or not ready; the gateway itself is healthy. r52.py undo returns to r51.')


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
    P = []
    if not OURS.exists(): P.append(f'{OURS.name} is not installed: nothing to undo')
    if not (D / PREV_DROPIN).is_file(): P.append(f"r51's drop-in {PREV_DROPIN} is missing: removing ours would not land on r51")
    if not Path(LIVE_SUB, 'gateway.mjs').is_file(): P.append('the r51 release is missing')
    later = [p.name for p in D.glob('*.conf') if p.name > OURS.name]
    if later: P.append('drop-ins sort after ours: ' + ', '.join(later))
    version, tables = ledger_state()
    if version not in (1, 2): P.append(f'{LEDGER} does not read (user_version {version})')
    vversion, columns = video_state()
    print(f'{UNIT}: {show("ActiveState")}, pid {show("MainPID")}, runs {show("WorkingDirectory")}; ledger user_version {version}, r52 tables {tables}, '
          f'marks {ledger_marks()}; video project file user_version {vversion}, r52 columns {columns}')
    print(f'plan: remove the ledger marks {list(LEDGER_MARKS)} (the next r52b start re-stamps departments and backfills bases r51 leaves); label the '
          f'video project file user_version 2 and the ledger 1 (r51 refuses 3 and 2; rows stay); move {OURS.name} to {OPS}/; daemon-reload; check the '
          'unit points at r51; restart once; health GET /login 200. r51 keeps the same ledger rows and settings; it ignores corrections in its summaries, '
          'charges a call that returned nothing, keeps the company CLI route, its Studio proxy still accepts LibTV submissions, and it ignores the two '
          'video project columns r52 added. Activating r52b again labels both files for it first.')
    if P: sys.exit('STOP: ' + '; '.join(P))
    if dry: print('dry run: preconditions hold; nothing changed'); return
    if not ledger_unmark(): sys.exit('STOP: the ledger marks could not be removed; nothing else changed, r52b still runs')
    if not back_to_r51_labels(): sys.exit('STOP: the ledger could not be labelled user_version 1; marks removed, nothing else changed, r52b still runs')
    print(f'ledger marks removed; ledger user_version {ledger_state()[0]}; video project file user_version {video_state()[0]}', flush=True)
    OPS.mkdir(mode=0o700, exist_ok=True)
    os.replace(OURS, OPS / f'undone-{time.strftime("%Y%m%dT%H%M%S")}-{OURS.name}')
    reload()
    if show('WorkingDirectory') != LIVE_SUB: sys.exit(f'STOP: after the drop-in change the unit does not point at {LIVE_SUB}; nothing restarted; needs a person')
    try: print(json.dumps(health(LIVE_SUB)))
    except Exception as e: sys.exit(f'STOP: undo restarted but health did not recover ({e}): THE GATEWAY MAY BE DOWN, needs a person now')


def set_password():
    """Reset a staging account's password from the terminal (input is not echoed and never printed) and restart the staging
    gateway so it reloads the account file. usage: r52.py set-password <username>"""
    if len(sys.argv) < 3: sys.exit('usage: r52.py set-password <username>')
    if not active(SUNIT): sys.exit('STOP: staging is not running; run stage first')
    import getpass
    secret = getpass.getpass('新密码（不回显）: ')
    if getpass.getpass('再输一次: ') != secret: sys.exit('STOP: the two entries differ')
    if not secret: sys.exit('STOP: empty password')
    script = ("const {openStore}=await import(process.argv[1]);const s=await openStore(process.argv[2]);"
              "const a=s.list().find(x=>x.username===process.argv[3]);if(!a)throw Error('no such account');"
              "await s.resetPassword(a.id,process.env.P_NEW);console.log('password updated for '+a.username);")
    subprocess.run(['setpriv', '--reuid=muse-gateway', '--regid=muse-gateway', '--init-groups', NODE, '--input-type=module', '-e', script,
                    f'{NEW_SUB}/store.mjs', f'{S}/accounts.json', sys.argv[2]],
                   check=True, env={'PATH': '/usr/bin:/bin', 'P_NEW': secret}, cwd=f'{NEW_SUB}')
    subprocess.run(['systemctl', 'restart', SUNIT], check=True)
    if not wait_up(SPORT): sys.exit('STOP: the staging gateway did not come back; see journalctl -u ' + SUNIT)
    print('staging gateway restarted; sign in at /login with the new password')


def reset_probe():
    """Give one staging probe account a fresh password kept only in staging-passwords.json, then restart the staging gateway
    so it reloads the account file. Prints statuses, never the password. usage: r52.py reset-probe <admin|member>"""
    if len(sys.argv) < 3 or sys.argv[2] not in ('admin', 'member'): sys.exit('usage: r52.py reset-probe <admin|member>')
    if not active(SUNIT): sys.exit('STOP: staging is not running; run stage first')
    who = sys.argv[2]
    secret_file = OPS / 'staging-passwords.json'
    saved = json.loads(secret_file.read_text())
    secret = secrets.token_hex(16)
    script = ("const {openStore}=await import(process.argv[1]);const s=await openStore(process.argv[2]);"
              "const a=s.list().find(x=>x.id===process.argv[3]);if(!a)throw Error('no such account');"
              "await s.resetPassword(a.id,process.env.P_NEW);console.log('password updated for '+a.username);")
    subprocess.run(['setpriv', '--reuid=muse-gateway', '--regid=muse-gateway', '--init-groups', NODE, '--input-type=module', '-e', script,
                    f'{NEW_SUB}/store.mjs', f'{S}/accounts.json', saved['ids'][who]],
                   check=True, env={'PATH': '/usr/bin:/bin', 'P_NEW': secret}, cwd=f'{NEW_SUB}')
    saved[who] = secret
    secret_file.write_text(json.dumps(saved)); secret_file.chmod(0o600)
    subprocess.run(['systemctl', 'restart', SUNIT], check=True)
    if not wait_up(SPORT): sys.exit('STOP: the staging gateway did not come back; see journalctl -u ' + SUNIT)
    st, _, _ = request(SPORT, 'POST', '/login', form={'username': 'probe' + who, 'password': saved[who]})
    if st != 303: sys.exit('STOP: the reset probe could not sign in (status %s)' % st)
    print('probe ' + who + ' password reset and signed in; staging gateway restarted')


def main():
    mode = sys.argv[1] if len(sys.argv) > 1 else ''
    if mode == 'local-trial': return local_trial()
    modes = {'check': check, 'mode': set_mode, 'stage': stage, 'stage-check': stage_check, 'stage-stop': stage_stop, 'set-password': set_password,
             'console-refresh': console_refresh, 'reset-probe': reset_probe, 'asr-cap': asr_cap,
             'lock-drill': lambda: print(json.dumps(lock_drill(release=sys.argv[2] if len(sys.argv) > 2 else 'r52b'))), 'activate': activate, 'after': after, 'undo': undo}
    if mode not in modes: sys.exit(__doc__)
    if os.geteuid() != 0: sys.exit('STOP: run as root')
    modes[mode]()


if __name__ == '__main__': main()
