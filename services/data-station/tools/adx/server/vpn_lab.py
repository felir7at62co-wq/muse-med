"""Explicit, disposable Docker VPN lab using synthetic certificates and credentials."""

import argparse
import ipaddress
import json
import os
import signal
import subprocess
import tempfile
import time
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import patch

import runner
from extract import CaptureError
from profile import parse_profile


def command(*args, **kwargs):
    return subprocess.run(list(map(str, args)), check=True, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, **kwargs)


def generate_certificates(directory):
    command('openssl', 'req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '1', '-subj', '/CN=ADX-Test-CA',
            '-keyout', directory / 'ca.key', '-out', directory / 'ca.crt')
    for name, usage in (('server', 'serverAuth'), ('client', 'clientAuth')):
        command('openssl', 'req', '-newkey', 'rsa:2048', '-nodes', '-subj', '/CN=ADX-Test-' + name,
                '-keyout', directory / (name + '.key'), '-out', directory / (name + '.csr'))
        extension = directory / (name + '.ext'); extension.write_text('basicConstraints=CA:FALSE\nkeyUsage=digitalSignature,keyEncipherment\nextendedKeyUsage=' + usage + '\n')
        command('openssl', 'x509', '-req', '-in', directory / (name + '.csr'), '-CA', directory / 'ca.crt',
                '-CAkey', directory / 'ca.key', '-CAcreateserial', '-days', '1', '-extfile', extension,
                '-out', directory / (name + '.crt'))
    for name in ('ca.crt', 'client.crt', 'client.key', 'server.crt', 'server.key'):
        (directory / name).chmod(0o600)


DNS_FIXTURE = '''import socket, struct
s=socket.socket(socket.AF_INET,socket.SOCK_DGRAM);s.bind(('0.0.0.0',53))
while True:
 data,peer=s.recvfrom(4096)
 try:
  end=12
  while data[end]: end+=data[end]+1
  end+=5
  question=data[12:end]
  answer=b'\\xc0\\x0c'+struct.pack('!HHIH',1,1,30,4)+socket.inet_aton('10.240.0.1')
  s.sendto(data[:2]+b'\\x81\\x80\\x00\\x01\\x00\\x01\\x00\\x00\\x00\\x00'+question+answer,peer)
 except (IndexError,struct.error): pass
'''


def observation():
    body = {'statusCode': 200, 'page': {'pageId': 1, 'totalRecords': 1, 'totalPage': 1},
            'content': [{'ranking': 1, 'playletId': 12345, 'playletName': '隔离测试剧', 'consumeNum': '1w',
                         'totalConsumeNum': '2w', 'materialCount': 1, 'playletTags': ['测试']}]}
    return {'cleanup': 'closed', 'responses': [{'pageId': 1, 'day': '2026-12-06', 'httpStatus': 200,
                                                'body': json.dumps(body)}]}


def main():
    def stop(_signal, _frame):
        raise KeyboardInterrupt()
    signal.signal(signal.SIGTERM, stop)
    parser = argparse.ArgumentParser(description='在临时 Docker 网络中验证合成 VPN；不连接真实 ADX 或账号。')
    parser.add_argument('--image', required=True)
    parser.add_argument('--seccomp', required=True, type=Path)
    args = parser.parse_args()
    if os.geteuid() != 0:
        raise SystemExit('实验需要有 Docker 权限的 root 账号')
    runner.private_settings_file(args.seccomp)
    server = None
    with tempfile.TemporaryDirectory(prefix='adx-vpn-lab-') as tmp:
        root = Path(tmp).resolve(); root.chmod(0o700)
        try:
            generate_certificates(root)
            (root / 'dns_fixture.py').write_text(DNS_FIXTURE)
            (root / 'server.conf').write_text('''port 37327
proto tcp-server
dev tun0
topology subnet
server 10.240.0.0 255.255.255.0
ca ca.crt
cert server.crt
key server.key
dh none
data-ciphers AES-256-CBC
compress lz4-v2
allow-compression yes
keepalive 3 10
verb 2
''')
            server = runner.docker('create', '--rm', '--init', '--network', 'bridge', '--cap-drop=ALL', '--cap-add=NET_ADMIN',
                                   '--device=/dev/net/tun', '--read-only', '--tmpfs', '/run/adx-private:rw,nosuid,nodev,mode=0700,size=1m',
                                   '--tmpfs', '/tmp:rw,nosuid,nodev,mode=1777,size=16m',
                                   '--memory', '256m', '--cpus', '0.5', '--pids-limit', '64', '--log-driver', 'none',
                                   '--mount', f'type=bind,src={root},dst=/vpn,readonly', args.image, 'sleep', '180')
            runner.docker('start', server)
            runner.verify_container(server)
            networks = json.loads(runner.docker('inspect', server))[0]['NetworkSettings']['Networks']
            address = str(ipaddress.IPv4Address(networks['bridge']['IPAddress']))
            runner.docker('exec', '-d', '--workdir', '/vpn', server, 'openvpn', '--config', '/vpn/server.conf',
                          '--log', '/run/adx-private/server.log')
            runner.docker('exec', '-d', server, 'python3', '/vpn/dns_fixture.py')
            for _ in range(30):
                try:
                    route = runner.docker('exec', server, 'ip', '-4', 'addr', 'show', 'tun0')
                    if '10.240.0.1' in route: break
                except CaptureError:
                    pass
                time.sleep(0.25)
            else:
                try:
                    log = runner.docker('exec', server, 'cat', '/run/adx-private/server.log')
                    for line in log.splitlines()[-12:]:
                        print('synthetic VPN server:', line, flush=True)
                except CaptureError:
                    pass
                raise CaptureError('合成 VPN 服务未启动')
            (root / 'client.ovpn').write_text(f'''client
dev tun
proto tcp
remote {address} 37327
resolv-retry infinite
nobind
ca ca.crt
cert client.crt
key client.key
remote-cert-tls server
cipher AES-256-CBC
verb 3
compress lz4-v2
auth-user-pass
''')
            (root / 'client.ovpn').chmod(0o600)
            profile = {'config': (root / 'client.ovpn').read_text(), 'ca': (root / 'ca.crt').read_text(),
                       'cert': (root / 'client.crt').read_text(), 'key': (root / 'client.key').read_text()}
            _address, _port, profile_files = parse_profile(**profile)
            config = SimpleNamespace(vpn_timeout=40, browser_timeout=30, vpn_dns='10.240.0.1', seccomp=args.seccomp, image=args.image,
                                     memory_mib=1536, cpus=1, pids_limit=256)
            credentials = {'cookies': [{'name': 'SESSION', 'domain': 'adxray-app.dataeye.com', 'value': 'synthetic-session'},
                                       {'name': 'tokenglobal', 'domain': '.dataeye.com', 'value': 'synthetic-token'}],
                           'vpnUsername': 'synthetic-user', 'vpnPassword': 'synthetic-password', 'vpnProfile': profile}
            original_run = subprocess.run
            mode = 'connected'
            dropped = {'triggered': False}
            def invoke(argv, *rest, **options):
                if isinstance(argv, list) and '/opt/adx/browser.mjs' in argv:
                    assert json.loads(options['input'])['cookies'] == credentials['cookies']
                    cid = argv[argv.index('node') - 1]
                    probe = original_run(['docker', 'exec', '--user', '10001:10001', cid, 'python3', '-c',
                        'import socket,sys;s=socket.socket();s.settimeout(2);sys.exit(0 if s.connect_ex((sys.argv[1],37327))==0 else 9)',
                        address], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, timeout=5)
                    if probe.returncode == 0: raise CaptureError('浏览器可直接连接 VPN 地址')
                    if mode == 'dropped':
                        runner.docker('rm', '-f', server)
                        dropped['triggered'] = True
                        time.sleep(4)
                    return subprocess.CompletedProcess(argv, 0, json.dumps(observation()), '')
                return original_run(argv, *rest, **options)
            with patch.object(runner.subprocess, 'run', side_effect=invoke):
                try:
                    result = runner.capture(config, address, 37327, credentials, 'a' * 64, profile_files)
                except CaptureError:
                    auth = root / 'synthetic-auth'; auth.write_text('synthetic-user\nsynthetic-password\n'); auth.chmod(0o600)
                    diagnostic = original_run(['docker', 'run', '--rm', '--network', 'bridge', '--cap-drop=ALL', '--cap-add=NET_ADMIN',
                        '--device=/dev/net/tun', '--read-only', '--tmpfs', '/tmp:rw,nosuid,nodev,mode=1777,size=16m',
                        '--mount', f'type=bind,src={root},dst=/vpn,readonly', '--workdir', '/vpn', '--entrypoint', 'timeout',
                        args.image, '12', 'openvpn', '--config', '/vpn/client.ovpn', '--auth-user-pass', '/vpn/synthetic-auth',
                        '--auth-nocache', '--connect-retry-max', '1'], stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True, timeout=20)
                    for line in diagnostic.stdout.splitlines()[-12:]:
                        print('synthetic VPN client:', line, flush=True)
                    raise
                if result['coverage']['total'] != 1 or result['entries'][0]['title'] != '隔离测试剧':
                    raise CaptureError('合成榜单不完整')
                print('synthetic VPN, tunnel DNS, isolated capture and cleanup: passed', flush=True)
                mode = 'dropped'
                try:
                    runner.capture(config, address, 37327, credentials, 'a' * 64, profile_files)
                except CaptureError as error:
                    if not dropped['triggered'] or error.reason != 'vpn-down':
                        raise
                    print('synthetic VPN disconnect keeps the capture unaccepted: passed', flush=True)
                else:
                    raise CaptureError('VPN 断开后错误地接受了结果')
                server = None
        finally:
            if server:
                try:
                    runner.docker('rm', '-f', server)
                except CaptureError:
                    pass


if __name__ == '__main__':
    main()
