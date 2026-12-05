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


def journal_of(monkeypatch, gate, lines, early=None, age_s=3600, calls=None):
    """journalctl answers with these lines for the checked PID, and with `early` (default: all) up to its --until."""
    def check_output(args, **kwargs):
        if calls is not None:
            calls.append(args)
        if args[0] == 'ps':
            return f'  {age_s}\n'
        assert args[0] == 'journalctl' and f'_SYSTEMD_UNIT={gate.UNIT}' in args
        until = any(arg.startswith('--until=@') for arg in args)
        return ''.join(line + '\n' for line in (early if until and early is not None else lines))
    monkeypatch.setattr(gate.subprocess, 'check_output', check_output)
    return gate.journal(1234)


LIST_BOTS_TIMEOUT = ('[warn] ds-bot: ds-bot: the Session list for list_bots is not available: '
                     'The operation was aborted due to timeout')


def test_a_list_bots_timeout_is_startup_noise_in_the_first_five_minutes_and_p_c24_noise_after(gate, monkeypatch):
    calls = []
    result = journal_of(monkeypatch, gate, [LIST_BOTS_TIMEOUT, LIST_BOTS_TIMEOUT], early=[LIST_BOTS_TIMEOUT],
                        age_s=1000, calls=calls)
    assert result['startup']['list_bots Session list timed out at startup'] == 1
    assert result['tolerated']['list_bots Session list timed out (P-C24)'] == 1
    assert result['unknown'] == []
    until = next(int(arg.removeprefix('--until=@')) for args in calls for arg in args if arg.startswith('--until=@'))
    assert abs(until - (gate.time.time() - 1000 + gate.STARTUP_WINDOW_S)) <= 2


def test_only_the_30_second_filesystem_skill_discovery_timeout_is_p_c24_noise(gate, monkeypatch):
    timed_out = ('[warn] skill-registry: skill provider "filesystem" skipped: Error: skill-filesystem: '
                 'discovery timed out after 30000ms')
    other = '[warn] skill-registry: skill provider "filesystem" skipped: Error: skill-filesystem: EACCES: permission denied'
    result = journal_of(monkeypatch, gate, [timed_out, timed_out.replace('30000ms', '5000ms'), other])
    assert result['tolerated']['skill discovery timed out (P-C24)'] == 1
    assert result['unknown'] == [timed_out.replace('30000ms', '5000ms'), other]


def test_video_preprocessing_evicting_frames_at_its_cap_is_runtime_noise(gate, monkeypatch):
    evicted = ('[warn] tool-video-inspect: video preprocessing evicted the frame images of '
               '5dceef1cd0335661042ca4dca7d8796aecf3f033010e7d5c7a08bb64637b70b1 to stay within prepFrameMaxBytes')
    other = ('[warn] tool-video-inspect: video preprocessing evicted the frame images of '
             '5dceef1cd0335661042ca4dca7d8796aecf3f033010e7d5c7a08bb64637b70b1 and is still over prepFrameMaxBytes')
    result = journal_of(monkeypatch, gate, [evicted, other])
    assert result['tolerated']['video preprocessing evicted frames at its cap'] == 1
    assert result['unknown'] == [other[:220]]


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
    ])
    assert result['unknown'] == []
    assert result['tolerated']['model provider request failed'] == 3
    assert result['tolerated']['agent/disposed listener read catch of undefined'] == 1


def test_only_the_unclean_previous_run_line_is_known_for_p_c23(gate, monkeypatch):
    unclean = ("[warn] muse-account: Muse's previous run (process 1385104) ended without a clean shutdown after "
               '2026-12-05T04:25:37.982Z; running tool calls: job_output, video_ocr; JavaScript memory 2.0 GB of 6.2 GB. '
               'Trace: 2026-12-05T04-25-37-982Z-exit-p1385104.json')
    other = "[warn] muse-account: Muse's previous run (process 1385104) could not write its exit trace: EACCES"
    result = journal_of(monkeypatch, gate, [unclean, other])
    assert result['known']['previous run ended without a clean shutdown (P-C23)'] == 1
    assert result['unknown'] == [other[:220]]


def test_another_failure_code_or_listener_error_still_fails(gate, monkeypatch):
    other_code = ('[warn] muse-account: Muse model request failed: provider="muse-cloud-jubian" model="deepseek-v4.1-flash-1017" '
                  'code="AUTH" status=401 requestId=null')
    other_error = ('[warn] agent-registry: agent "session-a010f616-5ae1-4861-9a7d-b387196a8bd4": agent/disposed listener threw: '
                   "TypeError: Cannot read properties of undefined (reading 'close')")
    other_file = ('[warn] muse-file-history: file history: recording a file failed: ENOENT: no such file or directory, '
                  f"rename '{FILES}/.index.json.tmp' -> '{FILES}/index.json'")
    result = journal_of(monkeypatch, gate, [other_code, other_error, other_file])
    assert result['unknown'] == [other_code[:220], other_error[:220], other_file[:220]]


RESTORE = ('[warn] schedule-service: schedule: could not restore the last delivery\'s Session for task '
           '"schedule-e2c173e7-0008-403d-ac9f-44b6dfaae893": Error: schedule: no Session activation provider')
UNACKED = ('[warn] schedule-service: schedule: reminders ["schedule-e2c173e7-0008-403d-ac9f-44b6dfaae893"] were not '
           'acknowledged: Error: schedule: no Session activation provider')


def test_schedule_restore_failures_count_only_within_five_minutes_of_the_start_for_p_c28(gate, monkeypatch):
    result = journal_of(monkeypatch, gate, [RESTORE, UNACKED, RESTORE], early=[RESTORE, UNACKED], age_s=1000)
    assert result['startup']['schedule could not restore a delivery Session at startup (P-C28)'] == 1
    assert result['startup']['schedule reminders not acknowledged at startup (P-C28)'] == 1
    assert result['unknown'] == [RESTORE]


def test_only_the_transcription_desk_mcp_cleanup_is_p_c24_noise(gate, monkeypatch):
    desk = '[error] mcp-client: mcp-client(transcription-desk): cleanup incomplete'
    other = '[error] mcp-client: mcp-client(fanqie): cleanup incomplete'
    result = journal_of(monkeypatch, gate, [desk, other])
    assert result['tolerated']['transcription-desk MCP cleanup incomplete (P-C24)'] == 1
    assert result['unknown'] == [other]


def test_a_schedule_held_by_a_card_is_counted_for_the_owner_and_does_not_fail(gate, monkeypatch):
    held = ('[warn] schedule-service: schedule: task "schedule-0a3fcc81-758f-40c6-980b-0217b3f8b831" missed its round at '
            '2026-12-05T06:59:59.002Z: held since 2026-12-05T06:59:59.321Z (waiting for the user to answer a view card)')
    other = held.replace('(waiting for the user to answer a view card)', '(the target Session is gone)')
    result = journal_of(monkeypatch, gate, [held, other])
    assert result['notice']['schedule held by a card waiting for the owner'] == 1
    assert result['unknown'] == [other[:220]]
