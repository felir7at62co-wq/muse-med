"""accept_stat v1.4: the frame reconciliation goes by names, and frames that moved away are not a failure."""
from __future__ import annotations

import importlib.util
import pathlib
import sys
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

    def test_a_python_without_docx_fails_the_docx_item_instead_of_skipping_it(self):
        self.episode('1-1 客厅 日 内\n人物：甲\n甲：好\n')
        (self.root / 'final' / '第1集.docx').write_bytes(b'x')
        self.m.docx_paras = lambda path: None
        _, s, bad = self.m.stat(str(self.root), 1)
        self.assertIn('md↔docx 没核（本机 python 没有 docx）', bad)
        self.assertNotIn('本机 python 没有 docx，md↔docx 未核', s['review'])


class Report(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.root = pathlib.Path(self.tmp.name)
        for d in ('episodes', 'frames', 'final', 'qa'):
            (self.root / d).mkdir()
        self.m = load()
        self.text = '1-1 客厅 日 内\n人物：甲\n▲甲站着。\n甲：你好吗\n'
        (self.root / 'episodes' / '第1集.md').write_text(self.text, encoding='utf-8')
        (self.root / 'final' / '第1集.docx').write_bytes(b'x')
        self.m.docx_paras = lambda path: [l for l in self.text.splitlines() if l.strip()]

    def tearDown(self):
        self.tmp.cleanup()

    def run_main(self):
        import contextlib
        import io
        buffer = io.StringIO()
        sys.argv = ['accept_stat.py', str(self.root)]
        with contextlib.redirect_stdout(buffer):
            code = self.m.main()
        return code, buffer.getvalue().splitlines()

    def frames_and_record(self):
        folder = self.root / 'frames' / '0001'
        folder.mkdir()
        (folder / 'f0001.jpg').write_bytes(b'x')
        (self.root / 'frames' / '第1集-逐帧记录.md').write_text('| 帧文件 | 画面 |\n| --- | --- |\n| f0001.jpg | a |\n', encoding='utf-8')

    def test_the_first_line_says_what_this_version_removed_and_added(self):
        self.frames_and_record()
        _, lines = self.run_main()
        self.assertIn('v1.5 移除：', lines[0])
        self.assertIn('新增：', lines[0])

    def test_all_ok_is_printed_only_when_every_required_item_really_ran_and_passed(self):
        self.frames_and_record()
        code, lines = self.run_main()
        self.assertEqual(code, 0)
        self.assertTrue(lines[-1].startswith('ALL OK'))

    def test_frames_that_could_not_be_checked_are_listed_and_the_last_line_is_not_all_ok(self):
        (self.root / 'frames' / '第1集-逐帧记录.md').write_text('| 帧文件 | 画面 |\n| --- | --- |\n| f0001.jpg | a |\n', encoding='utf-8')
        code, lines = self.run_main()
        self.assertEqual(code, 0)
        self.assertFalse(any(l.startswith('ALL OK') for l in lines))
        self.assertTrue(lines[-1].startswith('未全部检查'))
        self.assertTrue(any(l.startswith('未检查：帧对账 1 集') for l in lines))

    def test_without_docx_the_last_line_is_fail_and_a_command_to_run_is_given(self):
        self.frames_and_record()
        self.m.docx_paras = lambda path: None
        self.m.docx_python = lambda: '/opt/muse/cloud/runtime/primary-runtime-9/dependencies/python/bin/python3'
        code, lines = self.run_main()
        self.assertEqual(code, 1)
        self.assertTrue(lines[-1].startswith('FAIL'))
        self.assertTrue(any('primary-runtime-9' in l and 'accept_stat.py' in l for l in lines))

    def test_the_whole_episode_column_counts_letters_and_numbers_and_no_punctuation(self):
        import unicodedata
        self.frames_and_record()
        _, lines = self.run_main()
        row = next(l for l in lines if l.startswith('1 '))
        expected = len([c for c in self.text if unicodedata.category(c)[0] in 'LN'])
        self.assertIn(f'{expected:>5}', row)
        self.assertGreater(expected, len([c for c in self.text if chr(0x4e00) <= c <= chr(0x9fff)]))   # the scene numbers count now

    def test_the_count_basis_is_stated_and_a_latin_word_or_a_number_is_a_character_but_a_comma_is_not(self):
        self.assertEqual(self.m.chars('5G，A股。 "你好"！'), 6)          # 5 G A 股 你 好
        self.assertEqual(self.m.chars('，。！？……'), 0)
        self.frames_and_record()
        _, lines = self.run_main()
        self.assertTrue(lines[0].startswith('口径 v1.6'))
        self.assertIn('字数（不含标点）', lines[0])

    def test_a_python_without_docx_runs_the_script_again_under_the_runtime_python_once(self):
        calls = []
        real_import = __builtins__['__import__'] if isinstance(__builtins__, dict) else __builtins__.__import__

        def no_docx(name, *args, **kwargs):
            if name == 'docx':
                raise ImportError(name)
            return real_import(name, *args, **kwargs)
        import builtins
        self.m.docx_python = lambda: '/runtime/bin/python3'
        self.m.os.execv = lambda path, argv: calls.append((path, argv))
        script = self.root / 'accept_stat.py'
        script.write_text('x', encoding='utf-8')
        saved = (sys.argv, builtins.__import__)
        try:
            builtins.__import__ = no_docx
            sys.argv = [str(script), '/some/drama']
            self.m.os.environ.pop('ACCEPT_STAT_REEXEC', None)
            self.m.maybe_reexec()
            self.m.maybe_reexec()
        finally:
            sys.argv, builtins.__import__ = saved
            self.m.os.environ.pop('ACCEPT_STAT_REEXEC', None)
        self.assertEqual(calls, [('/runtime/bin/python3', ['/runtime/bin/python3', str(script), '/some/drama'])])


if __name__ == '__main__':
    unittest.main()
