"""sha_file: whole sha256, modification time and size on one line."""
from __future__ import annotations

import hashlib
import importlib.util
import os
import pathlib
import re
import subprocess
import sys
import tempfile
import unittest

TEAM = pathlib.Path(__file__).resolve().parents[1] / 'team'


def load():
    spec = importlib.util.spec_from_file_location('sha_file_under_test', TEAM / 'sha_file.py')
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


class ShaFileTest(unittest.TestCase):
    def test_line_carries_the_whole_digest_time_and_size(self):
        with tempfile.TemporaryDirectory() as tmp:
            path = pathlib.Path(tmp) / '第1集.md'
            path.write_bytes('台词\n'.encode('utf-8'))
            os.utime(path, (1796701000, 1796701000))
            done = subprocess.run([sys.executable, str(TEAM / 'sha_file.py'), str(path)], capture_output=True, text=True)
            self.assertEqual(done.returncode, 0)
            digest = hashlib.sha256(path.read_bytes()).hexdigest()
            self.assertEqual(done.stdout.strip(), f'{digest}  2026-12-08 11:36:40 +0800  7 字节  {path}')
            self.assertEqual(len(digest), 64)

    def test_missing_file_prints_a_line_and_exits_1(self):
        done = subprocess.run([sys.executable, str(TEAM / 'sha_file.py'), '/nonexistent/x.md'], capture_output=True, text=True)
        self.assertEqual(done.returncode, 1)
        self.assertIn('（不是文件或读不了）  /nonexistent/x.md', done.stdout)

    def test_directory_is_not_a_file(self):
        with tempfile.TemporaryDirectory() as tmp:
            self.assertIsNone(load().describe(tmp))

    def test_several_files_give_one_line_each_in_order(self):
        with tempfile.TemporaryDirectory() as tmp:
            a, b = pathlib.Path(tmp) / 'a.txt', pathlib.Path(tmp) / 'b.txt'
            a.write_text('a')
            b.write_text('bb')
            done = subprocess.run([sys.executable, str(TEAM / 'sha_file.py'), str(a), str(b)], capture_output=True, text=True)
            lines = done.stdout.strip().splitlines()
            self.assertEqual(len(lines), 2)
            self.assertTrue(lines[0].endswith(str(a)) and lines[1].endswith(str(b)))
            self.assertTrue(all(re.match(r'^[0-9a-f]{64}  ', line) for line in lines))

    def test_json_mode(self):
        with tempfile.TemporaryDirectory() as tmp:
            path = pathlib.Path(tmp) / 'a.txt'
            path.write_text('a')
            done = subprocess.run([sys.executable, str(TEAM / 'sha_file.py'), '--json', str(path)], capture_output=True, text=True)
            self.assertIn('"sha256": "' + hashlib.sha256(b'a').hexdigest() + '"', done.stdout)


if __name__ == '__main__':
    unittest.main()
