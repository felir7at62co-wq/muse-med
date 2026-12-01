"""Exercise the account file update with a simulated gateway and account store."""

import contextlib
import io
import json
import runpy
import tempfile
import time
import unittest
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import Mock


class DisableAccountsTest(unittest.TestCase):
    def setUp(self):
        directory = tempfile.TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        self.root = Path(directory.name)
        self.file = self.root / 'accounts.json'
        self.receipt = self.root / 'disable-two.json'
        self.before = {
            'version': 2,
            'accounts': [
                {'id': 'admin', 'username': 'admin', 'admin': True},
                {'id': 'one', 'username': 'one', 'disabled': False, 'revision': 1},
                {'id': 'two', 'username': 'two', 'disabled': False, 'revision': 1},
            ],
        }
        self.file.write_text(json.dumps(self.before))
        self.file.chmod(0o600)
        self.actions = []
        self.ready = True
        self.clock = 0
        self.update = self.disable_both
        self.run_script = runpy.run_path(str(Path(__file__).with_name('disable-two.py')))['run']
        self.run_script.__globals__.update(
            FILE=self.file, OPS=self.root, BACKUPS=self.root, TARGETS=['one', 'two'], ACTOR='admin',
            subprocess=SimpleNamespace(run=self.command),
            show=lambda prop: self.run_script.__globals__['SUB'] if prop == 'WorkingDirectory' else '42',
            login_ok=lambda: self.ready,
            time=SimpleNamespace(strftime=time.strftime, monotonic=lambda: self.clock, sleep=self.sleep),
        )

    def sleep(self, seconds):
        self.clock += seconds

    def command(self, args, **kwargs):
        if args[0] == 'setpriv':
            self.actions.append('update')
            status = self.update()
            return SimpleNamespace(returncode=status, stdout='', stderr='')
        self.assertEqual(args[0], 'systemctl')
        self.assertIn(args[1], ('stop', 'start'))
        self.actions.append(args[1])
        return SimpleNamespace(returncode=0)

    def disable_both(self):
        data = json.loads(self.file.read_text())
        for row in data['accounts'][1:]:
            row.update(disabled=True, revision=2)
        self.file.write_text(json.dumps(data))
        return 0

    def run_quietly(self):
        with contextlib.redirect_stdout(io.StringIO()):
            self.run_script()

    def test_records_success_after_the_update_and_gateway_recovery(self):
        self.run_quietly()
        self.assertEqual(self.actions, ['stop', 'update', 'start'])
        self.assertEqual([row['id'] for row in json.loads(self.receipt.read_text())['accounts']], ['one', 'two'])

    def test_rolls_back_a_partial_update_and_reports_failure(self):
        def fail_second_write():
            data = json.loads(self.file.read_text())
            data['accounts'][1].update(disabled=True, revision=2)
            self.file.write_text(json.dumps(data))
            return 1

        self.update = fail_second_write
        with self.assertRaises(SystemExit):
            self.run_quietly()
        self.assertEqual(json.loads(self.file.read_text()), self.before)
        self.assertEqual(self.actions, ['stop', 'update', 'start'])
        self.assertFalse(self.receipt.exists())

    def test_restores_the_backup_before_start_when_verification_cannot_read_the_update(self):
        def corrupt_account_file():
            self.file.write_text('{')
            return 0

        self.update = corrupt_account_file
        with self.assertRaises(json.JSONDecodeError):
            self.run_quietly()
        self.assertEqual(json.loads(self.file.read_text()), self.before)
        self.assertEqual(self.file.stat().st_mode & 0o777, 0o600)
        self.assertEqual(self.actions, ['stop', 'update', 'start'])
        self.assertFalse(self.receipt.exists())

    def test_reports_when_the_gateway_does_not_recover(self):
        self.ready = False
        with self.assertRaises(SystemExit):
            self.run_quietly()
        self.assertEqual(self.actions, ['stop', 'update', 'start'])
        self.assertFalse(self.receipt.exists())

    def test_keeps_the_gateway_stopped_when_the_backup_cannot_be_restored(self):
        self.update = lambda: 1
        self.run_script.__globals__['restore_accounts'] = Mock(side_effect=OSError('backup could not be restored'))
        with self.assertRaisesRegex(SystemExit, 'gateway remains stopped'):
            self.run_quietly()
        self.assertEqual(self.actions, ['stop', 'update'])
        self.assertFalse(self.receipt.exists())


if __name__ == '__main__':
    unittest.main()
