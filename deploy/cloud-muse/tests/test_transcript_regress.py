"""Regression cases for transcription accuracy: what each check calls fixed, repeated or for review, the general draft checks,
and the exam-list refusal."""
from __future__ import annotations

import importlib.util
import io
import json
import pathlib
from contextlib import redirect_stderr, redirect_stdout

import pytest

HERE = pathlib.Path(__file__).resolve().parents[1] / 'learning'

# An invented drama; no line, name or scene comes from a real script or video.
DRAMA = '雾港来信'
HONGGUO = '7600000000000000123'

EP1 = """第1集

1-1 码头 日 外
人物：林夏、老陈、周屿
▲林夏把信封压在胸前。
林夏：老陈，船今天开吗？
老陈：雾太大，开不了。
周屿：那我陪你等。
"""

# The draft the testers found faults in: a gesture given to the wrong person, a prop misnamed, a subtitle line left out, two
# lines swapped, a character left off a cast line, a reaction shot merged away, and notes that mix time formats and claim a
# body wording the body does not use.
BAD = """第2集

2-1 码头仓库 日 内
人物：林夏、老陈
▲林夏和老陈并肩站在门口，两手插在裤袋里。
林夏：船长说下午可以走。
▲老陈把一只罐子递给林夏。
林夏（捧着罐子）：好香啊。
老陈：雾散了一点。
老陈：别着急。
林夏：那就走吧。

2-2 灯塔下 夜 外
人物：林夏
▲海风把她的围巾吹起来。
周屿：你还在等？
林夏：我在等他回来，等到天亮也没关系。

## 说明（拿不准的地方）
1. 01:31.5–133 林夏捧罐子那一段，按画面写。
2. 正文按字幕写「船长说下午就走」。
3. 01:50 那一帧老陈已经离开。
"""

GOOD = """第2集

2-1 码头仓库 日 内
人物：林夏、老陈
▲林夏两手插在裤袋里，老陈一手叉腰，两人站在门口。
林夏：船长说下午可以走。
▲老陈把一只白瓷碗递给林夏。
林夏（捧着碗）：好香啊。
老陈：别着急。
老陈：雾散了一点。
林夏：那就走吧。
老陈：路上小心。

2-2 灯塔下 夜 外
人物：林夏、周屿
▲海风把她的围巾吹起来。
周屿：你还在等？
林夏：我在等他回来，
▲周屿低下头，没有说话。
林夏：等到天亮也没关系。

## 说明（拿不准的地方）
1. 01:31.5–01:33 林夏捧碗那一段，按画面写。
2. 正文按字幕写「船长说下午可以走」。
3. 01:50 那一帧老陈还在门口。
"""

# A rerun that describes the gesture and the prop in words the checks do not know.
VAGUE = GOOD.replace('老陈一手叉腰', '老陈站在一旁').replace('白瓷碗', '白色的器皿').replace('（捧着碗）', '')


def check(kind, **kw):
    return dict(kind=kind, **kw)


CASES = [
    dict(id='case-gesture', title='动作姿态', checks=[
        check('must_not', anchor='船长说下午可以走', lines='action', pattern='插(在|进)?(裤)?(兜|袋)', who=['老陈']),
        check('must_have', anchor='船长说下午可以走', pattern='叉腰', who=['老陈'], missing='review'),
        check('must_not', scope='notes', window=[108, 112], pattern='离开', who=['老陈']),
    ]),
    dict(id='case-prop', title='道具', checks=[
        check('must_not', anchor='好香啊', pattern='罐'),
        check('must_have', anchor='好香啊', pattern='碗', missing='review'),
    ]),
    dict(id='case-line', title='漏对白', checks=[check('says', text='路上小心', missing='repeated')]),
    dict(id='case-order', title='对白顺序', checks=[check('order', first='别着急', then='雾散了一点', missing='review')]),
    dict(id='case-cast', title='人物在场', checks=[check('cast_has', anchor='你还在等', name='周屿')]),
    dict(id='case-cut', title='切镜', checks=[
        check('must_have', between=['我在等他回来', '等到天亮'], lines='action', pattern='周屿', missing='repeated'),
    ]),
    dict(id='case-time', title='时间格式', checks=[check('rule', rule='R1')]),
    dict(id='case-notes', title='核对单', checks=[check('rule', rule='R2')]),
]


def load():
    spec = importlib.util.spec_from_file_location('transcript_regress_under_test', HERE / 'transcript_regress.py')
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


tr = load()


@pytest.fixture()
def world(tmp_path):
    root = tmp_path / '剧本库'
    folder = root / DRAMA
    folder.mkdir(parents=True)
    (folder / '第1集.md').write_text(EP1, encoding='utf-8')
    (folder / '第2集-旧.md').write_text(BAD, encoding='utf-8')
    (folder / '第2集-新.md').write_text(GOOD, encoding='utf-8')
    (folder / '第2集-含糊.md').write_text(VAGUE, encoding='utf-8')
    cases = [dict(case, drama=DRAMA, hongguo=HONGGUO, episode=2, baseline='%s/第2集-旧.md' % DRAMA,
                  evidence=['已测/%s.jpg' % case['id']]) for case in CASES]
    path = tmp_path / '用例.json'
    write_cases(path, cases)
    exams = tmp_path / 'exam-list.json'
    exams.write_text(json.dumps(dict(kind='exam-list', version=2, entries=[
        dict(title='别的考题', names=['别的考题', '别的考题·下'], works=['hongguo:7600000000000000999'], shells=['9'])]),
        ensure_ascii=False), encoding='utf-8')
    return dict(root=root, folder=folder, cases=path, exams=exams, tmp=tmp_path)


def write_cases(path, cases):
    path.write_text(json.dumps(dict(kind='transcript-regress-cases', version=1, cases=cases), ensure_ascii=False), encoding='utf-8')


def run(w, *extra, cases=None):
    out, err = io.StringIO(), io.StringIO()
    with redirect_stdout(out), redirect_stderr(err):
        code = tr.main(['check', str(cases or w['cases']), str(w['root']), '--exam-list', str(w['exams']), *extra])
    return code, out.getvalue(), err.getvalue()


def verdicts(w, *extra):
    code, out, err = run(w, *extra, '--json')
    assert err == ''
    return code, {c['id']: c['verdict'] for c in json.loads(out)['cases']}, json.loads(out)


def test_every_case_comes_out_repeated_on_the_draft_it_was_written_from(world):
    code, got, _ = verdicts(world, '--baseline')
    assert code == 1
    assert got == {c['id']: 'repeated' for c in CASES}


def test_a_rerun_that_fixes_every_fault_comes_out_fixed_and_exits_zero(world):
    code, got, _ = verdicts(world, '--name', '{drama}/第{episode}集-新.md')
    assert code == 0
    assert set(got.values()) == {'fixed'}


def test_a_gesture_or_prop_described_in_new_words_goes_to_review_rather_than_fixed(world):
    code, got, res = verdicts(world, '--name', '{drama}/第{episode}集-含糊.md')
    assert code == 1
    assert got['case-gesture'] == 'review' and got['case-prop'] == 'review'
    assert got['case-line'] == 'fixed'
    gesture = next(c for c in res['cases'] if c['id'] == 'case-gesture')
    assert [c['verdict'] for c in gesture['checks']] == ['fixed', 'review', 'fixed']


def test_text_report_counts_verdicts_and_lists_evidence_only_for_unfixed_cases(world):
    code, out, err = run(world, '--baseline')
    assert code == 1 and err == ''
    assert '又错了 8、要人看 0、好了 0' in out
    assert '已测/case-prop.jpg' in out
    assert '第2集-旧.md 第5行「插在裤袋」' in out
    assert out.count('- %s/第2集-旧.md：' % DRAMA) == 1
    code, out, _ = run(world, '--name', '{drama}/第{episode}集-新.md')
    assert code == 0 and '已测/' not in out


@pytest.mark.parametrize('line, names, want', [
    ('▲林夏和老陈并肩站在门口，两手插在裤袋里。', ['林夏', '老陈'], {'林夏', '老陈'}),
    ('▲林夏两手插在裤袋里，老陈一手叉腰。', ['林夏', '老陈'], {'林夏'}),
    ('▲老陈一手叉腰，林夏两手插在裤袋里。', ['林夏', '老陈'], {'林夏'}),
    ('▲林夏看着老陈，把手插在裤袋里。', ['林夏', '老陈'], {'林夏'}),
    ('▲林夏把信折好。她把手插在裤袋里。', ['林夏', '老陈'], {'林夏'}),
    ('▲她把手插在裤袋里。', ['林夏', '老陈'], None),
])
def test_a_gesture_belongs_to_the_names_that_open_its_clause(line, names, want):
    text = tr.compact(line)
    assert tr.subject(text, text.index('插'), names) == want


@pytest.mark.parametrize('line, bad', [
    ('1. 01:31.5–133 一段', True),
    ('1. 0:60–1:39 一段', True),
    ('1. 01:50–10 一段', True),
    ('1. 00:89.5 一帧', True),
    ('1. 00:43.5–49 一段', False),
    ('1. 1:53.5–1:57 一段', False),
    ('1. 131.5–133 秒一段', False),
    ('1. 02:24:51 发送', False),
])
def test_r1_flags_seconds_past_sixty_ranges_ending_in_total_seconds_and_backward_ranges(tmp_path, line, bad):
    p = tmp_path / '第1集.md'
    p.write_text('第1集\n\n## 说明\n%s\n' % line, encoding='utf-8')
    assert bool(tr.rule_r1(tr.Draft(str(p)))) == bad


def test_r2_checks_quotes_the_notes_say_the_body_uses_and_claims_that_a_speaker_has_no_line(tmp_path):
    p = tmp_path / '第1集.md'
    p.write_text('第1集\n\n1-1 码头 日 外\n人物：林夏、老陈\n林夏：杂总。\n老陈：骂人的吧？\n\n## 说明\n'
                 '1. 字幕作「杂息？」。正文按字幕写「杂总」，老陈那句写「骂人呢吧？」。\n'
                 '2. 正文按「码头工人甲至丁」分句。\n'
                 '3. 林夏、老陈两个人一句台词都没有。\n', encoding='utf-8')
    found = tr.rule_r2(tr.Draft(str(p)))
    assert [f['what'] for f in found] == ['说正文写「骂人呢吧？」，正文里没有', '说林夏、老陈没有台词，正文里有']
    assert all(f['at'].startswith('第1集.md 第') for f in found)


@pytest.mark.parametrize('note, flagged', [
    ('3. 林夏一句台词都没有。', True),
    ('3. 66–70 秒林夏看着信封，一句话也没说；70 秒她转身。', False),
    ('3. 1:05–1:10 林夏一句话也没说。', False),
    ('3. 1-1 里林夏一句话也没说。', False),
    ('3. 第1场林夏一句台词都没有。', False),
    ('3. 林夏全集都没有台词，1:05 那句是老陈的。', True),
    ('3. 2026-12-06 复看：林夏一句台词都没有。', True),
])
def test_r2_takes_a_no_line_claim_with_seconds_a_time_or_a_scene_to_speak_of_that_moment_only(tmp_path, note, flagged):
    p = tmp_path / '第1集.md'
    p.write_text('第1集\n\n1-1 码头 日 外\n人物：林夏、老陈\n林夏：杂总。\n老陈：骂人的吧？\n\n## 说明\n%s\n' % note,
                 encoding='utf-8')
    assert [f['what'] for f in tr.rule_r2(tr.Draft(str(p)))] == (['说林夏没有台词，正文里有'] if flagged else [])


def test_notes_include_a_separate_checklist_named_after_the_draft(tmp_path):
    p = tmp_path / '第1集.md'
    p.write_text('第1集\n\n1-1 码头 日 外\n人物：林夏\n林夏：杂总。\n', encoding='utf-8')
    (tmp_path / '第1集-核对单.md').write_text('| 01:02 | 正文写「杂种」 |\n| 01:66 | 帧 |\n', encoding='utf-8')
    draft = tr.Draft(str(p))
    assert [f['at'] for f in tr.rule_r2(draft)] == ['第1集-核对单.md 第1行']
    assert [f['at'] for f in tr.rule_r1(draft)] == ['第1集-核对单.md 第2行']


def test_a_rerun_beside_its_baseline_and_the_rerun_s_checklist_are_not_the_baseline_s_notes(tmp_path):
    p = tmp_path / '第1集.md'
    p.write_text('第1集\n\n1-1 码头 日 外\n人物：林夏\n林夏：杂总。\n', encoding='utf-8')
    (tmp_path / '第1集-核对单2.md').write_text('| 01:66 | 帧 |\n', encoding='utf-8')
    (tmp_path / '第1集-回归1-abc.md').write_text('第1集\n\n## 说明\n| 01:77 | 帧 |\n', encoding='utf-8')
    (tmp_path / '第1集-回归1-abc-核对单.md').write_text('| 01:88 | 正文写「杂种」 |\n', encoding='utf-8')
    draft = tr.Draft(str(p))
    assert sorted({ln.label for ln in draft.notes}) == ['第1集-核对单2.md']
    assert [f['at'] for f in tr.rule_r1(draft)] == ['第1集-核对单2.md 第1行']
    assert tr.rule_r2(draft) == []


def test_r3_lists_speakers_off_their_scene_cast_line_and_r4_names_no_earlier_episode_uses(world):
    draft = tr.Draft(str(world['folder'] / '第2集-旧.md'))
    assert [f['what'] for f in tr.rule_r3(draft)] == ['周屿 说话，但不在这场的人物行']
    (world['folder'] / '第2集-旧.md').write_text(BAD.replace('周屿：你还在等？', '船夫：你还在等？'), encoding='utf-8')
    assert tr.rule_r4(tr.Draft(str(world['folder'] / '第2集-旧.md')), 2) == ['船夫']
    assert tr.rule_r4(tr.Draft(str(world['folder'] / '第1集.md')), 1) is None


def test_a_missing_anchor_sends_the_check_to_review(world):
    cases = [dict(id='case-anchor', drama=DRAMA, episode=2, baseline='%s/第2集-旧.md' % DRAMA,
                  checks=[check('must_not', anchor='这句不在稿子里', pattern='罐')])]
    write_cases(world['cases'], cases)
    code, got, res = verdicts(world, '--baseline')
    assert code == 1 and got == {'case-anchor': 'review'}
    assert '找不到定位用的台词' in res['cases'][0]['checks'][0]['reason']


@pytest.mark.parametrize('drama, hongguo', [('别的考题', None), ('别的考题·下（重制）', None), ('雾港来信', '7600000000000000999')])
def test_a_case_on_an_exam_list_is_refused_by_id_before_any_draft_is_read(world, drama, hongguo):
    case = dict(id='case-exam', drama=drama, episode=1, baseline='不存在/第1集.md', checks=[check('rule', rule='R1')])
    if hongguo:
        case['hongguo'] = hongguo
    write_cases(world['cases'], [case])
    code, out, err = run(world, '--baseline')
    assert code == 2 and out == ''
    assert 'case-exam' in err and '考题名单' in err
    assert '别的考题' not in err and '读不了' not in err


def test_the_exam_list_is_required_and_must_look_like_one(world):
    with redirect_stderr(io.StringIO()), pytest.raises(SystemExit) as e:
        tr.main(['check', str(world['cases']), str(world['root']), '--baseline'])
    assert e.value.code == 2
    world['exams'].write_text('{"dramas": []}', encoding='utf-8')
    code, _, err = run(world, '--baseline')
    assert code == 2 and '不像考题名单' in err


@pytest.mark.parametrize('bad, message', [
    (dict(colour='red'), '不认识的字段'),
    (dict(checks=[check('must_not', scope='notes', anchor='好香啊', pattern='罐')]), '不用 anchor'),
    (dict(checks=[check('must_have', between=['我在等他回来', '等到天亮'], after=1, pattern='周屿', missing='review')]), '不认识的字段'),
    (dict(checks=[check('must_have', pattern='碗')]), '少了 missing'),
    (dict(checks=[check('must_not', pattern='(')]), '不是正则'),
    (dict(checks=[check('rule', rule='R4')]), 'rule 要是'),
    (dict(baseline='../外面/第2集.md'), '不在'),
])
def test_malformed_cases_are_refused(world, bad, message):
    case = dict(id='case-bad', drama=DRAMA, episode=2, baseline='%s/第2集-旧.md' % DRAMA, checks=[check('rule', rule='R1')])
    case.update(bad)
    write_cases(world['cases'], [case])
    code, out, err = run(world, '--baseline')
    assert code == 2 and out == '' and message in err


def test_name_must_carry_drama_and_episode(world):
    code, _, err = run(world, '--name', '第2集-新.md')
    assert code == 2 and '{drama}' in err
