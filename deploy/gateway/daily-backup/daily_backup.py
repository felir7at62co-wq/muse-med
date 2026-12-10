"""Daily backup of the Muse credit ledger, generation store and account file.

Runs as root from muse-daily-backup.timer. It never stops the gateway or writes its files: each database is copied with SQLite's
`VACUUM INTO` as the gateway user (one consistent snapshot, and the live WAL files keep their owner), checked with
`PRAGMA quick_check`, compressed with zstd, and the compressed file is decompressed again and compared by sha256 before the
uncompressed copy is removed. The account file is copied whole (the gateway replaces it by rename, so a read gets a complete file)
and must parse with at least one account. A run that fails any step leaves no folder behind and exits non-zero.

Output: <dest>/<YYYY-MM-DD>/ (root, 0700) with credit.sqlite.zst, generations.sqlite.zst, accounts.json and manifest.json; a second
run on the same day replaces that day's folder. Kept: the 7 newest folders, plus the earliest folder of each of the 4 most recent
weeks before them. Only date-named folders holding manifest.json are ever removed. The copies share the disk with the originals:
they cover a bad write or a deletion, not the loss of the disk.

Restore, with the gateway stopped (restoring the ledger discards every charge made after the backup, so it needs the owner's word):
  zstd -d <folder>/credit.sqlite.zst -o /var/tmp/credit.sqlite
  systemctl stop muse-minimal-accounts.service
  cd /var/lib/muse/accounts/credit; for f in credit.sqlite credit.sqlite-wal credit.sqlite-shm; do mv $f $f.before-restore; done
  install -o muse-gateway -g muse-gateway -m 600 /var/tmp/credit.sqlite credit.sqlite
  systemctl start muse-minimal-accounts.service
accounts.json is restored the same way (`install` over /var/lib/muse/accounts/accounts.json), alone when only it is damaged.

usage: daily_backup.py [--ledger P] [--generations P] [--accounts P] [--dest P] [--user NAME|''] [--min-free-gb N]
"""
import argparse
import datetime
import hashlib
import json
import os
import re
import shutil
import sqlite3
import subprocess
import sys
from pathlib import Path

DAY_NAME = re.compile(r'^\d{4}-\d{2}-\d{2}$')
KEEP_DAILY, KEEP_WEEKLY = 7, 4
COUNTED_TABLES = ('wallets', 'charges', 'transfers', 'generations')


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


def backup_database(source, work, user):
    """Snapshot, check, compress and re-read one database into `work`. Returns its manifest entry."""
    plain = work / source.name
    prefix = ['setpriv', f'--reuid={user}', f'--regid={user}', '--init-groups'] if user else []
    run = subprocess.run([*prefix, sys.executable, '-I', str(Path(__file__).resolve()), '_snapshot', str(source), str(plain)],
                         capture_output=True, text=True, timeout=1500)
    if run.returncode != 0:
        raise RuntimeError(f'the copy of {source.name} failed: {run.stderr.strip()[-300:]}')
    entry = json.loads(run.stdout)
    if entry['quick_check'] != 'ok':
        raise RuntimeError(f'the copy of {source.name} fails quick_check')
    with plain.open('rb') as stream:
        entry['uncompressed_sha256'], entry['uncompressed_bytes'] = sha256_of(stream)
    packed = work / (source.name + '.zst')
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


def day_folders(dest):
    return [p.name for p in dest.iterdir() if p.is_dir() and DAY_NAME.match(p.name) and (p / 'manifest.json').is_file()]


def run_backup(args, today=None):
    """Make today's folder, then prune. Returns the manifest."""
    ledger, generations, accounts, dest = Path(args.ledger), Path(args.generations), Path(args.accounts), Path(args.dest)
    today = today or datetime.datetime.now().strftime('%Y-%m-%d')
    dest.mkdir(parents=True, exist_ok=True)
    dest.chmod(0o711)                    # the gateway user passes through to its work folder but cannot list the backups
    free = shutil.disk_usage(dest).free
    needed = max(args.min_free_gb * 2**30, 2 * ledger.stat().st_size)
    if free < needed:
        raise RuntimeError(f'only {free / 2**30:.1f} GiB free; a run needs {needed / 2**30:.1f} GiB')
    earlier = sorted(name for name in day_folders(dest) if name != today)
    work = dest / f'.work-{os.getpid()}'
    work.mkdir(mode=0o700)
    try:
        if args.user:
            shutil.chown(work, args.user, args.user)
        manifest = {'at': datetime.datetime.now().astimezone().isoformat(timespec='seconds'), 'files': {}, 'warnings': []}
        for source in (ledger, generations):
            manifest['files'][source.name + '.zst'] = backup_database(source, work, args.user)
        entry = manifest['files']['accounts.json'] = backup_accounts(accounts, work)
        if earlier:
            before = json.loads((dest / earlier[-1] / 'manifest.json').read_text())['files']['accounts.json']['accounts']
            if entry['accounts'] < before * 0.9:
                manifest['warnings'].append(f'{entry["accounts"]} accounts, {before} in {earlier[-1]}')
        (work / 'manifest.json').write_text(json.dumps(manifest, indent=1) + '\n')
        if os.geteuid() == 0:
            for path in (work, *work.iterdir()):
                os.chown(path, 0, 0)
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
    p = argparse.ArgumentParser(description='Daily backup of the Muse ledger, generation store and account file.')
    p.add_argument('--ledger', default='/var/lib/muse/accounts/credit/credit.sqlite')
    p.add_argument('--generations', default='/var/lib/muse/accounts/generations/generations.sqlite')
    p.add_argument('--accounts', default='/var/lib/muse/accounts/accounts.json')
    p.add_argument('--dest', default='/var/backups/muse-daily')
    p.add_argument('--user', default='muse-gateway', help="run the database copies as this user ('' for the current one)")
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
