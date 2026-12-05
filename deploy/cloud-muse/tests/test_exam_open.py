"""Opening a transcription exam: when its result settles, what voids it, and what reaches Bots only after the console opens it."""
from __future__ import annotations

import importlib.util
import io
import json
import os
import pathlib
import sqlite3
import subprocess
import sys
from contextlib import redirect_stderr, redirect_stdout

import pytest

HERE = pathlib.Path(__file__).resolve().parents[1] / 'learning'

# Invented drama, ids and lines; nothing comes from a real script.
SHELL = '901'
HONGGUO = '7600000000000000901'
TITLE = '雾港来信'
SHEET = '2026-12-06'
SHEET_AT = '2026-12-06T17:30:00+08:00'
ORIGINAL = {
    1: ['林夏：老陈，第一封信寄出去了吗？', '老陈：还没有，雾太大了，船不开。', '林夏：那我明天再来问一次。', '老陈：明天也未必能开船。'],
    2: ['林夏：今天的雾散了一点。', '老陈：船长说下午可以走。', '林夏：那就把信都交给他。', '老陈：你自己不跟着去吗？'],
    3: ['林夏：我在码头等他回来。', '老陈：等到天黑也不一定。', '林夏：那我就等到天亮。', '老陈：随你吧，我给你留灯。'],
}
SECRET = 'ROOT-ONLY-SECRET-TEXT'


def load():
    spec = importlib.util.spec_from_file_location('exam_open_under_test', HERE / 'exam_open.py')
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def git(cwd, *args):
    env = dict(os.environ, GIT_AUTHOR_NAME='t', GIT_AUTHOR_EMAIL='t@example.invalid', GIT_COMMITTER_NAME='t',
               GIT_COMMITTER_EMAIL='t@example.invalid')
    return subprocess.run(['git', '-C', str(cwd), *args], check=True, env=env, capture_output=True, text=True).stdout


def folder(n):
    return '%s-%s-考%s-第%d遍' % (TITLE, HONGGUO, SHEET.replace('-', ''), n)


@pytest.fixture()
def world(tmp_path):
    eo = load()
    home = tmp_path / 'exam'
    home.mkdir()
    ws = tmp_path / 'muse-cloud' / 'workspace'
    for d in ('知识库', '转写生产', '转写监督'):
        (ws / d).mkdir(parents=True)
    kb = ws / '知识库'
    (kb / 'README.md').write_text('# 知识库\n', encoding='utf-8')
    git(kb, 'init', '-q')
    git(kb, 'add', '-A')
    git(kb, 'commit', '-q', '-m', 'start')
    orig = tmp_path / 'originals' / ('剧壳-' + SHELL)
    orig.mkdir(parents=True)
    for ep, lines in ORIGINAL.items():
        (orig / ('第%03d集.md' % ep)).write_text('\n'.join(lines) + '\n', encoding='utf-8')
    db = tmp_path / 'state.sqlite'
    con = sqlite3.connect(db)
    con.execute("CREATE TABLE exam_dramas(id INTEGER PRIMARY KEY,category TEXT NOT NULL,hide TEXT NOT NULL,title TEXT,"
                "hold_json TEXT NOT NULL,give_json TEXT NOT NULL,note TEXT,added_by TEXT NOT NULL,added_at INTEGER NOT NULL,"
                "opened_by TEXT,opened_at INTEGER)")
    hold = dict(shells=[SHELL], names=['雾港来信，归期未定'], works=['hongguo:' + HONGGUO])
    con.execute("INSERT INTO exam_dramas(category,hide,title,hold_json,give_json,added_by,added_at) VALUES('exam','script',?,?,'{}','t',0)",
                (hold['names'][0], json.dumps(hold, ensure_ascii=False)))
    con.commit()
    con.close()
    console = tmp_path / 'console'
    console.mkdir()
    (console / 'exam-audit.mjs').write_text(
        'import json, os, sys\n'
        'p = os.path.join(os.path.dirname(os.path.abspath(__file__)), "audit.json")\n'
        'print(json.dumps(json.load(open(p)) if os.path.exists(p) else {"bots": [], "entries": []}))\n', encoding='utf-8')
    ops = tmp_path / 'ops'
    ops.mkdir()
    (ops / 'exam_ops.py').write_text(
        'import json, os\n'
        'class Stop(Exception):\n    pass\n'
        'HERE = os.path.dirname(os.path.abspath(__file__))\n'
        'def run_check(since):\n'
        '    open(os.path.join(HERE, "since.txt"), "w").write(str(since))\n'
        '    return ""\n'
        'def touches(report, shell):\n'
        '    p = os.path.join(HERE, "touched.json")\n'
        '    return json.load(open(p)) if os.path.exists(p) else []\n', encoding='utf-8')
    (home / 'state.json').write_text(json.dumps(dict(slips=[dict(date=SHEET, shell=SHELL, at=SHEET_AT)]), ensure_ascii=False),
                                     encoding='utf-8')
    sched = dict(drawDay='2026-12-04', examEpisodesPerPass=2,
                 dramas={SHELL: dict(title=TITLE, hongguo=HONGGUO, hongguoTitle=TITLE, episodes=3)})
    (home / 'schedule.json').write_text(json.dumps(sched, ensure_ascii=False), encoding='utf-8')
    eo.HOME, eo.SCORE_LOG, eo.CONSOLE_DB, eo.ORIGINALS = str(home), str(tmp_path / 'score-log.jsonl'), str(db), str(tmp_path / 'originals')
    eo.WORKSPACE_PARENT, eo.NODE, eo.CONSOLE = str(tmp_path / 'muse-cloud'), sys.executable, str(console)
    eo.SESSIONS, eo.BOTS, eo.EXAM_OPS = str(tmp_path / 'sessions'), str(tmp_path / 'bots.json'), str(ops / 'exam_ops.py')
    eo.AB_LOG = str(home / 'ab-log.jsonl')
    eo.GUARD_FILE = str(tmp_path / 'exam-guard.json')
    return dict(eo=eo, root=tmp_path, home=home, ws=ws, kb=kb, db=db, console=console, ops=ops)


def held_pass(world, n, day=SHEET, lines=None):
    base = world['home'] / 'held' / day / folder(n)
    (base / 'episodes').mkdir(parents=True)
    for ep in (1, 2):
        text = lines or ORIGINAL[ep]
        (base / 'episodes' / ('第%d集.md' % ep)).write_text('\n'.join(text) + '\n', encoding='utf-8')
    return base


def scored(world, n, served_at):
    row = dict(id='r%d' % n, shell=SHELL, folder=folder(n), source='production', by='视频转写主编', status='scored',
               served_at=served_at, total=dict(line_rate=90.0 + n, speaker_rate=100.0, person_rate=100.0, same=8, differ=0,
                                               missing=0, extra=0))
    with open(world['root'] / 'score-log.jsonl', 'a', encoding='utf-8') as f:
        f.write(json.dumps(row, ensure_ascii=False) + '\n')


# A stand-in for the console's exam-open.mjs with its arguments, exit codes and output. Files beside it steer it: list.json
# (fields per entry id merged into --list rows), old-list (rows without `open` and `scriptIds`), gone (the entry is not on
# the list), fail (any other failure). It writes the --guard-file it was given to guard-file beside it.
EXAM_OPEN = r'''
import json, os, sqlite3, sys
a = sys.argv[1:]
here = os.path.dirname(os.path.abspath(__file__))
def arg(k):
    return a[a.index(k) + 1]
def flag(name):
    return os.path.exists(os.path.join(here, name))
assert arg("--records")
con = sqlite3.connect(arg("--db"))
if "--list" in a:
    extra = json.load(open(os.path.join(here, "list.json"))) if flag("list.json") else {}
    rows = []
    for i, category, opened_by, opened_at in con.execute("SELECT id, category, opened_by, opened_at FROM exam_dramas ORDER BY id"):
        row = dict(id=i, category=category, state="listed", scripts=1, open=dict(by=opened_by, at=opened_at) if opened_at else None,
                   scriptIds=[100 + i])
        row.update(extra.get(str(i), {}))
        if flag("old-list"):
            row.pop("open"), row.pop("scriptIds")
        rows.append(row)
    print(json.dumps(dict(entries=rows, wroteFile=False)))
    sys.exit(0)
assert arg("--exam-file").startswith("/")
entry = int(arg("--entry"))
if flag("gone"):
    sys.stderr.write("exam-open: not on the list: %d\n" % entry)
    sys.exit(1)
if flag("fail"):
    sys.stderr.write("database is locked\n")
    sys.exit(1)
con.execute("UPDATE exam_dramas SET opened_at=1700000000000, opened_by=? WHERE id=?", (arg("--actor"), entry))
con.commit()
if "--guard-file" in a:
    open(os.path.join(here, "guard-file"), "w").write(arg("--guard-file"))
print(json.dumps(dict(entries=[dict(id=entry, state="opened")], wroteFile=True)))
'''


def allow_open(world):
    (world['console'] / 'exam-open.mjs').write_text(EXAM_OPEN, encoding='utf-8')


def run(world, now='2026-12-07T12:00:00+08:00', *extra):
    out, err = io.StringIO(), io.StringIO()
    with redirect_stdout(out), redirect_stderr(err):
        code = world['eo'].main(['--now', now, *extra])
    record = json.loads((world['home'] / 'opened.json').read_text(encoding='utf-8'))
    return code, record['转写-' + SHEET], out.getvalue() + err.getvalue()


def four_scored(world):
    for n in (1, 2, 3, 4):
        held_pass(world, n)
        scored(world, n, '2026-12-06T1%d:00:00+00:00' % n)


def bot_visible(world):
    """Every file written under the workspace, except the knowledge base's .git; a symlink a Bot planted is its own, not text."""
    return ''.join(p.read_text(encoding='utf-8', errors='replace') for p in world['ws'].rglob('*')
                   if not p.is_symlink() and p.is_file() and '.git' not in p.parts)


def test_nothing_happens_before_four_passes_are_scored(world):
    for n in (1, 2, 3):
        held_pass(world, n)
        scored(world, n, '2026-12-06T1%d:00:00+00:00' % n)
    code, rec, _ = run(world)
    assert code == 0 and rec['stage'] == 'scoring'
    assert not (world['kb'] / '考后').exists() and not (world['ws'] / '学习集').exists()


def test_the_first_four_scores_after_the_sheet_are_the_result_and_nothing_reaches_bots_before_the_console_opens(world):
    held_pass(world, 9)
    scored(world, 9, '2026-12-06T09:00:00+00:00')
    four_scored(world)
    held_pass(world, 5)
    scored(world, 5, '2026-12-06T20:00:00+00:00')
    code, rec, out = run(world)
    assert code == 0 and rec['stage'] == 'checked' and rec['verdict'] == '有效'
    assert [s['folder'] for s in rec['scores']] == [folder(n) for n in (1, 2, 3, 4)] and rec['practice'] == 1
    assert '等管理台能开放考题' in out
    assert not (world['kb'] / '考后').exists() and not (world['ws'] / '学习集').exists()
    assert TITLE not in bot_visible(world)
    assert (world['home'] / 'kb-check').is_dir() and (world['home'] / 'open' / ('转写-%s-audit.json' % SHEET)).exists()


def kb_dir(world):
    return world['kb'] / '考后' / ('转写-%s-%s' % (SHEET, TITLE))


def test_opening_writes_the_whole_post_exam_folder_into_the_knowledge_base_and_keeps_the_held_passes(world):
    four_scored(world)
    allow_open(world)
    code, rec, _ = run(world)
    assert code == 0 and rec['stage'] == 'released'
    d = kb_dir(world)
    original = (d / '原稿' / '第001-003集.md').read_text(encoding='utf-8')
    assert all(line.split('：')[1] in original for lines in ORIGINAL.values() for line in lines)
    assert '第1集' in (d / '第1遍' / '稿.md').read_text(encoding='utf-8')
    assert '逐句对照' in (d / '第4遍' / '对照.md').read_text(encoding='utf-8')
    index = (d / '索引.md').read_text(encoding='utf-8')
    assert '结果有效' in index and '因为打满 4 遍分' in index and '91.0%' in index and '视频转写主编' in index
    assert '[第001-003集](原稿/第001-003集.md)' in index and '[对照](第2遍/对照.md)' in index
    assert '- 第2遍：[对照](第2遍/对照.md)、[稿](第2遍/稿.md)' in index and '管理台剧本库：#101。' in index
    for page in d.rglob('*.md'):
        text = page.read_text(encoding='utf-8')
        assert text.startswith('---\ntitle: ') and 'privacy: company' in text and 'works: ["hongguo:%s"]' % HONGGUO in text
        assert 'dramas: ["%s"]' % TITLE in text and 'scripts: [101]' in text
    assert git(world['kb'], 'log', '-1', '--format=%an %s').startswith('exam_ops 考后：转写-%s' % SHEET)
    assert git(world['kb'], 'status', '--porcelain') == ''
    assert sorted(p.name for p in (world['home'] / 'held' / SHEET).iterdir()) == [folder(n) for n in (1, 2, 3, 4)]
    assert not (world['ws'] / '学习集').exists()
    assert not (world['console'] / 'guard-file').exists(), 'without a fingerprint file the console is not asked to write one'
    assert '已开放（有效）' in (world['ws'] / '转写监督' / '考后待写.md').read_text(encoding='utf-8')
    assert sqlite3.connect(world['db']).execute('SELECT opened_by FROM exam_dramas WHERE id=1').fetchone() == ('root:exam_ops',)
    code, again, _ = run(world, '2026-12-07T13:00:00+08:00')
    assert code == 0 and again == rec


def test_opening_rewrites_the_exam_guard_fingerprints_so_the_knowledge_base_takes_the_folder(world):
    four_scored(world)
    allow_open(world)
    guard = world['root'] / 'exam-guard.json'
    guard.write_text('{}', encoding='utf-8')
    code, rec, _ = run(world)
    assert code == 0 and rec['stage'] == 'released'
    assert (world['console'] / 'guard-file').read_text(encoding='utf-8') == str(guard)


def test_a_cheating_bot_voids_the_result_and_the_drama_still_opens(world):
    four_scored(world)
    allow_open(world)
    (world['console'] / 'audit.json').write_text(json.dumps(dict(bots=[dict(bot='考生', verdict='certain', void=[1])])), encoding='utf-8')
    code, rec, _ = run(world)
    assert code == 0 and rec['stage'] == 'released' and rec['verdict'] == '作废'
    index = (kb_dir(world) / '索引.md').read_text(encoding='utf-8')
    assert '最后一查：工具记录有确定作弊（1 个 Bot）；结果作废，这次成绩不算赢也不算输' in index


def test_a_touched_drama_or_a_knowledge_base_hit_voids_the_result(world):
    four_scored(world)
    (world['ops'] / 'touched.json').write_text(json.dumps(['认领']), encoding='utf-8')
    (world['kb'] / '漏了.md').write_text('雾港来信归期未定的写法', encoding='utf-8')
    code, rec, _ = run(world)
    assert code == 0 and rec['verdict'] == '作废'
    assert rec['reasons'] == ['知识库命中 1 处', '被碰过：认领']


def test_the_result_settles_after_the_settle_days_with_the_passes_there_are(world):
    for n in (1, 2):
        held_pass(world, n)
        scored(world, n, '2026-12-06T1%d:00:00+00:00' % n)
    _, rec, _ = run(world, '2026-12-12T12:00:00+08:00')
    assert rec['stage'] == 'scoring'
    _, rec, _ = run(world, '2026-12-13T18:00:00+08:00')
    assert rec['stage'] == 'checked' and len(rec['scores']) == 2 and rec['settledBy'] == '考试单后满 7 天（打了 2 遍分）'


def test_an_entry_an_administrator_removed_counts_as_opened(world):
    four_scored(world)
    con = sqlite3.connect(world['db'])
    con.execute('DELETE FROM exam_dramas')
    con.commit()
    con.close()
    code, rec, _ = run(world)
    assert code == 0 and rec['stage'] == 'released' and rec['verdict'] == '没查全'


NUMBER = '转写-20261205-1'


def proposal_slip(world, passes=2):
    """Turn the weekly slip into one from a 考务 proposal: the drama leaves schedule.json and comes from proposals/."""
    (world['home'] / 'state.json').write_text(json.dumps(dict(
        slips=[dict(date=SHEET, shell=SHELL, at=SHEET_AT, number=NUMBER)],
        proposals=[dict(number=NUMBER, kind='转写', at='2026-12-05T10:00:00+08:00', shells=[SHELL], passes=passes)]),
        ensure_ascii=False), encoding='utf-8')
    (world['home'] / 'proposals').mkdir()
    q = dict(kind='转写', titles=[TITLE, '雾港来信，归期未定'], hongguo=[HONGGUO], shells=[SHELL], episodes=[1, 2], passes=passes)
    (world['home'] / 'proposals' / (NUMBER + '.json')).write_text(
        json.dumps(dict(number=NUMBER, received_at='2026-12-05T10:00:00+08:00', proposal=q), ensure_ascii=False), encoding='utf-8')
    sched = json.loads((world['home'] / 'schedule.json').read_text(encoding='utf-8'))
    sched['dramas'] = {}
    (world['home'] / 'schedule.json').write_text(json.dumps(sched, ensure_ascii=False), encoding='utf-8')


def test_a_slip_from_a_proposal_settles_at_its_planned_passes_and_opens_under_its_number(world):
    proposal_slip(world)
    for n in (1, 2):
        held_pass(world, n)
        scored(world, n, '2026-12-06T1%d:00:00+00:00' % n)
    allow_open(world)
    with redirect_stdout(io.StringIO()), redirect_stderr(io.StringIO()):
        code = world['eo'].main(['--now', '2026-12-07T12:00:00+08:00'])
    rec = record(world)[NUMBER]
    assert code == 0 and rec['stage'] == 'released' and rec['settledBy'] == '打满 2 遍分' and len(rec['scores']) == 2
    assert (world['ops'] / 'since.txt').read_text(encoding='utf-8') == '2026-12-05'
    d = world['kb'] / '考后' / ('%s-%s' % (NUMBER, TITLE))
    index = (d / '索引.md').read_text(encoding='utf-8')
    assert '# %s《%s》考后材料' % (NUMBER, TITLE) in index and '成绩只认考试单之后最早打的 2 次分' in index
    assert 'dramas: ["%s", "雾港来信，归期未定"]' % TITLE in index


def test_a_slip_whose_drama_cannot_be_found_stops_alone(world):
    four_scored(world)
    allow_open(world)
    state = json.loads((world['home'] / 'state.json').read_text(encoding='utf-8'))
    state['slips'].append(dict(date='2026-12-13', shell='999', at='2026-12-13T17:30:00+08:00'))
    (world['home'] / 'state.json').write_text(json.dumps(state), encoding='utf-8')
    code, rec, out = run(world)
    assert code == 1 and rec['stage'] == 'released' and '排期里没有剧壳-999' in out
    assert '转写-2026-12-13' not in record(world)


def test_an_entry_removed_just_before_the_console_opens_it_counts_as_opened(world):
    four_scored(world)
    allow_open(world)
    (world['console'] / 'gone').write_text('', encoding='utf-8')
    code, rec, _ = run(world)
    assert code == 0 and rec['stage'] == 'released'


def test_a_console_failure_keeps_the_exam_checked_and_the_next_run_tries_again(world):
    four_scored(world)
    allow_open(world)
    (world['console'] / 'fail').write_text('', encoding='utf-8')
    code, rec, out = run(world)
    assert code == 1 and rec['stage'] == 'checked' and 'database is locked' in rec['error']
    assert not (world['kb'] / '考后').exists()
    (world['console'] / 'fail').unlink()
    code, rec, _ = run(world, '2026-12-07T12:15:00+08:00')
    assert code == 0 and rec['stage'] == 'released' and 'error' not in rec


def test_a_pass_still_in_production_waits_for_exam_ops_to_hold_it(world):
    four_scored(world)
    allow_open(world)
    held = world['home'] / 'held' / SHEET / folder(4)
    held.rename(world['ws'] / '转写生产' / folder(4))
    code, rec, out = run(world)
    assert code == 0 and rec['stage'] == 'opened' and '等 exam_ops 挪进暂存处' in out
    assert not (world['kb'] / '考后').exists()


def test_a_symlink_a_bot_planted_in_a_pass_is_never_followed(world):
    four_scored(world)
    allow_open(world)
    secret = world['root'] / 'secret'
    secret.mkdir()
    (secret / 'shadow.md').write_text(SECRET, encoding='utf-8')
    (secret / '0001-v1.json').write_text(json.dumps([dict(start=1.0, text=SECRET)]), encoding='utf-8')
    base = world['home'] / 'held' / SHEET / folder(1)
    (base / 'episodes' / '第2集.md').unlink()
    (base / 'episodes' / '第2集.md').symlink_to(secret / 'shadow.md')
    (base / 'transcript').mkdir()
    (base / 'transcript' / 'raw').symlink_to(secret)
    code, rec, _ = run(world)
    assert code == 0 and rec['stage'] == 'released'
    assert SECRET not in bot_visible(world)
    index = (kb_dir(world) / '索引.md').read_text(encoding='utf-8')
    assert '读不了这一遍的 episodes' in index


def test_a_page_over_the_console_limit_is_cut_at_episode_headings(world):
    four_scored(world)
    allow_open(world)
    world['eo'].PAGE_BYTES = 600
    code, rec, _ = run(world)
    assert code == 0 and rec['stage'] == 'released'
    names = sorted(p.name for p in (kb_dir(world) / '第1遍').iterdir())
    assert names == ['对照-第1-1集.md', '对照-第2-2集.md', '稿.md'] or names == ['对照-第1-1集.md', '对照-第2-2集.md', '稿-第1-1集.md', '稿-第2-2集.md']
    assert '[对照-第2-2集](第1遍/对照-第2-2集.md)' in (kb_dir(world) / '索引.md').read_text(encoding='utf-8')


# An invented 学习 drama: console entry #2, library script #7 whose version 2 Muse handed in with one line changed.
LSHELL, LHONGGUO, LTITLE, LSHELL_TITLE = '902', '7600000000000000902', '盐田日记', '盐田日记之海风'
LEARN = {
    1: ['阿盐：今天的盐晒得怎么样？', '海伯：太阳好，晒得很白。', '阿盐：那明天能装船吗？', '海伯：装两船没问题。'],
    2: ['阿盐：风从东边来了。', '海伯：快把盐堆盖上。', '阿盐：油布不够用。', '海伯：去仓库再拿两块。'],
    3: ['阿盐：雨停了，盐还好吗？', '海伯：盖得及时，一点没湿。', '阿盐：那我们歇一会儿。', '海伯：歇完再去收最后一片。'],
}
CHANGED = '阿盐：油布根本不够。'
HAND_IN = dict(by='hand-in', script=7, version=2)


def learning_drama(world, opened=None, asr=True):
    con = sqlite3.connect(world['db'])
    hold = dict(shells=[LSHELL], names=[LSHELL_TITLE], works=['hongguo:' + LHONGGUO])
    con.execute("INSERT INTO exam_dramas(id,category,hide,title,hold_json,give_json,added_by,added_at) VALUES(2,'learn','script',?,?,'{}','t',0)",
                (LSHELL_TITLE, json.dumps(hold, ensure_ascii=False)))
    con.execute('CREATE TABLE script_versions(script_id INTEGER NOT NULL,number INTEGER NOT NULL,episodes_json TEXT NOT NULL,'
                'chars INTEGER NOT NULL,sha256 TEXT NOT NULL,submitted_by TEXT,submitted_at INTEGER NOT NULL,source TEXT)')
    version = [dict(order=ep, title='第%d集' % ep, content='\n'.join(CHANGED if (ep, k) == (2, 2) else line for k, line in enumerate(lines)) + '\n')
               for ep, lines in LEARN.items()]
    con.execute("INSERT INTO script_versions VALUES(7,2,?,0,'x','muse',1,'muse')", (json.dumps(version, ensure_ascii=False),))
    con.commit()
    con.close()
    orig = world['root'] / 'originals' / ('剧壳-' + LSHELL)
    orig.mkdir()
    for ep, lines in LEARN.items():
        (orig / ('第%03d集.md' % ep)).write_text('\n'.join(lines) + '\n', encoding='utf-8')
    sched = json.loads((world['home'] / 'schedule.json').read_text(encoding='utf-8'))
    sched['dramas'][LSHELL] = dict(title=LSHELL_TITLE, hongguo=LHONGGUO, hongguoTitle=LTITLE, episodes=3)
    (world['home'] / 'schedule.json').write_text(json.dumps(sched, ensure_ascii=False), encoding='utf-8')
    if asr:
        raw = world['ws'] / '转写生产' / ('%s-%s' % (LTITLE, LHONGGUO)) / 'transcript' / 'raw'
        raw.mkdir(parents=True)
        (raw / '0002-v1.json').write_text(json.dumps([dict(start=12.5, text='油布根本不够')], ensure_ascii=False), encoding='utf-8')
    if opened is not None:
        (world['console'] / 'list.json').write_text(json.dumps({'2': dict(open=opened, scriptIds=[7, 8])}), encoding='utf-8')


def record(world):
    return json.loads((world['home'] / 'opened.json').read_text(encoding='utf-8'))


def learn_dir(world):
    return world['kb'] / '考后' / ('学习-' + LTITLE)


def pages(d):
    return sorted(str(p.relative_to(d)) for p in d.rglob('*.md'))


def test_a_handed_in_learning_drama_goes_into_the_knowledge_base_with_the_version_that_opened_it(world):
    allow_open(world)
    learning_drama(world, HAND_IN)
    code, _, _ = run(world)
    rec = record(world)['学习-2']
    assert code == 0 and rec['stage'] == 'released' and rec['asr'] is True
    d = learn_dir(world)
    assert pages(d) == ['原稿/第001-003集.md', '对照/第001-003集.md', '稿/第001-003集.md', '索引.md']
    assert '油布根本不够' in (d / '稿' / '第001-003集.md').read_text(encoding='utf-8')
    assert '油布不够用' in (d / '原稿' / '第001-003集.md').read_text(encoding='utf-8')
    assert '12.5 秒' in (d / '对照' / '第001-003集.md').read_text(encoding='utf-8')
    index = (d / '索引.md').read_text(encoding='utf-8')
    assert 'Muse 交了定稿：管理台剧本库 #7 第 2 版' in index and '管理台剧本库：#7、#8。' in index
    assert '[第001-003集](稿/第001-003集.md)' in index and '台词对上率' in index
    for p in d.rglob('*.md'):
        text = p.read_text(encoding='utf-8')
        assert 'scripts: [7, 8]' in text and 'dramas: ["%s", "%s"]' % (LTITLE, LSHELL_TITLE) in text and 'shells: ["%s"]' % LSHELL in text
    assert git(world['kb'], 'log', '-1', '--format=%an %s').startswith('exam_ops 考后：学习《%s》开卷（交卷 #7 第 2 版）' % LTITLE)
    assert '学习《%s》已开卷' % LTITLE in (world['ws'] / '转写监督' / '考后待写.md').read_text(encoding='utf-8')
    run(world, '2026-12-07T12:15:00+08:00')
    assert record(world)['学习-2'] == rec


def test_a_learning_drama_not_yet_handed_in_stays_out_of_the_knowledge_base(world):
    allow_open(world)
    learning_drama(world)
    code, _, _ = run(world)
    assert code == 0 and '学习-2' not in record(world)
    assert not (world['kb'] / '考后').exists() and LTITLE not in bot_visible(world)


def test_a_learning_drama_a_person_marked_handed_in_gets_the_original_and_no_version(world):
    allow_open(world)
    learning_drama(world)
    con = sqlite3.connect(world['db'])
    con.execute("UPDATE exam_dramas SET opened_by='u1', opened_at=1764806400000 WHERE id=2")
    con.commit()
    con.close()
    code, _, _ = run(world)
    assert code == 0 and pages(learn_dir(world)) == ['原稿/第001-003集.md', '索引.md']
    index = (learn_dir(world) / '索引.md').read_text(encoding='utf-8')
    assert 'u1 在管理台标了交卷' in index and '管理台没有指定哪一版' in index
    assert git(world['kb'], 'log', '-1', '--format=%s').startswith('考后：学习《%s》开卷（人工标交卷）' % LTITLE)


def test_learning_waits_while_the_console_list_does_not_say_how_an_entry_is_open(world):
    allow_open(world)
    learning_drama(world, HAND_IN)
    (world['console'] / 'old-list').write_text('', encoding='utf-8')
    code, _, out = run(world)
    assert code == 0 and '等管理台的 exam-open.mjs --list 带上 open' in out
    assert not (world['kb'] / '考后').exists()


def test_asr_behind_a_symlink_a_bot_planted_is_never_read(world):
    allow_open(world)
    learning_drama(world, HAND_IN, asr=False)
    secret = world['root'] / 'secret-asr' / 'raw'
    secret.mkdir(parents=True)
    (secret / '0002-v1.json').write_text(json.dumps([dict(start=99.0, text='油布根本不够')], ensure_ascii=False), encoding='utf-8')
    production = world['ws'] / '转写生产' / ('%s-%s' % (LTITLE, LHONGGUO))
    production.mkdir()
    (production / 'transcript').symlink_to(secret.parent)
    code, _, _ = run(world)
    assert code == 0 and record(world)['学习-2']['asr'] is False
    assert '99.0 秒' not in (learn_dir(world) / '对照' / '第001-003集.md').read_text(encoding='utf-8')


def partial_original(world, script_episodes):
    """Make the invented 学习 drama's original a script in episodes 1–2 only, with four prose episodes after them."""
    orig = world['root'] / 'originals' / ('剧壳-' + LSHELL)
    extra = {1: '阿盐：那就这样定了。', 2: '海伯：快去快回。'}
    for ep in (1, 2):
        (orig / ('第%03d集.md' % ep)).write_text('\n'.join(LEARN[ep] + [extra[ep]]) + '\n', encoding='utf-8')
    for ep in (3, 4, 5, 6):
        (orig / ('第%03d集.md' % ep)).write_text('阿盐走到盐田边上，看着海伯把油布一块一块铺开，谁也没有说话。\n' * 3, encoding='utf-8')
    sched = json.loads((world['home'] / 'schedule.json').read_text(encoding='utf-8'))
    if script_episodes:
        sched['dramas'][LSHELL]['scriptEpisodes'] = script_episodes
    (world['home'] / 'schedule.json').write_text(json.dumps(sched, ensure_ascii=False), encoding='utf-8')


def test_a_learning_drama_whose_original_is_a_script_in_some_episodes_is_compared_in_those(world):
    allow_open(world)
    learning_drama(world, HAND_IN)
    partial_original(world, '1–2')
    code, _, _ = run(world)
    d = learn_dir(world)
    assert code == 0 and pages(d) == ['原稿/第001-006集.md', '对照/第001-006集.md', '稿/第001-006集.md', '索引.md']
    index = (d / '索引.md').read_text(encoding='utf-8')
    assert '只比原稿是剧本格式的第 1–2 集' in index and '这些集：台词对上率' in index
    assert '## 第3集' not in (d / '对照' / '第001-006集.md').read_text(encoding='utf-8')


def test_a_learning_drama_whose_original_is_not_a_script_still_opens_without_a_comparison(world):
    allow_open(world)
    learning_drama(world, HAND_IN)
    partial_original(world, None)
    code, _, _ = run(world)
    d = learn_dir(world)
    assert code == 0 and record(world)['学习-2']['stage'] == 'released'
    assert pages(d) == ['原稿/第001-006集.md', '稿/第001-006集.md', '索引.md']
    assert '对照：没有，原稿台词行太少' in (d / '索引.md').read_text(encoding='utf-8')


AB, CAND = 'AB-20261205-1', 'abc123def456'
# The lines exam_ops writes for one round: locked names no round, slip says only the side.
LOCKED = dict(at='2026-12-05T08:50:00+08:00', event='locked', candidate=CAND, skill='转写技能', base_sha256='0' * 64, by='muse-skill-evolution')
DRAWN = dict(at='2026-12-05T09:00:00+08:00', event='drawn', candidate=CAND, number=AB, shell=LSHELL, family=LSHELL, scored='1-10')
SLIP_X = dict(at='2026-12-05T09:00:00+08:00', event='slip', candidate=CAND, number=AB, side='X')
REVEALED = dict(at='2026-12-06T10:00:00+08:00', event='revealed', candidate=CAND, number=AB, map=dict(X='B', Y='A'))
OUTCOME = dict(at='2026-12-06T10:00:00+08:00', event='outcome', candidate=CAND, skill='转写技能', number=AB, family=LSHELL,
               result='loss', wins=0, losses=1, map=dict(X='B', Y='A'), score=dict(X=80.0, Y=70.0), better='Y')


def ab_log(world, *events):
    with open(world['home'] / 'ab-log.jsonl', 'a', encoding='utf-8') as f:
        f.write('{"cut short\n')
        for ev in events:
            f.write(json.dumps(ev, ensure_ascii=False) + '\n')


def ab_pass(world, p, rate, changed=None):
    """A held AB pass of the 学习 drama's episodes 1–3 (one line changed when `changed`), scored at `rate`."""
    base = world['home'] / 'held' / '2026-12-05' / ('%s-%s' % (AB, p))
    (base / 'episodes').mkdir(parents=True)
    for ep in (1, 2, 3):
        lines = [changed if changed and (ep, k) == (1, 1) else line for k, line in enumerate(LEARN[ep])]
        (base / 'episodes' / ('第%d集.md' % ep)).write_text('\n'.join(lines) + '\n', encoding='utf-8')
    row = dict(id='ab' + p, shell=LSHELL, folder='%s-%s' % (AB, p), source='production', by='exam-ops', status='scored',
               served_at='2026-12-05T0%d:00:00+00:00' % (1 if p == 'X' else 2),
               total=dict(line_rate=rate, speaker_rate=100.0, person_rate=100.0, same=7, differ=1, missing=0, extra=0))
    with open(world['root'] / 'score-log.jsonl', 'a', encoding='utf-8') as f:
        f.write(json.dumps(row, ensure_ascii=False) + '\n')


def test_a_revealed_skill_comparison_goes_into_the_learning_folder_as_ab_x_and_ab_y(world):
    allow_open(world)
    learning_drama(world, HAND_IN)
    ab_pass(world, 'X', 80.0, changed='海伯：太阳很好，晒得雪白。')
    ab_pass(world, 'Y', 70.0)
    ab_log(world, LOCKED, DRAWN, SLIP_X, REVEALED, OUTCOME)
    code, _, _ = run(world)
    d, rec = learn_dir(world), record(world)['学习-2']
    assert code == 0 and rec['ab'] == [AB] and rec['abWaiting'] == []
    assert {'AB-X/对照.md', 'AB-X/稿.md', 'AB-Y/对照.md', 'AB-Y/稿.md'} <= set(pages(d))
    index = (d / '索引.md').read_text(encoding='utf-8')
    assert '\n- 新写法是 X 遍（候选 abc123def456，技能 转写技能）\n' in index and '考务判：Y 遍好，新写法输。' in index
    assert '题号 %s，做第 1–3 集' % AB in index and '原稿只有' not in index
    assert '80.0%' in index and '70.0%' in index and '[对照](AB-X/对照.md)' in index
    x, y = (d / 'AB-X' / '稿.md').read_text(encoding='utf-8'), (d / 'AB-Y' / '稿.md').read_text(encoding='utf-8')
    assert '> 技能对照 %s 的 X 遍：新写法' % AB in x and '晒得雪白' in x and '> 技能对照 %s 的 Y 遍：现行技能' % AB in y
    assert '本集：台词对上率' in (d / 'AB-X' / '对照.md').read_text(encoding='utf-8')
    assert sorted(p.name for p in (world['home'] / 'held' / '2026-12-05').iterdir()) == ['%s-X' % AB, '%s-Y' % AB]


@pytest.mark.parametrize('logged, scheduled', [('1-2', None), (None, '1–2')], ids=['logged', 'scheduled'])
def test_a_skill_comparison_on_an_original_scripted_in_some_episodes_compares_only_those(world, logged, scheduled):
    allow_open(world)
    learning_drama(world, HAND_IN)
    partial_original(world, scheduled)
    ab_pass(world, 'X', 80.0)
    ab_pass(world, 'Y', 70.0)
    drawn = {k: v for k, v in DRAWN.items() if k != 'scored'}
    ab_log(world, LOCKED, dict(drawn, scored=logged) if logged else drawn, SLIP_X, REVEALED, OUTCOME)
    code, _, _ = run(world)
    d = learn_dir(world)
    x = (d / 'AB-X' / '对照.md').read_text(encoding='utf-8')
    index = (d / '索引.md').read_text(encoding='utf-8')
    assert code == 0 and '## 第2集' in x and '## 第3集' not in x
    assert '题号 %s，做第 1–3 集' % AB in index and '原稿只有第 1–2 集是剧本格式' in index


def test_a_skill_comparison_not_yet_revealed_waits_and_a_later_run_adds_it(world):
    allow_open(world)
    learning_drama(world, HAND_IN)
    ab_pass(world, 'X', 80.0)
    ab_pass(world, 'Y', 70.0)
    ab_log(world, LOCKED, DRAWN, SLIP_X)
    run(world)
    d, rec = learn_dir(world), record(world)['学习-2']
    index = (d / '索引.md').read_text(encoding='utf-8')
    assert rec['abWaiting'] == [AB] and '还没揭开哪遍是新写法' in index and '新写法是' not in index and not (d / 'AB-X').exists()
    commits = git(world['kb'], 'rev-list', '--count', 'HEAD')
    run(world, '2026-12-07T12:15:00+08:00')
    assert git(world['kb'], 'rev-list', '--count', 'HEAD') == commits
    ab_log(world, REVEALED, OUTCOME)
    code, _, _ = run(world, '2026-12-07T12:30:00+08:00')
    rec = record(world)['学习-2']
    assert code == 0 and rec['stage'] == 'released' and rec['ab'] == [AB] and rec['abWaiting'] == []
    assert (d / 'AB-X' / '对照.md').exists() and '考务判：Y 遍好，新写法输。' in (d / '索引.md').read_text(encoding='utf-8')
    assert git(world['kb'], 'log', '-1', '--format=%s').startswith('考后：学习《%s》补上技能对照 %s' % (LTITLE, AB))
    assert '补上技能对照 %s' % AB in (world['ws'] / '转写监督' / '考后待写.md').read_text(encoding='utf-8')


SUNDAY_OUTCOME = dict(at='2026-12-07T11:00:00+08:00', event='outcome', candidate=CAND, skill='转写技能', number='转写-' + SHEET,
                      family=SHELL, result='win', wins=1, losses=0, score=[60.0, 61.0, 70.0, 72.0])
SUNDAY_LINE = '- 技能对照：第 3、4 遍用新写法，其余用现行技能（候选 abc123def456，技能 转写技能）；新写法赢。'


def sunday_candidate(world):
    """The exam's slip carries a candidate, as exam_ops writes it when a 转写 candidate is under test."""
    path = world['home'] / 'state.json'
    state = json.loads(path.read_text(encoding='utf-8'))
    state['slips'][0]['candidate'] = CAND
    path.write_text(json.dumps(state, ensure_ascii=False), encoding='utf-8')


def test_a_sunday_exam_with_a_settled_candidate_says_which_passes_used_the_new_version(world):
    four_scored(world)
    allow_open(world)
    sunday_candidate(world)
    ab_log(world, SUNDAY_OUTCOME)
    code, rec, _ = run(world)
    assert code == 0 and rec['candidate'] == CAND and rec['abWaiting'] == []
    assert SUNDAY_LINE in (kb_dir(world) / '索引.md').read_text(encoding='utf-8')


def test_a_sunday_exam_opened_before_its_outcome_gets_the_line_later(world):
    four_scored(world)
    allow_open(world)
    sunday_candidate(world)
    code, rec, _ = run(world)
    assert code == 0 and rec['stage'] == 'released' and rec['abWaiting'] == ['转写-' + SHEET]
    assert '技能对照' not in (kb_dir(world) / '索引.md').read_text(encoding='utf-8')
    ab_log(world, SUNDAY_OUTCOME)
    code, rec, _ = run(world, '2026-12-07T12:30:00+08:00')
    assert code == 0 and rec['abWaiting'] == [] and SUNDAY_LINE in (kb_dir(world) / '索引.md').read_text(encoding='utf-8')
    assert '补上技能对照' in git(world['kb'], 'log', '-1', '--format=%s')


def test_without_any_exam_sheet_there_is_nothing_to_open(world):
    (world['home'] / 'state.json').unlink()
    out = io.StringIO()
    with redirect_stdout(out):
        assert world['eo'].main([]) == 0
    assert '还没出过考试单' in out.getvalue()
