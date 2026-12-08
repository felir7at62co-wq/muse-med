"""rename_scan: half-renamed names left in the episodes of a renamed drama (feedback 56f879e5)."""
from __future__ import annotations

import importlib.util
import pathlib
import subprocess
import sys
import tempfile
import unittest

TEAM = pathlib.Path(__file__).resolve().parents[1] / 'team'


def load():
    spec = importlib.util.spec_from_file_location('rename_scan_under_test', TEAM / 'rename_scan.py')
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


MAPPING = '''# 映射

| 原名 | 新名 | 备注 |
|---|---|---|
| 顾立诚 | 沈立川 | 男主 |
| 赵玉芬 | 钱淑兰 | 母亲 |

其他说明：许石头＝温温
顾老 -> 沈老
'''


class ReadPairs(unittest.TestCase):
    def test_table_and_arrow_lines_both_give_pairs(self):
        pairs = load().read_pairs(MAPPING)
        self.assertEqual(pairs, [('顾立诚', '沈立川'), ('赵玉芬', '钱淑兰'), ('许石头', '温温'), ('顾老', '沈老')])

    def test_text_without_pairs_gives_none(self):
        self.assertEqual(load().read_pairs('今天天气好\n没有映射\n'), [])


class Scan(unittest.TestCase):
    def setUp(self):
        self.m = load()
        self.pairs = [('顾立诚', '沈立川'), ('赵玉芬', '钱淑兰')]

    def scan(self, **eps):
        return self.m.scan({int(k[2:]): v for k, v in eps.items()}, self.pairs, self.m.common_words())

    def test_a_left_over_old_name_a_half_change_and_a_lone_surname_are_hits_with_episode_and_line(self):
        hits, common = self.scan(ep1='沈立川走进门。\n▲顾立诚看着他。\n赵女士说：你好。\n', ep2='顾立川笑了。\n赵先生没来。\n')
        kinds = {(ep, line, kind) for ep, line, kind, _sentence, _why in hits}
        self.assertIn((1, 2, '旧名残留'), kinds)
        self.assertIn((1, 3, '单字'), kinds)
        self.assertIn((2, 1, '疑似半改名'), kinds)   # 顾 + 立川 (the given part of 沈立川)
        self.assertIn((2, 2, '单字'), kinds)
        self.assertEqual(common, [])

    def test_a_surname_inside_a_common_word_is_counted_apart_never_as_a_hit(self):
        hits, common = self.scan(ep1='他回顾往事，照顾孩子，允许她走。\n')
        self.assertEqual(hits, [])
        self.assertEqual({(kind, why) for _ep, _line, kind, _s, why in common}, {('需人工判', '「顾」在常见词里')})
        self.assertEqual(len(common), 2)   # 回顾, 照顾 (允许 holds 许, which is not an old surname here)

    def test_the_old_name_is_one_hit_not_also_a_lone_surname(self):
        hits, _common = self.scan(ep1='顾立诚站着。\n')
        self.assertEqual([kind for _e, _l, kind, _s, _w in hits], ['旧名残留'])


class Cli(unittest.TestCase):
    def test_whole_drama_one_run_with_totals_and_saved_list(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = pathlib.Path(tmp) / '剧-1'
            (root / 'episodes').mkdir(parents=True)
            (root / 'episodes' / '第1集.md').write_text('沈立川走进门。\n▲顾立诚看着他。\n他回顾往事。\n', encoding='utf-8')
            (root / 'episodes' / '第2集.md').write_text('顾立川笑了。\n', encoding='utf-8')
            mapping = pathlib.Path(tmp) / '映射.md'
            mapping.write_text('顾立诚→沈立川\n', encoding='utf-8')
            done = subprocess.run([sys.executable, str(TEAM / 'rename_scan.py'), str(root), '--map', str(mapping)], capture_output=True, text=True)
            self.assertEqual(done.returncode, 1, done.stdout + done.stderr)
            last = done.stdout.rstrip().splitlines()[-1]
            self.assertEqual(last, '合计：扫了 2 集、命中 2 处、需人工判 1 处')
            self.assertRegex(done.stdout.splitlines()[0], r'^本次列出 2 处，完整 2 处命中、1 处需人工判，完整清单见 ')
            self.assertIn('第1集 第2行 [旧名残留]', done.stdout)
            self.assertIn('第2集 第1行 [疑似半改名]', done.stdout)
            saved = next(root.glob('work/证据-rename_scan-*.txt'))
            self.assertEqual(saved.read_text(encoding='utf-8').splitlines()[-1], last)

    def test_clean_drama_exits_0_and_no_mapping_exits_2(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = pathlib.Path(tmp) / '剧-1'
            (root / 'episodes').mkdir(parents=True)
            (root / 'episodes' / '第1集.md').write_text('沈立川走进门。\n', encoding='utf-8')
            ok = subprocess.run([sys.executable, str(TEAM / 'rename_scan.py'), str(root), '--pair', '顾立诚=沈立川', '--no-save'], capture_output=True, text=True)
            self.assertEqual(ok.returncode, 0, ok.stdout + ok.stderr)
            self.assertIn('合计：扫了 1 集、命中 0 处、需人工判 0 处', ok.stdout)
            self.assertFalse((root / 'work').exists())
            bad = subprocess.run([sys.executable, str(TEAM / 'rename_scan.py'), str(root)], capture_output=True, text=True)
            self.assertEqual(bad.returncode, 2)


if __name__ == '__main__':
    unittest.main()
