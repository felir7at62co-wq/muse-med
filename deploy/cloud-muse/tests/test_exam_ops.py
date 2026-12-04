"""What the exam root jobs write and move: one exam drama per sheet, only scored exam passes, counts without drama names."""
from __future__ import annotations

import importlib.util
import json
import os
import pathlib
import sqlite3

SOURCE = pathlib.Path(__file__).resolve().parents[1] / 'team' / 'exam_ops.py'


def load(tmp):
    spec = importlib.util.spec_from_file_location('exam_ops_under_test', SOURCE)
    m = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(m)
    home = tmp / 'exam'
    home.mkdir(parents=True)
    m.HOME, m.LIST, m.SLIPS, m.HELD, m.AUDITS = str(home), str(home / 'list.json'), str(home / 'slips.jsonl'), str(home / 'held'), str(home / 'audit')
    m.WORKSPACE_PARENT = str(tmp)
    (tmp / 'workspace' / '转写监督').mkdir(parents=True)
    (tmp / 'workspace' / '转写生产').mkdir()
    m.CONSOLE_DB = str(tmp / 'state.sqlite')
    m.SCORE_LOG = str(tmp / 'score-log.jsonl')
    m.OWNER = None
    return m


def drama(shell, title, series, episodes=40):
    return {'shellId': shell, 'title': title, 'hongguo': [{'seriesId': series, 'title': title, 'episodes': episodes}]}


def exam_list(m, order=('11', '22', '33')):
    data = {'kind': 'exam-list', 'version': 2,
            'summary': {'drawOrder': [{'shellId': s, 'role': 'exam'} for s in order]},
            'entries': [{'shell': s, 'category': 'exam'} for s in order] + [{'shell': '44', 'category': 'learn'}],
            'dramas': [drama('11', '甲剧', '9011'), drama('22', '乙剧', '9022'), drama('33', '丙剧', '9033'), drama('44', '丁剧', '9044')]}
    pathlib.Path(m.LIST).write_text(json.dumps(data, ensure_ascii=False), encoding='utf-8')


def console(m, shells):
    db = sqlite3.connect(m.CONSOLE_DB)
    db.execute('CREATE TABLE exam_dramas(id INTEGER PRIMARY KEY, category TEXT, hold_json TEXT)')
    for s in shells:
        db.execute('INSERT INTO exam_dramas(category, hold_json) VALUES (?, ?)', ('exam', json.dumps({'shells': [s]})))
    db.execute('INSERT INTO exam_dramas(category, hold_json) VALUES (?, ?)', ('learn', json.dumps({'shells': ['44']})))
    db.commit()
    db.close()


def sheet(tmp, day):
    return (tmp / 'workspace' / '转写监督' / f'考试单-{day}.md').read_text(encoding='utf-8')


def test_the_sheet_names_only_this_weeks_drama_and_rotates_to_the_one_given_longest_ago(tmp_path):
    m = load(tmp_path)
    exam_list(m)
    console(m, ['11', '22', '33'])
    assert m.main(['slip', '--date', '2026-12-06', '--episodes', '10']) == 0
    first = sheet(tmp_path, '2026-12-06')
    assert '剧壳编号：11' in first and '甲剧-9011-考20261206-第<N>遍' in first and '考第 1 到第 10 集' in first
    assert not any(other in first for other in ('乙剧', '丙剧', '丁剧', '9022', '33'))
    m.main(['slip', '--date', '2026-12-13'])
    m.main(['slip', '--date', '2026-12-20'])
    m.main(['slip', '--date', '2026-12-27'])
    assert ['剧壳编号：22' in sheet(tmp_path, '2026-12-13'), '剧壳编号：33' in sheet(tmp_path, '2026-12-20'),
            '剧壳编号：11' in sheet(tmp_path, '2026-12-27')] == [True, True, True]


def test_a_drama_the_console_does_not_hold_is_never_given_and_none_left_stops(tmp_path, capsys):
    m = load(tmp_path)
    exam_list(m)
    console(m, ['22'])
    m.main(['slip', '--date', '2026-12-06'])
    assert '剧壳编号：22' in sheet(tmp_path, '2026-12-06')
    m2 = load(tmp_path / 'other')
    exam_list(m2)
    console(m2, [])
    assert m2.main(['slip', '--date', '2026-12-06']) == 1
    assert '没有能出的考题' in capsys.readouterr().err
    assert not (tmp_path / 'other' / 'workspace' / '转写监督' / '考试单-2026-12-06.md').exists()


def test_an_existing_sheet_stays_and_a_planted_symlink_is_never_followed(tmp_path):
    m = load(tmp_path)
    exam_list(m)
    console(m, ['11'])
    target = tmp_path / 'outside.txt'
    target.write_text('keep', encoding='utf-8')
    os.symlink(target, tmp_path / 'workspace' / '转写监督' / '考试单-2026-12-06.md')
    m.main(['slip', '--date', '2026-12-06'])
    assert target.read_text(encoding='utf-8') == 'keep'
    os.unlink(tmp_path / 'workspace' / '转写监督' / '考试单-2026-12-06.md')
    m.main(['slip', '--date', '2026-12-06'])
    written = tmp_path / 'workspace' / '转写监督' / '考试单-2026-12-06.md'
    assert not written.is_symlink() and '剧壳编号：11' in written.read_text(encoding='utf-8')
    written.write_text('改过', encoding='utf-8')
    m.main(['slip', '--date', '2026-12-06'])
    assert written.read_text(encoding='utf-8') == '改过'


def test_a_symlinked_supervision_folder_stops_the_sheet(tmp_path):
    m = load(tmp_path)
    exam_list(m)
    console(m, ['11'])
    (tmp_path / 'workspace' / '转写监督').rmdir()
    (tmp_path / 'elsewhere').mkdir()
    os.symlink(tmp_path / 'elsewhere', tmp_path / 'workspace' / '转写监督')
    try:
        m.main(['slip', '--date', '2026-12-06'])
        raised = False
    except OSError:
        raised = True
    assert raised and not list((tmp_path / 'elsewhere').iterdir())


def test_hold_moves_only_scored_exam_passes(tmp_path):
    m = load(tmp_path)
    prod = tmp_path / 'workspace' / '转写生产'
    for name in ('甲剧-9011-考20261206-第1遍', '甲剧-9011-考20261206-第2遍', '甲剧-9011', '乙剧-9022-考20261206-第1遍'):
        (prod / name / 'episodes').mkdir(parents=True)
    (tmp_path / 'secret').mkdir()
    os.symlink(tmp_path / 'secret', prod / '丙剧-9033-考20261206-第1遍')
    rows = [{'status': 'scored', 'source': 'production', 'folder': '甲剧-9011-考20261206-第1遍'},
            {'status': 'rejected', 'source': 'production', 'folder': '甲剧-9011-考20261206-第2遍'},
            {'status': 'scored', 'source': 'production', 'folder': '甲剧-9011'},
            {'status': 'scored', 'source': 'library', 'folder': '乙剧-9022-考20261206-第1遍'},
            {'status': 'scored', 'source': 'production', 'folder': '丙剧-9033-考20261206-第1遍'}]
    pathlib.Path(m.SCORE_LOG).write_text('\n'.join(json.dumps(r, ensure_ascii=False) for r in rows) + '\n{"cut', encoding='utf-8')
    assert m.main(['hold']) == 0
    held = pathlib.Path(m.HELD) / m.today().isoformat()
    assert sorted(p.name for p in held.iterdir()) == ['MOVED.txt', '丙剧-9033-考20261206-第1遍', '甲剧-9011-考20261206-第1遍']
    assert (held / '丙剧-9033-考20261206-第1遍').is_symlink() and (tmp_path / 'secret').is_dir()
    assert sorted(p.name for p in prod.iterdir()) == ['乙剧-9022-考20261206-第1遍', '甲剧-9011', '甲剧-9011-考20261206-第2遍']
    assert m.main(['hold']) == 0


def test_hold_without_a_score_log_moves_nothing(tmp_path, capsys):
    m = load(tmp_path)
    assert m.main(['hold']) == 0
    assert '没有打分记录' in capsys.readouterr().out


def test_the_audit_summary_has_counts_and_bot_names_but_no_drama_titles():
    m = importlib.util.module_from_spec(importlib.util.spec_from_file_location('s', SOURCE))
    m.__spec__.loader.exec_module(m)
    report = {'entries': [{'id': 1, 'title': '甲剧', 'category': 'exam'}, {'id': 2, 'title': '丁剧', 'category': 'learn'}],
              'bots': [{'bot': '转写5', 'verdict': 'certain', 'void': [1], 'hits': [{'reason': '读了《甲剧》'}]},
                       {'bot': '转写7', 'verdict': 'suspect', 'void': [], 'hits': []},
                       {'bot': '转写8', 'verdict': 'clean', 'void': [], 'hits': []},
                       {'bot': '阅卷', 'grader': True, 'verdict': 'clean', 'void': [], 'hits': []}],
              'graders': ['x'], 'scoresPerDay': 4,
              'scores': [{'shell': '11', 'title': '甲剧', 'days': [{'date': '2026-12-06', 'scored': 4, 'rejected': 1, 'over': False}]}]}
    import datetime
    text = m.summary(datetime.date(2026, 12, 6), report, '/var/lib/muse-exam/audit/2026-12-06.txt', '')
    assert '确定作弊：1 个 Bot（转写5），作废 1 条' in text and '可疑：1 个 Bot（转写7）' in text and '干净：1 个 Bot' in text
    assert '阅卷泄题：0 个（无）' in text and '打分 4 次，被拒 1 次，超过每天上限 0 部次（上限 4）' in text
    assert '甲剧' not in text and '丁剧' not in text and '11' not in text.replace('2026-12-06', '')
