"""suspect_frames: pictures found by frame number, why a picture is missing, numbers about 回帧核对.md, the list fingerprint,
cut points the record head declares, and the rows the table gives no picture name for (feedback d9d06c7d, ec06cae5, acc7feb8, c5934d5c)."""
from __future__ import annotations

import argparse
import contextlib
import importlib.util
import io
import json
import pathlib
import sys
import tempfile
import unittest

TEAM = pathlib.Path(__file__).resolve().parents[1] / 'team'


def load(name='suspect_frames'):
    sys.path.insert(0, str(TEAM))
    spec = importlib.util.spec_from_file_location(name + '_under_test', TEAM / (name + '.py'))
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


# a record whose table has frame numbers and times but no picture names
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


class Base(unittest.TestCase):
    names = None   # picture names for episode 1; None = no pictures

    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.root = pathlib.Path(self.tmp.name) / 'drama-1'
        for d in ('frames', 'episodes', 'outline', 'qa'):
            (self.root / d).mkdir(parents=True)
        (self.root / 'frames' / '第1集-逐帧记录.md').write_text(RECORD, encoding='utf-8')
        (self.root / 'episodes' / '第1集.md').write_text('1-1 客厅 日 内\n人物：周子彻、程嘉穗\n▲周子彻站着。\n', encoding='utf-8')
        (self.root / 'outline' / '人物表.json').write_text(json.dumps({'characters': [
            {'name': '周子彻', 'aliases': []}, {'name': '程嘉穗', 'aliases': []}]}), encoding='utf-8')
        if self.names is not None:
            (self.root / 'frames' / '0001').mkdir()
            for name in self.names:
                (self.root / 'frames' / '0001' / name).write_bytes(b'x')
        self.m = load()

    def tearDown(self):
        self.tmp.cleanup()
        sys.path.remove(str(TEAM))

    def result(self):
        return self.m.must_check(str(self.root), set())

    def run_main(self, **options):
        args = argparse.Namespace(drama=str(self.root), ep=[], verify=True, json=False, no_save=False, **options)
        out = io.StringIO()
        with contextlib.redirect_stdout(out):
            code = self.m.main_must_check(args)
        return code, out.getvalue()


class LocateByNumber(Base):
    names = [f'f{n:03d}_{t:07.2f}_s.jpg' for n, t in zip(range(1, 7), (0.5, 2, 4, 6, 8, 10))]

    def test_a_picture_named_with_a_frame_number_and_a_time_is_found_by_the_number(self):
        frames = self.result()[0]['frames']
        self.assertTrue(frames)
        self.assertTrue(all(x['image'] for x in frames), [x['frame'] for x in frames if not x['image']])
        self.assertTrue(all(x['why'] is None for x in frames))

    def test_the_last_line_counts_the_pictures_found(self):
        _code, out = self.run_main()
        last = out.rstrip().splitlines()[-1]
        self.assertRegex(last, r'图命中 (\d+)/\1 帧')


class LocateIgnoresCaseAndPadding(Base):
    names = [f'F{n:05d}.jpg' for n in range(1, 7)]

    def test_f0001_and_F00001_are_the_same_frame(self):
        band = load('subtitle_band_check')
        index = band.frame_index(str(self.root), 1)
        self.assertEqual(pathlib.Path(band.locate(str(self.root), 1, {'jpg': 'f0001.jpg', 'number': None, 'time': 0.5}, index)).name, 'F00001.jpg')
        self.assertEqual(band.frame_key('F00001.jpg'), band.frame_key('f001_0000.00_s.jpg'))
        self.assertIsNone(band.frame_key('f0000.50.jpg'))   # a time in the name, not a frame number

    def test_another_letter_is_another_frame(self):
        band = load('subtitle_band_check')
        index = band.frame_index(str(self.root), 1)
        self.assertIsNone(band.locate(str(self.root), 1, {'jpg': 'c0001.jpg', 'number': None, 'time': None}, index))


class WhyThePictureIsMissing(unittest.TestCase):
    def test_no_pictures_at_all_and_pictures_with_other_names_are_told_apart(self):
        for names, why in ((None, 'no_pictures'), (['x9.jpg'], 'name_mismatch')):
            class Case(Base):
                pass
            Case.names = names
            case = Case('result')
            case.setUp()
            try:
                frames = case.result()[0]['frames']
                self.assertTrue(frames and all(x['image'] is None and x['why'] == why for x in frames), (names, frames))
                _code, out = case.run_main()
                self.assertIn(f'无图的帧 {len(frames)} 帧', out)
                self.assertIn({'no_pictures': '这一集根本没有图', 'name_mismatch': '名字对不上'}[why], out)
            finally:
                case.tearDown()


class ReviewNumbers(Base):
    names = [f'f{n:04d}.jpg' for n in range(1, 7)]

    def write_review(self, text):
        (self.root / 'qa' / '第1集-回帧核对.md').write_text(text, encoding='utf-8')

    def frames(self):
        return [x['frame'].replace('.jpg', '') for x in self.result()[0]['frames']]

    def test_a_table_is_counted_by_its_first_column_and_a_frame_in_prose_is_not(self):
        names = self.frames()
        rows = '\n'.join(f'| {n}.jpg | 0.5 | 记录原文 | 对：画面是客厅，周子彻穿西装站着 |' for n in names[:-1])
        self.write_review(f'# 回帧核对\n\n| 帧 | 秒 | 记录原文 | 结论 |\n|---|---|---|---|\n{rows}\n\n顺便说一下 {names[-1]}.jpg 也看了。\n')
        data = self.m.review_data(str(self.root), self.result())
        self.assertEqual((data['needed'], data['exact']), (len(names), len(names) - 1))
        # the old check is the substring one: the frame named in prose still counts there
        self.assertEqual(self.m.verify_review(str(self.root), self.result()), {})

    def test_identical_seen_text_and_empty_verdicts_are_counted_not_failed(self):
        names = self.frames()
        self.write_review('| 帧 | 秒 | 记录写的 | 实看 | 判定 |\n|---|---|---|---|---|\n'
                          f'| {names[0]} | 0.5 | 周子彻站在客厅 | 周子彻站在客厅 | 对 |\n'
                          f'| {names[1]} | 2 | 程嘉穗进门 | 程嘉穗提着浅色包走进客厅，穿米色外套 | 改：加上衣着 |\n'
                          f'| {names[2]} | 4 | 他回头 | 周子彻回头看程嘉穗 |  |\n')
        data = self.m.review_data(str(self.root), self.result())
        self.assertEqual((data['identical'], data['says_nothing']), (1, 2))
        self.assertTrue(data['examples'])
        _code, out = self.run_main()
        self.assertIn('只报数，不判', out)
        self.assertIn('1 行「实看」与「记录写的」逐字相同', out)

    def test_a_file_without_known_columns_or_without_a_file_is_unread_not_an_error(self):
        names = self.frames()
        self.assertEqual(self.m.review_data(str(self.root), self.result())['unread'], [1])
        self.write_review('每帧都看过了，没问题。\n' + '\n'.join(names))
        data = self.m.review_data(str(self.root), self.result())
        self.assertEqual(data['unread'], [1])
        _code, out = self.run_main()
        self.assertIn('没认出固定列', out)


class ListFingerprint(Base):
    names = [f'f{n:04d}.jpg' for n in range(1, 7)]

    def test_same_list_same_fingerprint_and_a_changed_record_is_said_out_loud(self):
        _code, first = self.run_main()
        self.assertIn('这是第一次记录', first)
        _code, second = self.run_main()
        self.assertIn('和上次相同', second)
        record = self.root / 'frames' / '第1集-逐帧记录.md'
        record.write_text(RECORD.replace('| 换场 |', '| 走廊 |'), encoding='utf-8')
        _code, third = self.run_main()
        self.assertIn('和上次不同', third)
        self.assertIn('上次', third)
        self.assertTrue((self.root / 'work' / '证据-suspect_frames-清单指纹.json').exists())

    def test_no_save_keeps_the_last_fingerprint(self):
        self.run_main()
        args = argparse.Namespace(drama=str(self.root), ep=[], verify=True, json=False, no_save=True)
        with contextlib.redirect_stdout(io.StringIO()):
            self.m.main_must_check(args)
        saved = json.loads((self.root / 'work' / '证据-suspect_frames-清单指纹.json').read_text(encoding='utf-8'))
        self.assertEqual(saved['fingerprint'], self.m.list_fingerprint(self.result()))


class DeclaredCuts(Base):
    names = [f'f{n:04d}.jpg' for n in range(1, 7)]

    def test_cut_points_named_in_the_record_head_count_whatever_the_change_column_says(self):
        record = self.root / 'frames' / '第1集-逐帧记录.md'
        without = {x['line'] for x in self.result()[0]['frames'] if '换场后' in x['kinds']}
        record.write_text('切点帧：0003、0005\n\n' + RECORD.replace('| 换场 |', '| 走廊 |'), encoding='utf-8')
        found = {x['frame'] for x in self.result()[0]['frames'] if '换场后' in x['kinds']}
        self.assertEqual(found, {'f0003.jpg', 'f0005.jpg'})
        self.assertTrue(without)


class RowsWithoutPictureNames(Base):
    names = [f'f{n:04d}.jpg' for n in range(1, 5)]   # frames 5 and 6 have no picture on disk

    def test_rows_with_a_number_are_matched_to_a_picture_and_the_rest_are_counted(self):
        eps = self.m.load(str(self.root))
        self.assertEqual(len(eps[1]), 4)
        self.assertEqual(self.m.GAPS, {'matched': 4, 'unmatched': 2, 'skipped': 0})

    def test_the_first_lines_say_how_many_rows_could_not_be_used(self):
        out = io.StringIO()
        with contextlib.redirect_stdout(out):
            sys.argv = ['suspect_frames.py', str(self.root)]
            self.m.main()
        self.assertIn('2 行无图可对位', out.getvalue())
        self.assertIn('0 行已跳过', out.getvalue())


if __name__ == '__main__':
    unittest.main()
