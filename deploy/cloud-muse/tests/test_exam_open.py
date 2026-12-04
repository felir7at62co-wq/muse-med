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
        'def run_check(since):\n    return ""\n'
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


def allow_open(world):
    (world['console'] / 'exam-open.mjs').write_text(
        'import sqlite3, sys\n'
        'a = sys.argv[1:]\n'
        'con = sqlite3.connect(a[a.index("--db") + 1])\n'
        'con.execute("UPDATE exam_dramas SET opened_at=1, opened_by=? WHERE id=?", (a[a.index("--actor") + 1], int(a[a.index("--entry") + 1])))\n'
        'con.commit()\n', encoding='utf-8')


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
    for page in d.rglob('*.md'):
        text = page.read_text(encoding='utf-8')
        assert text.startswith('---\ntitle: ') and 'privacy: company' in text and 'works: ["hongguo:%s"]' % HONGGUO in text
    assert git(world['kb'], 'log', '-1', '--format=%an %s').startswith('exam_ops 考后：转写-%s' % SHEET)
    assert git(world['kb'], 'status', '--porcelain') == ''
    assert sorted(p.name for p in (world['home'] / 'held' / SHEET).iterdir()) == [folder(n) for n in (1, 2, 3, 4)]
    assert not (world['ws'] / '学习集').exists()
    assert '已开放（有效）' in (world['ws'] / '转写监督' / '考后待写.md').read_text(encoding='utf-8')
    assert sqlite3.connect(world['db']).execute('SELECT opened_by FROM exam_dramas WHERE id=1').fetchone() == ('root:exam_ops',)
    code, again, _ = run(world, '2026-12-07T13:00:00+08:00')
    assert code == 0 and again == rec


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


def test_without_any_exam_sheet_there_is_nothing_to_open(world):
    (world['home'] / 'state.json').unlink()
    out = io.StringIO()
    with redirect_stdout(out):
        assert world['eo'].main([]) == 0
    assert '还没出过考试单' in out.getvalue()
