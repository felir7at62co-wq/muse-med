"""ruku_check whole step: the whole-drama Word and the merged script, by their standard names, reported as data (feedback d15fcfea)."""
from __future__ import annotations

import importlib.util
import pathlib
import sys
import tempfile
import unittest

TEAM = pathlib.Path(__file__).resolve().parents[1] / 'team'


def load():
    sys.path.insert(0, str(TEAM))
    spec = importlib.util.spec_from_file_location('ruku_check_whole_under_test', TEAM / 'ruku_check.py')
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


EPISODES = {1: '1-1 客厅 日 内\n人物：甲\n▲甲站着。\n', 2: '2-1 客厅 日 内\n人物：甲\n▲甲坐下。\n甲：好。\n'}   # 3 + 4 non-empty lines


class WholeStep(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.root = pathlib.Path(self.tmp.name) / '好剧-123'
        self.root.mkdir()
        self.m = load()
        self.m.docx_paragraphs = lambda path: 9      # the Word of 7 lines and 2 episode titles

    def tearDown(self):
        self.tmp.cleanup()
        sys.path.remove(str(TEAM))

    def put(self, relative, text='x\n'):
        path = self.root / relative
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(text, encoding='utf-8')

    def test_standard_names_found_give_numbers_and_no_complaint(self):
        self.put('final/合并/好剧-全2集.docx')
        self.put('合并稿-全2集.md', '\n'.join(['行'] * 9) + '\n')
        status, lines = self.m.step_whole(str(self.root), [1, 2], EPISODES)
        self.assertEqual(status, 'ok', lines)
        self.assertEqual(len(lines), 1)
        self.assertIn('整剧 Word 非空段 9', lines[0])
        self.assertIn('各集 md 非空行加起来 7（2 集）', lines[0])
        self.assertIn('合并稿非空行 9', lines[0])
        self.assertIn('整剧 Word 比各集 md 多 2 段（若每集加一行集标题，应多 2）', lines[0])

    def test_other_names_are_found_and_a_rename_is_suggested_never_a_failure(self):
        self.put('final/合并/好剧-整剧终版.docx')
        self.put('好剧-合并稿-2集.md')
        status, lines = self.m.step_whole(str(self.root), [1, 2], EPISODES)
        self.assertEqual(status, 'review')
        text = '\n'.join(lines)
        self.assertIn('整剧 Word：没找到标准名「final/合并/好剧-全2集.docx」，找到的是 final/合并/好剧-整剧终版.docx', text)
        self.assertIn("mv 'final/合并/好剧-整剧终版.docx' 'final/合并/好剧-全2集.docx'", text)
        self.assertIn('合并稿：没找到标准名「合并稿-全2集.md」，找到的是 好剧-合并稿-2集.md', text)

    def test_per_episode_word_files_are_not_taken_for_the_whole_drama_word(self):
        self.put('final/第1集.docx')
        self.put('final/第1-5集.docx')
        status, lines = self.m.step_whole(str(self.root), [1, 2], EPISODES)
        self.assertEqual(status, 'review')
        self.assertIn('也没找到像它的文件', lines[0])

    def test_nothing_found_says_so_for_both(self):
        status, lines = self.m.step_whole(str(self.root), [1, 2], EPISODES)
        self.assertEqual(status, 'review')
        self.assertEqual(len(lines), 3)
        self.assertTrue(lines[-1].startswith('（两样都没找到'))


if __name__ == '__main__':
    unittest.main()
