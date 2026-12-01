"""Generate r43.py and r43-build.sh from the live r42 scripts by checked text replacements. Run locally, in this repository:
    python3 make-r43.py <full 40-hex commit>
Every replaced text must occur exactly as often as stated, so a changed r42 script stops the generator instead of leaving a
half-renamed r43. The commit must be local main or an ancestor of it (ALLOW_OFF_MAIN=1 overrides, as for the release drivers)
and contain r42's commit and the commits r43's texts describe; the files it removes from r42's muse-accounts become the
build's expected removals. Writes r43.py and r43-build.sh next to this file after parsing r43.py; the same commit gives the
same files."""
import ast, os, re, subprocess, sys
from pathlib import Path

HERE = Path(__file__).resolve().parent
OLD = HERE.parent / 'r42-20261128'
R42_COMMIT = '106b56917ee03649faf8cbfb8a03b6b374365b06'
# The changes r43's texts name (Retry-After on a supplier out of money, 剧变's request id per attempt, a damaged feedback record
# skipped at start, a 剧壳 drama created once per request id, and the start fix after that merge) and the removal of the feedback
# processor socket, which r43 does not set up.
NAMED = ['6feab8931f', '18b5d6aa16', '8f1ecb9ede', 'cc63243239', '3c0712d5b8', 'ce68e21002']

if len(sys.argv) != 2 or not re.fullmatch(r'[0-9a-f]{40}', sys.argv[1]): sys.exit(__doc__)
C = sys.argv[1]; C10 = C[:10]


def git(*args):
    return subprocess.run(['git', '-C', str(HERE), *args], capture_output=True, text=True)


if git('cat-file', '-e', C + '^{commit}').returncode: sys.exit(f'STOP: {C} is not a commit in this repository')
if os.environ.get('ALLOW_OFF_MAIN') != '1' and git('merge-base', '--is-ancestor', C, 'refs/heads/main').returncode:
    sys.exit(f'STOP: {C10} is not local main or an ancestor of it (ALLOW_OFF_MAIN=1 overrides)')
for need in [R42_COMMIT, *NAMED]:
    if git('merge-base', '--is-ancestor', need, C).returncode: sys.exit(f'STOP: {C10} does not contain {need[:10]}')
gone = git('diff', '--no-renames', '--name-only', '--diff-filter=D', R42_COMMIT, C, '--', ':(top)services/muse-accounts')
if gone.returncode: sys.exit('STOP: git diff failed: ' + gone.stderr.strip()[:200])
REMOVED = sorted('gateway/' + p for p in gone.stdout.splitlines() if p)


def sub(text, old, new, count=1):
    n = text.count(old)
    if n != count: sys.exit(f'STOP: {n} occurrences instead of {count} of {old[:100]!r}')
    return text.replace(old, new)


def rsub(text, pattern, new, count):
    out, n = re.subn(pattern, new, text)
    if n != count: sys.exit(f'STOP: {n} matches instead of {count} of {pattern}')
    return out


def between(text, start, end, new):
    """Replace from `start` (included) to `end` (kept); each marker must occur once."""
    for marker in (start, end):
        if text.count(marker) != 1: sys.exit(f'STOP: marker {marker[:60]!r} occurs {text.count(marker)} times')
    i, j = text.index(start), text.index(end)
    return text[:i] + new + text[j:]


# ================================================================ r43.py
py = (OLD / 'r42.py').read_text(encoding='utf-8')
# R42 is the new release in r42.py and becomes R43; R411 (the live r41.1 release) becomes R42. R411_DROPIN keeps its name.
py = rsub(py, r'\bR42\b', 'R43', 13)
py = rsub(py, r'\bR411\b', 'R42', 7)

py = between(py, '"""Gateway switch', 'import base64', r'''"""Gateway switch r42 -> r43: a supplier out of money answers 503 upstream_unavailable with Retry-After: 3600, 剧变's request id
 stays with the attempt it belongs to, a damaged feedback record is skipped at start instead of stopping the gateway, and a 剧壳
 drama is created once per request id (PUT .../drama-shell/creates/<id>, recorded in creates.sqlite beside the connector databases)
 (commit __C10__); the 剧壳 import fixes in that commit reach the import through its own timer (shell-import-timer.py), not through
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
'''.replace('__C10__', C10))
py = sub(py, 'import base64, fcntl,', 'import base64, errno, fcntl,')

# ---- names, paths and drop-ins
py = sub(py, "COMMIT = '106b56917ee03649faf8cbfb8a03b6b374365b06'", f"COMMIT = '{C}'")
py = sub(py, "OPS = Path('/opt/muse/platform/operations/gateway-r42-20261128')", "OPS = Path('/opt/muse/platform/operations/gateway-r43-20261128')")
py = sub(py, "OURS = D / 'zzzzzzzzzzzzzzz-r42-20261128.conf'        # fifteen z: after r41.1's",
         "R42_DROPIN = D / 'zzzzzzzzzzzzzzz-r42-20261128.conf'    # fifteen z; stays and supplies the six public models\n"
         "OURS = D / 'zzzzzzzzzzzzzzzz-r43-20261128.conf'         # sixteen z: after r42's")
py = sub(py, """# Live since 2026-11-28 15:50: r38's drop-in, Codex's two feedback drop-ins, r40's, r41's and r41.1's, in that order.
LIVE_DROPINS = ['zzzzzzzzzz-feedback-inbox-20261127.conf', 'zzzzzzzzzzz-feedback-files-20261127.conf', R40_DROPIN.name, R41_DROPIN.name, R411_DROPIN.name]
LIVE_RELEASE = '/opt/muse/platform/releases/20261128-r41.1'""",
         """# Live since r42's activation on 2026-11-28: r38's drop-in, Codex's two feedback drop-ins, r40's, r41's, r41.1's and r42's, in that order.
LIVE_DROPINS = ['zzzzzzzzzz-feedback-inbox-20261127.conf', 'zzzzzzzzzzz-feedback-files-20261127.conf', R40_DROPIN.name, R41_DROPIN.name, R411_DROPIN.name,
                R42_DROPIN.name]
LIVE_RELEASE = '/opt/muse/platform/releases/20261128-r42'""")
py = sub(py, "RELEASE = Path(f'{R}/20261128-r42'); R43 = f'{RELEASE}/{SUB}'", "RELEASE = Path(f'{R}/20261128-r43'); R43 = f'{RELEASE}/{SUB}'")
py = sub(py, "MANIFEST, OPS_MANIFEST = RELEASE / 'r42-manifest.sha256', OPS / 'r42-manifest.sha256'",
         "MANIFEST, OPS_MANIFEST = RELEASE / 'r43-manifest.sha256', OPS / 'r43-manifest.sha256'")
py = sub(py, "         'MUSE_ZHIPU_DIRECT_GRACE_MS', 'MUSE_USAGE_RATE_PER_MINUTE', 'MUSE_DESKTOP_MODEL_MAX_ACTIVE', 'MUSE_DESKTOP_MODEL_MAX_TOTAL']\n",
         "         'MUSE_ZHIPU_DIRECT_GRACE_MS', 'MUSE_USAGE_RATE_PER_MINUTE', 'MUSE_DESKTOP_MODEL_MAX_ACTIVE', 'MUSE_DESKTOP_MODEL_MAX_TOTAL']\n"
         "# r43's drop-in also unsets this one: no gateway reads it (r42 did not either); its own drop-in, zzzz-feedback-20261119.conf, stays.\n"
         "RETIRED = ['MUSE_FEEDBACK_AI_CONFIG']\n")
py = sub(py, "STAGE_UNSET = UNSET + ['MUSE_STUDIO_CONFIG',", "STAGE_UNSET = UNSET + RETIRED + ['MUSE_STUDIO_CONFIG',")
py = sub(py, "SUNIT, SPORT, SMODEL_PORT = 'muse-r42-staging.service', 19395, 19396", "SUNIT, SPORT, SMODEL_PORT = 'muse-r43-staging.service', 19395, 19396")
py = sub(py, "S = Path('/var/lib/muse/staging-r42');", "S = Path('/var/lib/muse/staging-r43');")
py = sub(py, "'/run/credentials/muse-r42-staging.service/'", "'/run/credentials/muse-r43-staging.service/'")
py = sub(py, "CKEY_SIZES = {32: 'raw 32 bytes', 33: 'raw 32 bytes + newline', 44: 'base64', 45: 'base64 + newline', 64: '64 hex', 65: '64 hex + newline'}\n",
         "CKEY_SIZES = {32: 'raw 32 bytes', 33: 'raw 32 bytes + newline', 44: 'base64', 45: 'base64 + newline', 64: '64 hex', 65: '64 hex + newline'}\n"
         + r'''# r43: Studio from the release's own copy. MUSE_STUDIO_CONFIG (drop-in 99-muse-studio.conf) names r23's file today, whose backend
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
''')
py = sub(py, "'MUSE_MARKET_CONFIG', 'MUSE_FEEDBACK_AI_CONFIG', 'MUSE_ADMIN_HOSTS'", "'MUSE_MARKET_CONFIG', 'MUSE_ADMIN_HOSTS'")
py = sub(py, "# r41.1's drop-in: plain http accepted by the owner on 2026-11-28; r42 only checks it", "# r41.1's drop-in: plain http accepted by the owner on 2026-11-28; r43 only checks it")

# ---- lstat helpers for the Studio tree and the feedback AI file
py = sub(py, "    return True, f'{CKEY}: root:root 0600, {st.st_size} bytes ({CKEY_SIZES[st.st_size]}); contents never read'\n",
         "    return True, f'{CKEY}: root:root 0600, {st.st_size} bytes ({CKEY_SIZES[st.st_size]}); contents never read'\n" + r'''def entry_state(path):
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
''')
py = sub(py, "f'--unit=muse-r42-{name}-{os.getpid()}'", "f'--unit=muse-r43-{name}-{os.getpid()}'")

# ---- the settings probe and the name report: the probed release is r43
py = sub(py, "# r41.1's own startup validators, run with the exact environment r41.1 will get.", "# r43's own startup validators, run with the exact environment r43 will get.")
py = sub(py, "const account=await store.create('r42stage',", "const account=await store.create('r43stage',")
py = sub(py, "console.log(JSON.stringify({accountId:account.id}));\n\"\"\"\n", "console.log(JSON.stringify({accountId:account.id}));\n\"\"\"\n" + r'''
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
''')
py = sub(py, "'refused': [n for n in names if n in UNSET]}", "'refused': [n for n in names if n in UNSET],\n              'unset by r43': [n for n in names if n in RETIRED]}")
py = sub(py, "f'other r41.1 settings: {len(switches)}', f'not read by r41.1: {len(rest) - len(switches)}'",
         "f'other r43 settings: {len(switches)}', f'not read by r43: {len(rest) - len(switches)}'")
py = sub(py, "'manifest missing (r42-build.sh not run?)'", "'manifest missing (r43-build.sh not run?)'")
py = sub(py, "'== r42 settings probe (as muse-gateway, live env files + the r40, r41, r41.1 and r42 drop-in settings; read-only, no network)'",
         "'== r43 settings probe (as muse-gateway, live env files + the r40, r41, r41.1, r42 and r43 drop-in settings; read-only, no network)'")
py = sub(py, "stop('the r42 release is not built'); return", "stop('the r43 release is not built'); return")
py = sub(py, "| set(BASE_ENV.values()) | {'MUSE_CONNECTOR_PLAINTEXT_ALLOWED'}]", "| set(BASE_ENV.values()) | {'MUSE_CONNECTOR_PLAINTEXT_ALLOWED', 'MUSE_STUDIO_CONFIG'}]")
py = sub(py, "'copy of the unit Environment= entries for the r41.1 probe; removed after it'", "'copy of the unit Environment= entries for the r43 probe; removed after it'")
py = sub(py, "environment=['MUSE_FEISHU_ORGANIZATION_SYNC=off', f'MUSE_GEN_UNAVAILABLE={UNAVAILABLE}', PUBLIC_ENV, ROLES_ENV, CKEY_ENV_LIVE]",
         "environment=['MUSE_FEISHU_ORGANIZATION_SYNC=off', f'MUSE_GEN_UNAVAILABLE={UNAVAILABLE}', PUBLIC_ENV, ROLES_ENV, CKEY_ENV_LIVE, STUDIO_ENV]")
py = sub(py, "[f'{n}={v}' for n, v in LOCK], unset=UNSET)", "[f'{n}={v}' for n, v in LOCK], unset=UNSET + RETIRED)")
py = sub(py, "stop(f'the r41.1 settings probe did not finish (exit {rc})')", "stop(f'the r43 settings probe did not finish (exit {rc})')")
py = sub(py, "incomplete in the r41.1 environment", "incomplete in the r43 environment")
py = sub(py, "invalid in the r41.1 environment", "invalid in the r43 environment")
py = sub(py, "connector settings are not what r41.1 expects", "connector settings are not what r43 expects")
anchor = """    elif c: print(f'  effective connector bases: nexus {c.get("nexus")}, 剧壳 {c.get("shell")}; plain http allowed: {", ".join(c.get("plaintextAllowed") or []) or "none"}')\n"""
py = sub(py, anchor, anchor + r'''    # r43: a Studio setting the loader refuses stops the gateway at start, and activate would then fall back to r42 with a second restart.
    every, start, text = studio_check()
    print('  Studio (r43): ' + text)
    if not start: stop("r43's Studio settings are not ready: " + text)
    elif not every: print("  note: stage-check's studio-config fails on the better-sqlite3 results above")
''')

# ---- report(): the unit runs r42 with r42's drop-in and r23's Studio settings
py = sub(py, "    if wd != R42: stop(f'the unit runs {wd}, not r41.1')\n    elif cwd(pid) != R42: stop('the running process is not in r41.1')",
         "    if wd != R42: stop(f'the unit runs {wd}, not r42')\n    elif cwd(pid) != R42: stop('the running process is not in r42')")
py = sub(py, "    if not R411_DROPIN.is_file(): stop(f'{R411_DROPIN.name} is missing')\n",
         "    if not R411_DROPIN.is_file(): stop(f'{R411_DROPIN.name} is missing')\n    if not R42_DROPIN.is_file(): stop(f'{R42_DROPIN.name} is missing')\n")
py = sub(py, r"stop('drop-ins after r38 are not the two feedback ones, r40\'s, r41\'s and r41.1\'s: ' + ', '.join(later))",
         r"stop('drop-ins after r38 are not the two feedback ones, r40\'s, r41\'s, r41.1\'s and r42\'s: ' + ', '.join(later))")
py = sub(py, "stop(f'live ExecStart is not r41.1 ({LIVE_RELEASE});", "stop(f'live ExecStart is not r42 ({LIVE_RELEASE});")
# EnvironmentFile= beats Environment=: an env file setting MUSE_STUDIO_CONFIG would override r43's drop-in.
py = sub(py, "    for n in ('MUSE_CONNECTOR_KEY_FILE', 'MUSE_CONNECTORS_DIR', 'MUSE_NEXUS_BASE', 'MUSE_DRAMA_SHELL_BASE', 'MUSE_CONNECTOR_PLAINTEXT_ALLOWED'):",
         "    for n in ('MUSE_CONNECTOR_KEY_FILE', 'MUSE_CONNECTORS_DIR', 'MUSE_NEXUS_BASE', 'MUSE_DRAMA_SHELL_BASE', 'MUSE_CONNECTOR_PLAINTEXT_ALLOWED',\n"
         "              'MUSE_STUDIO_CONFIG'):")
py = sub(py, "is set in a live env file and stays in force under r41.1')", "is set in a live env file and stays in force under r43')")
py = sub(py, "    console_report()\n", r'''    print(f"== Studio (r43): r43's drop-in sets MUSE_STUDIO_CONFIG={STUDIO_CONFIG}; removing it returns to r23's file")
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
''')

# ---- the drop-in
py = between(py, 'def dropin():', '# ---- journal and access log ----', r'''def dropin():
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

''')


py = sub(py, "    write(OURS, dropin()); reload()",
         "    print('== nginx: ' + nginx_via('apply'), flush=True)\n    write(OURS, dropin()); reload()")

# ---- staging (MUSE_STUDIO_CONFIG stays unset there, as in r42)
py = sub(py, "f'--description=Muse gateway r42 staging (127.0.0.1:{SPORT}; state in /var/lib/muse/staging-r42)']",
         "f'--description=Muse gateway r43 staging (127.0.0.1:{SPORT}; state in /var/lib/muse/staging-r43)']")
py = sub(py, "'r42 staging override: last EnvironmentFile, so it wins; paths, ports and connector bases; removed by stage-stop'",
         "'r43 staging override: last EnvironmentFile, so it wins; paths, ports and connector bases; removed by stage-stop'")
py = sub(py, "print(f'  test account r42stage {account};", "print(f'  test account r43stage {account};")

# ---- stage-check: labels, then studio-config before the quota stop
py = sub(py, "    if cwd(pid) != R43: sys.exit('STOP: the staging process is not in r42')", "    if cwd(pid) != R43: sys.exit('STOP: the staging process is not in r43')")
py = sub(py, "'reason': 'r42 staging quota check'}", "'reason': 'r43 staging quota check'}")
py = sub(py, "tmp = S_BLOCKED.with_name('.blocked.r42.tmp')", "tmp = S_BLOCKED.with_name('.blocked.r43.tmp')")
py = sub(py, "def image_body(tag): return {'request_id': f'r42stage-{int(time.time())}-{tag}', 'project': 'r42 staging',",
         "def image_body(tag): return {'request_id': f'r43stage-{int(time.time())}-{tag}', 'project': 'r43 staging',")
py = sub(py, "{'request_id': f'r42stage-{int(time.time())}-video'", "{'request_id': f'r43stage-{int(time.time())}-video'")
py = sub(py, "'project': 'r42 staging retry'", "'project': 'r43 staging retry'")
py = sub(py, "fake = 'r411-staging-fake-' + os.urandom(8).hex()", "fake = 'r43-staging-fake-' + os.urandom(8).hex()")
# 3c0712d5b8 replaced POST .../dramas with PUT .../creates/<request id>; the refused create is forgotten, so GET answers state none.
py = sub(py, """    # r42: the 剧壳 upload routes exist (r41.1 answers 405 to this POST); 剧壳 is refused on staging, so nothing reaches it.
    s, _, j = api('POST', '/api/muse/connectors/drama-shell/dramas', {'title': 'r42 staging', 'episode_count': 1})
    ok('connector-upload-route', s == 503 and err(j) == 'connector_not_configured' and '明文' in str((j or {}).get('reason') or ''), f'HTTP {s}, code {err(j)}, reason {reason(j)}')
""", r'''    # r43: a 剧壳 drama is created once per request id (r42 answers no such route). 剧壳 is refused on staging, so nothing reaches it,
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
''')
anchor = "    print('quota stop: putting the test account on the staging stop list, waiting 32 s for the 30 s reread', flush=True)\n"
py = sub(py, anchor, r'''    # r43: Studio from r43's own copy, through the release's loader as muse-gateway; staging itself runs without Studio, as in r42.
    every, _, text = studio_check()
    ok('studio-config', every, text)
''' + anchor)
py = sub(py, "'FAIL: the staging process tried to write outside /var/lib/muse/staging-r42 (EROFS lines above)'",
         "'FAIL: the staging process tried to write outside /var/lib/muse/staging-r43 (EROFS lines above)'")

# ---- activate
py = sub(py, "    wanted = [f'MUSE_GEN_UNAVAILABLE={UNAVAILABLE}', PUBLIC_ENV, ROLES_ENV, CKEY_ENV_LIVE] + [f'{n}={v}' for n, v in bases()]",
         "    wanted = [f'MUSE_GEN_UNAVAILABLE={UNAVAILABLE}', PUBLIC_ENV, ROLES_ENV, CKEY_ENV_LIVE, STUDIO_ENV] + [f'{n}={v}' for n, v in bases()]")
py = sub(py, "\"STOP: after daemon-reload the unit lacks r40's Environment= lines, r41's key credential or the connector bases; drop-in removed, nothing restarted\"",
         "\"STOP: after daemon-reload the unit lacks r40's Environment= lines, r41's key credential, the connector bases, r42's public models or r43's \"\n"
         "                 \"Studio settings; drop-in removed, nothing restarted\"")
py = sub(py, "or not set(UNSET) <= set(unset):", "or not set(UNSET + RETIRED) <= set(unset):")
py = sub(py, "'STOP: after daemon-reload the unit is not what r42 needs (WorkingDirectory, EnvironmentFiles or UnsetEnvironment);",
         "'STOP: after daemon-reload the unit is not what r43 needs (WorkingDirectory, EnvironmentFiles or UnsetEnvironment);")
py = sub(py, "print(f'drop-in {OURS.name} written; unit points at r42 (six public models; connector settings from r41.1); restarting (one restart)', flush=True)",
         r"print(f'drop-in {OURS.name} written; unit points at r43 (Studio settings {STUDIO_CONFIG}; public models from r42\'s drop-in, connector settings '"
         "\n          \"from r41.1's); restarting (one restart)\", flush=True)")
py = sub(py, "STOP: r42 did not come up ({e}) AND the way back to r41.1 failed", "STOP: r43 did not come up ({e}) AND the way back to r42 failed")
py = sub(py, "STOP: r42 did not come up ({e}); drop-in removed, back on r41.1:", "STOP: r43 did not come up ({e}); drop-in removed, back on r42:")
py = sub(py, "    STATE.write_text(json.dumps(res, ensure_ascii=False) + '\\n'); print(json.dumps(res, ensure_ascii=False), flush=True)\n",
         "    res['feedbackAiConfig'] = retire_feedback_ai()    # after the health check passed: a failure is reported, never rolled back\n"
         "    STATE.write_text(json.dumps(res, ensure_ascii=False) + '\\n'); print(json.dumps(res, ensure_ascii=False), flush=True)\n")
py = sub(py, "r42.py undo puts r41.1 back within a minute.", "r43.py undo puts r42 back within a minute.", 2)
py = sub(py, "    U = undo_problems()\n", r'''    fa = res['feedbackAiConfig']
    print('== feedback AI file: ' + (f'moved to {fa["to"]} ({fa["owner"]} {fa["mode"]}, {fa["bytes"]} B, unchanged {fa["unchanged"]})' if fa['moved'] else f'not moved: {fa["why"]}'))
    U = undo_problems()
''')
py = sub(py, "'ready, r42.py undo returns to r41.1 with one restart'", "'ready, r43.py undo returns to r42 with one restart'")

# ---- after, and undo lands on r42 with r23's Studio settings
py = between(py, 'def after():', 'def main():', r'''def after():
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
    OURS.unlink(); reload()
    if show('WorkingDirectory') != R42: sys.exit('STOP: after removing the drop-in the unit does not point at r42; nothing restarted; needs a person')
    try: print(json.dumps(health(R42, timeout=55, kill_after=20)))
    except Exception as e: sys.exit(f'STOP: undo restarted but health did not recover ({e}): THE GATEWAY MAY BE DOWN, needs a person now')


''')
py = sub(py, "sys.exit('STOP: another r42.py is running')", "sys.exit('STOP: another r43.py is running')")

for name in ('zzzzzzzzzzzzzzz-r42-20261128.conf', 'zzzzzzzzzzzzzzzz-r43-20261128.conf'):
    if py.count(f"'{name}'") != 1: sys.exit(f'STOP: {name} is not named exactly once')
ast.parse(py, 'r43.py')

# ================================================================ r43-build.sh
sh = (OLD / 'r42-build.sh').read_text(encoding='utf-8')
sh = sub(sh, """# Build r42 = the live r41.1 release with services/muse-accounts and muse-libtv-cli.mjs taken from commit 106b56917e, in a NEW release
# directory. Since r41.1: 剧变 request ids (edbecd5bd4), unlimited chat (f56b9cadd3), supplier-credit refusals (8c69daf8a4),
# 剧壳 import command (dd7d07af4d), 剧壳 upload routes (dd356842e7) and their own write limit (106b56917e).
# Root, on the server. Never touches the live unit, its drop-ins, /etc, /var/lib or the r41.1 release; never restarts anything.""",
         f"""# Build r43 = the live r42 release with services/muse-accounts and muse-libtv-cli.mjs taken from commit {C10}, in a NEW release
# directory with a Studio of its own. Since r42 (106b56917e): Retry-After on a supplier out of money (6feab8931f), 剧变's request id
# kept with its own attempt (18b5d6aa16), a damaged feedback record skipped at start (8f1ecb9ede), and a 剧壳 drama created once per
# request id with its records in shell-creates.mjs's creates.sqlite (3c0712d5b8, started again by ce68e21002); the 剧壳 import fixes
# in that commit reach the import through its own timer (shell-import-timer.py), not through this release.
# Studio: the copied studio/backend-node and studio/frontweb/dist must equal r23's file by file; the backend's node_modules link into
# r5 becomes a real copy of r5's, checked file by file; no link under studio/ may leave the release; studio-config.json is r23's
# Studio settings with only backendRoot and webDistRoot moved into r43, checked as muse-gateway by the release's own loader.
# Root, on the server. Reads r23's Studio settings and r5's node_modules; never touches the live unit, its drop-ins, /etc, /var/lib,
# r5, r23 or the r42 release; never restarts anything.""")
sh = sub(sh, """#   muse-accounts-106b56917e.tar   git archive of services/muse-accounts at 106b56917e
#   muse-libtv-cli-106b56917e.tar  git archive of integrations/localminidrama/compatibility/muse-libtv-cli.mjs at 106b56917e""",
         f"""#   muse-accounts-{C10}.tar   git archive of services/muse-accounts at {C10}
#   muse-libtv-cli-{C10}.tar  git archive of integrations/localminidrama/compatibility/muse-libtv-cli.mjs at {C10}""")
sh = sub(sh, 'O="$R/.artifacts/gateway-r42/ops/out"; C=106b56917e', f'O="$R/.artifacts/gateway-r43/ops/out"; C={C10}')
sh = sub(sh, """#   # C must contain r41.1's commit, or r41.1's gateway changes silently go back:
#   git -C "$R" merge-base --is-ancestor 5d95dc4224 "$C" || exit 1""",
         """#   # C must contain r42's commit, or r42's gateway changes silently go back:
#   git -C "$R" merge-base --is-ancestor 106b56917e "$C" || exit 1""")
sh = sub(sh, "$NEW/r42-manifest.sha256 (sha256 of every shipped file,", "$NEW/r43-manifest.sha256 (sha256 of every shipped file,")
sh = sub(sh, "# paths relative to $NEW), $NEW/SOURCE_COMMIT, a copy of the manifest in $OPS, the file-level diff against r41.1 in $OPS/r42-diff.txt.",
         "# paths relative to $NEW), $NEW/SOURCE_COMMIT, a copy of the manifest in $OPS, the file-level diff against r42 in $OPS/r43-diff.txt,\n"
         "# $NEW/studio-config.json (0600, owned like r23's) and the sha256 of r23's Studio files in $OPS/r23-studio.sha256.")
sh = sub(sh, "OPS=/opt/muse/platform/operations/gateway-r42-20261128", "OPS=/opt/muse/platform/operations/gateway-r43-20261128")
sh = sub(sh, """SRC=$R/20261128-r41.1              # the live release: r41's real files with muse-accounts from 5d95dc4224
LIVE=$R/20261128-r41.1
NEW=$R/20261128-r42""",
         """SRC=$R/20261128-r42                # the live release: r41.1's real files with muse-accounts from 106b56917e
LIVE=$R/20261128-r42
NEW=$R/20261128-r43""")
sh = sub(sh, "NODE=/opt/muse/runtime/node-v22.22.0-linux-x64/bin/node\n",
         "NODE=/opt/muse/runtime/node-v22.22.0-linux-x64/bin/node\n"
         "R23=$R/20261115-r23-tool-finish     # MUSE_STUDIO_CONFIG names $R23/studio-config.json today (drop-in 99-muse-studio.conf)\n"
         "R5_MODULES=$R/20261113-r5/studio/backend-node/node_modules    # where r23's and r42's backend-node/node_modules links point\n"
         "BACKEND=studio/backend-node\n"
         "WEB=studio/frontweb/dist\n")
sh = sub(sh, "C=106b56917e\nC_FULL=106b56917ee03649faf8cbfb8a03b6b374365b06", f"C={C10}\nC_FULL={C}")
sh = sub(sh, '[ "$PARTIAL" = "$R/20261128-r42.partial" ]', '[ "$PARTIAL" = "$R/20261128-r43.partial" ]')
sh = sub(sh, """case "$EXEC" in *"$LIVE/$SUB/gateway.mjs"*) ;; *) echo "STOP: the live ExecStart is not $LIVE"; exit 1;; esac\n""",
         """case "$EXEC" in *"$LIVE/$SUB/gateway.mjs"*) ;; *) echo "STOP: the live ExecStart is not $LIVE"; exit 1;; esac
ENVS=$(systemctl show muse-minimal-accounts -p Environment --value)    # matched, never printed
case " $ENVS " in *" MUSE_STUDIO_CONFIG=$R23/studio-config.json "*) ;; *) echo "STOP: the unit's MUSE_STUDIO_CONFIG is not $R23/studio-config.json"; exit 1;; esac
unset ENVS
[ -f "$R23/studio-config.json" ] && [ ! -L "$R23/studio-config.json" ] && [ "$(stat -c %a "$R23/studio-config.json")" = 600 ] || { echo "STOP: $R23/studio-config.json is not a regular 0600 file"; exit 1; }
[ -d "$R5_MODULES" ] && [ ! -L "$R5_MODULES" ] || { echo "STOP: $R5_MODULES is not a folder"; exit 1; }
[ -L "$SRC/$BACKEND/node_modules" ] && [ "$(readlink "$SRC/$BACKEND/node_modules")" = "$R5_MODULES" ] || { echo "STOP: $SRC/$BACKEND/node_modules is not the link to $R5_MODULES"; exit 1; }
""")
sh = sub(sh, 'echo "STOP: r41.1 has no $LIBTV"', 'echo "STOP: r42 has no $LIBTV"')
sh = sub(sh, """cat /proc/loadavg; df -h "$R" | tail -1; "$NODE" --version\n""",
         """cat /proc/loadavg; df -h "$R" | tail -1; "$NODE" --version
NEED=$(( $(du -sb "$SRC" | cut -f1) + $(du -sb "$R5_MODULES" | cut -f1) + 2147483648 ))
FREE=$(( $(df -B1 --output=avail "$R" | tail -1) ))
[ "$FREE" -ge "$NEED" ] || { echo "STOP: $R has $FREE bytes free; the copy of r42 and r5's node_modules need $NEED with 2 GiB to spare"; exit 1; }
""")
sh = sub(sh, "'r42-manifest.sha256'", "'r43-manifest.sha256'", 2)
sh = sub(sh, '"$PARTIAL/r42-manifest.sha256"', '"$PARTIAL/r43-manifest.sha256"', 2)
# After the renames above, so that the copy of r42 drops r42's own manifest.
sh = sub(sh, """rm -f -- "$PARTIAL/r41.1-manifest.sha256"     # r41.1's own record; this release writes r42-manifest.sha256""",
         """rm -f -- "$PARTIAL/r42-manifest.sha256"       # r42's own record; this release writes r43-manifest.sha256""")
sh = sub(sh, """# The steps below write only into $SUB and next to $LIBTV. Both must resolve inside the copy: a link on either path would write
# through into another release (this happened once with a linked source). The release's other links (shared node_modules, deployment,
# third_party) are never written.
for p in "$PARTIAL/$SUB" "$(dirname "$PARTIAL/$LIBTV")" "$PARTIAL/$LIBTV"; do""",
         """# The steps below write only into $SUB, next to $LIBTV, into $BACKEND (its node_modules) and studio-config.json at the top. Each must
# resolve inside the copy: a link on any of these paths would write through into another release (this happened once with a linked
# source). The release's other links (shared node_modules, deployment, third_party) are never written.
for p in "$PARTIAL/$SUB" "$(dirname "$PARTIAL/$LIBTV")" "$PARTIAL/$LIBTV" "$PARTIAL/studio" "$PARTIAL/$BACKEND" "$PARTIAL/$WEB"; do""")
sh = sub(sh, '-c r42-manifest.sha256)', '-c r43-manifest.sha256)')
sh = sub(sh, "'shell-import.mjs', 'script-text.mjs'):", "'shell-import.mjs', 'script-text.mjs', 'shell-creates.mjs'):")
sh = sub(sh, '--unit="muse-r42-build-import-$$"', '--unit="muse-r43-build-import-$$"')
sh = sub(sh, "'connectors-shell-write.mjs','shell-import.mjs',", "'connectors-shell-write.mjs','shell-creates.mjs','shell-import.mjs',")
studio_anchor = 'echo "--- differences against r41.1 (node_modules excluded); full list in $OPS/r42-diff.txt"\n'
sh = sub(sh, studio_anchor, r'''echo "--- Studio of its own: $BACKEND and $WEB equal to r23's, node_modules copied from r5, studio-config.json for r43"
python3 -I - "$R23" "$PARTIAL" "$BACKEND" "$WEB" "$OPS/r23-studio.sha256" <<'PY'
import hashlib, os, stat, sys
r23, part, backend, web, out = sys.argv[1:6]
def sha(path):
    h = hashlib.sha256()
    with open(path, 'rb') as handle:
        for chunk in iter(lambda: handle.read(1 << 20), b''): h.update(chunk)
    return h.hexdigest()
def tree(root, skip):
    """sha256 of every file and 'folder' for every folder under root, without following links; `skip` names left out at the top."""
    found = {}
    for here, dirs, files in os.walk(root):
        for name in dirs + files:
            if here == root and name in skip: continue
            path = os.path.join(here, name); st = os.lstat(path)
            if stat.S_ISLNK(st.st_mode): sys.exit(f'STOP: {path} is a link')
            if stat.S_ISDIR(st.st_mode): found[os.path.relpath(path, root)] = 'folder'
            elif stat.S_ISREG(st.st_mode): found[os.path.relpath(path, root)] = sha(path)
            else: sys.exit(f'STOP: {path} is not a file or a folder')
        if here == root: dirs[:] = [d for d in dirs if d not in skip]
    return found
rows, bad = [], []
for rel, skip in ((backend, {'node_modules'}), (web, set())):
    a, b = tree(os.path.join(r23, rel), skip), tree(os.path.join(part, rel), skip)
    rows += [f'{h}  {rel}/{p}\n' for p, h in sorted(a.items()) if h != 'folder']
    differ = sorted(p for p in a.keys() | b.keys() if a.get(p) != b.get(p))
    if differ: bad.append(f'{rel}: {len(differ)} entries ({", ".join(differ[:5])})')
    print(f'{rel}: {sum(h != "folder" for h in a.values())} files and {sum(h == "folder" for h in a.values())} folders in r23; '
          + ('the copy has the same' if not differ else 'the copy DIFFERS'))
fd = os.open(out, os.O_WRONLY | os.O_CREAT | os.O_TRUNC | os.O_NOFOLLOW, 0o600)
with os.fdopen(fd, 'w') as handle: handle.write(''.join(rows))
if bad: sys.exit("STOP: the copied Studio files differ from r23's: " + '; '.join(bad))
PY
COPY="$PARTIAL/$BACKEND/.node_modules.r43-copy"
[ -L "$PARTIAL/$BACKEND/node_modules" ] && [ "$(readlink "$PARTIAL/$BACKEND/node_modules")" = "$R5_MODULES" ] || { echo "STOP: the copy's $BACKEND/node_modules is not the link to $R5_MODULES"; exit 1; }
[ ! -e "$COPY" ] && [ ! -L "$COPY" ] || { echo "STOP: $COPY exists"; exit 1; }
ionice -c3 nice -n19 cp -a "$R5_MODULES" "$COPY"
python3 -I - "$R5_MODULES" "$COPY" <<'PY'
import hashlib, os, stat, sys
src, dst = sys.argv[1:3]
def sha(path):
    h = hashlib.sha256()
    with open(path, 'rb') as handle:
        for chunk in iter(lambda: handle.read(1 << 20), b''): h.update(chunk)
    return h.hexdigest()
def entry(path):
    st = os.lstat(path); mode, owner = stat.S_IMODE(st.st_mode), (st.st_uid, st.st_gid)
    if stat.S_ISLNK(st.st_mode): return ('link', os.readlink(path), owner)
    if stat.S_ISDIR(st.st_mode): return ('folder', mode, owner)
    if stat.S_ISREG(st.st_mode): return ('file', mode, owner, st.st_size, sha(path))
    sys.exit(f'STOP: {path} is not a file, a folder or a link')
def tree(root):
    found = {'.': entry(root)}
    for here, dirs, files in os.walk(root):
        for name in dirs + files: found[os.path.relpath(os.path.join(here, name), root)] = entry(os.path.join(here, name))
    return found
a, b = tree(src), tree(dst)
differ = sorted(p for p in a.keys() | b.keys() if a.get(p) != b.get(p))
if differ: sys.exit(f"STOP: the copy of node_modules differs from r5's in {len(differ)} entries ({', '.join(differ[:5])})")
kinds = {k: sum(v[0] == k for v in a.values()) for k in ('file', 'folder', 'link')}
print(f"node_modules copied from r5: {kinds['file']} files, {kinds['folder']} folders, {kinds['link']} links, "
      f"{sum(v[3] for v in a.values() if v[0] == 'file')} bytes, owners {' '.join(sorted({f'{v[2][0]}:{v[2][1]}' for v in a.values()}))}; "
      "every entry has r5's type, sha256, mode and owner")
PY
rm -- "$PARTIAL/$BACKEND/node_modules"    # the link into r5, checked above
mv -T -- "$COPY" "$PARTIAL/$BACKEND/node_modules"
python3 -I - "$PARTIAL" <<'PY'
import os, sys
part = sys.argv[1]; real, top, n, bad = os.path.realpath(sys.argv[1]), os.path.join(sys.argv[1], 'studio'), 0, []
if os.path.islink(top): sys.exit(f'STOP: {top} is a link')
for here, dirs, files in os.walk(top):
    for name in dirs + files:
        path = os.path.join(here, name)
        if not os.path.islink(path): continue
        n += 1; target = os.path.realpath(path)
        if not os.path.exists(path) or not (target == real or target.startswith(real + os.sep)): bad.append(os.path.relpath(path, part))
if bad: sys.exit(f'STOP: {len(bad)} links under studio/ leave the release or point nowhere: ' + ', '.join(bad[:10]))
print(f'links under studio/: {n}, none leaving the release')
PY
python3 -I - "$R23/studio-config.json" "$PARTIAL" "$NEW" "$BACKEND" "$WEB" <<'PY'
import json, os, sys
src, part, new, backend, web = sys.argv[1:6]
r23, st = os.path.dirname(src), os.lstat(src)
with open(src, 'rb') as handle: value = json.loads(handle.read())    # r23's private settings, copied, never printed
if not isinstance(value, dict) or value.get('backendRoot') != f'{r23}/{backend}' or value.get('webDistRoot') != f'{r23}/{web}':
    sys.exit(f'STOP: {src} does not name {r23}/{backend} and {r23}/{web} as its roots')
others = lambda v: {k: x for k, x in v.items() if k not in ('backendRoot', 'webDistRoot')}
def put(path, root):
    data = (json.dumps(dict(value, backendRoot=f'{root}/{backend}', webDistRoot=f'{root}/{web}'), ensure_ascii=False, indent=2) + '\n').encode()
    fd = os.open(path, os.O_WRONLY | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW, 0o600)
    with os.fdopen(fd, 'wb') as handle:
        handle.write(data); os.fchown(handle.fileno(), st.st_uid, st.st_gid); os.fchmod(handle.fileno(), 0o600)
    with open(path, 'rb') as handle: back = json.loads(handle.read())
    if others(back) != others(value) or (back['backendRoot'], back['webDistRoot']) != (f'{root}/{backend}', f'{root}/{web}'):
        sys.exit(f'STOP: {path} does not read back as written')
target = os.path.join(part, 'studio-config.json')
if os.path.lexists(target):
    if os.path.islink(target) or not os.path.isfile(target): sys.exit(f'STOP: {target}, carried from r42, is not a regular file')
    os.unlink(target); print("removed the studio-config.json carried from r42; r43 writes its own from r23's")
put(target, new)
put(os.path.join(part, '.studio-config.check.json'), part)    # the same settings with roots in this unrenamed copy, for the check below
print(f"{target}: r23's settings with roots {new}/{backend} and {new}/{web}, uid {st.st_uid} gid {st.st_gid}, 0600")
PY
echo "--- Studio settings as muse-gateway (sandbox: read-only system, no network) through the release's own loader"
systemd-run --quiet --wait --pipe --collect --unit="muse-r43-build-studio-$$" -p User=muse-gateway -p ProtectSystem=strict \
  -p PrivateTmp=yes -p PrivateNetwork=yes -p NoNewPrivileges=yes -p RuntimeMaxSec=120 -p MemoryMax=2G \
  -p "Environment=STUDIO_LOADER=$PARTIAL/gateway/integrations/localminidrama/cloud/config.mjs" \
  -p "Environment=STUDIO_FILE=$PARTIAL/.studio-config.check.json" -p "Environment=STUDIO_ROOT=$PARTIAL" \
  --working-directory=/ "$NODE" --input-type=module <<'JS'
import {pathToFileURL} from 'node:url';
import {createRequire} from 'node:module';
import {join} from 'node:path';
import {execFileSync} from 'node:child_process';
const {STUDIO_LOADER:loader,STUDIO_FILE:file,STUDIO_ROOT:root}=process.env;
const why=error=>error instanceof SyntaxError?'invalid JSON':[error?.code,error?.path??error?.message??String(error)].filter(Boolean).join(' ').replace(/"[^"]*"/g,'"…"').replace(/\s+/g,' ').slice(0,160);
let bad=0;
try{
 const {loadStudioConfig}=await import(pathToFileURL(loader).href);
 const config=await loadStudioConfig(file);
 if(config.backendRoot!==root+'/studio/backend-node'||config.webDistRoot!==root+'/studio/frontweb/dist'){bad=1;console.log('studio settings FAILED: roots '+config.backendRoot+' and '+config.webDistRoot);}
 else console.log('studio settings ok: backend '+config.backendRoot+', web '+config.webDistRoot+', tenants '+config.tenantRoot+', Studio node '+config.nodeExecutable);
 const require=createRequire(join(config.backendRoot,'package.json'));
 for(const name of ['js-yaml','better-sqlite3']){try{require(name);console.log('require ok '+name);}catch(error){bad=1;console.log('require FAILED '+name+' ('+why(error)+')');}}
 // The native part loads with the first database: reported here, required by r43.py stage-check (studio-config).
 try{const Database=require('better-sqlite3');new Database(':memory:').close();console.log('in-memory database ok in '+process.execPath);}
 catch(error){console.log('in-memory database FAILED in '+process.execPath+' ('+why(error)+')');}
 try{execFileSync(config.nodeExecutable,['-e',"const D=require(process.argv[1]);new D(':memory:').close()",require.resolve('better-sqlite3')],{stdio:['ignore','ignore','pipe'],timeout:60000});console.log('in-memory database ok in '+config.nodeExecutable);}
 catch(error){console.log('in-memory database FAILED in '+config.nodeExecutable+' (exit '+error.status+': '+why({message:String(error.stderr??'').split('\n').find(line=>/Error/.test(line))??error.message})+')');}
}catch(error){bad=1;console.log('studio settings FAILED ('+why(error)+')');}
process.exit(bad);
JS
rm -f -- "$PARTIAL/.studio-config.check.json"
stat -c '%a %U:%G %s %n' "$PARTIAL/studio-config.json"

echo "--- differences against r42 (node_modules excluded); full list in $OPS/r43-diff.txt"
''')
sh = sub(sh, '"$OPS/r42-diff.txt"', '"$OPS/r43-diff.txt"')
sh = sub(sh, "EXPECTED_REMOVED = set()   # r42 removes nothing from r41.1",
         'EXPECTED_REMOVED = {' + ', '.join(repr(p) for p in REMOVED) + f"}}   # what {C10} removes from r42's muse-accounts (git diff --diff-filter=D)"
         if REMOVED else "EXPECTED_REMOVED = set()   # r43 removes nothing from r42")
sh = sub(sh, '"$OPS/r42-manifest.sha256"', '"$OPS/r43-manifest.sha256"', 2)
sh = sub(sh, '"$NEW/r42-manifest.sha256"', '"$NEW/r43-manifest.sha256"', 2)
for old, allowed in (('r41.1-manifest', 0), ('r42-manifest', 1), ('r42-diff', 0), ('gateway-r42', 0), ('20261128-r42.partial', 0), ('5d95dc4224', 0)):
    if sh.count(old) != allowed: sys.exit(f'STOP: r43-build.sh names {old} {sh.count(old)} times, not {allowed}')    # 1: the removal line
for word in ('feedback-processor', 'feedbackProcessor', 'FEEDBACK_PROCESSOR', '/usr/local/sbin', 'RuntimeDirectory', '/drama-shell/dramas\''):
    if word in py or word in sh: sys.exit(f'STOP: the r43 scripts still name {word}')

# The after()->main() block above carries its own undo(), so this runs after that replacement.
py = sub(py, "    OURS.unlink(); reload()\n    if show('WorkingDirectory')",
         "    print('nginx: ' + nginx_via('undo'), flush=True)\n    OURS.unlink(); reload()\n    if show('WorkingDirectory')")

for name, text in (('r43.py', py), ('r43-build.sh', sh)):
    path = HERE / name
    path.write_text(text, encoding='utf-8'); path.chmod(0o755)
left = [i for i, line in enumerate(py.splitlines(), 1) if re.search(r'r41\.1|r411|R411', line)]
print(f'wrote r43.py and r43-build.sh for {C10}; r43.py parses; expected removals: {len(REMOVED)}; '
      f'r43.py lines still naming r41.1 (its drop-in and features): {len(left)}')
