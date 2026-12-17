"""Install outbound restrictions inside a verified, disposable Docker network namespace."""

import ipaddress
import os
import re
import subprocess
import sys

TUNNEL = 'tun0'
UPLINK = 'eth0'


def route_device(route):
    """Accept a single unicast route on a known container interface."""
    devices = re.findall(r'(?:^|\s)dev\s+(\S+)', route)
    if devices not in ([TUNNEL], [UPLINK]) or re.search(
            r'(?:^|\s)(?:local|broadcast|blackhole|unreachable|prohibit|throw|multicast)(?:\s|$)', route):
        raise ValueError('invalid route')
    return devices[0]


def split_default(routes):
    """Require an uplink default and exclude OpenVPN's two half-defaults."""
    rows = [line.split() for line in routes.splitlines() if line.strip()]
    defaults = [row for row in rows if row[0] in ('default', '0.0.0.0/0')]
    halves = {'0.0.0.0/1', '128.0.0.0/1'}
    return (len(defaults) == 1 and route_device(' '.join(defaults[0])) == UPLINK
            and not any(row[0] in halves for row in rows))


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
        ['iptables', '-A', 'OUTPUT', '-o', TUNNEL, '-j', 'ACCEPT'],
        ['iptables', '-A', 'OUTPUT', '-o', UPLINK, '-p', 'tcp', '-d', address, '--dport', str(port),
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
