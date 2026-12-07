import io
import hashlib
import json
import os
import signal
import tempfile
import unittest
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import patch

import firewall
import prepare_seccomp
import runner
import vpn
from profile import ProfileError, parse_profile
from extract import CaptureError


PROFILE = '''client
dev tun
proto tcp
remote 192.0.2.1 37327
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
'''


CA = '-----BEGIN CERTIFICATE-----\nMIIBsyntheticCA\n-----END CERTIFICATE-----\n'
CERT = '-----BEGIN CERTIFICATE-----\nMIIBsyntheticClient\n-----END CERTIFICATE-----\n'
KEY = '-----BEGIN PRIVATE KEY-----\nMIIEsyntheticKey\n-----END PRIVATE KEY-----\n'
PROFILE_PARTS = {'config': PROFILE, 'ca': CA, 'cert': CERT, 'key': KEY}
CREDENTIALS = {'cookies': [], 'vpnUsername': 'synthetic-user', 'vpnPassword': 'synthetic-password', 'vpnProfile': PROFILE_PARTS}
FILES = {'ca.crt': CA, 'client.crt': CERT, 'client.key': KEY}


class Sent(io.StringIO):
    """A pipe that remembers what was written to it after it is closed."""
    def close(self):
        self.sent = self.getvalue()
        super().close()


class FakeVpn:
    def __init__(self):
        self.stdin = Sent()
        self.stdout = io.StringIO('ready\n')
        self.done = False

    def poll(self):
        return 0 if self.done else None

    def terminate(self):
        self.done = True

    def wait(self, timeout=None):
        self.done = True
        return 0


class ServerCollectorTests(unittest.TestCase):
    def setUp(self):
        self.temporary = tempfile.TemporaryDirectory()
        self.root = Path(self.temporary.name).resolve()
        self.root.chmod(0o700)

    def tearDown(self):
        self.temporary.cleanup()

    def test_profile_accepts_the_supported_options_and_rejects_hooks(self):
        self.assertEqual(parse_profile(PROFILE, CA, CERT, KEY), ('192.0.2.1', 37327, FILES))
        for change in ('up /tmp/unwanted', 'plugin /tmp/unwanted', 'remote example.invalid 1194',
                       'auth-user-pass extra-file', 'ca ../outside', 'tls-auth ta.key', 'script-security 2'):
            with self.subTest(change=change):
                with self.assertRaises(ProfileError):
                    parse_profile(PROFILE + change + '\n', CA, CERT, KEY)
        with self.assertRaises(ProfileError):
            parse_profile(PROFILE.replace('cipher AES-256-CBC\n', ''), CA, CERT, KEY)
        with self.assertRaises(ProfileError):
            parse_profile(PROFILE.replace('key client.key', 'key client.ovpn'), CA, CERT, KEY)
        with self.assertRaises(ProfileError):
            parse_profile(PROFILE.replace('key client.key', 'key client.crt'), CA, CERT, KEY)

    def test_certificates_must_be_pem_text_of_a_sane_size(self):
        for ca, cert, key in (('not a certificate', CERT, KEY), (CA, '', KEY), (CA, CERT, 'x' * 17_000),
                              (CA, CERT, KEY + '\x00'), (CA, CERT, KEY.replace('END PRIVATE KEY', 'FINISH'))):
            with self.subTest(ca=ca[:12], cert=cert[:12], key=key[:12]):
                with self.assertRaises(ProfileError):
                    parse_profile(PROFILE, ca, cert, key)
        with self.assertRaises(ProfileError):
            parse_profile(PROFILE + '# ' + 'x' * 33_000 + '\n', CA, CERT, KEY)
        self.assertEqual(parse_profile(PROFILE, CA.replace('\n', '\r\n'), CERT, KEY)[2]['ca.crt'], CA)

    def test_the_vpn_process_gets_its_files_from_stdin_and_removes_the_password_once_connected(self):
        payload = {'username': 'synthetic-user', 'password': 'synthetic-password', 'config': PROFILE, 'files': FILES}
        class Process:
            stdout = io.StringIO('some line\nInitialization Sequence Completed\n')
            returncode = 0
            def poll(self): return 0
            def wait(self, timeout=None): return 0
            def terminate(self): pass
        with tempfile.TemporaryDirectory() as tmp:
            private = Path(tmp); private.chmod(0o700)
            seen = {}
            def popen(argv, **kwargs):
                seen['argv'], seen['cwd'] = argv, kwargs['cwd']
                seen['files'] = {f.name: (f.read_text(), f.stat().st_mode & 0o777) for f in kwargs['cwd'].iterdir()}
                seen['auth'] = (private / 'auth').read_text()
                return Process()
            with patch.object(vpn, 'PRIVATE', private), patch.object(vpn.subprocess, 'Popen', side_effect=popen), \
                 patch.object(vpn.sys, 'stdin', io.StringIO(json.dumps(payload))), patch('sys.stdout', new_callable=io.StringIO) as out:
                self.assertEqual(vpn.main(), 0)
            self.assertEqual(out.getvalue().strip(), 'ready')
            self.assertEqual(seen['argv'][:3], ['openvpn', '--config', 'client.ovpn'])
            self.assertEqual({name: text for name, (text, _mode) in seen['files'].items()}, {**FILES, 'client.ovpn': PROFILE})
            self.assertEqual({mode for _text, mode in seen['files'].values()}, {0o600})
            self.assertEqual(seen['auth'], 'synthetic-user\nsynthetic-password\n')
            self.assertFalse((private / 'auth').exists())
        for broken in ({**payload, 'files': {**FILES, 'client.ovpn': 'x'}}, {**payload, 'files': {'../x': 'y', 'a': 'b', 'c': 'd'}},
                       {**payload, 'config': ''}, {**payload, 'extra': 1}):
            with self.subTest(keys=sorted(broken)), tempfile.TemporaryDirectory() as tmp, patch.object(vpn, 'PRIVATE', Path(tmp)), \
                 patch.object(vpn.sys, 'stdin', io.StringIO(json.dumps(broken))):
                with self.assertRaises(ValueError):
                    vpn.main()

    def test_unknown_seccomp_profile_is_refused(self):
        seccomp = self.root / 'seccomp.json'; seccomp.write_text('{}'); seccomp.chmod(0o600)
        with self.assertRaises(CaptureError):
            runner.private_settings_file(seccomp)

    def test_docker_capability_names_are_checked_before_network_changes(self):
        state = {'HostConfig': {'NetworkMode': 'bridge', 'Privileged': False, 'CapAdd': ['CAP_NET_ADMIN'], 'CapDrop': ['ALL'],
                                'SecurityOpt': ['no-new-privileges:true', 'seccomp={}'], 'ReadonlyRootfs': True},
                 'State': {'Pid': 1234}}
        with patch.object(runner, 'docker', return_value=json.dumps([state])), \
             patch.object(runner.os, 'stat', side_effect=[SimpleNamespace(st_ino=1), SimpleNamespace(st_ino=2)]):
            self.assertEqual(runner.verify_container('a' * 64), 1)
        for change in ({'NetworkMode': 'host'}, {'SecurityOpt': ['seccomp={}']}, {'SecurityOpt': ['no-new-privileges:true', 'seccomp=unconfined']},
                       {'SecurityOpt': ['no-new-privileges:true']}, {'ReadonlyRootfs': False}, {'CapAdd': ['CAP_NET_ADMIN', 'CAP_SYS_CHROOT']}):
            with self.subTest(change=change):
                changed = {**state, 'HostConfig': {**state['HostConfig'], **change}}
                with patch.object(runner, 'docker', return_value=json.dumps([changed])), \
                     patch.object(runner.os, 'stat', side_effect=[SimpleNamespace(st_ino=1), SimpleNamespace(st_ino=2)]):
                    with self.assertRaises(CaptureError):
                        runner.verify_container('a' * 64)

    def test_firewall_rejects_host_namespace_and_restricts_browser_egress(self):
        calls = []
        def command(args, **_kwargs):
            calls.append(args)
        with patch.object(firewall.os.path, 'isfile', return_value=True), \
             patch.object(firewall.os, 'stat', return_value=SimpleNamespace(st_ino=123)), \
             patch.object(firewall.subprocess, 'run', side_effect=command):
            with self.assertRaises(ValueError):
                firewall.apply(123, '192.0.2.1', 37327)
            self.assertEqual(calls, [])
            firewall.apply(999, '192.0.2.1', 37327)
        self.assertIn(['ip6tables', '-P', 'OUTPUT', 'DROP'], calls)
        self.assertIn(['iptables', '-A', 'OUTPUT', '-o', 'tun0', '-j', 'ACCEPT'], calls)
        self.assertIn(['iptables', '-A', 'OUTPUT', '-o', 'eth0', '-p', 'tcp', '-d', '192.0.2.1',
                       '--dport', '37327', '-m', 'owner', '--uid-owner', '0', '-j', 'ACCEPT'], calls)
        self.assertNotIn(['iptables', '-A', 'OUTPUT', '-o', 'lo', '-j', 'ACCEPT'], calls)

    def test_no_credentials_or_browser_are_started_when_the_guard_fails(self):
        events = []
        def fake_docker(*args, **_kwargs):
            events.append(args)
            if args[0] == 'create': return 'a' * 64
            if args[:2] == ('exec', 'a' * 64): raise CaptureError('guard failed', 'vpn-down')
            return ''
        args = SimpleNamespace(vpn_timeout=2, browser_timeout=2, vpn_dns='1.1.1.1', seccomp=self.root / 'seccomp',
                               image='sha256:' + 'a' * 64, memory_mib=1536, cpus=1, pids_limit=256)
        with patch.object(runner, 'docker', side_effect=fake_docker), \
             patch.object(runner, 'verify_container', return_value=123), \
             patch.object(runner.subprocess, 'Popen') as vpn_process:
            with self.assertRaises(CaptureError):
                runner.capture(args, '192.0.2.1', 37327, CREDENTIALS, 'a' * 64, FILES)
        vpn_process.assert_not_called()
        self.assertFalse(any('--mount' in event for event in events))
        self.assertEqual(events[-1], ('rm', '-f', 'a' * 64))

    def test_dns_and_all_resolved_adx_addresses_must_use_the_tunnel(self):
        def command(*args, **_kwargs):
            if args[-2:] == ('cat', '/etc/resolv.conf'):
                return 'nameserver 1.1.1.1'
            if args[-2:] == ('ahostsv4', 'adxray-app.dataeye.com'):
                return '192.0.2.10 STREAM adxray-app.dataeye.com\n192.0.2.11 STREAM adxray-app.dataeye.com'
            if args[-1] == '192.0.2.11':
                return '192.0.2.11 via 172.17.0.1 dev eth0'
            if args[-1] in ('1.1.1.1', '192.0.2.10'):
                return f'{args[-1]} dev tun0 src 10.0.0.2'
            raise AssertionError(args)
        with patch.object(runner, 'docker', side_effect=command):
            with self.assertRaises(CaptureError) as error:
                runner.check_tunnel('a' * 64, '1.1.1.1')
        self.assertEqual(error.exception.reason, 'vpn-down')

    def test_the_browser_identity_must_have_no_capabilities_no_new_privileges_and_a_seccomp_filter(self):
        def tunnel(status):
            def command(*args, **_kwargs):
                if args[-2:] == ('cat', '/etc/resolv.conf'):
                    return 'nameserver 1.1.1.1'
                if args[-2:] == ('ahostsv4', 'adxray-app.dataeye.com'):
                    return '192.0.2.10 STREAM adxray-app.dataeye.com'
                if args[:4] == ('exec', '--user', '10001:10001', 'a' * 64):
                    return status
                return f'{args[-1]} dev tun0 src 10.0.0.2'
            return command
        good = 'CapEff:0000000000000000\nNoNewPrivs:1\nSeccomp:2'
        with patch.object(runner, 'docker', side_effect=tunnel(good)):
            runner.check_tunnel('a' * 64, '1.1.1.1')
        for bad in ('CapEff:0000000000000400\nNoNewPrivs:1\nSeccomp:2', 'CapEff:0000000000000000\nNoNewPrivs:0\nSeccomp:2',
                    'CapEff:0000000000000000\nNoNewPrivs:1\nSeccomp:0', 'CapEff:0000000000000000\nNoNewPrivs:1', ''):
            with self.subTest(status=bad), patch.object(runner, 'docker', side_effect=tunnel(bad)):
                with self.assertRaises(CaptureError):
                    runner.check_tunnel('a' * 64, '1.1.1.1')

    def test_risk_response_stops_and_cleans_the_container(self):
        events = []
        def fake_docker(*args, **_kwargs):
            events.append(args)
            if args[0] == 'create': return 'a' * 64
            if args[:2] == ('exec', 'a' * 64): return 'ready'
            return ''
        args = SimpleNamespace(vpn_timeout=2, browser_timeout=2, vpn_dns='1.1.1.1', seccomp=self.root / 'seccomp',
                               image='sha256:' + 'a' * 64, memory_mib=1536, cpus=1, pids_limit=256)
        result = SimpleNamespace(returncode=1, stdout='', stderr='{"reason":"risk-control"}')
        vpn = FakeVpn()
        with patch.object(runner, 'docker', side_effect=fake_docker), \
             patch.object(runner, 'verify_container', return_value=123), \
             patch.object(runner, 'wait_for_vpn', return_value='ready'), \
             patch.object(runner, 'check_tunnel'), \
             patch.object(runner.subprocess, 'Popen', return_value=vpn), \
             patch.object(runner.subprocess, 'run', return_value=result):
            with self.assertRaises(CaptureError) as error:
                runner.capture(args, '192.0.2.1', 37327, CREDENTIALS, 'a' * 64, FILES)
        self.assertEqual(error.exception.reason, 'risk-control')
        self.assertEqual(error.exception.credential_revision, 'a' * 64)
        self.assertEqual(events[-1], ('rm', '-f', 'a' * 64))
        self.assertTrue(vpn.done)
        self.assertNotIn('synthetic-password', str(events))
        self.assertNotIn('/vpn', ' '.join(str(part) for event in events for part in event))
        sent = json.loads(vpn.stdin.sent)
        self.assertEqual(sent, {'username': 'synthetic-user', 'password': 'synthetic-password', 'config': PROFILE, 'files': FILES})

    def arguments(self):
        seccomp = self.root / 'seccomp.json'; seccomp.write_text('{}'); seccomp.chmod(0o600)
        token = self.root / 'token'; token.write_text('t' * 43); token.chmod(0o600)
        self.output = self.root / 'output'
        return ['runner', '--station-url', 'http://127.0.0.1:4317', '--service-token-file', str(token), '--vpn-dns', '1.1.1.1',
                '--image', 'sha256:' + 'a' * 64, '--seccomp', str(seccomp), '--output-dir', str(self.output)]

    def run_main(self, arguments, **patches):
        old_term, old_int = signal.getsignal(signal.SIGTERM), signal.getsignal(signal.SIGINT)
        try:
            with patch.object(runner.sys, 'argv', arguments), patch.object(runner, 'SECCOMP_SHA256', hashlib.sha256(b'{}').hexdigest()), \
                 patch('sys.stderr', new_callable=io.StringIO) as err, patch('sys.stdout', new_callable=io.StringIO) as out:
                for name, value in patches.items():
                    patch.object(runner, name, **value).start()
                try:
                    return runner.main(), out.getvalue(), err.getvalue()
                finally:
                    patch.stopall()
        finally:
            signal.signal(signal.SIGTERM, old_term)
            signal.signal(signal.SIGINT, old_int)

    def status(self):
        return json.loads((self.output / 'status.json').read_text())

    def test_risk_pause_survives_the_next_scheduled_run(self):
        arguments = self.arguments()
        rejected = CaptureError('rejected', 'risk-control'); rejected.credential_revision = 'a' * 64
        credentials = {'return_value': CREDENTIALS}
        revision = {'return_value': 'a' * 64}
        capture = patch.object(runner, 'capture', side_effect=rejected)
        with capture as called:
            code, _out, err = self.run_main(arguments, replay_pending={'return_value': {}}, station_credentials=credentials, credential_revision=revision)
            self.assertEqual(code, 1)
            self.assertEqual(json.loads((self.output / 'paused.json').read_text()), {'reason': 'risk-control', 'revision': 'a' * 64})
            self.assertEqual(self.status()['outcome'], 'paused')
            self.assertEqual(self.status()['reason'], 'risk-control')
            self.assertEqual(self.run_main(arguments, replay_pending={'return_value': {}}, station_credentials=credentials, credential_revision=revision)[0], 1)
            self.assertEqual(called.call_count, 1)
            self.assertEqual((self.status()['outcome'], self.status()['reason']), ('paused', 'risk-control'))
            self.assertEqual(self.run_main(arguments, replay_pending={'return_value': {}}, station_credentials=credentials, credential_revision={'return_value': 'b' * 64})[0], 1)
            self.assertEqual(called.call_count, 2)

    def test_a_vpn_profile_the_collector_rejects_is_recorded_and_pauses_the_runs(self):
        arguments = self.arguments()
        bad = {**CREDENTIALS, 'vpnProfile': {**PROFILE_PARTS, 'config': PROFILE + 'up /tmp/unwanted\n'}}
        with patch.object(runner, 'capture') as called:
            code, _out, err = self.run_main(arguments, replay_pending={'return_value': {}}, station_credentials={'return_value': bad},
                                            credential_revision={'return_value': 'c' * 64})
        self.assertEqual(code, 1)
        called.assert_not_called()
        self.assertEqual(json.loads((self.output / 'paused.json').read_text()), {'reason': 'vpn-auth', 'revision': None})
        self.assertEqual((self.status()['outcome'], self.status()['reason']), ('paused', 'vpn-auth'))

    def test_the_status_file_records_each_outcome_and_a_suspect_board_exits_non_zero(self):
        arguments = self.arguments()
        result = {'boardDate': '2026-12-06', 'coverage': {'total': 99, 'pagesRead': 2, 'partial': False}}
        saved = self.root / 'output' / 'run-x.json'
        common = dict(station_credentials={'return_value': CREDENTIALS}, credential_revision={'return_value': 'a' * 64},
                      capture={'return_value': result}, save={'return_value': None}, save_run={'return_value': (saved, {})})
        code, out, _err = self.run_main(arguments, replay_pending={'return_value': {'run-x.json': {'duplicate': False, 'stored': 'complete'}}}, **common)
        self.assertEqual(code, 0)
        self.assertIn('ADX 榜单已更新：2026-12-06，99 条', out)
        status = self.status()
        self.assertEqual((status['outcome'], status['stored'], status['board']), ('updated', 'complete', {'boardDate': '2026-12-06', 'total': 99}))
        self.assertEqual(status['lastBoard']['boardDate'], '2026-12-06')
        short = {**result, 'coverage': {'total': 30, 'pagesRead': 1, 'partial': False}, 'boardDate': '2026-12-07'}
        common['capture'] = {'return_value': short}
        code, _out, err = self.run_main(arguments, replay_pending={'return_value': {'run-x.json': {'duplicate': False, 'stored': 'suspect'}}}, **common)
        self.assertEqual(code, 1)
        self.assertIn('疑似不全', err)
        status = self.status()
        self.assertEqual((status['outcome'], status['reason'], status['stored']), ('suspect', 'shrunk', 'suspect'))
        self.assertEqual(status['lastBoard']['boardDate'], '2026-12-06')
        failure = CaptureError('x', 'network')
        common['capture'] = {'side_effect': failure}
        self.assertEqual(self.run_main(arguments, replay_pending={'return_value': {}}, **common)[0], 1)
        status = self.status()
        self.assertEqual((status['outcome'], status['reason']), ('failed', 'network'))
        self.assertEqual(status['lastBoard']['boardDate'], '2026-12-06')

    def test_the_station_must_send_the_vpn_profile_with_the_credentials(self):
        class Response:
            def __init__(self, body): self.body = body
            def __enter__(self): return self
            def __exit__(self, *_): return False
            def read(self, _limit): return json.dumps(self.body).encode()
        token = self.root / 'token'; token.write_text('t' * 43); token.chmod(0o600)
        def fetch(body):
            opener = SimpleNamespace(open=lambda *_a, **_k: Response(body))
            with patch.object(runner, 'build_opener', return_value=opener):
                return runner.station_credentials('http://127.0.0.1:4317', token)
        cookies = [{'name': 'SESSION', 'domain': 'adxray-app.dataeye.com', 'value': 'synthetic-session'},
                   {'name': 'tokenglobal', 'domain': '.dataeye.com', 'value': 'synthetic-global'}]
        full = {'cookies': cookies, 'vpnUsername': 'u', 'vpnPassword': 'p', 'vpnProfile': PROFILE_PARTS}
        self.assertEqual(fetch(full)['vpnProfile'], PROFILE_PARTS)
        for broken in ({k: v for k, v in full.items() if k != 'vpnProfile'}, {**full, 'vpnProfile': {'config': 'x'}},
                       {**full, 'vpnProfile': {**PROFILE_PARTS, 'key': 5}}, {**full, 'extra': 1}):
            with self.subTest(keys=sorted(broken)):
                with self.assertRaises(CaptureError):
                    fetch(broken)

    def test_the_chromium_profile_only_adds_chroot_to_the_pinned_baseline(self):
        baseline = {'defaultAction': 'SCMP_ACT_ERRNO', 'syscalls': [{'names': ['read'], 'action': 'SCMP_ACT_ALLOW'},
                                                                       {'names': ['clone'], 'action': 'SCMP_ACT_ALLOW', 'args': [{'index': 0}]}]}
        source = json.dumps(baseline).encode()
        derived = (json.dumps({**baseline, 'syscalls': [{'comment': 'Allow Chromium sandbox chroot within its user namespace', 'names': ['chroot'],
                                                         'action': 'SCMP_ACT_ALLOW', 'args': [], 'includes': {}, 'excludes': {}}, *baseline['syscalls']]}, indent=2) + '\n').encode()
        with patch.object(prepare_seccomp, 'SOURCE_SHA256', hashlib.sha256(source).hexdigest()), \
             patch.object(prepare_seccomp, 'OUTPUT_SHA256', hashlib.sha256(derived).hexdigest()):
            output = json.loads(prepare_seccomp.derive(source))
            added = [rule for rule in output['syscalls'] if rule not in baseline['syscalls']]
            self.assertEqual([rule['names'] for rule in added], [['chroot']])
            self.assertEqual(output['syscalls'][1:], baseline['syscalls'])
            self.assertEqual(output['defaultAction'], 'SCMP_ACT_ERRNO')
            with self.assertRaises(ValueError):
                prepare_seccomp.derive(source.replace(b'read', b'write'))


if __name__ == '__main__':
    unittest.main()
