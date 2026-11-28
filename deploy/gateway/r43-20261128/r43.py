"""Gateway switch r42 -> r43: a supplier out of money answers 503 upstream_unavailable with Retry-After: 3600, 剧变's request id
 stays with the attempt it belongs to, a damaged feedback record is skipped at start instead of stopping the gateway, and a 剧壳
 drama is created once per request id (PUT .../drama-shell/creates/<id>, recorded in creates.sqlite beside the connector databases)
 (commit 75ff437b25); the 剧壳 import fixes in that commit reach the import through its own timer (shell-import-timer.py), not through
 this release. Studio runs from r43's own copy: MUSE_STUDIO_CONFIG names <r43>/studio-config.json, r23's settings with r43's
 backend and web roots, and the backend's node_modules is a real copy of r5's. The retired MUSE_FEEDBACK_AI_CONFIG is unset, and
 activate moves its file into /root/retired-20261128/. Root, on the server. The r40, r41, r41.1 and r42 drop-ins stay (r42's holds
 the six public models); r43 adds one drop-in after them.
 r43.py check | stage | stage-check | stage-stop | activate [--accept-stage-failures] | after | undo [--dry-run]
 stage-check runs every r42 check, with the 剧壳 create through PUT .../creates/<id> and its state, plus studio-config: r43's Studio
 settings through the release's own loader as muse-gateway, with better-sqlite3 opening an in-memory database in the gateway's node
 and in the Studio node.
Env files are parsed for NAMES only; values reach the gateway only through systemd. Never prints a secret, an env value,
a token, a signed URL, feedback text or a Studio setting other than its paths, and never opens the connector key file or the
feedback AI file. Never modifies the r42 release or any earlier drop-in."""
import base64, errno, fcntl, sqlite3, glob, hashlib, http.client, json, os, pwd, re, shutil, signal, socket, stat, subprocess, sys, time, urllib.error, urllib.request
from datetime import datetime
from pathlib import Path
from urllib.parse import parse_qsl, urlsplit

COMMIT = '75ff437b254d8abf7e9b8c1eea3b6a7d64911fb1'
OPS = Path('/opt/muse/platform/operations/gateway-r43-20261128')
UNIT, PORT, HOST, ORIGIN = 'muse-minimal-accounts.service', 19389, 'muse.aigc-pipeline.cn', 'https://muse.aigc-pipeline.cn'
D = Path('/etc/systemd/system/muse-minimal-accounts.service.d')
R38_DROPIN = D / 'zzzzzzzzz-r38-20261126.conf'
R40_DROPIN = D / 'zzzzzzzzzzzz-r40-20261127.conf'    # twelve z; stays installed and supplies every r40 setting
R41_DROPIN = D / 'zzzzzzzzzzzzz-r41-20261128.conf'    # thirteen z; stays and supplies the connector key credential
R411_DROPIN = D / 'zzzzzzzzzzzzzz-r41.1-20261128.conf'  # fourteen z; stays and supplies the connector bases and allowance
R42_DROPIN = D / 'zzzzzzzzzzzzzzz-r42-20261128.conf'    # fifteen z; stays and supplies the six public models
OURS = D / 'zzzzzzzzzzzzzzzz-r43-20261128.conf'         # sixteen z: after r42's
# Live since r42's activation on 2026-11-28: r38's drop-in, Codex's two feedback drop-ins, r40's, r41's, r41.1's and r42's, in that order.
LIVE_DROPINS = ['zzzzzzzzzz-feedback-inbox-20261127.conf', 'zzzzzzzzzzz-feedback-files-20261127.conf', R40_DROPIN.name, R41_DROPIN.name, R411_DROPIN.name,
                R42_DROPIN.name]
LIVE_RELEASE = '/opt/muse/platform/releases/20261128-r42'
R, SUB = '/opt/muse/platform/releases', 'gateway/services/muse-accounts'
R42 = f'{LIVE_RELEASE}/{SUB}'
RELEASE = Path(f'{R}/20261128-r43'); R43 = f'{RELEASE}/{SUB}'
MANIFEST, OPS_MANIFEST = RELEASE / 'r43-manifest.sha256', OPS / 'r43-manifest.sha256'
NODE = '/opt/muse/runtime/node-v22.22.0-linux-x64/bin/node'
B = Path('/var/lib/muse/accounts/jubian-switch-20261120'); M26 = B / 'models-1126'
M27 = B / 'models-1128'; M27_ENV = M27 / 'release.env'      # owner 11-28: the six public models; written by make-models-1128.py (models-1127 unused)
ENV_FILES = ['/etc/muse/production.env', '/etc/muse/deepseek-official-20261029.env', '/etc/muse/context-window1m-20261030.env',
             str(B / 'models-1123b/release.env'), str(B / 'models-1125/release.env'), str(M26 / 'release.env')]
GEN_ENV = Path('/etc/muse/gateway-gen.env')
GEN_NAMES = ['FW_MEDIAKIT_API_KEY', 'FW_MEDIAKIT_RESOLUTION', 'FW_MEDIAKIT_SCENE', 'FW_TOS_ACCESS_KEY_ID', 'FW_TOS_ACCESS_KEY_SECRET',
             'FW_TOS_BUCKET', 'FW_TOS_REGION', 'FW_TOS_ENDPOINT', 'FW_TOS_PUBLIC_ENDPOINT']        # = move-gen-keys.py NAMES
GEN_REQUIRED = {'FW_MEDIAKIT_API_KEY', 'FW_TOS_ACCESS_KEY_ID', 'FW_TOS_ACCESS_KEY_SECRET', 'FW_TOS_BUCKET'}
# r40 refuses to start with any of these (gateway.mjs, before anything opens); the drop-in unsets them.
UNSET = ['MUSE_DESKTOP_MODEL_TRANSPORT', 'MUSE_ZHIPU_DIRECT_TOKEN_MS', 'MUSE_ZHIPU_DIRECT_REQUEST_MS', 'MUSE_ZHIPU_DIRECT_CHECK_MS',
         'MUSE_ZHIPU_DIRECT_GRACE_MS', 'MUSE_USAGE_RATE_PER_MINUTE', 'MUSE_DESKTOP_MODEL_MAX_ACTIVE', 'MUSE_DESKTOP_MODEL_MAX_TOTAL']
# r43's drop-in also unsets this one: no gateway reads it (r42 did not either); its own drop-in, zzzz-feedback-20261119.conf, stays.
RETIRED = ['MUSE_FEEDBACK_AI_CONFIG']
HEAP_MB, USER = 24576, 'muse-gateway'
BLOCKED = Path('/var/lib/muse-console/quota/blocked.json'); VIEWERS = Path('/var/lib/muse-console/access/viewers.json')
STATE, STAGE_RECORD, STAGING_JSON = OPS / 'active.json', OPS / 'stage-check.json', OPS / 'staging.json'
# staging
SUNIT, SPORT, SMODEL_PORT = 'muse-r43-staging.service', 19395, 19396
S = Path('/var/lib/muse/staging-r43'); SENV = OPS / 'staging'; PROBE_DIR = OPS / 'probe'
S_SESSION, S_BLOCKED, S_VIEWERS = S / 'test-session.json', S / 'console/quota/blocked.json', S / 'console/access/viewers.json'
# Empty is refused at start for these three (only an absent name turns them off), so staging unsets them.
STAGE_UNSET = UNSET + RETIRED + ['MUSE_STUDIO_CONFIG', 'MUSE_PRODUCTION_APPROVAL_CONFIG', 'MUSE_NATIVE_JUBIAN_ADMISSION_CONFIG']
# Live sets these to its own state or services; staging empties or unsets them (or points the runtime socket nowhere).
STAGE_OFF = ['MUSE_ADMIN_ROOT', 'MUSE_ASR_CONFIG', 'MUSE_KB_VAULT', 'MUSE_KB_USER_ROOT', 'MUSE_COMPANY_CLI_CONFIG', 'MUSE_PRODUCTION_BOARD_CONFIG',
             'MUSE_PRODUCTION_BOARD_DB', 'MUSE_YUNYING_BOOTSTRAP_FILE', 'MUSE_RUNTIME_SOCKET', 'MUSE_STUDIO_CONFIG', 'MUSE_PRODUCTION_APPROVAL_CONFIG',
             'MUSE_NATIVE_JUBIAN_ADMISSION_CONFIG']
CRED_LIVE, CRED_STAGE = '/run/credentials/muse-minimal-accounts.service/', '/run/credentials/muse-r43-staging.service/'
# r41: the connector key. The owner makes it (32 random bytes, root:root 0600); systemd hands it to the gateway through LoadCredential.
# This script only lstat()s it (owner, group, mode, size) and never opens it.
CKEY, CKEY_ID = Path('/etc/muse/connector.key'), 'connector-key'
CKEY_ENV_LIVE = f'MUSE_CONNECTOR_KEY_FILE={CRED_LIVE}{CKEY_ID}'
# r41.1: explicit connector bases. Neither host serves a usable https on 11-28 (nexus: certificate for *.youxuan2.cn; 剧壳: 443 refused).
# The owner accepted plain http for both on 2026-11-28 (「认可明文，照开」, via 主脑); activate takes --allow-plaintext=nexus,drama-shell.
# Without it the named connector uses its https base, which fails at TLS today and so never sends a token.
HTTPS_BASES = {'nexus': 'https://nexus.tjhaozew.top/prod-api', 'drama-shell': 'https://drama-web.jubianai.net/api/v1'}
HTTP_BASES = {'nexus': 'http://nexus.tjhaozew.top/prod-api', 'drama-shell': 'http://drama-web.jubianai.net/api/v1'}
BASE_ENV = {'nexus': 'MUSE_NEXUS_BASE', 'drama-shell': 'MUSE_DRAMA_SHELL_BASE'}
CKEY_SIZES = {32: 'raw 32 bytes', 33: 'raw 32 bytes + newline', 44: 'base64', 45: 'base64 + newline', 64: '64 hex', 65: '64 hex + newline'}
# r43: Studio from the release's own copy. MUSE_STUDIO_CONFIG (drop-in 99-muse-studio.conf) names r23's file today, whose backend
# reaches r5's node_modules through a link. r43-build.sh writes STUDIO_CONFIG as r23's settings with only backendRoot and webDistRoot
# moved into r43, and replaces r43's node_modules link with a checked copy of r5's. Removing r43's drop-in returns MUSE_STUDIO_CONFIG
# to r23's file. Both files are private: this script reads them only through the release's loader, as muse-gateway, and prints paths.
R23_STUDIO_CONFIG = f'{R}/20261115-r23-tool-finish/studio-config.json'
R5_MODULES = f'{R}/20261113-r5/studio/backend-node/node_modules'
STUDIO_CONFIG = RELEASE / 'studio-config.json'
STUDIO_ENV = f'MUSE_STUDIO_CONFIG={STUDIO_CONFIG}'
STUDIO_LOADER = f'{RELEASE}/gateway/integrations/localminidrama/cloud/config.mjs'
TENANTS = '/var/lib/muse/studio-tenants'    # the tenants' shared state; r43 keeps it where it is
LIVE_CONNECTORS = '/var/lib/muse/accounts/connectors'    # the live connector folder; staging must never write into it
# r43: the retired feedback AI setting's file holds a key. This script only lstat()s and renames it: it is never opened or copied.
FEEDBACK_AI = Path('/etc/muse/feedback-ai-20261119-r2.json')
RETIRED_DIR = Path('/root/retired-20261128'); RETIRED_AI = RETIRED_DIR / FEEDBACK_AI.name
CHAT_ROUTE, CHAT_MODEL = 'jubian', 'deepseek-v4.1-flash'
# Owner 11-28 (final): six models in this order, the first is the default; each with its role for Muse's model choice.
# gemini-3.8-flash (正常写作) is left out: 剧变 answered 503 「No available channel for model gemini-3.8-flash under group aistudio」
# twice on 11-28 00:59 and 01:02 after ~185 s. Add it back with MUSE_PUBLIC_MODEL_IDS/ROLES and one restart once 剧变 fixes it.
PUBLIC_ROLES = [('deepseek-v4.1-flash', '默认模型，日常通用'),
                ('deepseek-v4.1-flash-abliterated', '特殊工作，用户需要时自己切换'), ('kimi-k3.1-pro', '写代码'),
                ('kimi-k3.1-pro-highspeed', '写代码，更快'), ('gpt-6-astra', '最难的任务；较慢，每次起步约4000个token'),
                ('gpt-6.1-sol', '通用')]   # owner 11-28: chat is unlimited and counted in tokens, so sol joins without a price question
PUBLIC_IDS = [i for i, _ in PUBLIC_ROLES]
PUBLIC_ENV = 'MUSE_PUBLIC_MODEL_IDS=' + ','.join(PUBLIC_IDS)
ROLES_ENV = 'MUSE_PUBLIC_MODEL_ROLES=' + '|'.join(f'{i}={r}' for i, r in PUBLIC_ROLES)
# One tiny chat per public model through the gateway, each must echo its own name (剧变 adds dated suffixes).
CHAT_PROBES = [('jubian', i, True) for i in PUBLIC_IDS]
# Owner 11-28: Muse's own generation offers images only; video goes through the 剧变 connector for now. Listed, marked, never run.
VIDEO_IDS = ['doubao-seedance-2-0-260128', 'doubao-seedance-2-5-260628', 'doubao-seedance-2-0-fast-260128', 'doubao-seedance-2-5-flash-261115']
VIDEO_REASON = '视频生成暂不提供，请用剧变连接器'
UNAVAILABLE = ','.join(f'{i}={VIDEO_REASON}' for i in VIDEO_IDS)
STAGE_REFUSED_RATE = 3                                         # staging only, so the 429 path is reached in a few attempts
PNG = base64.b64decode('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=')

# Every environment name gateway.mjs and the modules it calls at startup read (db4db6637d), by what the process does with it.
STATE_PATHS = ['MUSE_ACCOUNTS_FILE', 'MUSE_SESSIONS_FILE', 'MUSE_USAGE_ROOT', 'MUSE_SESSION_ARCHIVES_ROOT', 'MUSE_MODEL_USAGE_FILE',
               'MUSE_GEN_DB', 'MUSE_BOT_TEAM_DB', 'MUSE_VOICE_SLOTS_DIR', 'MUSE_ADMIN_ROOT', 'MUSE_MODEL_CONFIG', 'MUSE_KB_VAULT',
               'MUSE_KB_USER_ROOT', 'MUSE_ASR_CONFIG', 'MUSE_COMPANY_CLI_CONFIG', 'MUSE_PRODUCTION_APPROVAL_CONFIG',
               'MUSE_NATIVE_JUBIAN_ADMISSION_CONFIG', 'MUSE_STUDIO_CONFIG', 'MUSE_PRODUCTION_BOARD_CONFIG', 'MUSE_PRODUCTION_BOARD_DB',
               'MUSE_YUNYING_BOOTSTRAP_FILE', 'MUSE_RUNTIME_SOCKET', 'MUSE_CONNECTORS_DIR']
READ_PATHS = ['MUSE_MODEL_SECRET', 'MUSE_KB_SECRET', 'MUSE_KB_DOCUMENT_GRANTS', 'MUSE_KB_PORTFOLIO_READERS', 'MUSE_FEISHU_LOGIN_CONFIG',
              'MUSE_WORKBENCH_LOGIN_CONFIG', 'MUSE_MARKET_CONFIG', 'MUSE_ADMIN_HOSTS', 'MUSE_DEEPSEEK_FLASH_ROUTING',
              'MUSE_GEN_MODELS_FILE', 'MUSE_LOGO_PATH', 'MUSE_MAINTENANCE_FILE', 'MUSE_QUOTA_BLOCKED_FILE', 'MUSE_GEN_VIEWERS_FILE', 'MUSE_CONNECTOR_KEY_FILE']
LISTEN = ['MUSE_PORT', 'MUSE_MODEL_PORT', 'MUSE_MODEL_HOST']
SWITCHES = {'MUSE_PUBLIC_ORIGIN', 'MUSE_WORKSPACE_MODE', 'MUSE_DESKTOP_MAX_DEVICES', 'MUSE_ACTIVITY_RATE_PER_MINUTE', 'MUSE_SESSION_TTL_MS',
            'MUSE_FEISHU_ORGANIZATION_SYNC', 'MUSE_FEISHU_ONLY_LOGIN', 'MUSE_FEISHU_ORG_SYNC_INTERVAL_MS', 'MUSE_OWNER_ACCOUNT_ID',
            'MUSE_ADMINISTRATOR_ROLES', 'MUSE_ENVIRONMENT', 'MUSE_DEV_ONLY_ADMIN', 'MUSE_COOKIE_NAME', 'MUSE_PUBLIC_MODEL_CATALOG',
            'MUSE_USAGE_QUERY_DAYS', 'MUSE_USAGE_ALL_ACCOUNTS_DAYS', 'MUSE_FEE_READ_RATE_PER_MINUTE', 'MUSE_NATIVE_JUBIAN_REQUEST_BYTES',
            'MUSE_NATIVE_JUBIAN_RATE_PER_MINUTE', 'MUSE_BOT_STATUS_TTL_MS', 'MUSE_CLOUD_BOT_DEVICE_ID', 'MUSE_MODEL_CONNECT_RETRIES',
            'MUSE_MODEL_CONNECT_RETRY_DELAY_MS', 'MUSE_MODEL_DNS_CACHE_MS', 'MUSE_NO_PUBLIC_IPV4', 'MUSE_QUOTA_STALE_OPEN', 'MUSE_GEN_THUMBS',
            'MUSE_GEN_JUBIAN_BASE_URL', 'FW_MEDIAKIT_BASE_URL', 'NODE_OPTIONS', 'MUSE_GEN_UNAVAILABLE', 'MUSE_DESKTOP_REFUSED_RATE_PER_MINUTE', 'MUSE_PUBLIC_MODEL_IDS', 'MUSE_PUBLIC_MODEL_ROLES',
            'MUSE_NEXUS_BASE', 'MUSE_DRAMA_SHELL_BASE', 'MUSE_CONNECTOR_PLAINTEXT_ALLOWED', 'MUSE_CONNECTOR_TIMEOUT_MS', 'MUSE_CONNECTOR_READS_PER_MINUTE', 'MUSE_CONNECTOR_WRITES_PER_MINUTE', 'MUSE_NEXUS_TODAY_CACHE_MS', 'MUSE_NEXUS_PAST_CACHE_MS'}
SWITCH_PREFIXES = ('MUSE_ARCHIVE_', 'MUSE_WEB_SEARCH_', 'MUSE_VOICE_SLOTS_', 'MUSE_ZHIPU_KEY_', 'MUSE_ZHIPU_QUEUE_')
NAME = re.compile(r'[A-Za-z_][A-Za-z0-9_]*')
def arg(name):
    for a in sys.argv[2:]:
        if a.startswith(name + '='): return a.split('=', 1)[1]
    return None
LOCK = [(n, v) for n, v in (('MUSE_OWNER_ACCOUNT_ID', arg('--owner-id')), ('MUSE_CLOUD_BOT_DEVICE_ID', arg('--cloud-device'))) if v is not None]
LOCK_FORMAT = {'MUSE_OWNER_ACCOUNT_ID': re.compile(r'[a-f0-9]{16}'),
               'MUSE_CLOUD_BOT_DEVICE_ID': re.compile(r'[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}')}   # = desktop-route.mjs uuid (lowercase)
FLAGS = {'activate': ('--accept-stage-failures',), 'undo': ('--dry-run',)}    # the cloud lock stays off
ALLOW = ['nexus', 'drama-shell']    # r41.1's drop-in: plain http accepted by the owner on 2026-11-28; r43 only checks it
def bases():
    """(name, value) pairs of the connector settings r41.1's drop-in writes."""
    out = [(BASE_ENV[c], HTTP_BASES[c] if c in ALLOW else HTTPS_BASES[c]) for c in ('nexus', 'drama-shell')]
    return out + ([('MUSE_CONNECTOR_PLAINTEXT_ALLOWED', ','.join(ALLOW))] if ALLOW else [])
PLAIN = re.compile(r'[A-Za-z0-9._:/+=@,-]*')


# ---- small helpers ----
def show(prop, unit=UNIT): return subprocess.check_output(['systemctl', 'show', unit, '-p', prop, '--value'], text=True).strip()
def cwd(pid):
    try: return os.readlink(f'/proc/{pid}/cwd')
    except OSError: return None
def rss(pid):
    try: t = open(f'/proc/{pid}/status').read(); return round(int(t.split('VmRSS:')[1].split()[0]) / 1048576, 2)
    except (OSError, IndexError, ValueError): return None
def sha(path):
    h = hashlib.sha256()
    with open(path, 'rb') as handle:
        for chunk in iter(lambda: handle.read(1 << 20), b''): h.update(chunk)
    return h.hexdigest()
def clean(line, n=200):
    """Journal or error text for printing: quoted snippets (JSON parse errors), query strings and long tokens are masked."""
    line = re.sub(r'"[^"]{0,400}"', '"…"', line); line = re.sub(r'\?[^\s"\']+', '?…', line)
    return re.sub(r'[A-Za-z0-9_+=-]{24,}', '<…>', line)[:n]
def reload(): subprocess.run(['systemctl', 'daemon-reload'], check=True)
def active(unit): return show('ActiveState', unit) in ('active', 'activating', 'reloading', 'deactivating')
def bus(prop, unit=UNIT):
    """One systemd Service property over D-Bus as JSON (exact strings, no shell quoting)."""
    path = '/org/freedesktop/systemd1/unit/' + ''.join(c if c.isascii() and c.isalnum() else f'_{ord(c):02x}' for c in unit)
    r = subprocess.run(['busctl', '--json=short', 'get-property', 'org.freedesktop.systemd1', path, 'org.freedesktop.systemd1.Service', prop],
                       capture_output=True, text=True)
    if r.returncode: raise RuntimeError(f'busctl {prop} exit {r.returncode}')
    return json.loads(r.stdout)['data']
def env_names(path):
    """Variable NAMES of an environment file, in order. Values are never kept."""
    names = []
    with open(path, encoding='utf-8', errors='replace') as handle:
        for line in handle:
            line = line.strip()
            if not line or line[0] in '#;': continue
            if line.startswith('export '): line = line[7:].lstrip()
            name, sep, _ = line.partition('=')
            name = name.strip()
            if sep and NAME.fullmatch(name) and name not in names: names.append(name)
    return names
def write_env(path, pairs, header):
    """Root-only environment file for a transient unit; values go to the file only."""
    lines = [f'# {header}']
    for name, value in pairs:
        if any(c in value for c in '\n\r\0'): sys.exit(f'STOP: {name} has a multi-line value; it cannot be copied into an environment file')
        lines.append(f'{name}={value}' if PLAIN.fullmatch(value) else '{}="{}"'.format(name, value.replace('\\', '\\\\').replace('"', '\\"')))
    fd = os.open(path, os.O_WRONLY | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW, 0o600)
    with os.fdopen(fd, 'w') as handle: handle.write('\n'.join(lines) + '\n')
def write(path, text):
    tmp = path.with_name(path.name + '.tmp'); tmp.write_text(text, encoding='utf-8'); os.chmod(tmp, 0o644); os.replace(tmp, path)
def mkdir_private(path, uid, gid):
    os.mkdir(path, 0o700); os.chown(path, uid, gid); os.chmod(path, 0o700)
def copy_private(src, dst, uid, gid):
    fd = os.open(dst, os.O_WRONLY | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW, 0o600)
    with os.fdopen(fd, 'wb') as out, open(src, 'rb') as inp:
        shutil.copyfileobj(inp, out); os.fchown(out.fileno(), uid, gid); os.fchmod(out.fileno(), 0o600)
def listening(port):
    out = subprocess.run(['ss', '-Hltn'], capture_output=True, text=True).stdout
    return any(len(f) >= 4 and f[3].endswith(f':{port}') for f in (line.split() for line in out.splitlines()))
def login_status(port):
    c = http.client.HTTPConnection('127.0.0.1', port, timeout=2)
    try: c.request('GET', '/login', headers={'Host': HOST}); r = c.getresponse(); r.read(); return r.status
    except (OSError, http.client.HTTPException): return None
    finally: c.close()
def unit_pairs(entries, rewrite=False):
    """The unit's own Environment= entries (NODE_OPTIONS left out), for a sandbox that must see what the live unit sees."""
    out = []
    for entry in entries:
        name, sep, value = entry.partition('=')
        if sep and NAME.fullmatch(name) and name != 'NODE_OPTIONS': out.append((name, value.replace(CRED_LIVE, CRED_STAGE) if rewrite else value))
    return out
def manifest_digest():
    return sha(MANIFEST) if MANIFEST.is_file() else None
def connector_key_status():
    """(ok, text) for the owner-made key file from lstat() alone: a regular file, root:root, 0600, a size that can hold a 32-byte key."""
    try: st = os.lstat(CKEY)
    except FileNotFoundError: return False, f'{CKEY}: absent (the owner creates it; staging uses its own temporary key)'
    mode = stat.S_IMODE(st.st_mode)
    if not stat.S_ISREG(st.st_mode): return False, f'{CKEY}: not a regular file'
    if st.st_uid != 0 or st.st_gid != 0 or mode != 0o600: return False, f'{CKEY}: must be root:root 0600 (is uid {st.st_uid} gid {st.st_gid} mode {mode:o})'
    if st.st_size not in CKEY_SIZES: return False, f'{CKEY}: {st.st_size} bytes cannot hold a 32-byte key (raw, base64 or hex)'
    return True, f'{CKEY}: root:root 0600, {st.st_size} bytes ({CKEY_SIZES[st.st_size]}); contents never read'
def entry_state(path):
    """(kind, owner, mode, bytes) of a path from lstat() alone, or None when absent; the file itself is never opened."""
    try: st = os.lstat(path)
    except FileNotFoundError: return None
    kind = 'link' if stat.S_ISLNK(st.st_mode) else 'folder' if stat.S_ISDIR(st.st_mode) else 'file' if stat.S_ISREG(st.st_mode) else 'other'
    try: owner = pwd.getpwuid(st.st_uid).pw_name
    except KeyError: owner = str(st.st_uid)
    return kind, owner, f'{stat.S_IMODE(st.st_mode):04o}', st.st_size
def described(state): return f'{state[0]} {state[1]} {state[2]}, {state[3]} B' if state else 'absent'
def studio_links():
    """(links under r43's studio/, those that leave the release or point nowhere), by lstat while walking the tree."""
    top, real, n, bad = RELEASE / 'studio', os.path.realpath(RELEASE), 0, []
    if os.path.islink(top): return 1, ['studio']
    for here, dirs, files in os.walk(top):
        for name in dirs + files:
            path = os.path.join(here, name)
            if not os.path.islink(path): continue
            n += 1; target = os.path.realpath(path)
            if not os.path.exists(path) or not (target == real or target.startswith(real + os.sep)): bad.append(os.path.relpath(path, RELEASE))
    return n, bad


def sandbox(name, code, *, env_files=(), environment=(), unset=(), network=False, rw=(), timeout=90, creds=()):
    """Run Node code (given on stdin, never on the command line) as muse-gateway in a transient unit:
    read-only file system except `rw`, private /tmp, no network unless asked. Returns (exit code, stdout, stderr)."""
    cmd = ['systemd-run', '--quiet', '--wait', '--pipe', '--collect', f'--unit=muse-r43-{name}-{os.getpid()}', f'--working-directory=/',
           '-p', f'User={USER}', '-p', 'ProtectSystem=strict', '-p', 'PrivateTmp=yes', '-p', 'NoNewPrivileges=yes',
           '-p', f'RuntimeMaxSec={timeout}', '-p', 'MemoryMax=2G']
    if not network: cmd += ['-p', 'PrivateNetwork=yes']
    for path in rw: cmd += ['-p', f'ReadWritePaths={path}']
    for path in env_files: cmd += ['-p', f'EnvironmentFile={path}']
    for entry in environment: cmd += ['-p', 'Environment="' + entry.replace('\\', '\\\\').replace('"', '\\"') + '"']   # quoted: values may hold spaces
    for var in unset: cmd += ['-p', f'UnsetEnvironment={var}']
    for cid, path in creds: cmd += ['-p', f'LoadCredential={cid}:{path}']
    cmd += [NODE, '--input-type=module']
    r = subprocess.run(cmd, input=code, capture_output=True, text=True, timeout=timeout + 30)
    return r.returncode, r.stdout, r.stderr


# r43's own startup validators, run with the exact environment r43 will get. Prints names, booleans and counts only.
PROBE_JS = r"""
import {readFile,stat} from 'node:fs/promises';
import {dirname,resolve} from 'node:path';
import {pathToFileURL} from 'node:url';
const DIR=__DIR__,env=process.env;
const mod=name=>import(pathToFileURL(DIR+'/'+name).href);
const why=error=>error instanceof SyntaxError?'invalid JSON':String(error?.message??error).replace(/"[^"]*"/g,'"…"').replace(/\s+/g,' ').slice(0,160);
const say=value=>console.log(JSON.stringify(value));
async function step(item,fn){try{say({item,ok:true,...(await fn())});}catch(error){say({item,ok:false,error:why(error)});}}
const readJson=async file=>JSON.parse(await readFile(file,'utf8'));
const REFUSED=['MUSE_DESKTOP_MODEL_MAX_ACTIVE','MUSE_DESKTOP_MODEL_MAX_TOTAL','MUSE_ZHIPU_DIRECT_TOKEN_MS','MUSE_ZHIPU_DIRECT_REQUEST_MS','MUSE_ZHIPU_DIRECT_CHECK_MS','MUSE_ZHIPU_DIRECT_GRACE_MS','MUSE_USAGE_RATE_PER_MINUTE'];
let gateway,feishu;
await step('refused-names',async()=>{const left=REFUSED.filter(name=>env[name]!==undefined);if(env.MUSE_DESKTOP_MODEL_TRANSPORT!==undefined&&env.MUSE_DESKTOP_MODEL_TRANSPORT!=='relay')left.push('MUSE_DESKTOP_MODEL_TRANSPORT');if(left.length)throw Error('the gateway would refuse to start; still set: '+left.join(' '));return {};});
await step('import-gateway',async()=>{gateway=await mod('gateway.mjs');return {};});
await step('feishu-login',async()=>{
 const {loadFeishuLoginConfig}=await mod('feishu-login.mjs');
 const config=await loadFeishuLoginConfig(env.MUSE_FEISHU_LOGIN_CONFIG,{publicOrigin:env.MUSE_PUBLIC_ORIGIN||'https://muse.aigc-pipeline.cn',environment:env.MUSE_ENVIRONMENT||(env.MUSE_DEV_ONLY_ADMIN==='true'?'development':'production')});
 feishu=gateway.applyFeishuOrganizationSync(config,env.MUSE_FEISHU_ORGANIZATION_SYNC);
 const {resolveFeishuOnlyLogin}=await mod('auth-policy.mjs');resolveFeishuOnlyLogin(env.MUSE_FEISHU_ONLY_LOGIN,!!feishu);
 return {configured:!!feishu,customApp:feishu?feishu.appType==='custom':null,scopesAtSignIn:feishu?feishu.organizationSync!==false:null};
});
await step('market',async()=>{
 const file=env.MUSE_MARKET_CONFIG;if(file===undefined||file==='')return {configured:false};
 const {marketPolicyDefaults}=await mod('market-proxy.mjs');
 const required=['upstream','secretFile','archiveBytes','requestTimeoutMs'],accepted=[...required,...Object.keys(marketPolicyDefaults)];
 const value=await readJson(file);
 const fields=value&&typeof value==='object'&&!Array.isArray(value)?Object.keys(value):[];
 let load;try{const {loadMarket}=await mod('market.mjs');const market=await loadMarket(env);await market?.close?.();load='ok';}catch(error){load='failed: '+why(error);}
 return {configured:true,fields,accepted,unknown:fields.filter(key=>!accepted.includes(key)),missing:required.filter(key=>!fields.includes(key)),load};
});
await step('quota-viewers',async()=>{
 const {resolveGenAccessOptions}=await mod('gen-access.mjs');const options=resolveGenAccessOptions(env);
 const look=async(file,count)=>{try{const value=await readJson(file);return {state:'read',...count(value),ageMin:Number.isSafeInteger(value?.generated_at)?Math.round((Date.now()-value.generated_at)/60000):null};}
  catch(error){return {state:error?.code==='ENOENT'?'absent':error?.code==='EACCES'?'not readable by muse-gateway':'invalid ('+why(error)+')'};}};
 return {staleOpen:options.staleOpen,
  stopList:{defaultPath:options.blockedFile==='/var/lib/muse-console/quota/blocked.json',...await look(options.blockedFile,value=>({accounts:Array.isArray(value?.blocked)?value.blocked.length:null}))},
  viewers:{defaultPath:options.viewersFile==='/var/lib/muse-console/access/viewers.json',...await look(options.viewersFile,value=>({all:Array.isArray(value?.all)?value.all.length:null,viewers:value?.sees&&typeof value.sees==='object'?Object.keys(value.sees).length:null}))}};
});
await step('gen',async()=>{
 const {resolveGenConfig,validateGenModels,applyGenUnavailable,DEFAULT_GEN_MODELS}=await mod('gen-relay.mjs');
 const accountFile=resolve(env.MUSE_ACCOUNTS_FILE||'/var/lib/muse/accounts.json');
 const config=resolveGenConfig(env,{accountFile});
 const table=validateGenModels(applyGenUnavailable(config.modelsFile?await readJson(config.modelsFile):DEFAULT_GEN_MODELS,config.unavailable??new Map()));
 const unavailable=[...table.image.models.values(),...table.video.models.values()].filter(m=>m.unavailable).map(m=>m.id);
 const {loadTosConfig}=await mod('tos-client.mjs'),{loadMediaKitConfig}=await mod('volc-mediakit.mjs');
 let mediakit;try{mediakit=!!loadMediaKitConfig(env);}catch(error){mediakit='invalid: '+why(error);}
 let dbDir;try{dbDir=(await stat(dirname(config.dbFile))).isDirectory()?'present':'not a directory';}catch(error){dbDir=error?.code==='ENOENT'?'absent (created at start)':'not reachable by muse-gateway';}
 return {accountDirIsLive:dirname(accountFile)==='/var/lib/muse/accounts',db:env.MUSE_GEN_DB?'set by MUSE_GEN_DB':'default, beside the account file',dbDir,
  modelsFile:!!config.modelsFile,unavailable,thumbs:config.thumbs,storage:!!loadTosConfig(env),mediakit,jubianBase:config.jubianBaseUrl==='https://gw.jubianai.net'?'default':'set by MUSE_GEN_JUBIAN_BASE_URL'};
});
await step('settings',async()=>{
 const {resolvePublicModelCatalog}=await mod('public-model-catalog.mjs');resolvePublicModelCatalog(env);
 const {resolveSessionTtlMs}=await mod('session-store.mjs');resolveSessionTtlMs(env);
 const {resolveModelKeyPoolPolicy}=await mod('model-key-pool.mjs');resolveModelKeyPoolPolicy(env);
 const {resolveOwnerId}=await mod('administrators.mjs');const owner=resolveOwnerId(env.MUSE_OWNER_ACCOUNT_ID,()=>{});
 const {resolveVoiceSlotOptions}=await mod('voice-slots.mjs');const voice=resolveVoiceSlotOptions({MUSE_VOICE_SLOTS_DIR:'/default',...env});
 const interval=Number(env.MUSE_FEISHU_ORG_SYNC_INTERVAL_MS??900000);if(!Number.isSafeInteger(interval)||interval<60000||interval>86400000)throw Error('Invalid Feishu organization sync interval');
 const {loadWorkbenchClients}=await mod('workbench-login.mjs');const workbench=await loadWorkbenchClients(env.MUSE_WORKBENCH_LOGIN_CONFIG);
 const mode=env.MUSE_WORKSPACE_MODE||'desktop';if(!['cloud','desktop'].includes(mode))throw Error('Invalid workspace mode');
 return {owner:!!owner,cloudWorkspace:mode==='cloud',workbenchLogin:!!workbench,flashRouting:env.MUSE_DEEPSEEK_FLASH_ROUTING!==undefined,modelRelayPort:env.MUSE_MODEL_PORT!==undefined,
  botTeam:env.MUSE_BOT_TEAM_DB===undefined?'on, beside the account file':env.MUSE_BOT_TEAM_DB===''?'off':'on, MUSE_BOT_TEAM_DB',
  voiceSlots:env.MUSE_VOICE_SLOTS_DIR===undefined?'on, beside the account file':voice?'on, MUSE_VOICE_SLOTS_DIR':'off'};
});
await step('public-models',async()=>{
 const {missingPublicModels,resolvePublicModelIds}=await mod('public-model-catalog.mjs');const PUBLIC_MODEL_IDS=resolvePublicModelIds(env);
 const doc=await readJson(env.MUSE_MODEL_CONFIG+'.native');const missing=missingPublicModels({providers:doc.providers},PUBLIC_MODEL_IDS);
 if(missing.length)throw Error('the model directory lacks '+missing.join(' '));
 return {directory:env.MUSE_MODEL_CONFIG.split('/').slice(-2,-1)[0],ids:PUBLIC_MODEL_IDS};
});
await step('cloud-lock',async()=>{
 const owner=env.MUSE_OWNER_ACCOUNT_ID,device=env.MUSE_CLOUD_BOT_DEVICE_ID;
 if(owner===undefined&&device===undefined)return {set:false};
 const {createDesktopRelay}=await mod('desktop-relay.mjs');
 createDesktopRelay({store:{},validSession:()=>false,publicOrigin:'https://muse.aigc-pipeline.cn',...owner!==undefined&&device!==undefined?{cloudDevice:{deviceId:device,ownerAccountId:owner}}:{}}).close();
 const accounts=await readJson(resolve(env.MUSE_ACCOUNTS_FILE||'/var/lib/muse/accounts.json'));
 const list=Array.isArray(accounts?.accounts)?accounts.accounts:Array.isArray(accounts)?accounts:Object.values(accounts?.accounts??{});
 return {set:true,ownerKnown:list.some(account=>account?.id===owner)};
});
await step('connectors',async()=>{
 const {resolveConnectorOptions}=await mod('connectors-http.mjs');
 const options=resolveConnectorOptions(env,dirname(resolve(env.MUSE_ACCOUNTS_FILE||'/var/lib/muse/accounts.json')));
 return {dir:options.dir,keyFile:options.keyFile===undefined?'unset':options.keyFile.startsWith('/run/credentials/')?'credential':'set',
  nexus:new URL(options.nexusBase).protocol,shell:new URL(options.shellBase).protocol,plaintextAllowed:options.plaintextAllowed,
  readsPerMinute:options.readsPerMinute};
});
await step('asr',async()=>{
 const file=env.MUSE_ASR_CONFIG;if(!file)return {configured:false};
 const info=await stat(file);if(!info.isFile()||(info.mode&0o077)!==0)throw Error('MUSE ASR configuration file must be private');
 const {resolveAsrConfig}=await mod('asr-service.mjs');const config=resolveAsrConfig(await readJson(file));
 return {configured:true,resources:config.resources.length,storageKind:config.storageKind,providerKind:config.providerKind};
});
say({item:'done'});
"""

# Test account and session for staging, written with the gateway's own store.mjs / session-store.mjs before the staging process starts.
ACCOUNT_JS = r"""
import {pathToFileURL} from 'node:url';import {randomBytes} from 'node:crypto';import {writeFile} from 'node:fs/promises';
const [dir,accountsFile,sessionsFile,out]=__ARGS__;
const {openStore}=await import(pathToFileURL(dir+'/store.mjs').href);
const {openSessionStore}=await import(pathToFileURL(dir+'/session-store.mjs').href);
const store=await openStore(accountsFile);
const account=await store.create('r43stage',randomBytes(24).toString('base64url'));
const sessions=await openSessionStore(sessionsFile);
const token=await sessions.issue({id:account.id,revision:account.revision,expiry:Date.now()+24*3600*1000});
await sessions.flush();
await writeFile(out,JSON.stringify({accountId:account.id,token}),{mode:0o600,flag:'wx'});
console.log(JSON.stringify({accountId:account.id}));
"""

# r43's Studio settings through the release's own loader (gateway/integrations/localminidrama/cloud/config.mjs), as muse-gateway: the
# loader's checks, r23's settings apart from the two roots, js-yaml and better-sqlite3 from the backend, and an in-memory database in
# the gateway's node (Studio usage reads tenant databases in the gateway) and in the Studio node (each tenant worker). Prints paths and
# results only, never another setting.
STUDIO_JS = r"""
import {pathToFileURL} from 'node:url';import {createRequire} from 'node:module';import {join} from 'node:path';import {execFileSync} from 'node:child_process';
const [loader,file,live]=__ARGS__;
const why=error=>error instanceof SyntaxError?'invalid JSON':[error?.code,error?.path??error?.message??String(error)].filter(Boolean).join(' ').replace(/"[^"]*"/g,'"…"').replace(/\s+/g,' ').slice(0,160);
const out={loaded:false};
try{
 const {loadStudioConfig}=await import(pathToFileURL(loader).href);
 const config=await loadStudioConfig(file);out.loaded=true;
 for(const key of ['backendRoot','webDistRoot','tenantRoot','nodeExecutable'])out[key]=config[key];
 const others=({backendRoot,webDistRoot,...rest})=>JSON.stringify(rest);
 try{out.sameAsLive=others(config)===others(await loadStudioConfig(live));}catch(error){out.sameAsLive='r23 file: '+why(error);}
 const require=createRequire(join(config.backendRoot,'package.json'));
 try{require('js-yaml');out.yaml=true;}catch(error){out.yaml=why(error);}
 let Database;try{Database=require('better-sqlite3');out.sqliteModule=true;}catch(error){out.sqliteModule=why(error);}
 if(Database){
  try{new Database(':memory:').close();out.sqliteGateway=true;}catch(error){out.sqliteGateway=why(error);}
  try{execFileSync(config.nodeExecutable,['-e',"const D=require(process.argv[1]);new D(':memory:').close()",require.resolve('better-sqlite3')],{stdio:['ignore','ignore','pipe'],timeout:60000});out.sqliteWorker=true;}
  catch(error){out.sqliteWorker='exit '+error.status+': '+why({message:String(error.stderr??'').split('\n').find(line=>/Error/.test(line))??error.message});}
 }
}catch(error){out.error=why(error);}
console.log(JSON.stringify(out));
"""
def studio_check():
    """(every check passed, the settings are r43's and the gateway can start with them, text with paths and results only)."""
    rc, out, err = sandbox('studio', STUDIO_JS.replace('__ARGS__', json.dumps([STUDIO_LOADER, str(STUDIO_CONFIG), R23_STUDIO_CONFIG])), timeout=120)
    d = {}
    for line in out.splitlines():
        try: value = json.loads(line)
        except ValueError: continue
        if isinstance(value, dict): d = value
    if not d: return False, False, f'no result (exit {rc}): ' + ' | '.join(clean(l, 120) for l in err.splitlines()[-2:])
    if d.get('loaded') is not True: return False, False, f'the loader refuses {STUDIO_CONFIG}: {d.get("error")}'
    want = {'backendRoot': f'{RELEASE}/studio/backend-node', 'webDistRoot': f'{RELEASE}/studio/frontweb/dist', 'tenantRoot': TENANTS}
    wrong = [f'{k} {d.get(k)}' for k, v in want.items() if d.get(k) != v]
    start = not wrong and d.get('sameAsLive') is True and d.get('yaml') is True
    every = start and all(d.get(k) is True for k in ('sqliteModule', 'sqliteGateway', 'sqliteWorker'))
    text = (f'backend {d.get("backendRoot")}, web {d.get("webDistRoot")}, tenants {d.get("tenantRoot")}, Studio node {d.get("nodeExecutable")}; '
            f'other settings as in r23\'s file: {d.get("sameAsLive")}; js-yaml {d.get("yaml")}; better-sqlite3 {d.get("sqliteModule")}, in-memory '
            f'database in the gateway\'s node {d.get("sqliteGateway")} and in the Studio node {d.get("sqliteWorker")}' + (f'; not r43\'s: {", ".join(wrong)}' if wrong else ''))
    return every, start, text[:700]

# r42 stops at start on a damaged feedback record, which r43 skips and logs as "[muse-feedback] skipped damaged record <id>: <reason>",
# so undo first opens the live records with r42's own feedback store, as muse-gateway with the unit's environment, read-only.
R42_FEEDBACK_JS = r"""
import {dirname,join,resolve} from 'node:path';import {pathToFileURL} from 'node:url';
const {openFeedback}=await import(pathToFileURL(__DIR__+'/feedback.mjs').href);
const root=join(dirname(resolve(process.env.MUSE_ACCOUNTS_FILE||'/var/lib/muse/accounts.json')),'feedback');
try{const store=await openFeedback(root);console.log(JSON.stringify({ok:true,records:(await store.list({admin:true},{limit:1})).total}));}
catch(error){console.log(JSON.stringify({ok:false,error:error instanceof SyntaxError?'a record is not valid JSON':[error?.code,error?.path??error?.message].filter(Boolean).join(' ').replace(/"[^"]*"/g,'"…"').slice(0,160)}));}
"""
def r42_feedback():
    """(ok, text) of r42's feedback store opening the live records. Prints counts and error codes only, never feedback text."""
    try: unit_env, files = bus('Environment'), [('-' if skip else '') + p for p, skip in bus('EnvironmentFiles')]
    except (RuntimeError, ValueError, KeyError) as e: return False, f'cannot read the unit over D-Bus ({e})'
    shutil.rmtree(PROBE_DIR, ignore_errors=True); PROBE_DIR.mkdir(mode=0o700)
    try:
        pairs = [(n, v) for n, v in unit_pairs(unit_env) if n == 'MUSE_ACCOUNTS_FILE']    # the store's location is all this reads
        if pairs:
            write_env(PROBE_DIR / 'unit-environment.env', pairs, 'copy of the unit Environment= entries for the r42 feedback check; removed after it')
            files.insert(0, str(PROBE_DIR / 'unit-environment.env'))
        rc, out, err = sandbox('feedback', R42_FEEDBACK_JS.replace('__DIR__', json.dumps(R42)), env_files=files, unset=UNSET)
    finally:
        shutil.rmtree(PROBE_DIR, ignore_errors=True)
    d = {}
    for line in out.splitlines():
        try: value = json.loads(line)
        except ValueError: continue
        if isinstance(value, dict): d = value
    if d.get('ok') is True: return True, f'opens {d.get("records")} records'
    return False, str(d.get('error')) if d else f'no result (exit {rc}): ' + ' | '.join(clean(l, 120) for l in err.splitlines()[-2:])


def classify(names):
    groups = {'state': [n for n in names if n in STATE_PATHS], 'read-only paths': [n for n in names if n in READ_PATHS],
              'gen keys': [n for n in names if n in GEN_NAMES], 'listen': [n for n in names if n in LISTEN], 'refused': [n for n in names if n in UNSET],
              'unset by r43': [n for n in names if n in RETIRED]}
    seen = {n for v in groups.values() for n in v}
    rest = [n for n in names if n not in seen]
    switches = [n for n in rest if n in SWITCHES or n.startswith(SWITCH_PREFIXES)]
    parts = [f'{k}: {" ".join(v)}' for k, v in groups.items() if v]
    return ' | '.join(parts + [f'other r43 settings: {len(switches)}', f'not read by r43: {len(rest) - len(switches)}'])


def manifest_check():
    """(ok, text): release manifest equals the ops copy, every listed file matches, nothing unlisted in muse-accounts."""
    if not MANIFEST.is_file() or not OPS_MANIFEST.is_file(): return False, 'manifest missing (r43-build.sh not run?)'
    if MANIFEST.read_bytes() != OPS_MANIFEST.read_bytes(): return False, 'the release manifest differs from the copy in the ops dir'
    try:
        if (RELEASE / 'SOURCE_COMMIT').read_text().strip() != COMMIT: return False, 'SOURCE_COMMIT is not ' + COMMIT[:10]
    except OSError: return False, 'SOURCE_COMMIT missing'
    rows = [line.split('  ', 1) for line in MANIFEST.read_text().splitlines() if line]
    bad = [p for h, p in rows if (RELEASE / p).is_symlink() or not (RELEASE / p).is_file() or sha(RELEASE / p) != h]
    listed, top, extra = {p for _, p in rows}, RELEASE / SUB, []
    for here, dirs, files in os.walk(top):
        dirs[:] = [d for d in dirs if not (Path(here) == top and d == 'node_modules')]
        extra += [p for p in (os.path.relpath(os.path.join(here, f), RELEASE) for f in files) if p not in listed]
    if bad or extra: return False, f'{len(bad)} files differ ({", ".join(bad[:5])}), {len(extra)} unlisted ({", ".join(extra[:5])})'
    return True, f'{len(rows)} files match, manifest {manifest_digest()[:16]}, commit {COMMIT[:10]}'


def console_report():
    """Root's view of the console files the gateway reads by default: presence, counts and age only."""
    print('== console files (default paths; counts only)')
    for label, path in (('stop list', BLOCKED), ('viewers', VIEWERS)):
        try: value = json.loads(path.read_text())
        except FileNotFoundError: print(f'  {label} {path}: absent'); continue
        except (OSError, ValueError) as e: print(f'  {label} {path}: unreadable or invalid ({type(e).__name__})'); continue
        value = value if isinstance(value, dict) else {}
        made = value.get('generated_at'); age = round((time.time() * 1000 - made) / 60000) if isinstance(made, int) else None
        if label == 'stop list':
            n = len(value['blocked']) if isinstance(value.get('blocked'), list) else None
            fresh = age is not None and age <= 10
            print(f'  {label} {path}: present, {n} accounts listed, generated {age} min ago; '
                  + (f'fresh: the gateway answers 402 quota_exhausted to these {n} accounts on generation submits; chat is never stopped'
                     if fresh else 'older than 10 min: the gateway treats it as empty while MUSE_QUOTA_STALE_OPEN is on (default)'))
        else:
            print(f'  {label} {path}: present, all {len(value["all"]) if isinstance(value.get("all"), list) else None}, '
                  f'viewers {len(value["sees"]) if isinstance(value.get("sees"), dict) else None}, generated {age} min ago (older than 60 min: owners only)')


def run_probe(unit_env, stop):
    print('== r43 settings probe (as muse-gateway, live env files + the r40, r41, r41.1, r42 and r43 drop-in settings; read-only, no network)')
    if not Path(R43, 'gateway.mjs').is_file(): stop('the r43 release is not built'); return
    shutil.rmtree(PROBE_DIR, ignore_errors=True); PROBE_DIR.mkdir(mode=0o700)
    files = list(ENV_FILES) + ([str(GEN_ENV)] if GEN_ENV.is_file() else []) + ([str(M27_ENV)] if M27_ENV.is_file() else [])
    # The drop-in sets these again; an env file would beat the -p Environment= values, so the live copies stay out of the probe.
    pairs = [(n, v) for n, v in unit_pairs(unit_env) if n not in {m for m, _ in LOCK} | {'MUSE_PUBLIC_MODEL_IDS', 'MUSE_PUBLIC_MODEL_ROLES'} | set(BASE_ENV.values()) | {'MUSE_CONNECTOR_PLAINTEXT_ALLOWED', 'MUSE_STUDIO_CONFIG'}]
    try:
        if pairs:
            write_env(PROBE_DIR / 'unit-environment.env', pairs, 'copy of the unit Environment= entries for the r43 probe; removed after it')
            files.insert(0, str(PROBE_DIR / 'unit-environment.env'))
        rc, out, err = sandbox('probe', PROBE_JS.replace('__DIR__', json.dumps(R43)), env_files=files,
                               environment=['MUSE_FEISHU_ORGANIZATION_SYNC=off', f'MUSE_GEN_UNAVAILABLE={UNAVAILABLE}', PUBLIC_ENV, ROLES_ENV, CKEY_ENV_LIVE, STUDIO_ENV] + [f'{n}={v}' for n, v in bases()] + [f'{n}={v}' for n, v in LOCK], unset=UNSET + RETIRED)
    finally:
        shutil.rmtree(PROBE_DIR, ignore_errors=True)
    items = {}
    for line in out.splitlines():
        try: d = json.loads(line)
        except ValueError: continue
        if not isinstance(d, dict) or not d.get('item'): continue
        items[d['item']] = d
        if d['item'] != 'done': print('  ' + json.dumps(d, ensure_ascii=False))
    if rc != 0 or 'done' not in items:
        stop(f'the r43 settings probe did not finish (exit {rc})')
        for line in err.splitlines()[-6:]: print('    ' + clean(line))
    for name, d in items.items():
        if d.get('ok') is False: stop(f'probe {name}: {d.get("error")}')
    f, m, g, q = items.get('feishu-login', {}), items.get('market', {}), items.get('gen', {}), items.get('quota-viewers', {})
    if f.get('scopesAtSignIn'): stop('Feishu sign-in would ask for contact scopes (MUSE_FEISHU_ORGANIZATION_SYNC=off did not take effect)')
    if m.get('configured') and (m.get('unknown') or m.get('missing') or m.get('load') != 'ok'):
        stop(f'market policy: unknown fields {m.get("unknown")}, missing {m.get("missing")}, load {m.get("load")} (accepted: {m.get("accepted")})')
    if g and not g.get('storage'): stop('TOS settings incomplete in the r43 environment: generation storage would be off')
    if g and g.get('mediakit') is not True: stop(f'MediaKit settings missing or invalid in the r43 environment ({g.get("mediakit")})')
    if g and g.get('accountDirIsLive') is False: print('  note: the account file is not in /var/lib/muse/accounts; generations.sqlite goes beside it')
    if q.get('stopList', {}).get('state') not in (None, 'read', 'absent'): print(f'  note: stop list as muse-gateway: {q["stopList"]["state"]}')
    if g and sorted(g.get('unavailable') or []) != sorted(VIDEO_IDS): stop(f'the generation table does not mark exactly the video models unavailable (got {g.get("unavailable")})')
    if LOCK and not items.get('cloud-lock', {}).get('ownerKnown'): stop('--owner-id is not an account in the live account store')
    c = items.get('connectors', {})
    if c and (c.get('keyFile') != 'credential' or c.get('dir') != '/var/lib/muse/accounts/connectors'): stop(f'connector settings are not what r43 expects (key {c.get("keyFile")}, dir {c.get("dir")})')
    want = {'nexus': 'http:' if 'nexus' in ALLOW else 'https:', 'shell': 'http:' if 'drama-shell' in ALLOW else 'https:'}
    if c and (c.get('nexus') != want['nexus'] or c.get('shell') != want['shell'] or sorted(c.get('plaintextAllowed') or []) != sorted(ALLOW)):
        stop(f'effective connector bases are not what the drop-in writes (nexus {c.get("nexus")}, 剧壳 {c.get("shell")}, plain http allowed {c.get("plaintextAllowed")})')
    elif c: print(f'  effective connector bases: nexus {c.get("nexus")}, 剧壳 {c.get("shell")}; plain http allowed: {", ".join(c.get("plaintextAllowed") or []) or "none"}')
    # r43: a Studio setting the loader refuses stops the gateway at start, and activate would then fall back to r42 with a second restart.
    every, start, text = studio_check()
    print('  Studio (r43): ' + text)
    if not start: stop("r43's Studio settings are not ready: " + text)
    elif not every: print("  note: stage-check's studio-config fails on the better-sqlite3 results above")


def report(probe=True):
    """Print every precondition; return {'problems', 'unit_env', 'creds', 'names'}. Reads names, modes, shas; changes nothing live."""
    P = []
    def stop(msg): P.append(msg); print('  STOP: ' + msg, flush=True)
    print('== unit')
    st, wd, pid = show('ActiveState'), show('WorkingDirectory'), show('MainPID')
    print(f'  {UNIT}: {st}, pid {pid}, rss {rss(pid)} GB, NRestarts {show("NRestarts")}, runs {wd}')
    if wd != R42: stop(f'the unit runs {wd}, not r42')
    elif cwd(pid) != R42: stop('the running process is not in r42')
    if st != 'active': stop(f'the unit is {st}')
    confs = sorted(p.name for p in D.glob('*.conf'))
    print(f'  drop-ins: {len(confs)}, last {confs[-1] if confs else None}')
    if not R38_DROPIN.is_file(): stop(f'{R38_DROPIN.name} is missing')
    if not R40_DROPIN.is_file(): stop(f'{R40_DROPIN.name} is missing')
    if not R41_DROPIN.is_file(): stop(f'{R41_DROPIN.name} is missing')
    if not R411_DROPIN.is_file(): stop(f'{R411_DROPIN.name} is missing')
    if not R42_DROPIN.is_file(): stop(f'{R42_DROPIN.name} is missing')
    if OURS.exists(): stop(f'{OURS.name} is already installed')
    later = [n for n in confs if n > R38_DROPIN.name and n != OURS.name]
    if later != LIVE_DROPINS: stop('drop-ins after r38 are not the two feedback ones, r40\'s, r41\'s, r41.1\'s and r42\'s: ' + ', '.join(later))
    after_ours = [n for n in confs if n > OURS.name]
    if after_ours: stop('drop-ins sort after ours: ' + ', '.join(after_ours))
    try: argv = [a for entry in bus('ExecStart') for a in entry[1]]
    except (RuntimeError, ValueError, KeyError, IndexError, TypeError): argv = []
    live_main = next((a for a in argv if a.endswith('/gateway.mjs')), None)
    print(f'  live ExecStart runs {live_main}')
    if live_main != f'{LIVE_RELEASE}/{SUB}/gateway.mjs': stop(f'live ExecStart is not r42 ({LIVE_RELEASE}); undo would not land where this script assumes')
    unit_env, creds, files = [], [], []
    try:
        files = [p for p, _ in bus('EnvironmentFiles')]; unit_env = bus('Environment')
        creds = [('LoadCredential', i, p) for i, p in bus('LoadCredential')]
        try: creds += [('LoadCredentialEncrypted', i, p) for i, p in bus('LoadCredentialEncrypted')]
        except (RuntimeError, ValueError, KeyError): pass
    except (RuntimeError, ValueError, KeyError) as e: stop(f'cannot read the unit over D-Bus ({e})')
    if files != ENV_FILES + [str(GEN_ENV), str(M27_ENV)]: stop('unit environment files differ from r40\'s eight: ' + ', '.join(files))
    print(f'  credentials (ids): {" ".join(i for _, i, _ in creds) or "none"}')
    print('== release')
    ok, text = manifest_check(); print(f'  {RELEASE}: {text}')
    if not ok: stop('release manifest: ' + text)
    print(f'  node {subprocess.run([NODE, "--version"], capture_output=True, text=True).stdout.strip()}')
    print('== key file (names only)')
    gen_names = []
    try:
        s = os.lstat(GEN_ENV); mode = stat.S_IMODE(s.st_mode)
        if not stat.S_ISREG(s.st_mode): stop(f'{GEN_ENV} is not a regular file')
        elif mode != 0o600 or s.st_uid != 0: stop(f'{GEN_ENV} must be 0600 root (is {mode:o} uid {s.st_uid})')
        gen_names = env_names(GEN_ENV)
        for n in GEN_NAMES: print(f'  {n}: {"ok" if n in gen_names else "missing"}{" REQUIRED" if n in GEN_REQUIRED and n not in gen_names else ""}')
        unknown, missing = [n for n in gen_names if n not in GEN_NAMES], sorted(GEN_REQUIRED - set(gen_names))
        if missing: stop('required names missing from the key file: ' + ' '.join(missing))
        if unknown: stop('unexpected names in the key file: ' + ' '.join(unknown))
        print(f'  {GEN_ENV}: mode {mode:o} uid {s.st_uid}, {len(gen_names)} names')
    except FileNotFoundError: stop(f'{GEN_ENV} is missing (move-gen-keys.py write, on the owner\'s word)')
    print('== connector key file (owner-made; lstat only, never read)')
    key_ok, key_text = connector_key_status(); print('  ' + key_text + ('' if key_ok else '  (activate refuses until this is right)'))
    print('== environment names (names only; values never read)')
    sources = [('unit Environment=', [e.split('=', 1)[0] for e in unit_env])]
    for f in files:
        try: sources.append((f, env_names(f)))
        except OSError as e: stop(f'{f}: {type(e).__name__}')
    for src, names in sources: print(f'  {src}: {classify(names)}')
    print('  refused by the gateway (r40\'s drop-in unsets them):')
    for src, names in sources:
        hit = [n for n in names if n in UNSET or n.startswith('MUSE_ZHIPU_DIRECT_')]
        print(f'    {src}: {" ".join(hit) or "none"}')
    file_names = {n for src, names in sources[1:] for n in names}
    every = file_names | set(sources[0][1])
    if 'MUSE_FEISHU_ORGANIZATION_SYNC' in file_names: stop('an env file sets MUSE_FEISHU_ORGANIZATION_SYNC: it would override the drop-in\'s off')
    for n in ('MUSE_CONNECTOR_KEY_FILE', 'MUSE_CONNECTORS_DIR', 'MUSE_NEXUS_BASE', 'MUSE_DRAMA_SHELL_BASE', 'MUSE_CONNECTOR_PLAINTEXT_ALLOWED',
              'MUSE_STUDIO_CONFIG'):
        if n in file_names: stop(f'an env file sets {n}: it would override the drop-ins')
    bad_allow = [c for c in ALLOW if c not in ('nexus', 'drama-shell')]
    if bad_allow: stop('--allow-plaintext names unknown connectors: ' + ' '.join(bad_allow))
    print('== connector bases r41.1 writes: ' + ', '.join(f'{n}={v}' for n, v in bases()) + ('' if ALLOW else ' (no plain-http allowance)'))
    live_lock = [n for n in ('MUSE_OWNER_ACCOUNT_ID', 'MUSE_CLOUD_BOT_DEVICE_ID') if n in every]
    print('  cloud lock names in the live settings: ' + (' '.join(live_lock) or 'none'))
    if not LOCK and len(live_lock) == 2: stop('the live settings already set both cloud lock names, so the gateway would turn the lock on; remove one of them first')
    for n in ('MUSE_OWNER_ACCOUNT_ID', 'MUSE_CLOUD_BOT_DEVICE_ID', 'MUSE_GEN_UNAVAILABLE'):
        # EnvironmentFile= beats Environment= in systemd: a live file value would silently replace the drop-in's.
        if n in file_names and (n == 'MUSE_GEN_UNAVAILABLE' or any(n == m for m, _ in LOCK)): stop(f'{n} is set in a live env file; the drop-in value would not take effect')
        elif n in file_names: print(f'  note: {n} is set in a live env file and stays in force under r43')
    if 'NODE_OPTIONS' in file_names: print('  note: an env file sets NODE_OPTIONS; it overrides the heap setting of the drop-ins')
    clash = sorted(set(gen_names) & file_names)
    if clash: print('  note: also in live env files (gateway-gen.env comes later and wins): ' + ' '.join(clash))
    for n in ('MUSE_BOT_TEAM_DB', 'MUSE_VOICE_SLOTS_DIR'):
        if n not in every: print(f'  note: {n} absent: the gateway creates its {"bot-team.sqlite" if n == "MUSE_BOT_TEAM_DB" else "voice-slots/"} beside the account file (activate --team-voice-off keeps it off)')
    for n, what in (('MUSE_QUOTA_BLOCKED_FILE', 'stop list'), ('MUSE_GEN_VIEWERS_FILE', 'viewers file'), ('MUSE_GEN_DB', 'generations database'),
                    ('MUSE_DEEPSEEK_FLASH_ROUTING', 'DeepSeek Flash routing'), ('MUSE_WORKBENCH_LOGIN_CONFIG', 'workbench sign-in')):
        if n in every: print(f'  note: {n} is set: the gateway uses that {what}')
    print('  staging turns off (live sets them): ' + (' '.join(n for n in STAGE_OFF if n in every) or 'none'))
    print('== model directory models-1128 (the six public models; published entries are checked by the probe)')
    try:
        if M27_ENV.read_text() != f'MUSE_MODEL_CONFIG={M27}/model-config.json\n': stop('models-1128/release.env is not the expected single line')
        n = M27 / 'model-config.json.native'; st = os.lstat(n)
        if not stat.S_ISREG(st.st_mode) or stat.S_IMODE(st.st_mode) != 0o600 or pwd.getpwuid(st.st_uid).pw_name != USER: stop(f'{n} must be a 0600 {USER} file')
        else: print(f'  {M27}: release.env ok, native {st.st_size} B')
    except FileNotFoundError as e: stop(f'the model directory is incomplete ({e.filename})')
    print('== cloud computer lock: ' + (' '.join(f'{n} set from the command line' for n, _ in LOCK) if LOCK else 'not set (lock off)'))
    if len(LOCK) == 1: stop('--owner-id and --cloud-device go together (one alone leaves the lock off but still changes MUSE_OWNER_ACCOUNT_ID behaviour)')
    print(f"== Studio (r43): r43's drop-in sets MUSE_STUDIO_CONFIG={STUDIO_CONFIG}; removing it returns to r23's file")
    live_studio = [e.split('=', 1)[1] for e in unit_env if e.startswith('MUSE_STUDIO_CONFIG=')]
    print('  unit Environment= MUSE_STUDIO_CONFIG: ' + ("r23's file" if live_studio == [R23_STUDIO_CONFIG] else 'another value (not printed)' if live_studio else 'unset'))
    if live_studio != [R23_STUDIO_CONFIG]: stop(f'the unit does not set MUSE_STUDIO_CONFIG={R23_STUDIO_CONFIG}: undo would not return Studio where this script assumes')
    mine, theirs = entry_state(STUDIO_CONFIG), entry_state(Path(R23_STUDIO_CONFIG))
    print(f"  {STUDIO_CONFIG}: {described(mine)}; r23's: {described(theirs)} (lstat; the loader reads them as {USER})")
    if not mine or not theirs or mine[0] != 'file' or mine[2] != '0600' or mine[1] != theirs[1]: stop(f"{STUDIO_CONFIG} must be a 0600 file of r23's owner (r43-build.sh writes it)")
    n, bad = studio_links()
    print(f'  links under {RELEASE}/studio: {n}' + (f'; leaving r43 or pointing nowhere: {", ".join(bad[:5])}' if bad else ', none leaving r43'))
    if bad: stop("links under r43's studio/ leave the release or point nowhere: " + ', '.join(bad[:5]))
    print('== retired feedback AI setting (lstat only; its file holds a key and is never opened, copied or printed)')
    ai = [e.split('=', 1)[1] for e in unit_env if e.startswith('MUSE_FEEDBACK_AI_CONFIG=')]
    print('  unit Environment= MUSE_FEEDBACK_AI_CONFIG: ' + ('its file' if ai == [str(FEEDBACK_AI)] else 'another value (not printed)' if ai else 'unset') + "; r43's drop-in unsets it")
    print(f'  {FEEDBACK_AI}: {described(entry_state(FEEDBACK_AI))}; {RETIRED_AI}: {described(entry_state(RETIRED_AI))}')
    print(f'  activate moves it into {RETIRED_DIR} (root 0700) by rename after the health check'
          + ('; the retired name is taken, so it would stay in place' if os.path.lexists(RETIRED_AI) else ''))
    console_report()
    print('== staging')
    print(f'  {SUNIT}: {show("ActiveState", SUNIT)}; {S}: {"present" if S.exists() else "absent"}; '
          f'ports {SPORT}/{SMODEL_PORT}: {"in use" if listening(SPORT) else "free"}/{"in use" if listening(SMODEL_PORT) else "free"}')
    if probe: run_probe(unit_env, stop)
    return {'problems': P, 'unit_env': unit_env, 'creds': creds, 'names': every, 'key_ok': key_ok, 'key_text': key_text}


# ---- restart and health ----
def health(expected, timeout=150, kill_after=25):
    old, invocation = show('MainPID'), show('InvocationID')
    subprocess.run(['systemctl', 'reset-failed', UNIT], capture_output=True)    # a failed state left by the previous attempt must not read as this one's
    subprocess.run(['systemctl', 'restart', '--no-block', UNIT], check=True)
    started, forced, last = time.monotonic(), False, None
    while time.monotonic() - started < timeout:
        st, sub, pid = show('ActiveState'), show('SubState'), show('MainPID')
        # Only a new invocation belongs to this restart; a failed or auto-restart state of the previous one (a crashed r40 before
        # the way back) must not count. Once a new invocation exists, failed or a pending automatic restart means it failed.
        current = show('InvocationID')
        if current and current != invocation and (st == 'failed' or sub == 'auto-restart'):
            raise RuntimeError(f'the new process failed at start ({st}/{sub})')
        if not forced and time.monotonic() - started >= kill_after and st == 'deactivating' and pid == old and pid != '0':
            os.kill(int(pid), signal.SIGKILL); forced = True
        if st == 'active' and pid not in ('0', old) and cwd(pid) == expected:
            last = login_status(PORT)
            if last == 200: return {'pid': int(pid), 'downSeconds': round(time.monotonic() - started), 'forced': forced}
        time.sleep(1)
    raise RuntimeError(f'health did not recover within {timeout} s, last HTTP {last}')


def dropin():
    return '\n'.join([f'# r43: Retry-After on supplier-credit refusals + 剧变 request id per attempt + damaged feedback records skipped + its own Studio (commit {COMMIT[:10]}); written by r43.py activate.',
                      "# The r40, r41, r41.1 and r42 drop-ins stay (r42's holds the six public models). Removing this file returns to r42, to r23's Studio",
                      '# settings and to the feedback AI setting of zzzz-feedback-20261119.conf.',
                      '[Service]', f'WorkingDirectory={R43}', 'ExecStart=', f'ExecStart={NODE} {R43}/gateway.mjs',
                      f'Environment="{STUDIO_ENV}"', 'UnsetEnvironment=' + ' '.join(RETIRED)]) + '\n'


def retire_feedback_ai():
    """Move FEEDBACK_AI into RETIRED_DIR (root:root 0700) by rename(2), which keeps its inode, owner and mode and never copies it.
    Returns the activation record's entry; every failure is returned, never raised, because the gateway already runs r43 and stays."""
    before = entry_state(FEEDBACK_AI)
    if before is None: return {'moved': False, 'why': f'{FEEDBACK_AI} absent', 'retired': described(entry_state(RETIRED_AI))}
    if before[0] != 'file': return {'moved': False, 'why': f'{FEEDBACK_AI} is a {before[0]}, not a regular file; left in place'}
    try:
        try: os.mkdir(RETIRED_DIR, 0o700)
        except FileExistsError: pass    # made by an earlier run; checked below like a new one
        st = os.lstat(RETIRED_DIR)
        if not stat.S_ISDIR(st.st_mode) or (st.st_uid, st.st_gid, stat.S_IMODE(st.st_mode)) != (0, 0, 0o700):
            return {'moved': False, 'why': f'{RETIRED_DIR} is not a root:root 0700 folder; left in place'}
        if os.path.lexists(RETIRED_AI): return {'moved': False, 'why': f'{RETIRED_AI} exists; left in place'}
        os.rename(FEEDBACK_AI, RETIRED_AI)
    except OSError as e:
        return {'moved': False, 'why': f'{type(e).__name__} (errno {e.errno})' + ('; another file system, and the file is never copied' if e.errno == errno.EXDEV else '') + '; left in place'}
    after = entry_state(RETIRED_AI)
    return {'moved': True, 'from': str(FEEDBACK_AI), 'to': str(RETIRED_AI), 'owner': after[1], 'mode': after[2], 'bytes': after[3], 'unchanged': after == before}


def restore_feedback_ai():
    """Move the retired feedback AI file back by rename(2) when its old path is free. Returns the text for the log; never raises."""
    if entry_state(RETIRED_AI) is None: return f'{RETIRED_AI} absent; nothing to move back'
    if os.path.lexists(FEEDBACK_AI): return f'{FEEDBACK_AI} is taken; {RETIRED_AI} stays'
    try: os.rename(RETIRED_AI, FEEDBACK_AI)
    except OSError as e: return f'not moved back ({type(e).__name__}, errno {e.errno}); {RETIRED_AI} stays, and no gateway reads it'
    return f'moved back to {FEEDBACK_AI}: {described(entry_state(FEEDBACK_AI))}'




SITE_CONFIG = Path('/etc/nginx/sites-enabled/muse.aigc-pipeline.cn.conf')
VIA_HEADER_LINE = 'proxy_set_header X-Muse-Via "";'
GATEWAY_PASS = 'proxy_pass http://127.0.0.1:19389;'


def nginx_via(action):
    """Make nginx drop a public `x-muse-via` request header, or take that back; returns one line for the log.

    Every location that proxies to the gateway gets `proxy_set_header X-Muse-Via "";`, and nginx does not forward a
    header whose value is empty. Only a process on this host that calls the loopback port directly can mark a feedback
    change as made for Muse. `apply` backs the file up under /root, then checks `nginx -t` and aborts after restoring the
    original when nginx refuses it; `undo` reports its own failure instead, because a rollback must not depend on it.
    A successful change reloads nginx, which keeps existing connections open."""
    try: original = SITE_CONFIG.read_text(encoding='utf-8')
    except OSError as e:
        problem = f'{SITE_CONFIG} is unreadable ({type(e).__name__})'
        if action == 'apply': sys.exit('STOP: ' + problem)
        return problem
    lines = original.splitlines(keepends=True)
    added, skipped = [], []
    if action == 'apply':
        out, current, i = [], None, 0
        while i < len(lines):
            line = lines[i]
            head = line.strip()
            if head.startswith('location ') and head.endswith('{'): current = head[:-1].strip()
            out.append(line)
            if head == GATEWAY_PASS:
                close = next((j for j in range(i + 1, len(lines)) if lines[j].strip() == '}'), None)
                block = lines[i + 1:close] if close is not None else []
                if any(item.strip() == VIA_HEADER_LINE for item in block):
                    skipped.append(current)
                else:
                    last = i
                    for offset, item in enumerate(block):
                        if item.strip().startswith('proxy_set_header'): last = i + 1 + offset
                    indent = lines[last][:len(lines[last]) - len(lines[last].lstrip())]
                    out.append(f'{indent}{VIA_HEADER_LINE}\n')
                    added.append(current)
            i += 1
        updated = ''.join(out)
    elif action == 'undo':
        updated = ''.join(line for line in lines if line.strip() != VIA_HEADER_LINE)
    else:
        return f'unknown action {action}'
    if updated == original:
        return f'nothing to change ({len(skipped)} location(s) already marked)' if action == 'apply' else 'nothing to remove'
    backup = Path('/root') / f'nginx-backup-{time.strftime("%Y%m%dT%H%M%S")}'
    backup.mkdir(mode=0o700, exist_ok=True)
    (backup / SITE_CONFIG.name).write_text(original, encoding='utf-8')
    SITE_CONFIG.write_text(updated, encoding='utf-8')
    check = subprocess.run(['nginx', '-t'], capture_output=True, text=True)
    if check.returncode != 0:
        SITE_CONFIG.write_text(original, encoding='utf-8')
        problem = ('nginx -t rejected the change; the original file is back: '
                   + ' / '.join((check.stderr or check.stdout).strip().splitlines()[-3:]))
        if action == 'apply': sys.exit('STOP: ' + problem)
        return problem
    reloaded = subprocess.run(['systemctl', 'reload', 'nginx'], capture_output=True, text=True)
    if reloaded.returncode != 0:
        SITE_CONFIG.write_text(original, encoding='utf-8')
        if action == 'apply': sys.exit(f'STOP: reloading nginx failed ({reloaded.returncode}); the original file is back')
        return f'reloading nginx failed ({reloaded.returncode}); the original file is back'
    if action == 'apply':
        return (f'{len(added)} location(s) marked (backup {backup})' + (f'; already marked: {", ".join(skipped)}' if skipped else ''))
    return f'marker lines removed, nginx reloaded (backup {backup})'

# ---- journal and access log ----
def journal_text(unit, since):
    return subprocess.run(['journalctl', '-u', unit, '--since', since, '--no-pager', '-o', 'cat'], capture_output=True, text=True, errors='replace').stdout

def summary(text):
    calls, n = {}, 0
    for m in re.finditer(r'\{"event":"model_request_metadata".*\}', text):
        try: j = json.loads(m.group(0))
        except ValueError: continue
        n += 1; k = f"{j.get('route')}:{j.get('upstream_status')}"; calls[k] = calls.get(k, 0) + 1
    jobs = {}
    for m in re.finditer(r'^\[muse-gen\] job gj_[0-9a-f]+ (image|video|upscale|erase) ([a-z_]+)(?: ([a-z_]+))?$', text, re.M):
        k = ':'.join(g for g in m.groups() if g); jobs[k] = jobs.get(k, 0) + 1
    ready = [line for line in text.splitlines() if line.startswith('[muse-gen] ready:')]
    conn = [line for line in text.splitlines() if line.startswith('[muse-connectors] ready') or line.startswith('[muse-connectors] not configured')]
    count = lambda rx: len(re.findall(rx, text))
    lines = [clean(line) for line in text.splitlines()
             if re.search(r'\[muse-gen\]|FATAL|heap out of memory|EROFS|read-only file system|Error|failed', line) and not line.startswith('[muse-gen] ready:')]
    return {'calls': dict(sorted(calls.items(), key=lambda x: -x[1])), 'n': n, 'fatal': count(r'FATAL ERROR|heap out of memory'),
            'readOnlyWrites': sum(1 for line in text.splitlines() if re.search(r'EROFS|read-only file system', line)), 'genReady': ready[-1][:200] if ready else None, 'connectors': clean(conn[-1], 160) if conn else None, 'genJobsNotDone': jobs,
            'gen': {'requestFailed': count(r'\[muse-gen\] request failed'), 'notStored': count(r'\[muse-gen\] job gj_[0-9a-f]+ image \d+ not stored'),
                    'runnerFailed': count(r'\[muse-gen\] job runner failed'), 'pollFailed': count(r'\[muse-gen\] poll failed'),
                    'stopListUnreadable': count(r'Quota stop list is unreadable'), 'stopListStale': count(r'Quota stop list is stale'),
                    'viewersInvalid': count(r'Viewers file is invalid'), 'priceListFailed': count(r'price list refresh failed'),
                    'jubianModelsUnavailable': count(r'\[muse-gen\] 剧变 model list unavailable')},
            'lines': lines[:15]}

ACCESS = re.compile(r'\[(\d{2}/\w{3}/\d{4}:\d{2}:\d{2}:\d{2} [+-]\d{4})\] "([A-Z]+) (/api/muse/gen/[^ ?"]*)[^"]*" (\d{3}) ')
def access_counts(since):
    """Best effort: /api/muse/gen/* requests by method, route and status from nginx access logs since `since` (epoch s). Counts only."""
    files = [f for f in sorted(glob.glob('/var/log/nginx/*access*.log')) if os.path.isfile(f)]
    if not files: return 'no nginx access log found'
    counts = {}
    for f in files:
        try:
            with open(f, 'rb') as handle:
                for raw in handle:
                    if b'/api/muse/gen/' not in raw: continue
                    m = ACCESS.search(raw.decode('utf-8', 'replace'))
                    if not m: continue
                    try: at = datetime.strptime(m.group(1), '%d/%b/%Y:%H:%M:%S %z').timestamp()
                    except ValueError: continue
                    if at < since: continue
                    k = f'{m.group(2)} {re.sub(r"/jobs/[^/]+$", "/jobs/{id}", m.group(3))} {m.group(4)}'; counts[k] = counts.get(k, 0) + 1
        except OSError: continue
    return dict(sorted(counts.items(), key=lambda x: -x[1])) or 'none since activation'


CONNECTOR_ACCESS = re.compile(r'\[(\d{2}/\w{3}/\d{4}:\d{2}:\d{2}:\d{2} [+-]\d{4})\] "([A-Z]+) /api/muse/connectors[^ "]*[^"]*" (\d{3}) ')
def connector_counts(since):
    """nginx answers to /api/muse/connectors* since an epoch second, by status."""
    counts = {}
    try:
        with open('/var/log/nginx/access.log', errors='replace') as handle:
            for line in handle:
                m = CONNECTOR_ACCESS.search(line)
                if m and datetime.strptime(m.group(1), '%d/%b/%Y:%H:%M:%S %z').timestamp() >= since: counts[m.group(3)] = counts.get(m.group(3), 0) + 1
    except OSError: return None
    return counts

CONNECT = re.compile(r'\[(\d{2}/\w{3}/\d{4}:\d{2}:\d{2}:\d{2} [+-]\d{4})\] "GET /api/desktop/connect[^"]*" (\d{3}) ')
def connect_counts(since):
    """Best effort: /api/desktop/connect upgrades by status from nginx access logs since `since` (epoch s); 101 now includes refused logins."""
    counts = {}
    for f in [f for f in sorted(glob.glob('/var/log/nginx/*access*.log')) if os.path.isfile(f)]:
        try:
            with open(f, 'rb') as handle:
                for raw in handle:
                    if b'/api/desktop/connect' not in raw: continue
                    m = CONNECT.search(raw.decode('utf-8', 'replace'))
                    if not m: continue
                    try: at = datetime.strptime(m.group(1), '%d/%b/%Y:%H:%M:%S %z').timestamp()
                    except ValueError: continue
                    if at >= since: counts[m.group(2)] = counts.get(m.group(2), 0) + 1
        except OSError: continue
    return counts or 'none since activation'


# ---- staging ----
def staging_override(live_names):
    a = S / 'accounts'
    return [('MUSE_PORT', str(SPORT)), ('MUSE_MODEL_PORT', str(SMODEL_PORT)), ('MUSE_MODEL_HOST', '127.0.0.1'), ('MUSE_PUBLIC_ORIGIN', ORIGIN),
            ('NODE_OPTIONS', '--max-old-space-size=4096'), ('MUSE_FEISHU_ORGANIZATION_SYNC', 'off'), ('MUSE_FEISHU_ORG_SYNC_INTERVAL_MS', '86400000'),
            # every state path -> staging; derived files (feedback/, deepseek-flash-affinity.json) follow MUSE_ACCOUNTS_FILE
            ('MUSE_ACCOUNTS_FILE', f'{a}/accounts.json'), ('MUSE_SESSIONS_FILE', f'{a}/sessions.json'), ('MUSE_USAGE_ROOT', f'{a}/usage'),
            ('MUSE_SESSION_ARCHIVES_ROOT', f'{a}/session-archives'), ('MUSE_MODEL_USAGE_FILE', f'{a}/model-usage/requests.sqlite'),
            ('MUSE_GEN_DB', f'{a}/generations/generations.sqlite'), ('MUSE_MODEL_CONFIG', f'{S}/models/model-config.json'),
            ('MUSE_QUOTA_BLOCKED_FILE', str(S_BLOCKED)), ('MUSE_GEN_VIEWERS_FILE', str(S_VIEWERS)),
            ('MUSE_BOT_TEAM_DB', f'{a}/bot-team.sqlite' if 'MUSE_BOT_TEAM_DB' in live_names else ''),
            ('MUSE_VOICE_SLOTS_DIR', f'{a}/voice-slots' if 'MUSE_VOICE_SLOTS_DIR' in live_names else ''),
            ('MUSE_RUNTIME_SOCKET', f'{S}/no-runtime.sock'),
            ('MUSE_CONNECTOR_KEY_FILE', f'{CRED_STAGE}{CKEY_ID}'), ('MUSE_CONNECTORS_DIR', f'{a}/connectors'),
            ('MUSE_NEXUS_BASE', HTTP_BASES['nexus']), ('MUSE_DRAMA_SHELL_BASE', HTTP_BASES['drama-shell']), ('MUSE_CONNECTOR_PLAINTEXT_ALLOWED', 'nexus'),
            ('MUSE_GEN_UNAVAILABLE', UNAVAILABLE), ('MUSE_DESKTOP_REFUSED_RATE_PER_MINUTE', str(STAGE_REFUSED_RATE)), ('MUSE_PUBLIC_MODEL_IDS', ','.join(PUBLIC_IDS)), ('MUSE_PUBLIC_MODEL_ROLES', ROLES_ENV.split('=', 1)[1]),
            # off where the code allows an empty value (these keep their own state or act on shared services)
            ('MUSE_ADMIN_ROOT', ''), ('MUSE_ASR_CONFIG', ''), ('MUSE_KB_VAULT', ''), ('MUSE_KB_USER_ROOT', ''), ('MUSE_COMPANY_CLI_CONFIG', ''),
            ('MUSE_PRODUCTION_BOARD_CONFIG', ''), ('MUSE_PRODUCTION_BOARD_DB', ''), ('MUSE_YUNYING_BOOTSTRAP_FILE', '')]

def staging_unit_cmd(has_unit_env, creds):
    props = [f'User={USER}', 'ProtectSystem=strict', f'ReadWritePaths={S}', 'PrivateTmp=yes', 'NoNewPrivileges=yes',
             'MemoryMax=8G', 'CPUWeight=20', 'IOWeight=20', 'TimeoutStopSec=30', 'KillMode=mixed']
    files = ([str(SENV / 'unit-environment.env')] if has_unit_env else []) + ENV_FILES + [str(GEN_ENV), str(SENV / 'override.env')]
    props += [f'EnvironmentFile={f}' for f in files] + [f'UnsetEnvironment={n}' for n in STAGE_UNSET]
    props += [f'{kind}={cid}:{path}' for kind, cid, path in creds] + [f'LoadCredential={CKEY_ID}:{S / "connector.key"}']
    cmd = ['systemd-run', '--quiet', '--collect', f'--unit={SUNIT}', f'--working-directory={R43}',
           f'--description=Muse gateway r43 staging (127.0.0.1:{SPORT}; state in /var/lib/muse/staging-r43)']
    for p in props: cmd += ['-p', p]
    return cmd + [NODE, f'{R43}/gateway.mjs']

def stage():
    ctx = report(probe=True); P = ctx['problems']
    if active(SUNIT): P.append('the staging unit is already running')
    if S.exists() or S.is_symlink() or SENV.exists(): P.append('staging leftovers exist; run stage-stop first')
    for port in (SPORT, SMODEL_PORT):
        if listening(port): P.append(f'port {port} is in use')
    # The gateway reads <MUSE_MODEL_CONFIG>.native; model-config.json itself is optional (absent on live: openModelConfig treats ENOENT as empty).
    if not (M27 / 'model-config.json.native').is_file(): P.append('models-1128/model-config.json.native missing (make-models-1128.py write)')
    if P: sys.exit('STOP: ' + '; '.join(P))
    print('== staging setup')
    pw = pwd.getpwnam(USER); uid, gid = pw.pw_uid, pw.pw_gid
    t = time.strftime('%Y-%m-%d %H:%M:%S')
    for d in (S, S / 'accounts', S / 'models', S / 'console', S / 'console/quota', S / 'console/access'): mkdir_private(d, uid, gid)
    for n in ('model-config.json', 'model-config.json.native'):
        if (M27 / n).is_file(): copy_private(M27 / n, S / 'models' / n, uid, gid)
    print('  model directory: private copy of models-1128 (models-1128 itself is only read)')
    fd = os.open(S / 'connector.key', os.O_WRONLY | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW, 0o600)
    with os.fdopen(fd, 'wb') as handle: handle.write(os.urandom(32))
    print('  temporary connector key: 32 random bytes, root 0600, handed over by LoadCredential; never printed, removed by stage-stop')
    for src, dst in ((BLOCKED, S_BLOCKED), (VIEWERS, S_VIEWERS)):
        if src.is_file(): copy_private(src, dst, uid, gid); print(f'  {src.name}: copied from the console')
        else: print(f'  {src.name}: absent at the console; staging starts without it')
    SENV.mkdir(mode=0o700)
    pairs = unit_pairs(ctx['unit_env'], rewrite=True)
    if pairs:
        write_env(SENV / 'unit-environment.env', pairs, 'staging copy of the live unit Environment= entries (credential dir renamed); removed by stage-stop')
        print('  unit Environment= copied (names): ' + ' '.join(n for n, _ in pairs))
    override = staging_override(ctx['names'])
    write_env(SENV / 'override.env', override, 'r43 staging override: last EnvironmentFile, so it wins; paths, ports and connector bases; removed by stage-stop')
    print('  override (names, all values are staging paths, ports or empty): ' + ' '.join(n for n, _ in override))
    print('  unset in staging: ' + ' '.join(STAGE_UNSET))
    rc, out, err = sandbox('account', ACCOUNT_JS.replace('__ARGS__', json.dumps([R43, f'{S}/accounts/accounts.json', f'{S}/accounts/sessions.json', str(S_SESSION)])),
                           rw=[str(S)], timeout=60)
    if rc != 0:
        for line in err.splitlines()[-6:]: print('    ' + clean(line))
        sys.exit(f'STOP: the test account helper failed (exit {rc}); run stage-stop')
    account = json.loads(out.strip().splitlines()[-1])['accountId']
    print(f'  test account r43stage {account}; Bearer session in {S_SESSION} (0600 {USER}, never printed)')
    subprocess.run(staging_unit_cmd(bool(pairs), ctx['creds']), check=True)
    started, pid, why = time.monotonic(), None, 'timeout'
    while time.monotonic() - started < 120:
        st, p = show('ActiveState', SUNIT), show('MainPID', SUNIT)
        if st in ('failed', 'inactive') and time.monotonic() - started > 3: why = f'unit {st}'; break
        if st == 'active' and p != '0' and cwd(p) == R43 and login_status(SPORT) == 200: pid = int(p); break
        time.sleep(1)
    s = summary(journal_text(SUNIT, t))
    if not pid:
        for line in s['lines']: print('    ' + line)
        sys.exit(f'STOP: staging did not come up ({why}); read the lines above, then run stage-stop')
    STAGING_JSON.write_text(json.dumps({'at': t, 'pid': pid, 'account': account}) + '\n')
    print(json.dumps({'staging': f'127.0.0.1:{SPORT}', 'pid': pid, 'seconds': round(time.monotonic() - started), 'rssGB': rss(pid),
                      'genReady': s['genReady'], 'connectors': s['connectors'], 'readOnlyWrites': s['readOnlyWrites'], 'lines': s['lines']}, ensure_ascii=False))


def stage_check():
    if not active(SUNIT): sys.exit('STOP: the staging unit is not running; run stage first')
    pid = show('MainPID', SUNIT)
    if cwd(pid) != R43: sys.exit('STOP: the staging process is not in r43')
    info, sess = json.loads(STAGING_JSON.read_text()), json.loads(S_SESSION.read_text())
    token, account = sess['token'], sess['accountId']
    pw = pwd.getpwnam(USER)
    steps, jobs = {}, []

    def api(method, path, body=None, auth=True, timeout=120, cookie=False):
        h, data = {'Host': HOST}, None
        if auth and cookie: h['Cookie'] = '__Host-muse=' + token      # paths outside the Bearer list (web search) take the login cookie, as the desktop sends it
        elif auth: h['Authorization'] = 'Bearer ' + token
        if body is not None: data = json.dumps(body).encode(); h['Content-Type'] = 'application/json'
        if method not in ('GET', 'HEAD'): h['Origin'] = ORIGIN
        c = http.client.HTTPConnection('127.0.0.1', SPORT, timeout=timeout)
        try:
            c.request(method, path, body=data, headers=h); r = c.getresponse(); raw = r.read()
            hdr = {k.lower(): v for k, v in r.getheaders()}
            try: j = json.loads(raw) if raw and 'json' in hdr.get('content-type', '') else None
            except ValueError: j = None
            return r.status, hdr, j
        except (OSError, http.client.HTTPException) as e: return None, {}, {'transport': type(e).__name__}
        finally: c.close()

    def fetch(url, method='GET', data=None, headers=None):
        """Signed TOS link: status, content type and bytes; the link itself is never printed."""
        try:
            with urllib.request.urlopen(urllib.request.Request(url, data=data, method=method, headers=headers or {}), timeout=60) as r:
                return r.status, r.headers.get('content-type', ''), r.read()
        except urllib.error.HTTPError as e: return e.code, e.headers.get('content-type', '') if e.headers else '', b''
        except Exception as e: return None, type(e).__name__, b''

    def same_model(requested, reported):
        """The supplier's model name carries every part of the requested id (剧变 adds dated suffixes: deepseek-v4.1-flash-1017-…)."""
        parts = set(reported.lower().split('-'))
        return bool(reported) and all(part in parts for part in requested.lower().split('-'))

    def ws(path):
        """One unauthenticated WebSocket upgrade: (HTTP status, headers, JSON text frames, close code). No credentials are sent."""
        try: sock = socket.create_connection(('127.0.0.1', SPORT), timeout=15)
        except OSError as e: return None, {}, [], type(e).__name__
        try:
            key = base64.b64encode(os.urandom(16)).decode()
            sock.sendall((f'GET {path} HTTP/1.1\r\nHost: {HOST}\r\nOrigin: {ORIGIN}\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n'
                          f'Sec-WebSocket-Key: {key}\r\nSec-WebSocket-Version: 13\r\n\r\n').encode())
            buf = b''
            def more():
                nonlocal buf
                chunk = sock.recv(4096)
                if not chunk: raise EOFError
                buf += chunk
            while b'\r\n\r\n' not in buf: more()
            head, _, buf = buf.partition(b'\r\n\r\n')
            lines = head.decode('latin-1').split('\r\n'); status = int(lines[0].split()[1])
            hdr = {k.strip().lower(): v.strip() for k, _, v in (line.partition(':') for line in lines[1:])}
            frames, code = [], None
            while status == 101:
                while len(buf) < 2: more()
                op, n, at = buf[0] & 0x0f, buf[1] & 0x7f, 2
                if n in (126, 127):
                    at = 4 if n == 126 else 10
                    while len(buf) < at: more()
                    n = int.from_bytes(buf[2:at], 'big')
                while len(buf) < at + n: more()
                payload, buf = buf[at:at + n], buf[at + n:]
                if op == 1:
                    try: frames.append(json.loads(payload))
                    except ValueError: frames.append('non-JSON text')
                elif op == 8: code = int.from_bytes(payload[:2], 'big') if len(payload) >= 2 else None; break
            return status, hdr, frames, code
        except (OSError, ValueError, IndexError, EOFError) as e: return None, {}, [], type(e).__name__
        finally: sock.close()

    def ok(name, cond, line):
        steps[name] = bool(cond); print(f'{"ok  " if cond else "FAIL"} {name}: {line}', flush=True)

    def blocked(accounts):
        doc = {'version': 1, 'generated_at': int(time.time() * 1000), 'blocked': [{'account': a, 'reason': 'r43 staging quota check'} for a in accounts]}
        tmp = S_BLOCKED.with_name('.blocked.r43.tmp'); tmp.write_text(json.dumps(doc))
        os.chown(tmp, pw.pw_uid, pw.pw_gid); os.chmod(tmp, 0o600); os.replace(tmp, S_BLOCKED)

    def err(j):
        j = j or {}; e = j.get('error')
        return j.get('code') or (e.get('code') if isinstance(e, dict) else e)
    def reason(j):
        j = j or {}; e = j.get('error') if isinstance(j.get('error'), dict) else {}
        return clean(str(j.get('reason') or e.get('message') or j.get('transport') or ''), 120)

    chat_body = {'model': CHAT_MODEL, 'messages': [{'role': 'user', 'content': 'reply with ok'}], 'max_tokens': 8, 'stream': False}
    chat_path = f'/api/desktop-models/{CHAT_ROUTE}/chat/completions'
    def image_body(tag): return {'request_id': f'r43stage-{int(time.time())}-{tag}', 'project': 'r43 staging', 'prompt': 'A small red paper boat on a plain white background, simple flat illustration',
                                 'ratio': '1:1', 'count': 1, 'carded': False}

    try:
        current = json.loads(S_BLOCKED.read_text())
        if any(isinstance(x, dict) and x.get('account') == account for x in current.get('blocked', [])):
            print('test account is still on the staging stop list from an earlier run: clearing it, waiting 32 s', flush=True); blocked([]); time.sleep(32)
    except (OSError, ValueError, AttributeError): pass

    s, _, _ = api('GET', '/login', auth=False); ok('login', s == 200, f'HTTP {s}')
    s, h, _ = api('GET', '/auth/feishu/start', auth=False)
    loc = urlsplit(h.get('location', '')); qn = sorted({k for k, _ in parse_qsl(loc.query, keep_blank_values=True)})
    ok('feishu-start', s in (302, 303) and (loc.hostname or '').endswith(('feishu.cn', 'larksuite.com')) and 'scope' not in qn,
       f'HTTP {s}, to {loc.hostname}, query names {qn}, scope {"PRESENT" if "scope" in qn else "absent"}')
    s, _, j = api('POST', chat_path, chat_body)
    u = (j or {}).get('usage') or {}
    ok('chat', s == 200, f'HTTP {s}, route {CHAT_ROUTE}, model {(j or {}).get("model")}, tokens {u.get("prompt_tokens")}/{u.get("completion_tokens")}' + ('' if s == 200 else f', {err(j)} {reason(j)}'))
    s, _, j = api('GET', '/api/muse/gen/models'); gm = j or {}
    img = (j or {}).get('image') or {}; lg = img.get('logical') or {}
    ok('gen-models', s == 200 and lg.get('chain'), f'HTTP {s}, image chain {lg.get("chain")}, current {lg.get("current")}, image models {len(img.get("models") or [])}, '
       f'video models {len(((j or {}).get("video") or {}).get("models") or [])}, upscale {bool((j or {}).get("upscale"))}, erase {bool((j or {}).get("erase"))}')
    vids = {m.get('id'): m for m in (gm.get('video') or {}).get('models') or []}
    ok('video-unavailable', bool(vids) and all(m.get('status') == 'unavailable' and m.get('reason') == VIDEO_REASON for m in vids.values()),
       f'{len(vids)} listed video models: ' + ', '.join(f'{i} {m.get("status")}' for i, m in vids.items()))
    s, _, j = api('POST', '/api/muse/gen/video', {'request_id': f'r43stage-{int(time.time())}-video', 'model': VIDEO_IDS[0], 'prompt': 'a test', 'carded': False})
    ok('video-refused', s == 400 and err(j) == 'model_unavailable', f'HTTP {s}, code {err(j)}, reason {reason(j)}')
    s, _, j = api('GET', '/api/desktop-models/providers')
    listed = [[p.get('id'), [m.get('id') for m in p.get('models') or []]] for p in (j or {}).get('providers') or []]
    expected = {}
    for e in PUBLIC_IDS: route, _, mid = (e if '/' in e else 'jubian/' + e).partition('/'); expected.setdefault(route, []).append(mid)
    roles = {m.get('id'): m.get('description') for p in (j or {}).get('providers') or [] for m in p.get('models') or []}
    ok('catalog-roles', all(roles.get(i) == r for i, r in PUBLIC_ROLES), f'roles {roles}')
    ok('catalog', s == 200 and listed == [[r, ids] for r, ids in expected.items()], f'HTTP {s}, {sum(len(m) for _, m in listed)} models on routes {[r for r, _ in listed]}'
       + ('' if listed == [[r, ids] for r, ids in expected.items()] else f'; published {listed}'))
    for route, mid, echo in CHAT_PROBES:
        t0 = time.monotonic(); s, _, j = api('POST', f'/api/desktop-models/{route}/chat/completions', {**chat_body, 'model': mid}, timeout=300); u = (j or {}).get('usage') or {}
        said = str((j or {}).get('model') or '')
        ok(f'chat-{route}/{mid}', s == 200 and (not echo or same_model(mid, said)), f'HTTP {s}, reported {said}, tokens {u.get("prompt_tokens")}/{u.get("completion_tokens")}, {round(time.monotonic() - t0)} s'
           + ('' if s == 200 else f', {err(j)} {reason(j)}'))
    t0 = time.monotonic(); s, _, j = api('POST', '/api/web/search', {'query': 'DeepSeek', 'maxResults': 1}, timeout=150, cookie=True)
    n = len((j or {}).get('results') or [])
    ok('web-search', s == 200 and n >= 1, f'HTTP {s}, results {n}, {round(time.monotonic() - t0)} s' + ('' if s == 200 else f', {err(j)}'))
    s, _, j = api('GET', '/api/muse/gen/quota'); q = j or {}
    ok('quota-read', s == 200 and {'limit_fen', 'left_fen', 'enforced', 'blocked', 'stale'} <= set(q), f'HTTP {s}, enforced {q.get("enforced")}, limit {q.get("limit_fen")}, stale {q.get("stale")}')
    outputs = []
    img_body = image_body('img')
    s, _, j = api('POST', '/api/muse/gen/image', img_body)
    if s != 202: ok('image', False, f'submit HTTP {s}, {err(j)} {reason(j)}')
    else:
        job, t0, last, v = j['job_id'], time.monotonic(), None, {}
        jobs.append(job)
        while time.monotonic() - t0 < 360:
            gs, _, v = api('GET', f'/api/muse/gen/jobs/{job}'); v = v or {}
            if v.get('state') != last: last = v.get('state'); print(f'     image job {last} at {round(time.monotonic() - t0)} s', flush=True)
            if last in ('done', 'failed', 'canceled', 'uncertain'): break
            time.sleep(5)
        outputs, cost = v.get('outputs') or [], v.get('cost') or {}
        attempts = [f'{a.get("model")}:{a.get("error_kind")}' for a in v.get('attempts') or []]
        e = v.get('error') or {}
        ok('image', last == 'done' and outputs, f'{last} in {round(time.monotonic() - t0)} s, model {v.get("model")}, cost {cost.get("fen")} fen ({cost.get("state")}), '
           f'attempts {attempts or "none"}, outputs {[(o.get("kind"), o.get("w"), o.get("h")) for o in outputs]}' + (f', error {e.get("kind")} {clean(str(e.get("text", "")), 80)}' if e else ''))
    for size in ('full', 'thumb'):
        if not outputs: ok(f'media-{size}', False, 'no image output to link'); continue
        s, _, j = api('POST', '/api/muse/gen/media', {'refs': [outputs[0]['ref']], 'size': size})
        it = ((j or {}).get('items') or [{}])[0]
        if s != 200 or not it.get('ok'): ok(f'media-{size}', False, f'HTTP {s}, {it.get("code") or err(j)} {clean(str(it.get("reason") or reason(j)), 80)}'); continue
        fs, ct, data = fetch(it['url'])
        ok(f'media-{size}', fs == 200 and ct.startswith('image/'), f'link {it.get("kind")} {it.get("mime")} {it.get("bytes")} B'
           + (f', thumb {it.get("thumb")}' if size == 'thumb' else '') + f'; fetch HTTP {fs}, {ct}, {len(data)} B')
    digest = hashlib.sha256(PNG).hexdigest()
    s, _, j = api('POST', '/api/muse/gen/upload', {'kind': 'image', 'mime': 'image/png', 'bytes': len(PNG), 'sha256': digest})
    if s != 200 or not (j or {}).get('put_url'): ok('upload', False, f'sign HTTP {s}, {err(j)} {reason(j)}')
    else:
        ref, names = j.get('ref', ''), sorted((j.get('headers') or {}).keys())
        ps, _, _ = fetch(j['put_url'], 'PUT', PNG, dict(j.get('headers') or {}))
        ms, _, m = api('POST', '/api/muse/gen/media', {'refs': [ref], 'size': 'full'})
        it = ((m or {}).get('items') or [{}])[0]
        gs, gct, data = fetch(it['url']) if it.get('ok') else (None, it.get('code'), b'')
        same = hashlib.sha256(data).hexdigest() == digest
        ok('upload', ps in (200, 201, 204) and gs == 200 and same, f'sign HTTP {s} (ref {ref[:3]}…, header names {names}), PUT HTTP {ps}, '
           f'link HTTP {ms}, read back HTTP {gs} {gct}, same bytes {same}')
    # r41.1: a retry of the same request_id with the spending card flipped and a label changed is the same job, never a 409.
    if jobs:
        s2, _, j2 = api('POST', '/api/muse/gen/image', {**img_body, 'carded': not img_body.get('carded', False), 'project': 'r43 staging retry'})
        ok('gen-retry-same-job', s2 == 202 and (j2 or {}).get('job_id') == jobs[0], f'HTTP {s2}, same job {(j2 or {}).get("job_id") == jobs[0]}, code {err(j2)}')
    else: ok('gen-retry-same-job', False, 'no image job to retry')
    # r41.1: staging points both connectors at their http base and allows only nexus: nexus reaches its real upstream with a fake token
    # (expired), 剧壳 is refused before any upstream call.
    print('connectors: allowed nexus reaches its upstream, refused 剧壳 never does; records, sealing, startup and https-check lines', flush=True)
    s, _, j = api('GET', '/api/muse/connectors'); states = {c.get('id'): c.get('state') for c in (j or {}).get('connectors') or []}
    ok('connector-states', s == 200 and states == {'nexus': 'none', 'drama-shell': 'none'}, f'HTTP {s}, {states}')
    fake = 'r43-staging-fake-' + os.urandom(8).hex()
    s, _, j = api('PUT', '/api/muse/connectors/nexus/token', {'token': fake})
    ok('connector-allowed-nexus', s == 200 and (j or {}).get('state') == 'expired', f'HTTP {s}, state {(j or {}).get("state")} (expired = nexus answered over the allowed http base and refused the fake token)')
    s, _, j = api('PUT', '/api/muse/connectors/drama-shell/token', {'token': fake})
    ok('connector-refused-drama-shell', s == 503 and err(j) == 'connector_not_configured' and '明文' in str((j or {}).get('reason') or ''), f'HTTP {s}, code {err(j)}, reason {reason(j)}')
    yesterday = time.strftime('%Y-%m-%d', time.gmtime(time.time() + 8 * 3600 - 86400))
    s, _, j = api('GET', f'/api/muse/connectors/nexus/day?date={yesterday}')
    ok('connector-expired-read', s == 409 and err(j) == 'connector_expired', f'HTTP {s}, code {err(j)}')
    s, _, j = api('GET', '/api/muse/connectors/drama-shell/search?keyword=a&page=1')
    ok('connector-read-refused', s == 503 and err(j) == 'connector_not_configured', f'HTTP {s}, code {err(j)}')
    s, _, j = api('GET', '/api/muse/connectors/drama-shell/files/1/url')
    ok('connector-link-guard', s == 403 and err(j) == 'forbidden', f'HTTP {s}, code {err(j)}')
    cdir = S / 'accounts/connectors'
    try:
        db = sqlite3.connect(f'file:{cdir}/calls.sqlite?mode=ro', uri=True)
        try: rows = sorted(db.execute('SELECT connector, endpoint, result FROM connector_calls').fetchall())
        finally: db.close()
    except sqlite3.Error as e: rows = [('error', type(e).__name__, '')]
    ok('connector-records', rows == [('nexus', 'token-test', 'unauthorized')], f'calls.sqlite rows {rows} (剧壳 was refused before its upstream, so only nexus is recorded)')
    leaked = [p.name for p in cdir.glob('*.sqlite*') if p.is_file() and fake.encode() in p.read_bytes()] if cdir.is_dir() else ['(no connectors dir)']
    ok('connector-sealed', not leaked, f'fake token in clear in: {leaked or "none"}')
    gone = (api('DELETE', '/api/muse/connectors/nexus/token')[2] or {}).get('state')
    ok('connector-delete', gone == 'none', f'nexus after delete: {gone}')
    # r43: a 剧壳 drama is created once per request id (r42 answers no such route). 剧壳 is refused on staging, so nothing reaches it,
    # and a create that never left the gateway is forgotten. The create records stay in the staging connector folder.
    create_id = 'r43stage' + os.urandom(8).hex()    # 24 characters; the route takes [A-Za-z0-9_-]{16,64}
    s, _, j = api('PUT', f'/api/muse/connectors/drama-shell/creates/{create_id}', {'title': 'r43 staging', 'episode_count': 1})
    ok('connector-upload-route', s == 503 and err(j) == 'connector_not_configured' and '明文' in str((j or {}).get('reason') or ''), f'PUT creates/{create_id}: HTTP {s}, code {err(j)}, reason {reason(j)}')
    s, _, j = api('GET', f'/api/muse/connectors/drama-shell/creates/{create_id}'); j = j or {}
    ok('connector-create-state', s == 200 and j.get('request_id') == create_id and j.get('state') == 'none' and j.get('drama_id') is None,
       f'GET creates/{create_id}: HTTP {s}, state {j.get("state")}, drama {j.get("drama_id")}')
    staged, began = entry_state(cdir / 'creates.sqlite'), time.mktime(time.strptime(info['at'], '%Y-%m-%d %H:%M:%S'))
    # Staging may only write its own connector folder. A live creates.sqlite is a leak while the unit still runs r42 (which never makes one);
    # one written after r43 has started belongs to the live gateway.
    try: leak = os.lstat(Path(LIVE_CONNECTORS) / 'creates.sqlite').st_ctime >= began and show('WorkingDirectory') == R42
    except FileNotFoundError: leak = None
    ok('shell-creates-staging-only', staged is not None and staged[:3] == ('file', USER, '0600') and not leak,
       f'{cdir}/creates.sqlite: {described(staged)}; live connector folder: '
       + ('none' if leak is None else 'one, written since staging started while the unit still runs r42' if leak else 'one, from the live gateway or older than staging'))
    # r42: one import run as muse-gateway with the staging key and store, the live timer's bases and allowance. The test account
    # has no nexus token now, so the run must stop before any upstream call (no network in the sandbox).
    code = ("import {pathToFileURL} from 'node:url';const {main}=await import(pathToFileURL(" + json.dumps(R43 + '/shell-import.mjs') + ").href);"
            "process.exitCode=await main({...process.env,MUSE_CONNECTOR_KEY_FILE:process.env.CREDENTIALS_DIRECTORY+'/" + CKEY_ID + "'});")
    rc, out, er = sandbox('import', code, rw=(str(S),), creds=((CKEY_ID, str(S / 'connector.key')),), environment=(
        f'MUSE_SHELL_IMPORT_ACCOUNT={account}', f'MUSE_SHELL_IMPORT_ROOT={S}/shell-import', f'MUSE_CONNECTORS_DIR={cdir}',
        *[f'{n}={HTTP_BASES[c]}' for c, n in BASE_ENV.items()], 'MUSE_CONNECTOR_PLAINTEXT_ALLOWED=nexus,drama-shell'))
    said = re.findall(r'\[shell-import\] (\{"result":"[a-z:-]{1,60}"[^}]{0,120}\})', er)
    ok('shell-import-dry', rc == 0 and said == ['{"result":"not-ready:nexus:none"}'] and (S / 'shell-import').is_dir() and (cdir / 'shell-imports.sqlite').is_file(),
       f'exit {rc}, summary {said or [clean(l, 120) for l in er.splitlines()[-2:]]}, folder {(S / "shell-import").is_dir()}, db {(cdir / "shell-imports.sqlite").is_file()}')
    text = journal_text(SUNIT, info['at'])
    raw = next((l for l in text.splitlines() if l.startswith('[muse-connectors] ready')), '')
    ok('connector-startup-line', 'plain http refused for drama-shell' in raw and 'allowed by MUSE_CONNECTOR_PLAINTEXT_ALLOWED for nexus' in raw, f'startup line: {raw[:200]}')
    https_lines = [clean(l, 160) for l in text.splitlines() if l.startswith('[muse-connectors] ') and ('stays on plain http' in l or 'now uses https' in l)]
    ok('connector-https-check', any(l.startswith('[muse-connectors] nexus stays on plain http') for l in https_lines) and any(l.startswith('[muse-connectors] drama-shell stays on plain http') for l in https_lines),
       f'https check lines: {https_lines}')
    # r41: an invalid request 剧变 refuses comes back with a fixed reason, and the server log keeps 剧变's own code.
    bad = {'model': CHAT_MODEL, 'messages': [{'role': 'user', 'content': 'hi'}, {'role': 'assistant', 'content': None}, {'role': 'user', 'content': 'hi'}], 'max_tokens': 8, 'stream': False}
    s, _, j = api('POST', chat_path, bad); e = (j or {}).get('error') if isinstance((j or {}).get('error'), dict) else {}
    ok('refusal-reason', s == 400 and e.get('code') == 'invalid_request_error' and e.get('reason') == 'empty_content',
       f'HTTP {s}, code {e.get("code")}, reason {e.get("reason")}, message {clean(str(e.get("message") or ""), 80)}')
    time.sleep(2)
    logged = []
    for m in re.finditer(r'\{"event":"model_request_metadata".*\}', journal_text(SUNIT, info['at'])):
        try: rec = json.loads(m.group(0))
        except ValueError: continue
        if isinstance(rec.get('upstream_error'), dict): logged.append(rec['upstream_error'])
    last = logged[-1] if logged else {}
    ok('refusal-logged', bool(last) and last.get('code') == 'invalid_parameter_error' and not any(fake in str(v) for v in last.values()),
       f'{len(logged)} metadata rows with upstream_error; last code {last.get("code")}, type {last.get("type")}, message {clean(str(last.get("message") or ""), 60)}')
    # r42: the usage ledger keeps 剧变's request id for the chats above (result.json under the staging usage root).
    ids, results = [], 0
    for day in sorted((S / 'accounts/usage').glob('20*'))[-2:]:
        for result in (day / account).glob('*/result.json'):
            results += 1
            try: value = json.loads(result.read_text()).get('upstreamRequestId')
            except (OSError, ValueError): value = None
            if isinstance(value, str) and value: ids.append(value)
    ok('ledger-request-id', results > 0 and len(ids) >= max(1, results - 2), f'{len(ids)} of {results} settled chats keep 剧变\'s request id')
    # r43: Studio from r43's own copy, through the release's loader as muse-gateway; staging itself runs without Studio, as in r42.
    every, _, text = studio_check()
    ok('studio-config', every, text)
    print('quota stop: putting the test account on the staging stop list, waiting 32 s for the 30 s reread', flush=True)
    blocked([account]); time.sleep(32)
    try:
        s, _, j = api('POST', chat_path, chat_body)
        ok('quota-chat-unlimited', s == 200, f'HTTP {s} for an account on the stop list (chat is unlimited)' + ('' if s == 200 else f', code {err(j)} {reason(j)}'))
        s, _, j = api('POST', '/api/muse/gen/image', image_body('quota'))
        ok('quota-image', s == 402 and err(j) == 'quota_exhausted', f'HTTP {s}, code {err(j)}, reason {reason(j)}')
        if s == 202 and (j or {}).get('job_id'): jobs.append(j['job_id'])
    finally:
        blocked([])
    print('stop list cleared (the staging process rereads it within 30 s)')
    print(f'refused handshakes without a login: one other path, then /api/desktop/connect past the staging limit of {STAGE_REFUSED_RATE} a minute', flush=True)
    st, _, _, _ = ws('/api/desktop/elsewhere'); ok('ws-other-401', st == 401, f'HTTP {st}')
    st, _, fr, code = ws('/api/desktop/connect')
    ok('ws-connect-rejected', st == 101 and fr == [{'type': 'rejected', 'reason': 'login-invalid'}] and code == 1008, f'HTTP {st}, frames {fr}, close {code}')
    ws('/api/desktop/connect')
    st, h, _, _ = ws('/api/desktop/connect'); ok('ws-limit-429', st == 429 and h.get('retry-after') == '60', f'4th refusal in a minute: HTTP {st}, retry-after {h.get("retry-after")}')
    sm = summary(journal_text(SUNIT, info['at']))
    print(json.dumps({'rssGB': rss(pid), 'genReady': sm['genReady'], 'connectors': sm['connectors'], 'readOnlyWrites': sm['readOnlyWrites'], 'fatal': sm['fatal'],
                      'calls': sm['calls'], 'genJobsNotDone': sm['genJobsNotDone'], 'gen': sm['gen'], 'lines': sm['lines']}, ensure_ascii=False))
    if sm['readOnlyWrites']: steps['no-writes-outside-staging'] = False; print('FAIL: the staging process tried to write outside /var/lib/muse/staging-r43 (EROFS lines above)')
    record = {'at': time.strftime('%Y-%m-%d %H:%M:%S'), 'manifest': manifest_digest(), 'steps': steps, 'ok': bool(steps) and all(steps.values()), 'jobs': jobs}
    STAGE_RECORD.write_text(json.dumps(record) + '\n')
    print(f'== stage-check {"PASSED" if record["ok"] else "FAILED: " + " ".join(k for k, v in steps.items() if not v)}; record {STAGE_RECORD}')


def stage_stop():
    if show('LoadState', SUNIT) == 'loaded' and show('ActiveState', SUNIT) not in ('inactive', 'failed'):
        subprocess.run(['systemctl', 'stop', SUNIT], timeout=120)
    subprocess.run(['systemctl', 'reset-failed', SUNIT], capture_output=True)
    st = show('ActiveState', SUNIT)
    if st not in ('inactive', 'failed'): sys.exit(f'STOP: {SUNIT} is still {st}; nothing removed')
    for path in (S, SENV, PROBE_DIR):
        if path.is_symlink(): sys.exit(f'STOP: {path} is a link; remove it by hand')
        if path.exists(): shutil.rmtree(path); print(f'removed {path}')
    STAGING_JSON.unlink(missing_ok=True)
    try: jobs = json.loads(STAGE_RECORD.read_text()).get('jobs', [])
    except (OSError, ValueError): jobs = []
    print(f'{SUNIT}: stopped. Left in the TOS bucket on purpose: muse-gen/out/<month>/<job>/ of staging jobs {jobs or "none"} '
          'and one 1x1 PNG under muse-gen/in/<month>/. stage-check.json is kept for activate.')


def activate():
    accept = '--accept-stage-failures' in sys.argv
    ctx = report(probe=True); P = ctx['problems']
    if not ctx['key_ok']: P.append('the connector key file is not ready: ' + ctx['key_text'])
    if active(SUNIT) or S.exists(): P.append('staging is still set up; run stage-stop first')
    try: rec = json.loads(STAGE_RECORD.read_text())
    except (OSError, ValueError): rec = None; P.append('no stage-check record; run stage and stage-check first')
    if rec:
        if rec.get('manifest') != manifest_digest(): P.append('the release changed since stage-check')
        failed = [k for k, v in rec.get('steps', {}).items() if not v]
        if failed and not accept: P.append('stage-check failed (' + ' '.join(failed) + '); pass --accept-stage-failures to activate anyway')
        print(f'== stage-check record {rec.get("at")}: ' + ('all passed' if not failed else 'FAILED ' + ' '.join(failed)))
    if P: sys.exit('STOP: ' + '; '.join(P))
    t, epoch = time.strftime('%Y-%m-%d %H:%M:%S'), int(time.time())
    print('== nginx: ' + nginx_via('apply'), flush=True)
    write(OURS, dropin()); reload()
    try: files, unset, envs, creds = [p for p, _ in bus('EnvironmentFiles')], bus('UnsetEnvironment'), bus('Environment'), [tuple(c) for c in bus('LoadCredential')]
    except (RuntimeError, ValueError, KeyError): files, unset, envs, creds = [], [], [], []
    wanted = [f'MUSE_GEN_UNAVAILABLE={UNAVAILABLE}', PUBLIC_ENV, ROLES_ENV, CKEY_ENV_LIVE, STUDIO_ENV] + [f'{n}={v}' for n, v in bases()]
    if not set(wanted) <= set(envs) or (CKEY_ID, str(CKEY)) not in creds:
        OURS.unlink(missing_ok=True); reload()
        sys.exit("STOP: after daemon-reload the unit lacks r40's Environment= lines, r41's key credential, the connector bases, r42's public models or r43's "
                 "Studio settings; drop-in removed, nothing restarted")
    if show('WorkingDirectory') != R43 or files != ENV_FILES + [str(GEN_ENV), str(M27_ENV)] or not set(UNSET + RETIRED) <= set(unset):
        OURS.unlink(missing_ok=True); reload()
        sys.exit('STOP: after daemon-reload the unit is not what r43 needs (WorkingDirectory, EnvironmentFiles or UnsetEnvironment); drop-in removed, nothing restarted')
    print(f'drop-in {OURS.name} written; unit points at r43 (Studio settings {STUDIO_CONFIG}; public models from r42\'s drop-in, connector settings '
          "from r41.1's); restarting (one restart)", flush=True)
    try: res = health(R43)
    except Exception as e:
        OURS.unlink(missing_ok=True); reload()
        try: back = health(R42)
        except Exception as e2: sys.exit(f'STOP: r43 did not come up ({e}) AND the way back to r42 failed ({e2}): THE GATEWAY MAY BE DOWN, needs a person now (drop-in already removed)')
        sys.exit(f'STOP: r43 did not come up ({e}); drop-in removed, back on r42: {json.dumps(back)}')
    time.sleep(45)
    res.update(at=t, atEpoch=epoch, rssGB=rss(str(res['pid'])), **summary(journal_text(UNIT, t)))
    res['feedbackAiConfig'] = retire_feedback_ai()    # after the health check passed: a failure is reported, never rolled back
    STATE.write_text(json.dumps(res, ensure_ascii=False) + '\n'); print(json.dumps(res, ensure_ascii=False), flush=True)
    if not res.get('genReady') or ' off' in res['genReady']:
        print('WARNING: the generation relay is not fully on (see genReady); the gateway itself is healthy. r43.py undo puts r42 back within a minute.')
    if not str(res.get('connectors') or '').startswith('[muse-connectors] ready'):
        print(f'WARNING: connectors are not ready ({res.get("connectors")}); the gateway itself is healthy. r43.py undo puts r42 back within a minute.')
    fa = res['feedbackAiConfig']
    print('== feedback AI file: ' + (f'moved to {fa["to"]} ({fa["owner"]} {fa["mode"]}, {fa["bytes"]} B, unchanged {fa["unchanged"]})' if fa['moved'] else f'not moved: {fa["why"]}'))
    U = undo_problems()
    print('== undo dry run right after activation: ' + ('ready, r43.py undo returns to r42 with one restart' if not U else 'NOT READY: ' + '; '.join(U)))


def after():
    s = json.loads(STATE.read_text()); pid = show('MainPID')
    try: studio = [e.split('=', 1)[1] for e in bus('Environment') if e.startswith('MUSE_STUDIO_CONFIG=')]
    except (RuntimeError, ValueError, KeyError): studio = None
    where = "r43's" if studio == [str(STUDIO_CONFIG)] else "r23's" if studio == [R23_STUDIO_CONFIG] else 'unknown' if studio is None else 'another value' if studio else 'unset'
    print(json.dumps({'samePid': str(s['pid']) == pid, 'NRestarts': show('NRestarts'), 'cwd': cwd(pid), 'rssGB': rss(pid),
                      **summary(journal_text(UNIT, s['at'])), 'genRoutes': access_counts(s['atEpoch']), 'connectorRoutes': connector_counts(s['atEpoch']),
                      'desktopConnect': connect_counts(s['atEpoch']), 'studioConfig': where,
                      'feedbackAiConfig': {str(FEEDBACK_AI): described(entry_state(FEEDBACK_AI)), str(RETIRED_AI): described(entry_state(RETIRED_AI))}}, ensure_ascii=False))


def undo_problems():
    """Preconditions for undo; an empty list means removing our drop-in lands on r42."""
    P = []
    if not OURS.exists(): P.append(f'{OURS.name} is not installed: nothing to undo')
    if not R38_DROPIN.is_file(): P.append(f'{R38_DROPIN.name} is missing: removing ours would not land on r42')
    if any(not (D / n).is_file() for n in LIVE_DROPINS): P.append('a feedback drop-in or one of r40\'s, r41\'s, r41.1\'s, r42\'s is missing: removing ours would not land on r42')
    try: r42_lines = R42_DROPIN.read_text(encoding='utf-8', errors='replace').splitlines()
    except OSError: r42_lines = []
    if f'WorkingDirectory={R42}' not in r42_lines: P.append(f'{R42_DROPIN.name} does not set WorkingDirectory={R42}: removing ours would not land on r42')
    if not Path(R42, 'gateway.mjs').is_file(): P.append('the r42 release is missing')
    later = [p.name for p in D.glob('*.conf') if p.name > OURS.name]
    if later: P.append('drop-ins sort after ours: ' + ', '.join(later))
    # r42 runs with r23's Studio settings, whose backend reaches r5's node_modules through a link.
    cfg, modules = entry_state(Path(R23_STUDIO_CONFIG)), entry_state(Path(R5_MODULES))
    if not cfg or cfg[0] != 'file' or not modules or modules[0] != 'folder': P.append(f'{R23_STUDIO_CONFIG} or {R5_MODULES} is missing: r42 would stop at start with its Studio settings')
    fine, text = r42_feedback()
    if not fine: P.append(f"r42's feedback store refuses the live records ({text}): r42 would stop at start; r43's journal names a damaged record it skipped "
                          '("[muse-feedback] skipped damaged record"); move that record\'s folder out of the feedback folder first')
    return P


def undo():
    dry = '--dry-run' in sys.argv
    wd, pid = show('WorkingDirectory'), show('MainPID')
    print(f'{UNIT}: {show("ActiveState")}, pid {pid}, runs {wd}')
    P = undo_problems()
    back = entry_state(RETIRED_AI) is not None
    print('plan: ' + (f'move {RETIRED_AI} back to {FEEDBACK_AI} if that path is free (rename only); ' if back else '') + 'remove ' + str(OURS)
          + '; daemon-reload; check the unit points at r42; restart; kill the old process if still stopping after 20 s; health GET /login 200 on r42 within 55 s')
    print("  in-flight generation jobs become uncertain at shutdown; r42 runs Studio from r23's settings again (r23's backend, its node_modules a link "
          'into r5) and gets MUSE_FEEDBACK_AI_CONFIG from its own drop-in again (no gateway reads it); r42 has no PUT/GET .../drama-shell/creates/<id> '
          '(a client that creates 剧壳 dramas that way gets no create; creates.sqlite stays unread in the connector folder); on r42 a 503 '
          'upstream_unavailable carries no Retry-After, so Desktop retries a supplier out of money for about four minutes before it switches route, '
          "and a damaged feedback record stops the gateway at start (undo first checks that r42's own feedback store opens the live records)")
    if P: sys.exit('STOP: ' + '; '.join(P))
    if dry: print('dry run: preconditions hold; nothing changed'); return
    if back: print('feedback AI file: ' + restore_feedback_ai(), flush=True)
    print('nginx: ' + nginx_via('undo'), flush=True)
    OURS.unlink(); reload()
    if show('WorkingDirectory') != R42: sys.exit('STOP: after removing the drop-in the unit does not point at r42; nothing restarted; needs a person')
    try: print(json.dumps(health(R42, timeout=55, kill_after=20)))
    except Exception as e: sys.exit(f'STOP: undo restarted but health did not recover ({e}): THE GATEWAY MAY BE DOWN, needs a person now')


def main():
    mode = sys.argv[1] if len(sys.argv) > 1 else ''
    if os.geteuid() != 0: sys.exit('STOP: run as root')
    if mode not in ('check', 'stage', 'stage-check', 'stage-stop', 'activate', 'after', 'undo'): sys.exit(__doc__)
    bad = [a for a in sys.argv[2:] if not any(a == f or (f.endswith('=') and a.startswith(f)) for f in FLAGS.get(mode, ()))]
    if bad: sys.exit('STOP: unknown or misspelled arguments for ' + mode + ': ' + ' '.join(bad) + ' (flags take the form --name=value)')
    wrong = [n for n, v in LOCK if not LOCK_FORMAT[n].fullmatch(v)]
    if wrong: sys.exit('STOP: wrong format: ' + ' '.join(wrong) + ' (owner: 16 lowercase hex; device: an installation UUID)')
    lock = open(OPS / '.lock', 'w')
    try: fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
    except BlockingIOError: sys.exit('STOP: another r43.py is running')
    if mode == 'check':
        P = report(probe=True)['problems']
        sys.exit('STOP: ' + '; '.join(P)) if P else print('== check passed')
    elif mode == 'stage': stage()
    elif mode == 'stage-check': stage_check()
    elif mode == 'stage-stop': stage_stop()
    elif mode == 'activate': activate()
    elif mode == 'after': after()
    elif mode == 'undo': undo()

main()
