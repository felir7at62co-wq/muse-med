"""ruku_check words step: ▲ lines that hold a shot-size word, from the drama's own list or the default one; listed for a person, never a failure (feedback 6c2cb246, 主脑 12-08)."""
from __future__ import annotations

import importlib.util
import pathlib
import sys
import tempfile
import unittest

TEAM = pathlib.Path(__file__).resolve().parents[1] / 'team'


def load():
    sys.path.insert(0, str(TEAM))
    spec = importlib.util.spec_from_file_location('ruku_check_words_under_test', TEAM / 'ruku_check.py')
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


EPISODE = '1-1 客厅 日 内\n人物：甲、乙\n▲甲推开门。\n▲远景：全城灯火。\n甲：这一幕要有特写。\n▲乙走进来，门外是一个空镜。\n'


class WordsStep(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.root = pathlib.Path(self.tmp.name) / 'drama-1'
        (self.root / 'work').mkdir(parents=True)
        self.m = load()

    def tearDown(self):
        self.tmp.cleanup()
        sys.path.remove(str(TEAM))

    def test_default_list_finds_prefixes_and_other_shot_words_in_triangle_lines_only_with_line_numbers(self):
        status, lines = self.m.step_words(str(self.root), [1], {1: EPISODE})
        self.assertEqual(status, 'review')
        self.assertTrue(lines[0].startswith('▲ 含景别词 2 处（词表：默认词表'))
        self.assertIn('第1集 第4行：含「远景」（待人核）', lines[1])
        self.assertIn('第1集 第6行：含「空镜」', lines[2])
        self.assertFalse(any('特写' in line for line in lines[1:]))   # a dialogue line is not a ▲ line

    def test_the_dramas_own_list_replaces_the_default(self):
        (self.root / 'work' / '禁用词.txt').write_text('# 主编维护\n特写\n\n全城\n', encoding='utf-8')
        status, lines = self.m.step_words(str(self.root), [1], {1: EPISODE})
        self.assertEqual(status, 'review')
        self.assertTrue(lines[0].startswith('▲ 含景别词 1 处（词表：work/禁用词.txt，2 个词）'))
        self.assertIn('第1集 第4行：含「全城」', lines[1])

    def test_no_hits_passes_and_says_so(self):
        status, lines = self.m.step_words(str(self.root), [1], {1: '▲甲推开门。\n甲：好。\n'})
        self.assertEqual((status, lines), ('ok', ['▲ 含景别词 0 处（词表：默认词表（这部剧没有 work/禁用词.txt），8 个词）']))

    def test_only_the_asked_episodes_are_read(self):
        status, _lines = self.m.step_words(str(self.root), [2], {1: EPISODE, 2: '▲甲坐下。\n'})
        self.assertEqual(status, 'ok')


if __name__ == '__main__':
    unittest.main()
