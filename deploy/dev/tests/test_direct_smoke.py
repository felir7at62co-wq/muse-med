"""Synthetic checks of the paid development smoke's single-route request."""
import importlib.util
import json
from pathlib import Path
import unittest
from unittest import mock

spec = importlib.util.spec_from_file_location('dev_direct_smoke', Path(__file__).resolve().parents[1] / 'server' / 'dev.py')
dev = importlib.util.module_from_spec(spec)
spec.loader.exec_module(dev)


class DirectSmoke(unittest.TestCase):
    def test_smoke_uses_one_direct_request_and_keeps_the_spend_gate(self):
        answer = json.dumps({'choices': [{'message': {'content': 'synthetic'}}]}).encode()
        with mock.patch.object(dev, 'request', return_value=(200, {'x-muse-server-request-id': 'synthetic'}, answer)) as req, \
             mock.patch.object(dev, 'wait_for', side_effect=lambda predicate, timeout: bool(predicate())), \
             mock.patch.object(dev, 'spend_record', return_value=0), \
             mock.patch.object(dev, 'spend_find', return_value={'jubianRequestIds': ['synthetic']}):
            answered, recorded, _ = dev.model_chat('fixture.invalid', 'synthetic')
        self.assertTrue(answered)
        self.assertTrue(recorded)
        self.assertEqual(req.call_count, 1)
        args, kwargs = req.call_args
        self.assertEqual(args[2], '/api/desktop-models/jubian/direct/chat/completions')
        self.assertEqual(kwargs['body']['max_tokens'], 16)

    def test_old_gateway_404_is_failure_without_retry_or_chain_fallback(self):
        with mock.patch.object(dev, 'request', return_value=(404, {}, b'{}')) as req, \
             mock.patch.object(dev, 'wait_for', return_value=False):
            answered, recorded, note = dev.model_chat('fixture.invalid', 'synthetic')
        self.assertFalse(answered)
        self.assertFalse(recorded)
        self.assertEqual(note['status'], 404)
        self.assertEqual(req.call_count, 1)


if __name__ == '__main__':
    unittest.main()
