"""stall_scan: dramas in production split into being written and suspected stalled (feedback 97837118)."""
from __future__ import annotations

import importlib.util
import os
import pathlib
import subprocess
import sys
import tempfile
import time
import unittest

TEAM = pathlib.Path(__file__).resolve().parents[1] / 'team'


def load():
    spec = importlib.util.spec_from_file_location('stall_scan_under_test', TEAM / 'stall_scan.py')
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


class StallScan(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        base = pathlib.Path(self.tmp.name)
        self.production, self.library = base / '转写生产', base / '剧本库'
        self.production.mkdir()
        self.library.mkdir()
        self.now = time.time()
        self.m = load()

    def tearDown(self):
        self.tmp.cleanup()

    def drama(self, name, minutes_ago, part='episodes', file='第12集.md'):
        folder = self.production / name / part
        folder.mkdir(parents=True)
        path = folder / file
        path.write_text('x', encoding='utf-8')
        stamp = self.now - minutes_ago * 60
        os.utime(path, (stamp, stamp))
        for older in (self.production / name,):
            os.utime(older, (stamp, stamp))
        return path

    def test_a_drama_with_nothing_newer_than_the_limit_is_suspected_the_others_are_being_written(self):
        self.drama('在写的剧-1', 20)
        self.drama('停了的剧-2', 51 + 180, 'frames', '0012.jpg')
        result = self.m.scan(str(self.production), str(self.library), 3.0, now=self.now)
        self.assertEqual([r['drama'] for r in result['writing']], ['在写的剧-1'])
        self.assertEqual([r['drama'] for r in result['stalled']], ['停了的剧-2'])
        self.assertEqual(result['stalled'][0]['idle_minutes'], 231)
        self.assertEqual(result['stalled'][0]['latest'], 'frames/0012.jpg')

    def test_the_newest_file_of_any_writable_folder_counts(self):
        self.drama('混合剧-3', 400)
        self.drama('混合剧-3', 5, 'work', '证据.txt')
        result = self.m.scan(str(self.production), str(self.library), 3.0, now=self.now)
        self.assertEqual([r['drama'] for r in result['writing']], ['混合剧-3'])

    def test_filed_sealed_and_listed_dramas_are_skipped_and_counted_never_dropped(self):
        self.drama('入库了的剧-4', 900)
        (self.library / '入库了的剧').mkdir()
        self.drama('挪了的剧-5', 900)
        (self.production / '挪了的剧-5' / '媒体-已移到TOS.json').write_text('{}', encoding='utf-8')
        self.drama('截断的剧-6', 900)
        (self.production / '截断的剧-6' / '片源截断.md').write_text('x', encoding='utf-8')
        self.drama('点名的剧-7', 900)
        (self.production / '_换名映射').mkdir()
        result = self.m.scan(str(self.production), str(self.library), 3.0, listed=['点名的剧-7'], now=self.now)
        self.assertEqual(result['stalled'] + result['writing'], [])
        self.assertEqual(sorted(n for n, _w in result['skipped']), sorted(['_换名映射', '入库了的剧-4', '挪了的剧-5', '截断的剧-6', '点名的剧-7']))
        self.assertEqual(len(result['skipped']), 5)

    def test_cli_prints_the_split_and_exact_totals_and_always_exits_0(self):
        self.drama('在写的剧-1', 20)
        self.drama('停了的剧-2', 400)
        done = subprocess.run([sys.executable, str(TEAM / 'stall_scan.py'), str(self.production)], capture_output=True, text=True)
        self.assertEqual(done.returncode, 0, done.stderr)
        lines = done.stdout.splitlines()
        self.assertEqual(lines[0], '本次列出 1 部疑似停摆，完整 1 部（在产 2 部）')
        self.assertIn('在产 2 部：在写 1 部／疑似停摆 1 部', done.stdout)
        self.assertIn('《停了的剧-2》6 小时 40 分钟没有新文件，停在第 12 集', done.stdout)
        self.assertTrue(lines[-1].startswith('合计：在产 2 部、在写 1 部、疑似停摆 1 部'))


if __name__ == '__main__':
    unittest.main()
