"""suspect_frames --must-check: the frames whose person and clothes must be checked against the picture before an episode is handed back."""
from __future__ import annotations

import importlib.util
import json
import pathlib
import sys
import tempfile
import unittest

TEAM = pathlib.Path(__file__).resolve().parents[1] / 'team'


def load():
    sys.path.insert(0, str(TEAM))
    spec = importlib.util.spec_from_file_location('suspect_frames_under_test', TEAM / 'suspect_frames.py')
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


RECORD = '''# 第1集 逐帧记录

| 帧号 | 时间码 | 画面 | 变化 | 字幕 |
| --- | --- | --- | --- | --- |
| 0001 | 00:00.500 | 周子彻站在客厅，穿深色西装 | 开场 | — |
| 0002 | 00:02.000 | 程嘉穗提着包走进来，穿浅色外套 | 进门 | 你好 |
| 0003 | 00:04.000 | 他回头看她 | 不变 | — |
| 0004 | 00:06.000 | 切到走廊，程嘉穗低头走路 | 换场 | — |
| 0005 | 00:08.000 | 她停下脚步 | 不变 | — |
| 0006 | 00:10.000 | 同前，门口站着一个陌生人 | 不变 | — |
'''


class MustCheck(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.root = pathlib.Path(self.tmp.name) / 'drama-1'
        for d in ('frames', 'episodes', 'outline', 'qa'):
            (self.root / d).mkdir(parents=True)
        (self.root / 'frames' / '第1集-逐帧记录.md').write_text(RECORD, encoding='utf-8')
        (self.root / 'episodes' / '第1集.md').write_text('1-1 客厅 日 内\n人物：周子彻、程嘉穗、路人甲\n▲周子彻站着。\n', encoding='utf-8')
        (self.root / 'outline' / '人物表.json').write_text(json.dumps({'characters': [
            {'name': '周子彻', 'aliases': ['子彻']}, {'name': '程嘉穗', 'aliases': ['穗穗']}, {'name': '麦姐', 'aliases': []}]}), encoding='utf-8')
        (self.root / 'frames' / '0001').mkdir()
        for n in range(1, 7):
            (self.root / 'frames' / '0001' / f'f{n:04d}.jpg').write_bytes(b'x')
        self.m = load()

    def tearDown(self):
        self.tmp.cleanup()
        sys.path.remove(str(TEAM))

    def result(self):
        return self.m.must_check(str(self.root), set())[0]

    def test_lists_first_appearances_scene_changes_and_rows_that_name_nobody(self):
        e = self.result()
        by_line = {x['line']: x['kinds'] for x in e['frames']}
        kinds = {tuple(k) for k in by_line.values()}
        self.assertIn(('首次出场：周子彻',), kinds)
        self.assertIn(('首次出场：程嘉穗',), kinds)
        flat = [k for ks in by_line.values() for k in ks]
        self.assertTrue(any(k == '换场后' for k in flat))
        self.assertTrue(any(k == '没写名字' for k in flat))
        self.assertLessEqual(len(e['frames']), 10)
        self.assertEqual(sorted(x['frame'] for x in e['frames'] if x['image'])[0], 'f0001.jpg')

    def test_names_the_table_does_not_know_and_table_names_never_written(self):
        e = self.result()
        self.assertEqual(e['not_in_table'], ['路人甲'])
        self.assertEqual(e['not_in_record'], [])

    def test_a_table_name_on_the_person_line_that_no_frame_mentions_is_listed(self):
        (self.root / 'episodes' / '第1集.md').write_text('1-1 客厅 日 内\n人物：周子彻、麦姐\n▲周子彻站着。\n', encoding='utf-8')
        e = self.result()
        self.assertEqual(e['not_in_record'], ['麦姐'])

    def test_verify_wants_a_line_for_every_listed_frame(self):
        result = self.m.must_check(str(self.root), set())
        self.assertEqual(sorted(self.m.verify_review(str(self.root), result)), [1])
        lines = '\n'.join(f"| {x['frame']} | 对 |" for x in result[0]['frames'])
        (self.root / 'qa' / '第1集-回帧核对.md').write_text(lines, encoding='utf-8')
        self.assertEqual(self.m.verify_review(str(self.root), result), {})


if __name__ == '__main__':
    unittest.main()
