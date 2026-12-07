import io
import json
import tempfile
import unittest
from datetime import datetime, timedelta, timezone
from pathlib import Path
from unittest.mock import patch

import health
import host_check
from status import read_status, write_status

NOW = datetime(2026, 12, 8, 3, 0, tzinfo=timezone.utc)  # 11:00 in Shanghai


class HealthTests(unittest.TestCase):
    def setUp(self):
        self.temporary = tempfile.TemporaryDirectory()
        self.root = Path(self.temporary.name)

    def tearDown(self):
        self.temporary.cleanup()

    def run_health(self, *extra, now=NOW):
        with patch('sys.stdout', new_callable=io.StringIO) as out:
            code = health.main(['--output-dir', str(self.root), *extra], now=now)
        return code, out.getvalue().strip()

    def write(self, outcome, ran=NOW - timedelta(hours=1), **fields):
        return write_status(self.root, outcome, now=ran, **fields)

    def test_a_fresh_board_delivered_by_the_last_run_is_healthy(self):
        self.write('updated', board={'boardDate': '2026-12-07', 'total': 99}, stored='complete')
        code, line = self.run_health()
        self.assertEqual(code, 0)
        self.assertEqual(line, '[adx-health] 正常：榜单 2026-12-07（99 条），距今 1 天；最近一次采集 12-08 10:00 已更新')

    def test_no_status_means_the_collector_has_not_run(self):
        code, line = self.run_health()
        self.assertEqual(code, 1)
        self.assertIn('还没有采集记录', line)
        (self.root / 'status.json').write_text('{"schema": 2}')
        self.assertIsNone(read_status(self.root))
        self.assertEqual(self.run_health()[0], 1)

    def test_a_board_more_than_two_days_old_is_reported_even_when_the_last_run_looks_fine(self):
        self.write('updated', board={'boardDate': '2026-12-05', 'total': 99}, stored='complete')
        code, line = self.run_health()
        self.assertEqual(code, 1)
        self.assertIn('榜单已有 3 天没有更新（榜单日期 2026-12-05）', line)
        self.assertEqual(self.run_health('--max-board-age-days', '3')[0], 0)

    def test_failure_suspect_and_pause_say_what_to_do(self):
        self.write('updated', ran=NOW - timedelta(days=1), board={'boardDate': '2026-12-07', 'total': 99}, stored='complete')
        for outcome, reason, text in (('failed', 'vpn-down', '最近一次采集失败：ADX VPN 未连接'),
                                      ('suspect', 'shrunk', '最近一次采集疑似不全：榜单条数明显偏少'),
                                      ('paused', 'login-expired', '采集已暂停：ADX 登录已过期，要管理员重新填 Cookie')):
            with self.subTest(outcome=outcome):
                self.write(outcome, reason=reason)
                code, line = self.run_health()
                self.assertEqual(code, 1)
                self.assertIn(text, line)
                self.assertEqual(read_status(self.root)['lastBoard']['boardDate'], '2026-12-07')

    def test_a_missed_schedule_and_unsent_records_are_reported(self):
        self.write('updated', ran=NOW - timedelta(hours=40), board={'boardDate': '2026-12-07', 'total': 99}, stored='complete', pending=2)
        code, line = self.run_health()
        self.assertEqual(code, 1)
        self.assertIn('采集已超过 36 小时没有运行', line)
        self.assertIn('有 2 条采集记录还没有送到数据站', line)

    def test_json_output_for_the_daily_report(self):
        self.write('failed', reason='network')
        code, line = self.run_health('--json')
        self.assertEqual(code, 1)
        value = json.loads(line)
        self.assertFalse(value['ok'])
        self.assertTrue(any('网络连接失败' in problem for problem in value['problems']))

    def test_the_status_file_is_private_and_keeps_the_last_delivered_board(self):
        self.write('updated', board={'boardDate': '2026-12-06', 'total': 50}, stored='complete')
        self.write('failed', reason='network')
        self.assertEqual((self.root / 'status.json').stat().st_mode & 0o777, 0o600)
        self.assertEqual(read_status(self.root)['lastBoard']['total'], 50)
        self.write('updated', board={'boardDate': '2026-12-07', 'total': 60}, stored='suspect')
        self.assertEqual(read_status(self.root)['lastBoard']['boardDate'], '2026-12-06')


class HostCheckTests(unittest.TestCase):
    def test_the_report_changes_when_a_route_a_rule_or_a_unit_changes_and_otherwise_stays_the_same(self):
        outputs = {('ip', '-4', 'route', 'show'): 'default via 10.0.0.1 dev eth0\n', ('ip', '-6', 'route', 'show'): '',
                   ('iptables', '-S'): '-P INPUT ACCEPT\n', ('ip6tables', '-S'): '-P INPUT ACCEPT\n',
                   ('ss', '-ltnH'): 'LISTEN 0 4096 127.0.0.1:19389 0.0.0.0:*\nLISTEN 0 128 0.0.0.0:22 0.0.0.0:*\n',
                   ('ip', '-br', 'link'): 'lo UNKNOWN\neth0 UP\ndocker0 DOWN\n', ('systemctl', 'is-active', 'a.service'): 'active\n'}
        def run(*command):
            return outputs[command]
        with patch.object(host_check, 'run', side_effect=run):
            before = host_check.report(['a.service'])
            self.assertEqual(before, host_check.report(['a.service']))
            self.assertEqual(before[-1], 'unit a.service active')
            outputs[('iptables', '-S')] += '-A INPUT -j DROP\n'
            changed = host_check.report(['a.service'])
            self.assertEqual([x for x, y in zip(before, changed) if x != y], [x for x in before if x.startswith('iptables ')])
            outputs[('systemctl', 'is-active', 'a.service')] = 'failed\n'
            self.assertEqual(host_check.report(['a.service'])[-1], 'unit a.service failed')


if __name__ == '__main__':
    unittest.main()
