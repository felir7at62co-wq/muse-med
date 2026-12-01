"""Exercise the staging receipt with a local model-list response."""
import contextlib
import importlib.util
import io
import json
import tempfile
import unittest
from pathlib import Path
from unittest.mock import Mock, patch

spec = importlib.util.spec_from_file_location('kimi_off', Path(__file__).with_name('kimi-off.py'))
kimi_off = importlib.util.module_from_spec(spec)
spec.loader.exec_module(kimi_off)


class StageCheckTest(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        root = Path(temp.name)
        self.receipt = root / 'stage-check.json'
        self.dropin = root / 'kimi-off.conf'
        (root / 'kimi-off-staging-passwords.json').write_text('{"member":"fixture"}')
        script = patch.multiple(kimi_off, OPS=root, S=root / 'stage', OURS=self.dropin, STAGE_RECORD=self.receipt)
        script.start()
        self.addCleanup(script.stop)

    def check_catalog(self, ids):
        models = [{'id': model_id, 'input': ['text'] if model_id == kimi_off.r45.TEXT_ONLY else ['text', 'image']}
                  for model_id in ids]
        body = json.dumps({'providers': [{'id': 'jubian', 'models': models}]}).encode()
        gateway = patch.multiple(kimi_off.r45, active=Mock(return_value=True), show=Mock(return_value='1'),
                                 journal=Mock(return_value=''), cwd=Mock(return_value=kimi_off.r45.NEW_SUB),
                                 probe=Mock(return_value=({'start-log': True}, {})),
                                 request=Mock(return_value=(303, {'set-cookie': 'session=fixture'}, b'')))
        with gateway, patch.object(kimi_off, 'providers', return_value=(200, body)), contextlib.redirect_stdout(io.StringIO()):
            kimi_off.stage_check()

    def test_accepts_the_configured_models_in_order(self):
        self.check_catalog(kimi_off.IDS.split(','))
        self.assertTrue(all(json.loads(self.receipt.read_text())['steps'].values()))

    def test_rejects_a_different_model_with_the_same_list_length(self):
        ids = kimi_off.IDS.split(',')
        ids[-1] = 'unexpected-model'
        with self.assertRaises(SystemExit):
            self.check_catalog(ids)
        self.assertFalse(all(json.loads(self.receipt.read_text())['steps'].values()))

    def test_rejects_the_same_models_in_a_different_order(self):
        with self.assertRaises(SystemExit):
            self.check_catalog(kimi_off.IDS.split(',')[::-1])

    def test_a_failed_recheck_clears_the_previous_receipt(self):
        self.check_catalog(kimi_off.IDS.split(','))
        (kimi_off.OPS / 'kimi-off-staging-passwords.json').unlink()
        with patch.object(kimi_off.r45, 'active', return_value=True), self.assertRaises(FileNotFoundError):
            kimi_off.stage_check()
        self.assertFalse(self.receipt.exists())

    def test_activation_refuses_a_receipt_without_check_results(self):
        self.receipt.write_text('{"steps":{}}')
        reload_unit = Mock(side_effect=AssertionError('activation attempted to reload'))
        with patch.object(kimi_off, 'problems_live', return_value=[]), patch.multiple(
                kimi_off.r45, active=Mock(return_value=False), reload=reload_unit):
            with self.assertRaises(SystemExit):
                kimi_off.activate()
        reload_unit.assert_not_called()
        self.assertFalse(self.dropin.exists())


if __name__ == '__main__':
    unittest.main()
