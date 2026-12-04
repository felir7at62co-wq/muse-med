"""The post-switch journal check: known startup warnings and tolerated runtime noise are counted, anything else fails."""
from __future__ import annotations

import importlib.util
import pathlib

import pytest

SOURCE = pathlib.Path(__file__).resolve().parents[1] / 'server' / 'gate.py'
FILES = '/var/lib/muse-cloud/home/file-history/workspace-e52a7f4d0100aebe/files/626bebebcf380220ab43c7ba'


@pytest.fixture
def gate():
    spec = importlib.util.spec_from_file_location('gate_journal_under_test', SOURCE)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def journal_of(monkeypatch, gate, lines):
    """journalctl answers with these lines for the checked PID."""
    def check_output(args, **kwargs):
        assert args[0] == 'journalctl' and f'_SYSTEMD_UNIT={gate.UNIT}' in args
        return ''.join(line + '\n' for line in lines)
    monkeypatch.setattr(gate.subprocess, 'check_output', check_output)
    return gate.journal(1234)


def test_daytime_runtime_noise_is_counted_and_not_a_failure(gate, monkeypatch):
    result = journal_of(monkeypatch, gate, [
        '[warn] muse-account: Muse model request failed: provider="muse-cloud-jubian" model="deepseek-v4.1-flash-1017" '
        'code="SERVER" status=502 requestId=null',
        '[warn] muse-account: Muse model request failed: provider="muse-cloud-jubian" model="deepseek-v4.1-flash-1017" '
        'code="TRANSPORT" status=unavailable requestId=null',
        '[warn] muse-account: Muse model request failed: provider="muse-cloud-jubian" model="deepseek-v4.1-flash-1017" '
        'code="PI_AI_ERROR" status=unavailable requestId=null',
        '[warn] agent-registry: agent "session-a010f616-5ae1-4861-9a7d-b387196a8bd4": agent/disposed listener threw: '
        "TypeError: Cannot read properties of undefined (reading 'catch')",
        '[warn] muse-file-history: file history: recording a file failed: ENOENT: no such file or directory, '
        f"rename '{FILES}/.journal.jsonl.tmp' -> '{FILES}/journal.jsonl'",
    ])
    assert result['unknown'] == []
    assert result['tolerated']['model provider request failed'] == 3
    assert result['tolerated']['agent/disposed listener read catch of undefined'] == 1
    assert result['tolerated']['file history journal trim lost the rename'] == 1


def test_another_failure_code_or_listener_error_still_fails(gate, monkeypatch):
    other_code = ('[warn] muse-account: Muse model request failed: provider="muse-cloud-jubian" model="deepseek-v4.1-flash-1017" '
                  'code="AUTH" status=401 requestId=null')
    other_error = ('[warn] agent-registry: agent "session-a010f616-5ae1-4861-9a7d-b387196a8bd4": agent/disposed listener threw: '
                   "TypeError: Cannot read properties of undefined (reading 'close')")
    other_file = ('[warn] muse-file-history: file history: recording a file failed: ENOENT: no such file or directory, '
                  f"rename '{FILES}/.index.json.tmp' -> '{FILES}/index.json'")
    result = journal_of(monkeypatch, gate, [other_code, other_error, other_file])
    assert result['unknown'] == [other_code[:220], other_error[:220], other_file[:220]]
