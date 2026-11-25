#!/usr/bin/env python3
"""Minute check of the central cloud Muse (`muse-cloud.service`): pull it up when it has stopped answering.

Run by `muse-cloud-health.timer` once a minute as root. It never reads secrets, sends nothing, and writes only two files:

  /var/log/muse-cloud-health/alerts.jsonl   one JSON object per line, for the patrol to read and report
  /var/lib/muse-cloud-health/state.json     what the check remembers between runs

"Stuck" means the web entrance gave no HTTP answer (any status, even 401) for FAILS_TO_RESTART runs in a row, or the unit
is not active. A busy Muse that still answers is never stuck. A restart needs the deploy lock free, at most one per hour,
and after two restarts that did not help in a row the check only records and stops pulling. Sessions in flight are copied
into the alert before a restart, so the patrol knows what was cut off.
"""
from __future__ import annotations

import fcntl
import json
import os
import subprocess
import sys
import time
import urllib.error
import urllib.request

UNIT = os.environ.get('MUSE_HEALTH_UNIT', 'muse-cloud.service')
URL = os.environ.get('MUSE_HEALTH_URL', 'http://100.123.97.104:19490/')
ALERTS = os.environ.get('MUSE_HEALTH_ALERTS', '/var/log/muse-cloud-health/alerts.jsonl')
STATE = os.environ.get('MUSE_HEALTH_STATE', '/var/lib/muse-cloud-health/state.json')
DEPLOY_LOCK = os.environ.get('MUSE_HEALTH_DEPLOY_LOCK', '/run/lock/muse-cloud-deploy.lock')
INFLIGHT = os.environ.get('MUSE_HEALTH_INFLIGHT', '/var/lib/muse-cloud/home/bot/inflight.json')
FAILS_TO_RESTART = int(os.environ.get('MUSE_HEALTH_FAILS', '5'))
PROBE_TIMEOUT_S = float(os.environ.get('MUSE_HEALTH_TIMEOUT', '5'))
MIN_RESTART_GAP_S = int(os.environ.get('MUSE_HEALTH_GAP', '3600'))
FAILED_RESTARTS_BEFORE_GIVING_UP = 2
# A restart that is followed by another stuck verdict within this time did not help.
HELP_WINDOW_S = 1800
INFLIGHT_KEEP = 4000


def now() -> float:
    return time.time()


def stamp(at: float) -> str:
    return time.strftime('%Y-%m-%dT%H:%M:%S%z', time.localtime(at))


def probe() -> tuple[bool, str]:
    """Whether the entrance answered with any HTTP status within the timeout, and a short reason."""
    request = urllib.request.Request(URL, method='GET')
    try:
        with urllib.request.urlopen(request, timeout=PROBE_TIMEOUT_S) as response:
            return True, f'http {response.status}'
    except urllib.error.HTTPError as error:
        return True, f'http {error.code}'
    except (urllib.error.URLError, TimeoutError, OSError) as error:
        return False, type(getattr(error, 'reason', error)).__name__


def unit_active() -> bool:
    return subprocess.run(['systemctl', 'is-active', '--quiet', UNIT], check=False).returncode == 0


def unit_pid() -> int:
    out = subprocess.run(['systemctl', 'show', UNIT, '-p', 'MainPID', '--value'], capture_output=True, text=True, check=False).stdout.strip()
    return int(out) if out.isdigit() else 0


def restart_unit() -> bool:
    return subprocess.run(['systemctl', 'restart', UNIT], check=False, timeout=180).returncode == 0


def read_inflight() -> str:
    try:
        with open(INFLIGHT, encoding='utf-8') as file:
            return file.read(INFLIGHT_KEEP)
    except OSError:
        return ''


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


def run() -> int:
    state = load()
    state.setdefault('fails', 0)
    state.setdefault('restarts', [])
    state.setdefault('failedRestarts', 0)
    state.setdefault('gaveUp', False)
    at = now()
    lock = None
    try:
        lock = open(DEPLOY_LOCK, 'a+', encoding='utf-8')
        fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
    except OSError:
        # A release, rollback or other deploy step holds the lock: the service may be down on purpose.
        if state['fails']:
            alert('deploy-running', note='the deploy lock is held; the failure count was reset')
        state['fails'] = 0
        save(state)
        return 0
    try:
        answered, reason = probe()
        active = unit_active()
        if answered and active:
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
            alert('probe-failing', reason=reason if not answered else 'unit not active', unitActive=active)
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
        alert('stuck', failedRuns=state['fails'], oldPid=unit_pid(), inflight=read_inflight())
        ok = restart_unit()
        state['restarts'] = [*state['restarts'][-9:], at]
        state['fails'] = 0
        state['recovering'] = ok
        alert('restarted' if ok else 'restart-failed', newPid=unit_pid())
        save(state)
        return 0 if ok else 1
    finally:
        lock.close()


if __name__ == '__main__':
    sys.exit(run())
