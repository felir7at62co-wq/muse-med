"""Install outbound restrictions inside a verified, disposable Docker network namespace."""

import ipaddress
import os
import subprocess
import sys


def apply(host_namespace, address, port):
    if not os.path.isfile('/.dockerenv') or os.stat('/proc/self/ns/net').st_ino == int(host_namespace):
        raise ValueError('isolated network required')
    address = str(ipaddress.IPv4Address(address))
    port = int(port)
    if not 1 <= port <= 65535:
        raise ValueError('invalid port')
    commands = [
        ['iptables', '-P', 'OUTPUT', 'DROP'],
        ['iptables', '-P', 'INPUT', 'DROP'],
        ['iptables', '-P', 'FORWARD', 'DROP'],
        ['ip6tables', '-P', 'OUTPUT', 'DROP'],
        ['ip6tables', '-P', 'INPUT', 'DROP'],
        ['ip6tables', '-P', 'FORWARD', 'DROP'],
        ['iptables', '-A', 'OUTPUT', '-o', 'lo', '-d', '127.0.0.1/32', '-j', 'ACCEPT'],
        ['iptables', '-A', 'INPUT', '-i', 'lo', '-s', '127.0.0.1/32', '-j', 'ACCEPT'],
        ['iptables', '-A', 'INPUT', '-m', 'conntrack', '--ctstate', 'ESTABLISHED,RELATED', '-j', 'ACCEPT'],
        ['iptables', '-A', 'OUTPUT', '-o', 'tun0', '-j', 'ACCEPT'],
        ['iptables', '-A', 'OUTPUT', '-o', 'eth0', '-p', 'tcp', '-d', address, '--dport', str(port),
         '-m', 'owner', '--uid-owner', '0', '-j', 'ACCEPT'],
    ]
    for command in commands:
        subprocess.run(command, check=True, stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, timeout=5)


if __name__ == '__main__':
    try:
        if len(sys.argv) != 4:
            raise ValueError('invalid arguments')
        apply(*sys.argv[1:])
        print('ready')
    except (OSError, ValueError, subprocess.SubprocessError):
        print('network guard failed', file=sys.stderr)
        raise SystemExit(1) from None
