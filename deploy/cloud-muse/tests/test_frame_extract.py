"""frame_extract: cut frames from the source video at their own time, and check frames against the source video."""
from __future__ import annotations

import importlib.util
import json
import pathlib
import shutil
import subprocess
import sys
import tempfile
import unittest

TEAM = pathlib.Path(__file__).resolve().parents[1] / 'team'
FFMPEG = shutil.which('ffmpeg')
W, H = 270, 480


def load():
    sys.path.insert(0, str(TEAM))
    spec = importlib.util.spec_from_file_location('frame_extract_under_test', TEAM / 'frame_extract.py')
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def ppm(path: pathlib.Path, grey: int, stripes: bool) -> None:
    rows = []
    for y in range(H):
        if stripes and 336 <= y < 352:
            row = bytes(v for x in range(W) for v in ((255,) * 3 if (x // 4) % 2 == 0 else (10,) * 3))
        else:
            row = bytes((grey, grey, grey) * W)
        rows.append(row)
    path.write_bytes(b'P6\n%d %d\n255\n' % (W, H) + b''.join(rows))


def make_video(folder: pathlib.Path, target: pathlib.Path) -> None:
    """Eight pictures at two a second: each its own grey level, the odd ones with subtitle-like stripes."""
    for i in range(8):
        ppm(folder / f'{i:02d}.ppm', 20 + 28 * i, stripes=i % 2 == 1)
    subprocess.run([FFMPEG, '-v', 'error', '-y', '-framerate', '2', '-i', str(folder / '%02d.ppm'), '-c:v', 'mpeg4', '-q:v', '2',
                    '-pix_fmt', 'yuv420p', str(target)], check=True)


@unittest.skipUnless(FFMPEG, 'ffmpeg is needed to make the test video')
class FrameExtract(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.root = pathlib.Path(self.tmp.name) / 'drama-1'
        for d in ('原片', 'frames'):
            (self.root / d).mkdir(parents=True)
        self.work = pathlib.Path(self.tmp.name) / 'ppm'
        self.work.mkdir()
        make_video(self.work, self.root / '原片' / '0001.mp4')
        self.m = load()

    def tearDown(self):
        self.tmp.cleanup()
        sys.path.remove(str(TEAM))

    def cut_frames(self, times):
        folder = self.root / 'frames' / '0001'
        folder.mkdir(exist_ok=True)
        names = []
        for n, t in enumerate(times, 1):
            name = f'f{n:04d}.jpg'
            self.assertTrue(self.m.cut(str(self.root / '原片' / '0001.mp4'), t, str(folder / name), 240))
            names.append(name)
        return names

    def record(self, rows):
        lines = '| 帧号 | 时间码 | 画面 | 字幕 |\n| --- | --- | --- | --- |\n' + '\n'.join(rows) + '\n'
        (self.root / 'frames' / '第1集-逐帧记录.md').write_text('# 逐帧记录\n\n' + lines, encoding='utf-8')

    def run_verify(self, **kw):
        import contextlib
        import io
        out = io.StringIO()
        with contextlib.redirect_stdout(out):
            code = self.m.verify(str(self.root), 1, kw.get('sample', 12), self.m.FOUND, 0.8, kw.get('as_json', False))
        return code, out.getvalue()

    def test_extract_every_n_seconds_names_each_frame_by_its_time(self):
        code = self.m.extract(str(self.root), 1, None, 1.0, 240, False)
        self.assertEqual(code, 0)
        names = sorted(p.name for p in (self.root / 'frames' / '第1集').iterdir())
        self.assertEqual(names, ['f0000.50.jpg', 'f0001.50.jpg', 'f0002.50.jpg', 'f0003.50.jpg'])

    def test_extract_logs_whether_the_subtitle_band_holds_text(self):
        code = self.m.extract(str(self.root), 1, [0.0, 0.5], None, 240, False)
        self.assertEqual(code, 0)
        log = (self.root / 'frames' / '第1集-抽帧日志.tsv').read_text(encoding='utf-8').splitlines()
        self.assertEqual(log[0], '时刻（秒）\t文件\t字幕带得分\t含字幕带')
        flags = {line.split('\t')[1]: line.split('\t')[3] for line in log[1:]}
        self.assertEqual(flags, {'f0000.00.jpg': '无', 'f0000.50.jpg': '有'})

    def test_extract_never_touches_an_episode_that_already_has_frames_unless_it_is_a_repair(self):
        self.m.extract(str(self.root), 1, None, 2.0, 240, False)
        before = {p.name: p.read_bytes() for p in (self.root / 'frames' / '第1集').iterdir()}
        self.assertEqual(self.m.extract(str(self.root), 1, None, 1.0, 240, False), 2)
        self.assertEqual({p.name: p.read_bytes() for p in (self.root / 'frames' / '第1集').iterdir()}, before)
        self.assertEqual(self.m.extract(str(self.root), 1, [1.5], None, 240, True), 0)
        self.assertEqual({p.name: p.read_bytes() for p in (self.root / 'frames' / '第1集').iterdir()}, before)
        self.assertTrue((self.root / 'frames' / '第1集-返修抽帧' / 'f0001.50.jpg').exists())
        self.assertTrue((self.root / 'frames' / '第1集-抽帧日志-返修.tsv').exists())

    def test_extract_refuses_an_episode_whose_frames_are_in_another_folder_naming(self):
        self.cut_frames([0.0, 1.0])
        before = sorted(str(p.relative_to(self.root)) for p in (self.root / 'frames').rglob('*'))
        self.assertEqual(self.m.extract(str(self.root), 1, None, 1.0, 240, False), 2)
        self.assertEqual(sorted(str(p.relative_to(self.root)) for p in (self.root / 'frames').rglob('*')), before)
        self.assertEqual(self.m.extract(str(self.root), 1, [1.5], None, 240, True), 0)
        self.assertTrue((self.root / 'frames' / '第1集-返修抽帧' / 'f0001.50.jpg').exists())
        self.assertEqual(sorted(p.name for p in (self.root / 'frames' / '0001').iterdir()), ['f0001.jpg', 'f0002.jpg'])

    def test_extract_without_the_source_video_says_where_to_get_it(self):
        (self.root / '原片' / '0001.mp4').unlink()
        self.assertEqual(self.m.extract(str(self.root), 1, None, 1.0, 240, False), 2)

    def test_verify_passes_frames_that_are_the_video_at_a_recorded_time(self):
        self.cut_frames([0.0, 1.0, 2.0, 3.0])
        self.record([f'| {n:04d} | 00:0{t}.000 | 画面 | — |' for n, t in enumerate((0, 1, 2, 3), 1)])
        code, out = self.run_verify()
        self.assertEqual(code, 0, out)
        self.assertIn('有问题 0 张', out)

    def test_verify_does_not_pair_a_row_with_a_file_by_its_frame_number(self):
        # 帧号 is a row number of a record that merges sweep frames and cut frames by time; the files are F####/c### named
        folder = self.root / 'frames' / '0001'
        folder.mkdir()
        for name, t in (('F0001.jpg', 0.0), ('c001.jpg', 1.0), ('F0002.jpg', 2.0), ('c002.jpg', 3.0)):
            self.assertTrue(self.m.cut(str(self.root / '原片' / '0001.mp4'), t, str(folder / name), 240))
        self.record(['| 0001 | 00:00.000 | 画面 | — |', '| 0002 | 00:01.000 | 画面 | — |', '| 0003 | 00:02.000 | 画面 | — |', '| 0004 | 00:03.000 | 画面 | — |'])
        code, out = self.run_verify()
        self.assertEqual(code, 0, out)

    def test_verify_lists_a_picture_whose_moment_has_no_row_near_it_and_gives_the_nearest_recorded_time(self):
        self.cut_frames([0.0, 1.0, 2.0, 3.0])
        self.record(['| 0001 | 00:00.000 | 画面 | — |', '| 0002 | 00:01.000 | 画面 | — |', '| 0003 | 00:03.000 | 画面 | — |', '| 0004 | 00:03.000 | 画面 | — |'])
        code, out = self.run_verify()
        self.assertEqual(code, 1)
        self.assertIn('f0003.jpg', out)
        self.assertIn('记录里没有 2.0 秒附近的行', out)
        self.assertIn('只列出来，不自动改记录', out)
        self.assertNotIn('应为', out)

    def test_verify_counts_a_picture_found_nowhere_in_the_video_but_does_not_call_it_a_problem(self):
        self.cut_frames([0.0, 1.0, 2.0])
        ppm(self.work / 'other.ppm', 250, stripes=False)
        subprocess.run([FFMPEG, '-v', 'error', '-y', '-i', str(self.work / 'other.ppm'), '-vf', 'scale=240:-2', str(self.root / 'frames' / '0001' / 'f0003.jpg')], check=True)
        self.record(['| 0001 | 00:00.000 | 画面 | — |', '| 0002 | 00:01.000 | 画面 | — |', '| 0003 | 00:02.000 | 画面 | — |'])
        code, out = self.run_verify()
        self.assertEqual(code, 0, out)
        self.assertIn('没找到 1 张', out)

    def test_verify_says_the_pictures_may_not_be_this_episodes_when_most_are_not_found(self):
        folder = self.root / 'frames' / '0001'
        folder.mkdir()
        ppm(self.work / 'other.ppm', 250, stripes=False)
        for n in (1, 2, 3):
            subprocess.run([FFMPEG, '-v', 'error', '-y', '-i', str(self.work / 'other.ppm'), '-vf', 'scale=240:-2', str(folder / f'f{n:04d}.jpg')], check=True)
        self.record(['| 0001 | 00:00.000 | 画面 | — |', '| 0002 | 00:01.000 | 画面 | — |', '| 0003 | 00:02.000 | 画面 | — |'])
        code, out = self.run_verify()
        self.assertEqual(code, 1)
        self.assertIn('可能不是这一集的', out)

    def test_verify_picks_the_same_pictures_each_run_and_never_changes_a_file(self):
        self.cut_frames([0.0, 0.5, 1.0, 1.5, 2.0, 2.5])
        self.record([f'| {n:04d} | 00:{int(t):02d}.{int(t % 1 * 1000):03d} | 画面 | — |' for n, t in enumerate((0, 0.5, 1, 1.5, 2, 2.5), 1)])
        before = {str(p): p.read_bytes() for p in self.root.rglob('*') if p.is_file()}
        first = self.run_verify(sample=3, as_json=True)[1]
        self.assertEqual(self.run_verify(sample=3, as_json=True)[1], first)
        self.assertEqual({str(p): p.read_bytes() for p in self.root.rglob('*') if p.is_file()}, before)
        self.assertEqual(json.loads(first)['sampled'], 3)

    def test_verify_leaves_out_pictures_that_are_not_whole_frames(self):
        self.cut_frames([0.0, 1.0, 2.0])
        bands = self.root / 'frames' / '0001' / 'bands'
        bands.mkdir()
        for n in range(1, 6):
            subprocess.run([FFMPEG, '-v', 'error', '-y', '-i', str(self.work / '03.ppm'), '-vf', 'crop=270:60:0:340,scale=240:-2', str(bands / f'b{n:04d}.jpg')], check=True)
        self.record(['| 0001 | 00:00.000 | 画面 | — |', '| 0002 | 00:01.000 | 画面 | — |', '| 0003 | 00:02.000 | 画面 | — |'])
        code, out = self.run_verify(as_json=True)
        self.assertEqual(code, 0, out)
        self.assertEqual(json.loads(out)['sampled'], 3)

    def test_jpeg_size_reads_the_header(self):
        self.cut_frames([0.0])
        self.assertEqual(self.m.jpeg_size(str(self.root / 'frames' / '0001' / 'f0001.jpg')), (240, 426))
        (self.root / 'x.jpg').write_bytes(b'not a jpeg')
        self.assertIsNone(self.m.jpeg_size(str(self.root / 'x.jpg')))

    def test_refine_finds_the_moment_whose_frame_looks_most_like_the_picture(self):
        picture = bytes([48] * 20)
        grab = lambda t: bytes([max(0, min(255, round(t * 100)))] * 20)
        self.assertAlmostEqual(self.m.refine(picture, None, 0.88, grab=grab), 0.48, places=2)

    def test_band_differs_only_when_every_nearby_source_frame_disagrees_with_the_picture(self):
        self.assertTrue(self.m.band_differs(10, [500, 480]))
        self.assertFalse(self.m.band_differs(10, [500, 12]))
        self.assertTrue(self.m.band_differs(400, [9, 10]))
        self.assertFalse(self.m.band_differs(400, [9, 420]))
        self.assertFalse(self.m.band_differs(80, [9, 10]))
        self.assertFalse(self.m.band_differs(None, [9]))
        self.assertFalse(self.m.band_differs(10, [None]))

    def subtitle_video(self):
        """25 fps, 60 frames, the picture changes every frame, subtitle-like stripes on frames 10-40 (0.4 to 1.6 s) only."""
        mp4 = self.root / '原片' / '0001.mp4'
        for n in range(60):
            ppm(self.work / f'g{n:02d}.ppm', 20 + 3 * n, stripes=10 <= n <= 40)
        subprocess.run([FFMPEG, '-v', 'error', '-y', '-framerate', '25', '-i', str(self.work / 'g%02d.ppm'), '-c:v', 'mpeg4', '-q:v', '2',
                        '-pix_fmt', 'yuv420p', str(mp4)], check=True)
        (self.root / 'frames' / '0001').mkdir(exist_ok=True)
        return mp4

    def test_verify_does_not_flag_a_picture_on_the_frame_just_after_a_subtitle_goes(self):
        mp4 = self.subtitle_video()
        picture = self.root / 'frames' / '0001' / 'f0001.jpg'
        self.assertTrue(self.m.cut(str(mp4), 1.68, str(picture), 240))
        self.assertGreaterEqual(self.m.band_score(str(mp4), 1.5), 100)
        self.assertLess(self.m.band_score(str(picture)), 60)
        self.record(['| 0001 | 00:01.680 | 画面 | — |'])
        code, out = self.run_verify(as_json=True)
        self.assertEqual(code, 0, out)
        self.assertEqual(json.loads(out)['problems'], 0)

    def test_verify_lists_a_frame_that_lost_the_subtitle_band_in_the_middle_of_a_subtitle(self):
        mp4 = self.subtitle_video()
        ppm(self.work / 'plain.ppm', 20 + 3 * 30, stripes=False)
        subprocess.run([FFMPEG, '-v', 'error', '-y', '-i', str(self.work / 'plain.ppm'), '-vf', 'scale=240:-2', str(self.root / 'frames' / '0001' / 'f0001.jpg')], check=True)
        self.record(['| 0001 | 00:01.200 | 画面 | — |'])
        code, out = self.run_verify()
        self.assertEqual(code, 1, out)
        self.assertIn('原片这一刻字幕带里有字，帧图里没有', out)

    def test_verify_without_a_video_or_a_record_cannot_check(self):
        (self.root / '原片' / '0001.mp4').unlink()
        code, _ = self.run_verify()
        self.assertEqual(code, 2)


if __name__ == '__main__':
    unittest.main()
