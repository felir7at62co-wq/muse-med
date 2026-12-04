"""Transcription scoring: dialogue parsing, whole-drama alignment cut back into episodes, numbers-only output, and the root queue."""
from __future__ import annotations

import importlib.util
import io
import json
import os
import pathlib
import re
import time
from contextlib import redirect_stderr, redirect_stdout

import pytest

HERE = pathlib.Path(__file__).resolve().parents[1] / 'learning'

# Invented dialogue; no line comes from a real script.
LINES = [
    ('林夏', '你怎么又把钥匙忘在门口了'), ('周屿', '我以为你今天不回来'), ('林夏', '公司临时放假，我就提前回来了'),
    ('老陈', '小林啊，楼下的快递帮你收了'), ('林夏', '谢谢陈叔，改天请您喝茶'), ('周屿', '晚饭想吃什么，我去买菜'),
    ('林夏', '随便吧，别买太辣的就行'), ('老陈', '这两天降温，记得多穿件衣服'), ('周屿', '你妈下午打电话问你什么时候回家'),
    ('林夏', '我周末回去一趟，顺便把药带上'), ('老陈', '对了，物业说下周三停水一天'), ('周屿', '那我得提前把水桶都装满'),
    ('林夏', '上次借你的伞还在我车上'), ('周屿', '不急，下雨前还我就行'), ('老陈', '你们俩什么时候请我吃喜糖'),
    ('林夏', '陈叔您又开玩笑了'), ('周屿', '快了快了，到时候第一个告诉您'), ('林夏', '你别乱说，八字还没一撇呢'),
    ('老陈', '年轻人就是脸皮薄'), ('周屿', '我明天早上要去一趟医院'), ('林夏', '怎么了，哪里不舒服吗'),
    ('周屿', '没事，就是去拿体检报告'), ('老陈', '体检好啊，我那报告还没去拿'), ('林夏', '那我陪你一起去吧'),
    ('周屿', '你上午不是还要开会吗'), ('林夏', '会可以推到下午再开'), ('老陈', '我先上楼了，锅里还炖着汤'),
    ('周屿', '陈叔慢点走，楼梯灯坏了'), ('林夏', '回头我跟物业说一声换个灯泡'), ('周屿', '那就这么定了，明早七点出发'),
]
NAMES = ('林夏', '周屿', '老陈')


def load():
    spec = importlib.util.spec_from_file_location('transcript_score_under_test', HERE / 'transcript_score.py')
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


ts = load()


def ours(lines, ep):
    """One episode in the transcription house format."""
    out = [f'第{ep}集', '', f'{ep}-1 楼道 日 内', '人物：林夏、周屿、老陈', '▲林夏推门进来，周屿抬头。']
    out += [f'{who}：{text}' for who, text in lines]
    return '\n'.join(out) + '\n'


def theirs(lines, ep):
    """One episode in an original's looser format: other headings, notes in brackets, colons of both widths."""
    out = [f'第{ep:03d}集', f'场:{ep}-1', '景：楼道', '出场人物：林夏，周屿，老陈', '△ 楼道里灯一闪一闪。']
    for k, (who, text) in enumerate(lines):
        out.append(f'{who}(低声):{text}' if k % 3 == 0 else f'{who}：{text}')
    return '\n'.join(out) + '\n'


def write(folder: pathlib.Path, eps: dict[int, list], style=ours, pad=False):
    folder.mkdir(parents=True, exist_ok=True)
    for ep, lines in eps.items():
        name = f'第{ep:03d}集.md' if pad else f'第{ep}集.md'
        (folder / name).write_text(style(lines, ep), encoding='utf-8')
    return folder


def split(lines, sizes):
    out, k = {}, 0
    for ep, n in enumerate(sizes, 1):
        out[ep] = lines[k:k + n]
        k += n
    return out


def score(tmp_path, ref_eps, hyp_eps, **kw):
    ref = write(tmp_path / 'ref', ref_eps, theirs, pad=True)
    hyp = write(tmp_path / 'hyp', hyp_eps)
    rt, rs = ts.read_side(str(ref))
    ht, hs = ts.read_side(str(hyp))
    return ts.report(rt, rs, ht, hs, **kw)


@pytest.mark.parametrize('line, expected', [
    ('林夏：你回来了', (('林夏',), '你回来了')),
    ('林夏（冷笑）：你回来了', (('林夏',), '你回来了')),
    ('林夏(OS, 心里)：你回来了', (('林夏',), '你回来了')),
    ('林夏 os：你回来了', (('林夏',), '你回来了')),
    ('林夏VO：你回来了', (('林夏',), '你回来了')),
    ('**林夏**：你回来了', (('林夏',), '你回来了')),
    ('【下集钩子】林夏：你回来了', (('林夏',), '你回来了')),
    ('林夏、周屿：你回来了', (('周屿', '林夏'), '你回来了')),
    ('林夏\\周屿\\老陈（齐声）：你回来了', (('周屿', '林夏', '老陈'), '你回来了')),
    ('林夏（咬着牙）OS：你回来了', (('林夏',), '你回来了')),
    ('画外音：三年以后', (('旁白',), '三年以后')),
    ('林夏：【我不能让他知道】', (('林夏',), '【我不能让他知道】')),
])
def test_dialogue_lines_in_both_formats_are_read(line, expected):
    assert ts.speech(line) == expected


@pytest.mark.parametrize('line', [
    '人物：林夏、周屿', '出场人物：林夏', '▲林夏推门：进来', '1-1 楼道 日 内', '字幕：三年后', '场景：楼道', '林夏：▲她转身',
    '第一场地点：楼道', '（林夏：小声）', '“林夏：你好”', '林夏：（）', '这是一句很长很长的叙述，没有冒号', '林夏、周屿、老陈、甲、乙：好',
    '林夏抬眼看向周屿，开口：你好',
])
def test_labels_actions_and_headings_are_not_dialogue(line):
    assert ts.speech(line) is None


def test_a_narrated_line_counts_once_its_speaker_is_known():
    texts = {1: '林夏：你好\n林夏：再见\n林夏推开门，压低声音：你怎么在这\n路人甲推开门，压低声音：谁在那'}
    lines = ts.lines_of(texts)
    assert [(x.who, x.text) for x in lines][-1] == (('林夏',), '你怎么在这')
    assert len(lines) == 3


def test_an_identical_transcription_scores_full_marks(tmp_path):
    res = score(tmp_path, split(LINES, [10, 10, 10]), split(LINES, [10, 10, 10]))
    t = res['total']
    assert (t['line_rate'], t['speaker_rate'], t['person_rate']) == (100.0, 100.0, 100.0)
    assert (t['same'], t['differ'], t['missing'], t['extra'], t['outside']) == (30, 0, 0, 0, 0)
    assert res['hyp_episodes'] == '1–3' and res['ref_lines'] == 30


def test_episodes_split_differently_are_cut_back_into_the_transcriptions_episodes(tmp_path):
    res = score(tmp_path, split(LINES, [10, 10, 10]), split(LINES, [13, 7, 10]))
    assert res['total']['same'] == 30 and res['total']['missing'] == 0
    assert res['episodes']['1']['same'] == 13 and res['episodes']['1']['ref_episodes'] == '1–2'
    assert res['episodes']['2']['ref_episodes'] == '2'


def test_one_line_against_two_aligns_in_either_direction(tmp_path):
    k = next(i for i, (_, t) in enumerate(LINES) if t.startswith('没事'))
    who, text = LINES[k]
    head, tail = text.split('，')
    split_hyp = LINES[:k] + [(who, head), (who, tail)] + LINES[k + 1:]
    res = score(tmp_path / 'a', split(LINES, [10, 10, 10]), split(split_hyp, [10, 11, 10]))
    assert (res['total']['same'], res['total']['missing'], res['total']['extra']) == (30, 0, 0)
    res = score(tmp_path / 'b', split(split_hyp, [10, 11, 10]), split(LINES, [10, 10, 10]))
    assert (res['total']['same'], res['total']['missing'], res['total']['extra']) == (30, 0, 0)


def test_a_repeated_line_next_to_a_line_containing_it_aligns_one_to_one(tmp_path):
    k = 12
    lines = LINES[:k] + [('林夏', '我说了不去就是不去'), ('林夏', '不去就是不去'), ('林夏', '不去就是不去')] + LINES[k:]
    res = score(tmp_path, split(lines, [11, 11, 11]), split(lines, [11, 11, 11]), full=True)
    assert (res['total']['same'], res['total']['line_rate']) == (33, 100.0)


def test_missing_extra_and_differing_lines_are_counted(tmp_path):
    hyp = list(LINES)
    del hyp[3]                                              # a dropped line
    hyp.insert(10, ('周屿', '外面好像有人在敲门'))           # an invented line
    k = next(i for i, (_, t) in enumerate(hyp) if t.startswith('晚饭'))
    hyp[k] = ('周屿', '晚上想吃点什么，我去超市买')          # heard partly wrong
    res = score(tmp_path, split(LINES, [10, 10, 10]), split(hyp, [10, 10, 10]))
    t = res['total']
    assert (t['same'], t['differ'], t['missing'], t['extra']) == (28, 1, 1, 1)
    assert 80 < t['line_rate'] < 100


def test_a_consistently_renamed_speaker_counts_as_the_right_person(tmp_path):
    hyp = [('小夏' if who == '林夏' else who, text) for who, text in LINES]
    res = score(tmp_path / 'a', split(LINES, [10, 10, 10]), split(hyp, [10, 10, 10]))
    lin = sum(who == '林夏' for who, _ in LINES)
    assert res['total']['speaker_rate'] == round(100 * (30 - lin) / 30, 1)
    assert res['total']['person_rate'] == 100.0
    wrong = list(hyp)
    k = next(i for i, (who, _) in enumerate(wrong) if who == '周屿')
    wrong[k] = ('老陈', wrong[k][1])
    res = score(tmp_path / 'b', split(LINES, [10, 10, 10]), split(wrong, [10, 10, 10]))
    assert res['total']['person_rate'] == round(100 * 29 / 30, 1)


def test_a_cast_list_maps_spelling_variants_before_comparing(tmp_path):
    hyp = [('小夏' if who == '林夏' else who, text) for who, text in LINES]
    cast = tmp_path / '人物表.json'
    cast.write_text(json.dumps([{'name': '林夏', 'variants': ['小夏']}], ensure_ascii=False), encoding='utf-8')
    res = score(tmp_path, split(LINES, [10, 10, 10]), split(hyp, [10, 10, 10]), aliases=ts.load_aliases(str(cast)))
    assert res['total']['speaker_rate'] == 100.0


def test_original_lines_beyond_a_partial_transcription_are_outside_unless_full(tmp_path):
    ref = split(LINES, [10, 10, 10])
    res = score(tmp_path / 'a', ref, {1: LINES[:10]})
    assert (res['total']['missing'], res['total']['outside'], res['total']['line_rate']) == (0, 20, 100.0)
    res = score(tmp_path / 'b', ref, {1: LINES[:10]}, full=True)
    assert (res['total']['missing'], res['total']['outside']) == (20, 0)
    res = score(tmp_path / 'c', ref, {2: LINES[10:20]})
    assert (res['total']['missing'], res['total']['outside'], res['hyp_episodes']) == (0, 20, '2')


def test_episodes_option_scores_only_those_transcription_episodes(tmp_path):
    res = score(tmp_path, split(LINES, [10, 10, 10]), split(LINES, [10, 10, 10]), episodes={2})
    assert list(res['episodes']) == ['2'] and res['total']['same'] == 10 and res['total']['outside'] == 20


def test_a_prose_original_is_refused(tmp_path):
    ref = tmp_path / 'ref'
    ref.mkdir()
    for ep in (1, 2, 3, 4):
        (ref / f'第{ep}集.md').write_text('林夏推门进来的时候，周屿正在厨房里忙着。她看了他一眼，没有说话。\n' * 5, encoding='utf-8')
    hyp = write(tmp_path / 'hyp', split(LINES, [10, 10, 10]))
    rt, rs = ts.read_side(str(ref))
    ht, hs = ts.read_side(str(hyp))
    with pytest.raises(ts.InputError, match='不是剧本格式'):
        ts.report(rt, rs, ht, hs)


def test_an_original_that_is_a_script_in_some_episodes_only_is_compared_in_those(tmp_path):
    ref = write(tmp_path / 'ref', split(LINES[:20], [10, 10]), theirs, pad=True)
    for ep in (3, 4, 5, 6, 7, 8):
        (ref / f'第{ep:03d}集.md').write_text('林夏推门进来的时候，周屿正在厨房里忙着。她看了他一眼，没有说话。\n' * 5, encoding='utf-8')
    hyp = write(tmp_path / 'hyp', split(LINES[:20], [10, 10]))
    rt, rs = ts.read_side(str(ref))
    ht, hs = ts.read_side(str(hyp))
    with pytest.raises(ts.InputError, match='20 行 / 8 集'):
        ts.report(rt, rs, ht, hs)
    res = ts.report(rt, rs, ht, hs, episodes={1, 2})
    assert res['total']['same'] == 20 and res['total']['line_rate'] == 100.0


def test_one_file_with_episode_headings_is_read_like_a_folder(tmp_path):
    f = tmp_path / '全剧.md'
    f.write_text('前言不算\n' + ''.join(ours(lines, ep).replace(f'第{ep}集', f'# 第 {ep} 集') for ep, lines in split(LINES, [10, 10, 10]).items()),
                 encoding='utf-8')
    texts, sums = ts.read_side(str(f))
    assert sorted(texts) == [1, 2, 3] and len(set(sums.values())) == 1
    assert len(ts.lines_of(texts)) == 30


def text_leaks(out: str) -> list[str]:
    """Names and four-character stretches of the invented dialogue that appear in `out`."""
    found = [n for n in NAMES if n in out]
    for _, text in LINES:
        norm = ts.norm_text(text)
        found += [norm[k:k + 4] for k in range(len(norm) - 3) if norm[k:k + 4] in out]
    return found


def test_score_prints_numbers_but_no_text_of_either_side(tmp_path):
    ref = write(tmp_path / 'ref', split(LINES, [10, 10, 10]), theirs)
    hyp = write(tmp_path / 'hyp', split(LINES[:5] + LINES[6:], [10, 10, 9]))
    for extra in ([], ['--json']):
        buf = io.StringIO()
        with redirect_stdout(buf):
            assert ts.main(['score', str(ref), str(hyp), *extra]) == 0
        out = buf.getvalue()
        assert text_leaks(out) == []
        assert '台词对上率' in out or '"line_rate"' in out


def test_diff_shows_both_texts_and_guesses_the_category_from_asr(tmp_path):
    hyp = list(LINES)
    dropped = hyp.pop(3)
    hyp.insert(10, ('周屿', '外面好像有人在敲门'))
    ref = write(tmp_path / 'ref', split(LINES, [10, 10, 10]), theirs)
    hyp_dir = write(tmp_path / 'hyp', split(hyp, [10, 10, 10]))
    raw = tmp_path / 'raw'
    raw.mkdir()
    # The dropped line is in the video's audio; the invented line is not.
    segs = [dict(start=float(k * 3), end=float(k * 3 + 2), text=t, speaker_id='S1') for k, (_, t) in enumerate(LINES[:10])]
    (raw / '0001-v1.json').write_text(json.dumps([{'start': 0.0, 'text': '旧版本'}], ensure_ascii=False), encoding='utf-8')
    (raw / '0001-v2.json').write_text(json.dumps(segs, ensure_ascii=False), encoding='utf-8')
    segs2 = [dict(start=float(k * 3), end=float(k * 3 + 2), text=t, speaker_id='S1') for k, (_, t) in enumerate(LINES[10:20])]
    (raw / '0002-v1.json').write_text(json.dumps(segs2, ensure_ascii=False), encoding='utf-8')
    out = tmp_path / 'diff.md'
    with redirect_stdout(io.StringIO()):
        assert ts.main(['diff', str(ref), str(hyp_dir), '--asr', str(raw), '--out', str(out)]) == 0
    md = out.read_text(encoding='utf-8')
    miss = next(line for line in md.splitlines() if line.startswith('缺 |'))
    assert dropped[1] in miss and '疑似漏写' in miss and '9.0 秒' in miss
    extra = next(line for line in md.splitlines() if line.startswith('多 |'))
    assert '外面好像有人在敲门' in extra and '疑似编句' in extra
    assert '## 第1集' in md and '## 第2集' in md
    # Under each episode heading, one line of that episode's numbers to sort episodes by.
    heads = re.findall(r'^## 第(\d+)集\n\n(.*)$', md, re.M)
    assert [ep for ep, _ in heads] == ['1', '2', '3']
    assert all(re.fullmatch(r'本集：台词对上率 [\d.]+%，对上 \d+，有出入 \d+，缺 \d+，多 \d+。', line) for _, line in heads)
    assert '缺 1' in heads[0][1] or '缺 1' in heads[1][1]


# ---- the root queue ----------------------------------------------------------------------------------------------------


@pytest.fixture()
def world(tmp_path, monkeypatch):
    ws, shells, state = tmp_path / 'workspace', tmp_path / 'shells', tmp_path / 'state'
    for d in [ws / '.learning-score' / sub for sub in ('requests', 'incoming', 'done', 'junk')] + [state]:
        d.mkdir(parents=True)
    write(shells / '剧壳-7', split(LINES, [10, 10, 10]), theirs, pad=True)
    write(ws / '剧本库' / '测试剧', split(LINES[:5] + LINES[6:], [10, 10, 9]))
    write(ws / '转写生产' / '测试剧-1' / 'episodes', split(LINES, [10, 10, 10]))
    monkeypatch.setattr(ts, 'W', str(ws))
    monkeypatch.setattr(ts, 'SHELL_ROOT', str(shells))
    monkeypatch.setattr(ts, 'STATE', str(state))
    monkeypatch.setattr(ts, 'POLL_SECONDS', 0.01)
    return dict(ws=ws, shells=shells, state=state, q=ws / '.learning-score')


def done(world, rid):
    return json.loads((world['q'] / 'done' / f'{rid}.json').read_text(encoding='utf-8'))


def test_a_queued_request_is_scored_with_numbers_only(world):
    buf = io.StringIO()
    with redirect_stdout(buf):
        assert ts.main(['request', '测试剧', '--shell', '7', '--by', '技术管理', '--wait', '0.03']) == 3
    rid = buf.getvalue().split('：', 1)[1].split('（', 1)[0]
    assert (world['q'] / 'requests' / f'{rid}.json').exists()
    with redirect_stdout(io.StringIO()):
        [res] = ts.serve(4)
    assert res['status'] == 'scored' and res['by'] == '技术管理'
    assert res['result']['total']['missing'] == 1 and res['result']['total']['same'] == 29
    assert not (world['q'] / 'requests' / f'{rid}.json').exists()
    assert text_leaks((world['q'] / 'done' / f'{rid}.json').read_text(encoding='utf-8')) == []
    log = [json.loads(x) for x in (world['state'] / 'score-log.jsonl').read_text(encoding='utf-8').splitlines()]
    assert log[0]['id'] == rid and log[0]['result'] is None and log[0]['total']['same'] == 29
    buf = io.StringIO()
    with redirect_stdout(buf):
        assert ts.main(['status', rid]) == 0
    assert '台词对上率' in buf.getvalue() and text_leaks(buf.getvalue()) == []


def test_production_requests_read_the_episodes_folder(world):
    rid = ts.submit(dict(shell='7', folder='测试剧-1', source='production'))
    with redirect_stdout(io.StringIO()):
        ts.serve(4)
    assert done(world, rid)['result']['total']['line_rate'] == 100.0


def test_each_original_is_scored_a_limited_number_of_times_a_day(world):
    first = ts.submit(dict(shell='7', folder='测试剧'))
    with redirect_stdout(io.StringIO()):
        ts.serve(1)
    second = ts.submit(dict(shell='7', folder='测试剧'))
    with redirect_stdout(io.StringIO()):
        ts.serve(1)
    assert done(world, first)['status'] == 'scored'
    assert done(world, second)['status'] == 'rejected' and '今天已经打过' in done(world, second)['reason']


def test_a_raised_daily_cap_scores_again(world):
    with redirect_stdout(io.StringIO()):
        for _ in range(2):
            ts.submit(dict(shell='7', folder='测试剧'))
            ts.serve(1)
        ts.submit(dict(shell='7', folder='测试剧'))
        [res] = ts.serve(2)
    assert res['status'] == 'scored'


@pytest.mark.parametrize('cap', ['0', '-1', 'four', ''])
def test_serve_refuses_a_daily_cap_below_one(cap):
    with pytest.raises(SystemExit) as stop, redirect_stderr(io.StringIO()):
        ts.main(['serve', '--scores-per-day', cap])
    assert stop.value.code == 2


def test_the_service_passes_its_daily_cap_from_the_environment():
    unit = (HERE / 'muse-learning-score.service').read_text(encoding='utf-8')
    env = dict(re.findall(r'^Environment=(\w+)=(\S*)$', unit, re.M))
    [command] = re.findall(r'^ExecStart=(.+)$', unit, re.M)
    words = [re.sub(r'\$\{(\w+)\}', lambda m: env[m.group(1)], w) for w in command.split()]
    assert words[words.index('serve') + 1:] == ['--scores-per-day', '4']


def test_a_symlinked_transcription_folder_is_refused(world, tmp_path):
    outside = write(tmp_path / 'elsewhere', split(LINES, [10, 10, 10]))
    os.symlink(outside, world['ws'] / '剧本库' / '链接剧')
    rid = ts.submit(dict(shell='7', folder='链接剧'))
    with redirect_stdout(io.StringIO()):
        ts.serve(4)
    res = done(world, rid)
    assert res['status'] == 'rejected' and '符号链接' in res['reason']


def test_a_symlinked_episode_file_is_refused(world, tmp_path):
    target = tmp_path / 'secret.md'
    target.write_text(ours(LINES[:10], 1), encoding='utf-8')
    folder = world['ws'] / '剧本库' / '一集链接'
    folder.mkdir()
    os.symlink(target, folder / '第1集.md')
    rid = ts.submit(dict(shell='7', folder='一集链接'))
    with redirect_stdout(io.StringIO()):
        ts.serve(4)
    assert done(world, rid)['status'] == 'rejected' and '符号链接' in done(world, rid)['reason']


@pytest.mark.parametrize('body, reason', [
    (dict(shell='8', folder='测试剧'), '没有这部剧壳原稿'),
    (dict(shell='7', folder='没有这部'), '找不到这部转写'),
])
def test_unknown_originals_and_transcriptions_are_rejected(world, body, reason):
    rid = ts.submit(body)
    with redirect_stdout(io.StringIO()):
        ts.serve(4)
    assert done(world, rid)['status'] == 'rejected' and reason in done(world, rid)['reason']


def test_a_request_whose_id_does_not_match_its_file_name_is_rejected(world):
    (world['q'] / 'requests' / 'abc.json').write_text(json.dumps(dict(id='xyz', shell='7', folder='测试剧')), encoding='utf-8')
    with redirect_stdout(io.StringIO()):
        [res] = ts.serve(4)
    assert res['status'] == 'rejected' and 'id' in res['reason']
    assert not (world['q'] / 'requests' / 'abc.json').exists()


@pytest.mark.parametrize('body', [
    dict(shell='7a', folder='测试剧'), dict(shell='7', folder='../剧本库'), dict(shell='7', folder='.hidden'),
    dict(shell='7', folder='a/b'), dict(shell='7', folder='测试剧', source='elsewhere'), dict(shell='7', folder='测试剧', episodes=[1, 2]),
    dict(shell='7', folder='测试剧', full='yes'), dict(shell='7', folder='测试剧', episodes='1-x'), dict(shell=7, folder='测试剧'),
])
def test_malformed_requests_are_refused(body):
    with pytest.raises(ts.InputError):
        ts.fields(body)


def test_stale_temp_files_are_cleared_from_incoming(world):
    old, fresh = world['q'] / 'incoming' / '.old.json.part', world['q'] / 'incoming' / '.new.json.part'
    old.write_text('{}')
    fresh.write_text('{}')
    os.utime(old, (time.time() - 3600, time.time() - 3600))
    with redirect_stdout(io.StringIO()):
        assert ts.serve(4) == []
    assert not old.exists() and fresh.exists()


def test_a_queued_request_is_the_only_entry_it_leaves_in_requests(world):
    rid = ts.submit(dict(shell='7', folder='测试剧'))
    assert sorted(os.listdir(world['q'] / 'requests')) == [rid + '.json']
    assert os.listdir(world['q'] / 'incoming') == []


def test_anything_else_in_requests_is_cleared_at_once(world):
    req = world['q'] / 'requests'
    (req / 'note.txt').write_text('x')
    (req / '.half.json.part').write_text('{')
    (req / 'empty').mkdir()
    (req / 'full').mkdir()
    (req / 'full' / 'a.md').write_text('x')
    (req / 'odd.json').mkdir()
    (req / 'odd.json' / 'b.md').write_text('x')
    with redirect_stdout(io.StringIO()):
        ts.serve(4)
    assert os.listdir(req) == []
    assert sorted(os.listdir(p) for p in (world['q'] / 'junk').iterdir()) == [['a.md'], ['b.md']]


def test_a_request_queued_during_a_run_is_answered_in_the_same_run(world, monkeypatch):
    real, late = ts.serve_one, []

    def serve_one(*args):
        if not late:
            late.append(ts.submit(dict(shell='7', folder='测试剧')))
        return real(*args)

    monkeypatch.setattr(ts, 'serve_one', serve_one)
    first = ts.submit(dict(shell='7', folder='测试剧'))
    with redirect_stdout(io.StringIO()):
        results = ts.serve(4)
    assert [r['id'] for r in results] == [first, late[0]]
    assert os.listdir(world['q'] / 'requests') == []


def test_a_run_stops_at_its_limit_and_leaves_the_rest_queued(world):
    ids = {ts.submit(dict(shell='7', folder='测试剧')), ts.submit(dict(shell='7', folder='测试剧'))}
    with redirect_stdout(io.StringIO()):
        [res] = ts.serve(4, limit=1)
    assert os.listdir(world['q'] / 'requests') == [(ids - {res['id']}).pop() + '.json']
