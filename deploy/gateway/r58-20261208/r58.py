"""r58 gateway release (scope 主脑 2026-12-08; every switch waits for the owner's own words through 主脑's card): commit COMMIT's
services/muse-accounts on a copy of the live r57 release (r58-build.sh). r58 is r57 plus the knowledge base's meaning search:
POST /api/internal/embed turns texts into Volcengine ARK doubao-embedding-vision vectors for the console, answers only the shared
service token in x-muse-embed-token (anything else 404) and books each call's tokens to the service account svc-kb-embedding
(kind embedding, ¥0.7 per million tokens, checked before and settled after, no hold); svc- accounts' reminder steps go to the
owner. Three server items wait for the owner's card: the ARK key file EMBED_KEY (root 0600, placed by the 全链路线's
install-embedding-key.sh), the shared token file EMBED_TOKEN (root 0600, made on the server by `r58.py token`), and this release's
drop-in, which hands both to the unit with LoadCredential and points MUSE_EMBED_KEY_FILE and MUSE_EMBED_TOKEN_FILE at them; the
console gets the same token through its own drop-in in the console's release. `r58.py grant` books the first ¥50 from the company
to svc-kb-embedding (one request key, so a repeat books nothing). The ledger, the generation store and the video project file are
r57's. The drop-in repeats r57's settings; every earlier drop-in stays. No nginx change.

Root, on the server, except `local-trial`. Modes:
  check          read-only: live unit, r58 release, models-1201, the ledger mode file, drop-ins, keepalive units
  mode [record|enforce|off]   read or set the ledger mode file (no restart; the gateway rereads it within 30 s)
  stage          while the live unit runs r57 or r58, start muse-r52-staging.service (127.0.0.1:19415, model relay 19416) from
                 the r58 release with its own empty state, key, ledger folder (mode enforce), a synthetic model directory (its
                 call-log route names a .invalid host, so the reader starts and fails without reaching 剧变), the probe
                 administrator as owner, the live MUSE_GEN_NOTES and TimeoutStopSec=30, two probe accounts and one Feishu sign-up
                 that the live registration activity counts; the live registration-credit worker's scan against its files as
                 muse-r52-staging-registration-credit.service (registration-drill.mjs, every second); then COMMIT's console as
                 muse-r52-console-staging.service (127.0.0.1:29620) with its own folders under /var/lib/muse-console-staging-r52,
                 reaching only the staging gateway (the probe administrator is its owner). The unit names and folders are
                 r52.py's: stop an earlier staging (r57.py stage-stop) first
  stage-check    probe staging: r53's and r57's checks (401 error.reason for no token and an unknown session, the image prices,
                 the MediaKit limit, the TOS ffprobe drill (r58's probeVideo with /usr/bin/ffprobe reads the newest uploaded video
                 through a five-minute signed TOS link, as the gateway user with the live generation settings file; prints the
                 length and frame rate only), systemd-analyze verify of the repository keepalive units), plus r58-code: r58's own
                 modules read in the built release (the 45000030 category, the one-hour image wait, the image reach, supplier-reprice's
                 --reason in its usage and a mobile number masked by feedback.mjs) and r58's own (the search GPT model and its start
                 warning, the quality and resolution sentences, 480p for a video without one, the workbench page gone); the retired
                 routes (/ and /workbench 303 to /console/, /api/workbench 200, /api/bot-team/* and /api/production* 410). gen-store drill opens
                 a copy of the live generation store once with r58, then once with r57; lock drill and stop drill run r58's code.
                 The ledger copy and the generation store copy live under /var/tmp and are deleted when their drill ends
  stage-stop     stop the staging units and delete their folders
  console-refresh <commit> <tar>   replace the staging console's app with git archive of <commit>, keeping its state, and restart it
  reset-probe <admin|member>       give one staging probe account a fresh password kept in staging-passwords.json and restart
  activate       copy the live ledger to /var/backups/muse-credit/<time>/ and the live generation store beside it (VACUUM INTO,
                 quick_check; paths in activation.json); install the r58 drop-in, check TimeoutStopUSec=30s, restart once and
                 check GET /login 200 and GET /register 403 (on failure remove the drop-in and return to r57); the keepalive
                 units stay as r54 installed them
  after          read-only: same process, restarts, journal errors, nginx counts, model outcomes, ledger and new log lines since activation
  undo [--dry-run]  move the r58 drop-in aside and restart once onto r57 (same ledger rows, labels, settings and keepalive units
                 ). The ledger's quick undo needs no restart: `mode record` or `mode off`.
  asr-cap [<jobs> <seconds> | off]   print the ASR configuration's two per-account daily limits, or rewrite them (off = no
                 limit, as since 11-28 22:02); the gateway reads them only when it starts. activate and undo leave them as they are
  lock-drill [r57]  stage-check's lock drill alone (prints its JSON line); with r57, r57's credit-store.mjs on the same copy
  stop-drill [r57]  stage-check's stop drill alone (prints its JSON line); with r57, r57's gateway stopped the same way
  tos-drill      stage-check's TOS ffprobe drill alone (prints its JSON line)
  search-drill [query]   one real web search through the gpt source with r58's web-search.mjs and the live jubian key (a few
                 cents, nobody charged in Muse; prints status, result count, time, upstream request id and token usage, never a key)
  charge-days-drill   stage-check's charge_days drill alone: a private copy of the live ledger, r57's scan of this month by account
                 and kind, r58's one-time charge_days build (timed: the first r58 start does the same) and r58's sums; prints counts and
                 milliseconds; the copy is deleted
  catalog-drill  one read of 剧变's image catalogue with the owner's saved 剧变 sign-in (opened in memory, never printed) through r58's
                 code; prints the gpt-image model ids and sizes
  subtask-drill  one POST read of the owner's newest video task's child results the same way; prints counts and field names
  image-drill    real gpt-image-2.6-sunburst images (16:9 1K, 9:16 1K, 16:9 2K, as the catalogue lists them) with the live jubian key,
                 each quoted at the measured ¥0.20 first (stops above ¥2); prints sizes, dimensions and usage, never an image or key
  token          make EMBED_TOKEN (root 0600, 64 random characters) when it is missing; prints its path, size and mode, never the token
  grant [--book] the first ¥50 from the company to svc-kb-embedding in the live ledger through credit-store.mjs's transfer, as the
                 gateway user beside the running gateway, under one request key (a repeat books nothing); without --book it only
                 prints the wallet. Only after the owner's card
  local-trial <muse-accounts dir> <node>   any machine: run that gateway on a free port in a temporary folder and probe it
Prints states and counts only. It never opens an environment file, a key or a token (the TOS drill gets the live generation
settings from systemd as an EnvironmentFile of its transient unit and prints no link), writes a live database never (it reads the
ledger and the generation store only to copy them, the generation store's newest video upload key for the TOS drill, and the two
ASR limits only when asked), and never reads the unit's Environment."""
import http.client, json, os, re, secrets, shutil, signal, socket, subprocess, sys, tempfile, time
from pathlib import Path

COMMIT = 'd069723a3813989d4319bc115579f5de5a909c45'
UNIT = 'muse-minimal-accounts.service'
R = '/opt/muse/platform/releases'; SUB = 'gateway/services/muse-accounts'
LIVE = f'{R}/20261208-r57'; NEW = f'{R}/20261208-r58'
LIVE_SUB, NEW_SUB = f'{LIVE}/{SUB}', f'{NEW}/{SUB}'
NODE = '/opt/muse/runtime/node-v22.22.0-linux-x64/bin/node'
CONSOLE_NODE = '/opt/muse/runtime/node/bin/node'                   # the node the live console runs on
OPS = Path('/opt/muse/platform/operations/gateway-r58-20261208')
D = Path('/etc/systemd/system/muse-minimal-accounts.service.d')
PREV_DROPIN = 'zzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzz-r57-20261208.conf'  # thirty-four z
OURS = D / 'zzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzz-r58-20261208.conf'  # thirty-five z: sorts after r57's
FFPROBE = '/usr/bin/ffprobe'                                       # MUSE_GEN_FFPROBE in our drop-in (ffprobe 8.0, reads https)
# The repository keepalive units (deploy/gateway/connector-keepalive), shipped in OPS/incoming for the verify check and keepalive_state;
# r54's activate installed them and keeps the trial's copies in its own OPS. r58 leaves the units as they are.
KEEP_UNITS = ('muse-connector-keepalive.service', 'muse-connector-keepalive.timer')
KEEP_IN, SYSTEMD = OPS / 'incoming' / 'connector-keepalive', Path('/etc/systemd/system')
KEEP_TRIAL = Path('/opt/muse/platform/operations/gateway-r54-20261207/keepalive-trial')
GEN_ENV = '/etc/muse/gateway-gen.env'                              # the live unit's generation settings (TOS, MediaKit); never opened here
STOP_TIMEOUT = 30                                                  # TimeoutStopSec in our drop-in; the stability drop-in's 20 s equals the gateway's own deadline
OWNER_ID = 'e09df2b74ccdc10c'                                      # gateway queue 2026-12-04 19:20 (owner's card): the owner's account id
# deploy/gateway/next-release.conf (主脑 12-07): the notes state facts only, so they no longer contradict a model's quality sentence
GEN_NOTES = ('doubao-seedance-2-5-260628=拍真人脸审核较严，被拒不扣钱,'
             'doubao-seedance-2-5-flash-261115=拍真人脸审核较严，被拒不扣钱')
CREDIT = Path('/var/lib/muse/accounts/credit')                     # the gateway's default ledger folder (<accounts dir>/credit)
LEDGER = CREDIT / 'credit.sqlite'
LEDGER_MARKS = ('dept_rule', 'basis_backfill')                     # r52d's one-time passes; r57 and r58 expect both marks present
LEDGER_BACKUPS = Path('/var/backups/muse-credit')                  # activate's copies, one folder per activation
VIDEO = Path('/var/lib/muse/accounts/video-projects/video-projects.sqlite')
GEN = Path('/var/lib/muse/accounts/generations/generations.sqlite')   # r53 added portraits, portrait_grants and generations.cost_micros; r57 and r58 add nothing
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
SUPPLIER_LOG = 'jubian/deepseek-v4.1-flash'                         # live: every 剧变 route shares MUSE_JUBIAN_ALL_API_KEY, so one log covers all chat
SUPPLIER_ROUTE, SUPPLIER_MODEL = 'supplier-log-staging', 'call-log'   # staging: a route whose host never resolves (RFC 2606 .invalid)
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
    'registration-worker', 'lock-drill', 'supplier-log-on',
    'listening-own-ports', 'stop-timeout', 'billing-card-owner-only', 'gen-notes', 'video-quote-233', 'gen-store-columns',
    'console-cost-micros', 'gen-store-drill', 'stop-drill',
    'reason-no-token', 'reason-no-session', 'image-prices', 'mediakit-limit', 'tos-ffprobe', 'keepalive-units-verify', 'r58-code',
    'home-to-console', 'workbench-to-console', 'workbench-api-kept', 'bot-team-gone', 'production-gone', 'model-quality-listed',
    'charge-days-drill', 'embed-route',
)
# A third r58 gateway that stage-check stops through systemd: its own state under DRILL, ports free beside staging's.
DUNIT, DPORT, DMPORT, DRILL = 'muse-r58-stop-drill.service', 19417, 19418, Path('/var/lib/muse/staging-r58-stop-drill')
TUNIT = 'muse-r58-tos-drill.service'                               # the TOS ffprobe drill, gateway user, live generation settings
VIDEO_20 = 'doubao-seedance-2-0-260128'                            # P-C17: 480p 5 s 9:16 quotes 233 fen, and its cap is the quote (measured)
QUOTE_20_FEN = 233
# What r58's own modules answer in the built release (r58-code): the gpt-image sizes and the image catalogue read, by_resolution,
# one model per image job, model stats, the 剧变 sub-task read, the 剧变 token guard, the voice-slot check and charge_days.
R58_OWN_EXPECTED = {'specs': 8, 'prefix': 'gpt-image', 'qgpt': '首选，平时就用它；要哪个比例就直接出那个比例，能出哪些看 specs，不用裁',
                    'chainHead': 'gpt-image-2.6-sunburst', 'catalogPath': True, 'catalogMinutes': 60, 'catalogEndpoint': True, 'catalogParse': 1,
                    'byResolution': True, 'noSwitch': True, 'stats': True, 'subtasks': True, 'tokenKeep': True, 'voiceStale': True, 'chargeDays': True,
                    'embedRoute': True, 'embedKind': True, 'svcReminder': True}
EMBED_KEY = Path('/etc/muse/embedding-ark.key')                     # the ARK key (全链路线's install-embedding-key.sh); never opened here except by embed-drill
EMBED_TOKEN = Path('/etc/muse/embed-token')                         # the shared service token `r58.py token` makes; never printed
CRED = f'/run/credentials/{UNIT}'                                   # where systemd hands the unit its LoadCredential files
SVC = 'svc-kb-embedding'                                            # the service account embedding charges are booked to
EMBED_GRANT = {'key': 'r58-svc-kb-embedding-first-50', 'micros': 50_000_000}   # 主脑 12-07: ¥50 from the company at r58's launch
IMAGE_FEN = {'gpt-image-2.5-flare': 20, 'gemini-3.1-flash-lite-image': 40, 'gpt-image-2.6-sunburst': 20}   # what 剧变 charged per image (12-05, 12-07)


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


def backup_gen(folder):
    """Copy the live generation store into `folder` (backup_ledger's) as the gateway user with VACUUM INTO, and check the copy. r58
    changes nothing in the file, so undo needs no copy, but the copy keeps the file as r57 left it. Returns its record; exits
    before any change when the copy fails."""
    dest = folder / 'generations.sqlite'
    if sqlite_ro(GEN, f"VACUUM INTO '{dest}';", timeout=600) is None or not dest.is_file(): sys.exit(f'STOP: the generation store copy to {dest} failed; nothing changed')
    dest.chmod(0o600)                                              # private like the live file, so the gateway could open the copy as it is
    check = sqlite_ro(dest, 'PRAGMA quick_check;')
    if check != 'ok': sys.exit(f'STOP: the generation store copy {dest} fails quick_check ({str(check)[:80]}); nothing changed')
    return {'path': str(dest), 'bytes': dest.stat().st_size, 'sha256': sha(dest), 'quickCheck': check, 'shape': gen_shape(dest)}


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
              "const f=process.argv[3]?await s.resolveFeishuIdentity({appId:process.argv[3],openId:'ou_r58_staging_signup',name:'r58 staging sign-up'}):null;" \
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
    """Preconditions shared by check and activate: the unit runs r57 with r57's drop-in last, and problems_release() holds none."""
    P = []
    pid = show('MainPID')
    if show('ActiveState') != 'active' or cwd(pid) != LIVE_SUB: P.append(f'{UNIT} is not active on r57 (pid {pid}, cwd {cwd(pid)})')
    names = dropins()
    if OURS.name in names or OURS.exists(): P.append(f'{OURS.name} already exists')
    elif not names or names[-1] != PREV_DROPIN: P.append(f'the last drop-in is {names[-1] if names else None}, not r57\'s')
    if show('WorkingDirectory') != LIVE_SUB or exec_argv()[-1:] != [f'{LIVE_SUB}/gateway.mjs']: P.append('WorkingDirectory or ExecStart is not r57\'s')
    return P + problems_release()


def problems_release():
    """Preconditions of stage and activate that do not depend on the release the unit runs: r58 is built from COMMIT, models-1201
    exists, the ledger's mode file is valid, the 剧壳 import folder is owned as the gateway expects, and the repository keepalive
    units are in OPS/incoming."""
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
    for name in KEEP_UNITS:
        if not (KEEP_IN / name).is_file(): P.append(f'{KEEP_IN}/{name} is missing')
    P.extend(secret_file_problems())
    return P


def base64_token():
    """48 random bytes as base64url without padding: 64 characters, over the gateway's 32-character minimum."""
    import base64
    return base64.urlsafe_b64encode(secrets.token_bytes(48)).decode().rstrip('=')


def write_private(path, value):
    """Write `value` (no newline) to a new root-owned 0600 file through a private temporary file; an existing file is an error."""
    tmp = path.with_name(f'.{path.name}.{secrets.token_hex(6)}.tmp')
    fd = os.open(tmp, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
    try:
        with os.fdopen(fd, 'w') as h: h.write(value); h.flush(); os.fsync(h.fileno())
        os.link(tmp, path)
    finally: tmp.unlink(missing_ok=True)


def make_token():
    """`token`: make EMBED_TOKEN when it is missing (root 0600, 64 random characters); print its path, size and mode, never the
    token. An existing file is left as it is."""
    made = not EMBED_TOKEN.exists()
    if made: write_private(EMBED_TOKEN, base64_token())
    st = os.lstat(EMBED_TOKEN)
    print(json.dumps({'path': str(EMBED_TOKEN), 'made': made, 'bytes': st.st_size, 'mode': oct(st.st_mode & 0o7777), 'owner': st.st_uid}))


# grant: one transfer through the ledger's own transfer function (credit-store.mjs), as the gateway user, beside the running gateway
# (SQLite serializes the two writers). One fixed request key, so a repeat books nothing and answers the first receipt.
GRANT_JS = ("const [store,file,key,micros,actor,svc,write]=process.argv.slice(1);const {openCreditStore}=await import(store);const s=await openCreditStore(file);"
            "const before=s.wallet('p:'+svc);let receipt=null;"
            "if(write==='book')receipt=s.transfer({requestKey:key,legs:[{from:'company',to:'p:'+svc,micros:Number(micros)}],actor,via:'system',reason:'主人卡片批准：知识库向量首笔'});"
            "const after=s.wallet('p:'+svc);s.close();"
            "console.log(JSON.stringify({booked:write==='book',repeated:!!receipt?.repeated,legs:receipt?(receipt.legs??[]).length:0,"
            "receivedBefore:before?before.received/1e6:0,receivedAfter:after?after.received/1e6:0,availableAfter:after?after.available/1e6:0}));")


def grant_run(store, ledger, key, micros, write):
    r = subprocess.run([*AS_GATEWAY, NODE, '--no-warnings', '--input-type=module', '-e', GRANT_JS, store, str(ledger), key, str(micros), OWNER_ID, SVC,
                        'book' if write else 'look'], capture_output=True, text=True, timeout=120, cwd=Path(store).parent, env={'PATH': '/usr/bin:/bin'})
    try: return json.loads(r.stdout.strip().splitlines()[-1])
    except (ValueError, IndexError): return {'error': clean(r.stderr or r.stdout or 'no output', 200)}


def grant():
    """`grant [--book]`: the first ¥50 from the company to svc-kb-embedding in the live ledger with the running release's
    credit-store.mjs (主脑 12-07; only after the owner's card). Without --book it only prints the wallet."""
    store = f'{(NEW_SUB if cwd(show("MainPID")) == NEW_SUB else LIVE_SUB)}/credit-store.mjs'
    print(json.dumps(grant_run(store, LEDGER, EMBED_GRANT['key'], EMBED_GRANT['micros'], '--book' in sys.argv[2:]), ensure_ascii=False))


def embed_call(token, texts=('知识库按意思搜的暂存检查',)):
    """POST /api/internal/embed on staging with `token` in x-muse-embed-token (None sends none). Returns (status, body)."""
    c = http.client.HTTPConnection('127.0.0.1', SPORT, timeout=60)
    try:
        c.request('POST', '/api/internal/embed', body=json.dumps({'texts': list(texts), 'purpose': 'query'}),
                  headers={'content-type': 'application/json', **({'x-muse-embed-token': token} if token is not None else {})})
        r = c.getresponse(); raw = r.read()
        try: return r.status, json.loads(raw)
        except ValueError: return r.status, {}
    finally: c.close()


def embed_route_check():
    """r58 on staging with the live ARK key and staging's own token: 404 without a token and with a wrong one; 402 while
    svc-kb-embedding has no money in staging's own ledger (enforce); then ¥1 granted there, one real call (a fraction of a fen) answers
    2048-number vectors and books one embedding charge. Prints statuses, sizes and counts only."""
    token = (S / 'embed-token').read_text().strip()
    out = {'noToken': embed_call(None)[0], 'wrongToken': embed_call(base64_token())[0], 'unfunded': embed_call(token)[0]}
    out['grant'] = grant_run(f'{NEW_SUB}/credit-store.mjs', S / 'credit' / 'credit.sqlite', 'r58-stage-svc', 1_000_000, True)
    st, body = embed_call(token)
    vectors = body.get('vectors') if isinstance(body, dict) else None
    out.update(funded=st, dimensions=len(vectors[0]) if isinstance(vectors, list) and vectors and isinstance(vectors[0], list) else None,
               tokens=body.get('tokens') if isinstance(body, dict) else None)
    charged = sqlite_ro(S / 'credit' / 'credit.sqlite', f"SELECT count(*) FROM charges WHERE kind='embedding' AND account='{SVC}';")
    out['charged'] = int(charged) if charged and charged.isdigit() else None
    return out


def secret_file_problems():
    """The ARK key and the shared token must be regular files owned by root with mode 0600 (systemd hands them to the unit)."""
    P = []
    for path, how in ((EMBED_KEY, "the 全链路线's install-embedding-key.sh places it after the owner's yes"), (EMBED_TOKEN, 'r58.py token makes it')):
        try: st = os.lstat(path)
        except OSError: P.append(f'{path} is missing ({how})'); continue
        import stat as _s
        if not _s.S_ISREG(st.st_mode) or st.st_uid != 0 or (st.st_mode & 0o7777) != 0o600 or st.st_size < 32:
            P.append(f'{path} is not a root-owned 0600 regular file of at least 32 bytes')
    return P


def worker_trust(config):
    """`config` (the registration-credit worker's settings) with r58's store.mjs digest added to trustedStoreSha256 when it is not
    there yet; r58's store.mjs is r57's, so the list stays as it is."""
    digest, trusted = sha(f'{NEW_SUB}/store.mjs'), list(config.get('trustedStoreSha256') or [])
    return {**config, 'trustedStoreSha256': trusted if digest in trusted else trusted + [digest]}


def trust_store():
    """Add r58's store.mjs digest to WORKER_CONFIG in place when it is missing: the old file is copied into OPS first, then a private temporary file
    in the same folder with the old owner and mode is renamed over it. The running worker keeps the list it loaded until it
    restarts. Returns whether the digest was added and where the old file went."""
    text = WORKER_CONFIG.read_text(); config = json.loads(text); new = worker_trust(config)
    if new == config: return {'added': False, 'backup': None}
    backup = OPS / f'{WORKER_CONFIG.name}.{time.strftime("%Y%m%dT%H%M%S")}.bak'
    shutil.copyfile(WORKER_CONFIG, backup); backup.chmod(0o600)
    st, tmp = WORKER_CONFIG.stat(), WORKER_CONFIG.with_name(f'.{WORKER_CONFIG.name}.{secrets.token_hex(6)}.tmp')
    try:
        fd = os.open(tmp, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
        os.fchown(fd, st.st_uid, st.st_gid); os.fchmod(fd, st.st_mode & 0o7777)
        with os.fdopen(fd, 'w') as h: h.write(json.dumps(new, indent=2 if '\n ' in text else None) + '\n'); h.flush(); os.fsync(h.fileno())
        os.replace(tmp, WORKER_CONFIG)
    finally: tmp.unlink(missing_ok=True)
    return {'added': True, 'backup': str(backup)}


def restart_worker(timeout=90):
    """Restart the live registration-credit worker so it loads its trusted list again, and wait for its first scan line or its
    failure line. Returns the unit state, scan lines seen and problem lines; never raises."""
    since = time.strftime('%Y-%m-%d %H:%M:%S')
    subprocess.run(['systemctl', 'restart', WORKER_UNIT], capture_output=True)
    end = time.monotonic() + timeout
    while time.monotonic() < end:
        lines = journal(WORKER_UNIT, since).splitlines()
        scans = sum(l.startswith('[registration-credit] {') for l in lines)
        bad = [clean(l, 160) for l in lines if re.search(r'delivery_failed|status_write_failed', l)]
        if scans or bad: return {'active': show('ActiveState', WORKER_UNIT), 'scans': scans, 'problems': bad}
        time.sleep(3)
    return {'active': show('ActiveState', WORKER_UNIT), 'scans': 0, 'problems': [f'no scan line within {timeout} s']}


def check():
    P = problems_live()
    pid = show('MainPID')
    print(json.dumps({'unit': show('ActiveState'), 'pid': pid, 'cwd': cwd(pid), 'NRestarts': show('NRestarts'), 'since': show('ActiveEnterTimestamp'),
                      'lastDropin': (dropins() or [None])[-1], 'ledgerMode': (CREDIT / 'mode.json').read_text().strip() if (CREDIT / 'mode.json').exists() else None,
                      'ledgerVersion': ledger_state()[0], 'ledgerMarks': ledger_marks(), 'videoVersion': video_state()[0], 'asrDailyCaps': asr_caps(),
                      'registrationWorker': show('ActiveState', WORKER_UNIT),
                      'workerTrustsR58': Path(NEW_SUB, 'store.mjs').is_file() and worker_trust(json.loads(WORKER_CONFIG.read_text())) == json.loads(WORKER_CONFIG.read_text()),
                      'r58': NEW, 'r58Built': Path(NEW, 'SOURCE_COMMIT').is_file(), 'keepalive': keepalive_state(),
                      'staging': show('ActiveState', SUNIT), 'stagingWorker': show('ActiveState', WUNIT), 'consoleStaging': show('ActiveState', CUNIT),
                      'stageRecord': json.loads(STAGE_RECORD.read_text()).get('steps') if STAGE_RECORD.exists() else None, 'problems': P}, ensure_ascii=False))


def keepalive_state():
    """The installed keepalive units: which file each is (repository, trial or other, by comparing with OPS's copies), and the timer's
    state. Reads unit files only, never a credential."""
    out = {}
    for name in KEEP_UNITS:
        live = SYSTEMD / name
        kind = 'missing' if not live.is_file() else 'repository' if (KEEP_IN / name).is_file() and sha(live) == sha(KEEP_IN / name) \
            else 'trial' if (KEEP_TRIAL / name).is_file() and sha(live) == sha(KEEP_TRIAL / name) else 'other'
        out[name] = kind
    out['timer'] = show('ActiveState', KEEP_UNITS[1]); out['lastResult'] = show('Result', KEEP_UNITS[0])
    return out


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
    if show('ActiveState') != 'active' or live['cwd'] not in (LIVE_SUB, NEW_SUB): P.append(f'{UNIT} is not active on r57 or r58 (pid {live["pid"]}, cwd {live["cwd"]})')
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
                                                           'defaultReasoningEffort': 'max'}]},
                            SUPPLIER_ROUTE: {'api': 'openai-completions', 'baseURL': 'https://supplier-log.staging.invalid/v1', 'apiKeyEnv': 'SYNTHETIC',
                                             'models': [{'id': SUPPLIER_MODEL, 'input': ['text']}]}}}
    for name, text in (('model.json.native', json.dumps(native)), ('model.secret', secrets.token_hex(16))):
        p = S / name; p.write_text(text); p.chmod(0o600); shutil.chown(p, 'muse-gateway', 'muse-gateway')
    make_console(ids)
    OPS.mkdir(mode=0o700, exist_ok=True)
    secret = OPS / 'staging-passwords.json'; secret.write_text(json.dumps({**passwords, 'ids': ids})); secret.chmod(0o600)
    STAGE_LIVE.write_text(json.dumps(live) + '\n')
    # r58: staging's own service token (never the live one) and the live ARK key, handed over the way the drop-in hands the live unit.
    stage_token = S / 'embed-token'
    write_private(stage_token, base64_token())
    props = ['User=muse-gateway', 'Group=muse-gateway', f'WorkingDirectory={NEW_SUB}', 'ProtectSystem=strict', f'ReadWritePaths={S}',
             'ProtectHome=yes', 'PrivateTmp=yes', 'NoNewPrivileges=yes', 'MemoryMax=2G', 'UMask=0077', f'TimeoutStopSec={STOP_TIMEOUT}',
             f'LoadCredential=embedding-key:{EMBED_KEY}', f'LoadCredential=embed-token:{stage_token}']
    # The probe administrator is staging's owner, so the owner-only 剧变 access token card and administrator grants are on.
    env = [f'--setenv={k}={v}' for k, v in {**stage_env(S, key, SPORT), 'MUSE_OWNER_ACCOUNT_ID': ids['admin'], 'MUSE_GEN_NOTES': GEN_NOTES,
                                           'MUSE_EMBED_KEY_FILE': f'/run/credentials/{SUNIT}/embedding-key',
                                           'MUSE_EMBED_TOKEN_FILE': f'/run/credentials/{SUNIT}/embed-token',
                                           'MUSE_MODEL_CONFIG': f'{S}/model.json',
                                           'MUSE_MODEL_SECRET': f'{S}/model.secret', 'MUSE_MODEL_PORT': str(MPORT),
                                           'MUSE_CREDIT_OPENING_BEFORE': opening_cutoff(), 'MUSE_MONEY_TREE_FILE': f'{CS}/access/money-tree.json',
                                           'MUSE_QUOTA_BLOCKED_FILE': f'{CS}/quota/blocked.json', 'MUSE_GEN_VIEWERS_FILE': f'{CS}/access/viewers.json',
                                           'MUSE_CREDIT_SUPPLIER_LOG': f'{SUPPLIER_ROUTE}/{SUPPLIER_MODEL}', 'MUSE_CREDIT_SUPPLIER_LOG_MS': '5000',
                                           # 16 reads per minute keep the 5 s wait within r57's start check (reads at least window / reads apart)
                                           'MUSE_CREDIT_SUPPLIER_LOG_WINDOW_MS': '60000'}.items()]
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
    # The trusted list as activate leaves it (r58's store.mjs is r57's, so it is the live list).
    config = {**worker_trust(json.loads(WORKER_CONFIG.read_text())), 'gatewayUnit': SUNIT, 'statusFile': str(folder / 'status.json'), 'reconcileMs': 1000}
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


def lock_drill(seconds=20, release='r58'):
    """lock-drill.mjs (beside this file) with r58's credit-store.mjs, or r57's for comparison, on a VACUUM INTO copy of the live
    ledger in a private folder under /var/tmp; the copy is deleted afterwards. The live ledger carries r52d's one-time marks, so the
    drill's re-stamp cut changes nothing. Returns the drill's JSON line with the release, or {'error': ...}."""
    from datetime import datetime
    if release not in ('r58', 'r57'): return {'error': 'release is r58 or r57'}
    store, cut = f'{NEW_SUB if release == "r58" else LIVE_SUB}/credit-store.mjs', int(datetime.fromisoformat(R52_UNDONE).timestamp() * 1000)
    folder = Path(tempfile.mkdtemp(prefix='r58-lock-drill-', dir='/var/tmp'))
    as_gateway = ['setpriv', '--reuid=muse-gateway', '--regid=muse-gateway', '--init-groups']
    try:
        shutil.chown(folder, 'muse-gateway', 'muse-gateway'); folder.chmod(0o700)
        script = folder / 'lock-drill.mjs'; shutil.copyfile(Path(__file__).with_name('lock-drill.mjs'), script); shutil.chown(script, 'muse-gateway', 'muse-gateway')
        copy = folder / 'credit.sqlite'
        if ledger_sql(f"VACUUM INTO '{copy}';", timeout=900) is None: return {'error': 'the ledger copy failed'}
        r = subprocess.run([*as_gateway, NODE, '--no-warnings', str(script), store, str(copy), str(seconds), 'lock', str(cut)],
                           capture_output=True, text=True, timeout=seconds + 600)
        try: return {'release': release, **json.loads(r.stdout.strip().splitlines()[-1])}
        except (ValueError, IndexError): return {'error': clean(r.stderr or r.stdout or 'no output', 200)}
    finally: shutil.rmtree(folder, ignore_errors=True)


AS_GATEWAY = ['setpriv', '--reuid=muse-gateway', '--regid=muse-gateway', '--init-groups']


def sqlite_ro(path, sql, timeout=60):
    """One read-only statement on a generation store as the gateway user. Returns stdout, or None on failure."""
    r = subprocess.run([*AS_GATEWAY, 'sqlite3', '-readonly', '-cmd', '.timeout 5000', str(path), sql], capture_output=True, text=True, timeout=timeout)
    return r.stdout.strip() if r.returncode == 0 else None


GEN_SHAPE_SQL = ("SELECT (SELECT user_version FROM pragma_user_version)||'|'||(SELECT count(*) FROM generations)||'|'||"
                 "(SELECT count(*) FROM sqlite_master WHERE type='table' AND name IN ('portraits','portrait_grants'))||'|'||"
                 "(SELECT count(*) FROM pragma_table_info('generations') WHERE name='cost_micros');")


def gen_shape(path):
    """{version, rows, portraitTables, costMicros} of a generation store, or None when it does not read."""
    out = sqlite_ro(path, GEN_SHAPE_SQL)
    try: v, rows, tables, micros = map(int, out.split('|'))
    except (AttributeError, ValueError): return None
    return {'version': v, 'rows': rows, 'portraitTables': tables, 'costMicros': micros}


GEN_OPEN_JS = ("const {openGenStore}=await import(process.argv[1]);const s=await openGenStore(process.argv[2]);s.close();console.log('opened');")


def gen_store_drill():
    """A VACUUM INTO copy of the live generation store in a private folder under /var/tmp, opened once by r58's gen-store.mjs and
    once by r57's (主脑 12-07: one open each, no job content read or printed): both opens must succeed, the row count must stay,
    and the version must stay 2. The copy is deleted afterwards. Returns the shapes (version and counts only) and opens."""
    folder = Path(tempfile.mkdtemp(prefix='r58-gen-drill-', dir='/var/tmp'))
    try:
        shutil.chown(folder, 'muse-gateway', 'muse-gateway'); folder.chmod(0o700)
        copy = folder / 'generations.sqlite'
        if sqlite_ro(GEN, f"VACUUM INTO '{copy}';", timeout=600) is None: return {'error': 'the generation store copy failed'}
        copy.chmod(0o600)                                          # VACUUM INTO follows the umask; openGenStore refuses a file others can read
        out = {'before': gen_shape(copy), 'opens': []}
        for release, sub in (('r58', NEW_SUB), ('r57', LIVE_SUB)):
            r = subprocess.run([*AS_GATEWAY, NODE, '--no-warnings', '--input-type=module', '-e', GEN_OPEN_JS, f'{sub}/gen-store.mjs', str(copy)],
                               capture_output=True, text=True, timeout=120, cwd=sub, env={'PATH': '/usr/bin:/bin'})
            out['opens'].append({'release': release, 'ok': r.returncode == 0 and r.stdout.strip() == 'opened',
                                 **({} if r.returncode == 0 else {'error': clean(r.stderr.strip().splitlines()[-1] if r.stderr.strip() else 'no output', 160)})})
        out['after'] = gen_shape(copy); out['quickCheck'] = sqlite_ro(copy, 'PRAGMA quick_check;')
        return out
    finally: shutil.rmtree(folder, ignore_errors=True)


GEN_NOTES_JS = ("const {parseGenNotes,DEFAULT_GEN_MODELS}=await import(process.argv[1]);const ids=new Set(DEFAULT_GEN_MODELS.video.models.map(m=>m.id));"
                "const notes=[...parseGenNotes(process.env.NOTES)];console.log(JSON.stringify({notes,known:notes.every(([id])=>ids.has(id))}));")


def gen_notes():
    """GEN_NOTES parsed by r58's own parseGenNotes (the gateway parses MUSE_GEN_NOTES the same way at start; staging has no 剧变
    key, so its model list is empty). Returns {notes, known} or {'error': ...}."""
    r = subprocess.run([NODE, '--no-warnings', '--input-type=module', '-e', GEN_NOTES_JS, f'{NEW_SUB}/gen-relay.mjs'], capture_output=True, text=True,
                       timeout=60, cwd=NEW_SUB, env={'PATH': '/usr/bin:/bin', 'NOTES': GEN_NOTES})
    try: return json.loads(r.stdout.strip().splitlines()[-1])
    except (ValueError, IndexError): return {'error': clean(r.stderr or r.stdout or 'no output', 200)}


R58_CODE_JS = ("const {DEFAULT_GEN_MODELS,resolveGenConfig}=await import(process.argv[1]);"
               "const fen=Object.fromEntries(DEFAULT_GEN_MODELS.image.models.filter(m=>m.fenPerImage!==undefined).map(m=>[m.id,m.fenPerImage]));"
               "const c=resolveGenConfig({},{accountFile:'/nonexistent/accounts.json'});"
               "console.log(JSON.stringify({fen,maxSeconds:c.mediakitMaxSeconds,ffprobe:resolveGenConfig({MUSE_GEN_FFPROBE:process.env.FFPROBE},{accountFile:'/nonexistent/accounts.json'}).ffprobe}));")


R58_OWN_JS = ("const dir=process.argv[1];const {providerFailureCategory}=await import(dir+'/asr-service.mjs');"
              "const {resolveSupplierChargeOptions}=await import(dir+'/supplier-charges.mjs');const {createCredit}=await import(dir+'/credit.mjs');"
              "const credit=createCredit({store:{},pricing:{},accounts:{get:()=>undefined,list:()=>[]},supplierUnmatchedMs:600000});"
              "const {maskPersonalNumbers}=await import(dir+'/feedback.mjs');"
              "const {resolveWebSearchPolicy,jubianModelWarnings}=await import(dir+'/web-search.mjs');const {DEFAULT_GEN_MODELS}=await import(dir+'/gen-relay.mjs');"
              "const fs=await import('node:fs');const relay=fs.readFileSync(dir+'/gen-relay.mjs','utf8');"
              "const {execFileSync}=await import('node:child_process');let usage='';"
              "try{execFileSync(process.execPath,[dir+'/supplier-reprice.mjs'],{encoding:'utf8',stdio:['ignore','pipe','ignore']});}catch(error){usage=String(error.stdout??'');}"
              "console.log(JSON.stringify({arrears:providerFailureCategory({httpStatus:403,providerCode:'45000030'}),"
              "imageWaitMs:resolveSupplierChargeOptions({MUSE_CREDIT_SUPPLIER_LOG:'jubian/m'}).imageWaitMs,reach:credit.supplierReachMs(),"
              "reason:usage.includes('[--reason <text>]'),masked:maskPersonalNumbers('电话13812345678').text,"
              "gpt:resolveWebSearchPolicy({}).gptModel,warn:typeof jubianModelWarnings,"
              "q25:DEFAULT_GEN_MODELS.video.models.find(m=>m.id==='doubao-seedance-2-5-260628').quality,note480:DEFAULT_GEN_MODELS.video.resolutionNote,"
              "d480:relay.includes(\"VIDEO_DEFAULT_RESOLUTION='480p'\"),workbenchGone:!fs.existsSync(dir+'/workbench-pages.mjs'),"
              # r58's own: gpt-image sizes and the catalogue read, by_resolution, one model per image job, stats, the sub-task read,
              # the token guard, the voice-slot check, charge_days.
              "...await (async()=>{const gpt=DEFAULT_GEN_MODELS.image.models.find(m=>m.id==='gpt-image-2.6-sunburst');"
              "const {isJubianReadPath,isJubianPostReadPath}=await import(dir+'/jubian-reads.mjs');const {CONNECTOR_ENDPOINTS}=await import(dir+'/connector-store.mjs');"
              "const {resolveImageCatalogMinutes,parseImageCatalog}=await import(dir+'/gen-image-catalog.mjs');"
              "const read=name=>fs.readFileSync(dir+'/'+name,'utf8');"
              "return {specs:gpt.specs.length,prefix:gpt.catalogPrefix,qgpt:gpt.quality,chainHead:DEFAULT_GEN_MODELS.image.chain[0],"
              "catalogPath:isJubianReadPath('/model/charge/getSelectList?taskType=2'),catalogMinutes:resolveImageCatalogMinutes({}),"
              "catalogEndpoint:CONNECTOR_ENDPOINTS.includes('jubian/image-catalog'),"
              "catalogParse:parseImageCatalog({code:200,data:[{modelId:'gpt-image-2',videoStandards:[{ratio:'16:9',resolution:'1K',width:2048,height:1152}]}]}).length,"
              "byResolution:relay.includes('by_resolution:byResolution'),noSwitch:relay.includes('switches:false')&&!relay.includes('cooldownMs'),"
              "stats:fs.existsSync(dir+'/gen-stats.mjs'),subtasks:isJubianPostReadPath('/admin/aigc/video/task/sub/list?pageNum=1&pageSize=20'),"
              "tokenKeep:read('connectors-http.mjs').includes('token_not_replaced')&&read('connectors-http.mjs').includes('token_not_tested'),"
              "voiceStale:read('voice-slots.mjs').includes(\"'MUSE_VOICE_SLOTS_STALE_OWN_MS', 1800000\"),chargeDays:read('credit-store.mjs').includes('charge_days_build'),"
              "embedRoute:fs.existsSync(dir+'/embed-http.mjs'),embedKind:read('credit-store.mjs').includes(\"'search','embedding'\"),svcReminder:read('credit.mjs').includes(\"id.startsWith('svc-')\")};})()}));")


def r58_own():
    """r58's own modules read in the built release: r57's (the category of 45000030, the default image wait, an empty image reach,
    supplier-reprice's usage naming --reason, feedback.mjs masking a mobile number) and r58's (the search GPT model and its start
    warning, Seedance 2.5's quality sentence, the video resolution sentence, 480p for a video without a resolution, the retired
    workbench page gone). Returns them or {'error': ...}."""
    r = subprocess.run([NODE, '--no-warnings', '--input-type=module', '-e', R58_OWN_JS, NEW_SUB], capture_output=True, text=True,
                       timeout=60, cwd=NEW_SUB, env={'PATH': '/usr/bin:/bin'})
    try: return json.loads(r.stdout.strip().splitlines()[-1])
    except (ValueError, IndexError): return {'error': clean(r.stderr or r.stdout or 'no output', 200)}


def r58_code():
    """r58's own model table and generation settings read by its gen-relay.mjs: image prices per image, the MediaKit length limit
    with no setting, and MUSE_GEN_FFPROBE as the drop-in sets it. Returns them or {'error': ...}."""
    r = subprocess.run([NODE, '--no-warnings', '--input-type=module', '-e', R58_CODE_JS, f'{NEW_SUB}/gen-relay.mjs'], capture_output=True, text=True,
                       timeout=60, cwd=NEW_SUB, env={'PATH': '/usr/bin:/bin', 'FFPROBE': FFPROBE})
    try: return json.loads(r.stdout.strip().splitlines()[-1])
    except (ValueError, IndexError): return {'error': clean(r.stderr or r.stdout or 'no output', 200)}


# Runs inside TUNIT: r58's TOS client signs a five-minute GET for each stored video in turn (argv[3…]: what:key) and r58's
# probeVideo reads it with FFPROBE, stopping at the first that reads (an upload whose PUT never happened has no object). Prints
# one result line: never a key, a link or a setting.
TOS_DRILL_JS = ("const sub=process.argv[1];const {createTosClient,loadTosConfig}=await import(sub+'/tos-client.mjs');"
                "const {probeVideo}=await import(sub+'/gen-relay.mjs');const config=loadTosConfig(process.env);"
                "if(!config){console.log(JSON.stringify({failed:'no TOS settings'}));process.exit(0);}"
                "const tos=createTosClient(config),tried=[];"
                "for(const item of process.argv.slice(3)){const at=item.indexOf(':'),what=item.slice(0,at),key=item.slice(at+1);"
                "const started=Date.now();const r=await probeVideo(tos.presignGet(key,{expiresSec:300}),process.argv[2]);"
                "tried.push(r.failed??'read');if(r.failed===undefined){console.log(JSON.stringify({...r,ms:Date.now()-started,source:what,tried}));process.exit(0);}}"
                "console.log(JSON.stringify({failed:'no stored video read',tried}));")


def video_keys():
    """Storage keys of the five newest uploaded videos and the two newest stored video outputs in the live generation store
    (read-only), newest first, as what:key."""
    keys = [f'upload:{k}' for k in (sqlite_ro(GEN, "SELECT key FROM generation_inputs WHERE kind='video' ORDER BY created_at DESC LIMIT 5;") or '').splitlines() if k]
    for out in (sqlite_ro(GEN, "SELECT outputs_json FROM generations WHERE status='done' AND kind IN ('video','upscale','erase') ORDER BY finished_at DESC LIMIT 2;") or '').splitlines():
        try: keys.append('output:' + json.loads(out)[0]['key'])
        except (ValueError, IndexError, KeyError, TypeError): pass
    return [k for k in keys if re.fullmatch(r'(upload|output):muse-gen/(in|out)/[A-Za-z0-9_./-]{1,200}', k)]


# Runs as root, once, by hand (主脑 12-07: a few cents, no card): r58's web-search.mjs asks 剧变 for one search through the gpt source
# with the jubian route's key from the live model directory, read in memory and never printed. No session, no ledger: nobody is
# charged in Muse; 剧变 charges the call. Prints the status, the result count, the time, the upstream status, request id and token
# usage, and the start warnings for the order: never a key or a result.
SEARCH_DRILL_JS = ("const [dir,file,query]=process.argv.slice(1);const {createWebSearch,resolveWebSearchPolicy,jubianModelWarnings}=await import(dir+'/web-search.mjs');"
                   "const fs=await import('node:fs');const cfg=JSON.parse(fs.readFileSync(file,'utf8'));const route=cfg.providers?.jubian;"
                   "const key=route&&cfg.credentials?.[route.apiKeyEnv];if(typeof key!=='string'||!key){console.log(JSON.stringify({failed:'no jubian key'}));process.exit(0);}"
                   "const globalModels={jubianSearchCredential:()=>({credentialClass:'jubian',baseURL:'https://gw.jubianai.net/v1',apiKey:key}),"
                   "metadata:()=>({providers:{jubian:{models:(route.models??[]).map(m=>({id:typeof m==='string'?m:m.id}))}}})};"
                   "const policy=resolveWebSearchPolicy({MUSE_WEB_SEARCH_ORDER:'gpt'}),seen={};"
                   "const fetcher=async(url,options)=>{const r=await fetch(url,options);seen.status=r.status;seen.requestId=r.headers.get('x-oneapi-request-id');"
                   "try{const j=await r.clone().json();seen.model=j?.model??null;seen.usage=j?.usage?{input:j.usage.input_tokens,output:j.usage.output_tokens}:null;}catch{}return r;};"
                   "const service=createWebSearch({globalModels,policy,fetcher});const {PassThrough}=await import('node:stream');const {EventEmitter}=await import('node:events');"
                   "const req=new PassThrough();req.method='POST';req.headers={'content-type':'application/json'};"
                   "const res=new EventEmitter();res.writeHead=status=>{res.statusCode=status;};res.end=value=>{res.body=value;res.writableEnded=true;};"
                   "const started=Date.now(),task=service.handle(req,res,{id:'search-drill',token:'search-drill',expiry:Date.now()+600000});"
                   "req.end(JSON.stringify({query,maxResults:3}));await task;await service.close();let body={};try{body=JSON.parse(res.body);}catch{}"
                   "console.log(JSON.stringify({status:res.statusCode,results:Array.isArray(body.results)?body.results.length:null,error:body.error_code??null,"
                   "ms:Date.now()-started,model:policy.gptModel,upstream:seen,warnings:jubianModelWarnings(globalModels,policy)}));")


def search_drill():
    """One real web search through the gpt source with r58's code and the live jubian key; see SEARCH_DRILL_JS."""
    query = sys.argv[2] if len(sys.argv) > 2 else '2026 年短剧行业新闻'
    r = subprocess.run([NODE, '--no-warnings', '--input-type=module', '-e', SEARCH_DRILL_JS, NEW_SUB, f'{MODELS}/model-config.json.native', query],
                       capture_output=True, text=True, timeout=120, cwd=NEW_SUB, env={'PATH': '/usr/bin:/bin'})
    try: return json.loads(r.stdout.strip().splitlines()[-1])
    except (ValueError, IndexError): return {'error': clean(r.stderr or r.stdout or 'no output', 200)}


def tos_drill():
    """r58's probeVideo with FFPROBE reads a stored video's length and frame rate through a five-minute signed TOS link, as the
    gateway does before an upscale or erase quote: a transient unit as the gateway user, sandboxed like staging, with the live
    unit's generation settings file as its EnvironmentFile (systemd reads it; this script never does). Returns the length, frame
    rate, time taken and which kind of file read, or why none did; prints neither keys nor links."""
    keys = video_keys()
    if not keys: return {'failed': 'no stored video in the generation store'}
    if active(TUNIT): subprocess.run(['systemctl', 'stop', TUNIT], capture_output=True)
    since = time.strftime('%Y-%m-%d %H:%M:%S')
    props = ['User=muse-gateway', 'Group=muse-gateway', f'WorkingDirectory={NEW_SUB}', 'ProtectSystem=strict', 'ProtectHome=yes', 'PrivateTmp=yes',
             'NoNewPrivileges=yes', 'MemoryMax=512M', 'UMask=0077', f'EnvironmentFile={GEN_ENV}', 'RuntimeMaxSec=170']
    r = subprocess.run(['systemd-run', '--quiet', '--wait', '--collect', '--unit', TUNIT, *[f'-p{p}' for p in props],
                        NODE, '--no-warnings', '--input-type=module', '-e', TOS_DRILL_JS, NEW_SUB, FFPROBE, *keys],
                       capture_output=True, text=True, timeout=240)
    lines = [l for l in journal(TUNIT, since).splitlines() if l.startswith('{')]
    try: result = json.loads(lines[-1])
    except (ValueError, IndexError): result = {'failed': 'no result line', 'exit': r.returncode}
    return {k: result[k] for k in ('seconds', 'fps', 'failed', 'ms', 'source', 'tried', 'exit') if k in result}


def keepalive_verify():
    """systemd-analyze verify on the repository keepalive units from OPS/incoming (copied to a private folder so the unit names
    match). Returns the exit code and the first lines it printed."""
    folder = Path(tempfile.mkdtemp(prefix='r58-keepalive-verify-', dir='/var/tmp'))
    try:
        for name in KEEP_UNITS: shutil.copyfile(KEEP_IN / name, folder / name)
        r = subprocess.run(['systemd-analyze', 'verify', *[str(folder / n) for n in KEEP_UNITS]], capture_output=True, text=True, timeout=60)
        return {'exit': r.returncode, 'out': [clean(l, 160) for l in (r.stdout + r.stderr).strip().splitlines()[:4]]}
    finally: shutil.rmtree(folder, ignore_errors=True)


def stop_drill(release='r58'):
    """Start a third r58 gateway as DUNIT (gateway user, TimeoutStopSec=STOP_TIMEOUT, systemd's default KillMode=control-group like the
    live unit) with its own empty state under DRILL, hold one idle keep-alive connection to it as nginx does, and stop it through
    systemd. The open connection must not hold the stop: the gateway must exit by itself before its 20 s deadline, with no deadline
    line and no kill by systemd. `release` r57 runs the live r57 code the same way, for comparison. Returns the measured stop time and what the journal says; DRILL is deleted afterwards."""
    if release not in ('r58', 'r57'): return {'error': 'release is r58 or r57'}
    sub = NEW_SUB if release == 'r58' else LIVE_SUB
    if active(DUNIT): subprocess.run(['systemctl', 'stop', DUNIT], check=True)
    if DRILL.exists(): shutil.rmtree(DRILL)
    out = {'release': release}
    try:
        key, _, _ = make_state(DRILL, NODE, sub, user='muse-gateway')
        props = ['User=muse-gateway', 'Group=muse-gateway', f'WorkingDirectory={sub}', 'ProtectSystem=strict', f'ReadWritePaths={DRILL}',
                 'ProtectHome=yes', 'PrivateTmp=yes', 'NoNewPrivileges=yes', 'MemoryMax=1G', 'UMask=0077', f'TimeoutStopSec={STOP_TIMEOUT}']
        env = {**stage_env(DRILL, key, DPORT), 'MUSE_MODEL_PORT': str(DMPORT)}
        since = time.strftime('%Y-%m-%d %H:%M:%S')
        subprocess.run(['systemd-run', '--quiet', '--unit', DUNIT, '--collect', *[f'-p{p}' for p in props], *[f'--setenv={k}={v}' for k, v in env.items()],
                        NODE, f'{sub}/gateway.mjs'], check=True)
        if not wait_up(DPORT): return {'error': 'the drill gateway did not answer GET /login within 60 s', 'log': [clean(l) for l in journal(DUNIT, since).splitlines()[-6:]]}
        idle = http.client.HTTPConnection('127.0.0.1', DPORT, timeout=40)
        idle.request('GET', '/login', headers={'Host': HOST, 'Connection': 'keep-alive'}); r = idle.getresponse(); r.read()
        out['keepAlive'] = r.getheader('connection', 'keep-alive').lower() != 'close'
        started = time.monotonic()
        subprocess.run(['systemctl', 'stop', DUNIT], check=True, timeout=STOP_TIMEOUT + 30)
        out['stopSeconds'] = round(time.monotonic() - started, 1)
        idle.close()
        text = journal(DUNIT, since)
        out['deadlineLine'] = 'shutdown passed its' in text
        out['killed'] = bool(re.search(r"timed out\. Killing|code=killed|status=9/KILL", text))
        out['clean'] = 'Deactivated successfully' in text or 'Succeeded.' in text
        out['last'] = [clean(l, 120) for l in text.splitlines()[-3:]]
        return out
    finally:
        if active(DUNIT): subprocess.run(['systemctl', 'stop', DUNIT], capture_output=True)
        shutil.rmtree(DRILL, ignore_errors=True)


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
    usage: r58.py console-refresh <commit> <tar>"""
    import re, tarfile
    if len(sys.argv) < 4: sys.exit('usage: r58.py console-refresh <commit> <tar>')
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
    # r57: the start line, the stop timeout and the owner's 剧变 access token card, which only the owner lists.
    stext = journal(SUNIT, since)
    steps['listening-own-ports'] = f'MUSE accounts gateway (web own port, model relay own port) listening on loopback:{SPORT}' in stext
    notes['stopTimeout'] = show('TimeoutStopUSec', SUNIT); steps['stop-timeout'] = notes['stopTimeout'] == f'{STOP_TIMEOUT}s'
    seen = {}
    for who in ('admin', 'member'):
        st, listed, _ = call(SPORT, 'GET', '/api/muse/connectors', cookie=cookies[who]) if cookies[who] else (None, None, '')
        rows = listed.get('connectors') if isinstance(listed, dict) else None
        seen[who] = {'status': st, 'ids': [row.get('id') for row in rows if isinstance(row, dict)] if isinstance(rows, list) else None}
    notes['connectors'] = seen
    steps['billing-card-owner-only'] = seen['admin']['status'] == 200 and seen['member']['status'] == 200 and \
        'jubian-billing' in (seen['admin']['ids'] or []) and isinstance(seen['member']['ids'], list) and 'jubian-billing' not in seen['member']['ids']
    parsed = gen_notes(); notes['genNotes'] = parsed
    steps['gen-notes'] = parsed.get('known') is True and sorted(id for id, _ in parsed.get('notes', [])) == ['doubao-seedance-2-5-260628', 'doubao-seedance-2-5-flash-261115']
    # P-C17: 剧变's public price list loads in the background at the first quote, so ask again for up to 60 s.
    quotes, end = {}, time.monotonic() + 60
    while True:
        for model in (VIDEO_20, 'doubao-seedance-2-5-260628', 'doubao-seedance-2-5-flash-261115'):
            st, est, raw = call(SPORT, 'POST', '/api/muse/gen/video/estimate', cookie=cookie, body={'items': [
                {'model': model, 'resolution': '480p', 'ratio': '9:16', 'duration_sec': 5, 'shots': 1}]}) if cookie else (None, None, '')
            quotes[model] = {'status': st, **({k: est.get(k) for k in ('fen', 'cap_fen')} if isinstance(est, dict) else {'answer': clean(raw, 120)})}
        if quotes[VIDEO_20].get('fen') is not None or time.monotonic() > end: break
        time.sleep(5)
    notes['videoQuotes'] = quotes
    steps['video-quote-233'] = quotes[VIDEO_20] == {'status': 200, 'fen': QUOTE_20_FEN, 'cap_fen': QUOTE_20_FEN}
    notes['genStore'] = gen_shape(S / 'generations' / 'generations.sqlite')
    steps['gen-store-columns'] = isinstance(notes['genStore'], dict) and notes['genStore']['version'] == 2 and notes['genStore']['portraitTables'] == 2 \
        and notes['genStore']['costMicros'] == 1
    micros = sqlite_ro(CS / 'export' / 'export.sqlite', "SELECT count(*) FROM pragma_table_info('generations') WHERE name='cost_micros';")
    notes['consoleCostMicros'] = micros; steps['console-cost-micros'] = micros == '1'
    drill = gen_store_drill(); notes['genStoreDrill'] = drill
    before, after = drill.get('before') or {}, drill.get('after') or {}
    steps['gen-store-drill'] = len(drill.get('opens', [])) == 2 and all(o['ok'] for o in drill['opens']) and drill.get('quickCheck') == 'ok' \
        and before.get('version') == after.get('version') == 2 and before.get('rows') == after.get('rows') and after.get('portraitTables') == 2 and after.get('costMicros') == 1
    stop = stop_drill(); notes['stopDrill'] = stop
    steps['stop-drill'] = isinstance(stop.get('stopSeconds'), float) and stop['stopSeconds'] < 20 and stop.get('keepAlive') is True \
        and not stop.get('deadlineLine') and not stop.get('killed') and stop.get('clean') is True
    # Last, so that the staging reader (every 5 s, started with the gateway) has read at least once.
    stext = journal(SUNIT, since)
    on = [l for l in stext.splitlines() if l.startswith(f'[muse-credit] 剧变 charges on ({SUPPLIER_ROUTE})')]
    notes['supplierLog'] = {'on': len(on), 'personalLogWithToken': sum("personal log with the owner's access token" in l for l in on),
                            'unreadable': stext.count('[muse-credit] 剧变 call log unreadable (')}
    steps['supplier-log-on'] = notes['supplierLog'] == {'on': 1, 'personalLogWithToken': 1, 'unreadable': 1}
    # r58: P-C31's reason on a 401 without a token and with a token this process never issued.
    reasons = {}
    for label, cookie_value in (('no-token', None), ('no-session', (cookie.split('=', 1)[0] + '=' + secrets.token_hex(32)) if cookie else None)):
        if label == 'no-session' and not cookie_value: reasons[label] = {'status': None}; continue
        st, answer, _ = call(SPORT, 'GET', '/api/muse/credit/me', cookie=cookie_value)
        error = answer.get('error') if isinstance(answer, dict) else None
        reasons[label] = {'status': st, 'code': error.get('code') if isinstance(error, dict) else None, 'reason': error.get('reason') if isinstance(error, dict) else None}
    notes['reasons401'] = reasons
    steps['reason-no-token'] = reasons['no-token'] == {'status': 401, 'code': 'account_session_expired', 'reason': 'no_token'}
    steps['reason-no-session'] = reasons['no-session'] == {'status': 401, 'code': 'account_session_expired', 'reason': 'no_session'}
    # r58: P-C29's image prices, the MediaKit length limit and MUSE_GEN_FFPROBE, read by r58's own code.
    code = r58_code(); notes['r58Code'] = code
    steps['image-prices'] = all((code.get('fen') or {}).get(model) == fen for model, fen in IMAGE_FEN.items())
    steps['mediakit-limit'] = code.get('maxSeconds') == 600 and code.get('ffprobe') == FFPROBE
    own = r58_own(); notes['r58Own'] = own
    steps['r58-code'] = own == {'arrears': 'provider_arrears', 'imageWaitMs': 3600000, 'reach': 0, 'reason': True, 'masked': '电话[已打码]',
                                'gpt': 'gpt-5.2', 'warn': 'function', 'q25': '现在效果最好，不管什么画风基本都用它', 'note480': '480p 便宜，是常用的',
                                'd480': True, 'workbenchGone': True, **R58_OWN_EXPECTED}
    # r58: the retired organization overview page, Bot task proposals and production board (管理台 UI 线, owner 12-07).
    admin = cookies.get('admin')
    st, h, _ = request(SPORT, 'GET', '/', cookie=admin); notes['home'] = {'status': st, 'location': h.get('location')}
    steps['home-to-console'] = st == 303 and h.get('location') == '/console/'
    st, h, _ = request(SPORT, 'GET', '/workbench', cookie=admin); notes['workbench'] = {'status': st, 'location': h.get('location')}
    steps['workbench-to-console'] = st == 303 and h.get('location') == '/console/'
    st, wb, _ = call(SPORT, 'GET', '/api/workbench', cookie=admin) if admin else (None, None, '')
    notes['workbenchApi'] = {'status': st, 'keys': sorted(wb) if isinstance(wb, dict) else None}
    steps['workbench-api-kept'] = st == 200 and isinstance(wb, dict)
    gone = {path: call(SPORT, method, path, cookie=admin)[0] for method, path in (('POST', '/api/bot-team/register'), ('GET', '/api/bot-team/tasks'),
            ('GET', '/api/production'), ('GET', '/api/production/board'))}
    notes['retired410'] = gone
    steps['bot-team-gone'] = gone['/api/bot-team/register'] == gone['/api/bot-team/tasks'] == 410
    steps['production-gone'] = gone['/api/production'] == gone['/api/production/board'] == 410
    # r58: each model's quality sentence and the video resolution sentence in r58's built-in table (staging lists no 剧变 models).
    steps['model-quality-listed'] = own.get('q25') == '现在效果最好，不管什么画风基本都用它' and own.get('note480') == '480p 便宜，是常用的'
    # r58: charge_days built on a copy of the live ledger, timed, and this month's totals equal to r57's scan.
    days = charge_days_drill(); notes['chargeDays'] = days
    # r58: the embedding route on staging (live ARK key, staging's own token and ledger).
    emb = embed_route_check(); notes['embed'] = emb
    steps['embed-route'] = (emb.get('noToken') == 404 and emb.get('wrongToken') == 404 and emb.get('unfunded') == 402 and emb.get('funded') == 200
                            and emb.get('dimensions') == 2048 and (emb.get('tokens') or 0) > 0 and emb.get('charged') == 1)
    steps['charge-days-drill'] = days.get('sameByAccount') is True and days.get('sameByKind') is True and days.get('units') is True and isinstance(days.get('buildMs'), int)
    st, services, _ = call(SPORT, 'GET', '/api/asr/services', cookie=cookie) if cookie else (None, None, '')
    notes['asrServices'] = {'status': st, 'count': len(services.get('services', [])) if isinstance(services, dict) and isinstance(services.get('services'), list) else None}
    # r58: P-B31's server reading: a stored video's length through a signed TOS link with /usr/bin/ffprobe.
    tos = tos_drill(); notes['tosDrill'] = tos
    steps['tos-ffprobe'] = isinstance(tos.get('seconds'), (int, float)) and tos['seconds'] > 0 and 'failed' not in tos
    verify = keepalive_verify(); notes['keepaliveVerify'] = verify
    steps['keepalive-units-verify'] = verify.get('exit') == 0
    notes['keepalive'] = keepalive_state()
    rec ={'at': time.strftime('%Y-%m-%d %H:%M:%S'), 'commit': COMMIT, 'steps': steps, 'notes': notes}
    STAGE_RECORD.write_text(json.dumps(rec, ensure_ascii=False) + '\n')
    print(json.dumps(rec, ensure_ascii=False))
    failed = failed_stage_checks(steps)
    if failed:
        sys.exit('stage-check failed: ' + ', '.join(failed))
    print('stage-check: all passed')


def stage_stop():
    for unit in (CUNIT, WUNIT, SUNIT, DUNIT):
        if active(unit): subprocess.run(['systemctl', 'stop', unit], check=True)
    for folder in (CS, S, DRILL):
        if folder.exists(): shutil.rmtree(folder)
    (OPS / 'staging-passwords.json').unlink(missing_ok=True); STAGE_LIVE.unlink(missing_ok=True)
    print(f'staging stopped; {S} and {CS} removed')


def health(expected, timeout=240):
    """Restart the unit once and wait for the new process on `expected` to answer GET /login 200 and GET /register 403. The previous
    process is never killed here: the gateway exits by itself within its shutdown deadline (20 s), and systemd's TimeoutStopSec
    (STOP_TIMEOUT with our drop-in) is the only kill. Returns the new pid, seconds until the old process was gone and until the new
    one answered, and whether systemd had to kill; raises when the new process fails or does not answer within `timeout` s."""
    old, invocation, since = show('MainPID'), show('InvocationID'), time.strftime('%Y-%m-%d %H:%M:%S')
    subprocess.run(['systemctl', 'reset-failed', UNIT], capture_output=True)
    subprocess.run(['systemctl', 'restart', '--no-block', UNIT], check=True)
    started, stopped, last = time.monotonic(), None, None
    while time.monotonic() - started < timeout:
        st, substate, pid = show('ActiveState'), show('SubState'), show('MainPID')
        current = show('InvocationID')
        if stopped is None and old != '0' and not Path(f'/proc/{old}').exists(): stopped = round(time.monotonic() - started, 1)
        if current and current != invocation and (st == 'failed' or substate == 'auto-restart'):
            raise RuntimeError(f'the new process failed at start ({st}/{substate})')
        if st == 'active' and pid not in ('0', old) and cwd(pid) == expected:
            last = login_status(PORT)
            if last == 200:
                registration_status, _, _ = request(PORT, 'GET', '/register')
                if registration_status != 403:
                    raise RuntimeError(f'registration check expected HTTP 403, received {registration_status}')
                text = journal(UNIT, since)
                return {'pid': int(pid), 'stopSeconds': stopped, 'downSeconds': round(time.monotonic() - started),
                        'killedBySystemd': bool(re.search(r"timed out\. Killing|code=killed|status=9/KILL", text)),
                        'deadlineLine': 'shutdown passed its' in text}
        time.sleep(1)
    raise RuntimeError(f'health did not recover within {timeout} s, last HTTP {last}')


def opening_cutoff():
    """The opening grant's cutoff: this minute, ISO UTC (accounts created before it get the one-time grant)."""
    return time.strftime('%Y-%m-%dT%H:%M:00.000Z', time.gmtime())


def dropin():
    return '\n'.join([f'# r58 (commit {COMMIT[:10]}, 主脑 2026-12-08, switched on the owner\'s own words): r57 plus one model per image job,',
                      '# model stats and the 剧变 sub-task read, the 剧变 token guard, price.by_resolution, gpt-image sizes from 剧变\'s image',
                      '# catalogue, the voice-slot check and charge_days for month totals. MUSE_CREDIT_SUPPLIER_LOG, MUSE_OWNER_ACCOUNT_ID,',
                      '# TimeoutStopSec=30, MUSE_GEN_FFPROBE and MUSE_GEN_NOTES repeat r57\'s drop-in. Written by r58.py activate. Every earlier',
                      '# drop-in stays (r57\'s included). Return to r57 with r58.py undo (removing this file is enough: charge_days, its triggers',
                      '# and the four jubian_tasks columns stay and r57 works with them).',
                      '[Service]', f'WorkingDirectory={NEW_SUB}', 'ExecStart=', f'ExecStart={NODE} {NEW_SUB}/gateway.mjs',
                      f'TimeoutStopSec={STOP_TIMEOUT}',
                      f'Environment=MUSE_CREDIT_SUPPLIER_LOG={SUPPLIER_LOG}', f'Environment=MUSE_OWNER_ACCOUNT_ID={OWNER_ID}',
                      f'Environment="MUSE_GEN_NOTES={GEN_NOTES}"', f'Environment=MUSE_GEN_FFPROBE={FFPROBE}',
                      f'LoadCredential=embedding-key:{EMBED_KEY}', f'LoadCredential=embed-token:{EMBED_TOKEN}',
                      f'Environment=MUSE_EMBED_KEY_FILE={CRED}/embedding-key', f'Environment=MUSE_EMBED_TOKEN_FILE={CRED}/embed-token']) + '\n'


def start_summary(text):
    lines = text.splitlines()
    pick = lambda prefix: next((clean(l) for l in reversed(lines) if l.startswith(prefix)), None)
    return {'listen': pick('MUSE accounts gateway'), 'supplier': pick('[muse-credit] 剧变 charges on'), 'gen': pick('[muse-gen] ready'), 'connectors': next((clean(l) for l in lines if l.startswith('[muse-connectors] ready')), None), 'registration': pick('[muse-accounts] self-registration'), 'chain': pick('[muse-accounts] model chain'), 'credit': pick('[muse-credit] ready'), 'jubianSync': pick('[jubian-sync] on'), 'consolePages': pick('[muse-accounts] /admin'),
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
    """Rewrite the ASR configuration's two per-account daily limits (UTC day) in place, every other byte unchanged, after r58's
    and r57's resolveAsrConfig both accept the result (a refused file stops the gateway at its next start): a private temporary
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


def asr_cap():
    """`asr-cap`: print the limits; `asr-cap <jobs> <seconds>` or `asr-cap off`: rewrite them (effective at the next gateway start)."""
    args = sys.argv[2:]
    if args:
        if args == ['off']: jobs, seconds = ASR_UNLIMITED, ASR_UNLIMITED
        elif len(args) == 2 and all(a.isdigit() for a in args): jobs, seconds = int(args[0]), int(args[1])
        else: sys.exit('usage: r58.py asr-cap [<jobs> <seconds> | off]')
        before = set_asr_caps(jobs, seconds)
        print(json.dumps({'asrDailyCaps': {'before': before, 'after': asr_caps()}, 'effective': 'at the next gateway start'}))
    else: print(json.dumps({'asrDailyCaps': asr_caps(), 'unlimited': ASR_UNLIMITED}))


def activate():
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
    if ledger_state() != (2, True): P.append(f'{LEDGER} does not read as r57\'s user_version 2 with its tables ({ledger_state()})')
    if sorted(ledger_marks() or []) != sorted(LEDGER_MARKS): P.append(f'{LEDGER} lacks r52d\'s one-time marks ({ledger_marks()})')
    if video_state() != (3, True): P.append(f'{VIDEO} does not read as r57\'s user_version 3 with its columns ({video_state()})')
    if (gen_shape(GEN) or {}).get('version') != 2: P.append(f'{GEN} does not read as user_version 2 ({gen_shape(GEN)})')
    if P: sys.exit('STOP: ' + '; '.join(P))
    print('ledger mode (unchanged): ' + (CREDIT / 'mode.json').read_text().strip(), flush=True)
    print('copying the ledger and the generation store before the switch ...', flush=True)
    backup = backup_ledger()
    backup['generations'] = backup_gen(Path(backup['path']).parent)
    print('copies: ' + json.dumps(backup), flush=True)
    trust = trust_store()
    print('registration-credit worker trusted list (r58\'s store.mjs is r57\'s): ' + json.dumps(trust), flush=True)
    t, epoch = time.strftime('%Y-%m-%d %H:%M:%S'), int(time.time())
    OURS.write_text(dropin()); OURS.chmod(0o644); reload()
    files = re.findall(r'/[^ ;]+', show('EnvironmentFiles'))
    if show('WorkingDirectory') != NEW_SUB or exec_argv()[-1:] != [f'{NEW_SUB}/gateway.mjs'] or dropins()[-1] != OURS.name or not files or files[-1] != f'{MODELS}/release.env':
        OURS.unlink(); reload()
        sys.exit('STOP: after daemon-reload the unit does not point at r58 with models-1201 last; drop-in removed, nothing restarted')
    if show('TimeoutStopUSec') != f'{STOP_TIMEOUT}s':
        found = show('TimeoutStopUSec'); OURS.unlink(); reload()
        sys.exit(f'STOP: after daemon-reload TimeoutStopUSec is {found}, not {STOP_TIMEOUT}s (a later drop-in sets it); drop-in removed, nothing restarted')
    print(f'drop-in {OURS.name} written; ledger user_version {ledger_state()[0]}, marks {ledger_marks()}; video project file user_version '
          f'{video_state()[0]}; restarting onto r58 (one restart)', flush=True)
    try: res = health(NEW_SUB)
    except Exception as e:
        OURS.unlink(missing_ok=True); reload()
        try: back = health(LIVE_SUB)
        except Exception as e2: sys.exit(f'STOP: r58 did not come up ({e}) AND the way back to r57 failed ({e2}): THE GATEWAY MAY BE DOWN, needs a person now')
        sys.exit(f'STOP: r58 did not come up ({e}); drop-in removed, back on r57: {json.dumps(back)}')
    # The worker reloads its trusted list only at start: restart it only when the list changed; otherwise watch its next scan.
    worker = restart_worker() if trust['added'] else worker_seen(t)
    print('registration-credit worker: ' + json.dumps(worker, ensure_ascii=False), flush=True)
    time.sleep(30)
    res.update(at=t, atEpoch=epoch, rssGB=rss(str(res['pid'])), ledgerBackup=backup, workerTrust=trust, registrationWorker=worker,
               **start_summary(journal(UNIT, t)))
    STATE.write_text(json.dumps(res, ensure_ascii=False) + '\n'); print(json.dumps(res, ensure_ascii=False), flush=True)
    for k in ('listen', 'supplier', 'gen', 'connectors', 'jubianSync', 'consolePages', 'registration', 'chain', 'credit'):
        if not res.get(k) or (k == 'connectors' and 'ready' not in res[k]): print(f'WARNING: start line {k} missing or not ready; the gateway itself is healthy. r58.py undo returns to r57.')
    if worker['problems'] or not worker['scans']:
        print(f'WARNING: the registration-credit worker has not scanned r58 ({worker["problems"]}); sign-up credit waits until it does. '
              f'journalctl -u {WORKER_UNIT}; r58.py undo returns to r57.')
    res['keepalive'] = keepalive_state(); STATE.write_text(json.dumps(res, ensure_ascii=False) + '\n')


def worker_seen(since, timeout=90):
    """Wait for the live registration-credit worker's next scan line after `since` without restarting it. Returns the unit state,
    scan lines seen and problem lines; never raises."""
    end = time.monotonic() + timeout
    while time.monotonic() < end:
        lines = journal(WORKER_UNIT, since).splitlines()
        scans = sum(l.startswith('[registration-credit] {') for l in lines)
        bad = [clean(l, 160) for l in lines if re.search(r'delivery_failed|status_write_failed|untrusted|refus', l)]
        if scans or bad: return {'active': show('ActiveState', WORKER_UNIT), 'scans': scans, 'problems': bad}
        time.sleep(3)
    return {'active': show('ActiveState', WORKER_UNIT), 'scans': 0, 'problems': [f'no scan line within {timeout} s']}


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
    out = {'opening': [], 'notSettled': 0, 'reminderRefused': 0, 'otherCredit': 0, 'client402': 0,
           'supplierOn': 0, 'supplierUnreadable': 0, 'supplierReadableAgain': 0, 'supplierUnmatched': 0, 'supplierUnmatchedYuan': 0.0,
           'supplierGaps': 0, 'supplierOverlapAgain': 0}
    for line in text.splitlines():
        if line.startswith('[muse-credit] opening grants'): out['opening'].append(clean(line, 80))
        elif line.startswith('[muse-credit] 剧变 call log on ('): out['supplierOn'] += 1
        elif line.startswith('[muse-credit] 剧变 call log unreadable ('): out['supplierUnreadable'] += 1
        elif line.startswith('[muse-credit] 剧变 call log readable again'): out['supplierReadableAgain'] += 1
        elif line.startswith('[muse-credit] 剧变 call log moved past entries'): out['supplierGaps'] += 1
        elif line.startswith('[muse-credit] 剧变 call log reads overlap again'): out['supplierOverlapAgain'] += 1
        elif line.startswith('[muse-credit] {') and '"supplier_charge_unmatched"' in line:
            try:
                value = json.loads(line[len('[muse-credit] '):])
                out['supplierUnmatched'] += int(value.get('charges', 0)); out['supplierUnmatchedYuan'] += int(value.get('micros', 0)) / 1e6
            except ValueError: out['otherCredit'] += 1
        elif line.startswith('[muse-credit]') and 'not settled' in line: out['notSettled'] += 1
        elif line.startswith('[muse-credit] Feishu reminder refused'): out['reminderRefused'] += 1
        elif line.startswith('[muse-credit]') and not line.startswith('[muse-credit] ready'): out['otherCredit'] += 1
        elif line.startswith('[muse-model-metadata] ') and '"client_status":402' in line: out['client402'] += 1
    return out


def after():
    s = json.loads(STATE.read_text()); pid = show('MainPID'); text = journal(UNIT, s['at'])
    print(json.dumps({'samePid': str(s['pid']) == pid, 'pid': pid, 'NRestarts': show('NRestarts'), 'cwd': cwd(pid), 'rssGB': rss(pid),
                      **start_summary(text), 'ledger': ledger_lines(text), 'supplierCharges': supplier_counts(s['atEpoch']),
                      'nginx': access_counts(s['atEpoch']), 'models': model_outcomes(text), 'r58Lines': r58_lines(text),
                      'sourceDiffers': [clean(l, 160) for l in text.splitlines() if re.match(r'\[muse-gen\] source \S+ (length|frame rate) differs', l)][:10],
                      'keepalive': keepalive_state()}, ensure_ascii=False))


R58_PREFIXES = ('[muse-gen] portrait', '[muse-gen] job', '[muse-gen] source', '[muse-gen] 剧变 price list', '[muse-accounts] refused',
                '[muse-credit] 剧变 personal log', '[muse-credit] 剧变 refused the owner', '[muse-credit] 剧变 charges are read from', '[jubian-sync]',
                '[web-search]', 'MUSE gateway shutdown', 'MUSE accounts gateway cannot listen')


def r58_lines(text):
    """How many journal lines since activation start with each prefix r57 or r58 added or changed (counts only)."""
    return {prefix: sum(l.startswith(prefix) for l in text.splitlines()) for prefix in R58_PREFIXES}


def supplier_counts(since_epoch):
    """Chat and image charges settled since activation, by kind, state and basis (exact|supplier = 剧变's amount; estimated with 剧变's
    request id = waiting for it), read-only."""
    out = ledger_sql("SELECT kind || ' ' || state || ' ' || basis || CASE WHEN state='estimated' AND upstream_request_id IS NOT NULL THEN ' waiting' ELSE '' END, "
                     f"count(*) FROM charges WHERE kind IN ('chat','image') AND state NOT IN ('held','released') AND created_at>={int(since_epoch * 1000)} GROUP BY 1;")
    return dict(line.split('|', 1) for line in out.splitlines()) if out else out


def undo():
    dry = '--dry-run' in sys.argv
    P = []
    if not OURS.exists(): P.append(f'{OURS.name} is not installed: nothing to undo')
    if not (D / PREV_DROPIN).is_file(): P.append(f"r57's drop-in {PREV_DROPIN} is missing: removing ours would not land on r57")
    if not Path(LIVE_SUB, 'gateway.mjs').is_file(): P.append('the r57 release is missing')
    later = [p.name for p in D.glob('*.conf') if p.name > OURS.name]
    if later: P.append('drop-ins sort after ours: ' + ', '.join(later))
    keep = keepalive_state()
    print(f'{UNIT}: {show("ActiveState")}, pid {show("MainPID")}, runs {show("WorkingDirectory")}; ledger {ledger_state()}, marks {ledger_marks()}; '
          f'video project file {video_state()}; keepalive {json.dumps(keep)}')
    print(f'plan: move {OURS.name} to {OPS}/; daemon-reload; check the unit points at r57; restart once; health GET /login 200. r57 keeps the '
          'same ledger rows, labels and settings; the generation store and the video project file are untouched by r58; the keepalive units '
          'stay. Transcription receipts lose the new diagnostic fields (the client ignores their absence); an image 剧变 logs at ¥0 settles at '
          '¥0 again as soon as the entry is read, and images already settled at their quote stay so; supplier-reprice loses --reason; '
          'new feedback is stored unmasked again (entries masked meanwhile stay masked). '
          'The registration-credit worker\'s trusted list is unchanged.')
    if P: sys.exit('STOP: ' + '; '.join(P))
    if dry: print('dry run: preconditions hold; nothing changed'); return
    OPS.mkdir(mode=0o700, exist_ok=True)
    os.replace(OURS, OPS / f'undone-{time.strftime("%Y%m%dT%H%M%S")}-{OURS.name}')
    reload()
    if show('WorkingDirectory') != LIVE_SUB: sys.exit(f'STOP: after the drop-in change the unit does not point at {LIVE_SUB}; nothing restarted; needs a person')
    try: print(json.dumps(health(LIVE_SUB)))
    except Exception as e: sys.exit(f'STOP: undo restarted but health did not recover ({e}): THE GATEWAY MAY BE DOWN, needs a person now')


def set_password():
    """Reset a staging account's password from the terminal (input is not echoed and never printed) and restart the staging
    gateway so it reloads the account file. usage: r58.py set-password <username>"""
    if len(sys.argv) < 3: sys.exit('usage: r58.py set-password <username>')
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
    so it reloads the account file. Prints statuses, never the password. usage: r58.py reset-probe <admin|member>"""
    if len(sys.argv) < 3 or sys.argv[2] not in ('admin', 'member'): sys.exit('usage: r58.py reset-probe <admin|member>')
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


# charge-days drill, as the gateway user on a VACUUM INTO copy of the live ledger: r57's credit-store.mjs sums this month by account
# and by kind by scanning charges, then r58's opens the copy (building charge_days once, timed) and sums the same window from it.
CHARGE_DAYS_DRILL_JS = ("const [oldStore,newStore,file,fromMs,toMs]=process.argv.slice(1);const from=Number(fromMs),to=Number(toMs);"
                        "const {openCreditStore:openOld}=await import(oldStore);const {openCreditStore:openNew}=await import(newStore);"
                        "let t=performance.now();const a=await openOld(file);const oldAcc=a.totals({by:'account',from,to}),oldKind=a.totals({by:'kind',from,to});"
                        "const oldMs=performance.now()-t;a.close();"
                        "t=performance.now();const b=await openNew(file,{migrate:true});const buildMs=performance.now()-t;"
                        "t=performance.now();const newAcc=b.totals({by:'account',from,to}),newKind=b.totals({by:'kind',from,to});const newMs=performance.now()-t;b.close();"
                        "const key=r=>JSON.stringify([r.key,r.calls,r.micros,r.held,r.estimated,r.priced,r.unpriced]);"
                        "const same=(x,y)=>{const s=new Set(x.map(key));return x.length===y.length&&y.every(r=>s.has(key(r)));};"
                        "const units=oldKind.every(r=>{const n=newKind.find(k=>k.key===r.key);return !!n&&Math.abs((r.units??0)-(n.units??0))<=1e-6*Math.max(1,Math.abs(r.units??0));});"
                        "console.log(JSON.stringify({buildMs:Math.round(buildMs),oldMs:Math.round(oldMs),newMs:Math.round(newMs),accounts:oldAcc.length,"
                        "sameByAccount:same(oldAcc,newAcc),sameByKind:same(oldKind,newKind),units}));")


def charge_days_drill():
    """CHARGE_DAYS_DRILL_JS on a private copy of the live ledger (deleted afterwards): how long r58's one-time charge_days build takes
    on today's ledger (it runs inside the first r58 start, so it adds to the switch's downtime) and whether this month's totals by
    account and by kind equal r57's scan. Returns its JSON line with the ledger's charge count, or {'error': ...}."""
    from datetime import datetime, timedelta, timezone
    sh = timezone(timedelta(hours=8)); now = datetime.now(sh); first = now.replace(day=1, hour=0, minute=0, second=0, microsecond=0)
    folder = Path(tempfile.mkdtemp(prefix='r58-charge-days-', dir='/var/tmp'))
    try:
        shutil.chown(folder, 'muse-gateway', 'muse-gateway'); folder.chmod(0o700)
        copy = folder / 'credit.sqlite'
        if ledger_sql(f"VACUUM INTO '{copy}';", timeout=900) is None: return {'error': 'the ledger copy failed'}
        shutil.chown(copy, 'muse-gateway', 'muse-gateway')
        count = sqlite_ro(copy, 'SELECT count(*) FROM charges;')
        r = subprocess.run([*AS_GATEWAY, NODE, '--no-warnings', '--input-type=module', '-e', CHARGE_DAYS_DRILL_JS, f'{LIVE_SUB}/credit-store.mjs',
                            f'{NEW_SUB}/credit-store.mjs', str(copy), str(int(first.timestamp() * 1000)), str(int(now.timestamp() * 1000))],
                           capture_output=True, text=True, timeout=1800, cwd=NEW_SUB, env={'PATH': '/usr/bin:/bin'})
        try: return {'charges': int(count) if count and count.isdigit() else None, **json.loads(r.stdout.strip().splitlines()[-1])}
        except (ValueError, IndexError): return {'error': clean(r.stderr or r.stdout or 'no output', 200)}
    finally: shutil.rmtree(folder, ignore_errors=True)


# The owner's saved 剧变 platform token (connector jubian), opened in memory from the live connector store as gen-image-catalog.mjs
# and the 剧变 sync do; never printed or written. argv: r58's muse-accounts folder, the owner's account id, then the drill.
OWNER_TOKEN_JS = ("const [dir,owner]=process.argv.slice(1,3);const fs=await import('node:fs');const {createDecipheriv}=await import('node:crypto');"
                  "const {DatabaseSync}=await import('node:sqlite');const raw=fs.readFileSync('/etc/muse/connector.key'),text=raw.toString('utf8').trim();"
                  "const key=raw.length===32?raw:/^[0-9a-fA-F]{64}$/.test(text)?Buffer.from(text,'hex'):Buffer.from(text,'base64');"
                  "const db=new DatabaseSync('/var/lib/muse/accounts/connectors/tokens.sqlite',{readOnly:true});"
                  "const row=db.prepare('SELECT iv,tag,sealed,state FROM connector_tokens WHERE account_id=? AND connector=?').get(owner,'jubian');db.close();"
                  "if(!row||row.state==='expired'){console.log(JSON.stringify({error:'no usable owner 剧变 token',state:row?.state??null}));process.exit(0);}"
                  "const d=createDecipheriv('aes-256-gcm',key,row.iv);d.setAAD(Buffer.from(owner+'\\n'+'jubian','utf8'));d.setAuthTag(row.tag);"
                  "const token=Buffer.concat([d.update(row.sealed),d.final()]).toString('utf8');"
                  "const {createJubianReads}=await import(dir+'/jubian-reads.mjs');const reads=createJubianReads({});")
CATALOG_DRILL_JS = OWNER_TOKEN_JS + (
    "const {parseImageCatalog}=await import(dir+'/gen-image-catalog.mjs');const started=Date.now();"
    "try{const {value,bytes}=await reads.imageCatalog(token);const specs=parseImageCatalog(value);const gpt=specs.filter(s=>s.model.startsWith('gpt-image'));"
    "console.log(JSON.stringify({ms:Date.now()-started,bytes,rows:new Set(specs.map(s=>s.model)).size,gptModels:[...new Set(gpt.map(s=>s.model))],"
    "gptSizes:[...new Set(gpt.map(s=>`${s.ratio} ${s.resolution} ${s.width}x${s.height}`))].sort()}));}"
    "catch(error){console.log(JSON.stringify({error:String(error?.kind??error?.name??'error'),status:error?.status??null}));}")
SUBTASK_DRILL_JS = OWNER_TOKEN_JS + (
    "const task=Number(process.argv[3]);const started=Date.now();"
    "try{const {value,bytes}=await reads.subtasks(token,task,1,20);const rows=value?.rows??[];"
    "console.log(JSON.stringify({ms:Date.now()-started,bytes,total:value?.total??null,rows:rows.length,fields:rows[0]?Object.keys(rows[0]).sort():[]}));}"
    "catch(error){console.log(JSON.stringify({error:String(error?.kind??error?.name??'error'),status:error?.status??null}));}")


def owner_token_drill(js, *extra):
    """Run one OWNER_TOKEN_JS drill with r58's code as root (the connector key file is root's). Returns its JSON line or {'error': ...}."""
    r = subprocess.run([NODE, '--no-warnings', '--input-type=module', '-e', js, NEW_SUB, OWNER_ID, *extra], capture_output=True, text=True,
                       timeout=120, cwd=NEW_SUB, env={'PATH': '/usr/bin:/bin'})
    try: return json.loads(r.stdout.strip().splitlines()[-1])
    except (ValueError, IndexError): return {'error': clean(r.stderr or r.stdout or 'no output', 200)}


def catalog_drill():
    """One read of 剧变's image catalogue with the owner's saved 剧变 sign-in through r58's jubian-reads.mjs and gen-image-catalog.mjs:
    the gpt-image rows and the sizes r58 would open (主脑 12-07: staging reads it once). Prints model ids and sizes only."""
    return owner_token_drill(CATALOG_DRILL_JS)


def subtask_drill():
    """One POST read of a video task's child results with the owner's saved 剧变 sign-in through r58's jubian-reads.mjs, on the
    owner's newest video task in the live jubian.sqlite (read only): whether it answers and which fields it returns (全链路线's
    shot-data step, the gateway's first POST to 剧变). Prints counts and field names only."""
    task = sqlite_ro(Path('/var/lib/muse/accounts/connectors/jubian.sqlite'),
                     f"SELECT task_id FROM jubian_tasks WHERE account_id='{OWNER_ID}' AND task_type=1 ORDER BY coalesce(created_at,0) DESC LIMIT 1;")
    if not task or not task.isdigit(): return {'error': 'no video task of the owner in jubian.sqlite', 'read': task}
    return {'task': int(task), **owner_token_drill(SUBTASK_DRILL_JS, task)}


# image-drill: real gpt-image-2.6-sunburst images at catalogue sizes through r58's jubian-gen.mjs with the live jubian key, read
# in memory from the model directory as search-drill does. Nobody is charged in Muse; 剧变 charges each image (flat ¥0.20 measured
# on 12-07). argv: r58's folder, the model file, then size triples ratio:resolution:WxH. Prints sizes, dimensions and usage only.
IMAGE_DRILL_JS = ("const [dir,file,...sizes]=process.argv.slice(1);const fs=await import('node:fs');const cfg=JSON.parse(fs.readFileSync(file,'utf8'));"
                  "const route=cfg.providers?.jubian;const key=route&&cfg.credentials?.[route.apiKeyEnv];"
                  "if(typeof key!=='string'||!key){console.log(JSON.stringify({error:'no jubian key'}));process.exit(0);}"
                  "const {createJubianGen}=await import(dir+'/jubian-gen.mjs');const gen=createJubianGen({key:()=>key});"
                  "const png=b=>b.length>24&&b.toString('latin1',1,4)==='PNG'?{w:b.readUInt32BE(16),h:b.readUInt32BE(20)}:null;const out=[];"
                  "for(const item of sizes){const [ratio,resolution,size]=item.split(':');const started=Date.now();"
                  "try{const r=await gen.images({model:'gpt-image-2.6-sunburst',protocol:'openai',prompt:'一只橘猫坐在窗台上看雨，写实风格',n:1,size});"
                  "const first=r.images?.[0];const dims=first?.b64?png(Buffer.from(first.b64,'base64')):null;"
                  "out.push({ratio,resolution,size,ms:Date.now()-started,images:r.images?.length??0,got:dims?`${dims.w}x${dims.h}`:first?.url?'url':null,usage:r.usage??null});}"
                  "catch(error){out.push({ratio,resolution,size,error:String(error?.kind??error?.name??'error'),status:error?.status??null});}}"
                  "console.log(JSON.stringify(out));")
IMAGE_DRILL_LIMIT_FEN = 200        # 主脑 12-07: quote first, stop when one image is above ¥2


def image_drill():
    """Real images for the sizes 主脑 asked staging to make (12-07: one 16:9, one 9:16 and one 2K, each quoted first and stopped above
    ¥2): the catalogue drill picks the sizes 剧变 lists, and gpt-image-2.6-sunburst's flat per-image price (IMAGE_FEN) is the quote."""
    if IMAGE_FEN['gpt-image-2.6-sunburst'] > IMAGE_DRILL_LIMIT_FEN: return {'error': 'quote above the drill limit'}
    cat = catalog_drill()
    sizes = {s.split(' ')[0] + ':' + s.split(' ')[1]: s.split(' ')[2] for s in cat.get('gptSizes', [])}
    want = [k for k in ('16:9:1K', '9:16:1K', '16:9:2K') if k in sizes]
    if not want: return {'error': 'the catalogue lists none of 16:9 1K, 9:16 1K, 16:9 2K', 'catalog': cat}
    r = subprocess.run([NODE, '--no-warnings', '--input-type=module', '-e', IMAGE_DRILL_JS, NEW_SUB, f'{MODELS}/model-config.json.native',
                        *[f'{k}:{sizes[k]}' for k in want]], capture_output=True, text=True, timeout=1200, cwd=NEW_SUB, env={'PATH': '/usr/bin:/bin'})
    try: return {'quoteFenEach': IMAGE_FEN['gpt-image-2.6-sunburst'], 'images': json.loads(r.stdout.strip().splitlines()[-1])}
    except (ValueError, IndexError): return {'error': clean(r.stderr or r.stdout or 'no output', 200)}


def main():
    mode = sys.argv[1] if len(sys.argv) > 1 else ''
    if mode == 'local-trial': return local_trial()
    modes = {'check': check, 'mode': set_mode, 'stage': stage, 'stage-check': stage_check, 'stage-stop': stage_stop, 'set-password': set_password,
             'console-refresh': console_refresh, 'reset-probe': reset_probe, 'asr-cap': asr_cap,
             'lock-drill': lambda: print(json.dumps(lock_drill(release=sys.argv[2] if len(sys.argv) > 2 else 'r58'))),
             'stop-drill': lambda: print(json.dumps(stop_drill(release=sys.argv[2] if len(sys.argv) > 2 else 'r58'))),
             'tos-drill': lambda: print(json.dumps(tos_drill())),
             'search-drill': lambda: print(json.dumps(search_drill(), ensure_ascii=False)),
             'charge-days-drill': lambda: print(json.dumps(charge_days_drill())),
             'catalog-drill': lambda: print(json.dumps(catalog_drill(), ensure_ascii=False)),
             'subtask-drill': lambda: print(json.dumps(subtask_drill(), ensure_ascii=False)),
             'image-drill': lambda: print(json.dumps(image_drill(), ensure_ascii=False)),
             'token': make_token, 'grant': grant,
             'activate': activate, 'after': after, 'undo': undo}
    if mode not in modes: sys.exit(__doc__)
    if os.geteuid() != 0: sys.exit('STOP: run as root')
    modes[mode]()


if __name__ == '__main__': main()
