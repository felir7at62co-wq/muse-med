"""accept_stat v1.4: the frame reconciliation goes by names, and frames that moved away are not a failure."""
from __future__ import annotations

import importlib.util
import pathlib
import tempfile
import unittest

SOURCE = pathlib.Path(__file__).resolve().parents[1] / 'team' / 'accept_stat.py'


def load():
    spec = importlib.util.spec_from_file_location('accept_stat_under_test', SOURCE)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    module._TREE.clear()
    return module


class FrameCheck(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.root = pathlib.Path(self.tmp.name)
        (self.root / 'frames').mkdir()
        self.m = load()

    def tearDown(self):
        self.tmp.cleanup()

    def record(self, ep: int, text: str) -> None:
        (self.root / 'frames' / f'第{ep}集-逐帧记录.md').write_text(text, encoding='utf-8')

    def frames(self, ep: int, names, folder=None) -> None:
        d = self.root / 'frames' / (folder or f'{ep:04d}')
        d.mkdir(parents=True, exist_ok=True)
        for n in names:
            (d / n).write_bytes(b'x')

    def test_a_record_whose_first_cell_is_a_time_agrees_with_its_pictures(self):
        self.frames(1, ['f0000.50.jpg', 'f0002.50.jpg'])
        self.record(1, '| 时间码 | 帧文件名 | 画面 | 备注 |\n| --- | --- | --- | --- |\n'
                       '| 0.50s | f0000.50.jpg | 画面 | - |\n| 2.50s | f0002.50.jpg | 画面 | - |\n')
        self.assertEqual(self.m.frame_check(str(self.root), 1), (None, ''))

    def test_a_named_frame_missing_from_the_disk_fails(self):
        self.frames(1, ['f0000.50.jpg'])
        self.record(1, '| 时间码 | 帧文件名 | 画面 |\n| --- | --- | --- |\n| 0.50s | f0000.50.jpg | a |\n| 2.50s | f0002.50.jpg | b |\n')
        kind, why = self.m.frame_check(str(self.root), 1)
        self.assertEqual(kind, 'fail')
        self.assertIn('f0002.50.jpg', why)

    def test_a_frame_found_elsewhere_under_frames_is_not_missing(self):
        self.frames(1, ['f0001.jpg'])
        self.frames(1, ['cut01.jpg'], folder='_cut')
        self.record(1, '| 帧文件 | 画面 |\n| --- | --- |\n| f0001.jpg | a |\n| cut01.jpg | b |\n')
        self.assertEqual(self.m.frame_check(str(self.root), 1), (None, ''))

    def test_extra_pictures_on_the_disk_are_for_a_person_to_look_at_not_a_failure(self):
        self.frames(1, ['f0001.jpg', 'f0002.jpg'])
        self.record(1, '| 帧文件 | 画面 |\n| --- | --- |\n| f0001.jpg | a |\n')
        kind, why = self.m.frame_check(str(self.root), 1)
        self.assertEqual(kind, 'review')
        self.assertIn('f0002.jpg', why)

    def test_pictures_moved_away_after_filing_are_not_a_failure(self):
        self.record(1, '| 帧号 | 时间码 | 画面 | 字幕 |\n| --- | --- | --- | --- |\n| 0001 | 00:00.500 | a | — |\n')
        kind, why = self.m.frame_check(str(self.root), 1)
        self.assertEqual(kind, 'review')
        self.assertIn('帧图不在盘上', why)

    def test_a_record_with_frame_numbers_only_is_counted_by_rows(self):
        self.frames(1, ['f0001.jpg', 'f0002.jpg'])
        self.record(1, '| 帧号 | 时间码 | 画面 | 字幕 |\n| --- | --- | --- | --- |\n| 0001 | 00:00.500 | a | — |\n| 0002 | 00:02.500 | b | — |\n')
        self.assertEqual(self.m.frame_check(str(self.root), 1), (None, ''))
        self.record(1, '| 帧号 | 时间码 | 画面 | 字幕 |\n| --- | --- | --- | --- |\n| 0001 | 00:00.500 | a | — |\n')
        self.assertEqual(self.m.frame_check(str(self.root), 1), ('fail', '帧2≠记录1'))

    def test_a_layout_with_no_names_and_no_rows_to_count_is_reported_for_a_person(self):
        self.frames(1, ['f0001.jpg'])
        self.record(1, '| 项 | 值 |\n| --- | --- |\n| 原片 | 0001.mp4 |\n')
        kind, why = self.m.frame_check(str(self.root), 1)
        self.assertEqual(kind, 'review')
        self.assertIn('版式未认出', why)

    def test_a_missing_record_fails(self):
        self.frames(1, ['f0001.jpg'])
        self.assertEqual(self.m.frame_check(str(self.root), 1), ('fail', '缺帧记录'))


class Stat(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.root = pathlib.Path(self.tmp.name)
        for d in ('episodes', 'frames', 'final', 'qa'):
            (self.root / d).mkdir()
        self.m = load()

    def tearDown(self):
        self.tmp.cleanup()

    def episode(self, text: str) -> None:
        (self.root / 'episodes' / '第1集.md').write_text(text, encoding='utf-8')

    def test_the_arrow_cap_is_the_written_rule_and_its_output_has_no_internal_branch_name(self):
        # 台词正文 10 字 → 上限 max(20,150)=150；▲ 约 120 字在上限内，但超过台词×2
        talk = '甲：' + '好' * 10
        act = '▲' + '看' * 120
        self.episode(f'1-1 客厅 日 内\n人物：甲\n{act}\n{talk}\n')
        _, s, bad = self.m.stat(str(self.root), 1)
        self.assertEqual(s['cap'], 150)
        self.assertTrue(s['relaxed'])
        self.assertFalse([b for b in bad if '▲' in b])

    def test_over_the_cap_is_reported_with_the_rule_and_the_pointer_to_episode_check(self):
        talk = '甲：' + '好' * 10
        act = '▲' + '看' * 200
        self.episode(f'1-1 客厅 日 内\n人物：甲\n{act}\n{talk}\n')
        _, _, bad = self.m.stat(str(self.root), 1)
        over = [b for b in bad if b.startswith('▲')]
        self.assertEqual(len(over), 1)
        self.assertIn('规范 7.3', over[0])
        self.assertIn('episode_check', over[0])
        self.assertNotIn('配乐', over[0])

    def test_a_python_without_docx_skips_the_docx_item_and_says_so(self):
        self.episode('1-1 客厅 日 内\n人物：甲\n甲：好\n')
        (self.root / 'final' / '第1集.docx').write_bytes(b'x')
        self.m.docx_paras = lambda path: None
        _, s, bad = self.m.stat(str(self.root), 1)
        self.assertIn('本机 python 没有 docx，md↔docx 未核', s['review'])
        self.assertFalse([b for b in bad if 'docx' in b])


if __name__ == '__main__':
    unittest.main()
