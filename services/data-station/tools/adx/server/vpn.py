"""Keep the OpenVPN process in the disposable collector container."""

import ipaddress
import json
import os
import re
import signal
import subprocess
import sys
from pathlib import Path

INPUT_LIMIT = 131_072
NAME = re.compile(r'[A-Za-z0-9_.-]{1,100}')
PRIVATE = Path('/run/adx-private')


def dns_address(value):
    """VPN resolvers may be private unicast addresses, never local listeners."""
    ip = ipaddress.IPv4Address(value)
    if (ip.is_loopback or ip.is_multicast or ip.is_unspecified or ip.is_link_local
            or ip.is_reserved or int(ip) >> 24 == 0):
        raise ValueError('invalid DNS')
    return str(ip)


def pushed_dns(line):
    """Read IPv4 DNS options from OpenVPN's control message without forwarding its text."""
    match = re.search(r"PUSH: Received control message: 'PUSH_REPLY(?:,(.*))?'$", line.rstrip())
    if not match:
        return None
    addresses = []
    for value in (match[1] or '').split(','):
        fields = value.split()
        if fields[:2] == ['dhcp-option', 'DNS']:
            if len(fields) != 3:
                raise ValueError('invalid DNS option')
            addresses.append(dns_address(fields[2]))
    return addresses


def private_file(path, text):
    fd = os.open(path, os.O_WRONLY | os.O_CREAT | os.O_EXCL | getattr(os, 'O_NOFOLLOW', 0), 0o600)
    with os.fdopen(fd, 'w', encoding='utf-8') as output:
        output.write(text)


def main(auto_dns=False):
    raw = sys.stdin.read(INPUT_LIMIT + 1)
    if len(raw) > INPUT_LIMIT:
        raise ValueError('invalid input')
    data = json.loads(raw)
    if not isinstance(data, dict) or set(data) != {'username', 'password', 'config', 'files'}:
        raise ValueError('invalid input')
    for key in ('username', 'password'):
        if not isinstance(data[key], str) or not 1 <= len(data[key]) <= 512 or any(c in data[key] for c in '\x00\r\n'):
            raise ValueError('invalid input')
    files = data['files']
    if (not isinstance(data['config'], str) or not 1 <= len(data['config']) <= 32_768 or '\x00' in data['config']
            or not isinstance(files, dict) or len(files) != 3
            or any(not isinstance(name, str) or not NAME.fullmatch(name) or name == 'client.ovpn' or not isinstance(text, str)
                   or not 1 <= len(text) <= 16_384 or '\x00' in text for name, text in files.items())):
        raise ValueError('invalid input')
    home = PRIVATE / 'vpn'
    home.mkdir(mode=0o700)
    auth = PRIVATE / 'auth'
    process = None
    try:
        for name, text in files.items():
            private_file(home / name, text)
        private_file(home / 'client.ovpn', data['config'])
        private_file(auth, data['username'] + '\n' + data['password'] + '\n')
        process = subprocess.Popen(['openvpn', '--config', 'client.ovpn', '--auth-user-pass', str(auth),
                                    '--data-ciphers', 'AES-256-GCM:AES-128-GCM:AES-256-CBC',
                                    '--auth-nocache', '--connect-retry-max', '1',
                                    *(['--verb', '3'] if auto_dns else [])], cwd=home, stdin=subprocess.DEVNULL,
                                   stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True, errors='replace')
        def stop(_number, _frame):
            if process.poll() is None:
                process.terminate()
        signal.signal(signal.SIGTERM, stop)
        ready = False
        resolvers = []
        received_options = False
        assert process.stdout is not None
        for line in process.stdout:
            if 'AUTH_FAILED' in line:
                print('auth-failed', flush=True)
                return 1
            if auto_dns:
                pushed = pushed_dns(line)
                if pushed is not None:
                    if ready or len(resolvers) + len(pushed) > 8:
                        return 1
                    received_options = True
                    resolvers.extend(pushed)
            if 'Initialization Sequence Completed' in line and not ready:
                if auto_dns:
                    if not received_options:
                        print('failed', flush=True)
                        return 1
                    private_file(PRIVATE / 'dns.json', json.dumps(list(dict.fromkeys(resolvers))))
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
        if sys.argv[1:] not in ([], ['--auto-dns']):
            raise ValueError('invalid arguments')
        raise SystemExit(main(auto_dns=bool(sys.argv[1:])))
    except (OSError, ValueError, TypeError, subprocess.SubprocessError):
        print('failed', flush=True)
        raise SystemExit(1) from None
