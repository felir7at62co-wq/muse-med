"""Daily backup of the Muse credit ledger, generation store, video projects, account file and console state.

Runs as root from muse-daily-backup.timer. It never stops the gateway or the console or writes their files: each database is copied
with SQLite's `VACUUM INTO` as the user that owns it (one consistent snapshot, and the live WAL files keep their owner): the gateway's
three as muse-gateway, the console's state.sqlite as muse-console. Each copy is checked with `PRAGMA quick_check`, compressed with
zstd, and the compressed file is decompressed again and compared by sha256 before the uncompressed copy is removed. The account file
is copied whole (the gateway replaces it by rename, so a read gets a complete file) and must parse with at least one account. The
console's small JSON files (organization, access lists, stop list, exam guard; the console replaces each by rename) are packed into
one tar; a file that does not parse is still packed and reported as a warning, so it does not cost that day's ledger copy. A run that
fails any other step, or finds a configured file missing, leaves no folder behind and exits non-zero.

Output: <dest>/<YYYY-MM-DD>/ (root, 0700) with credit.sqlite.zst, generations.sqlite.zst, video-projects.sqlite.zst,
console-state.sqlite.zst, console-json.tar.gz, accounts.json and manifest.json; a second run on the same day replaces that day's
folder. Kept: the 7 newest folders, plus the earliest folder of each of the 4 most recent
weeks before them. Only date-named folders holding manifest.json are ever removed. The copies share the disk with the originals:
they cover a bad write or a deletion, not the loss of the disk.

Restore, with the gateway stopped (restoring the ledger discards every charge made after the backup, so it needs the owner's word):
  zstd -d <folder>/credit.sqlite.zst -o /var/tmp/credit.sqlite
  systemctl stop muse-minimal-accounts.service
  cd /var/lib/muse/accounts/credit; for f in credit.sqlite credit.sqlite-wal credit.sqlite-shm; do mv $f $f.before-restore; done
  install -o muse-gateway -g muse-gateway -m 600 /var/tmp/credit.sqlite credit.sqlite
  systemctl start muse-minimal-accounts.service
accounts.json is restored the same way (`install` over /var/lib/muse/accounts/accounts.json), alone when only it is damaged.
generations.sqlite and video-projects.sqlite are restored like the ledger, into their own folders. The console's state.sqlite is
restored like the ledger with muse-console.service stopped, into /var/lib/muse-console/state, as muse-console with mode 644. A
console JSON file is restored by unpacking the tar into /var/tmp and copying the file over the live one with the owner, group and
mode of the file it replaces (`stat` it first); the console rewrites organization.json from Feishu on its next sync.

usage: daily_backup.py [--ledger P] [--generations P] [--video-projects P] [--accounts P] [--console-state P] [--console-root P]
                       [--console-json ITEMS] [--dest P] [--user NAME|''] [--console-user NAME|''] [--min-free-gb N]
"""
import argparse
import datetime
import hashlib
import io
import json
import os
import re
import shutil
import sqlite3
import subprocess
import sys
import tarfile
from pathlib import Path

DAY_NAME = re.compile(r'^\d{4}-\d{2}-\d{2}$')
KEEP_DAILY, KEEP_WEEKLY = 7, 4
COUNTED_TABLES = ('wallets', 'charges', 'transfers', 'generations', 'projects')


def to_remove(names, daily=KEEP_DAILY, weekly=KEEP_WEEKLY):
    """The date names to delete: all but the `daily` newest and the earliest of each of the `weekly` newest weeks before those."""
    ordered = sorted(names, reverse=True)
    keep = set(ordered[:daily])
    earliest = {}
    for name in sorted(ordered[daily:]):
        earliest.setdefault(datetime.date.fromisoformat(name).isocalendar()[:2], name)
    keep.update(earliest[week] for week in sorted(earliest, reverse=True)[:weekly])
    return [name for name in ordered if name not in keep]


def sha256_of(stream):
    digest, size = hashlib.sha256(), 0
    for block in iter(lambda: stream.read(1 << 20), b''):
        digest.update(block)
        size += len(block)
    return digest.hexdigest(), size


def snapshot(source, target):
    """Run as the gateway user: copy `source` into `target` with VACUUM INTO, check the copy and print its row counts as JSON."""
    live = sqlite3.connect(f'file:{source}?mode=ro', uri=True, timeout=60)
    live.execute('VACUUM INTO ?', (target,))
    live.close()
    copy = sqlite3.connect(f'file:{target}?mode=ro&immutable=1', uri=True)
    check = copy.execute('PRAGMA quick_check').fetchone()[0]
    tables = [row[0] for row in copy.execute("SELECT name FROM sqlite_master WHERE type='table'") if row[0] in COUNTED_TABLES]
    print(json.dumps({'quick_check': check, 'rows': {t: copy.execute(f'SELECT count(*) FROM "{t}"').fetchone()[0] for t in tables}}))


def backup_database(source, name, scratch, work, user):
    """Snapshot one database as `user` into `scratch` (a folder that user owns), check it, compress it into `work` as `name`.zst
    and re-read it. Returns its manifest entry."""
    plain = scratch / name
    prefix = ['setpriv', f'--reuid={user}', f'--regid={user}', '--init-groups'] if user else []
    run = subprocess.run([*prefix, sys.executable, '-I', str(Path(__file__).resolve()), '_snapshot', str(source), str(plain)],
                         capture_output=True, text=True, timeout=1500)
    if run.returncode != 0:
        raise RuntimeError(f'the copy of {source} failed: {run.stderr.strip()[-300:]}')
    entry = json.loads(run.stdout)
    if entry['quick_check'] != 'ok':
        raise RuntimeError(f'the copy of {source} fails quick_check')
    with plain.open('rb') as stream:
        entry['uncompressed_sha256'], entry['uncompressed_bytes'] = sha256_of(stream)
    packed = work / (name + '.zst')
    subprocess.run(['zstd', '-q', '-3', '-o', str(packed), str(plain)], check=True, timeout=900)
    with subprocess.Popen(['zstd', '-q', '-dc', str(packed)], stdout=subprocess.PIPE) as reread:
        digest, _ = sha256_of(reread.stdout)
    if reread.returncode != 0 or digest != entry['uncompressed_sha256']:
        raise RuntimeError(f'{packed.name} does not decompress to the copy it was made from')
    plain.unlink()
    with packed.open('rb') as stream:
        entry['sha256'], entry['bytes'] = sha256_of(stream)
    return entry


def backup_accounts(source, work):
    """Copy the account file and check that the copy parses with at least one account. Returns its manifest entry."""
    raw = source.read_bytes()
    accounts = json.loads(raw).get('accounts')
    if not isinstance(accounts, list) or not accounts:
        raise RuntimeError('the account file has no accounts list')
    target = work / 'accounts.json'
    target.write_bytes(raw)
    if target.read_bytes() != raw:
        raise RuntimeError('the account file copy differs from what was read')
    return {'bytes': len(raw), 'sha256': hashlib.sha256(raw).hexdigest(), 'accounts': len(accounts)}


def console_json_files(root, items):
    """The files named by `items` (paths under `root`; a folder stands for its own *.json files). A missing item is an error."""
    files = []
    for item in items:
        path = root / item
        if path.is_file() and not path.is_symlink():
            files.append(path)
        elif path.is_dir() and not path.is_symlink():
            files.extend(sorted(p for p in path.iterdir() if p.suffix == '.json' and p.is_file() and not p.is_symlink()))
        else:
            raise RuntimeError(f'the console file {path} is missing')
    return files


def backup_console_json(root, items, work, warnings):
    """Pack the console's JSON files into console-json.tar.gz and check the tar holds exactly what was read. A file that does not
    parse is packed anyway and appended to `warnings`. Returns its manifest entry."""
    target, read = work / 'console-json.tar.gz', {}
    with tarfile.open(target, 'w:gz') as tar:
        for path in console_json_files(root, items):
            raw, name = path.read_bytes(), path.relative_to(root).as_posix()
            try:
                json.loads(raw)
            except ValueError:
                warnings.append(f'console {name} does not parse as JSON; packed as found')
            info = tarfile.TarInfo(name)
            info.size, info.mtime, info.mode = len(raw), int(path.stat().st_mtime), 0o600
            tar.addfile(info, io.BytesIO(raw))
            read[name] = raw
    with tarfile.open(target, 'r:gz') as tar:
        if {member.name: tar.extractfile(member).read() for member in tar.getmembers()} != read:
            raise RuntimeError(f'{target.name} does not hold the files that were read')
    with target.open('rb') as stream:
        digest, size = sha256_of(stream)
    return {'bytes': size, 'sha256': digest, 'files': {name: {'bytes': len(raw), 'sha256': hashlib.sha256(raw).hexdigest()} for name, raw in read.items()}}


def day_folders(dest):
    return [p.name for p in dest.iterdir() if p.is_dir() and DAY_NAME.match(p.name) and (p / 'manifest.json').is_file()]


def run_backup(args, today=None):
    """Make today's folder, then prune. Returns the manifest."""
    accounts, dest = Path(args.accounts), Path(args.dest)
    databases = [(Path(args.ledger), None, args.user), (Path(args.generations), None, args.user), (Path(args.video_projects), None, args.user),
                 (Path(args.console_state), 'console-state.sqlite', args.console_user)]
    today = today or datetime.datetime.now().strftime('%Y-%m-%d')
    dest.mkdir(parents=True, exist_ok=True)
    dest.chmod(0o711)                    # the copying users pass through to their own folder but cannot list the backups
    free = shutil.disk_usage(dest).free
    needed = max(args.min_free_gb * 2**30, 2 * sum(source.stat().st_size for source, _, _ in databases))
    if free < needed:
        raise RuntimeError(f'only {free / 2**30:.1f} GiB free; a run needs {needed / 2**30:.1f} GiB')
    earlier = sorted(name for name in day_folders(dest) if name != today)
    work = dest / f'.work-{os.getpid()}'
    work.mkdir(mode=0o700)
    work.chmod(0o711)                    # each copying user writes only into its own folder below
    scratch = {}
    try:
        manifest = {'at': datetime.datetime.now().astimezone().isoformat(timespec='seconds'), 'files': {}, 'warnings': []}
        for source, name, user in databases:
            if user not in scratch:
                scratch[user] = work / f'.copy-{len(scratch)}'
                scratch[user].mkdir(mode=0o700)
                if user:
                    shutil.chown(scratch[user], user, user)
            name = name or source.name
            manifest['files'][name + '.zst'] = backup_database(source, name, scratch[user], work, user)
        for folder in scratch.values():
            folder.rmdir()
        manifest['files']['console-json.tar.gz'] = backup_console_json(Path(args.console_root), args.console_json.split(','), work, manifest['warnings'])
        entry = manifest['files']['accounts.json'] = backup_accounts(accounts, work)
        if earlier:
            before = json.loads((dest / earlier[-1] / 'manifest.json').read_text())['files']['accounts.json']['accounts']
            if entry['accounts'] < before * 0.9:
                manifest['warnings'].append(f'{entry["accounts"]} accounts, {before} in {earlier[-1]}')
        (work / 'manifest.json').write_text(json.dumps(manifest, indent=1) + '\n')
        if os.geteuid() == 0:
            for path in (work, *work.iterdir()):
                os.chown(path, 0, 0)
        work.chmod(0o700)
        for path in work.iterdir():
            path.chmod(0o600)
        final = dest / today
        if final.exists():
            replaced = dest / f'.replaced-{os.getpid()}'
            final.rename(replaced)
            work.rename(final)
            shutil.rmtree(replaced)
        else:
            work.rename(final)
    finally:
        shutil.rmtree(work, ignore_errors=True)
    for name in to_remove(day_folders(dest)):
        shutil.rmtree(dest / name)
        print(f'removed old backup {name}')
    return manifest


def parser():
    p = argparse.ArgumentParser(description='Daily backup of the Muse ledger, generation store, video projects, account file and console state.')
    p.add_argument('--ledger', default='/var/lib/muse/accounts/credit/credit.sqlite')
    p.add_argument('--generations', default='/var/lib/muse/accounts/generations/generations.sqlite')
    p.add_argument('--video-projects', default='/var/lib/muse/accounts/video-projects/video-projects.sqlite')
    p.add_argument('--accounts', default='/var/lib/muse/accounts/accounts.json')
    p.add_argument('--console-state', default='/var/lib/muse-console/state/state.sqlite')
    p.add_argument('--console-root', default='/var/lib/muse-console')
    p.add_argument('--console-json', default='state/organization.json,access,quota/blocked.json,exam-guard',
                   help='comma-separated files or folders under --console-root; a folder stands for its *.json files')
    p.add_argument('--dest', default='/var/backups/muse-daily')
    p.add_argument('--user', default='muse-gateway', help="run the gateway database copies as this user ('' for the current one)")
    p.add_argument('--console-user', default='muse-console', help="run the console database copy as this user ('' for the current one)")
    p.add_argument('--min-free-gb', type=float, default=10)
    return p


def main(argv):
    if argv[:1] == ['_snapshot']:
        snapshot(argv[1], argv[2])
        return 0
    args = parser().parse_args(argv)
    try:
        manifest = run_backup(args)
    except Exception as error:
        print(f'daily backup FAILED: {error}', file=sys.stderr)
        return 1
    files = manifest['files']
    print('daily backup ok: ' + '; '.join(f'{name} {entry["bytes"]} bytes' for name, entry in files.items())
          + f'; ledger rows {files[Path(args.ledger).name + ".zst"]["rows"]}; accounts {files["accounts.json"]["accounts"]}')
    for warning in manifest['warnings']:
        print(f'daily backup WARNING: {warning}', file=sys.stderr)
    return 0


if __name__ == '__main__':
    os.umask(0o077)
    sys.exit(main(sys.argv[1:]))
