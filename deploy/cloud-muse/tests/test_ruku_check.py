"""ruku_check: one entry for the checks before a drama goes into the script library."""
from __future__ import annotations

import argparse
import importlib.util
import json
import pathlib
import sys
import tempfile
import unittest

TEAM = pathlib.Path(__file__).resolve().parents[1] / 'team'


def load():
    sys.path.insert(0, str(TEAM))
    spec = importlib.util.spec_from_file_location('ruku_check_under_test', TEAM / 'ruku_check.py')
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


RECORD = '''| 帧号 | 时间码 | 画面 | 字幕 |
| --- | --- | --- | --- |
| 0001 | 00:00.500 | 乙站在门口，抬手关门 | — |
| 0002 | 00:02.000 | 乙走进来 | 你好 |
'''
EPISODE = '''1-1 客厅 日 内
人物：甲、乙
▲甲把杯子递给乙，又推开窗。
乙：你好。
▲甲抱住了乙。
'''
QA = '''# 待核
- 第 1 集第 3 行：台词「你好呀你好」写成了别的（原文在正文里）。
- 字幕原文「你好。」没问题。
- 第 9 集第 2 行 不存在这一集。
- 还有 3 处没核。
'''


class RukuCheck(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.root = pathlib.Path(self.tmp.name) / 'drama-1'
        for d in ('episodes', 'frames', 'qa', 'outline'):
            (self.root / d).mkdir(parents=True)
        (self.root / 'episodes' / '第1集.md').write_text(EPISODE, encoding='utf-8')
        (self.root / 'frames' / '第1集-逐帧记录.md').write_text(RECORD, encoding='utf-8')
        (self.root / 'qa' / '第1集-待核.md').write_text(QA, encoding='utf-8')
        (self.root / 'outline' / '人物表.json').write_text(json.dumps({'characters': [{'name': '甲', 'aliases': []}, {'name': '乙', 'aliases': []}]}), encoding='utf-8')
        self.m = load()

    def tearDown(self):
        self.tmp.cleanup()
        sys.path.remove(str(TEAM))

    def test_body_lists_names_and_actions_that_only_one_side_has(self):
        status, lines = self.m.step_body(str(self.root), [1], self.m.episodes_of(str(self.root)))
        text = '\n'.join(lines)
        self.assertEqual(status, 'review')
        self.assertIn('正文有记录无：▲行提到「甲」2 次', text)
        self.assertNotIn('记录有正文无：记录写了「乙」', text)

    def test_qa_lists_quotes_missing_from_the_text_and_line_references_that_do_not_exist(self):
        status, lines = self.m.step_qa(str(self.root), [1], self.m.episodes_of(str(self.root)))
        text = '\n'.join(lines)
        self.assertEqual(status, 'review')
        self.assertIn('qa 引的原文不在本集正文里：「你好呀你好」', text)
        self.assertNotIn('「你好。」', text)
        self.assertIn('第 9 集第 2 行：没有这一集', text)
        self.assertIn('数东西的话', text)

    def test_the_report_runs_the_steps_and_exits_zero_when_nothing_fails(self):
        sys.argv = ['ruku_check.py', str(self.root), '--skip', 'frames,library,accept,band,must']
        self.assertEqual(self.m.main(), 0)

    def test_a_failing_step_makes_the_exit_code_one(self):
        # no Word file for the episode: accept_stat reports FAIL
        sys.argv = ['ruku_check.py', str(self.root), '--skip', 'frames,library,band,must,body,qa']
        self.assertEqual(self.m.main(), 1)

    def test_a_file_that_changes_during_the_run_makes_it_run_again_and_is_named(self):
        calls = []
        original = self.m.report

        def changing(root, eps, args, episodes):
            calls.append(1)
            (self.root / 'qa' / '第1集-待核.md').write_text(QA + f'\n改了 {len(calls)} 次\n', encoding='utf-8')
            return original(root, eps, args, episodes)
        self.m.report = changing
        sys.argv = ['ruku_check.py', str(self.root), '--skip', 'frames,library,accept,band,must', '--json']
        import io
        import contextlib
        buffer = io.StringIO()
        with contextlib.redirect_stdout(buffer):
            self.m.main()
        out = json.loads(buffer.getvalue())
        self.assertEqual(out['attempts'], 2)
        self.assertEqual(out['changing'], ['qa/第1集-待核.md'])

    def test_a_drama_without_episodes_cannot_be_read(self):
        empty = pathlib.Path(self.tmp.name) / 'empty'
        empty.mkdir()
        sys.argv = ['ruku_check.py', str(empty)]
        self.assertEqual(self.m.main(), 2)


if __name__ == '__main__':
    unittest.main()

    def args(self, **options):
        return argparse.Namespace(**{'eps': None, 'skip': set(), 'lib': None, 'json': False, **options})

    def library_world(self):
        ws = pathlib.Path(self.tmp.name) / 'ws'
        (ws / '剧本库' / '复燃-v2').mkdir(parents=True)
        self.m.WORKSPACE = str(ws)
        self.m.find_tool = lambda name: f'/tools/{name}'
        calls = []
        self.m.run = lambda cmd, timeout=900: calls.append(cmd) or (0, '✅ 库与源逐集一致')
        root = pathlib.Path(self.tmp.name) / '复燃-7641538994336975897'
        root.mkdir()
        return ws, root, calls

    def test_a_library_folder_that_is_not_there_is_reported_as_not_in_the_library_never_as_zero_episodes(self):
        ws, root, calls = self.library_world()
        status, lines = self.m.step_script('library', str(root), [], self.args())
        text = '\n'.join(lines)
        self.assertEqual(status, 'skip')
        self.assertIn(f'未入库（未找到该路径：{ws / "剧本库" / "复燃"}）', text)
        self.assertIn('名字相近的有：复燃-v2', text)
        self.assertNotIn('库内 0 集', text)
        self.assertEqual(calls, [])

    def test_the_library_step_checks_the_library_folder_not_the_workspace_folder(self):
        ws, root, calls = self.library_world()
        lib = ws / '剧本库' / '复燃'
        lib.mkdir()
        (lib / '第1集.md').write_text('正文', encoding='utf-8')
        status, _ = self.m.step_script('library', str(root), [], self.args())
        self.assertEqual((status, calls), ('ok', [[sys.executable, '/tools/verify_library.py', str(lib)]]))
        other = ws / '剧本库' / '复燃-v2'
        (other / '第2集.md').write_text('正文', encoding='utf-8')
        self.m.step_script('library', str(root), [], self.args(lib=str(other)))
        self.assertEqual(calls[-1], [sys.executable, '/tools/verify_library.py', str(other)])

    def test_a_library_folder_with_no_episode_files_is_empty_not_missing(self):
        ws, root, calls = self.library_world()
        (ws / '剧本库' / '复燃').mkdir()
        status, lines = self.m.step_script('library', str(root), [], self.args())
        self.assertEqual(status, 'review')
        self.assertIn('里面没有 第N集.md', lines[0])
        self.assertIn('不是没入库', lines[0])
        self.assertEqual(calls, [])

    def must_data(self, **episode):
        e = {'episode': 1, 'frames': [], 'not_in_table': [], 'exempt': [], 'not_in_record': [], **episode}
        return {'episodes': [e], 'missing_review': {}, 'totals': {'episodes': 1, 'frames': 6}}

    def run_must(self, data):
        self.m.find_tool = lambda name: '/tools/suspect_frames.py'
        self.m.run = lambda cmd, timeout=900: (0, json.dumps(data))
        return self.m.step_script('must', str(self.root), [], self.args())

    def test_declared_extras_are_listed_apart_and_do_not_make_the_must_step_unfinished(self):
        status, lines, exempt = self.run_must(self.must_data(exempt=['竞标者若干', '评委若干']))
        self.assertEqual(status, 'ok')
        self.assertTrue(lines[0].startswith('合计：共 1 集，要打开 6 帧') and '已声明豁免 2 个名字（不计入）' in lines[0])
        self.assertEqual(len(exempt), 1)
        self.assertIn('竞标者若干、评委若干', exempt[0])
        self.assertIn('豁免（群演）', exempt[0])
        status, lines, exempt = self.run_must(self.must_data(exempt=['评委若干'], not_in_table=['路人甲']))
        self.assertEqual(status, 'review')
        self.assertIn('人物行里有、人物表里没有：路人甲', '\n'.join(lines))

    def test_the_must_step_prints_exact_totals_when_it_cuts_its_list(self):
        missing = {str(n): [f'f{n:04d}.jpg'] for n in range(1, 21)}
        data = self.must_data()
        data['missing_review'] = missing
        status, lines, _ = self.run_must(data)
        self.assertEqual(status, 'fail')
        self.assertIn('回帧核对.md 缺 20 帧（20 集）', lines[0])
        self.assertIn('缺帧的集只列了前 16 集，实际 20 集', '\n'.join(lines))
        self.assertEqual(len([l for l in lines if '还没有 1 帧' in l]), 16)

    def test_the_band_step_keeps_the_first_line_and_the_totals_when_the_list_is_cut(self):
        out = '\n'.join(['本次列出 12 条，完整 131 条，完整清单见 /x/work/证据-subtitle_band_check-20261207.txt', '字幕带自检  d  阈值 100（弱 60）']
                        + [f'   疑似  第{n}集 记录第 {n} 行  1.00s  f{n}.jpg  得分 120' for n in range(1, 30)]
                        + ['合计：共 55 集｜查 900 行｜疑似 40 条（20 集）｜弱 91 条（30 集）｜检不了 3 行｜时间对不上 0 条', '结论：有疑似。逐帧打开列出的图'])
        self.m.find_tool = lambda name: '/tools/subtitle_band_check.py'
        self.m.run = lambda cmd, timeout=900: (1, out)
        status, lines = self.m.step_script('band', str(self.root), [], self.args())
        self.assertEqual(status, 'fail')
        self.assertTrue(lines[0].startswith('本次列出 12 条，完整 131 条'))
        self.assertTrue(any(l.startswith('合计：共 55 集') for l in lines))
        self.assertTrue(lines[-1].startswith('结论：有疑似'))
