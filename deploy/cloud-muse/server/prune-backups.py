"""Keep only the newest release backups under /opt/muse/cloud/operations; prints the plan unless --apply.

usage: python3 prune-backups.py [--keep N] [--apply] [--operations DIR] [--dropin-dir DIR]

A release backup is `release-main-<sha10>/backup/` holding the small state backup, written by prepare.sh and switch.sh and read
only by that release's rollback.sh: one `home-state.tar` (the whole thing taken at the stop), or `home-state.hot.tar` taken during prepare
plus `home-state.delta.tar` taken at the stop. The newest N backups by the time of their newest such file stay (default 3, the owner's
choice of 2026-12-05),
and so does the backup of the release the unit runs, wherever it ranks. Only those `backup/` directories are removed:
logs, dumps and receipts beside them stay, and nothing else under the operations folder is touched. Nothing is removed
when the running release cannot be read from the drop-ins. Exits 1 at the first directory it fails to remove.
"""
from __future__ import annotations

import argparse
import os
import pathlib
import re
import shutil
import sys
import time

STATE_FILES = ('home-state.tar', 'home-state.delta.tar', 'home-state.hot.tar')
RELEASE_OPS = re.compile(r'release-main-[0-9a-f]{10}')
EXEC_RELEASE = re.compile(r'/opt/muse/cloud/releases/\d{8}-main-([0-9a-f]{10})(?![0-9a-f])')


def live_short(dropin_dir: pathlib.Path) -> str:
    """Short sha of the release named by the one drop-in that sets ExecStart; exits 1 unless exactly one names one."""
    found = []
    for conf in sorted(dropin_dir.glob('*.conf')):
        for line in conf.read_text().splitlines():
            if line.startswith('ExecStart=/'):
                found.append((conf.name, EXEC_RELEASE.search(line)))
    if len(found) != 1 or found[0][1] is None:
        names = ', '.join(name for name, _ in found) or 'none'
        sys.exit(f'STOP: expected one drop-in whose ExecStart names a release in {dropin_dir}, found: {names}')
    return found[0][1].group(1)


def backups(operations: pathlib.Path) -> list[tuple[float, int, pathlib.Path]]:
    """(time of the newest state file, bytes, backup directory) for every release backup, newest first; links are skipped."""
    found = []
    for ops in operations.iterdir():
        backup = ops / 'backup'
        if (not RELEASE_OPS.fullmatch(ops.name) or ops.is_symlink() or not ops.is_dir() or backup.is_symlink()
                or not backup.is_dir()):
            continue
        states = [backup / name for name in STATE_FILES]
        if any(state.is_symlink() for state in states):
            continue
        times = [state.stat().st_mtime for state in states if state.is_file()]
        if not times:
            continue
        size = sum(entry.stat(follow_symlinks=False).st_size for entry in backup.rglob('*'))
        found.append((max(times), size, backup))
    return sorted(found, key=lambda item: item[0], reverse=True)


def gib(size: int) -> str:
    return f'{size / 2 ** 30:.2f} GiB'


def main(argv: list[str]) -> int:
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument('--keep', type=int, default=3)
    parser.add_argument('--apply', action='store_true')
    parser.add_argument('--operations', type=pathlib.Path, default=pathlib.Path('/opt/muse/cloud/operations'))
    parser.add_argument('--dropin-dir', type=pathlib.Path,
                        default=pathlib.Path('/etc/systemd/system/muse-cloud.service.d'))
    args = parser.parse_args(argv)
    if args.keep < 1:
        parser.error('--keep must be at least 1')
    live = f'release-main-{live_short(args.dropin_dir)}'
    remove = []
    for rank, (mtime, size, backup) in enumerate(backups(args.operations)):
        name, when = backup.parent.name, time.strftime('%m-%d %H:%M', time.localtime(mtime))
        if rank < args.keep or name == live:
            print(f'keep   {name}/backup  {when}  {gib(size)}{"  (running release)" if name == live else ""}')
        else:
            print(f'remove {name}/backup  {when}  {gib(size)}')
            remove.append((size, backup))
    total = sum(size for size, _ in remove)
    if not args.apply:
        print(f'dry run: {len(remove)} backups, {gib(total)} would be freed; rerun with --apply')
        return 0
    for size, backup in remove:
        try:
            shutil.rmtree(backup)
        except OSError as error:
            print(f'STOP: could not remove {backup}: {error}', file=sys.stderr)
            return 1
    free = shutil.disk_usage(args.operations).free
    print(f'removed {len(remove)} backups, {gib(total)}; {gib(free)} free on {os.fspath(args.operations)}')
    return 0


if __name__ == '__main__':
    sys.exit(main(sys.argv[1:]))
