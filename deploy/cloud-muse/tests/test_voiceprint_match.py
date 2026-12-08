"""voiceprint_match: reference voices per character, and each ASR sentence scored against them, written only under 声纹/."""
from __future__ import annotations

import contextlib
import importlib.util
import io
import json
import os
import pathlib
import sys
import tempfile
import unittest

TEAM = pathlib.Path(__file__).resolve().parents[1] / 'team'


def load():
    spec = importlib.util.spec_from_file_location('voiceprint_match_under_test', TEAM / 'voiceprint_match.py')
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


VP = load()
DIM = 6
A = [1, 0, 0, 0, 0, 0]
B = [0, 1, 0, 0, 0, 0]
C = [0, 0, 1, 0, 0, 0]


def mix(*parts):
    v = [0.0] * DIM
    for weight, vec in parts:
        v = [x + weight * y for x, y in zip(v, vec)]
    return VP.unit(v)


class FakeEngine:
    """Stands in for the model: an episode is a list of (start, end, vector); a stretch gets the vector it overlaps most."""

    def __init__(self, voices):
        self.voices = voices

    def audio(self, video):
        return int(os.path.basename(video).split('.')[0])

    def embed(self, ep, start, end):
        if end - start < VP.MIN_CLIP:
            return None
        best = max(self.voices[ep], key=lambda v: min(end, v[1]) - max(start, v[0]))
        return VP.unit(best[2])

    def wav(self, ep, start, end):
        return VP.wav_bytes(b'\x00\x00' * int((end - start) * VP.RATE))

    def length(self, ep):
        return max(v[1] for v in self.voices[ep]) + 1


def drama(tmp, episodes):
    """A drama workspace: 原片 placeholders, ASR per episode, and a script; episodes = {ep: [(who, number, start, end, text)]}."""
    root = pathlib.Path(tmp) / '测试剧-123'
    (root / '原片').mkdir(parents=True)
    (root / 'transcript' / 'raw').mkdir(parents=True)
    (root / 'episodes').mkdir()
    for ep, lines in episodes.items():
        (root / '原片' / f'{ep:04d}.mp4').write_bytes(b'')
        segs = [dict(start=s, end=e, text=t, speaker_id=n) for _, n, s, e, t in lines]
        (root / 'transcript' / 'raw' / f'{ep:04d}-v1.json').write_text(json.dumps(segs, ensure_ascii=False), encoding='utf-8')
        (root / 'transcript' / 'raw' / f'{ep:04d}-v0.json').write_text('[]', encoding='utf-8')
        script = [f'第{ep}集', ''] + [f'{who}：{t}' for who, _, _, _, t in lines]
        (root / 'episodes' / f'第{ep}集.md').write_text('\n'.join(script) + '\n', encoding='utf-8')
    return root


def run(*argv):
    out, err = io.StringIO(), io.StringIO()
    with contextlib.redirect_stdout(out), contextlib.redirect_stderr(err):
        code = VP.main([str(a) for a in argv])
    return code, out.getvalue(), err.getvalue()


EP1 = [('女主', '1', 0.0, 4.0, '我今天去公司面试了他们说下周给答复'),
       ('父亲', '2', 4.5, 8.0, '面试的事情不着急先把身体养好再说'),
       ('男主', '3', 8.5, 13.0, '你的简历我看过了明天上午十点来复试'),
       ('女主', '1', 13.5, 17.0, '好的谢谢周总我一定准时到')]
EP2 = [('男主', '1', 0.0, 3.0, '复试的题目不难你放轻松就好'),
       ('父亲', '1', 3.5, 7.0, '出差也好年轻人多出去走走总没坏处'),
       ('男主', '1', 7.5, 10.5, '一个月大概出差两次都在省内'),
       ('女主', '2', 11.0, 12.0, '我知道'),
       ('女主', '2', 12.5, 16.0, '爸你就别操心了我自己可以的')]


def voices():
    return {1: [(0.0, 4.0, A), (4.5, 8.0, B), (8.5, 13.0, C), (13.5, 17.0, A)],
            2: [(0.0, 3.0, C), (3.5, 7.0, B), (7.5, 10.5, C), (11.0, 12.0, A), (12.5, 16.0, A)]}


class VoiceprintTest(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.root = drama(self.tmp.name, {1: EP1, 2: EP2})
        self.engine = FakeEngine(voices())
        self.saved = VP.make_engine
        VP.make_engine = lambda: self.engine

    def tearDown(self):
        VP.make_engine = self.saved
        self.tmp.cleanup()

    def enrol_all(self):
        self.assertEqual(run('enrol', self.root, '女主', '1:0-4', '1:13.5-17', '--note', '画面：字幕落脸')[0], 0)
        self.assertEqual(run('enrol', self.root, '父亲', '1:4.5-8')[0], 0)
        self.assertEqual(run('enrol', self.root, '男主', '1:8.5-13')[0], 0)

    def test_enrol_keeps_clip_and_vector_in_the_drama(self):
        code, out, _ = run('enrol', self.root, '女主', '1:0-4', '--note', '画面：字幕落脸')
        self.assertEqual(code, 0)
        refs = json.loads((self.root / '声纹' / '参考声.json').read_text(encoding='utf-8'))
        clip = refs['characters']['女主'][0]
        self.assertEqual((clip['id'], clip['seconds'], clip['note']), ('1-0.00-4.00', 4.0, '画面：字幕落脸'))
        self.assertEqual(len(clip['vector']), DIM)
        self.assertTrue((self.root / '声纹' / '参考声' / '女主' / '1-0.00-4.00.wav').is_file())
        self.assertNotIn('参考声不足', out)  # 4.0 s is on the line, not under it
        code, out, _ = run('enrol', self.root, '女主', '1:0-4')
        self.assertIn('已经登记过', out)
        self.assertEqual(len(json.loads((self.root / '声纹' / '参考声.json').read_text(encoding='utf-8'))['characters']['女主']), 1)

    def test_enrol_shows_when_a_clip_sounds_like_someone_else(self):
        run('enrol', self.root, '女主', '1:0-4')
        run('enrol', self.root, '父亲', '1:4.5-8')
        code, out, _ = run('enrol', self.root, '女主', '1:4.5-8')  # the father's line, enrolled as the heroine by mistake
        self.assertEqual(code, 0)
        self.assertIn('这一段更像 父亲', out)

    def test_enrol_rejects_bad_clips(self):
        self.assertEqual(run('enrol', self.root, '女主', '1:4-3')[0], 2)
        self.assertEqual(run('enrol', self.root, '女主', '1:0-40')[0], 2)
        self.assertEqual(run('enrol', self.root, '../外面', '1:0-4')[0], 2)
        self.assertEqual(run('enrol', self.root, '女主', '1:16-19.5')[0], 2)  # past the episode's end (18 s)
        self.assertFalse((self.root / '声纹' / '参考声.json').exists())

    def test_a_later_failure_keeps_the_clips_already_written(self):
        (self.root / '原片' / '0002.mp4').unlink()
        code, _, err = run('enrol', self.root, '女主', '1:0-4', '2:12.5-16')
        self.assertEqual(code, 2)
        self.assertIn('原片不在', err)
        refs = json.loads((self.root / '声纹' / '参考声.json').read_text(encoding='utf-8'))
        self.assertEqual([c['id'] for c in refs['characters']['女主']], ['1-0.00-4.00'])
        self.assertEqual(sorted(p.name for p in (self.root / '声纹' / '参考声' / '女主').iterdir()), ['1-0.00-4.00.wav'])

    def test_match_returns_every_number_and_saves_the_result(self):
        self.enrol_all()
        code, out, _ = run('match', self.root, 2, '--json')
        self.assertEqual(code, 0)
        result = json.loads(out)
        self.assertEqual(result['asr_file'], 'transcript/raw/0002-v1.json')
        self.assertEqual(result['script_file'], 'episodes/第2集.md')
        first = result['lines'][0]
        self.assertEqual((first['top1'], first['script_speaker'], first['asr_speaker']), ('男主', '男主', '1'))
        self.assertEqual(set(first['scores']), {'女主', '父亲', '男主'})
        self.assertAlmostEqual(first['gap'], first['top1_score'] - first['top2_score'], places=3)
        self.assertEqual(result['references']['女主'], {'seconds': 7.5, 'clips': 2, 'episodes': [1], 'insufficient': False})
        self.assertTrue(result['references']['父亲']['insufficient'])  # 3.5 s
        saved = self.root / result['saved']
        self.assertTrue(saved.is_file())
        self.assertEqual(json.loads(saved.read_text(encoding='utf-8'))['lines'], result['lines'])
        self.assertEqual(result['counts']['script_agrees'], result['counts']['script_compared'])

    def test_flags(self):
        self.enrol_all()
        lines = json.loads(run('match', self.root, 2, '--json')[1])['lines']
        by_text = {x['text'][:4]: x for x in lines}
        # Number 1 holds two 男主 sentences and one 父亲 sentence: only the 父亲 one is marked.
        self.assertIn('group_mixed', by_text['出差也好']['flags'])
        self.assertNotIn('group_mixed', by_text['复试的题']['flags'])
        self.assertIn('ref_insufficient', by_text['出差也好']['flags'])  # 父亲 has 3.5 s of reference
        self.assertIn('short', by_text['我知道']['flags'])  # 1.0 s
        self.assertNotIn('close_call', by_text['复试的题']['flags'])

    def test_close_call_and_no_match(self):
        self.engine.voices[2][0] = (0.0, 3.0, mix((1, A), (0.97, C)))  # halfway between 女主 and 男主
        self.engine.voices[2][2] = (7.5, 10.5, [0, 0, 0, 1, 0, 0])  # nobody enrolled
        self.enrol_all()
        lines = json.loads(run('match', self.root, 2, '--json', '--short', '1')[1])['lines']
        self.assertIn('close_call', lines[0]['flags'])
        self.assertIn('no_match', lines[2]['flags'])
        self.assertLess(lines[2]['top1_score'], 0.35)

    def test_text_output_marks_disagreement_with_the_script(self):
        self.enrol_all()
        (self.root / 'episodes' / '第2集.md').write_text('第2集\n\n女主：复试的题目不难你放轻松就好\n', encoding='utf-8')
        code, out, _ = run('match', self.root, 2)
        self.assertEqual(code, 0)
        self.assertIn('稿：女主 ≠', out)
        self.assertIn('结果存在 声纹/比对/第2集-', out)

    def test_refs_lists_and_removes(self):
        self.enrol_all()
        code, out, _ = run('refs', self.root)
        self.assertEqual(code, 0)
        self.assertIn('父亲：3.50 秒，1 段，第1集　参考声不足', out)
        self.assertIn('角色之间参考声的相似度', out)
        self.assertEqual(run('refs', self.root, '--remove', '女主/1-0.00-4.00')[0], 0)
        self.assertFalse((self.root / '声纹' / '参考声' / '女主' / '1-0.00-4.00.wav').exists())
        self.assertEqual(run('refs', self.root, '--remove', '父亲')[0], 0)
        listed = json.loads(run('refs', self.root, '--json')[1])
        self.assertEqual(sorted(listed['characters']), ['女主', '男主'])
        self.assertNotIn('vector', listed['clips']['女主'][0])
        self.assertFalse((self.root / '声纹' / '参考声' / '父亲').exists())
        self.assertEqual(run('refs', self.root, '--remove', '父亲')[0], 2)

    def test_match_without_references_lists_the_sentences_and_saves_nothing(self):
        code, out, _ = run('match', self.root, 1)
        self.assertEqual(code, 2)
        self.assertIn('还没有参考声', out)
        self.assertIn('稿：父亲', out)
        self.assertFalse((self.root / '声纹' / '比对').exists())

    def test_missing_video_points_to_media_restore(self):
        self.enrol_all()
        (self.root / '原片' / '0002.mp4').unlink()
        code, _, err = run('match', self.root, 2)
        self.assertEqual(code, 2)
        self.assertIn('media_restore.py request 测试剧-123 --episodes 2', err)

    def test_writes_nothing_outside_the_drama(self):
        outside = pathlib.Path(self.tmp.name) / 'outside'
        outside.mkdir()
        (self.root / '声纹').symlink_to(outside)
        self.assertEqual(run('enrol', self.root, '女主', '1:0-4')[0], 2)
        self.assertEqual(list(outside.iterdir()), [])

    def test_refuses_a_folder_that_is_not_a_drama(self):
        plain = pathlib.Path(self.tmp.name) / 'plain'
        plain.mkdir()
        self.assertEqual(run('refs', plain)[0], 2)
        self.assertFalse((plain / '声纹').exists())

    def test_missing_environment_exits_3(self):
        VP.make_engine = self.saved
        empty = pathlib.Path(self.tmp.name) / 'no-env'
        empty.mkdir()
        os.environ['MUSE_VOICEPRINT_HOME'] = str(empty)
        try:
            code, _, err = run('enrol', self.root, '女主', '1:0-4')
        finally:
            del os.environ['MUSE_VOICEPRINT_HOME']
        self.assertEqual(code, 3)
        self.assertTrue('声纹环境没装好' in err or '声纹模型不在' in err)


class AlignTest(unittest.TestCase):
    def test_script_speaker_tag_and_mixed(self):
        script = pathlib.Path(tempfile.mkdtemp()) / '第1集.md'
        script.write_text('第1集\n\n▲客厅\n林晚（OS）：我不想去\n林父：那就别去了\n周屿 VO：明天见\n', encoding='utf-8')
        lines = VP.script_lines(script)
        self.assertEqual(lines[0][:2], ('林晚', 'OS'))
        self.assertEqual(lines[2][:2], ('周屿', 'VO'))
        segs = [dict(text='我不想去'), dict(text='那就别去了明天见'), dict(text='完全对不上的一句话')]
        self.assertEqual([x[2] for x in VP.align(segs, lines)], ['ok', 'mixed', 'unaligned'])


if __name__ == '__main__':
    unittest.main()
