"""Prepare models-1201 for the gateway release after r46: a copy of models-1128 whose `jubian` route also carries the owner's
12-01 model list (17:40 「后面就提供这几个模型就够了」): deepseek-v4.1-flash-1017 and gemini-4-argon/carbon/hydrogen join the
deepseek-v4.1-flash and deepseek-v4-flash it already has. 剧变 answered each of the six once on 12-01 18:2x.
Root, on the server.  make-models-1201.py check | write
- check: which of the six ids models-1128 offers under `jubian`, each template's non-secret fields, and whether models-1201 exists.
- write: creates models-1201/ (0700 muse-gateway) with model-config.json.native (0600 muse-gateway) and release.env (0600 root,
  one line). Refuses when models-1201 exists. models-1128 is only read.
Prints ids, counts, capacities and a digest prefix only; the credentials in the file are copied in process and never printed."""
import hashlib, json, os, pwd, sys
from pathlib import Path

B = Path('/var/lib/muse/accounts/jubian-switch-20261120')
SRC, DST = B / 'models-1128', B / 'models-1201'
PUBLIC = ['deepseek-v4.1-flash-1017', 'deepseek-v4.1-flash', 'deepseek-v4-flash', 'gemini-4-argon', 'gemini-4-carbon', 'gemini-4-hydrogen']   # owner 12-01 17:40
# New id -> (template id in the same route, display name). Capacities follow the template; 剧变 answered each id once on 12-01.
ADD = {'deepseek-v4.1-flash-1017': ('deepseek-v4.1-flash', 'DeepSeek V4.1 Flash 1017'),
       'gemini-4-argon': ('gemini-3.8-flash', 'Gemini 4 Argon'),
       'gemini-4-carbon': ('gemini-3.8-flash', 'Gemini 4 Carbon'),
       'gemini-4-hydrogen': ('gemini-3.8-flash', 'Gemini 4 Hydrogen')}
SHOWN = ('contextWindow', 'maxTokens', 'input', 'reasoningEfforts', 'defaultReasoningEffort')
USER = 'muse-gateway'


def load():
    doc = json.loads((SRC / 'model-config.json.native').read_text())
    route = (doc.get('providers') or {}).get('jubian')
    if not isinstance(route, dict) or not isinstance(route.get('models'), list): sys.exit('STOP: models-1128 has no jubian route')
    return doc, route


def main():
    mode = sys.argv[1] if len(sys.argv) > 1 else ''
    if os.geteuid() != 0: sys.exit('STOP: run as root')
    if mode not in ('check', 'write'): sys.exit(__doc__)
    doc, route = load()
    ids = [m.get('id') for m in route['models']]
    print(f'models-1128 jubian: {len(ids)} models; ids present: {[i for i in PUBLIC if i in ids]}; missing: {[i for i in PUBLIC if i not in ids]}')
    for template in sorted({t for t, _ in ADD.values()}):
        model = next((m for m in route['models'] if m.get('id') == template), {})
        print(f'template {template}: ' + json.dumps({k: model.get(k) for k in SHOWN if k in model}, ensure_ascii=False))
    print(f'models-1201: {"exists" if DST.exists() else "absent"}')
    if mode == 'check': return
    if DST.exists() or DST.is_symlink(): sys.exit('STOP: models-1201 exists; nothing written')
    by_id = {m.get('id'): m for m in route['models']}
    added = []
    for new, (template, name) in ADD.items():
        if new in by_id: continue
        if template not in by_id: sys.exit(f'STOP: template {template} for {new} is not in the jubian route')
        # upstreamModelId would make the gateway send the template's model name to 剧变 (global-models.mjs: upstreamModelId ?? id).
        copy = {k: v for k, v in by_id[template].items() if k != 'upstreamModelId'}
        route['models'].append({**copy, 'id': new, 'name': name}); added.append(new)
    missing = [i for i in PUBLIC if i not in {m.get('id') for m in route['models']}]
    if missing: sys.exit(f'STOP: still missing after the copy: {missing}')
    for key in ('revision', 'metadataRevision'):
        if isinstance(doc.get(key), int): doc[key] += 1
    pw = pwd.getpwnam(USER)
    # Built under a temporary name and renamed at the end, so a failed run leaves no half-made models-1201.
    work = DST.with_name(DST.name + '.partial')
    if work.exists() or work.is_symlink(): sys.exit(f'STOP: {work} exists (an interrupted run); look at it, then remove it by hand')
    os.mkdir(work, 0o700); os.chown(work, pw.pw_uid, pw.pw_gid); os.chmod(work, 0o700)
    native = work / 'model-config.json.native'
    fd = os.open(native, os.O_WRONLY | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW, 0o600)
    with os.fdopen(fd, 'w', encoding='utf-8') as handle:
        json.dump(doc, handle, ensure_ascii=False, indent=1, allow_nan=False); handle.write('\n')
        os.fchown(handle.fileno(), pw.pw_uid, pw.pw_gid); os.fchmod(handle.fileno(), 0o600)
    env = work / 'release.env'
    fd = os.open(env, os.O_WRONLY | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW, 0o600)
    with os.fdopen(fd, 'w', encoding='utf-8') as handle: handle.write(f'MUSE_MODEL_CONFIG={DST}/model-config.json\n')
    digest = hashlib.sha256(native.read_bytes()).hexdigest()[:16]
    os.rename(work, DST); native, env = DST / native.name, DST / env.name
    print(f'wrote {native} (0600 {USER}, sha256 {digest}, jubian now {len(route["models"])} models, added {added}) and {env} (0600 root)')


main()
