"""R46 staging and activation checks with a simulated gateway and unit."""

import contextlib
import io
import json
import tempfile
import unittest
from pathlib import Path
from unittest.mock import Mock, patch

import r46


class ReleaseCheckTest(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name)
        self.receipt = self.root / 'stage-check.json'
        self.dropin = self.root / 'r46.conf'
        (self.root / 'site-shell.css').write_bytes(b'fixture')
        (self.root / 'staging-passwords.json').write_text('{"admin":"fixture","member":"fixture"}')
        paths = patch.multiple(r46, OPS=self.root, S=self.root / 'stage', OURS=self.dropin, STAGE_RECORD=self.receipt)
        paths.start()
        self.addCleanup(paths.stop)

    def registration_probe(self, usernames):
        def request(_port, method, path, *, cookie=None, form=None):
            if path == '/login' and method == 'POST' and form['username'] in ('probeadmin', 'probemember'):
                return 303, {'set-cookie': 'session=' + form['username']}, b''
            if path == '/register':
                return 403, {}, b''
            if path == '/api/admin/accounts' and cookie == 'session=probeadmin':
                return 200, {}, json.dumps({'items': [{'username': name} for name in usernames]}).encode()
            return 401, {}, b''

        with patch.object(r46, 'request', side_effect=request):
            steps, _ = r46.probe(r46.SPORT, self.root, {'admin': 'fixture', 'member': 'fixture'}, '')
        return steps

    def test_probe_observes_accounts_after_register_is_refused(self):
        self.assertTrue(self.registration_probe(['probeadmin', 'probemember'])['account-list-unchanged'])
        self.assertFalse(self.registration_probe(['probeadmin', 'probemember', 'probenew'])['account-list-unchanged'])

    def test_failed_stage_check_exits_with_a_failed_receipt(self):
        unit = patch.multiple(r46, active=Mock(return_value=True), show=Mock(return_value='1'),
                              cwd=Mock(return_value=r46.LIVE_SUB), journal=Mock(return_value=''),
                              probe=Mock(return_value=({'register-form-refused': False}, {})))
        with unit, contextlib.redirect_stdout(io.StringIO()), self.assertRaises(SystemExit):
            r46.stage_check()
        self.assertFalse(json.loads(self.receipt.read_text())['steps']['register-form-refused'])

    def test_interrupted_stage_check_clears_the_previous_receipt(self):
        self.receipt.write_text(json.dumps({'commit': r46.COMMIT, 'steps': {'no-account-made': True}}))
        unit = patch.multiple(r46, active=Mock(return_value=True), show=Mock(return_value='1'), journal=Mock(return_value=''),
                              probe=Mock(side_effect=RuntimeError('fixture probe aborted')))
        with unit, self.assertRaisesRegex(RuntimeError, 'fixture probe aborted'):
            r46.stage_check()
        self.assertFalse(self.receipt.exists())

    def test_new_stage_invalidates_old_receipt_and_reports_startup_failure(self):
        self.receipt.write_text('{}')
        unit = patch.multiple(r46, active=Mock(return_value=False), problems_live=Mock(return_value=[]),
                              make_state=Mock(return_value=(self.root / 'key', {})),
                              wait_up=Mock(return_value=False))
        with unit, patch.object(r46.subprocess, 'run'), self.assertRaisesRegex(SystemExit, 'did not answer'):
            r46.stage()
        self.assertFalse(self.receipt.exists())

    def test_activation_requires_a_complete_stage_receipt(self):
        self.receipt.write_text(json.dumps({'commit': r46.COMMIT, 'steps': {}}))
        reload_unit = Mock(side_effect=AssertionError('activation attempted to reload the unit'))
        with patch.multiple(r46, problems_live=Mock(return_value=[]), active=Mock(return_value=False), reload=reload_unit):
            with self.assertRaises(SystemExit):
                r46.activate()
        reload_unit.assert_not_called()
        self.assertFalse(self.dropin.exists())

    def test_activation_rejects_a_receipt_from_the_old_account_probe(self):
        steps = dict.fromkeys(r46.STAGE_CHECKS, True)
        steps['no-account-made'] = steps.pop('account-list-unchanged')
        self.receipt.write_text(json.dumps({'commit': r46.COMMIT, 'steps': steps}))
        reload_unit = Mock(side_effect=AssertionError('activation attempted to reload the unit'))
        with patch.multiple(r46, problems_live=Mock(return_value=[]), active=Mock(return_value=False), reload=reload_unit):
            with self.assertRaisesRegex(SystemExit, 'does not confirm every check passed'):
                r46.activate()
        reload_unit.assert_not_called()
        self.assertFalse(self.dropin.exists())

    def test_release_health_requires_registration_to_be_closed(self):
        observed = ('100', 'old-invocation', 'active', 'running', '200', 'new-invocation')
        unit = patch.multiple(r46, show=Mock(side_effect=observed), cwd=Mock(return_value=r46.NEW_SUB),
                              login_status=Mock(return_value=200), request=Mock(return_value=(200, {}, b'')))
        with unit, patch.object(r46.subprocess, 'run'), self.assertRaisesRegex(RuntimeError, 'registration'):
            r46.health(r46.NEW_SUB)


if __name__ == '__main__':
    unittest.main()
