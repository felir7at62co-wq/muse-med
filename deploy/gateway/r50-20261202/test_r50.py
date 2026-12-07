"""Exercise r50 probes and switch failures with local fixtures and a mocked systemd manager."""

import contextlib
import io
import json
import subprocess
import tempfile
import unittest
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import Mock, patch

import r50


class ProbeTest(unittest.TestCase):
    def test_feedback_repeats_after_the_same_members_previous_window(self):
        now, window_start, count = 10, 0, 30
        writes = []

        def advance(seconds):
            nonlocal now
            now += seconds

        def post(_port, method, path, *, cookie, payload, timeout):
            nonlocal window_start, count
            self.assertEqual((method, path, cookie), ('POST', '/api/muse.feedback', 'member-cookie'))
            self.assertTrue(payload['title'])
            self.assertGreater(timeout, 0)
            if now - window_start >= 60:
                window_start, count = now, 0
            count += 1
            writes.append(now)
            return (201 if count <= 30 else 429), {}, b''

        cookies = {'member': 'member-cookie', 'admin': 'admin-cookie'}
        clock = SimpleNamespace(monotonic=lambda: now, gmtime=lambda: SimpleNamespace(tm_yday=1),
                                sleep=Mock(side_effect=advance))
        with patch.multiple(r50, request=post, time=clock, probe=Mock(side_effect=lambda *args: ({}, {}, cookies)),
                            opening_probe=Mock(return_value=({}, {}))):
            for _ in range(2):
                steps, _, _ = r50.trial_checks(19407, Path('.'), 'node', Path('.'), {}, '', reuse_member=True)
                self.assertTrue(steps['feedback-no-daily-cap'])
                self.assertTrue(steps['feedback-burst-limit'])
        self.assertEqual(writes, [70] * 31 + [130] * 31)
        self.assertEqual([call.args[0] for call in clock.sleep.call_args_list], [60, 60])

    def test_feedback_requires_same_day_and_one_minute(self):
        post = Mock(return_value=(201, {}, b''))
        clock = SimpleNamespace(monotonic=Mock(side_effect=[0, 0, 60, 60]),
                                gmtime=lambda: SimpleNamespace(tm_yday=1))
        with patch.multiple(r50, request=post, time=clock):
            steps, _ = r50.feedback_probe(19407, 'member')
        self.assertEqual(steps, {'feedback-no-daily-cap': False, 'feedback-burst-limit': False})
        self.assertEqual(post.call_count, 1)

        accepted = [(201, {}, b'')] * 30 + [(429, {}, b'')]
        clock = SimpleNamespace(monotonic=lambda: 0,
                                gmtime=Mock(side_effect=[SimpleNamespace(tm_yday=1), SimpleNamespace(tm_yday=2)]))
        with patch.multiple(r50, request=Mock(side_effect=accepted), time=clock):
            steps, _ = r50.feedback_probe(19407, 'member')
        self.assertFalse(steps['feedback-no-daily-cap'])
        self.assertTrue(steps['feedback-burst-limit'])

    @staticmethod
    def balance(fen):
        return {'total_fen': fen, 'left_fen': fen, 'used_fen': 0, 'mode': 'record'}

    def test_opening_checks_landed_amount_and_same_transfer_after_replay(self):
        amount = self.balance(500_000)
        empty = self.balance(0)
        transfer = {'seq': 1, 'from': 'company', 'to': 'p:account', 'actor': 'system', 'via': 'opening',
                    'requestKey': 'opening:account', 'fen': 500_000}
        ledger = {'wallet': 'p:account', 'items': [transfer]}
        cookies = {'member': 'member', 'admin': 'admin'}
        replay = Mock(return_value=subprocess.CompletedProcess([], 0, '{"granted":0,"skipped":2}'))
        with patch.multiple(r50, credit_me=Mock(side_effect=[amount, empty, amount, empty]),
                            get_json=Mock(side_effect=[ledger, ledger])):
            with patch.object(r50.subprocess, 'run', replay):
                steps, _ = r50.opening_probe(19407, cookies, Path('/trial'), 'node', Path('/source'))
        self.assertEqual(steps, {'credit-me': True, 'credit-opening': True, 'credit-opening-idempotent': True})
        self.assertEqual(replay.call_args.args[0][-3:], ['/source', '/trial', r50.TRIAL_CUTOFF])

        for after_replay in ({**ledger, 'items': [transfer, {**transfer, 'seq': 2}]},
                             {**ledger, 'items': [{**transfer, 'seq': 2}]}):
            with self.subTest(after_replay=after_replay):
                with patch.multiple(r50, credit_me=Mock(side_effect=[amount, empty, amount, empty]),
                                    get_json=Mock(side_effect=[ledger, after_replay])):
                    with patch.object(r50.subprocess, 'run', replay):
                        steps, _ = r50.opening_probe(19407, cookies, Path('/trial'), 'node', Path('/source'))
                self.assertTrue(steps['credit-opening'])
                self.assertFalse(steps['credit-opening-idempotent'])

    def test_opening_rejects_zero_balance_and_never_replays_it(self):
        cookies = {'member': 'member', 'admin': 'admin'}
        with patch.multiple(r50, OPENING_WAIT=0, credit_me=Mock(return_value=self.balance(0))):
            with patch.object(r50.subprocess, 'run') as replay:
                steps, _ = r50.opening_probe(19407, cookies, Path('/trial'), 'node', Path('/source'))
        self.assertEqual(steps, {'credit-me': True, 'credit-opening': False, 'credit-opening-idempotent': False})
        replay.assert_not_called()


class SwitchTest(unittest.TestCase):
    def setUp(self):
        directory = tempfile.TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        root = Path(directory.name)
        self.ops = root / 'ops'
        self.dropins = root / 'drop-ins'
        self.live = str(root / 'r49')
        self.new = str(root / 'r50')
        self.credit = root / 'credit'
        for path in (self.ops, self.dropins, Path(self.live), Path(self.new), self.credit):
            path.mkdir()
        self.mode_file = self.credit / 'mode.json'
        self.mode_file.write_text('{"mode":"enforce"}\n')
        Path(self.live, 'gateway.mjs').touch()
        self.ours = self.dropins / r50.OURS.name
        self.previous = self.dropins / r50.PREV_DROPIN
        self.receipt = self.ops / 'stage-check.json'
        self.previous.write_text(f'[Service]\nWorkingDirectory={self.live}\nExecStart=\nExecStart={r50.NODE} {self.live}/gateway.mjs\n')
        self.loaded = self.live
        self.running = self.live
        self.reload = Mock(side_effect=self.load)
        self.health = Mock(side_effect=self.restart)
        self.show = Mock(side_effect=self.unit_property)
        self.patch = patch.multiple(r50, OPS=self.ops, D=self.dropins, OURS=self.ours, CREDIT=self.credit,
                                    LIVE_SUB=self.live, NEW_SUB=self.new,
                                    STAGE_RECORD=self.receipt, STATE=self.ops / 'activation.json', S=root / 'stage',
                                    reload=self.reload, health=self.health, show=self.show,
                                    cwd=lambda _pid: self.running, login_status=lambda _port: 200,
                                    request=lambda *args: (403, {}, b''))
        self.patch.start()
        self.addCleanup(self.patch.stop)
        quiet = contextlib.redirect_stdout(io.StringIO())
        quiet.__enter__()
        self.addCleanup(quiet.__exit__, None, None, None)

    def load(self):
        self.loaded = self.new if self.ours.exists() else self.live

    def restart(self, sub):
        self.assertEqual(self.loaded, sub)
        self.running = sub
        return {'pid': 101}

    def unit_property(self, prop, _unit=r50.UNIT):
        names = [self.previous]
        if self.loaded == self.new:
            names.append(self.ours)
        return {
            'DropInPaths': ' '.join(map(str, names)),
            'WorkingDirectory': self.loaded,
            'ExecStart': '{ argv[]=' + ' '.join(r50.release_argv(self.loaded)) + ' ; }',
            'EnvironmentFiles': f'{r50.MODELS}/release.env (ignore_errors=no)',
            'ActiveState': 'active',
            'MainPID': '101',
        }[prop]

    def prepare_undo(self):
        self.ours.write_text(r50.dropin())
        self.load()
        self.running = self.new
        return self.ours.read_text()

    def activate(self, steps):
        self.receipt.write_text(json.dumps({'commit': r50.COMMIT, 'steps': steps}))
        with patch.multiple(r50, problems_live=Mock(return_value=[]), active=Mock(return_value=False)):
            r50.activate()

    def test_activate_requires_the_new_opening_receipt(self):
        steps = dict.fromkeys(r50.STAGE_CHECKS, True)
        del steps['credit-opening-idempotent']
        with self.assertRaisesRegex(SystemExit, 'does not confirm every check passed'):
            self.activate(steps)
        self.reload.assert_not_called()
        self.assertFalse(self.ours.exists())

    def test_activate_restores_config_without_restarting_after_reload_failure(self):
        self.reload.side_effect = [subprocess.CalledProcessError(1, 'daemon-reload'), None]
        with self.assertRaisesRegex(SystemExit, 'restored and verified'):
            self.activate(dict.fromkeys(r50.STAGE_CHECKS, True))
        self.assertFalse(self.ours.exists())
        self.health.assert_not_called()
        self.assertEqual(self.mode_file.read_text(), '{"mode":"enforce"}\n')

    def test_activate_does_not_install_a_dropin_if_setting_permissions_fails(self):
        with patch.object(r50.os, 'fchmod', side_effect=PermissionError('cannot set drop-in mode')):
            with self.assertRaisesRegex(SystemExit, 'restored and verified'):
                self.activate(dict.fromkeys(r50.STAGE_CHECKS, True))
        self.assertEqual(list(self.dropins.iterdir()), [self.previous])
        self.health.assert_not_called()

    def test_activate_restores_config_after_interruption_in_health(self):
        def health(sub):
            if sub == self.new:
                self.running = self.new
                raise KeyboardInterrupt()
            return self.restart(sub)

        self.health.side_effect = health
        with self.assertRaisesRegex(SystemExit, 'restored and verified'):
            self.activate(dict.fromkeys(r50.STAGE_CHECKS, True))
        self.assertFalse(self.ours.exists())
        self.assertEqual(self.running, self.live)
        self.assertEqual([call.args[0] for call in self.health.call_args_list], [self.new, self.live])

    def test_undo_dry_run_rejects_r49_with_a_wrong_exec_start(self):
        original = self.prepare_undo()
        self.previous.write_text(f'[Service]\nWorkingDirectory={self.live}\nExecStart=\nExecStart=/wrong\n')
        with patch.object(r50.sys, 'argv', ['r50.py', 'undo', '--dry-run']):
            with self.assertRaisesRegex(RuntimeError, 'startup command'):
                r50.undo()
        self.assertEqual(self.ours.read_text(), original)
        self.reload.assert_not_called()

    def test_undo_checks_the_effective_exec_start_after_reload(self):
        original = self.prepare_undo()

        def property_with_drift(prop):
            if prop == 'ExecStart' and self.loaded == self.live:
                return f'{{ argv[]=/wrong {self.live}/gateway.mjs ; }}'
            return self.unit_property(prop)

        self.show.side_effect = property_with_drift
        with self.assertRaisesRegex(SystemExit, 'restored and verified'):
            r50.undo()
        self.assertEqual(self.ours.read_text(), original)
        self.assertEqual(self.running, self.new)
        self.health.assert_not_called()

    def test_undo_returns_to_r50_if_r49_fails_health(self):
        original = self.prepare_undo()
        self.health.side_effect = [RuntimeError('r49 failed health'), {'pid': 102}]
        with self.assertRaisesRegex(SystemExit, 'restored and verified'):
            r50.undo()
        self.assertEqual(self.ours.read_text(), original)
        self.assertEqual([call.args[0] for call in self.health.call_args_list], [self.live, self.new])

    def test_undo_saves_the_dropin_and_keeps_ledger_mode(self):
        original = self.prepare_undo()
        r50.undo()
        self.assertFalse(self.ours.exists())
        self.assertEqual(self.running, self.live)
        archives = list(self.ops.glob('undone-*.conf'))
        self.assertEqual(len(archives), 1)
        self.assertEqual(archives[0].read_text(), original)
        self.assertEqual(self.mode_file.read_text(), '{"mode":"enforce"}\n')

    def test_failed_undo_reports_the_saved_dropin_if_restoration_cannot_be_verified(self):
        original = self.prepare_undo()
        self.health.side_effect = [RuntimeError('r49 failed health'), RuntimeError('r50 failed health')]
        with self.assertRaisesRegex(SystemExit, 'Gateway state is unverified') as failure:
            r50.undo()
        archive, = self.ops.glob('undone-*.conf')
        self.assertIn(str(archive), str(failure.exception))
        self.assertEqual(archive.read_text(), original)
        self.assertEqual(self.ours.read_text(), original)


if __name__ == '__main__':
    unittest.main()
