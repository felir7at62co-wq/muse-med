"""One server-side ADX read inside a disposable, VPN-only container."""

import argparse
import fcntl
import hashlib
import hmac
import ipaddress
import json
import os
import re
import select
import signal
import stat
import subprocess
import sys
import time
from pathlib import Path
from urllib.error import HTTPError, URLError
from urllib.parse import urlsplit
from urllib.request import HTTPRedirectHandler, ProxyHandler, Request, build_opener

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))
from collect import FAILURES, ensure_directory, parse_cookies, save, save_failure, save_run, saved_run, service_token, upload_result
from extract import CaptureError, extract
from firewall import TUNNEL, route_device, split_default
from profile import ProfileError, parse_profile
from status import write_status
from prepare_seccomp import OUTPUT_SHA256 as SECCOMP_SHA256
from vpn import dns_address

PAUSE_REASONS = {'login-expired', 'access-denied', 'risk-control', 'rate-limited', 'vpn-auth'}
ADX_HOST = 'adxray-app.dataeye.com'
ISOLATED_DNS = '127.0.0.1'


def docker(*arguments, timeout=20, input_text=None):
    try:
        result = subprocess.run(['docker', *map(str, arguments)], input=input_text,
                                stdin=subprocess.DEVNULL if input_text is None else None, stdout=subprocess.PIPE,
                                stderr=subprocess.DEVNULL, text=True, timeout=timeout, check=True)
    except (OSError, subprocess.SubprocessError):
        raise CaptureError('隔离容器操作失败', 'vpn-down') from None
    return result.stdout.strip()


def private_settings_file(path):
    path = Path(path)
    if not path.is_absolute() or path.resolve(strict=True) != path:
        raise CaptureError('安全配置路径无效')
    info = path.lstat()
    if (not stat.S_ISREG(info.st_mode) or info.st_uid != os.geteuid()
            or info.st_mode & 0o022 or info.st_size > 1024 * 1024):
        raise CaptureError('安全配置权限无效')
    if hashlib.sha256(path.read_bytes()).hexdigest() != SECCOMP_SHA256:
        raise CaptureError('沙箱配置摘要不匹配')
    return path


def station_credentials(station_url, token_file):
    parts = urlsplit(station_url)
    if (parts.scheme != 'http' or parts.hostname != '127.0.0.1' or not parts.port
            or parts.username or parts.password or parts.path not in ('', '/') or parts.query or parts.fragment):
        raise CaptureError('服务器采集端只接受数据站本机地址')
    request = Request(station_url.rstrip('/') + '/api/service/adx/credentials', headers={
        'X-Muse-Data-Service-Token': service_token(token_file)})
    class NoRedirect(HTTPRedirectHandler):
        def redirect_request(self, *_args, **_kwargs):
            return None
    try:
        with build_opener(ProxyHandler({}), NoRedirect).open(request, timeout=10) as response:
            data = json.loads(response.read(131_073))
        if not isinstance(data, dict) or set(data) != {'cookies', 'vpnUsername', 'vpnPassword', 'vpnProfile'}:
            raise ValueError()
        data['cookies'] = parse_cookies(json.dumps(data['cookies']))
        for name in ('vpnUsername', 'vpnPassword'):
            if not isinstance(data[name], str) or not 1 <= len(data[name]) <= 512 or any(c in data[name] for c in '\x00\r\n'):
                raise ValueError()
        profile = data['vpnProfile']
        if not isinstance(profile, dict) or set(profile) != {'config', 'ca', 'cert', 'key'} or any(not isinstance(v, str) for v in profile.values()):
            raise ValueError()
        return data
    except HTTPError as error:
        status = error.code
        error.close()
        raise CaptureError('数据站未提供采集凭证', 'login-expired' if status == 404 else 'network') from None
    except (URLError, ValueError, OSError):
        raise CaptureError('无法读取数据站采集凭证', 'network') from None


def credential_revision(credentials, token_file):
    """Compare updates without storing credentials or an unkeyed password hash."""
    payload = json.dumps(credentials, sort_keys=True, ensure_ascii=False, separators=(',', ':')).encode('utf-8')
    return hmac.new(service_token(token_file).encode('ascii'), payload, hashlib.sha256).hexdigest()


def verify_container(identifier):
    info = json.loads(docker('inspect', identifier))
    if not isinstance(info, list) or len(info) != 1:
        raise CaptureError('隔离容器状态无效')
    item = info[0]
    host = item.get('HostConfig', {})
    pid = item.get('State', {}).get('Pid')
    added = host.get('CapAdd') or []
    dropped = host.get('CapDrop') or []
    options = host.get('SecurityOpt') or []
    if (host.get('NetworkMode') != 'bridge' or host.get('Privileged') is not False
            or added not in (['NET_ADMIN'], ['CAP_NET_ADMIN']) or 'ALL' not in dropped
            or not any(option in ('no-new-privileges', 'no-new-privileges:true', 'no-new-privileges=true') for option in options)
            or not any(option.startswith('seccomp=') and option != 'seccomp=unconfined' for option in options)
            or host.get('ReadonlyRootfs') is not True
            or not isinstance(pid, int) or pid <= 0):
        raise CaptureError('隔离容器配置无效')
    host_net = os.stat('/proc/self/ns/net').st_ino
    if os.stat(f'/proc/{pid}/ns/net').st_ino == host_net:
        raise CaptureError('隔离网络不可用')
    return host_net


def device(identifier, address, *, browser=False):
    """Check routing in the disposable network namespace for the actual caller."""
    extra = ('uid', '10001') if browser else ()
    route = docker('exec', identifier, 'ip', '-4', 'route', 'get', address, *extra)
    try:
        return route_device(route)
    except ValueError:
        raise CaptureError('VPN 路由尚未准备好', 'vpn-down') from None


def require_tunnel(identifier, address, *, browser=False):
    if device(identifier, address, browser=browser) != TUNNEL:
        raise CaptureError('VPN 路由尚未准备好', 'vpn-down')


def check_resolver(identifier, dns):
    resolver = docker('exec', identifier, 'cat', '/etc/resolv.conf')
    entries = [line.split() for line in resolver.splitlines() if line.split()[:1] == ['nameserver']]
    if entries != [['nameserver', dns]]:
        raise CaptureError('VPN DNS 不符合隔离要求', 'vpn-down')


def check_tunnel(identifier, dns):
    require_tunnel(identifier, dns)
    check_resolver(identifier, dns)
    resolved = docker('exec', identifier, 'getent', 'ahostsv4', ADX_HOST)
    try:
        addresses = {str(ipaddress.IPv4Address(line.split()[0])) for line in resolved.splitlines() if line.split()}
    except ValueError:
        raise CaptureError('ADX 地址无法核实', 'vpn-down') from None
    if not addresses or len(addresses) > 32:
        raise CaptureError('ADX 地址无法核实', 'vpn-down')
    for address in addresses:
        require_tunnel(identifier, address)
    check_browser(identifier)


def check_browser(identifier):
    status = docker('exec', '--user', '10001:10001', identifier, 'sh', '-c',
                    "awk '/^(CapEff|NoNewPrivs|Seccomp):/ {print $1 $2}' /proc/self/status")
    if sorted(status.split()) != ['CapEff:0000000000000000', 'NoNewPrivs:1', 'Seccomp:2']:
        raise CaptureError('浏览器运行身份不安全')


def public_ipv4(value):
    """Restrict host answers and the optional public resolver to public IPv4."""
    if not isinstance(value, str):
        raise ValueError('invalid address')
    ip = ipaddress.IPv4Address(dns_address(value))
    if not ip.is_global:
        raise ValueError('invalid address')
    return str(ip)


def host_board_addresses():
    """One bounded lookup of the fixed ADX name. Never fetch data on the host."""
    try:
        result = subprocess.run(['getent', 'ahostsv4', ADX_HOST + '.'], check=True, timeout=8,
                                stdin=subprocess.DEVNULL, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL,
                                text=True)
        return [line.split()[0] for line in result.stdout.splitlines() if line.split()]
    except (OSError, ValueError, subprocess.SubprocessError):
        raise CaptureError('ADX 地址无法核实', 'vpn-down') from None


def auto_addresses(identifier, fallback):
    """Use a tunnel DNS first. Only a verified split route permits the fixed host lookup."""
    check_browser(identifier)
    check_resolver(identifier, ISOLATED_DNS)
    try:
        pushed = json.loads(docker('exec', identifier, 'cat', '/run/adx-private/dns.json'))
        if not isinstance(pushed, list) or len(pushed) > 8 or any(not isinstance(a, str) for a in pushed):
            raise ValueError()
        candidates = [dns_address(value) for value in pushed]
        if fallback:
            candidates.append(public_ipv4(fallback))
        dns = next((a for a in dict.fromkeys(candidates) if device(identifier, a, browser=True) == TUNNEL), None)
        if dns:
            raw = docker('exec', '-i', '--user', '10001:10001', identifier, 'node',
                         '/opt/adx/server/resolve.mjs', input_text=dns, timeout=10)
            records = json.loads(raw)
        else:
            routes = docker('exec', identifier, 'ip', '-4', 'route', 'show')
            if not split_default(routes):
                raise CaptureError('VPN 没有可用的隧道 DNS', 'vpn-down')
            records = host_board_addresses()
        if not isinstance(records, list) or not 1 <= len(records) <= 96:
            raise ValueError()
        addresses = tuple(dict.fromkeys(public_ipv4(a) for a in records))
        if len(addresses) > 32:
            raise ValueError()
    except ValueError:
        raise CaptureError('ADX 地址无法核实', 'vpn-down') from None
    for address in addresses:
        require_tunnel(identifier, address, browser=True)
    return dns, addresses


def recheck_auto(identifier, dns, addresses):
    """Recheck every pinned address without repeating a host lookup."""
    check_browser(identifier)
    check_resolver(identifier, ISOLATED_DNS)
    if dns:
        require_tunnel(identifier, dns, browser=True)
    for address in addresses:
        require_tunnel(identifier, address, browser=True)


def wait_for_vpn(process, timeout):
    deadline = time.monotonic() + timeout
    while time.monotonic() < deadline:
        remaining = deadline - time.monotonic()
        readable, _, _ = select.select([process.stdout], [], [], min(remaining, 1))
        if readable:
            return process.stdout.readline().strip()
        if process.poll() is not None:
            return 'failed'
    return 'failed'


def capture(args, address, port, credentials, revision, profile_files):
    """One disposable-container read. The profile text and the PEM files it names come from the credentials and never touch the host disk."""
    identifier = None
    vpn = None
    captured = None
    try:
        lifetime = args.vpn_timeout + args.browser_timeout + 60
        automatic = args.vpn_dns == 'auto'
        resolver = ISOLATED_DNS if automatic else args.vpn_dns
        identifier = docker('create', '--rm', '--init', '--network', 'bridge', '--dns', resolver, '--env', 'HOME=/tmp',
                            '--cap-drop=ALL', '--cap-add=NET_ADMIN', '--security-opt', 'no-new-privileges:true',
                            '--security-opt', 'seccomp=' + str(args.seccomp), '--device=/dev/net/tun', '--read-only',
                            '--memory', str(args.memory_mib) + 'm', '--cpus', str(args.cpus), '--pids-limit', str(args.pids_limit),
                            '--shm-size', '256m', '--log-driver', 'none',
                            '--tmpfs', '/tmp:rw,nosuid,nodev,mode=1777,size=512m',
                            '--tmpfs', '/run/adx-private:rw,nosuid,nodev,noexec,mode=0700,size=1m',
                            args.image, 'sleep', str(lifetime))
        if not re.fullmatch(r'[0-9a-f]{64}', identifier):
            raise CaptureError('隔离容器未创建')
        docker('start', identifier)
        namespace = verify_container(identifier)
        if docker('exec', identifier, 'python3', '/opt/adx/server/firewall.py', namespace, address, port) != 'ready':
            raise CaptureError('隔离网络不可用', 'vpn-down')
        vpn = subprocess.Popen(['docker', 'exec', '-i', identifier, 'python3', '/opt/adx/server/vpn.py',
                                *(['--auto-dns'] if automatic else [])],
                               stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, text=True)
        assert vpn.stdin is not None and vpn.stdout is not None
        vpn.stdin.write(json.dumps({'username': credentials['vpnUsername'], 'password': credentials['vpnPassword'],
                                    'config': credentials['vpnProfile']['config'], 'files': profile_files}))
        vpn.stdin.close()
        state = wait_for_vpn(vpn, args.vpn_timeout)
        if state != 'ready':
            raise CaptureError('VPN 未能连接', 'vpn-auth' if state == 'auth-failed' else 'vpn-down')
        browser_input = {'cookies': credentials['cookies'], 'browser': '/usr/bin/chromium',
                         'profile': '/tmp/adx-profile', 'sandbox': True}
        if automatic:
            dns, addresses = auto_addresses(identifier, args.public_dns)
            browser_input['adxIpv4'] = addresses[0]
        else:
            check_tunnel(identifier, args.vpn_dns)
        if vpn.poll() is not None:
            raise CaptureError('采集前 VPN 已断开', 'vpn-down')
        try:
            result = subprocess.run(['docker', 'exec', '-i', '--user', '10001:10001', identifier,
                                     'node', '/opt/adx/browser.mjs'], input=json.dumps(browser_input), stdout=subprocess.PIPE,
                                    stderr=subprocess.PIPE, text=True, timeout=args.browser_timeout)
        except subprocess.TimeoutExpired:
            raise CaptureError('ADX 榜单读取超时', 'network') from None
        if result.returncode != 0:
            try:
                reason = json.loads(result.stderr.strip()).get('reason', 'unknown')
            except (ValueError, AttributeError):
                reason = 'unknown'
            raise CaptureError('ADX 榜单读取失败', reason if isinstance(reason, str) and reason in FAILURES else 'unknown')
        if vpn.poll() is not None:
            raise CaptureError('采集期间 VPN 已断开', 'vpn-down')
        if automatic:
            recheck_auto(identifier, dns, addresses)
        else:
            check_tunnel(identifier, args.vpn_dns)
        try:
            captured = json.loads(result.stdout)
        except ValueError:
            raise CaptureError('浏览器没有返回完整结果', 'incomplete') from None
    except CaptureError as error:
        error.credential_revision = revision
        raise
    finally:
        if identifier:
            try:
                docker('rm', '-f', identifier)
            except (CaptureError, OSError, subprocess.SubprocessError):
                raise CaptureError('隔离容器未能清理') from None
        if vpn and vpn.poll() is None:
            vpn.terminate()
            try:
                vpn.wait(timeout=5)
            except subprocess.TimeoutExpired:
                vpn.kill(); vpn.wait()
    return extract(captured, 0)


def replay_pending(args):
    """Send every saved run the station has not acknowledged; returns the station's receipt by file name."""
    receipts = {}
    for path in sorted(args.output_dir.glob('run-*.json')):
        receipt = path.with_suffix('.sent')
        if receipt.exists():
            continue
        run = saved_run(path, args.output_dir)
        receipts[path.name] = upload_result(run, args.station_url, args.service_token_file)
        fd = os.open(receipt, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
        os.close(fd)
    return receipts


def pending_count(output_dir):
    """How many saved runs have not been acknowledged by the station."""
    return sum(1 for path in output_dir.glob('run-*.json') if not path.with_suffix('.sent').exists())


def record(output_dir, outcome, **fields):
    """Write the status file; a status that cannot be written must not hide the run's own result."""
    try:
        write_status(output_dir, outcome, pending=pending_count(output_dir), **fields)
    except OSError:
        pass


class PausedRun(CaptureError):
    """The collector is paused and the stored credentials are the ones that were refused: nothing is read and nothing is recorded as a failure."""


def main():
    def stop(_signal, _frame):
        raise CaptureError('采集已停止')
    signal.signal(signal.SIGTERM, stop)
    signal.signal(signal.SIGINT, stop)
    parser = argparse.ArgumentParser(description='服务器一次 ADX 采集；应由受控计时器调用。')
    parser.add_argument('--station-url', required=True)
    parser.add_argument('--service-token-file', required=True, type=Path)
    parser.add_argument('--vpn-dns', required=True, help='VPN DNS 的 IPv4 地址或 auto')
    parser.add_argument('--public-dns', default=os.environ.get('MUSE_ADX_PUBLIC_DNS', ''),
                        help='自动模式下可选的公共 DNS IPv4 地址，仅经隧道查询')
    parser.add_argument('--image', required=True)
    parser.add_argument('--seccomp', required=True, type=Path)
    parser.add_argument('--output-dir', required=True, type=Path)
    parser.add_argument('--vpn-timeout', type=int, default=90)
    parser.add_argument('--browser-timeout', type=int, default=120)
    parser.add_argument('--memory-mib', type=int, default=1536)
    parser.add_argument('--cpus', type=int, default=1)
    parser.add_argument('--pids-limit', type=int, default=256)
    parser.add_argument('--resume', action='store_true', help='管理员更新凭证后解除风险暂停')
    args = parser.parse_args()
    try:
        if args.vpn_dns != 'auto':
            args.vpn_dns = dns_address(args.vpn_dns)
        elif args.public_dns:
            args.public_dns = public_ipv4(args.public_dns)
        if (not re.fullmatch(r'sha256:[0-9a-f]{64}', args.image)
                or not 1 <= args.vpn_timeout <= 300 or not 1 <= args.browser_timeout <= 300
                or not 512 <= args.memory_mib <= 8192 or not 1 <= args.cpus <= 4 or not 64 <= args.pids_limit <= 1024):
            raise CaptureError('采集配置无效')
        private_settings_file(args.seccomp)
        ensure_directory(args.output_dir)
        lock = os.open(args.output_dir / 'worker.lock', os.O_WRONLY | os.O_CREAT | getattr(os, 'O_NOFOLLOW', 0), 0o600)
        with os.fdopen(lock, 'w') as held:
            try:
                fcntl.flock(held, fcntl.LOCK_EX | fcntl.LOCK_NB)
            except BlockingIOError:
                raise CaptureError('已有采集任务在运行') from None
            pause = args.output_dir / 'paused.json'
            if args.resume:
                pause.unlink(missing_ok=True)
            replay_pending(args)
            marker = None
            if pause.exists():
                try:
                    marker = json.loads(pause.read_text(encoding='utf-8'))
                    if (not isinstance(marker, dict) or set(marker) != {'reason', 'revision'}
                            or marker['reason'] not in PAUSE_REASONS
                            or marker['revision'] is not None and not re.fullmatch(r'[0-9a-f]{64}', marker['revision'])):
                        raise ValueError()
                except (ValueError, TypeError, UnicodeError):
                    raise CaptureError('采集暂停状态无效，请管理员检查') from None
            try:
                credentials = station_credentials(args.station_url, args.service_token_file)
                revision = credential_revision(credentials, args.service_token_file)
                if marker is not None:
                    if hmac.compare_digest(revision, marker['revision'] or ''):
                        raise PausedRun('采集已暂停，请管理员更新凭证')
                    pause.unlink()
                try:
                    address, port, profile_files = parse_profile(**credentials['vpnProfile'])
                except ProfileError as error:
                    raise CaptureError(str(error), 'vpn-auth') from None
                result = capture(args, address, port, credentials, revision, profile_files)
            except PausedRun:
                record(args.output_dir, 'paused', reason=marker['reason'])
                raise
            except CaptureError as error:
                paused = error.reason in PAUSE_REASONS
                if paused:
                    fd = os.open(pause, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
                    with os.fdopen(fd, 'w') as written:
                        json.dump({'reason': error.reason, 'revision': getattr(error, 'credential_revision', None)}, written)
                save_failure(error.reason, args.output_dir)
                try:
                    replay_pending(args)
                except (CaptureError, OSError, subprocess.SubprocessError):
                    pass
                record(args.output_dir, 'paused' if paused else 'failed', reason=error.reason)
                raise
            save(result, args.output_dir)
            path, _run = save_run(result, args.output_dir)
            board = {'boardDate': result['boardDate'], 'total': result['coverage']['total']}
            try:
                receipts = replay_pending(args)
            except (CaptureError, OSError, subprocess.SubprocessError):
                record(args.output_dir, 'failed', reason='network', board=board)
                raise
            stored = (receipts.get(path.name) or {}).get('stored')
            if stored == 'suspect':
                record(args.output_dir, 'suspect', reason='shrunk', board=board, stored=stored)
                print(f"ADX 榜单疑似不全：{board['boardDate']}，{board['total']} 条，数据站没有采用；上次完整榜单保留。", file=sys.stderr)
                return 1
            record(args.output_dir, 'updated', board=board, stored=stored)
            print(f"ADX 榜单已更新：{board['boardDate']}，{board['total']} 条")
    except (CaptureError, ProfileError, OSError, ValueError, subprocess.SubprocessError) as error:
        message = str(error) if isinstance(error, (CaptureError, ProfileError)) else '采集环境不可用'
        print(f'采集未完成：{message}；上次完整结果保留。', file=sys.stderr)
        return 1
    return 0


if __name__ == '__main__':
    raise SystemExit(main())
