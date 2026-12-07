"""suspect_frames --must-check: the frames whose person and clothes must be checked against the picture before an episode is handed back."""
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


def load():
    sys.path.insert(0, str(TEAM))
    spec = importlib.util.spec_from_file_location('suspect_frames_under_test', TEAM / 'suspect_frames.py')
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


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


class MustCheck(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.root = pathlib.Path(self.tmp.name) / 'drama-1'
        for d in ('frames', 'episodes', 'outline', 'qa'):
            (self.root / d).mkdir(parents=True)
        (self.root / 'frames' / '第1集-逐帧记录.md').write_text(RECORD, encoding='utf-8')
        (self.root / 'episodes' / '第1集.md').write_text('1-1 客厅 日 内\n人物：周子彻、程嘉穗、路人甲\n▲周子彻站着。\n', encoding='utf-8')
        (self.root / 'outline' / '人物表.json').write_text(json.dumps({'characters': [
            {'name': '周子彻', 'aliases': ['子彻']}, {'name': '程嘉穗', 'aliases': ['穗穗']}, {'name': '麦姐', 'aliases': []}]}), encoding='utf-8')
        (self.root / 'frames' / '0001').mkdir()
        for n in range(1, 7):
            (self.root / 'frames' / '0001' / f'f{n:04d}.jpg').write_bytes(b'x')
        self.m = load()

    def tearDown(self):
        self.tmp.cleanup()
        sys.path.remove(str(TEAM))

    def result(self):
        return self.m.must_check(str(self.root), set())[0]

    def test_lists_first_appearances_scene_changes_and_rows_that_name_nobody(self):
        e = self.result()
        by_line = {x['line']: x['kinds'] for x in e['frames']}
        kinds = {tuple(k) for k in by_line.values()}
        self.assertIn(('首次出场：周子彻',), kinds)
        self.assertIn(('首次出场：程嘉穗',), kinds)
        flat = [k for ks in by_line.values() for k in ks]
        self.assertTrue(any(k == '换场后' for k in flat))
        self.assertTrue(any(k == '没写名字' for k in flat))
        self.assertLessEqual(len(e['frames']), 10)
        self.assertEqual(sorted(x['frame'] for x in e['frames'] if x['image'])[0], 'f0001.jpg')

    def test_names_the_table_does_not_know_and_table_names_never_written(self):
        e = self.result()
        self.assertEqual(e['not_in_table'], ['路人甲'])
        self.assertEqual(e['not_in_record'], [])

    def test_a_table_name_on_the_person_line_that_no_frame_mentions_is_listed(self):
        (self.root / 'episodes' / '第1集.md').write_text('1-1 客厅 日 内\n人物：周子彻、麦姐\n▲周子彻站着。\n', encoding='utf-8')
        e = self.result()
        self.assertEqual(e['not_in_record'], ['麦姐'])

    def test_verify_wants_a_line_for_every_listed_frame(self):
        result = self.m.must_check(str(self.root), set())
        self.assertEqual(sorted(self.m.verify_review(str(self.root), result)), [1])
        lines = '\n'.join(f"| {x['frame']} | 对 |" for x in result[0]['frames'])
        (self.root / 'qa' / '第1集-回帧核对.md').write_text(lines, encoding='utf-8')
        self.assertEqual(self.m.verify_review(str(self.root), result), {})


    def test_names_the_qa_note_declares_as_extras_are_listed_apart_and_not_counted(self):
        (self.root / 'episodes' / '第1集.md').write_text('1-1 客厅 日 内\n人物：周子彻、程嘉穗、竞标者若干（多人）、评委若干、路人甲\n▲周子彻站着。\n', encoding='utf-8')
        (self.root / 'qa' / '第1集-待核.md').write_text('# 待核\n- 群演类不进表：本集人物行里的「竞标者若干／评委若干／女评委」这类群演不进人物表。\n', encoding='utf-8')
        e = self.result()
        self.assertEqual(e['not_in_table'], ['路人甲'])
        self.assertEqual(e['exempt'], ['竞标者若干', '评委若干'])
        text = '\n'.join(self.m.must_check_lines(str(self.root), [e], {}, None))
        self.assertIn('已声明豁免（群演，不算表外）：竞标者若干、评委若干', text)
        self.assertIn('人物行表外 1 个名字', text)
        self.assertIn('已声明豁免 2 个名字（不计）', text)

    def test_a_name_the_note_does_not_declare_stays_out_of_the_table_even_when_a_similar_one_is(self):
        (self.root / 'episodes' / '第1集.md').write_text('1-1 客厅 日 内\n人物：周子彻、评委若干、评委乙\n▲周子彻站着。\n', encoding='utf-8')
        (self.root / 'qa' / '第1集-待核.md').write_text('- 群演类不进表：本集人物行里的「评委若干」。\n', encoding='utf-8')
        e = self.result()
        self.assertEqual((e['not_in_table'], e['exempt']), (['评委乙'], ['评委若干']))

    def run_main(self, **options):
        args = argparse.Namespace(drama=str(self.root), ep=[], verify=True, json=False, no_save=False, **options)
        out = io.StringIO()
        with contextlib.redirect_stdout(out):
            code = self.m.main_must_check(args)
        return code, out.getvalue()

    def test_the_first_line_says_how_many_are_listed_of_how_many_and_the_whole_list_is_saved_with_exact_totals(self):
        code, out = self.run_main()
        first, last = out.splitlines()[0], out.rstrip().splitlines()[-1]
        saved = next(self.root.glob('work/证据-suspect_frames-*.txt'))
        self.assertIn(f'完整清单见 {saved}', first)
        self.assertRegex(first, r'^本次列出 \d+ 帧，完整 \d+ 帧，')
        self.assertTrue(last.startswith('合计：共 1 集，要打开 '))
        self.assertIn('回帧核对.md 缺', last)
        self.assertEqual(code, 1)
        self.assertEqual(saved.read_text(encoding='utf-8').splitlines()[1:], out.splitlines()[1:])

    def test_no_save_says_so_and_writes_nothing_and_json_carries_the_totals(self):
        args = argparse.Namespace(drama=str(self.root), ep=[], verify=True, json=False, no_save=True)
        buf = io.StringIO()
        with contextlib.redirect_stdout(buf):
            self.m.main_must_check(args)
        self.assertIn('这次没落盘', buf.getvalue().splitlines()[0])
        self.assertFalse((self.root / 'work').exists())
        args.json = True
        buf = io.StringIO()
        with contextlib.redirect_stdout(buf):
            self.m.main_must_check(args)
        data = json.loads(buf.getvalue())
        self.assertEqual(data['totals']['episodes'], 1)
        self.assertEqual(data['totals']['frames'], sum(len(e['frames']) for e in data['episodes']))
        self.assertFalse((self.root / 'work').exists())


if __name__ == '__main__':
    unittest.main()
