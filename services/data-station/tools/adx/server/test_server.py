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
import runner
from profile import ProfileError, read_profile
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


class FakeVpn:
    def __init__(self):
        self.stdin = io.StringIO()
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
        self.profile = self.root / 'client.ovpn'
        self.profile.write_text(PROFILE)
        for name in ('client.ovpn', 'ca.crt', 'client.crt', 'client.key'):
            file = self.root / name
            if not file.exists():
                file.write_text('synthetic certificate')
            file.chmod(0o600)

    def tearDown(self):
        self.temporary.cleanup()

    def test_profile_accepts_the_supported_options_and_rejects_hooks(self):
        self.assertEqual(read_profile(self.root, 'client.ovpn'), ('192.0.2.1', 37327))
        for change in ('up /tmp/unwanted', 'plugin /tmp/unwanted', 'remote example.invalid 1194',
                       'auth-user-pass extra-file', 'ca ../outside'):
            with self.subTest(change=change):
                self.profile.write_text(PROFILE + change + '\n')
                with self.assertRaises(ProfileError):
                    read_profile(self.root, 'client.ovpn')
        self.profile.write_text(PROFILE.replace('cipher AES-256-CBC\n', ''))
        with self.assertRaises(ProfileError):
            read_profile(self.root, 'client.ovpn')

    def test_profile_rejects_public_and_symlinked_private_files(self):
        key = self.root / 'client.key'
        key.chmod(0o644)
        with self.assertRaises(ProfileError):
            read_profile(self.root, 'client.ovpn')
        key.unlink()
        key.symlink_to(self.root / 'ca.crt')
        with self.assertRaises(ProfileError):
            read_profile(self.root, 'client.ovpn')

    def test_unknown_seccomp_profile_is_refused(self):
        seccomp = self.root / 'seccomp.json'; seccomp.write_text('{}'); seccomp.chmod(0o600)
        with self.assertRaises(CaptureError):
            runner.private_settings_file(seccomp)

    def test_docker_capability_names_are_checked_before_network_changes(self):
        state = {'HostConfig': {'NetworkMode': 'bridge', 'Privileged': False, 'CapAdd': ['CAP_NET_ADMIN'], 'CapDrop': ['ALL']},
                 'State': {'Pid': 1234}}
        with patch.object(runner, 'docker', return_value=json.dumps([state])), \
             patch.object(runner.os, 'stat', side_effect=[SimpleNamespace(st_ino=1), SimpleNamespace(st_ino=2)]):
            self.assertEqual(runner.verify_container('a' * 64), 1)
        state['HostConfig']['NetworkMode'] = 'host'
        with patch.object(runner, 'docker', return_value=json.dumps([state])):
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
                               vpn_directory=self.root, image='sha256:' + 'a' * 64, memory_mib=1536, cpus=1, pids_limit=256)
        with patch.object(runner, 'docker', side_effect=fake_docker), \
             patch.object(runner, 'verify_container', return_value=123), \
             patch.object(runner, 'station_credentials') as credentials, \
             patch.object(runner.subprocess, 'Popen') as browser:
            with self.assertRaises(CaptureError):
                runner.capture(args, '192.0.2.1', 37327)
        credentials.assert_not_called()
        browser.assert_not_called()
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

    def test_risk_response_stops_and_cleans_the_container(self):
        events = []
        def fake_docker(*args, **_kwargs):
            events.append(args)
            if args[0] == 'create': return 'a' * 64
            if args[:2] == ('exec', 'a' * 64): return 'ready'
            return ''
        args = SimpleNamespace(vpn_timeout=2, browser_timeout=2, vpn_dns='1.1.1.1', seccomp=self.root / 'seccomp',
                               vpn_directory=self.root, vpn_profile='client.ovpn', image='sha256:' + 'a' * 64,
                               memory_mib=1536, cpus=1, pids_limit=256,
                               station_url='http://127.0.0.1:4317', service_token_file=self.root / 'token')
        credentials = {'cookies': [], 'vpnUsername': 'synthetic-user', 'vpnPassword': 'synthetic-password'}
        result = SimpleNamespace(returncode=1, stdout='', stderr='{"reason":"risk-control"}')
        vpn = FakeVpn()
        with patch.object(runner, 'docker', side_effect=fake_docker), \
             patch.object(runner, 'verify_container', return_value=123), \
             patch.object(runner, 'station_credentials', return_value=credentials), \
             patch.object(runner, 'credential_revision', return_value='a' * 64), \
             patch.object(runner, 'wait_for_vpn', return_value='ready'), \
             patch.object(runner, 'check_tunnel'), \
             patch.object(runner.subprocess, 'Popen', return_value=vpn), \
             patch.object(runner.subprocess, 'run', return_value=result):
            with self.assertRaises(CaptureError) as error:
                runner.capture(args, '192.0.2.1', 37327)
        self.assertEqual(error.exception.reason, 'risk-control')
        self.assertEqual(events[-1], ('rm', '-f', 'a' * 64))
        self.assertTrue(vpn.done)
        self.assertNotIn('synthetic-password', str(events))

    def test_risk_pause_survives_the_next_scheduled_run(self):
        seccomp = self.root / 'seccomp.json'; seccomp.write_text('{}'); seccomp.chmod(0o600)
        token = self.root / 'token'; token.write_text('t' * 43); token.chmod(0o600)
        output = self.root / 'output'
        arguments = ['runner', '--station-url', 'http://127.0.0.1:4317', '--service-token-file', str(token),
                     '--vpn-directory', str(self.root), '--vpn-profile', 'client.ovpn', '--vpn-dns', '1.1.1.1',
                     '--image', 'sha256:' + 'a' * 64, '--seccomp', str(seccomp), '--output-dir', str(output)]
        old_term, old_int = signal.getsignal(signal.SIGTERM), signal.getsignal(signal.SIGINT)
        rejected = CaptureError('rejected', 'risk-control'); rejected.credential_revision = 'a' * 64
        try:
            with patch.object(runner.sys, 'argv', arguments), patch.object(runner, 'replay_pending'), \
                 patch.object(runner, 'capture', side_effect=rejected) as capture, \
                 patch.object(runner, 'station_credentials', return_value={'synthetic': 'credential'}), \
                 patch.object(runner, 'credential_revision', return_value='a' * 64) as revision, \
                 patch.object(runner, 'SECCOMP_SHA256', hashlib.sha256(b'{}').hexdigest()), \
                 patch('sys.stderr', new_callable=io.StringIO):
                self.assertEqual(runner.main(), 1)
                self.assertEqual(json.loads((output / 'paused.json').read_text()), {'reason': 'risk-control', 'revision': 'a' * 64})
                self.assertEqual(runner.main(), 1)
                self.assertEqual(capture.call_count, 1)
                revision.return_value = 'b' * 64
                self.assertEqual(runner.main(), 1)
                self.assertEqual(capture.call_count, 2)
        finally:
            signal.signal(signal.SIGTERM, old_term)
            signal.signal(signal.SIGINT, old_int)


if __name__ == '__main__':
    unittest.main()
