"""Read-only fingerprint of the host's network and a few services, to compare before and after a manual collector run.

`python3 host_check.py --unit muse-minimal-accounts.service ... > before.txt`, run the collector once, run it again into `after.txt`,
then `diff before.txt after.txt`: no difference means the run left the host's routes, DNS, firewall rules, listeners and units as they were.
"""

import argparse
import hashlib
import subprocess
import sys


def run(*command):
    try:
        done = subprocess.run(command, stdin=subprocess.DEVNULL, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, text=True, timeout=20)
    except (OSError, subprocess.SubprocessError):
        return 'unavailable'
    return done.stdout


def digest(text):
    return hashlib.sha256(text.encode('utf-8')).hexdigest()[:16]


def listeners():
    """Local address and port of every listening TCP socket, sorted; process ids and counters are left out."""
    rows = sorted(line.split()[3] for line in run('ss', '-ltnH').splitlines() if len(line.split()) >= 4)
    return '\n'.join(rows)


def report(units):
    lines = [f"route {digest(run('ip', '-4', 'route', 'show'))}", f"route6 {digest(run('ip', '-6', 'route', 'show'))}",
             f"resolv {digest(open('/etc/resolv.conf', encoding='utf-8', errors='replace').read() if _readable('/etc/resolv.conf') else 'unavailable')}",
             f"iptables {digest(run('iptables', '-S'))}", f"ip6tables {digest(run('ip6tables', '-S'))}",
             f"listeners {digest(listeners())}", f"interfaces {digest(chr(10).join(sorted(line.split()[0] for line in run('ip', '-br', 'link').splitlines() if line.split())))}"]
    for unit in units:
        lines.append(f"unit {unit} {run('systemctl', 'is-active', unit).strip() or 'unknown'}")
    return lines


def _readable(path):
    try:
        open(path, encoding='utf-8').close()
    except OSError:
        return False
    return True


def main(argv=None):
    parser = argparse.ArgumentParser(description='采集前后各跑一次，比较宿主机网络和服务有没有变化；只读。')
    parser.add_argument('--unit', action='append', default=[])
    args = parser.parse_args(argv)
    print('\n'.join(report(args.unit)))
    return 0


if __name__ == '__main__':
    sys.exit(main())
