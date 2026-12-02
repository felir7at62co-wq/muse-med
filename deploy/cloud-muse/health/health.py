#!/usr/bin/env python3
"""Minute check of the central cloud Muse (`muse-cloud.service`): pull it up when it runs but has stopped answering.

Run by `muse-cloud-health.timer` once a minute as root. It reads no secret, sends nothing, and writes only two files:

  /var/log/muse-cloud-health/alerts.jsonl   one JSON object per line, for the patrol to read and report
  /var/lib/muse-cloud-health/state.json     what the check remembers between runs

"Stuck" is a unit that is `active` but gave no HTTP answer (any status, even 401, counts as an answer) for
FAILS_TO_RESTART runs in a row, or a unit that is `failed`. A busy Muse that still answers is never stuck. A unit that
is `inactive` was stopped by someone (a release between its stop and its start, an operator) and is left alone, and a
unit that is starting or stopping is waited for. A restart takes the deploy lock without waiting, so a release that
holds it is never overtaken; it happens at most once an hour, and after two restarts that did not help in a row the
check only records. The restart is written to the state before it is made, so a restart that hangs is not made again
next minute. Sessions in flight are copied into the alert as ids only, read as the Muse user.

On the REPORT_AT-th failed run in a row (2 by default, once per incident) the check asks the stuck Muse for Node's
diagnostic report (`kill -USR2`): its JavaScript stack, libuv handles (is the listener still there?), heap and CPU.
It sends the signal only when the process was started with both `--report-on-signal` and `--report-exclude-env`:
without the first, SIGUSR2 would end the process; without the second, the report would copy the environment, keys
included, to disk. The report directory is kept at mode 0700 and to the newest REPORT_KEEP reports.
"""
from __future__ import annotations

import fcntl
import json
import os
import re
import signal
import socket
import subprocess
import sys
import time
import urllib.error
import urllib.parse
import urllib.request

UNIT = os.environ.get('MUSE_HEALTH_UNIT', 'muse-cloud.service')
URL = os.environ.get('MUSE_HEALTH_URL', 'http://100.123.97.104:19490/')
ALERTS = os.environ.get('MUSE_HEALTH_ALERTS', '/var/log/muse-cloud-health/alerts.jsonl')
STATE = os.environ.get('MUSE_HEALTH_STATE', '/var/lib/muse-cloud-health/state.json')
DEPLOY_LOCK = os.environ.get('MUSE_HEALTH_DEPLOY_LOCK', '/run/lock/muse-cloud-deploy.lock')
INFLIGHT = os.environ.get('MUSE_HEALTH_INFLIGHT', '/var/lib/muse-cloud/home/bot/inflight.json')
RUN_AS = os.environ.get('MUSE_HEALTH_RUN_AS', 'muse-cloud')
FAILS_TO_RESTART = int(os.environ.get('MUSE_HEALTH_FAILS', '5'))
PROBE_TIMEOUT_S = float(os.environ.get('MUSE_HEALTH_TIMEOUT', '5'))
MIN_RESTART_GAP_S = int(os.environ.get('MUSE_HEALTH_GAP', '3600'))
RESTART_TIMEOUT_S = int(os.environ.get('MUSE_HEALTH_RESTART_TIMEOUT', '240'))
FAILED_RESTARTS_BEFORE_GIVING_UP = 2
REPORT_AT = int(os.environ.get('MUSE_HEALTH_REPORT_AT', '2'))
REPORT_DIR = os.environ.get('MUSE_HEALTH_REPORT_DIR', '/var/log/muse-cloud/node-reports')
REPORT_KEEP = int(os.environ.get('MUSE_HEALTH_REPORT_KEEP', '5'))
REPORT_FILE = re.compile(r'^report\..+\.json$')
# Both must be on the command line before a SIGUSR2 is sent; see the module note.
REPORT_FLAGS = ('--report-on-signal', '--report-exclude-env')
# A restart that is followed by another stuck verdict within this time did not help.
HELP_WINDOW_S = 1800
INFLIGHT_READ = 200_000
INFLIGHT_IDS = 60
SESSION_ID = re.compile(r'^[A-Za-z0-9_.:-]{1,80}$')


def now() -> float:
    return time.time()


def stamp(at: float) -> str:
    return time.strftime('%Y-%m-%dT%H:%M:%S%z', time.localtime(at))


class _NoRedirect(urllib.request.HTTPRedirectHandler):
    """A redirect is an answer; it is not followed to wherever it points."""

    def redirect_request(self, *args, **kwargs):  # noqa: D102
        return None


def address_present() -> bool:
    """Whether this machine has the address the probe goes to; without it (the tailnet is down) nothing is counted."""
    host = urllib.parse.urlsplit(URL).hostname or ''
    probe_socket = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
    try:
        probe_socket.bind((host, 0))
        return True
    except OSError:
        return False
    finally:
        probe_socket.close()


def probe() -> tuple[bool, str]:
    """Whether the entrance answered with any HTTP status within the timeout, and a short reason."""
    opener = urllib.request.build_opener(_NoRedirect)
    try:
        with opener.open(urllib.request.Request(URL, method='GET'), timeout=PROBE_TIMEOUT_S) as response:
            return True, f'http {response.status}'
    except urllib.error.HTTPError as error:
        return True, f'http {error.code}'
    except (urllib.error.URLError, TimeoutError, OSError) as error:
        return False, type(getattr(error, 'reason', error)).__name__


def unit_state() -> str:
    """The unit's ActiveState: active, inactive, failed, activating, deactivating or reloading."""
    out = subprocess.run(['systemctl', 'show', UNIT, '-p', 'ActiveState', '--value'], capture_output=True, text=True, check=False)
    return out.stdout.strip() or 'unknown'


def unit_pid() -> int:
    out = subprocess.run(['systemctl', 'show', UNIT, '-p', 'MainPID', '--value'], capture_output=True, text=True, check=False).stdout.strip()
    return int(out) if out.isdigit() else 0


def restart_unit() -> bool:
    return subprocess.run(['systemctl', 'restart', UNIT], check=False, timeout=RESTART_TIMEOUT_S).returncode == 0


def process_args(pid: int) -> list[str] | None:
    """The command line of a process, or None when it is gone or unreadable."""
    try:
        with open(f'/proc/{pid}/cmdline', 'rb') as file:
            raw = file.read()
    except OSError:
        return None
    return [arg.decode('utf-8', 'replace') for arg in raw.split(b'\0') if arg]


def signal_process(pid: int) -> None:
    os.kill(pid, signal.SIGUSR2)


def request_report(pid: int) -> tuple[bool, str]:
    """Ask the process for a diagnostic report when its command line makes that safe; whether it was asked, and why."""
    if pid <= 1:
        return False, 'no-process'
    args = process_args(pid)
    if args is None:
        return False, 'no-process'
    names = {arg.split('=', 1)[0] for arg in args}
    if not all(flag in names for flag in REPORT_FLAGS):
        return False, 'signal-reports-off'
    signals = [arg.split('=', 1)[1] for arg in args if arg.startswith('--report-signal=')]
    if signals and signals[-1] != 'SIGUSR2':
        return False, 'other-report-signal'
    try:
        signal_process(pid)
    except OSError as error:
        return False, type(error).__name__
    return True, 'sent'


def prune_reports() -> int:
    """Keep the report directory private and to the newest REPORT_KEEP reports; how many were removed."""
    try:
        entries = [entry for entry in os.scandir(REPORT_DIR) if entry.is_file() and REPORT_FILE.match(entry.name)]
        if os.stat(REPORT_DIR).st_mode & 0o077:
            os.chmod(REPORT_DIR, 0o700)
    except OSError:
        return 0
    entries.sort(key=lambda entry: entry.stat().st_mtime, reverse=True)
    removed = 0
    for entry in entries[REPORT_KEEP:]:
        try:
            os.unlink(entry.path)
            removed += 1
        except OSError:
            pass
    return removed


def summarize_inflight(text: str) -> dict:
    """Only the session ids of the in-flight table: nothing else of the file reaches the record."""
    try:
        value = json.loads(text)
    except ValueError:
        return {'unreadable': True}
    if not isinstance(value, dict):
        return {'unreadable': True}
    summary: dict = {}
    for name in ('turns', 'queued'):
        table = value.get(name)
        ids = sorted(key for key in table if isinstance(key, str) and SESSION_ID.match(key)) if isinstance(table, dict) else []
        summary[name] = {'count': len(ids), 'ids': ids[:INFLIGHT_IDS]}
    return summary


def read_inflight() -> dict:
    """The in-flight summary, read as the Muse user: the Bots run as that user and can link the file anywhere."""
    try:
        out = subprocess.run(['runuser', '-u', RUN_AS, '--', 'head', '-c', str(INFLIGHT_READ), INFLIGHT],
                             capture_output=True, text=True, check=False, timeout=20)
    except (subprocess.TimeoutExpired, OSError):
        return {'unreadable': True}
    return summarize_inflight(out.stdout) if out.returncode == 0 else {'unreadable': True}


def load() -> dict:
    try:
        with open(STATE, encoding='utf-8') as file:
            value = json.load(file)
            return value if isinstance(value, dict) else {}
    except (OSError, ValueError):
        return {}


def save(state: dict) -> None:
    os.makedirs(os.path.dirname(STATE), mode=0o700, exist_ok=True)
    temporary = STATE + '.tmp'
    with open(temporary, 'w', encoding='utf-8') as file:
        json.dump(state, file, ensure_ascii=False)
    os.replace(temporary, STATE)


def alert(event: str, **details: object) -> None:
    os.makedirs(os.path.dirname(ALERTS), mode=0o750, exist_ok=True)
    with open(ALERTS, 'a', encoding='utf-8') as file:
        file.write(json.dumps({'at': stamp(now()), 'event': event, **details}, ensure_ascii=False) + '\n')


def take_deploy_lock():
    """The deploy lock without waiting, or None when a release holds it (or the lock file cannot be opened)."""
    try:
        lock = open(DEPLOY_LOCK, 'a+', encoding='utf-8')
    except OSError:
        return None
    try:
        fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
    except OSError:
        lock.close()
        return None
    return lock


def run() -> int:
    prune_reports()
    state = load()
    state.setdefault('fails', 0)
    state.setdefault('restarts', [])
    state.setdefault('failedRestarts', 0)
    state.setdefault('gaveUp', False)
    at = now()
    status = unit_state()
    if status == 'inactive':
        # Stopped by someone: a release between its stop and its start, or an operator. Not ours to start.
        state['fails'] = 0
        if not state.get('stoppedNoted'):
            state['stoppedNoted'] = True
            alert('unit-inactive', note='the unit is stopped; it is left alone')
        save(state)
        return 0
    state['stoppedNoted'] = False
    if status not in ('active', 'failed'):
        save(state)
        return 0
    if status == 'active':
        if not address_present():
            if not state.get('addressNoted'):
                state['addressNoted'] = True
                alert('address-missing', note='this machine does not have the probe address (tailnet down?); nothing is counted')
            state['fails'] = 0
            save(state)
            return 0
        state['addressNoted'] = False
        answered, reason = probe()
    else:
        answered, reason = False, 'unit failed'
    if answered:
        if state['fails'] >= 1 or state.get('recovering'):
            alert('recovered', afterFailedRuns=state['fails'], afterRestart=bool(state.get('recovering')), pid=unit_pid())
        state['fails'] = 0
        state['recovering'] = False
        last = state['restarts'][-1] if state['restarts'] else 0
        if last and at - last >= HELP_WINDOW_S:
            state['failedRestarts'] = 0
            state['gaveUp'] = False
        state['lastOk'] = stamp(at)
        save(state)
        return 0
    state['fails'] += 1
    if state['fails'] == 1:
        alert('probe-failing', reason=reason, unitState=status)
    if state['fails'] == REPORT_AT and REPORT_AT < FAILS_TO_RESTART and status == 'active':
        pid = unit_pid()
        sent, why = request_report(pid)
        alert('diagnostic-report', pid=pid, sent=sent, reason=why, directory=REPORT_DIR)
    if state['fails'] < FAILS_TO_RESTART:
        save(state)
        return 0
    # Stuck: FAILS_TO_RESTART runs in a row without an answer.
    last = state['restarts'][-1] if state['restarts'] else 0
    if last and at - last < HELP_WINDOW_S and state['fails'] == FAILS_TO_RESTART:
        state['failedRestarts'] += 1
    if state['failedRestarts'] >= FAILED_RESTARTS_BEFORE_GIVING_UP:
        if not state['gaveUp']:
            state['gaveUp'] = True
            alert('gave-up', failedRestarts=state['failedRestarts'], note='restarts did not help; only recording from now on')
        save(state)
        return 1
    if last and at - last < MIN_RESTART_GAP_S:
        if state['fails'] == FAILS_TO_RESTART:
            alert('restart-skipped', note='the last restart was less than an hour ago', lastRestart=stamp(last))
        save(state)
        return 1
    lock = take_deploy_lock()
    if lock is None:
        alert('deploy-running', note='the deploy lock is held or unavailable; no restart, the failure count was reset')
        state['fails'] = 0
        save(state)
        return 0
    try:
        alert('stuck', failedRuns=state['fails'], oldPid=unit_pid(), inflight=read_inflight())
        # Written before the restart is made: a restart that hangs or crashes this run is not made again next minute.
        state['restarts'] = [*state['restarts'][-9:], at]
        state['fails'] = 0
        state['recovering'] = False
        save(state)
        try:
            ok = restart_unit()
            detail = 'restart command failed'
        except (subprocess.TimeoutExpired, OSError) as error:
            ok, detail = False, type(error).__name__
        if ok:
            state['recovering'] = True
            alert('restarted', newPid=unit_pid())
        else:
            alert('restart-failed', reason=detail)
        save(state)
        return 0 if ok else 1
    finally:
        lock.close()


if __name__ == '__main__':
    sys.exit(run())
