"""Disable the two self-registered accounts 董佳琪 and 董佳棋 (owner 2026-12-01 12:46 「现在就重启停用」, relayed by 主脑).

Root, on the server. Modes:
  check   read-only: the gateway runs r46, both targets exist as enabled non-admin accounts, the actor is an enabled administrator
  run     stop the gateway; back the account file up (root-only); disable both through the gateway's own store.setDisabled with the
          actor's id (the same checks as /admin/disable); compare every account record before and after; restore the backup if
          the update cannot be verified; start the gateway; record success after health GET /login 200
Prints account ids, usernames, flags and counts only; never prints password fields, sessions or the unit's Environment."""
import hashlib, json, os, shutil, stat, subprocess, sys, tempfile, time, http.client
from pathlib import Path

UNIT = 'muse-minimal-accounts.service'
FILE = Path('/var/lib/muse/accounts/accounts.json')
BACKUPS = Path('/root')
SUB = '/opt/muse/platform/releases/20261201-r46/gateway/services/muse-accounts'
NODE = '/opt/muse/runtime/node-v22.22.0-linux-x64/bin/node'
TARGETS = ['董佳琪', '董佳棋']
ACTOR = 'ylk'
OPS = Path('/opt/muse/platform/operations/gateway-r46-20261201')
JS = ("const {openStore}=await import(process.argv[1]);const s=await openStore(process.argv[2]);const actor=process.argv[3];"
      "for(const id of process.argv.slice(4)){const a=await s.setDisabled(id,true,{actorId:actor});console.log(JSON.stringify({id:a.id,disabled:a.disabled}));}")


def show(prop): return subprocess.check_output(['systemctl', 'show', UNIT, '-p', prop, '--value'], text=True).strip()
def rows():
    d = json.loads(FILE.read_text())
    return d, (d.get('accounts') if isinstance(d, dict) else d)
def digest(value): return hashlib.sha256(json.dumps(value, sort_keys=True, ensure_ascii=False).encode()).hexdigest()
def login_ok():
    c = http.client.HTTPConnection('127.0.0.1', 19389, timeout=3)
    try: c.request('GET', '/login', headers={'Host': 'muse.aigc-pipeline.cn'}); return c.getresponse().status == 200
    except (OSError, http.client.HTTPException): return False
    finally: c.close()


def plan(rs):
    P = []
    by = {r.get('username'): r for r in rs}
    targets = []
    for name in TARGETS:
        r = by.get(name)
        if not r: P.append(f'{name} not found'); continue
        if r.get('admin'): P.append(f'{name} is an administrator')
        if r.get('disabled'): P.append(f'{name} is already disabled')
        targets.append(r)
    actor = by.get(ACTOR)
    if not actor or not actor.get('admin') or actor.get('disabled'): P.append(f'{ACTOR} is not an enabled administrator')
    if not show('WorkingDirectory').startswith('/opt/muse/platform/releases/20261201-r46/'): P.append('the gateway is not on r46')
    return targets, actor, P


def check():
    _, accounts = rows()
    targets, actor, P = plan(accounts)
    print(json.dumps({'targets': [{'id': r['id'], 'username': r['username'], 'disabled': r.get('disabled', False), 'admin': r.get('admin', False),
                                   'createdAt': r.get('createdAt')} for r in targets],
                      'actor': {'id': actor['id'], 'username': actor['username']} if actor else None, 'accounts': len(accounts),
                      'unit': show('ActiveState'), 'pid': show('MainPID'), 'problems': P}, ensure_ascii=False))


def apply_update(ids, actor_id, original, before):
    out = subprocess.run(['setpriv', '--reuid=muse-gateway', '--regid=muse-gateway', '--init-groups', NODE, '--input-type=module', '-e', JS,
                          f'{SUB}/store.mjs', str(FILE), actor_id, *ids], capture_output=True, text=True, cwd=SUB, env={'PATH': '/usr/bin:/bin'})
    print(f'store exit: {out.returncode}', flush=True)
    updated, after = rows()
    top0 = {k: v for k, v in original.items() if k != 'accounts'} if isinstance(original, dict) else {}
    top1 = {k: v for k, v in updated.items() if k != 'accounts'} if isinstance(updated, dict) else {}
    snap0 = {r['id']: digest(r) for r in before}
    snap1 = {r['id']: digest(r) for r in after}
    changed = sorted(i for i in snap0.keys() | snap1.keys() if snap0.get(i) != snap1.get(i))
    detail = {}
    after_by_id = {r['id']: r for r in after}
    for i in ids:
        b = next(r for r in before if r['id'] == i)
        a = after_by_id.get(i, {})
        detail[i] = sorted(k for k in b.keys() | a.keys() if b.get(k) != a.get(k))
    ok = (out.returncode == 0 and changed == sorted(ids) and all(set(v) <= {'disabled', 'revision'} for v in detail.values())
          and all(after_by_id.get(i, {}).get('disabled') is True for i in ids) and top0 == top1 and len(after) == len(before))
    print(json.dumps({'accounts': [len(before), len(after)], 'changedRecords': changed, 'changedFields': detail, 'topLevelSame': top0 == top1, 'ok': ok}, ensure_ascii=False), flush=True)
    if not ok:
        sys.exit('STOP: the account update did not pass verification')


def restore_accounts(backup, original_stat):
    with tempfile.TemporaryDirectory(prefix='.accounts-restore-', dir=FILE.parent) as directory:
        restored = Path(directory) / FILE.name
        shutil.copyfile(backup, restored)
        os.chown(restored, original_stat.st_uid, original_stat.st_gid)
        restored.chmod(stat.S_IMODE(original_stat.st_mode))
        os.replace(restored, FILE)


def run():
    _, accounts = rows()
    targets, actor, P = plan(accounts)
    if P: sys.exit('STOP: ' + '; '.join(P))
    ids = [r['id'] for r in targets]
    t = time.strftime('%Y-%m-%d %H:%M:%S'); stamp = time.strftime('%Y%m%dT%H%M%S')
    backup = BACKUPS / f'accounts-before-disable-{stamp}.json'
    print(f'{t} stopping {UNIT}', flush=True)
    subprocess.run(['systemctl', 'stop', UNIT], check=True)
    started = time.monotonic()
    can_restart = True
    try:
        original, before = rows()
        stopped_targets, stopped_actor, P = plan(before)
        if P: sys.exit('STOP: ' + '; '.join(P))
        if [r['id'] for r in stopped_targets] != ids or stopped_actor['id'] != actor['id']:
            sys.exit('STOP: the selected accounts changed before the gateway stopped')
        original_stat = FILE.stat()
        shutil.copy2(FILE, backup); backup.chmod(0o600)
        can_restart = False
        try:
            apply_update(ids, actor['id'], original, before)
        except BaseException:
            try:
                restore_accounts(backup, original_stat)
            except OSError as error:
                sys.exit(f'STOP: could not restore {backup}; the gateway remains stopped: {error}')
            print('RESTORED the account file from the backup', flush=True)
            can_restart = True
            raise
        can_restart = True
    finally:
        if can_restart:
            subprocess.run(['systemctl', 'start', UNIT], check=True)
            end = time.monotonic() + 90
            up = login_ok()
            while not up and time.monotonic() < end:
                time.sleep(1)
                up = login_ok()
            print(json.dumps({'up': up, 'pid': show('MainPID'), 'downSeconds': round(time.monotonic() - started), 'backup': str(backup)}), flush=True)
            if not up: sys.exit('STOP: the gateway did not recover within 90 seconds')
    rec = OPS / 'disable-two.json'
    rec.write_text(json.dumps({'at': t, 'by': 'gateway lane for the owner (12:46 via 主脑)', 'actor': actor['username'], 'accounts': [{'id': r['id'], 'username': r['username']} for r in targets]}, ensure_ascii=False) + '\n')


if __name__ == '__main__':
    if os.geteuid() != 0: sys.exit('STOP: run as root')
    {'check': check, 'run': run}.get(sys.argv[1] if len(sys.argv) > 1 else '', lambda: sys.exit(__doc__))()
