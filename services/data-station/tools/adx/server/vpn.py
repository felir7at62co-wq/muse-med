"""Keep the OpenVPN process in the disposable collector container."""

import json
import os
import re
import signal
import subprocess
import sys
from pathlib import Path


def main():
    raw = sys.stdin.read(16_385)
    if len(raw) > 16_384:
        raise ValueError('invalid input')
    data = json.loads(raw)
    if not isinstance(data, dict) or set(data) != {'username', 'password', 'profile'}:
        raise ValueError('invalid input')
    for key in ('username', 'password'):
        if not isinstance(data[key], str) or not 1 <= len(data[key]) <= 512 or any(c in data[key] for c in '\x00\r\n'):
            raise ValueError('invalid input')
    if not isinstance(data['profile'], str) or not re.fullmatch(r'[A-Za-z0-9_.-]{1,100}', data['profile']):
        raise ValueError('invalid input')
    auth = Path('/run/adx-private/auth')
    fd = os.open(auth, os.O_WRONLY | os.O_CREAT | os.O_EXCL | getattr(os, 'O_NOFOLLOW', 0), 0o600)
    process = None
    try:
        with os.fdopen(fd, 'w', encoding='utf-8') as output:
            output.write(data['username'] + '\n' + data['password'] + '\n')
        process = subprocess.Popen(['openvpn', '--config', '/vpn/' + data['profile'], '--auth-user-pass', str(auth),
                                    '--data-ciphers', 'AES-256-GCM:AES-128-GCM:AES-256-CBC',
                                    '--auth-nocache', '--connect-retry-max', '1'], cwd='/vpn', stdin=subprocess.DEVNULL,
                                   stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True, errors='replace')
        def stop(_number, _frame):
            if process.poll() is None:
                process.terminate()
        signal.signal(signal.SIGTERM, stop)
        ready = False
        assert process.stdout is not None
        for line in process.stdout:
            if 'AUTH_FAILED' in line:
                print('auth-failed', flush=True)
                return 1
            if 'Initialization Sequence Completed' in line and not ready:
                ready = True
                auth.unlink(missing_ok=True)
                print('ready', flush=True)
        process.wait()
        if not ready:
            print('failed', flush=True)
        return 0 if ready and process.returncode == 0 else 1
    finally:
        if process and process.poll() is None:
            process.terminate()
            try:
                process.wait(timeout=5)
            except subprocess.TimeoutExpired:
                process.kill(); process.wait()
        auth.unlink(missing_ok=True)


if __name__ == '__main__':
    try:
        raise SystemExit(main())
    except (OSError, ValueError, TypeError, subprocess.SubprocessError):
        print('failed', flush=True)
        raise SystemExit(1) from None
