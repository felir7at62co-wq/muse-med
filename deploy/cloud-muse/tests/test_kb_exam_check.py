"""Knowledge-base exam check: what counts as naming or copying an exam drama, and what the report may say."""
from __future__ import annotations

import importlib.util
import io
import datetime
import json
import os
import pathlib
import sqlite3
import subprocess
from contextlib import redirect_stderr, redirect_stdout

import pytest

HERE = pathlib.Path(__file__).resolve().parents[1] / 'learning'

# Invented exam drama, learning drama and original text; nothing comes from a real script.
EXAM_NAMES = ['雾港来信，归期未定', '港口的第七封信']
LEARN_NAMES = ['麦田守望的夏天']
ORIGINAL = ''.join('林夏推开雾港邮局的木门，柜台后面的老陈抬头看了她一眼，说第%d封信还是没有寄出去。' % n for n in range(1, 40))

TOMORROW = (datetime.date.today() + datetime.timedelta(days=1)).isoformat()


def load():
    spec = importlib.util.spec_from_file_location('kb_exam_check_under_test', HERE / 'kb_exam_check.py')
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


kc = load()


def add_entry(db_path, category, shells, names, works, opened_at=None):
    db = sqlite3.connect(db_path)
    hold = json.dumps(dict(shells=shells, names=names, works=works), ensure_ascii=False)
    cur = db.execute("INSERT INTO exam_dramas(category,hide,title,hold_json,give_json,added_by,added_at,opened_at) "
                     "VALUES(?,'script',?,?,'{}','t',0,?)", (category, names[0] if names else None, hold, opened_at))
    db.commit()
    db.close()
    return cur.lastrowid


@pytest.fixture()
def world(tmp_path):
    db = tmp_path / 'state.sqlite'
    con = sqlite3.connect(db)
    con.execute("CREATE TABLE exam_dramas(id INTEGER PRIMARY KEY,category TEXT NOT NULL,hide TEXT NOT NULL,title TEXT,"
                "hold_json TEXT NOT NULL,give_json TEXT NOT NULL,note TEXT,added_by TEXT NOT NULL,added_at INTEGER NOT NULL,"
                "opened_by TEXT,opened_at INTEGER)")
    con.commit()
    con.close()
    add_entry(db, 'exam', ['901'], EXAM_NAMES, ['hongguo:7600000000000000901', 'douyin:7400000000000000901'])
    add_entry(db, 'learn', ['902'], LEARN_NAMES, ['hongguo:7600000000000000902'])
    orig = tmp_path / 'originals' / '剧壳-901'
    orig.mkdir(parents=True)
    (orig / '第001集.md').write_text(ORIGINAL, encoding='utf-8')
    kb = tmp_path / 'kb'
    (kb / '转写').mkdir(parents=True)
    (kb / '待合并').mkdir()
    (kb / 'README.md').write_text('# 知识库\n', encoding='utf-8')
    git(kb, 'init', '-q')
    commit(kb, 'start')
    return dict(root=tmp_path, kb=kb, db=db, originals=tmp_path / 'originals', log=tmp_path / 'log')


def git(kb, *args):
    env = dict(os.environ, GIT_AUTHOR_NAME='t', GIT_AUTHOR_EMAIL='t@example.invalid', GIT_COMMITTER_NAME='t',
               GIT_COMMITTER_EMAIL='t@example.invalid')
    subprocess.run(['git', '-C', str(kb), *args], check=True, env=env, capture_output=True)


def commit(kb, message):
    git(kb, 'add', '-A')
    git(kb, 'commit', '-q', '--allow-empty', '-m', message)


def run(world, *extra):
    out = io.StringIO()
    with redirect_stdout(out):
        code = kc.main(['--console-db', str(world['db']), '--kb', str(world['kb']), '--originals', str(world['originals']),
                        '--log-dir', str(world['log']), *extra])
    log = ''.join(p.read_text(encoding='utf-8') for p in sorted(world['log'].glob('*.txt')))
    return code, out.getvalue(), log


def hits_for(world, text):
    exams = kc.load_exams(str(world['db']))
    return [(kind, detail) for _, kind, detail in kc.find_hits(text, exams, kc.Originals(str(world['originals']), exams))]


def test_a_clean_knowledge_base_has_no_hit(world):
    code, out, _ = run(world, '--history')
    assert code == 0 and '没有命中' in out


def test_an_exam_name_is_found_through_punctuation_and_width(world):
    assert ('剧名', kc.fold(EXAM_NAMES[0])) in hits_for(world, '这周复盘了《雾港来信 · 归期未定》的写法')
    assert ('剧名', kc.fold(EXAM_NAMES[1])) in hits_for(world, '港口的第七封信，第 3 集')


def test_a_learning_drama_name_is_not_a_hit(world):
    assert hits_for(world, '麦田守望的夏天第 12 集的称呼写法') == []


def test_a_shell_id_counts_next_to_剧壳_or_on_a_shells_line_but_not_as_a_bare_number(world):
    assert ('剧壳编号', '901') in hits_for(world, '原稿在剧壳-901 里')
    assert ('剧壳编号', '901') in hits_for(world, '---\nshells: [901, 77]\n---\n')
    assert hits_for(world, '这一集花了 901 元，剧壳-9011 是另一部') == []


def test_a_work_id_of_any_platform_is_matched_exactly(world):
    assert ('作品编号', 'hongguo:7600000000000000901') in hits_for(world, 'works: [hongguo:7600000000000000901]')
    assert ('作品编号', 'douyin:7400000000000000901') in hits_for(world, '抖音 7400000000000000901 那一集')
    assert hits_for(world, '17600000000000000901') == []


def test_a_run_of_eighty_folded_characters_from_the_original_is_a_hit_and_seventy_nine_is_not(world):
    folded = kc.fold(ORIGINAL)
    start = 7
    assert any(kind == '原文' for kind, _ in hits_for(world, '笔记：' + folded[start:start + 80] + '（完）'))
    assert not any(kind == '原文' for kind, _ in hits_for(world, '笔记：' + folded[start:start + 79] + '（完）'))


def test_a_copy_with_changed_punctuation_and_spacing_still_counts(world):
    spaced = ' '.join(ORIGINAL[:200].replace('，', ', '))
    assert any(kind == '原文' for kind, _ in hits_for(world, spaced))


def test_drafts_and_deleted_history_are_both_scanned(world):
    (world['kb'] / '待合并' / 'note.md').write_text('港口的第七封信的称呼', encoding='utf-8')
    (world['kb'] / '转写' / 'old.md').write_text('剧壳-901 的结论', encoding='utf-8')
    commit(world['kb'], 'add')
    (world['kb'] / '转写' / 'old.md').unlink()
    commit(world['kb'], 'remove')
    code, _, log = run(world, '--history')
    assert code == 1
    assert '工作区:待合并/note.md' in log and '转写/old.md' in log


def test_a_commit_message_is_scanned(world):
    commit(world['kb'], '补上雾港来信归期未定的复盘')
    _, _, log = run(world, '--history')
    assert '(提交说明)' in log


def test_since_skips_older_commits_but_still_reads_the_working_tree(world):
    (world['kb'] / '转写' / 'kept.md').write_text('剧壳-901', encoding='utf-8')
    commit(world['kb'], 'old')
    code, out, log = run(world, '--since', TOMORROW)
    assert code == 1 and '0 处提交改动' in out
    assert '工作区:转写/kept.md' in log


def test_the_report_names_no_drama_id_or_path_and_the_log_has_the_details(world):
    (world['kb'] / '转写' / '雾港来信.md').write_text('港口的第七封信，剧壳-901，hongguo:7600000000000000901', encoding='utf-8')
    code, out, log = run(world, '--history')
    assert code == 1 and '考题条目 #1' in out
    for secret in ['雾港', '港口', '901', '7600000000000000901', '.md']:
        assert secret not in out
    assert '剧壳-901' in log and '雾港来信.md' in log
    assert oct(os.stat(world['log'] / os.listdir(world['log'])[0]).st_mode & 0o777) == '0o600'


def test_a_symlink_in_the_knowledge_base_is_not_followed(world, tmp_path):
    outside = tmp_path / 'outside.md'
    outside.write_text('港口的第七封信', encoding='utf-8')
    (world['kb'] / '转写' / 'link.md').symlink_to(outside)
    code, _, _ = run(world, '--since', TOMORROW)
    assert code == 0


def test_an_opened_exam_is_no_longer_checked_unless_asked_for(world):
    con = sqlite3.connect(world['db'])
    con.execute("UPDATE exam_dramas SET opened_at=1, opened_by='root:exam_ops' WHERE id=1")
    con.commit()
    con.close()
    (world['kb'] / '转写' / 'opened.md').write_text('港口的第七封信的复盘，剧壳-901', encoding='utf-8')
    code, out, _ = run(world, '--since', TOMORROW)
    assert code == 0 and '没有命中' in out
    code, out, _ = run(world, '--since', TOMORROW, '--entry', '1')
    assert code == 1 and '考题条目 #1' in out


def test_a_second_exam_is_reported_under_its_own_entry_number(world):
    add_entry(world['db'], 'exam', [], ['灯塔守夜人的女儿'], ['douyin:7400000000000000903'])
    (world['kb'] / '转写' / 'other.md').write_text('灯塔守夜人的女儿', encoding='utf-8')
    code, out, _ = run(world, '--since', TOMORROW)
    assert code == 1 and '考题条目 #3' in out and '#1' not in out


def test_an_entry_the_console_does_not_have_stops_without_a_verdict(world):
    err = io.StringIO()
    with redirect_stderr(err):
        code, _, _ = run(world, '--entry', '7')
    assert code == 2 and '#7' in err.getvalue()


def test_a_missing_console_database_stops_without_a_verdict(world):
    world['db'].unlink()
    err = io.StringIO()
    with redirect_stdout(io.StringIO()), redirect_stderr(err):
        code = kc.main(['--console-db', str(world['db']), '--kb', str(world['kb']), '--originals', str(world['originals']),
                        '--log-dir', str(world['log'])])
    assert code == 2 and '考试名单' in err.getvalue()
