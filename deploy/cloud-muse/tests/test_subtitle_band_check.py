"""Subtitle-band self-check: a frame record row that says "no subtitle" is checked against its picture's subtitle band.

Pictures are drawn here as PPM files (grey ground, an optional stripe pattern in the band where subtitle letters would sit)
and converted to JPEG with ffmpeg, so no fonts are needed.
"""
from __future__ import annotations

import importlib.util
import os
import pathlib
import shutil
import subprocess
import tempfile
import unittest

SOURCE = pathlib.Path(__file__).resolve().parents[1] / 'team' / 'subtitle_band_check.py'
FFMPEG = shutil.which('ffmpeg')
W, H = 270, 480


def load():
    spec = importlib.util.spec_from_file_location('subtitle_band_check_under_test', SOURCE)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def draw(path: pathlib.Path, band_at: float | None) -> None:
    """A grey picture; band_at is the height fraction where light and dark stripes stand, None for a plain picture."""
    rows = []
    for y in range(H):
        if band_at is not None and int(H * band_at) <= y < int(H * band_at) + 16:
            row = bytes(v for x in range(W) for v in ((255,) * 3 if (x // 3) % 2 == 0 else (10,) * 3))
        else:
            row = bytes((110, 110, 110) * W)
        rows.append(row)
    ppm = path.with_suffix('.ppm')
    ppm.write_bytes(b'P6\n%d %d\n255\n' % (W, H) + b''.join(rows))
    subprocess.run([FFMPEG, '-v', 'error', '-y', '-i', str(ppm), '-q:v', '2', str(path)], check=True)
    ppm.unlink()


def table(header: str, rows: list[str]) -> str:
    cells = header.count('|') - 1
    return header + '\n|' + ' --- |' * cells + '\n' + '\n'.join(rows) + '\n'


@unittest.skipUnless(FFMPEG, 'ffmpeg is needed to make the test pictures')
class SubtitleBandCheck(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.root = pathlib.Path(self.tmp.name) / 'drama-100'
        (self.root / 'frames').mkdir(parents=True)
        (self.root / 'qa').mkdir()
        self.m = load()

    def tearDown(self):
        self.tmp.cleanup()

    def frame(self, ep: int, name: str, band_at: float | None, folder: str | None = None) -> None:
        folder_path = self.root / 'frames' / (folder or f'{ep:04d}')
        folder_path.mkdir(parents=True, exist_ok=True)
        draw(folder_path / name, band_at)

    def record(self, ep: int, text: str) -> None:
        (self.root / 'frames' / f'第{ep}集-逐帧记录.md').write_text('# 逐帧记录\n\n' + text, encoding='utf-8')

    def run_check(self, eps=None, times=False):
        return self.m.check(str(self.root), eps, 100, 60, times)

    def test_column_layout_flags_a_none_row_whose_band_has_text(self):
        rows = []
        for n in range(1, 7):
            self.frame(1, f'f{n:04d}.jpg', 0.70)
            rows.append(f'| {n:04d} | 00:0{n}.000 | 某人说话 | 一句台词 |')
        for n in range(7, 11):
            self.frame(1, f'f{n:04d}.jpg', None)
            rows.append(f'| {n:04d} | 00:{n:02d}.000 | 空镜 | — |')
        self.frame(1, 'f0011.jpg', 0.70)
        rows.append('| 0011 | 00:11.000 | 某人说话 | — |')
        self.record(1, table('| 帧号 | 时间码 | 画面 | 字幕 |', rows))
        report, code = self.run_check([1])
        entry = report['episodes'][0]
        self.assertEqual(code, 1)
        self.assertEqual([i['frame'] for i in entry['suspected']], ['f0011.jpg'])
        self.assertEqual(entry['checked'], 5)
        self.assertEqual(report['band_learned_from'], 6)

    def test_plain_none_rows_pass(self):
        rows = []
        for n in range(1, 7):
            self.frame(1, f'f{n:04d}.jpg', 0.70)
            rows.append(f'| {n:04d} | 00:0{n}.000 | 某人说话 | 一句台词 |')
        for n in range(7, 12):
            self.frame(1, f'f{n:04d}.jpg', None)
            rows.append(f'| {n:04d} | 00:{n:02d}.000 | 空镜 | 无 |')
        self.record(1, table('| 帧号 | 时间码 | 画面 | 字幕 |', rows))
        report, code = self.run_check([1])
        self.assertEqual(code, 0)
        self.assertEqual(report['episodes'][0]['checked'], 5)

    def test_band_is_learned_from_the_rows_that_have_subtitles(self):
        rows = []
        for n in range(1, 7):
            self.frame(1, f'f{n:04d}.jpg', 0.45)
            rows.append(f'| {n:04d} | 00:0{n}.000 | 某人说话 | 一句台词 |')
        self.frame(1, 'f0007.jpg', 0.45)
        rows.append('| 0007 | 00:07.000 | 某人说话 | — |')
        self.record(1, table('| 帧号 | 时间码 | 画面 | 字幕 |', rows))
        report, code = self.run_check([1])
        self.assertEqual(code, 1)
        self.assertAlmostEqual(report['band'][0], 0.45 + 16 / H / 2 - 0.10, delta=0.03)

    def test_remark_layout_with_jpg_names_in_a_second_folder(self):
        rows = []
        for n, at in enumerate((None, None, 0.70)):
            name = f'f000{n}.50.jpg'
            self.frame(2, name, at, folder='第2集')
            rows.append(f'| 0.{n}0s | {name} | 画面 | 切点补帧。无字幕 |')
        self.record(2, table('| 时间码 | frame 文件 | 画面内容 | 备注 |', rows))
        report, code = self.run_check([2])
        entry = report['episodes'][0]
        self.assertEqual(code, 1)
        self.assertEqual([i['frame'] for i in entry['suspected']], ['f0002.50.jpg'])

    def test_rows_sharing_a_contact_sheet_are_not_checked(self):
        self.frame(3, 'page001.jpg', 0.70)
        rows = [f'| {n}.00 | page001.jpg | 画面 | — |' for n in range(1, 5)]
        self.record(3, table('| 时间码 | 帧文件 | 画面 | 字幕 |', rows))
        report, code = self.run_check([3])
        entry = report['episodes'][0]
        self.assertEqual(entry['sheet_rows'], 4)
        self.assertEqual(entry['checked'], 0)
        self.assertEqual(code, 2)

    def test_a_row_confirmed_in_the_review_file_is_not_reported_again(self):
        rows = []
        for n in range(1, 7):
            self.frame(1, f'f{n:04d}.jpg', 0.70)
            rows.append(f'| {n:04d} | 00:0{n}.000 | 某人说话 | 一句台词 |')
        self.frame(1, 'f0011.jpg', 0.70)
        rows.append('| 0011 | 00:11.000 | 某人说话 | — |')
        self.record(1, table('| 帧号 | 时间码 | 画面 | 字幕 |', rows))
        (self.root / 'qa' / '第1集-字幕带复看.md').write_text('f0011.jpg 确认无字幕：这是片头字，不是台词字幕\n', encoding='utf-8')
        report, code = self.run_check([1])
        self.assertEqual(code, 0)
        self.assertEqual(report['episodes'][0]['suspected'], [])

    def test_a_drama_where_most_none_rows_score_high_is_treated_as_a_watermark(self):
        rows = []
        for n in range(1, 7):
            self.frame(1, f'f{n:04d}.jpg', 0.70)
            rows.append(f'| {n:04d} | 00:0{n}.000 | 某人说话 | 一句台词 |')
        for n in range(7, 31):
            self.frame(1, f'f{n:04d}.jpg', 0.70)
            rows.append(f'| {n:04d} | 00:{n:02d}.000 | 画面 | — |')
        self.record(1, table('| 帧号 | 时间码 | 画面 | 字幕 |', rows))
        report, code = self.run_check([1])
        self.assertEqual(code, 0)
        self.assertTrue(report['watermark_like'])
        self.assertEqual(len(report['episodes'][0]['weak']), 24)

    def test_a_missing_picture_is_not_a_pass(self):
        rows = [f'| {n:04d} | 00:0{n}.000 | 画面 | — |' for n in range(1, 4)]
        self.record(1, table('| 帧号 | 时间码 | 画面 | 字幕 |', rows))
        report, code = self.run_check([1])
        self.assertEqual(report['episodes'][0]['not_checkable'], 3)
        self.assertEqual(code, 2)

    def test_a_record_without_a_subtitle_column_or_remark_is_unreadable_not_passed(self):
        self.frame(1, 'f0001.jpg', None)
        self.record(1, table('| 帧号 | 时间码 | 画面记录 |', ['| 0001 | 00:01.000 | 空镜 |']))
        report, code = self.run_check([1])
        self.assertEqual(code, 2)
        self.assertEqual(report['episodes'][0]['undeclared'], 1)

    def test_a_drama_with_no_none_rows_needs_no_check(self):
        self.frame(1, 'f0001.jpg', 0.70)
        self.record(1, table('| 帧号 | 时间码 | 画面 | 字幕 |', ['| 0001 | 00:01.000 | 某人说话 | 一句台词 |']))
        report, code = self.run_check([1])
        self.assertEqual(code, 0)
        self.assertIn('没有写「无字幕」的行', ''.join(report['notes']))

    def test_time_in_the_record_and_in_the_picture_name_are_compared_on_request(self):
        rows = []
        for n, (name, recorded) in enumerate((('f0001.50.jpg', '1.50s'), ('f0004.00.jpg', '6.20s'))):
            self.frame(1, name, None, folder='第1集')
            rows.append(f'| {recorded} | {name} | 画面 | — |')
        self.record(1, table('| 时间码 | 帧文件 | 画面 | 字幕 |', rows))
        report, code = self.run_check([1], times=True)
        gaps = report['episodes'][0]['time_gaps']
        self.assertEqual(code, 1)
        self.assertEqual([g['frame'] for g in gaps], ['f0004.00.jpg'])
        _, code_without = self.run_check([1], times=False)
        self.assertEqual(code_without, 0)

    def test_a_missing_picture_is_cut_again_from_the_source_video(self):
        (self.root / '原片').mkdir()
        subprocess.run([FFMPEG, '-v', 'error', '-y', '-f', 'lavfi', '-i', f'color=c=gray:s={W}x{H}:d=3:r=5',
                        '-pix_fmt', 'yuv420p', str(self.root / '原片' / '0001.mp4')], check=True)
        rows = [f'| {n:04d} | 00:0{n}.000 | 画面 | — |' for n in range(1, 3)]
        self.record(1, table('| 帧号 | 时间码 | 画面 | 字幕 |', rows))
        report, code = self.run_check([1])
        self.assertEqual(report['episodes'][0]['checked'], 2)
        self.assertEqual(code, 0)


def item(n):
    return {'line': n, 'frame': f'f{n:04d}.jpg', 'time': 1.0 * n, 'score': 120}


def episode(number, suspected=0, weak=0, gaps=0):
    return {'episode': number, 'checked': 10, 'suspected': [item(n) for n in range(suspected)], 'weak': [item(n) for n in range(weak)],
            'not_checkable': 1, 'sheet_rows': 0, 'undeclared': 0,
            'time_gaps': [{'line': n, 'frame': f'f{n}.jpg', 'record_time': 1.0, 'name_time': 2.0} for n in range(gaps)]}


class Totals(unittest.TestCase):
    """The list may be cut; the first line and the totals line never are (feedback ebc40804)."""

    REPORT = {'drama': 'd', 'threshold': 100, 'weak': 60, 'notes': [], 'episodes': [episode(1, 3, 2), episode(2, 0, 4, 1), episode(3)]}

    def test_a_cut_list_still_says_how_many_there_are_and_the_totals_are_exact(self):
        m = load()
        lines = m.text(self.REPORT, 1, 4, saved=('/d/work/证据-subtitle_band_check-20261207.txt', None)).splitlines()
        self.assertEqual(lines[0], '本次列出 5 条，完整 10 条，完整清单见 /d/work/证据-subtitle_band_check-20261207.txt')
        self.assertIn('（还有 5 条没列，加 --max-list 看全部）', lines)
        total = next(l for l in lines if l.startswith('合计：'))
        self.assertEqual(total, '合计：共 3 集｜查 30 行｜疑似 3 条（1 集）｜弱 6 条（2 集）｜检不了 3 行｜时间对不上 1 条')
        self.assertEqual(sum(l.startswith(('   疑似', '   弱')) for l in lines), 4)
        self.assertTrue(lines[-1].startswith('结论：有疑似') and '以「合计」为准' in lines[-1])

    def test_an_uncut_list_has_the_same_counts_and_a_save_failure_or_no_save_is_said(self):
        m = load()
        first = lambda saved: m.text(self.REPORT, 1, 40, saved=saved).splitlines()[0]
        self.assertEqual(first(('/p', None)), '本次列出 10 条，完整 10 条，完整清单见 /p')
        self.assertEqual(first((None, 'Read-only file system')), '本次列出 10 条，完整 10 条，完整清单没能落盘：Read-only file system')
        self.assertEqual(first(None), '本次列出 10 条，完整 10 条，（这次没落盘：加了 --no-save）')

    def test_the_whole_list_is_saved_under_work_and_a_folder_that_cannot_be_made_is_reported(self):
        m = load()
        with tempfile.TemporaryDirectory() as tmp:
            path, reason = m.save_evidence(tmp, 'subtitle_band_check', 'a\nb')
            self.assertIsNone(reason)
            self.assertRegex(path, r'work/证据-subtitle_band_check-\d{8}\.txt$')
            self.assertEqual(pathlib.Path(path).read_text(encoding='utf-8'), 'a\nb\n')
            blocker = pathlib.Path(tmp) / 'file'
            blocker.write_text('x', encoding='utf-8')
            path, reason = m.save_evidence(str(blocker), 'subtitle_band_check', 'a')
            self.assertIsNone(path)
            self.assertTrue(reason)


if __name__ == '__main__':
    unittest.main()
