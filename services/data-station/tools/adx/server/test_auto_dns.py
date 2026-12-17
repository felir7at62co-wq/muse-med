"""Exercise VPN DNS selection and split routes without a real resolver or VPN."""

import io
import json
import subprocess
import tempfile
import unittest
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import patch

import firewall
import runner
import vpn
from test_server import CREDENTIALS, FILES, PROFILE, FakeVpn
from extract import CaptureError

CONTAINER = 'a' * 64
PUBLIC = '1.1.1.1'
PUSHED = '10.1.1.2'
BOARD = '8.8.8.8'
OTHER = '9.9.9.9'


class AutoDnsTests(unittest.TestCase):
    def setUp(self):
        self.pushed = []
        self.routes = {BOARD: 'tun0'}
        self.table = 'default via 172.18.0.1 dev eth0\n8.8.8.8 dev tun0'
        self.lookups = []
        self.servers = 'nameserver 127.0.0.1'
        self.answers = [BOARD]
        self.checked = []
        self.commands = []
        self.docker = patch.object(runner, 'docker', side_effect=self.dispatch)
        self.docker.start()
        self.addCleanup(self.docker.stop)

    def dispatch(self, *args, **opts):
        self.commands.append(args)
        if args[0] == 'create':
            return CONTAINER
        if args[0] in ('start', 'rm'):
            return ''
        if args[-1] == '/etc/resolv.conf':
            return self.servers
        if args[-1] == '/run/adx-private/dns.json':
            return json.dumps(self.pushed)
        if args[-3:] == ('-4', 'route', 'show'):
            return self.table
        if args[-2:] == ('uid', '10001'):
            address = args[-3]
            self.checked.append(address)
            return address + ' dev ' + self.routes.get(address, 'eth0') + ' uid 10001'
        if args[-1] == '/opt/adx/server/resolve.mjs':
            self.assertEqual(args[:4], ('exec', '-i', '--user', '10001:10001'))
            self.lookups.append(opts['input_text'])
            return json.dumps(self.answers)
        if args[:3] == ('exec', '--user', '10001:10001'):
            return 'CapEff:0000000000000000\nNoNewPrivs:1\nSeccomp:2'
        if '/opt/adx/server/firewall.py' in args:
            return 'ready'
        self.fail('unexpected container command')

    def test_vpn_control_information_is_not_forwarded(self):
        with tempfile.TemporaryDirectory() as dirname:
            root = Path(dirname)
            payload = {'username': 'synthetic-user', 'password': 'synthetic-test',
                       'config': PROFILE, 'files': FILES}
            process = FakeVpn()
            process.returncode = 0
            process.stdout = io.StringIO(
                "PUSH: Received control message: 'PUSH_REPLY,dhcp-option DNS 10.1.1.2,route 10.0.0.0'\n"
                "PUSH: Received control message: 'PUSH_REPLY,dhcp-option DNS 10.1.1.2'\n"
                "Initialization Sequence Completed\n")
            with patch.object(vpn, 'PRIVATE', root), patch.object(vpn.sys, 'stdin', io.StringIO(json.dumps(payload))), \
                    patch.object(vpn.subprocess, 'Popen', return_value=process) as launch, \
                    patch('sys.stdout', new_callable=io.StringIO) as out:
                self.assertEqual(vpn.main(auto_dns=True), 0)
            self.assertEqual(launch.call_args.args[0][-2:], ['--verb', '3'])
            self.assertEqual(out.getvalue(), 'ready\n')
            self.assertEqual(json.loads((root / 'dns.json').read_text()), [PUSHED])
            self.assertEqual((root / 'dns.json').stat().st_mode & 0o777, 0o600)
            self.assertFalse((root / 'auth').exists())

    def test_only_supported_push_lines_can_supply_unicast_resolvers(self):
        self.assertIsNone(vpn.pushed_dns('untrusted dhcp-option DNS 4.4.4.4'))
        self.assertEqual(vpn.pushed_dns("PUSH: Received control message: 'PUSH_REPLY,route 8.8.8.8'"), [])
        for invalid in ['127.0.0.11', '224.0.0.1', '0.0.0.0', 'not-an-ip', '::1', '1.1.1.1 extra']:
            with self.subTest(invalid=invalid), self.assertRaises(ValueError):
                vpn.pushed_dns(f"PUSH: Received control message: 'PUSH_REPLY,dhcp-option DNS {invalid}'")

    def test_empty_push_reply_is_distinct_from_a_missing_control_message(self):
        self.assertEqual(vpn.pushed_dns("2026-12-17 12:00:00 PUSH: Received control message: 'PUSH_REPLY'"), [])
        self.assertIsNone(vpn.pushed_dns("PUSH: Received control message: 'PUSH_REPLY_BROKEN'"))
        self.assertIsNone(vpn.pushed_dns('Initialization Sequence Completed'))

    def test_first_tunnel_dns_precedes_public_fallback(self):
        self.pushed = ['10.1.1.1', PUSHED]
        self.routes.update({PUSHED: 'tun0', PUBLIC: 'tun0'})
        self.assertEqual(runner.auto_addresses(CONTAINER, PUBLIC), (PUSHED, (BOARD,)))
        self.assertEqual(self.lookups, [PUSHED])
        self.assertNotIn(PUBLIC, self.checked)

    def test_public_dns_requires_tunnel_and_cannot_be_private(self):
        self.routes[PUBLIC] = 'tun0'
        self.assertEqual(runner.auto_addresses(CONTAINER, PUBLIC), (PUBLIC, (BOARD,)))
        self.assertEqual(self.lookups, [PUBLIC])
        with self.assertRaises(CaptureError):
            runner.auto_addresses(CONTAINER, PUSHED)

    def test_split_mode_looks_up_one_fixed_name_once_and_rechecks_all_addresses(self):
        self.routes[OTHER] = 'tun0'
        answers = SimpleNamespace(stdout=f'{BOARD} STREAM\n{BOARD} DGRAM\n{OTHER} STREAM')
        with patch.object(subprocess, 'run', return_value=answers) as host:
            dns, addresses = runner.auto_addresses(CONTAINER, PUBLIC)
            self.assertIsNone(dns)
            self.assertEqual(addresses, (BOARD, OTHER))
            runner.recheck_auto(CONTAINER, dns, addresses)
        host.assert_called_once()
        self.assertEqual(host.call_args.args[0], ['getent', 'ahostsv4', 'adxray-app.dataeye.com.'])
        self.assertEqual(self.lookups, [])
        self.assertEqual(self.checked, [PUBLIC, BOARD, OTHER, BOARD, OTHER])

    def test_half_defaults_full_tunnel_or_invalid_table_never_query_the_host(self):
        with patch.object(runner, 'host_board_addresses') as host:
            for routes in ['', 'default dev tun0', 'default dev eth0\n0.0.0.0/1 dev tun0',
                           'default dev eth0\n128.0.0.0/1 dev tun0', 'default dev eth0\ndefault dev tun0']:
                self.table = routes
                with self.subTest(routes=routes), self.assertRaises(CaptureError):
                    runner.auto_addresses(CONTAINER, PUBLIC)
            host.assert_not_called()

    def test_mixed_or_invalid_answers_are_never_partially_accepted(self):
        for answers in [[], [BOARD, OTHER], [BOARD, '127.0.0.1'], ['::1'], ['10.0.0.1'], ['0.0.0.0'],
                        [BOARD, '169.254.169.254'], [BOARD, 123], ['224.0.0.1'], [BOARD] * 97]:
            with self.subTest(answers=answers), patch.object(runner, 'host_board_addresses', return_value=answers), \
                    self.assertRaises(CaptureError) as error:
                runner.auto_addresses(CONTAINER, '')
            self.assertEqual(error.exception.reason, 'vpn-down')

    def test_a_bad_dns_response_or_changed_resolver_does_not_fall_back_to_the_host(self):
        self.routes[PUSHED] = 'tun0'
        with patch.object(runner, 'host_board_addresses') as host:
            for self.pushed in [[PUSHED], [PUSHED] * 9, 'invalid', [None]]:
                self.answers = []
                with self.assertRaises(CaptureError):
                    runner.auto_addresses(CONTAINER, PUBLIC)
            self.servers += '\nnameserver\t10.0.0.2'
            with self.assertRaises(CaptureError):
                runner.auto_addresses(CONTAINER, PUBLIC)
            host.assert_not_called()

    def test_ambiguous_routes_are_denied(self):
        for route in ('', 'dev tun1', 'default dev eth0 dev tun0', 'blackhole dev tun0', 'local dev tun0'):
            with self.subTest(route=route), self.assertRaises(ValueError):
                firewall.route_device(route)

    def test_split_capture_pins_destination_and_rejects_route_drift(self):
        vpn_process = FakeVpn()
        config = SimpleNamespace(vpn_dns='auto', public_dns=PUBLIC, vpn_timeout=2, browser_timeout=5,
                                 seccomp=Path('/test'), image='sha256:' + CONTAINER, memory_mib=1024, cpus=1,
                                 pids_limit=256)
        def browser(argv, **kwargs):
            self.assertNotIn(BOARD, argv)
            self.assertEqual(json.loads(kwargs['input'])['adxIpv4'], BOARD)
            self.routes[BOARD] = 'eth0'
            return SimpleNamespace(returncode=0, stdout='{}')
        with patch.object(runner, 'verify_container', return_value=111), \
                patch.object(runner, 'wait_for_vpn', return_value='ready'), \
                patch.object(runner, 'host_board_addresses', return_value=[BOARD]) as host, \
                patch.object(subprocess, 'Popen', return_value=vpn_process) as launch, \
                patch.object(subprocess, 'run', side_effect=browser), self.assertRaises(CaptureError) as error:
            runner.capture(config, '192.0.2.1', 37327, CREDENTIALS, 'a' * 64, FILES)
        self.assertEqual(error.exception.reason, 'vpn-down')
        self.assertEqual(launch.call_args.args[0][-1], '--auto-dns')
        self.assertEqual(self.commands[0][self.commands[0].index('--dns') + 1], '127.0.0.1')
        self.assertEqual(self.commands[-1], ('rm', '-f', CONTAINER))
        self.assertTrue(vpn_process.done)
        host.assert_called_once()
