"""The minute check of the central cloud Muse: when it restarts, when it only records, and when it leaves things alone."""
from __future__ import annotations

import fcntl
import importlib.util
import json
import pathlib

import pytest

SOURCE = pathlib.Path(__file__).resolve().parents[1] / 'health' / 'health.py'


@pytest.fixture()
def health(tmp_path, monkeypatch):
    spec = importlib.util.spec_from_file_location('health_under_test', SOURCE)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    monkeypatch.setattr(module, 'ALERTS', str(tmp_path / 'log' / 'alerts.jsonl'))
    monkeypatch.setattr(module, 'STATE', str(tmp_path / 'lib' / 'state.json'))
    monkeypatch.setattr(module, 'DEPLOY_LOCK', str(tmp_path / 'deploy.lock'))
    monkeypatch.setattr(module, 'INFLIGHT', str(tmp_path / 'inflight.json'))
    (tmp_path / 'inflight.json').write_text('{"turns":["a","b"]}')
    world = {'answers': True, 'active': True, 'restarts': 0, 'clock': 1_000_000.0, 'pid': 100}
    monkeypatch.setattr(module, 'probe', lambda: (world['answers'], 'http 401' if world['answers'] else 'TimeoutError'))
    monkeypatch.setattr(module, 'unit_active', lambda: world['active'])
    monkeypatch.setattr(module, 'unit_pid', lambda: world['pid'])
    monkeypatch.setattr(module, 'now', lambda: world['clock'])

    def restart():
        world['restarts'] += 1
        world['pid'] += 1
        return True

    monkeypatch.setattr(module, 'restart_unit', restart)

    def minutes(count: int) -> None:
        for _ in range(count):
            world['clock'] += 60
            module.run()

    def events() -> list[str]:
        path = pathlib.Path(module.ALERTS)
        return [json.loads(line)['event'] for line in path.read_text().splitlines()] if path.exists() else []

    module.world, module.minutes, module.events = world, minutes, events
    return module


def test_a_busy_but_answering_muse_is_never_pulled(health):
    health.minutes(30)
    assert health.world['restarts'] == 0
    assert health.events() == []


def test_five_minutes_of_silence_restart_it_once_and_record_what_was_in_flight(health):
    health.world['answers'] = False
    health.minutes(4)
    assert health.world['restarts'] == 0
    health.minutes(1)
    assert health.world['restarts'] == 1
    lines = [json.loads(line) for line in pathlib.Path(health.ALERTS).read_text().splitlines()]
    assert [line['event'] for line in lines] == ['probe-failing', 'stuck', 'restarted']
    assert lines[1]['inflight'] == '{"turns":["a","b"]}'
    assert lines[1]['oldPid'] == 100 and lines[2]['newPid'] == 101


def test_an_answer_in_between_resets_the_count(health):
    health.world['answers'] = False
    health.minutes(4)
    health.world['answers'] = True
    health.minutes(1)
    health.world['answers'] = False
    health.minutes(4)
    assert health.world['restarts'] == 0
    assert health.events() == ['probe-failing', 'recovered', 'probe-failing']


def test_a_stopped_unit_counts_even_if_something_answers(health):
    health.world['active'] = False
    health.minutes(5)
    assert health.world['restarts'] == 1


def test_a_deploy_in_progress_means_no_restart_and_no_count(health):
    held = open(health.DEPLOY_LOCK, 'w')
    fcntl.flock(held, fcntl.LOCK_EX)
    health.world['answers'] = False
    health.minutes(20)
    assert health.world['restarts'] == 0
    assert 'stuck' not in health.events()
    fcntl.flock(held, fcntl.LOCK_UN)
    held.close()
    health.minutes(4)
    assert health.world['restarts'] == 0
    health.minutes(1)
    assert health.world['restarts'] == 1


def test_at_most_one_restart_an_hour_and_it_gives_up_after_two_that_did_not_help(health):
    health.world['answers'] = False
    health.minutes(5)
    assert health.world['restarts'] == 1
    # Still silent: the second verdict comes within the hour and is only recorded.
    health.minutes(10)
    assert health.world['restarts'] == 1
    assert 'restart-skipped' in health.events()
    # After the hour a second restart is allowed.
    health.minutes(60)
    assert health.world['restarts'] == 2
    # And it did not help either: from here on it only records.
    health.minutes(300)
    assert health.world['restarts'] == 2
    assert health.events().count('gave-up') == 1


def test_it_recovers_and_forgets_after_a_good_half_hour(health):
    health.world['answers'] = False
    health.minutes(5)
    health.world['answers'] = True
    health.minutes(35)
    state = json.loads(pathlib.Path(health.STATE).read_text())
    assert (state['fails'], state['failedRestarts'], state['gaveUp']) == (0, 0, False)
    assert health.events()[-1] == 'recovered'


def test_a_failed_restart_is_recorded(health, monkeypatch):
    monkeypatch.setattr(health, 'restart_unit', lambda: False)
    health.world['answers'] = False
    health.minutes(5)
    assert health.events()[-1] == 'restart-failed'
