"""tos_note and the frame checks that use it: pictures archived to TOS are reported as archived, not as lost."""
from __future__ import annotations

import importlib.util
import json
import pathlib
import subprocess
import sys
import tempfile
import unittest

TEAM = pathlib.Path(__file__).resolve().parents[1] / 'team'


def load(name):
    sys.path.insert(0, str(TEAM))
    spec = importlib.util.spec_from_file_location(name + '_under_test', TEAM / (name + '.py'))
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


RECORD = '''| 时间码 | 帧 | 画面 | 字幕 |
| --- | --- | --- | --- |
| 0.50 | f001.jpg | 甲在门口 | — |
| 1.50 | f002.jpg | 乙转身 | — |
'''


def make_drama(root, archived_names=(), marker=False, keep=(), with_frames_dir=True):
    """One episode with a record that names f001.jpg and f002.jpg; `archived_names` are listed in the TOS list,
    `keep` are still on disk."""
    frames = root / 'frames'
    frames.mkdir(parents=True)
    (frames / '第1集-逐帧记录.md').write_text(RECORD, encoding='utf-8')
    folder = frames / '0001'
    if with_frames_dir:
        folder.mkdir()
        for name in keep:
            (folder / name).write_bytes(b'x')
        if marker:
            (folder / '已归档到TOS.txt').write_text('已归档\n', encoding='utf-8')
    if archived_names:
        files = [{'path': f'{root}/frames/0001/{name}', 'key': f'k/{name}', 'size': 1, 'md5': 'm', 'sha256': 's'}
                 for name in archived_names]
        files.append({'path': f'{root}/原片/0001.mp4', 'key': 'k/0001.mp4', 'size': 1, 'md5': 'm', 'sha256': 's'})
        (root / '媒体-已移到TOS.json').write_text(json.dumps(
            {'drama': 'd', 'work_id': '1', 'folder': 'd-1', 'moved_at': '2026-12-08T10:19:12+08:00', 'by': '运维', 'files': files},
            ensure_ascii=False), encoding='utf-8')


def run_verify(root):
    done = subprocess.run([sys.executable, str(TEAM / 'verify_frames.py'), str(root), '--only', '1'],
                          capture_output=True, text=True)
    return done.returncode, done.stdout


class TosNoteTest(unittest.TestCase):
    def test_archived_counts_the_pictures_of_the_episode(self):
        tos = load('tos_note')
        with tempfile.TemporaryDirectory() as tmp:
            root = pathlib.Path(tmp) / 'd-1'
            make_drama(root, archived_names=['f001.jpg', 'f002.jpg'])
            entry = tos.archived(str(root), 1)
            self.assertEqual(entry['count'], 2)
            self.assertEqual(entry['names'], {'f001.jpg', 'f002.jpg'})
            self.assertEqual(entry['moved_at'], '2026-12-08 10:19')
            self.assertIn('不是丢失', tos.note(entry))
            self.assertIn('2 张', tos.note(entry))
            self.assertIsNone(tos.archived(str(root), 2))

    def test_the_video_in_the_list_is_not_a_frame(self):
        tos = load('tos_note')
        with tempfile.TemporaryDirectory() as tmp:
            root = pathlib.Path(tmp) / 'd-1'
            make_drama(root, archived_names=['f001.jpg'])
            self.assertEqual(tos.archived(str(root), 1)['count'], 1)

    def test_marker_file_alone_counts_without_a_list(self):
        tos = load('tos_note')
        with tempfile.TemporaryDirectory() as tmp:
            root = pathlib.Path(tmp) / 'd-1'
            make_drama(root, marker=True)
            entry = tos.archived(str(root), 1)
            self.assertIsNotNone(entry)
            self.assertIsNone(entry['count'])
            self.assertIn('已归档到TOS.txt', tos.note(entry))

    def test_no_list_and_no_marker_is_none(self):
        tos = load('tos_note')
        with tempfile.TemporaryDirectory() as tmp:
            root = pathlib.Path(tmp) / 'd-1'
            make_drama(root)
            self.assertIsNone(tos.archived(str(root), 1))

    def test_a_broken_list_is_ignored(self):
        tos = load('tos_note')
        with tempfile.TemporaryDirectory() as tmp:
            root = pathlib.Path(tmp) / 'd-1'
            make_drama(root)
            (root / '媒体-已移到TOS.json').write_text('{not json', encoding='utf-8')
            self.assertIsNone(tos.archived(str(root), 1))


class VerifyFramesTest(unittest.TestCase):
    def test_empty_frame_folder_with_everything_archived_is_not_a_failure(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = pathlib.Path(tmp) / 'd-1'
            make_drama(root, archived_names=['f001.jpg', 'f002.jpg'])
            code, out = run_verify(root)
            self.assertEqual(code, 4, out)
            self.assertIn('已归档到 TOS', out)
            self.assertNotIn('缺文件', out)
            self.assertNotIn('❌', out)

    def test_missing_frame_folder_with_everything_archived_is_not_a_failure(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = pathlib.Path(tmp) / 'd-1'
            make_drama(root, archived_names=['f001.jpg', 'f002.jpg'], with_frames_dir=False)
            code, out = run_verify(root)
            self.assertEqual(code, 4, out)
            self.assertNotIn('缺帧目录', out)

    def test_marker_alone_with_an_empty_folder_is_archived(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = pathlib.Path(tmp) / 'd-1'
            make_drama(root, marker=True)
            code, out = run_verify(root)
            self.assertEqual(code, 4, out)

    def test_without_any_archive_the_old_failure_stays(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = pathlib.Path(tmp) / 'd-1'
            make_drama(root)
            code, out = run_verify(root)
            self.assertEqual(code, 1, out)
            self.assertIn('缺文件2', out)

    def test_a_name_that_is_neither_on_disk_nor_archived_is_still_missing(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = pathlib.Path(tmp) / 'd-1'
            make_drama(root, archived_names=['f001.jpg'])
            code, out = run_verify(root)
            self.assertEqual(code, 1, out)
            self.assertIn('缺文件1', out)
            self.assertIn('f002.jpg', out)
            self.assertIn('已归档到 TOS', out)

    def test_pictures_still_on_disk_pass_as_before(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = pathlib.Path(tmp) / 'd-1'
            make_drama(root, keep=['f001.jpg', 'f002.jpg'])
            code, out = run_verify(root)
            self.assertEqual(code, 0, out)


class SuspectFramesTest(unittest.TestCase):
    def test_gone_picture_of_an_archived_episode_says_archived(self):
        suspect = load('suspect_frames')
        with tempfile.TemporaryDirectory() as tmp:
            root = pathlib.Path(tmp) / 'd-1'
            make_drama(root, archived_names=['f001.jpg', 'f002.jpg'])
            path, why = suspect.where(str(root), {'ep': 1, 'row': 1, 'jpg': 'f001.jpg', 'time': 0.5})
            self.assertIsNone(path)
            self.assertIn('不是丢失', why)
            self.assertIn('ffmpeg', why)

    def test_gone_picture_without_archive_keeps_the_old_text(self):
        suspect = load('suspect_frames')
        with tempfile.TemporaryDirectory() as tmp:
            root = pathlib.Path(tmp) / 'd-1'
            make_drama(root)
            path, why = suspect.where(str(root), {'ep': 1, 'row': 1, 'jpg': 'f001.jpg', 'time': 0.5})
            self.assertIsNone(path)
            self.assertNotIn('不是丢失', why)
            self.assertIn('图已不在', why)


class RukuCheckTest(unittest.TestCase):
    def test_exit_code_constant_matches_verify_frames(self):
        ruku = load('ruku_check')
        tos = load('tos_note')
        self.assertEqual(ruku.EXIT_ARCHIVED, tos.EXIT_ARCHIVED)


if __name__ == '__main__':
    unittest.main()
