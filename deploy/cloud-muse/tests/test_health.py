"""The minute check of the central cloud Muse: when it restarts, when it only records, and when it leaves things alone."""
from __future__ import annotations

import fcntl
import http.server
import importlib.util
import json
import os
import pathlib
import subprocess
import threading

import pytest

SOURCE = pathlib.Path(__file__).resolve().parents[1] / 'health' / 'health.py'
SAFE_CMDLINE = ['/opt/muse/cloud/runtime/node/bin/node', '--report-on-signal', '--report-signal=SIGUSR2', '--report-exclude-env',
                '--report-exclude-network', '--report-directory=/var/log/muse-cloud/node-reports', '/opt/r/apps/cli/lib/bin.js', 'web']


def load_module():
    spec = importlib.util.spec_from_file_location('health_under_test', SOURCE)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


@pytest.fixture()
def health(tmp_path, monkeypatch):
    module = load_module()
    monkeypatch.setattr(module, 'ALERTS', str(tmp_path / 'log' / 'alerts.jsonl'))
    monkeypatch.setattr(module, 'STATE', str(tmp_path / 'lib' / 'state.json'))
    monkeypatch.setattr(module, 'DEPLOY_LOCK', str(tmp_path / 'deploy.lock'))
    world = {'answers': True, 'state': 'active', 'address': True, 'restarts': 0, 'clock': 1_000_000.0, 'pid': 100, 'restart_raises': None}
    monkeypatch.setattr(module, 'probe', lambda: (world['answers'], 'http 401' if world['answers'] else 'TimeoutError'))
    monkeypatch.setattr(module, 'unit_state', lambda: world['state'])
    monkeypatch.setattr(module, 'address_present', lambda: world['address'])
    monkeypatch.setattr(module, 'unit_pid', lambda: world['pid'])
    monkeypatch.setattr(module, 'now', lambda: world['clock'])
    monkeypatch.setattr(module, 'read_inflight', lambda: {'turns': {'count': 2, 'ids': ['a', 'b']}, 'queued': {'count': 0, 'ids': []}})
    monkeypatch.setattr(module, 'REPORT_DIR', str(tmp_path / 'reports'))
    world['cmdline'] = SAFE_CMDLINE
    world['signalled'] = []
    world['kill_raises'] = None
    monkeypatch.setattr(module, 'process_args', lambda pid: world['cmdline'])

    def signal_process(pid: int) -> None:
        if world['kill_raises'] is not None:
            raise world['kill_raises']
        world['signalled'].append(pid)

    monkeypatch.setattr(module, 'signal_process', signal_process)

    def restart():
        world['restarts'] += 1
        if world['restart_raises'] is not None:
            raise world['restart_raises']
        world['pid'] += 1
        return True

    monkeypatch.setattr(module, 'restart_unit', restart)

    def minutes(count: int) -> None:
        for _ in range(count):
            world['clock'] += 60
            module.run()

    def lines() -> list[dict]:
        path = pathlib.Path(module.ALERTS)
        return [json.loads(line) for line in path.read_text().splitlines()] if path.exists() else []

    module.world, module.minutes, module.lines = world, minutes, lines
    module.events = lambda: [line['event'] for line in lines()]
    return module


def test_a_busy_but_answering_muse_is_never_pulled(health):
    health.minutes(30)
    assert health.world['restarts'] == 0
    assert health.events() == []


def test_five_minutes_of_silence_restart_it_once_and_record_the_sessions_in_flight(health):
    health.world['answers'] = False
    health.minutes(4)
    assert health.world['restarts'] == 0
    health.minutes(1)
    assert health.world['restarts'] == 1
    assert health.events() == ['probe-failing', 'diagnostic-report', 'stuck', 'restarted']
    stuck = health.lines()[2]
    assert stuck['inflight']['turns'] == {'count': 2, 'ids': ['a', 'b']}
    assert stuck['oldPid'] == 100 and health.lines()[3]['newPid'] == 101


def test_an_answer_in_between_resets_the_count(health):
    health.world['answers'] = False
    health.minutes(4)
    health.world['answers'] = True
    health.minutes(1)
    health.world['answers'] = False
    health.minutes(4)
    assert health.world['restarts'] == 0
    # Each incident asks for its own report once, on its second silent minute.
    assert health.events() == ['probe-failing', 'diagnostic-report', 'recovered', 'probe-failing', 'diagnostic-report']


def test_a_failed_unit_is_pulled_up_but_an_inactive_one_is_left_alone(health):
    health.world['state'] = 'failed'
    health.minutes(5)
    assert health.world['restarts'] == 1


def test_a_stopped_unit_is_not_started_and_is_noted_once(health):
    health.world['state'] = 'inactive'
    health.minutes(60)
    assert health.world['restarts'] == 0
    assert health.events() == ['unit-inactive']
    health.world['state'] = 'active'
    health.minutes(1)
    health.world['state'] = 'inactive'
    health.minutes(3)
    assert health.events() == ['unit-inactive', 'unit-inactive']


def test_a_unit_that_is_starting_or_stopping_is_waited_for(health):
    health.world['answers'] = False
    for state in ('activating', 'deactivating', 'reloading'):
        health.world['state'] = state
        health.minutes(10)
    assert health.world['restarts'] == 0
    assert health.events() == []


def test_the_restart_is_recorded_before_it_is_made_so_a_hang_is_not_repeated(health):
    health.world['answers'] = False
    health.world['restart_raises'] = subprocess.TimeoutExpired('systemctl', 240)
    health.minutes(5)
    assert health.events() == ['probe-failing', 'diagnostic-report', 'stuck', 'restart-failed']
    assert health.lines()[-1]['reason'] == 'TimeoutExpired'
    health.minutes(30)
    assert health.world['restarts'] == 1, 'one hung restart is not followed by one every minute'
    state = json.loads(pathlib.Path(health.STATE).read_text())
    assert len(state['restarts']) == 1


def test_a_release_holding_the_deploy_lock_is_never_overtaken(health):
    held = open(health.DEPLOY_LOCK, 'w')
    fcntl.flock(held, fcntl.LOCK_EX)
    health.world['answers'] = False
    health.minutes(20)
    assert health.world['restarts'] == 0
    assert 'stuck' not in health.events() and 'deploy-running' in health.events()
    fcntl.flock(held, fcntl.LOCK_UN)
    held.close()
    health.minutes(5)
    assert health.world['restarts'] == 1


def test_the_check_does_not_hold_the_lock_while_it_only_probes(health):
    health.minutes(3)
    probe = open(health.DEPLOY_LOCK, 'a+')
    fcntl.flock(probe, fcntl.LOCK_EX | fcntl.LOCK_NB)
    fcntl.flock(probe, fcntl.LOCK_UN)
    probe.close()


def test_without_the_probe_address_nothing_is_counted(health):
    health.world['answers'] = False
    health.world['address'] = False
    health.minutes(30)
    assert health.world['restarts'] == 0
    assert health.events() == ['address-missing']


def test_at_most_one_restart_an_hour_and_it_gives_up_after_two_that_did_not_help(health):
    health.world['answers'] = False
    health.minutes(5)
    assert health.world['restarts'] == 1
    health.minutes(10)
    assert health.world['restarts'] == 1
    assert 'restart-skipped' in health.events()
    health.minutes(60)
    assert health.world['restarts'] == 2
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
    assert health.lines()[-1]['afterRestart'] is True


def test_a_failed_restart_command_is_recorded(health, monkeypatch):
    monkeypatch.setattr(health, 'restart_unit', lambda: False)
    health.world['answers'] = False
    health.minutes(5)
    assert health.events()[-1] == 'restart-failed'


# The inflight file belongs to the Muse user, whose Bots can link it anywhere: only ids reach the record.

def test_only_session_ids_leave_the_inflight_file():
    module = load_module()
    text = json.dumps({'turns': {'abc123': {'secret': 'sk-live-xyz'}, 'bad id with spaces': 1, 'x' * 90: 2}, 'queued': {'q1': 'token'}, 'apiKey': 'sk-live-abc'})
    summary = module.summarize_inflight(text)
    assert summary == {'turns': {'count': 1, 'ids': ['abc123']}, 'queued': {'count': 1, 'ids': ['q1']}}
    assert 'sk-live' not in json.dumps(summary)


def test_anything_that_is_not_the_inflight_table_is_unreadable_and_carries_nothing():
    module = load_module()
    for text in ('', 'not json', '[1,2]', '"sk-live-abc"', '-----BEGIN PRIVATE KEY-----'):
        assert module.summarize_inflight(text) == {'unreadable': True}
    assert module.summarize_inflight('{"turns":[1],"queued":"x"}') == {'turns': {'count': 0, 'ids': []}, 'queued': {'count': 0, 'ids': []}}
    many = module.summarize_inflight(json.dumps({'turns': {f's{i}': 1 for i in range(500)}}))
    assert many['turns']['count'] == 500 and len(many['turns']['ids']) == module.INFLIGHT_IDS


def test_the_inflight_file_is_read_as_the_muse_user_and_a_failure_records_nothing(monkeypatch):
    module = load_module()
    seen = []

    def run(command, **kwargs):
        seen.append(command)
        return subprocess.CompletedProcess(command, 0, stdout='{"turns":{"s1":1},"queued":{}}', stderr='')

    monkeypatch.setattr(module.subprocess, 'run', run)
    assert module.read_inflight()['turns'] == {'count': 1, 'ids': ['s1']}
    assert seen[0][:4] == ['runuser', '-u', module.RUN_AS, '--']
    monkeypatch.setattr(module.subprocess, 'run', lambda command, **kwargs: subprocess.CompletedProcess(command, 1, stdout='secret', stderr=''))
    assert module.read_inflight() == {'unreadable': True}

    def hang(command, **kwargs):
        raise subprocess.TimeoutExpired(command, 20)

    monkeypatch.setattr(module.subprocess, 'run', hang)
    assert module.read_inflight() == {'unreadable': True}


# The probe: any HTTP answer counts, a redirect is not followed, nothing listening does not count.

class _Handler(http.server.BaseHTTPRequestHandler):
    def do_GET(self):  # noqa: N802
        if self.path == '/redirect':
            self.send_response(302)
            self.send_header('Location', 'http://127.0.0.1:9/elsewhere')
        else:
            self.send_response(401)
        self.end_headers()

    def log_message(self, *args):
        pass


@pytest.fixture()
def server():
    httpd = http.server.HTTPServer(('127.0.0.1', 0), _Handler)
    thread = threading.Thread(target=httpd.serve_forever, daemon=True)
    thread.start()
    yield httpd.server_address[1]
    httpd.shutdown()
    httpd.server_close()


def test_the_probe_counts_any_status_and_does_not_follow_a_redirect(server, monkeypatch):
    module = load_module()
    monkeypatch.setattr(module, 'URL', f'http://127.0.0.1:{server}/')
    assert module.probe() == (True, 'http 401')
    monkeypatch.setattr(module, 'URL', f'http://127.0.0.1:{server}/redirect')
    assert module.probe() == (True, 'http 302')
    assert module.address_present() is True


def test_nothing_listening_is_no_answer_and_a_missing_address_is_noticed(monkeypatch):
    module = load_module()
    monkeypatch.setattr(module, 'URL', 'http://127.0.0.1:9/')
    monkeypatch.setattr(module, 'PROBE_TIMEOUT_S', 1)
    answered, reason = module.probe()
    assert answered is False and reason
    monkeypatch.setattr(module, 'URL', 'http://192.0.2.77:19490/')
    assert module.address_present() is False


def test_the_second_silent_minute_asks_the_muse_for_a_report_once_and_the_restart_still_waits_for_five(health):
    health.world['answers'] = False
    health.minutes(5)
    assert health.world['signalled'] == [100]
    assert health.events() == ['probe-failing', 'diagnostic-report', 'stuck', 'restarted']
    report = health.lines()[1]
    assert report['sent'] is True and report['reason'] == 'sent' and report['pid'] == 100


def test_one_silent_minute_asks_for_nothing(health):
    health.world['answers'] = False
    health.minutes(1)
    health.world['answers'] = True
    health.minutes(1)
    assert health.world['signalled'] == []
    assert 'diagnostic-report' not in health.events()


@pytest.mark.parametrize('missing', ['--report-on-signal', '--report-exclude-env'])
def test_no_signal_unless_the_command_line_makes_it_safe(health, missing):
    health.world['cmdline'] = [arg for arg in SAFE_CMDLINE if arg.split('=', 1)[0] != missing]
    health.world['answers'] = False
    health.minutes(5)
    assert health.world['signalled'] == []
    assert health.lines()[1]['sent'] is False and health.lines()[1]['reason'] == 'signal-reports-off'
    assert health.world['restarts'] == 1


def test_another_report_signal_or_a_gone_process_is_recorded_not_signalled(health):
    health.world['cmdline'] = [arg if not arg.startswith('--report-signal=') else '--report-signal=SIGUSR1' for arg in SAFE_CMDLINE]
    health.world['answers'] = False
    health.minutes(2)
    assert health.lines()[1]['reason'] == 'other-report-signal'
    health.world['answers'] = True
    health.minutes(1)
    health.world['cmdline'] = None
    health.world['answers'] = False
    health.minutes(2)
    assert [line['reason'] for line in health.lines() if line['event'] == 'diagnostic-report'] == ['other-report-signal', 'no-process']
    assert health.world['signalled'] == []


def test_a_failed_signal_is_recorded(health):
    health.world['kill_raises'] = ProcessLookupError()
    health.world['answers'] = False
    health.minutes(2)
    assert health.lines()[1]['sent'] is False and health.lines()[1]['reason'] == 'ProcessLookupError'


def test_the_report_directory_stays_private_and_keeps_the_newest_five(health):
    reports = pathlib.Path(health.REPORT_DIR)
    reports.mkdir(mode=0o755)
    reports.chmod(0o755)
    for index in range(8):
        path = reports / f'report.2026120{index}.1.json'
        path.write_text('{}')
        os.utime(path, (1000 + index, 1000 + index))
    (reports / 'notes.txt').write_text('kept')
    health.minutes(1)
    kept = sorted(path.name for path in reports.iterdir())
    assert kept == ['notes.txt'] + [f'report.2026120{index}.1.json' for index in range(3, 8)]
    assert reports.stat().st_mode & 0o777 == 0o700


@pytest.mark.skipif(not pathlib.Path('/proc/self/cmdline').exists(), reason='the server reads /proc; this machine has none')
def test_the_real_report_check_reads_the_command_line(tmp_path):
    module = load_module()
    assert module.request_report(0) == (False, 'no-process')
    me = os.getpid()
    args = module.process_args(me)
    assert args is not None and len(args) >= 1
    # The test runner is not started with --report-on-signal, so it is never signalled.
    assert module.request_report(me) == (False, 'signal-reports-off')
