"""Release backup cleanup after finish: the newest backups and the running release's stay, other backup/ folders go."""
from __future__ import annotations

import importlib.util
import os
import pathlib

import pytest

SOURCE = pathlib.Path(__file__).resolve().parents[1] / 'server' / 'prune-backups.py'
DAY = 86400


@pytest.fixture
def prune():
    spec = importlib.util.spec_from_file_location('prune_backups_under_test', SOURCE)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def release(operations, short, age_days):
    """A switched release: its backup/home-state.tar is age_days old, with a log beside the backup."""
    ops = operations / f'release-main-{short}'
    (ops / 'backup' / 'dropin').mkdir(parents=True)
    (ops / 'logs').mkdir()
    (ops / 'logs' / 'switch.log').write_text('switched\n')
    state = ops / 'backup' / 'home-state.tar'
    state.write_bytes(b'x' * 1024)
    (ops / 'backup' / 'dropin' / 'release.conf').write_text('[Service]\n')
    when = 1_800_000_000 - age_days * DAY
    os.utime(state, (when, when))
    return ops


def host(tmp_path, running='0000000005'):
    """Six switched releases (0000000001 is the newest), one only prepared, other lines' folders, and a drop-in."""
    operations = tmp_path / 'operations'
    for n in range(1, 7):
        release(operations, f'000000000{n}', n)
    (operations / 'release-main-00000000aa' / 'backup').mkdir(parents=True)
    (operations / 'team-sprint-20261204' / 'backup').mkdir(parents=True)
    (operations / 'team-sprint-20261204' / 'backup' / 'home-state.tar').write_bytes(b'y')
    (operations / 'update-release.sh').write_text('#!/bin/sh\n')
    dropins = tmp_path / 'dropins'
    dropins.mkdir()
    (dropins / 'machine-ssh.conf').write_text('[Service]\nEnvironment=MUSE_MACHINE_SSH_HOSTS=1\n')
    (dropins / 'release.conf').write_text(
        f'[Service]\nExecStart=\nExecStart=/opt/muse/cloud/runtime/node/bin/node /opt/muse/cloud/releases/20261204-main-{running}/apps/cli/lib/main.js\n')
    return operations, ['--operations', str(operations), '--dropin-dir', str(dropins)]


def backups_left(operations):
    return sorted(path.parent.name for path in operations.glob('*/backup') if (path / 'home-state.tar').exists())


def test_dry_run_lists_the_plan_and_removes_nothing(prune, tmp_path, capsys):
    operations, args = host(tmp_path)
    assert prune.main(args) == 0
    out = capsys.readouterr().out
    assert 'remove release-main-0000000004/backup' in out and 'remove release-main-0000000006/backup' in out
    assert 'keep   release-main-0000000005/backup' in out and '(running release)' in out
    assert 'dry run: 2 backups' in out
    assert len(backups_left(operations)) == 7


def test_apply_keeps_the_newest_three_and_the_running_release(prune, tmp_path, capsys):
    operations, args = host(tmp_path)
    assert prune.main(args + ['--apply']) == 0
    assert backups_left(operations) == ['release-main-0000000001', 'release-main-0000000002', 'release-main-0000000003',
                                        'release-main-0000000005', 'team-sprint-20261204']
    assert (operations / 'release-main-0000000004' / 'logs' / 'switch.log').read_text() == 'switched\n'
    assert not (operations / 'release-main-0000000004' / 'backup').exists()
    assert (operations / 'release-main-00000000aa' / 'backup').is_dir()
    assert (operations / 'update-release.sh').exists()
    assert 'removed 2 backups' in capsys.readouterr().out


def test_keep_counts_the_running_release_when_it_is_among_the_newest(prune, tmp_path):
    operations, args = host(tmp_path, running='0000000001')
    assert prune.main(args + ['--keep', '1', '--apply']) == 0
    assert backups_left(operations) == ['release-main-0000000001', 'team-sprint-20261204']


def test_a_linked_release_folder_is_never_followed(prune, tmp_path):
    operations, args = host(tmp_path)
    elsewhere = release(tmp_path / 'elsewhere', '0000000009', 30)
    (operations / 'release-main-0000000009').symlink_to(elsewhere)
    assert prune.main(args + ['--apply']) == 0
    assert (elsewhere / 'backup' / 'home-state.tar').exists()


def test_nothing_is_removed_when_the_running_release_cannot_be_read(prune, tmp_path):
    operations, args = host(tmp_path)
    (tmp_path / 'dropins' / 'release.conf').unlink()
    with pytest.raises(SystemExit, match='expected one drop-in'):
        prune.main(args + ['--apply'])
    assert len(backups_left(operations)) == 7


def test_two_drop_ins_setting_execstart_stop_the_cleanup(prune, tmp_path):
    operations, args = host(tmp_path)
    (tmp_path / 'dropins' / 'old.conf').write_text('[Service]\nExecStart=/usr/bin/true\n')
    with pytest.raises(SystemExit, match='old.conf, release.conf'):
        prune.main(args + ['--apply'])
    assert len(backups_left(operations)) == 7


def test_a_hot_backup_with_its_delta_counts_as_the_state_backup(prune, tmp_path):
    operations, args = host(tmp_path)
    backup = operations / 'release-main-0000000007' / 'backup'
    backup.mkdir(parents=True)
    for name in ('home-state.hot.tar', 'home-state.delta.tar'):
        (backup / name).write_bytes(b'x' * 10)
        os.utime(backup / name, (1_800_000_000, 1_800_000_000))
    assert prune.main(args + ['--apply']) == 0
    left = sorted(path.parent.name for path in operations.glob('*/backup')
                  if any((path / name).exists() for name in prune.STATE_FILES))
    assert 'release-main-0000000007' in left          # the newest, with no home-state.tar at all
    assert 'release-main-0000000005' in left          # the running release
    assert 'release-main-0000000003' not in left      # older than the newest three
