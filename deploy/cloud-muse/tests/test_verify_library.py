"""verify_library: a source folder passed as the argument is mapped to its library folder by drama name, never treated as the library."""
from __future__ import annotations

import pathlib
import subprocess
import sys
import tempfile
import unittest

TEAM = pathlib.Path(__file__).resolve().parents[1] / 'team'


def run(tmp, argument):
    done = subprocess.run([sys.executable, str(TEAM / 'verify_library.py'), argument, '--lib', str(tmp / '剧本库'), '--src', str(tmp / '转写生产')],
                          capture_output=True, text=True)
    return done.returncode, done.stdout + done.stderr


class MapsSourceToLibrary(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.dir = pathlib.Path(self.tmp.name)
        self.src = self.dir / '转写生产' / '好剧-123456'
        (self.src / 'episodes').mkdir(parents=True)
        (self.src / 'episodes' / '第1集.md').write_text('正文一\n', encoding='utf-8')
        (self.src / 'episodes' / '第2集.md').write_text('正文二\n', encoding='utf-8')
        self.lib = self.dir / '剧本库' / '好剧'
        self.lib.mkdir(parents=True)
        (self.lib / '第1集.md').write_text('正文一\n', encoding='utf-8')
        (self.lib / '第2集.md').write_text('正文二\n', encoding='utf-8')

    def tearDown(self):
        self.tmp.cleanup()

    def test_a_source_folder_is_mapped_to_the_library_by_name_and_says_so(self):
        code, out = run(self.dir, str(self.src))
        self.assertEqual(code, 0, out)
        self.assertIn('传的是剧源目录', out)
        self.assertIn(str(self.lib), out)
        self.assertIn('库内 2 集，源内 2 集', out)

    def test_a_source_folder_without_a_library_twin_says_pass_the_name(self):
        other = self.dir / '转写生产' / '没入库的剧-999'
        (other / 'episodes').mkdir(parents=True)
        (other / 'episodes' / '第1集.md').write_text('x\n', encoding='utf-8')
        code, out = run(self.dir, str(other))
        self.assertNotEqual(code, 0)
        self.assertIn('请按剧名传参', out)
        self.assertNotIn('库内', out)

    def test_the_name_and_the_library_folder_work_as_before(self):
        for argument in ('好剧', str(self.lib)):
            code, out = run(self.dir, argument)
            self.assertEqual(code, 0, out)
            self.assertNotIn('传的是剧源目录', out)

    def test_a_changed_source_episode_is_still_reported(self):
        (self.src / 'episodes' / '第2集.md').write_text('改过了\n', encoding='utf-8')
        code, out = run(self.dir, str(self.src))
        self.assertEqual(code, 1, out)
        self.assertIn('内容分叉', out)


if __name__ == '__main__':
    unittest.main()


class ReadmeIsNotAFingerprint(unittest.TestCase):
    def test_a_readme_line_that_no_longer_matches_is_a_note_not_a_difference(self):
        with tempfile.TemporaryDirectory() as tmp:
            dir_ = pathlib.Path(tmp)
            src = dir_ / '转写生产' / '好剧-123'
            (src / 'episodes').mkdir(parents=True)
            (src / 'episodes' / '第1集.md').write_text('正文一\n', encoding='utf-8')
            lib = dir_ / '剧本库' / '好剧'
            lib.mkdir(parents=True)
            (lib / '第1集.md').write_text('正文一\n', encoding='utf-8')
            (lib / 'README.md').write_text('说明\n', encoding='utf-8')
            import hashlib
            sums = '\n'.join([hashlib.sha256((lib / '第1集.md').read_bytes()).hexdigest() + '  第1集.md',
                              hashlib.sha256('说明\n'.encode('utf-8')).hexdigest() + '  README.md']) + '\n'
            (lib / 'SHA256SUMS').write_text(sums, encoding='utf-8')
            code, out = run(dir_, '好剧')
            self.assertEqual(code, 0, out)
            self.assertNotIn('README', out)
            (lib / 'README.md').write_text('说明\n\n已入库（2026-12-08）\n', encoding='utf-8')
            code, out = run(dir_, '好剧')
            self.assertEqual(code, 0, out)
            self.assertIn('README 是说明文件，不参与内容指纹', out)
            self.assertNotIn('与入库指纹不符', out)
