"""The transcription runner pause around a release: a retired batch runner is reported and its control.json stays as it is."""
from __future__ import annotations

import importlib.util
import json
import pathlib
import subprocess

import pytest

SOURCE = pathlib.Path(__file__).resolve().parents[1] / 'server' / 'gate.py'


@pytest.fixture
def gate(tmp_path, monkeypatch):
    spec = importlib.util.spec_from_file_location('gate_runner_under_test', SOURCE)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    (tmp_path / 'workspace' / '.production').mkdir(parents=True)
    config = tmp_path / 'desk.json'
    config.write_text(json.dumps({'workspaceRoot': str(tmp_path / 'workspace')}))
    monkeypatch.setattr(module, 'PRODUCTION_CFG', config)
    return module


def control(tmp_path, paused):
    path = tmp_path / 'workspace' / '.production' / 'control.json'
    path.write_text(json.dumps({'paused': paused, 'dramasAtOnce': 1}) + '\n')
    return path


def runner_unit(monkeypatch, gate, load_state):
    """systemd answers `systemctl show <runner> -p LoadState --value` with load_state."""
    def run(args, **kwargs):
        assert list(args) == ['systemctl', 'show', gate.RUNNER_UNIT, '-p', 'LoadState', '--value']
        return subprocess.CompletedProcess(args, 0, stdout=load_state + '\n', stderr='')
    monkeypatch.setattr(gate.subprocess, 'run', run)


def test_a_retired_runner_is_reported_and_its_control_file_is_not_written(gate, tmp_path, monkeypatch, capsys):
    runner_unit(monkeypatch, gate, 'not-found')
    path = control(tmp_path, paused=False)
    before = path.read_bytes()
    record = tmp_path / 'runner-pause.json'

    gate.runner_pause(str(record))
    assert 'old batch runner was retired on 2026-11-23' in capsys.readouterr().out
    assert {k: v for k, v in json.loads(record.read_text()).items() if k != 'at'} == {'wePaused': False, 'retired': True}

    gate.runner_restore(str(record))
    assert capsys.readouterr().out.strip() == gate.RUNNER_RETIRED + '; nothing to restore'
    assert path.read_bytes() == before


def test_a_record_without_the_retired_key_is_reported_as_retired_when_the_unit_is_gone(gate, tmp_path, monkeypatch, capsys):
    runner_unit(monkeypatch, gate, 'not-found')
    path = control(tmp_path, paused=True)
    record = tmp_path / 'runner-pause.json'
    record.write_text(json.dumps({'at': '2026-12-03T18:22:33+00:00', 'controlBefore': {'paused': True}, 'wePaused': False}) + '\n')

    gate.runner_restore(str(record))
    assert capsys.readouterr().out.strip() == gate.RUNNER_RETIRED + '; nothing to restore'
    assert json.loads(path.read_text())['paused'] is True


def test_a_loaded_runner_that_someone_else_paused_stays_paused(gate, tmp_path, monkeypatch, capsys):
    runner_unit(monkeypatch, gate, 'loaded')
    path = control(tmp_path, paused=True)
    record = tmp_path / 'runner-pause.json'

    gate.runner_pause(str(record))
    assert 'was already paused by someone else' in capsys.readouterr().out
    saved = json.loads(record.read_text())
    assert saved['wePaused'] is False and 'retired' not in saved

    gate.runner_restore(str(record))
    assert 'left paused as found' in capsys.readouterr().out
    assert json.loads(path.read_text())['paused'] is True
