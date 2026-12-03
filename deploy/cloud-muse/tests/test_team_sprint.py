"""When the team change tool lets an apply through a release: only the latest switched release can hold it back."""
from __future__ import annotations

import importlib.util
import os
import pathlib

SOURCE = pathlib.Path(__file__).resolve().parents[1] / 'team' / 'team_sprint.py'


def load_module(ops):
    spec = importlib.util.spec_from_file_location('team_sprint_under_test', SOURCE)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    module.OPS = str(ops)
    return module


def release(ops, name, at, *marks):
    folder = ops / f'release-main-{name}'
    folder.mkdir(parents=True)
    for mark in marks:
        path = folder / mark
        path.write_text('')
        os.utime(path, (at, at))
    return folder


def test_an_old_unchecked_switch_does_not_hold_back_a_checked_latest_one(tmp_path):
    release(tmp_path, '106b56917e', 1_000, 'switched.ok')
    release(tmp_path, '7733e65033', 2_000, 'switched.ok', 'checked.ok')
    team = load_module(tmp_path)
    assert team.release_waiting() is None
    assert '7733e65033 已 check' in team.release_line()


def test_the_latest_switch_holds_back_until_it_is_checked(tmp_path):
    release(tmp_path, '6a8db4420f', 1_000, 'switched.ok', 'checked.ok')
    latest = release(tmp_path, '7733e65033', 2_000, 'switched.ok')
    team = load_module(tmp_path)
    assert team.release_waiting() == str(latest)
    assert '还没 check，apply 会被挡' in team.release_line()


def test_a_rolled_back_latest_switch_does_not_hold_back(tmp_path):
    release(tmp_path, '7733e65033', 2_000, 'switched.ok', 'rolled-back.ok')
    team = load_module(tmp_path)
    assert team.release_waiting() is None


def test_a_prepared_release_that_never_switched_is_not_the_latest_switch(tmp_path):
    release(tmp_path, '7733e65033', 2_000, 'switched.ok', 'checked.ok')
    (tmp_path / 'release-main-a7ed1999f4').mkdir()
    team = load_module(tmp_path)
    assert team.latest_switch().endswith('7733e65033')
    assert team.release_waiting() is None


def test_no_switch_ever_means_nothing_waits(tmp_path):
    team = load_module(tmp_path)
    assert team.latest_switch() is None
    assert team.release_waiting() is None
    assert '没有切换过的发版' in team.release_line()
