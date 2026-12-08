"""Exercise data-backup.sh against a fake station on a unix socket and a synthetic data directory."""

import json
import os
from pathlib import Path
import socketserver
import stat
import subprocess
import tempfile
import threading
import unittest
from http.server import BaseHTTPRequestHandler


HERE = Path(__file__).resolve().parent
SCRIPT = HERE / 'data-backup.sh'
IDLE = {'state': 'idle', 'last': None, 'maxHoldSeconds': 120}


class FakeStation(socketserver.ThreadingMixIn, socketserver.UnixStreamServer):
    """Answers the three backup routes; `calls` records them and `on_pause` can change the data before the pause answers."""

    daemon_threads = True

    def __init__(self, path):
        self.calls = []
        self.status = dict(IDLE)
        self.pause_code = 200
        self.resume_code = 200
        self.on_pause = None
        super().__init__(path, Handler)


class Handler(BaseHTTPRequestHandler):
    def address_string(self):
        return 'unix'

    def log_message(self, *_):
        pass

    def reply(self, code, body):
        data = json.dumps(body, separators=(',', ':')).encode()
        self.send_response(code)
        self.send_header('Content-Type', 'application/json')
        self.send_header('Content-Length', str(len(data)))
        self.end_headers()
        self.wfile.write(data)

    def do_GET(self):
        self.server.calls.append(f'GET {self.path}')
        self.reply(200, self.server.status)

    def do_POST(self):
        self.server.calls.append(f'POST {self.path}')
        if self.path.startswith('/backup/pause'):
            if self.server.on_pause:
                self.server.on_pause()
            self.reply(self.server.pause_code, {'state': 'paused'} if self.server.pause_code == 200 else {'error': 'refused'})
        else:
            self.reply(self.server.resume_code, {'state': 'idle'} if self.server.resume_code == 200 else {'error': 'The database is not paused'})


class BackupTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory(prefix='bk-')
        self.addCleanup(self.tmp.cleanup)
        root = Path(self.tmp.name).resolve()
        self.base = root / 'base'
        self.data = self.base / 'app' / '.data' / 'live'
        self.mirror = self.base / 'backups' / 'mirror'
        self.access = self.base / 'access'
        self.bin = root / 'bin'
        for directory in (self.data / 'base' / '1', self.data / 'pg_wal', self.base / 'backups', self.access, self.bin):
            directory.mkdir(parents=True)
        (self.data / 'base' / '1' / '16391').write_bytes(b'a' * 70_000)
        (self.data / 'base' / '1' / '16394').write_bytes(b'b' * 20_000)
        (self.data / 'pg_wal' / '000000010000000000000001').write_bytes(b'w' * 4_096)
        (self.data / 'feishu-directory.json').write_text('{"v":1}')
        (self.access / 'server.env').write_text('KEY=placeholder\n')
        self.service_active = True
        self.lock_free = True
        self.write_shim('systemctl', 'exit "$FAKE_SERVICE_STATUS"')
        self.write_shim('flock', 'exit "$FAKE_LOCK_STATUS"')
        self.socket = root / 's.sock'
        self.station = FakeStation(str(self.socket))
        threading.Thread(target=self.station.serve_forever, daemon=True).start()
        self.addCleanup(self.stop_station)

    def stop_station(self):
        self.station.shutdown()
        self.station.server_close()

    def write_shim(self, name, body):
        path = self.bin / name
        path.write_text(f'#!/bin/sh\n{body}\n')
        path.chmod(path.stat().st_mode | stat.S_IXUSR)

    def run_script(self, mode='run', **extra):
        env = {
            'PATH': f'{self.bin}:{os.environ["PATH"]}',
            'MUSE_BACKUP_BASE': str(self.base), 'MUSE_BACKUP_DATA': str(self.data), 'MUSE_BACKUP_MIRROR': str(self.mirror),
            'MUSE_BACKUP_ACCESS': str(self.access), 'MUSE_BACKUP_SOCKET': str(self.socket),
            'MUSE_BACKUP_MIN_FREE_GB': '0', 'MUSE_BACKUP_HOT_GAP_SECONDS': '0', 'MUSE_BACKUP_PAUSE_SECONDS': '30',
            'FAKE_SERVICE_STATUS': '0' if self.service_active else '3', 'FAKE_LOCK_STATUS': '0' if self.lock_free else '1',
            'HOME': self.tmp.name,
        }
        env.update(extra)
        return subprocess.run(['bash', str(SCRIPT), mode], env=env, capture_output=True, text=True, timeout=120)

    def tree(self, root):
        found = {}
        for path in sorted(root.rglob('*')):
            if path.is_file():
                found[str(path.relative_to(root))] = path.read_bytes()
        return found

    def state(self):
        return (self.mirror / 'STATE').read_text()

    def test_copies_the_data_inside_a_pause_and_marks_the_mirror_consistent(self):
        def change():
            (self.data / 'base' / '1' / '16391').write_bytes(b'c' * 70_000)
            (self.data / 'pg_wal' / '000000010000000000000002').write_bytes(b'n' * 4_096)
            (self.data / 'feishu-directory.json').unlink()
        self.station.on_pause = change
        result = self.run_script()
        self.assertEqual(result.returncode, 0, result.stderr + result.stdout)
        self.assertEqual(self.tree(self.mirror / 'live'), self.tree(self.data))
        self.assertEqual(self.tree(self.mirror / 'access'), self.tree(self.access))
        self.assertTrue(self.state().startswith('CONSISTENT '))
        self.assertEqual(self.station.calls[0], 'GET /backup/status')
        self.assertEqual(self.station.calls[-2:], ['POST /backup/pause?seconds=30', 'POST /backup/resume'])
        self.assertRegex(result.stdout, r'RESULT hot_passes=\d+ .*files=4 .*different=0 .*verified=1')

    def test_a_second_backup_updates_the_mirror(self):
        self.assertEqual(self.run_script().returncode, 0)
        (self.data / 'base' / '1' / '16394').write_bytes(b'z' * 20_000)
        (self.data / 'extra.json').write_text('{}')
        result = self.run_script()
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(self.tree(self.mirror / 'live'), self.tree(self.data))

    def test_a_refused_pause_fails_without_a_resume_and_leaves_the_mirror_inconsistent(self):
        self.station.pause_code = 503
        result = self.run_script()
        self.assertEqual(result.returncode, 1)
        self.assertIn('HTTP 503', result.stderr)
        self.assertTrue(self.state().startswith('INCONSISTENT '))
        self.assertNotIn('POST /backup/resume', self.station.calls)

    def test_a_pause_that_ended_early_is_not_a_consistent_backup(self):
        self.station.resume_code = 409
        result = self.run_script()
        self.assertEqual(result.returncode, 1)
        self.assertIn('already ended', result.stderr)
        self.assertTrue(self.state().startswith('INCONSISTENT '))
        self.assertEqual(self.station.calls.count('POST /backup/resume'), 1)

    def test_a_failing_copy_inside_the_pause_resumes_the_station(self):
        paused = self.bin / 'paused'
        self.station.on_pause = lambda: paused.write_text('x')
        self.write_shim('rsync', f'''if [ -e {paused} ]; then exit 23; fi
exec /usr/bin/rsync "$@"''')
        result = self.run_script(MUSE_BACKUP_HOT_TARGET_SECONDS='100')
        self.assertEqual(result.returncode, 1)
        self.assertIn('final copy exited with status 23', result.stderr)
        self.assertEqual(self.station.calls[-1], 'POST /backup/resume')
        self.assertTrue(self.state().startswith('INCONSISTENT '))

    def test_hot_passes_repeat_until_one_is_short_enough(self):
        slow_once = self.bin / 'slow-once'
        self.write_shim('rsync', f'''if mkdir {slow_once} 2>/dev/null; then sleep 2; fi
exec /usr/bin/rsync "$@"''')
        result = self.run_script(MUSE_BACKUP_HOT_TARGET_SECONDS='1')
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertIn('hot pass 2:', result.stdout)
        self.assertIn('hot_passes=2', result.stdout)

    def test_does_not_pause_when_the_hot_passes_never_get_short(self):
        self.write_shim('rsync', 'sleep 2; exec /usr/bin/rsync "$@"')
        result = self.run_script(MUSE_BACKUP_HOT_TARGET_SECONDS='0', MUSE_BACKUP_HOT_MAX_PASSES='1')
        self.assertEqual(result.returncode, 1)
        self.assertIn('not pausing', result.stderr)
        self.assertNotIn('POST /backup/pause?seconds=30', self.station.calls)

    def refuses(self, expected):
        result = self.run_script()
        self.assertEqual(result.returncode, 3, result.stderr)
        self.assertIn(expected, result.stderr)
        self.assertFalse(self.mirror.exists(), 'a refused backup must not touch the mirror')
        self.assertNotIn('POST /backup/pause?seconds=30', self.station.calls)

    def test_refuses_when_the_station_is_not_idle(self):
        self.station.status = {'state': 'paused'}
        self.refuses('not idle')

    def test_refuses_when_the_service_is_not_running(self):
        self.service_active = False
        self.refuses('is not active')

    def test_refuses_when_the_lock_is_held(self):
        self.lock_free = False
        self.refuses('holds the lock')

    def test_refuses_when_the_socket_is_missing(self):
        self.stop_station()
        self.socket.unlink()
        self.refuses('backup socket')

    def test_refuses_without_room_for_the_copy(self):
        result = self.run_script(MUSE_BACKUP_MIN_FREE_GB='99999999')
        self.assertEqual(result.returncode, 3)
        self.assertIn('is free beside the mirror', result.stderr)

    def test_check_changes_nothing(self):
        result = self.run_script('check')
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertIn('ready', result.stdout)
        self.assertFalse(self.mirror.exists())
        self.assertEqual(self.station.calls, ['GET /backup/status'])

    def test_an_unknown_mode_prints_the_usage(self):
        result = self.run_script('wipe')
        self.assertEqual(result.returncode, 2)
        self.assertIn('usage', result.stderr)


if __name__ == '__main__':
    unittest.main()
