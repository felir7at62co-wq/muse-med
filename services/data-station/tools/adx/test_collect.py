import copy
import http.server
import json
import os
import pty
import select
import subprocess
import sys
import tempfile
import threading
import unittest
from pathlib import Path
from unittest.mock import patch

from collect import parse_cookies, save, save_failure, save_run, saved_run, service_token, upload, upload_result
from extract import CaptureError, extract


def capture():
    responses = []
    for number in (1, 2):
        response = {'statusCode': 200, 'page': {'pageId': number, 'totalRecords': 2, 'totalPage': 2},
                    'content': [{'ranking': number, 'playletId': 9007199254740993 + number, 'playletName': f'测试剧{number}',
                                 'consumeNum': None, 'totalConsumeNum': '1.2万', 'materialCount': 3, 'playletTags': ['测试']}]}
        responses.append({'httpStatus': 200, 'day': '2026-12-06', 'pageId': number, 'body': json.dumps(response)})
    return {'cleanup': 'closed', 'responses': responses}


class AdxCaptureTests(unittest.TestCase):
    def test_complete_pages_preserve_identifiers_and_metric_text(self):
        result = extract(capture(), 0, '2026-12-07T00:00:00+00:00')
        self.assertEqual(result['boardDate'], '2026-12-06')
        self.assertEqual(result['coverage'], {'total': 2, 'pagesRead': 2, 'partial': False})
        self.assertEqual(result['entries'][0]['sourceId'], '9007199254740994')
        self.assertEqual(result['entries'][0]['sourceMetrics'], {'consumeNum': None, 'totalConsumeNum': '1.2万'})
        self.assertEqual(result['entries'][1]['rank'], 2)

    def test_incomplete_or_rejected_capture_does_not_produce_snapshot(self):
        for case in ('cleanup', 'page_missing', 'different_date', 'duplicate_rank', 'rank_gap', 'business_error', 'http_error'):
            with self.subTest(case=case):
                data = copy.deepcopy(capture())
                if case == 'cleanup':
                    data['cleanup'] = 'incomplete'
                elif case == 'page_missing':
                    data['responses'] = data['responses'][:1]
                elif case == 'different_date':
                    data['responses'][1]['day'] = '2026-12-05'
                elif case in ('duplicate_rank', 'rank_gap', 'business_error'):
                    response = json.loads(data['responses'][1]['body'])
                    if case == 'duplicate_rank':
                        response['content'][0]['ranking'] = 1
                    elif case == 'rank_gap':
                        response['content'][0]['ranking'] = 3
                    else:
                        response['statusCode'] = 415
                    data['responses'][1]['body'] = json.dumps(response)
                else:
                    data['responses'][1]['httpStatus'] = 403
                with self.assertRaises(CaptureError):
                    extract(data, 0)

    def test_cookie_domains_are_checked(self):
        cookies = [{'name': 'SESSION', 'value': 'synthetic-secret-one', 'domain': 'adxray-app.dataeye.com'},
                   {'name': 'tokenglobal', 'value': 'synthetic-secret-two', 'domain': '.dataeye.com'}]
        self.assertEqual(len(parse_cookies(json.dumps(cookies))), 2)
        cookies[0]['domain'] = 'unrelated.example'
        with self.assertRaises(CaptureError):
            parse_cookies(json.dumps(cookies))

    def test_save_keeps_private_snapshot(self):
        snapshot = extract(capture(), 0, '2026-12-07T00:00:00+00:00')
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / 'output'
            save(snapshot, path)
            self.assertEqual(json.loads((path / 'latest.json').read_text()), snapshot)
            self.assertEqual((path.stat().st_mode & 0o777), 0o700)
            self.assertEqual(((path / 'latest.json').stat().st_mode & 0o777), 0o600)

    def test_upload_and_safe_replay_use_a_dedicated_private_token(self):
        seen = []
        class Receiver(http.server.BaseHTTPRequestHandler):
            def do_POST(self):
                body = json.loads(self.rfile.read(int(self.headers['Content-Length'])))
                seen.append((self.path, self.headers.get('X-Muse-Data-Service-Token'), body))
                self.send_response(200); self.send_header('Content-Type', 'application/json'); self.end_headers()
                self.wfile.write(json.dumps({'accepted': True, 'duplicate': len(seen) > 1}).encode())
            def log_message(self, *_args):
                pass
        server = http.server.HTTPServer(('127.0.0.1', 0), Receiver)
        thread = threading.Thread(target=server.serve_forever, daemon=True); thread.start()
        try:
            with tempfile.TemporaryDirectory() as tmp:
                root = Path(tmp).resolve(); output = root / 'output'; token = root / 'token'
                token.write_text('t' * 43); token.chmod(0o600)
                snapshot = extract(capture(), 0, '2026-12-07T00:00:00+00:00')
                save(snapshot, output); path, run = save_run(snapshot, output)
                restored = saved_run(path, output)
                target = f'http://127.0.0.1:{server.server_port}/data'
                with patch.dict(os.environ, {'http_proxy': 'http://127.0.0.1:9', 'no_proxy': ''}):
                    self.assertFalse(upload(restored, target, token)); self.assertTrue(upload(restored, target, token))
                self.assertEqual(seen[0][0], '/data/api/service/adx/runs')
                self.assertEqual(seen[0][1], 't' * 43)
                self.assertEqual(seen[0][2]['runId'], run['runId'])
                restored['snapshot']['cookie'] = 'synthetic-secret'
                path.write_text(json.dumps(restored), encoding='utf-8')
                with self.assertRaises(CaptureError): saved_run(path, output)
                token.chmod(0o644)
                with self.assertRaises(CaptureError): service_token(token)
                with self.assertRaises(CaptureError): upload(run, 'http://example.invalid', token)
        finally:
            server.shutdown(); server.server_close(); thread.join(timeout=3)

    def test_replay_rejects_changed_source_or_invalid_observation(self):
        snapshot = extract(capture(), 0, '2026-12-07T00:00:00+00:00')
        with tempfile.TemporaryDirectory() as tmp:
            output = Path(tmp) / 'output'
            save(snapshot, output)
            path, original = save_run(snapshot, output)
            for field, value in [('sourceUrl', 'https://example.invalid/'), ('board', 'other'),
                                 ('coverage', {'total': 3, 'pagesRead': 2, 'partial': False})]:
                with self.subTest(field=field):
                    modified = copy.deepcopy(original)
                    modified['snapshot'][field] = value
                    path.write_text(json.dumps(modified), encoding='utf-8')
                    with self.assertRaises(CaptureError):
                        saved_run(path, output)
            modified = copy.deepcopy(original)
            modified['runId'] = str(__import__('uuid').uuid4())
            path.write_text(json.dumps(modified), encoding='utf-8')
            with self.assertRaises(CaptureError):
                saved_run(path, output)

    def test_failure_record_is_private_and_cannot_replace_last_snapshot(self):
        snapshot = extract(capture(), 0, '2026-12-07T00:00:00+00:00')
        with tempfile.TemporaryDirectory() as tmp:
            output = Path(tmp) / 'output'
            save(snapshot, output)
            path, failure = save_failure('risk-control', output)
            self.assertEqual(saved_run(path, output), failure)
            self.assertEqual(failure['reason'], 'risk-control')
            self.assertIsNone(failure['snapshot'])
            self.assertEqual(json.loads((output / 'latest.json').read_text()), snapshot)
            self.assertEqual(path.stat().st_mode & 0o777, 0o600)
            unknown_path, unknown = save_failure('untrusted-content', output)
            self.assertEqual(saved_run(unknown_path, output)['reason'], 'unknown')

    def test_the_station_receipt_says_how_the_run_was_stored(self):
        answers = iter([{'accepted': True, 'duplicate': False, 'stored': 'suspect'}, {'accepted': True, 'duplicate': True},
                        {'accepted': True, 'duplicate': False, 'stored': 'unexpected'}])
        class Receiver(http.server.BaseHTTPRequestHandler):
            def do_POST(self):
                self.rfile.read(int(self.headers['Content-Length']))
                self.send_response(200); self.send_header('Content-Type', 'application/json'); self.end_headers()
                self.wfile.write(json.dumps(next(answers)).encode())
            def log_message(self, *_args):
                pass
        server = http.server.HTTPServer(('127.0.0.1', 0), Receiver)
        thread = threading.Thread(target=server.serve_forever, daemon=True); thread.start()
        try:
            with tempfile.TemporaryDirectory() as tmp:
                token = Path(tmp).resolve() / 'token'; token.write_text('t' * 43); token.chmod(0o600)
                target = f'http://127.0.0.1:{server.server_port}'
                self.assertEqual(upload_result({'status': 'failed'}, target, token), {'duplicate': False, 'stored': 'suspect'})
                self.assertEqual(upload_result({'status': 'failed'}, target, token), {'duplicate': True, 'stored': None})
                self.assertEqual(upload_result({'status': 'failed'}, target, token), {'duplicate': False, 'stored': None})
        finally:
            server.shutdown(); server.server_close(); thread.join(timeout=3)

    def test_upload_refuses_redirect_without_forwarding_the_token(self):
        paths = []
        class Receiver(http.server.BaseHTTPRequestHandler):
            def do_POST(self):
                paths.append(self.path)
                self.send_response(307)
                self.send_header('Location', '/unexpected')
                self.end_headers()
            def log_message(self, *_args):
                pass
        server = http.server.HTTPServer(('127.0.0.1', 0), Receiver)
        thread = threading.Thread(target=server.serve_forever, daemon=True); thread.start()
        try:
            with tempfile.TemporaryDirectory() as tmp:
                root = Path(tmp).resolve(); token = root / 'token'; token.write_text('t' * 43); token.chmod(0o600)
                with self.assertRaises(CaptureError):
                    upload({'status': 'failed'}, f'http://127.0.0.1:{server.server_port}', token)
                self.assertEqual(paths, ['/api/service/adx/runs'])
        finally:
            server.shutdown(); server.server_close(); thread.join(timeout=3)

    def test_long_terminal_paste_is_not_echoed(self):
        master, slave = pty.openpty()
        process = subprocess.Popen([sys.executable, '-c', 'from collect import read_secret; print("LENGTH=", len(read_secret()))'],
                                   stdin=slave, stdout=slave, stderr=slave, cwd=Path(__file__).resolve().parent)
        os.close(slave)
        try:
            self.assertTrue(select.select([master], [], [], 5)[0])
            prompt = os.read(master, 4096)
            secret = b'x' * 3000
            os.write(master, secret + b'\n')
            output = bytearray(prompt)
            while process.poll() is None:
                if select.select([master], [], [], 5)[0]:
                    try:
                        output.extend(os.read(master, 4096))
                    except OSError:
                        break
                else:
                    self.fail('terminal input timed out')
            process.wait(timeout=5)
            self.assertEqual(process.returncode, 0)
            self.assertIn(b'LENGTH= 3000', output)
            self.assertNotIn(secret[:100], output)
        finally:
            if process.poll() is None:
                process.kill()
                process.wait()
            os.close(master)


if __name__ == '__main__':
    unittest.main()
