"""kimi off (2026-12-01, owner 11:15 「用不了，直接下掉好了」): take kimi-k3.1-pro and kimi-k3.1-pro-highspeed out of the public
model list on the live r45 release with one drop-in that overrides r42's MUSE_PUBLIC_MODEL_IDS and MUSE_PUBLIC_MODEL_ROLES; the
code, the release and every other setting stay. No nginx change.

Root, on the server, next to r45.py (it reuses r45.py's helpers). Modes:
  check          read-only: the unit runs r45 with r45's drop-in last, ours absent
  stage          start muse-kimi-off-staging.service (127.0.0.1:19398, model relay 19399) from r45 with its own empty state and key, a
                 synthetic model directory listing the six current public ids (fake key, nothing is called) and our two settings
  stage-check    probe staging: r44/r45's checks, then a member's /api/desktop-models/providers lists exactly the four ids in order,
                 no kimi, and deepseek-v4.1-flash-abliterated as text only
  stage-stop     stop staging and delete its state folder
  activate       write our drop-in, daemon-reload, restart once, health GET /login 200; on failure remove it and restart once more
  after          read-only: same process, restarts, start lines, nginx counts since activation
  undo [--dry-run]  remove our drop-in and restart once (back to the r45 list with both kimi models)
Prints states and counts only; never opens an environment file, a key, a token or a database, never reads the unit's Environment."""
import importlib.util, json, os, shutil, subprocess, sys, time
from pathlib import Path

HERE = Path(__file__).resolve().parent
spec = importlib.util.spec_from_file_location('r45', HERE / 'r45.py'); r45 = importlib.util.module_from_spec(spec); spec.loader.exec_module(r45)

IDS = 'deepseek-v4.1-flash,deepseek-v4.1-flash-abliterated,gpt-6-astra,gpt-6.1-sol'
ROLES = ('deepseek-v4.1-flash=默认模型，日常通用|deepseek-v4.1-flash-abliterated=特殊工作，用户需要时自己切换'
         '|gpt-6-astra=最难的任务；较慢，每次起步约4000个token|gpt-6.1-sol=通用')
BEFORE = ['deepseek-v4.1-flash', 'deepseek-v4.1-flash-abliterated', 'kimi-k3.1-pro', 'kimi-k3.1-pro-highspeed', 'gpt-6-astra', 'gpt-6.1-sol']
OPS = HERE
R45_DROPIN = r45.OURS.name                                            # eighteen z
OURS = r45.D / 'zzzzzzzzzzzzzzzzzzz-kimi-off-20261201.conf'          # nineteen z: sorts after r45's
SUNIT, SPORT, MPORT, S = 'muse-kimi-off-staging.service', 19398, 19399, Path('/var/lib/muse/staging-kimi-off')
STAGE_RECORD, STATE = OPS / 'kimi-off-stage-check.json', OPS / 'kimi-off-activation.json'
MODEL_STAGE_CHECKS = ('public-model-list', 'abliterated-text-only', 'live-untouched')


def problems_live():
    P = []
    pid = r45.show('MainPID'); names = r45.dropins()
    if r45.show('ActiveState') != 'active' or r45.cwd(pid) != r45.NEW_SUB: P.append(f'the unit is not active on r45 (pid {pid}, cwd {r45.cwd(pid)})')
    if OURS.name in names or OURS.exists(): P.append(f'{OURS.name} already exists')
    elif not names or names[-1] != R45_DROPIN: P.append(f'the last drop-in is {names[-1] if names else None}, not r45\'s')
    return P


def check():
    pid = r45.show('MainPID')
    print(json.dumps({'unit': r45.show('ActiveState'), 'pid': pid, 'cwd': r45.cwd(pid), 'NRestarts': r45.show('NRestarts'),
                      'lastDropin': (r45.dropins() or [None])[-1], 'staging': r45.show('ActiveState', SUNIT),
                      'stageRecord': json.loads(STAGE_RECORD.read_text()).get('steps') if STAGE_RECORD.exists() else None,
                      'problems': problems_live()}, ensure_ascii=False))


def stage():
    if r45.active(SUNIT) or S.exists(): sys.exit('STOP: staging is already set up; run stage-stop first')
    P = [p for p in problems_live() if 'drop-in' not in p]
    if P: sys.exit('STOP: ' + '; '.join(P))
    STAGE_RECORD.unlink(missing_ok=True)
    key, passwords = r45.make_state(S, r45.NODE, r45.NEW_SUB, user='muse-gateway')
    both = ['text', 'image']
    native = {'version': 2, 'revision': 0, 'metadataRevision': 0, 'credentials': {'SYNTHETIC': 'synthetic-staging-key-not-real'},
              'providers': {'jubian': {'api': 'openai-completions', 'baseURL': 'https://gw.jubianai.net/v1', 'apiKeyEnv': 'SYNTHETIC',
                                       'models': [{'id': i, 'input': both} for i in BEFORE]}}}
    for name, text in (('model.json.native', json.dumps(native)), ('model.secret', os.urandom(16).hex())):
        p = S / name; p.write_text(text); p.chmod(0o600); shutil.chown(p, 'muse-gateway', 'muse-gateway')
    OPS.mkdir(mode=0o700, exist_ok=True)
    secret = OPS / 'kimi-off-staging-passwords.json'; secret.write_text(json.dumps(passwords)); secret.chmod(0o600)
    props = ['User=muse-gateway', 'Group=muse-gateway', f'WorkingDirectory={r45.NEW_SUB}', 'ProtectSystem=strict', f'ReadWritePaths={S}',
             'ProtectHome=yes', 'PrivateTmp=yes', 'NoNewPrivileges=yes', 'MemoryMax=2G', 'UMask=0077']
    env = {**r45.stage_env(S, key, SPORT), 'MUSE_MODEL_CONFIG': f'{S}/model.json', 'MUSE_MODEL_SECRET': f'{S}/model.secret',
           'MUSE_MODEL_PORT': str(MPORT), 'MUSE_PUBLIC_MODEL_IDS': IDS, 'MUSE_PUBLIC_MODEL_ROLES': ROLES}
    subprocess.run(['systemd-run', '--quiet', '--unit', SUNIT, '--collect', *[f'-p{p}' for p in props],
                    *[f'--setenv={k}={v}' for k, v in env.items()], r45.NODE, f'{r45.NEW_SUB}/gateway.mjs'], check=True)
    print('staging started' if r45.wait_up(SPORT) else 'staging did not answer GET /login within 60 s; see journalctl -u ' + SUNIT)


def providers(port, cookie):
    import http.client
    token = cookie.split('=', 1)[1]
    c = http.client.HTTPConnection('127.0.0.1', port, timeout=10)
    try:
        c.request('GET', '/api/desktop-models/providers', headers={'Host': r45.HOST, 'Authorization': 'Bearer ' + token}); r = c.getresponse()
        return r.status, r.read()
    finally: c.close()


def stage_check():
    if not r45.active(SUNIT): sys.exit('STOP: staging is not running; run stage first')
    STAGE_RECORD.unlink(missing_ok=True)
    passwords = json.loads((OPS / 'kimi-off-staging-passwords.json').read_text())
    since = r45.show('ActiveEnterTimestamp', SUNIT)
    steps, notes = r45.probe(SPORT, r45.NEW_SUB, passwords, r45.journal(SUNIT, since))
    st, h, _ = r45.request(SPORT, 'POST', '/login', form={'username': 'probemember', 'password': passwords['member']})
    cookie = h.get('set-cookie', '').split(';')[0] if st == 303 else ''
    status, body = providers(SPORT, cookie) if cookie else (None, b'')
    try:
        catalog = json.loads(body)
    except ValueError:
        catalog = None
    groups = catalog.get('providers') if isinstance(catalog, dict) else None
    group = groups[0] if isinstance(groups, list) and len(groups) == 1 else None
    route = group.get('id') if isinstance(group, dict) else None
    models = group.get('models') if isinstance(group, dict) else None
    if not isinstance(models, list) or not all(isinstance(model, dict) and isinstance(model.get('id'), str) for model in models):
        models = []
    ids = [model['id'] for model in models]
    inputs = {model['id']: model.get('input') for model in models}
    notes['providers'] = {'status': status, 'route': route, 'ids': ids, 'inputs': inputs}
    steps['public-model-list'] = status == 200 and route == 'jubian' and ids == IDS.split(',')
    steps['abliterated-text-only'] = inputs.get(r45.TEXT_ONLY) == ['text']
    steps['live-untouched'] = r45.cwd(r45.show('MainPID')) == r45.NEW_SUB
    rec = {'at': time.strftime('%Y-%m-%d %H:%M:%S'), 'steps': steps, 'notes': notes}
    STAGE_RECORD.write_text(json.dumps(rec, ensure_ascii=False) + '\n')
    print(json.dumps(rec, ensure_ascii=False))
    failed = [step for step, passed in steps.items() if not passed]
    if failed:
        sys.exit('stage-check failed: ' + ', '.join(failed))
    print('stage-check: all passed')


def stage_stop():
    if r45.active(SUNIT): subprocess.run(['systemctl', 'stop', SUNIT], check=True)
    if S.exists(): shutil.rmtree(S)
    (OPS / 'kimi-off-staging-passwords.json').unlink(missing_ok=True)
    print(f'staging stopped; {S} removed')


def dropin():
    return '\n'.join(['# kimi off (2026-12-01, owner 11:15 「用不了，直接下掉好了」): kimi-k3.1-pro and kimi-k3.1-pro-highspeed leave the public list;',
                      "# overrides r42's two lines. Written by kimi-off.py activate. Removing this file brings both back.",
                      '[Service]', f'Environment="MUSE_PUBLIC_MODEL_IDS={IDS}"', f'Environment="MUSE_PUBLIC_MODEL_ROLES={ROLES}"']) + '\n'


def activate():
    P = problems_live()
    if r45.active(SUNIT) or S.exists(): P.append('staging is still set up; run stage-stop first')
    try:
        rec = json.loads(STAGE_RECORD.read_text())
    except (OSError, ValueError):
        P.append('no readable stage-check record; run stage and stage-check first')
    else:
        steps = rec.get('steps') if isinstance(rec, dict) else None
        if (not isinstance(steps, dict) or any(steps.get(step) is not True for step in MODEL_STAGE_CHECKS)
                or any(passed is not True for passed in steps.values())):
            P.append('the stage-check record does not confirm every check passed; run stage and stage-check again')
    if P: sys.exit('STOP: ' + '; '.join(P))
    t, epoch = time.strftime('%Y-%m-%d %H:%M:%S'), int(time.time())
    OURS.write_text(dropin()); OURS.chmod(0o644); r45.reload()
    if r45.dropins()[-1] != OURS.name or r45.show('WorkingDirectory') != r45.NEW_SUB:
        OURS.unlink(); r45.reload(); sys.exit('STOP: after daemon-reload our drop-in is not last or the unit left r45; removed, nothing restarted')
    print(f'drop-in {OURS.name} written; restarting once', flush=True)
    try: res = r45.health(r45.NEW_SUB)
    except Exception as e:
        OURS.unlink(missing_ok=True); r45.reload()
        try: back = r45.health(r45.NEW_SUB)
        except Exception as e2: sys.exit(f'STOP: the restart failed ({e}) AND the way back failed ({e2}): THE GATEWAY MAY BE DOWN, needs a person now')
        sys.exit(f'STOP: the restart failed ({e}); drop-in removed, back on the r45 list: {json.dumps(back)}')
    time.sleep(30)
    res.update(at=t, atEpoch=epoch, rssGB=r45.rss(str(res['pid'])), **r45.start_summary(r45.journal(r45.UNIT, t)))
    STATE.write_text(json.dumps(res, ensure_ascii=False) + '\n'); print(json.dumps(res, ensure_ascii=False), flush=True)


def after():
    s = json.loads(STATE.read_text()); pid = r45.show('MainPID')
    print(json.dumps({'samePid': str(s['pid']) == pid, 'pid': pid, 'NRestarts': r45.show('NRestarts'), 'cwd': r45.cwd(pid),
                      **r45.start_summary(r45.journal(r45.UNIT, s['at'])), 'nginx': r45.access_counts(s['atEpoch'])}, ensure_ascii=False))


def undo():
    dry = '--dry-run' in sys.argv
    P = []
    if not OURS.exists(): P.append(f'{OURS.name} is not installed: nothing to undo')
    later = [p.name for p in r45.D.glob('*.conf') if p.name > OURS.name]
    if later: P.append('drop-ins sort after ours: ' + ', '.join(later))
    print(f'plan: move {OURS.name} to {OPS}/; daemon-reload; restart once; health GET /login 200 from r45. Both kimi models return to the list.')
    if P: sys.exit('STOP: ' + '; '.join(P))
    if dry: print('dry run: preconditions hold; nothing changed'); return
    os.replace(OURS, OPS / f'undone-{time.strftime("%Y%m%dT%H%M%S")}-{OURS.name}'); r45.reload()
    try: print(json.dumps(r45.health(r45.NEW_SUB)))
    except Exception as e: sys.exit(f'STOP: undo restarted but health did not recover ({e}): THE GATEWAY MAY BE DOWN, needs a person now')


def main():
    modes = {'check': check, 'stage': stage, 'stage-check': stage_check, 'stage-stop': stage_stop, 'activate': activate, 'after': after, 'undo': undo}
    mode = sys.argv[1] if len(sys.argv) > 1 else ''
    if mode not in modes: sys.exit(__doc__)
    if os.geteuid() != 0: sys.exit('STOP: run as root')
    modes[mode]()


if __name__ == '__main__': main()
