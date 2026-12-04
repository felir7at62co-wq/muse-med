"""What the exam root jobs write and move: one exam drama per sheet, one learning drama at a time, only scored exam
passes, and counts without drama names."""
from __future__ import annotations

import datetime
import importlib.util
import json
import os
import pathlib
import sqlite3
import types

SOURCE = pathlib.Path(__file__).resolve().parents[1] / 'team' / 'exam_ops.py'
CLEAN = '\n'.join(['== 管理台剧本库：…', '（剧壳本身那一条不列）', '== 连接器调用（…）', '== 转写放行记录', '== 选剧候选：…', '== 认领',
                   '== 工作区和 Bot 家目录里名字对得上的目录和文件', '看了 10 个目录项，0.1 秒'])


def load(tmp):
    spec = importlib.util.spec_from_file_location('exam_ops_under_test', SOURCE)
    m = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(m)
    home = tmp / 'exam'
    home.mkdir(parents=True)
    m.HOME = str(home)
    m.LIST, m.SCHEDULE, m.STATE = str(home / 'exam-list.json'), str(home / 'schedule.json'), str(home / 'state.json')
    m.HELD, m.AUDITS = str(home / 'held'), str(home / 'audit')
    m.WORKSPACE_PARENT = str(tmp)
    for folder in ('转写监督', '转写生产', '学习集'):
        (tmp / 'workspace' / folder).mkdir(parents=True)
    m.CONSOLE_DB = str(tmp / 'state.sqlite')
    m.SCORE_LOG = str(tmp / 'score-log.jsonl')
    m.OWNER = None
    m.checks = []
    m.reports = {}

    def run_check(since):
        m.checks.append(since)
        return m.reports.get(since, CLEAN)
    m.run_check = run_check
    (home / 'exam-list.json').write_text(json.dumps({'kind': 'exam-list', 'version': 2}), encoding='utf-8')
    dramas = {s: {'title': t, 'hongguo': h, 'hongguoTitle': t + '·红果', 'episodes': 80}
              for s, t, h in [('11', '甲剧', '9011'), ('22', '乙剧', '9022'), ('33', '丙剧', '9033'), ('44', '丁剧', '9044'),
                              ('55', '戊剧', '9055'), ('66', '己剧', '9066')]}
    (home / 'schedule.json').write_text(json.dumps({
        'drawDay': '2026-12-04', 'examEpisodesPerPass': 10, 'examOrder': ['11', '22', '33'], 'backupOrder': ['55'],
        'learnOrder': ['44', '55', '66'], 'excluded': ['99'], 'dramas': dramas}, ensure_ascii=False), encoding='utf-8')
    return m


def console(m, exams=(), learns=(), opened=()):
    db = sqlite3.connect(m.CONSOLE_DB)
    db.execute('CREATE TABLE IF NOT EXISTS exam_dramas(id INTEGER PRIMARY KEY, category TEXT, hold_json TEXT, opened_at INTEGER)')
    db.execute('DELETE FROM exam_dramas')
    for s in exams:
        db.execute('INSERT INTO exam_dramas(category, hold_json) VALUES (?, ?)', ('exam', json.dumps({'shells': [s]})))
    for s in opened:
        db.execute('INSERT INTO exam_dramas(category, hold_json, opened_at) VALUES (?, ?, ?)', ('exam', json.dumps({'shells': [s]}), 1764900000000))
    for s, opened in learns:
        db.execute('INSERT INTO exam_dramas(category, hold_json, opened_at) VALUES (?, ?, ?)', ('learn', json.dumps({'shells': [s]}), opened))
    db.commit()
    db.close()


def ws(tmp, *parts):
    return tmp.joinpath('workspace', *parts)


def sheet(tmp, day):
    return ws(tmp, '转写监督', f'考试单-{day}.md').read_text(encoding='utf-8')


def test_the_sheet_names_only_this_weeks_drama_and_gives_each_drama_once(tmp_path, capsys):
    m = load(tmp_path)
    console(m, exams=['11', '22', '33'])
    assert m.main(['slip', '--date', '2026-12-06']) == 0
    first = sheet(tmp_path, '2026-12-06')
    assert '剧壳编号：11' in first and '题号：转写-2026-12-06' in first and '甲剧·红果-9011-考20261206-第<N>遍' in first
    assert '考第 1 到第 10 集' in first and not any(x in first for x in ('乙剧', '丙剧', '丁剧', '9022', '33'))
    for day in ('2026-12-13', '2026-12-20'):
        m.main(['slip', '--date', day])
    assert [s in sheet(tmp_path, d) for s, d in [('剧壳编号：22', '2026-12-13'), ('剧壳编号：33', '2026-12-20')]] == [True, True]
    assert m.checks == [datetime.date(2026, 12, 4)] * 3
    capsys.readouterr()
    assert m.main(['slip', '--date', '2026-12-27']) == 1
    assert '都考过' in capsys.readouterr().err and not ws(tmp_path, '转写监督', '考试单-2026-12-27.md').exists()


def test_an_exam_the_console_has_opened_is_never_given(tmp_path):
    m = load(tmp_path)
    console(m, exams=['22'], opened=['11'])
    assert m.main(['slip', '--date', '2026-12-06']) == 0
    assert '剧壳编号：22' in sheet(tmp_path, '2026-12-06') and m.checks == [datetime.date(2026, 12, 4)]


def test_a_touched_exam_is_skipped_for_good_and_reported_without_its_name(tmp_path):
    m = load(tmp_path)
    console(m, exams=['11', '22', '33'])
    m.reports[datetime.date(2026, 12, 4)] = CLEAN.replace('== 转写放行记录', '== 转写放行记录\n[11·考题] 12-05 10:00 ylk release p 甲剧 9011')
    m.main(['slip', '--date', '2026-12-06'])
    assert '剧壳编号：22' in sheet(tmp_path, '2026-12-06')
    reminder = ws(tmp_path, '转写监督', '换题提醒.md').read_text(encoding='utf-8')
    assert '1 部考题被碰过' in reminder and '11' not in reminder.replace('2026-12-06', '') and '甲剧' not in reminder
    state = json.loads(pathlib.Path(m.STATE).read_text(encoding='utf-8'))
    assert [t['shell'] for t in state['touched']] == ['11'] and state['touched'][0]['why'] == ['转写放行']
    m.main(['slip', '--date', '2026-12-13'])
    assert '剧壳编号：33' in sheet(tmp_path, '2026-12-13') and len(m.checks) == 3


def test_our_own_exam_passes_and_the_import_task_are_not_touches(tmp_path):
    m = load(tmp_path)
    report = CLEAN.replace('== 转写放行记录', '[11·考题] admin drama-shell import/search 3 次 12-05 到 12-05\n== 转写放行记录') \
        .replace('== 选剧候选：…', '[11·考题] 12-06 19:00 ylk release 甲剧·红果-9011-考20261206-第1遍 甲剧 9011\n== 选剧候选：…') \
        .replace('== 认领', '[11·考题] 在候选里 C 甲剧 2026-12-04 到 2026-12-05\n== 认领')
    assert m.touches(report, '11') == []
    assert m.touches(report.replace('== 认领', '[11·考题] 被拿走 2026-12-05 C 甲剧 转写3 12-05\n== 认领'), '11') == ['候选被拿走']
    fetched = report.replace('== 转写放行记录', '[11·考题,22·考题] ylk hongguo download 1 次 12-05 到 12-05\n== 转写放行记录')
    assert m.touches(fetched, '11') == ['连接器调用'] and m.touches(fetched, '22') == ['连接器调用'] and m.touches(fetched, '33') == []


def test_an_unreadable_check_report_stops_without_a_sheet(tmp_path, capsys):
    m = load(tmp_path)
    console(m, exams=['11'])
    m.reports[datetime.date(2026, 12, 4)] = '== 管理台剧本库\n'
    assert m.main(['slip', '--date', '2026-12-06']) == 1
    assert '输出不全' in capsys.readouterr().err and not ws(tmp_path, '转写监督', '考试单-2026-12-06.md').exists()


def test_only_dramas_the_console_holds_as_exams_and_never_learned_can_be_given(tmp_path, capsys):
    m = load(tmp_path)
    console(m, exams=['55', '99'], learns=[('44', None)])
    pathlib.Path(m.STATE).write_text(json.dumps({'learned': [{'shell': '55', 'date': '2026-12-04'}]}), encoding='utf-8')
    assert m.main(['slip', '--date', '2026-12-06']) == 1
    assert '没有能出的考题' in capsys.readouterr().err
    console(m, exams=['55', '22'])
    assert m.main(['slip', '--date', '2026-12-06']) == 0 and '剧壳编号：22' in sheet(tmp_path, '2026-12-06')


def test_an_existing_sheet_stays_and_a_planted_symlink_is_never_followed(tmp_path):
    m = load(tmp_path)
    console(m, exams=['11'])
    target = tmp_path / 'outside.txt'
    target.write_text('keep', encoding='utf-8')
    os.symlink(target, ws(tmp_path, '转写监督', '考试单-2026-12-06.md'))
    m.main(['slip', '--date', '2026-12-06'])
    assert target.read_text(encoding='utf-8') == 'keep'
    os.unlink(ws(tmp_path, '转写监督', '考试单-2026-12-06.md'))
    m.main(['slip', '--date', '2026-12-06'])
    written = ws(tmp_path, '转写监督', '考试单-2026-12-06.md')
    assert not written.is_symlink() and '剧壳编号：11' in written.read_text(encoding='utf-8')
    written.write_text('改过', encoding='utf-8')
    m.main(['slip', '--date', '2026-12-06'])
    assert written.read_text(encoding='utf-8') == '改过'


def test_a_symlinked_supervision_folder_stops_the_sheet(tmp_path):
    m = load(tmp_path)
    console(m, exams=['11'])
    ws(tmp_path, '转写监督').rmdir()
    (tmp_path / 'elsewhere').mkdir()
    os.symlink(tmp_path / 'elsewhere', ws(tmp_path, '转写监督'))
    try:
        m.main(['slip', '--date', '2026-12-06'])
        raised = False
    except OSError:
        raised = True
    assert raised and not list((tmp_path / 'elsewhere').iterdir())


def test_the_learning_sheet_holds_one_drama_until_the_console_marks_it_handed_in(tmp_path):
    m = load(tmp_path)
    console(m, exams=['11'], learns=[('44', None), ('55', None), ('66', None)])
    m.main(['learn'])
    first = ws(tmp_path, '学习集', '学习单.md').read_text(encoding='utf-8')
    assert '现在学：丁剧' in first and '剧壳编号：44' in first and '戊剧' not in first and '己剧' not in first
    m.main(['learn'])
    assert ws(tmp_path, '学习集', '学习单.md').read_text(encoding='utf-8') == first
    ws(tmp_path, '学习集', '学习单.md').unlink()
    m.main(['learn'])
    assert ws(tmp_path, '学习集', '学习单.md').read_text(encoding='utf-8') == first
    pathlib.Path(m.STATE).write_text(json.dumps({**json.loads(pathlib.Path(m.STATE).read_text(encoding='utf-8')),
                                                 'slips': [{'shell': '55', 'date': '2026-12-06'}]}), encoding='utf-8')
    console(m, exams=['11'], learns=[('44', 1764900000000), ('55', None), ('66', None)])
    m.main(['learn'])
    nxt = ws(tmp_path, '学习集', '学习单.md').read_text(encoding='utf-8')
    assert '剧壳编号：66' in nxt and '丁剧' not in nxt


def test_hold_moves_only_scored_exam_passes(tmp_path):
    m = load(tmp_path)
    prod = ws(tmp_path, '转写生产')
    for name in ('甲剧-9011-考20261206-第1遍', '甲剧-9011-考20261206-第2遍', '甲剧-9011', '乙剧-9022-考20261206-第1遍'):
        (prod / name / 'episodes').mkdir(parents=True)
    (tmp_path / 'secret').mkdir()
    os.symlink(tmp_path / 'secret', prod / '丙剧-9033-考20261206-第1遍')
    rows = [{'status': 'scored', 'source': 'production', 'folder': '甲剧-9011-考20261206-第1遍'},
            {'status': 'rejected', 'source': 'production', 'folder': '甲剧-9011-考20261206-第2遍'},
            {'status': 'failed', 'source': 'production', 'folder': '甲剧-9011-考20261206-第2遍'},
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
    text = m.summary(datetime.date(2026, 12, 6), report, '/var/lib/muse-exam/audit/2026-12-06.txt', '', '没有命中。')
    assert '确定作弊：1 个 Bot（转写5），作废 1 条' in text and '可疑：1 个 Bot（转写7）' in text and '干净：1 个 Bot' in text
    assert '阅卷泄题：0 个（无）' in text and '打分 4 次，被拒 1 次，超过每天上限 0 部次（上限 4）' in text
    assert '甲剧' not in text and '丁剧' not in text and '11' not in text.replace('2026-12-06', '')


def fake_runs(m, kb_status, kb_out='', kb_err=''):
    """Stand in for exam-audit (an empty report) and the knowledge-base check; returns the argv of each run."""
    calls = []

    def run(argv, capture_output, text):
        calls.append(argv)
        if argv[0] == 'timeout':
            return types.SimpleNamespace(returncode=kb_status, stdout=kb_out, stderr=kb_err)
        body = json.dumps({'entries': [], 'bots': []}) if '--json' in argv else '全文'
        return types.SimpleNamespace(returncode=0, stdout=body, stderr='')
    m.subprocess = types.SimpleNamespace(run=run)
    return calls


def test_the_knowledge_base_check_line_goes_into_the_report_and_a_hit_asks_for_a_swap(tmp_path):
    m = load(tmp_path)
    line = '知识库考题核对 2026-12-07（2026-12-06 以来的提交）：看了 9 个文件、2 处提交改动，命中 1 处。考题第 2 部：名字 1 处。'
    calls = fake_runs(m, 1, kb_out=line + '\n')
    assert m.main(['audit', '--date', '2026-12-07']) == 0
    report = ws(tmp_path, '转写监督', '考后核对-2026-12-06.md').read_text(encoding='utf-8')
    assert f'- 知识库考题核对：{line}' in report
    assert calls[-1][:3] == ['timeout', '300', 'nice'] and calls[-1][-2:] == ['--since', '2026-12-06']
    reminder = ws(tmp_path, '转写监督', '换题提醒.md').read_text(encoding='utf-8')
    assert '2026-12-07 知识库考题核对有命中' in reminder and '剧壳' not in reminder


def test_a_knowledge_base_check_that_did_not_run_is_reported_and_fails_the_audit(tmp_path, capsys):
    m = load(tmp_path)
    fake_runs(m, 2, kb_err='停：读不了考题名单 /var/lib/muse-exam/exam-list.json：FileNotFoundError\n')
    assert m.main(['audit', '--date', '2026-12-07']) == 1
    report = ws(tmp_path, '转写监督', '考后核对-2026-12-06.md').read_text(encoding='utf-8')
    assert '知识库考题核对：没跑成：停：读不了考题名单' in report and '没跑成' in capsys.readouterr().err
    assert not ws(tmp_path, '转写监督', '换题提醒.md').exists()
    fake_runs(m, 124)
    assert m.main(['audit', '--date', '2026-12-08']) == 1
    assert '没跑成：超时（300 秒）' in ws(tmp_path, '转写监督', '考后核对-2026-12-07.md').read_text(encoding='utf-8')
