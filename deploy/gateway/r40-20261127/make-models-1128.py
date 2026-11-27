"""Prepare models-1128 for gateway r40: a copy of models-1126 whose `jubian` route also carries the three public ids it lacks.
Root, on the server.  make-models-1128.py check | write
- check: which of the five public ids models-1126 offers under `jubian`, and whether models-1128 exists. Writes nothing.
- write: creates models-1128/ (0700 muse-gateway) with model-config.json.native (0600 muse-gateway) and release.env (0600 root,
  one line). Refuses when models-1128 exists. models-1126 is only read.
Prints ids, counts and a digest prefix only; the credentials in the file are copied in process and never printed."""
import hashlib, json, os, pwd, sys
from pathlib import Path

B = Path('/var/lib/muse/accounts/jubian-switch-20261120')
SRC, DST = B / 'models-1126', B / 'models-1128'
PUBLIC = ['deepseek-v4.1-flash', 'gemini-3.8-flash', 'deepseek-v4.1-flash-abliterated', 'kimi-k3.1-pro', 'kimi-k3.1-pro-highspeed', 'gpt-6-astra']   # owner 11-28
# New id -> (template id in the same route, display name). Capacities follow the template; 剧变 answered each id once on 11-27.
ADD = {'deepseek-v4.1-flash-abliterated': ('deepseek-v4.1-flash', 'DeepSeek V4.1 Flash Abliterated'),
       'kimi-k3.1-pro': ('kimi-k2.6', 'Kimi K3.1 Pro'),
       'kimi-k3.1-pro-highspeed': ('kimi-k2.7-code-highspeed', 'Kimi K3.1 Pro Highspeed')}
USER = 'muse-gateway'


def load():
    doc = json.loads((SRC / 'model-config.json.native').read_text())
    route = (doc.get('providers') or {}).get('jubian')
    if not isinstance(route, dict) or not isinstance(route.get('models'), list): sys.exit('STOP: models-1126 has no jubian route')
    return doc, route


def main():
    mode = sys.argv[1] if len(sys.argv) > 1 else ''
    if os.geteuid() != 0: sys.exit('STOP: run as root')
    if mode not in ('check', 'write'): sys.exit(__doc__)
    doc, route = load()
    ids = [m.get('id') for m in route['models']]
    print(f'models-1126 jubian: {len(ids)} models; public ids present: {[i for i in PUBLIC if i in ids]}; missing: {[i for i in PUBLIC if i not in ids]}')
    print(f'models-1128: {"exists" if DST.exists() else "absent"}')
    if mode == 'check': return
    if DST.exists() or DST.is_symlink(): sys.exit('STOP: models-1128 exists; nothing written')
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
    # Built under a temporary name and renamed at the end, so a failed run leaves no half-made models-1128.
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
