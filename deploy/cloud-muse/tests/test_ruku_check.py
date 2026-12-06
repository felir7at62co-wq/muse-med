"""ruku_check: one entry for the checks before a drama goes into the script library."""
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
    spec = importlib.util.spec_from_file_location('ruku_check_under_test', TEAM / 'ruku_check.py')
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


RECORD = '''| 帧号 | 时间码 | 画面 | 字幕 |
| --- | --- | --- | --- |
| 0001 | 00:00.500 | 乙站在门口，抬手关门 | — |
| 0002 | 00:02.000 | 乙走进来 | 你好 |
'''
EPISODE = '''1-1 客厅 日 内
人物：甲、乙
▲甲把杯子递给乙，又推开窗。
乙：你好。
▲甲抱住了乙。
'''
QA = '''# 待核
- 第 1 集第 3 行：台词「你好呀你好」写成了别的（原文在正文里）。
- 字幕原文「你好。」没问题。
- 第 9 集第 2 行 不存在这一集。
- 还有 3 处没核。
'''


class RukuCheck(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.root = pathlib.Path(self.tmp.name) / 'drama-1'
        for d in ('episodes', 'frames', 'qa', 'outline'):
            (self.root / d).mkdir(parents=True)
        (self.root / 'episodes' / '第1集.md').write_text(EPISODE, encoding='utf-8')
        (self.root / 'frames' / '第1集-逐帧记录.md').write_text(RECORD, encoding='utf-8')
        (self.root / 'qa' / '第1集-待核.md').write_text(QA, encoding='utf-8')
        (self.root / 'outline' / '人物表.json').write_text(json.dumps({'characters': [{'name': '甲', 'aliases': []}, {'name': '乙', 'aliases': []}]}), encoding='utf-8')
        self.m = load()

    def tearDown(self):
        self.tmp.cleanup()
        sys.path.remove(str(TEAM))

    def test_body_lists_names_and_actions_that_only_one_side_has(self):
        status, lines = self.m.step_body(str(self.root), [1], self.m.episodes_of(str(self.root)))
        text = '\n'.join(lines)
        self.assertEqual(status, 'review')
        self.assertIn('正文有记录无：▲行提到「甲」', text)
        self.assertNotIn('记录有正文无：记录写了「乙」', text)
        self.assertIn('动作「关门」', text)

    def test_qa_lists_quotes_missing_from_the_text_and_line_references_that_do_not_exist(self):
        status, lines = self.m.step_qa(str(self.root), [1], self.m.episodes_of(str(self.root)))
        text = '\n'.join(lines)
        self.assertEqual(status, 'review')
        self.assertIn('qa 引的原文不在本集正文里：「你好呀你好」', text)
        self.assertNotIn('「你好。」', text)
        self.assertIn('第 9 集第 2 行：没有这一集', text)
        self.assertIn('数东西的话', text)

    def test_the_report_runs_the_steps_and_exits_zero_when_nothing_fails(self):
        sys.argv = ['ruku_check.py', str(self.root), '--skip', 'frames,library,accept,band,must']
        self.assertEqual(self.m.main(), 0)

    def test_a_failing_step_makes_the_exit_code_one(self):
        # no Word file for the episode: accept_stat reports FAIL
        sys.argv = ['ruku_check.py', str(self.root), '--skip', 'frames,library,band,must,body,qa']
        self.assertEqual(self.m.main(), 1)

    def test_a_file_that_changes_during_the_run_makes_it_run_again_and_is_named(self):
        calls = []
        original = self.m.report

        def changing(root, eps, args, episodes):
            calls.append(1)
            (self.root / 'qa' / '第1集-待核.md').write_text(QA + f'\n改了 {len(calls)} 次\n', encoding='utf-8')
            return original(root, eps, args, episodes)
        self.m.report = changing
        sys.argv = ['ruku_check.py', str(self.root), '--skip', 'frames,library,accept,band,must', '--json']
        import io
        import contextlib
        buffer = io.StringIO()
        with contextlib.redirect_stdout(buffer):
            self.m.main()
        out = json.loads(buffer.getvalue())
        self.assertEqual(out['attempts'], 2)
        self.assertEqual(out['changing'], ['qa/第1集-待核.md'])

    def test_a_drama_without_episodes_cannot_be_read(self):
        empty = pathlib.Path(self.tmp.name) / 'empty'
        empty.mkdir()
        sys.argv = ['ruku_check.py', str(empty)]
        self.assertEqual(self.m.main(), 2)


if __name__ == '__main__':
    unittest.main()
