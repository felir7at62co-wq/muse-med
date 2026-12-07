"""What the exam root jobs write and move: one exam drama per sheet, one learning drama at a time, only scored exam
passes, and counts without drama names."""
from __future__ import annotations

import datetime
import hashlib
import importlib.util
import json
import os
import pathlib
import sqlite3
import subprocess
import sys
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
    m.PROPOSALS, m.SEALED, m.SPEND, m.OPS_CONFIG = (str(home / x) for x in ('proposals', 'sealed', 'spend', 'ops.json'))
    m.EXPORT_DB, m.ORIGINALS, m.ROOT_UID = str(tmp / 'export.sqlite'), str(tmp / 'originals'), os.getuid()
    m.WORKSPACE_PARENT = str(tmp)
    for folder in ('转写监督', '转写生产', '学习集', '考务', 'tools', '.exam-drop'):
        (tmp / 'workspace' / folder).mkdir(parents=True)
    (tmp / 'workspace' / '.exam-drop').chmod(0o1733)
    m.CONSOLE_DB = str(tmp / 'state.sqlite')
    m.SCORE_LOG = str(tmp / 'score-log.jsonl')
    m.OWNER = None
    m.muse_cloud_property = lambda name: ''  # no systemd here: the launch token lookup finds nothing
    m.journal_launch_token = lambda since: None
    m.checks = []
    m.reports = {}
    m.listings = []

    def run_check(since, listing=None):
        m.checks.append(since)
        if listing:
            m.listings.append(json.loads(pathlib.Path(listing).read_text(encoding='utf-8')))
        return m.reports.get(since, CLEAN)
    m.run_check = run_check
    (home / 'exam-list.json').write_text(json.dumps({'kind': 'exam-list', 'version': 2, 'entries': [], 'summary': {'exam': []}}),
                                         encoding='utf-8')
    dramas = {s: {'title': t, 'hongguo': h, 'hongguoTitle': t + '·红果', 'episodes': 80}
              for s, t, h in [('11', '甲剧', '9011'), ('22', '乙剧', '9022'), ('33', '丙剧', '9033'), ('44', '丁剧', '9044'),
                              ('55', '戊剧', '9055'), ('66', '己剧', '9066')]}
    (home / 'schedule.json').write_text(json.dumps({
        'drawDay': '2026-12-04', 'examEpisodesPerPass': 10, 'examOrder': ['11', '22', '33'], 'backupOrder': ['55'],
        'learnOrder': ['44', '55', '66'], 'excluded': ['99'], 'dramas': dramas}, ensure_ascii=False), encoding='utf-8')
    return m


def console(m, exams=(), learns=(), opened=()):
    db = sqlite3.connect(m.CONSOLE_DB)
    db.execute("CREATE TABLE IF NOT EXISTS exam_dramas(id INTEGER PRIMARY KEY, category TEXT, hide TEXT DEFAULT 'script', "
               "hold_json TEXT, note TEXT, added_at INTEGER DEFAULT 1764806400000, opened_at INTEGER)")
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
    shown = reminder.replace(str(tmp_path), '').replace('2026-12-06', '')  # pytest's own path can hold "11"
    assert '1 部考题被碰过' in reminder and '11' not in shown and '甲剧' not in reminder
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


def test_the_session_folder_of_a_bot_working_in_an_exam_pass_is_not_a_touch(tmp_path):
    m = load(tmp_path)
    # Muse's folder for sessions whose working directory is 转写生产/甲剧·红果-9011-考20261206-第1遍, and one for the
    # drama's own production folder 转写生产/甲剧·红果-9011.
    escaped = '-'.join(''.join(c if c.isascii() and (c.isalnum() or c in '._-') else '~%04X' % ord(c) for c in part)
                       for part in 'var/lib/muse-cloud/workspace/转写生产/甲剧·红果-9011-考20261206-第1遍'.split('/'))
    folder = f'[11·考题] /var/lib/muse-cloud/home/sessions/--{escaped}-- 改于 12-06 19:11'
    production = folder.replace('-~8003' + '20261206-~7B2C1~904D', '')
    assert '考' not in folder.split('] ', 1)[1] and '~8003' in folder
    files = CLEAN.replace('看了 10 个目录项', folder + '\n看了 10 个目录项')
    assert m.touches(files, '11') == []
    assert m.touches(CLEAN.replace('看了 10 个目录项', production + '\n看了 10 个目录项'), '11') == ['工作区里有它的文件']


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


def test_the_audit_tells_exam_audit_when_each_learning_drama_was_handed_out(tmp_path):
    m = load(tmp_path)
    pathlib.Path(m.STATE).write_text(json.dumps({'learned': [{'shell': '44', 'date': '2026-12-04', 'at': '2026-12-04T15:31:56+08:00'},
                                                             {'shell': '55', 'date': '2026-12-01'}]}), encoding='utf-8')
    calls = fake_runs(m, 0, kb_out='没有命中。\n')
    assert m.main(['audit', '--date', '2026-12-07']) == 0
    audits = [argv for argv in calls if argv[0] != 'timeout']
    assert len(audits) == 2, 'the text report and the JSON one'
    for argv in audits:
        at = argv.index('--learned')
        assert argv[at:at + 2] == ['--learned', '44@2026-12-04T15:31:56+08:00'] and argv.count('--learned') == 1, \
            'a record without the time it was handed out is counted as before'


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


MARKET = {'kind': '题材', 'format': '下周哪 3 个剧种出爆款最多', 'format_status': '陪考', 'answer_source': '剧壳里上架一周的消耗',
          'reveal': '窗口满、剧壳数据覆盖到最后一天', 'hide': '不用藏，答案在未来', 'examinee': ['选题轮'],
          'question': '下周新上架的剧里，哪 3 个剧种出的爆款最多', 'measure': '剧壳里上架一周消耗过 50 万', 'window_days': 7}
ADAPT = {'kind': '改编', 'format': '凭梗卡写前 3 集', 'format_status': '正式', 'answer_source': '爆款原稿前 3 集',
         'reveal': '每遍打完分或满 7 天', 'hide': '原稿、成片、切片、热评', 'examinee': ['考生'], 'titles': ['庚剧'],
         'shells': ['77'], 'hongguo': ['9077'], 'douyin': '抖音上没找到', 'episodes': '1-3', 'passes': 2,
         'give': {'scripts': ['501']}, 'card': '题材：都市；核心梗：错认身份', 'structure_card': '第1集 冲突2 反转1'}
ADD = ("import json, sqlite3, sys\n"
       "e = json.load(sys.stdin)['entries'][0]\n"
       "db = sqlite3.connect(sys.argv[1])\n"
       "db.execute('INSERT INTO exam_dramas(category, hide, hold_json, note) VALUES (?, ?, ?, ?)',"
       " ('exam', e['form']['hide'], json.dumps({'shells': e['shells']}), e['form']['note']))\n"
       "db.commit()\n")
OPEN = ("import sqlite3, sys\n"
        "db = sqlite3.connect(sys.argv[1])\n"
        "db.execute('UPDATE exam_dramas SET opened_at=1 WHERE id=?', (int(sys.argv[3].split(':')[0]),))\n"
        "db.commit()\n"
        "open(sys.argv[2], 'a').write('console ' + sys.argv[3] + '\\n')\n")
GRADE = "import sys\nopen(sys.argv[1], 'a').write('grading ' + sys.argv[2] + '\\n')\nsys.exit(int(sys.argv[3]))\n"


def future(m, days=1):
    return (datetime.datetime.now(m.TZ) + datetime.timedelta(days=days)).isoformat(timespec='minutes')


def stamp(m):
    return datetime.datetime.now(m.TZ).strftime('%Y%m%d')


def drop(tmp, proposal):
    data = proposal if isinstance(proposal, bytes) else json.dumps(proposal, ensure_ascii=False).encode('utf-8')
    inbox = ws(tmp, '.exam-drop')
    (inbox / f'p{len(list(inbox.iterdir()))}.json').write_bytes(data)
    return hashlib.sha256(data).hexdigest()[:10]


def receipts(tmp):
    return ws(tmp, '考务', '收件回执.md').read_text(encoding='utf-8')


def hooks(m):
    pathlib.Path(m.OPS_CONFIG).write_text(json.dumps({'consoleAdd': [sys.executable, '-I', '-c', ADD, m.CONSOLE_DB]}),
                                          encoding='utf-8')


def test_the_proposal_tool_hands_in_one_json_object_and_refuses_a_swapped_inbox(tmp_path, capsys):
    spec = importlib.util.spec_from_file_location('exam_propose_under_test', SOURCE.parent / 'exam_propose.py')
    tool = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(tool)
    inbox = tmp_path / 'drop'
    inbox.mkdir()
    inbox.chmod(0o1733)
    tool.INBOX, tool.ROOT_UID = str(inbox), os.getuid()
    data = json.dumps(ADAPT, ensure_ascii=False).encode('utf-8')
    sys.stdin = types.SimpleNamespace(buffer=types.SimpleNamespace(read=lambda n: data))
    try:
        assert tool.main() == 0
        [kept] = inbox.iterdir()
        out = capsys.readouterr().out
        assert kept.read_bytes() == data and f'回执 {hashlib.sha256(data).hexdigest()[:10]}' in out and '庚剧' not in out
        inbox.chmod(0o777)
        assert tool.main() == 2 and '收件箱被动过' in capsys.readouterr().err
        data = b'{"kind": "x"}'
        assert tool.main() == 2 and 'kind' in capsys.readouterr().err
    finally:
        sys.stdin = sys.__stdin__


def test_a_market_proposal_gets_a_number_a_sheet_and_a_receipt_and_leaves_the_inbox(tmp_path):
    m = load(tmp_path)
    q = dict(MARKET, deadline=future(m))
    receipt = drop(tmp_path, q)
    assert m.main(['propose']) == 0
    number = f'题材-{stamp(m)}-1'
    assert f'回执 {receipt}：收下，题号 {number}' in receipts(tmp_path)
    assert q['question'] in ws(tmp_path, '考场', number, '考试单.md').read_text(encoding='utf-8')
    assert ws(tmp_path, '考场', number, '答卷').is_dir() and list(ws(tmp_path, '.exam-drop').iterdir()) == []
    assert json.loads((pathlib.Path(m.PROPOSALS) / f'{number}.json').read_text(encoding='utf-8'))['proposal']['question'] == q['question']


def test_a_proposal_missing_a_floor_field_or_past_its_deadline_is_sent_back_by_field(tmp_path):
    m = load(tmp_path)
    r1 = drop(tmp_path, {k: v for k, v in dict(MARKET, deadline=future(m)).items() if k != 'answer_source'})
    r2 = drop(tmp_path, dict(MARKET, deadline='2020-01-01T00:00'))
    r3 = drop(tmp_path, b'not json')
    assert m.main(['propose']) == 0
    text = receipts(tmp_path)
    assert f'回执 {r1}：没收：缺 answer_source' in text and f'回执 {r2}：没收：deadline 要在收件以后 30 天内' in text
    assert f'回执 {r3}：没收：不是 UTF-8 的 JSON' in text
    assert list(ws(tmp_path, '.exam-drop').iterdir()) == [] and json.loads(pathlib.Path(m.STATE).read_text())['proposals'] == []


def test_an_adaptation_proposal_on_a_fresh_drama_goes_into_the_console_and_root_list_and_its_sheet_names_no_drama(tmp_path):
    m = load(tmp_path)
    console(m)
    hooks(m)
    (tmp_path / 'originals' / '剧壳-77').mkdir(parents=True)
    receipt = drop(tmp_path, ADAPT)
    assert m.main(['propose']) == 0
    number = f'改编-{stamp(m)}-1'
    assert f'回执 {receipt}：收下，题号 {number}' in receipts(tmp_path) and '庚剧' not in receipts(tmp_path)
    sheet = ws(tmp_path, '考场', number, '考试单.md').read_text(encoding='utf-8')
    assert ADAPT['card'] in sheet and '剧本 501' in sheet and '庚剧' not in sheet and '9077' not in sheet
    assert m.listings[0]['entries'][0]['shells'] == ['77'] and m.checks == [m.PRODUCTION_SINCE]
    listing = json.loads(pathlib.Path(m.LIST).read_text(encoding='utf-8'))
    assert listing['summary']['exam'] == ['77'] and listing['entries'][0]['note'] == number
    assert listing['entries'][0]['works'] == ['hongguo:9077'] and listing['entries'][0]['form']['giveScripts'] == '501'
    db = sqlite3.connect(m.CONSOLE_DB)
    assert db.execute('SELECT hide, note FROM exam_dramas').fetchall() == [('video', number)]
    [record] = json.loads(pathlib.Path(m.STATE).read_text(encoding='utf-8'))['proposals']
    assert record['console_id'] == 1 and record['shells'] == ['77'] and record['passes'] == 2


def test_content_proposals_need_a_fresh_drama_an_original_no_production_use_and_the_console_import(tmp_path):
    m = load(tmp_path)
    console(m, learns=[('88', None)])
    r1 = drop(tmp_path, dict(ADAPT, kind='转写', shells=['66'], titles=['己剧'], hongguo=['9066'], episodes='1-10'))
    r2 = drop(tmp_path, dict(ADAPT, shells=['88']))
    (tmp_path / 'originals' / '剧壳-77').mkdir(parents=True)
    m.reports[m.PRODUCTION_SINCE] = CLEAN.replace('== 认领', '== 认领\n[77·考题] 被拿走 2026-11-20 C 庚剧 改编3 11-20')
    r3 = drop(tmp_path, ADAPT)
    assert m.main(['propose']) == 0
    text = receipts(tmp_path)
    assert f'回执 {r1}：没收：没有原稿' in text and f'回执 {r2}：没收：这部在学习名单里或已经开放' in text
    assert f'回执 {r3}：没收：生产里用过（认领），换一部' in text and '庚剧' not in text and '己剧' not in text
    m.reports.clear()
    r4 = drop(tmp_path, ADAPT)
    m.main(['propose'])
    assert f'回执 {r4}：没收：转写、改编、制作题现在还收不了' in receipts(tmp_path)


REFUSE = ("import json, sys\n"
          "print(json.dumps({'dry': True, 'index': 0, 'error': 'exam_wide'}))\n"
          "print(json.dumps({'ok': False, 'reason': 'the dry run refused 1 entries; nothing written'}))\n"
          "sys.exit(2)\n")


def test_a_production_proposal_hides_only_the_footage_and_gives_its_own_script(tmp_path):
    m = load(tmp_path)
    console(m)
    hooks(m)
    receipt = drop(tmp_path, dict(ADAPT, kind='制作', format='拿台词本写前 5 集分镜', episodes='1-5', give={}))
    assert m.main(['propose']) == 0
    number = f'制作-{stamp(m)}-1'
    assert f'回执 {receipt}：收下，题号 {number}' in receipts(tmp_path)
    [entry] = json.loads(pathlib.Path(m.LIST).read_text(encoding='utf-8'))['entries']
    assert entry['hide'] == 'footage' and entry['form']['giveShells'] == '77' and entry['giveShells'] == ['77']
    sheet = ws(tmp_path, '考场', number, '考试单.md').read_text(encoding='utf-8')
    assert '剧壳编号 77 的剧本' in sheet and '成片、切片、抖音作品文本、弹幕、评论' in sheet and '庚剧' not in sheet


def test_a_console_refusal_sends_the_drama_back_and_a_held_drama_must_hide_what_the_kind_needs(tmp_path):
    m = load(tmp_path)
    console(m, exams=['11'])
    hooks(m)
    config = json.loads(pathlib.Path(m.OPS_CONFIG).read_text(encoding='utf-8'))
    config['consoleAdd'] = [sys.executable, '-I', '-c', REFUSE]
    pathlib.Path(m.OPS_CONFIG).write_text(json.dumps(config), encoding='utf-8')
    (tmp_path / 'originals' / '剧壳-77').mkdir(parents=True)
    (tmp_path / 'originals' / '剧壳-11').mkdir(parents=True)
    r1 = drop(tmp_path, ADAPT)
    r2 = drop(tmp_path, dict(ADAPT, shells=['11'], titles=['甲剧']))
    assert m.main(['propose']) == 0
    text = receipts(tmp_path)
    assert f'回执 {r1}：没收：管理台没收下（exam_wide），换一部' in text
    assert f'回执 {r2}：没收：管理台里这部藏的东西和这类题不合' in text and '甲剧' not in text
    assert json.loads(pathlib.Path(m.STATE).read_text())['proposals'] == []


def test_the_sunday_sheet_gives_a_taken_transcription_proposal_first_under_its_number(tmp_path):
    m = load(tmp_path)
    console(m, exams=['11', '22'])
    hooks(m)
    (tmp_path / 'originals' / '剧壳-66').mkdir(parents=True)
    drop(tmp_path, dict(ADAPT, kind='转写', shells=['66'], titles=['己剧'], hongguo=['9066'], episodes='1-10', passes=4))
    assert m.main(['propose']) == 0
    number = f'转写-{stamp(m)}-1'
    sunday = (datetime.datetime.now(m.TZ).date() + datetime.timedelta(days=3)).isoformat()
    assert m.main(['slip', '--date', sunday]) == 0
    text = sheet(tmp_path, sunday)
    assert f'题号：{number}' in text and '剧壳编号：66' in text and f"己剧-9066-考{sunday.replace('-', '')}-第<N>遍" in text
    later = (datetime.date.fromisoformat(sunday) + datetime.timedelta(days=7)).isoformat()
    m.main(['slip', '--date', later])
    assert '剧壳编号：11' in sheet(tmp_path, later)


def test_sealing_copies_the_answers_at_the_deadline_with_hashes_and_never_follows_a_symlink(tmp_path):
    m = load(tmp_path)
    drop(tmp_path, dict(MARKET, kind='榜单', deadline=future(m)))
    m.main(['propose'])
    number = f'榜单-{stamp(m)}-1'
    answers = ws(tmp_path, '考场', number, '答卷')
    good = '{"predictions": [{"item": "甲剧", "p": 0.7}]}'
    (answers / '预测.json').write_text(good, encoding='utf-8')
    (tmp_path / 'secret.txt').write_text('root only', encoding='utf-8')
    (answers / 'link.txt').symlink_to(tmp_path / 'secret.txt')
    assert m.main(['seal']) == 0 and not pathlib.Path(m.SEALED, number).exists()
    state = json.loads(pathlib.Path(m.STATE).read_text(encoding='utf-8'))
    state['proposals'][0]['deadline'] = '2020-01-01T00:00+08:00'
    pathlib.Path(m.STATE).write_text(json.dumps(state), encoding='utf-8')
    assert m.main(['seal']) == 0
    manifest = json.loads(pathlib.Path(m.SEALED, number, 'manifest.json').read_text(encoding='utf-8'))
    digest = hashlib.sha256(good.encode('utf-8')).hexdigest()
    assert manifest['files'] == {'预测.json': digest} and manifest['version'] == 1 and manifest['kind'] == '榜单'
    assert manifest['prediction'] == {'ok': True, 'items': 1} and manifest['window_days'] == 7
    sealed = ws(tmp_path, '考场', number, '已封存.md').read_text(encoding='utf-8')
    assert digest in sealed and '1 条，能算分' in sealed
    (answers / '预测.json').write_text('{"predictions": [{"item": "甲剧", "p": 0.9}]}', encoding='utf-8')
    m.main(['seal'])
    assert json.loads(pathlib.Path(m.SEALED, number, 'manifest.json').read_text(encoding='utf-8'))['files'] == {'预测.json': digest}


def test_the_spend_snapshot_keeps_one_copy_per_data_day_and_the_data_day_each_drama_first_appeared(tmp_path):
    m = load(tmp_path)
    db = sqlite3.connect(m.EXPORT_DB)
    db.execute('CREATE TABLE drama_spend(drama_title TEXT PRIMARY KEY, online_title TEXT, spend_fen INTEGER, spend_through TEXT, fetched_at INTEGER)')
    db.execute("INSERT INTO drama_spend VALUES ('甲剧', '甲', 100, '2026-12-03', 1)")
    db.commit()
    m.today = lambda: datetime.date(2026, 12, 4)
    assert m.main(['snapshot']) == 0
    m.today = lambda: datetime.date(2026, 12, 5)
    assert m.main(['snapshot']) == 0 and sorted(p.name for p in pathlib.Path(m.SPEND).iterdir()) == ['2026-12-03.json', 'first-seen.json']
    db.execute("INSERT INTO drama_spend VALUES ('乙剧', '乙', 50, '2026-12-04', 2)")
    db.commit()
    m.today = lambda: datetime.date(2026, 12, 6)
    assert m.main(['snapshot']) == 0 and m.main(['snapshot']) == 0
    first = json.loads(pathlib.Path(m.SPEND, 'first-seen.json').read_text(encoding='utf-8'))
    assert first == {'version': 1, 'dramas': {
        '甲剧': {'first_through': '2026-12-03', 'taken_on': '2026-12-04', 'before_snapshots': True, 'gap_days': None},
        '乙剧': {'first_through': '2026-12-04', 'taken_on': '2026-12-06', 'before_snapshots': False, 'gap_days': 1}}}
    day = json.loads(pathlib.Path(m.SPEND, '2026-12-04.json').read_text(encoding='utf-8'))
    assert day['version'] == 1 and day['spend_through'] == '2026-12-04' and day['fetched_at'] == 2
    assert day['rows'][0] == {'drama_title': '乙剧', 'online_title': '乙', 'spend_fen': 50, 'spend_through': '2026-12-04',
                              'fetched_at': 2}


def test_a_sealed_prediction_that_cannot_be_scored_says_why(tmp_path):
    m = load(tmp_path)
    for i, body in enumerate(['{"predictions": [{"item": "甲剧", "p": 1.5}]}', None]):
        drop(tmp_path, dict(MARKET, deadline=future(m)))
        m.main(['propose'])
        number = f'题材-{stamp(m)}-{i + 1}'
        if body:
            ws(tmp_path, '考场', number, '答卷', '预测.json').write_text(body, encoding='utf-8')
    state = json.loads(pathlib.Path(m.STATE).read_text(encoding='utf-8'))
    for x in state['proposals']:
        x['deadline'] = '2020-01-01T00:00+08:00'
    pathlib.Path(m.STATE).write_text(json.dumps(state), encoding='utf-8')
    assert m.main(['seal']) == 0
    bad, none = (json.loads(pathlib.Path(m.SEALED, f'题材-{stamp(m)}-{n}', 'manifest.json').read_text(encoding='utf-8'))
                 for n in (1, 2))
    assert bad['prediction'] == {'ok': False, 'items': 0, 'problem': '每条要有 item（非空字符串）和 p（0 到 1）'}
    assert none['prediction']['problem'] == '没交 预测.json' and none['files'] == {}


SKILL_TEXT = '# 转写\n\n一、逐集写稿。\n二、台词照原声。\n三、动作行只写推动剧情的动作。\n'


def ab_setup(tmp):
    m = load(tmp)
    home = pathlib.Path(m.HOME)
    m.AB_SKILLS, m.AB_LOG, m.AB_TEXTS, m.VERSIONS = (str(home / x) for x in ('ab-skills.json', 'ab-log.jsonl', 'ab', 'skill-versions'))
    m.BOTS = str(tmp / 'bot-state.json')
    pathlib.Path(m.BOTS).write_text(json.dumps({'capabilities': {'items': [
        {'name': 'drama-transcribing', 'kind': 'skill', 'description': '整剧转写', 'content': SKILL_TEXT}]}}, ensure_ascii=False),
        encoding='utf-8')
    for s in ('44', '55', '66'):
        (tmp / 'originals' / f'剧壳-{s}').mkdir(parents=True)
    console(m, exams=['11', '22', '33'], learns=[('44', None), ('55', None), ('66', None)])
    pathlib.Path(m.STATE).write_text(json.dumps({'learned': [{'shell': '44', 'date': '2026-12-01', 'at': '2026-12-01T10:05:00+08:00'}]}),
                                     encoding='utf-8')
    m.scores = []
    m.request_score = lambda folder, shell, episodes: m.scores.append((folder, shell, episodes)) or f'req-{len(m.scores)}'

    def save_skill(name, text):
        st = json.loads(pathlib.Path(m.BOTS).read_text(encoding='utf-8'))
        for c in st['capabilities']['items']:
            if c['name'] == name:
                c['content'] = text
        pathlib.Path(m.BOTS).write_text(json.dumps(st, ensure_ascii=False), encoding='utf-8')
    m.save_skill = save_skill
    ws(tmp, '知识库', '考后', '转写').mkdir(parents=True)
    ws(tmp, '知识库', '考后', '转写', '复盘-1.md').write_text('台词被改过三次\n', encoding='utf-8')
    assert m.main(['ab-skills', '--add', 'drama-transcribing']) == 0
    return m


def hand_in_candidate(tmp, old='二、台词照原声。', new='二、台词照原声，一个字不改。', **fields):
    base = hashlib.sha256(ws(tmp, 'tools', 'ab-skills', 'drama-transcribing.md').read_bytes()).hexdigest()
    c = {'version': 1, 'kind': 'skill-candidate', 'skill': 'drama-transcribing', 'base_sha256': base, 'old': old, 'new': new,
         'why': '复盘里台词被改过三次', 'expect': '台词错少一类', 'evidence': ['知识库/考后/转写/复盘-1.md'], 'by': '视频转写主编',
         **fields}
    name = f'skill-20261204T000000Z-{len(list(ws(tmp, ".exam-drop").iterdir())):08x}.json'
    ws(tmp, '.exam-drop', name).write_text(json.dumps(c, ensure_ascii=False), encoding='utf-8')
    return name


def receipt_of(tmp, name):
    return json.loads(ws(tmp, '.exam-drop-done', name).read_text(encoding='utf-8'))


def ab_state(m):
    return json.loads(pathlib.Path(m.STATE).read_text(encoding='utf-8'))['ab']


def ab_events(m):
    return [json.loads(line) for line in pathlib.Path(m.AB_LOG).read_text(encoding='utf-8').splitlines()]


def score(m, folder, total):
    with open(m.SCORE_LOG, 'a', encoding='utf-8') as f:
        f.write(json.dumps({'folder': folder, 'source': 'production', 'status': 'scored', 'total': total}) + '\n')


def play_round(m, tmp, new_wins, tie=False):
    """Run the open round to its reveal: hand in and score X and Y, then a blind review that picks the new pass or the old."""
    rnd = [r for r in ab_state(m)['rounds'] if r['stage'] != 'done'][-1]
    for side, total in (('X', 70), ('Y', 80)):
        folder = ws(tmp, '转写生产', f"{rnd['number']}-{side}")
        (folder / 'episodes' / '第1集.md').write_text(f'{side} 遍第 1 集\n', encoding='utf-8')
        (folder / '交卷.md').write_text('交卷\n', encoding='utf-8')
        assert m.main(['ab']) == 0
        assert m.scores[-1][0] == f"{rnd['number']}-{side}" and m.main(['ab']) == 0
        assert [s for s in m.scores if s[0] == f"{rnd['number']}-{side}"] == [m.scores[-1]]
        score(m, f"{rnd['number']}-{side}", total)
        assert m.main(['ab']) == 0
        assert not folder.exists()
    review = ws(tmp, '考务', rnd['number'])
    waiting = (review / '待盲评.md').read_text(encoding='utf-8')
    assert 'X 70，Y 80' in waiting and '新技能是' not in waiting and '丁剧' not in waiting
    assert (review / 'X' / '第1集.md').read_text(encoding='utf-8') == 'X 遍第 1 集\n'
    new_side = next(k for k, v in rnd['map'].items() if v == 'B')
    better = '平' if tie else new_side if new_wins else ('Y' if new_side == 'X' else 'X')
    (review / '盲评.md').write_text(f"---\nnumber: {rnd['number']}\nbetter: {better}   # 盲评\nfewer: [台词]\nmore: []\n"
                                    "scores_agree: true\n---\n\n第 1 集好一些。\n", encoding='utf-8')
    assert m.main(['ab']) == 0
    return rnd, (review / '结果.md').read_text(encoding='utf-8')


def test_a_skill_candidate_is_locked_before_its_drama_is_drawn_and_each_pass_gets_one_version(tmp_path):
    m = ab_setup(tmp_path)
    mirror = ws(tmp_path, 'tools', 'ab-skills', 'drama-transcribing.md')
    assert mirror.read_text(encoding='utf-8') == SKILL_TEXT and oct(mirror.stat().st_mode & 0o777) == '0o644'
    name = hand_in_candidate(tmp_path)
    assert m.main(['ab']) == 0
    got = receipt_of(tmp_path, name)
    assert got['status'] == 'accepted' and not ws(tmp_path, '.exam-drop', name).exists()
    events = [e['event'] for e in ab_events(m)]
    assert events.index('locked') < events.index('drawn') < events.index('slip')
    [cand], [rnd] = ab_state(m)['candidates'], ab_state(m)['rounds']
    assert cand['id'] == got['candidate'] and cand['status'] == 'drawn' and rnd['shell'] in ('55', '66')
    texts = {'A': SKILL_TEXT, 'B': SKILL_TEXT.replace('二、台词照原声。', '二、台词照原声，一个字不改。')}
    folder = ws(tmp_path, '转写生产', f"{rnd['number']}-X")
    assert (folder / '技能.md').read_text(encoding='utf-8') == texts[rnd['map']['X']] and (folder / 'episodes').is_dir()
    assert not ws(tmp_path, '转写生产', f"{rnd['number']}-Y").exists()
    sheet = ws(tmp_path, '考场', rnd['number'], '考试单.md').read_text(encoding='utf-8')
    title = {'55': '戊剧·红果', '66': '己剧·红果'}[rnd['shell']]
    assert title in sheet and f"{rnd['number']}-X" in sheet and '候选' not in sheet and '新' not in sheet
    report = ws(tmp_path, '转写监督', '技能对照.md').read_text(encoding='utf-8')
    assert cand['id'] in report and '戊剧' not in report and '己剧' not in report
    assert '一个字不改' in ws(tmp_path, '转写监督', '在考候选.md').read_text(encoding='utf-8')


def test_wins_on_two_dramas_put_the_candidate_into_the_live_skill_and_keep_the_old_text(tmp_path):
    m = ab_setup(tmp_path)
    hand_in_candidate(tmp_path)
    assert m.main(['ab']) == 0
    first, result = play_round(m, tmp_path, new_wins=True)
    assert '这一部算赢' in result and '赢过 1 部' in result
    [cand] = ab_state(m)['candidates']
    [second] = [r for r in ab_state(m)['rounds'] if r['stage'] != 'done']
    assert cand['status'] == 'drawn' and second['shell'] != first['shell']
    _, result = play_round(m, tmp_path, new_wins=True)
    live = json.loads(pathlib.Path(m.BOTS).read_text(encoding='utf-8'))['capabilities']['items'][0]['content']
    assert '一个字不改' in live and '已上线' in result
    old = pathlib.Path(m.VERSIONS, 'drama-transcribing', hashlib.sha256(SKILL_TEXT.encode()).hexdigest() + '.md')
    assert old.read_text(encoding='utf-8') == SKILL_TEXT
    assert ws(tmp_path, 'tools', 'ab-skills', 'drama-transcribing.md').read_text(encoding='utf-8') == live
    assert ab_state(m)['candidates'][0]['status'] == 'adopted' and [e for e in ab_events(m) if e['event'] == 'adopted']


def test_two_losses_retire_the_candidate_and_the_same_replacement_is_not_taken_again(tmp_path):
    m = ab_setup(tmp_path)
    hand_in_candidate(tmp_path)
    assert m.main(['ab']) == 0
    play_round(m, tmp_path, new_wins=False)
    _, result = play_round(m, tmp_path, new_wins=False)
    assert '已退回' in result
    retired = json.loads(pathlib.Path(m.AB_SKILLS).read_text(encoding='utf-8'))['skills'][0]['retired']
    assert [(r['old'], r['new']) for r in retired] == [('二、台词照原声。', '二、台词照原声，一个字不改。')]
    name = hand_in_candidate(tmp_path)
    assert m.main(['ab']) == 0
    assert receipt_of(tmp_path, name) == {**receipt_of(tmp_path, name), 'status': 'rejected', 'reason': '这条输过两次'}
    live = json.loads(pathlib.Path(m.BOTS).read_text(encoding='utf-8'))['capabilities']['items'][0]['content']
    assert live == SKILL_TEXT


def script_in(m, **episodes):
    """Write schedule.json's `scriptEpisodes` for the given 剧壳 ids (s55='1、3、6–11')."""
    path = pathlib.Path(m.SCHEDULE)
    sched = json.loads(path.read_text(encoding='utf-8'))
    for key, text in episodes.items():
        sched['dramas'][key[1:]]['scriptEpisodes'] = text
    path.write_text(json.dumps(sched, ensure_ascii=False), encoding='utf-8')


def test_a_drama_scripted_in_some_episodes_is_scored_and_reviewed_only_on_those(tmp_path):
    m = ab_setup(tmp_path)
    script_in(m, s55='1、3、6–11、16–18', s66='80–90')
    hand_in_candidate(tmp_path)
    assert m.main(['ab']) == 0
    [rnd] = ab_state(m)['rounds']
    assert rnd['shell'] == '55' and rnd['scored'] == '1,3,6-10'
    assert [e['scored'] for e in ab_events(m) if e['event'] == 'drawn'] == ['1,3,6-10']
    sheet = ws(tmp_path, '考场', rnd['number'], '考试单.md').read_text(encoding='utf-8')
    assert '做第 1 到第 10 集' in sheet and '散文' not in sheet
    play_round(m, tmp_path, new_wins=True)
    assert [s for s in m.scores] == [(f"{rnd['number']}-X", '55', '1,3,6-10'), (f"{rnd['number']}-Y", '55', '1,3,6-10')]
    waiting = ws(tmp_path, '考务', rnd['number'], '待盲评.md').read_text(encoding='utf-8')
    assert '第 1 到第 10 集' in waiting and '原稿只有第 1、3、6–10 集是剧本' in waiting


def test_a_whole_script_drama_keeps_the_skills_episodes_and_one_with_none_there_is_never_drawn(tmp_path):
    m = ab_setup(tmp_path)
    script_in(m, s55='全部', s66='全部')
    hand_in_candidate(tmp_path)
    assert m.main(['ab']) == 0
    rnd, _ = play_round(m, tmp_path, new_wins=True)
    assert {s[2] for s in m.scores} == {'1-10'}
    assert '原稿只有' not in ws(tmp_path, '考务', rnd['number'], '待盲评.md').read_text(encoding='utf-8')
    m = ab_setup(tmp_path / 'none')
    script_in(m, s55='80–90', s66='11–20')
    hand_in_candidate(tmp_path / 'none')
    assert m.main(['ab']) == 0
    assert ab_state(m)['rounds'] == [] and ab_state(m)['candidates'][0]['status'] == 'locked'


def test_a_candidate_is_sent_back_for_a_stale_base_a_hidden_drama_missing_evidence_or_one_already_under_test(tmp_path):
    m = ab_setup(tmp_path)
    cases = [(dict(base_sha256='0' * 64), '技能已经更新，按新版重出'),
             (dict(new='二、台词照原声，戊剧那样。'), '带了考题信息'),
             (dict(evidence=[]), '材料没开放：要写 evidence（知识库/考后/ 下面已开放的文件）'),
             (dict(evidence=['知识库/转写/复盘-1.md']), '材料没开放：evidence 要在 知识库/考后/ 下面'),
             (dict(old='、'), 'old 找不到或不唯一')]
    names = [(hand_in_candidate(tmp_path, **fields), why) for fields, why in cases]
    assert m.main(['ab']) == 0
    assert [receipt_of(tmp_path, n)['reason'] for n, _ in names] == [why for _, why in names]
    assert ab_state(m)['candidates'] == [] and ab_state(m)['rounds'] == []
    first = hand_in_candidate(tmp_path)
    second = hand_in_candidate(tmp_path, old='一、逐集写稿。', new='一、逐集写稿，一集一个子代理。')
    assert m.main(['ab']) == 0
    assert receipt_of(tmp_path, first)['status'] == 'accepted' and receipt_of(tmp_path, second)['reason'] == '已有一条在考'


def test_the_sunday_sheet_carries_the_candidate_and_passes_three_and_four_against_one_and_two_count_once(tmp_path):
    m = ab_setup(tmp_path)
    hand_in_candidate(tmp_path)
    assert m.main(['ab']) == 0
    day = datetime.date(2026, 12, 6)
    assert m.main(['slip', '--date', day.isoformat()]) == 0
    slip = json.loads(pathlib.Path(m.STATE).read_text(encoding='utf-8'))['slips'][-1]
    [cand] = ab_state(m)['candidates']
    assert slip['candidate'] == cand['id'] and slip['passes'] == '甲剧·红果-9011-考20261206'
    for n, total in ((1, 60), (2, 62), (3, 70), (4, 71)):
        score(m, f"{slip['passes']}-第{n}遍", total)
    assert m.main(['ab']) == 0 and m.main(['ab']) == 0
    [cand] = ab_state(m)['candidates']
    assert cand['wins'] == ['11'] and cand['status'] == 'drawn'
    assert [e['family'] for e in ab_events(m) if e['event'] == 'outcome'] == ['11']


def test_the_proposal_job_leaves_skill_candidates_and_files_still_being_written_for_ab(tmp_path):
    m = ab_setup(tmp_path)
    name = hand_in_candidate(tmp_path)
    ws(tmp_path, '.exam-drop', '.tmp-skill-x.json').write_text('{', encoding='utf-8')
    assert m.main(['propose']) == 0
    assert ws(tmp_path, '.exam-drop', name).exists() and ws(tmp_path, '.exam-drop', '.tmp-skill-x.json').exists()


def test_the_tool_hands_in_a_skill_candidate_against_the_published_copy(tmp_path, capsys):
    spec = importlib.util.spec_from_file_location('exam_propose_under_test', SOURCE.parent / 'exam_propose.py')
    tool = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(tool)
    inbox, done, mirror = tmp_path / 'drop', tmp_path / 'done', tmp_path / 'ab-skills'
    for d in (inbox, done, mirror):
        d.mkdir()
    inbox.chmod(0o1733)
    tool.INBOX, tool.DONE, tool.MIRROR, tool.ROOT_UID = str(inbox), str(done), str(mirror), os.getuid()
    (mirror / 'drama-transcribing.md').write_text(SKILL_TEXT, encoding='utf-8')
    (tmp_path / 'old.md').write_text('二、台词照原声。\n', encoding='utf-8')
    (tmp_path / 'new.md').write_text('二、台词照原声，一个字不改。\n', encoding='utf-8')
    args = ['skill', '--skill', 'drama-transcribing', '--old-file', str(tmp_path / 'old.md'), '--new-file', str(tmp_path / 'new.md'),
            '--why', '复盘里台词被改过三次', '--expect', '台词错少一类', '--evidence', '知识库/考后/转写/复盘-1.md', '--by', '视频转写主编']
    assert tool.main(args) == 0
    [kept] = inbox.iterdir()
    c = json.loads(kept.read_text(encoding='utf-8'))
    assert kept.name.startswith('skill-') and c['base_sha256'] == hashlib.sha256(SKILL_TEXT.encode()).hexdigest()
    assert (c['old'], c['new'], c['evidence']) == ('二、台词照原声。', '二、台词照原声，一个字不改。', ['知识库/考后/转写/复盘-1.md'])
    assert kept.name in capsys.readouterr().out
    (tmp_path / 'old.md').write_text('没有这句\n', encoding='utf-8')
    assert tool.main(args) == 2 and '出现 0 次' in capsys.readouterr().err
    assert len(list(inbox.iterdir())) == 1


def launch_world(m, tmp, run='run-A', journal=None, reads=None):
    m.LAUNCH_TOKEN = str(tmp / 'exam' / 'launch-token')
    m.muse_cloud_property = lambda name: run if name == 'InvocationID' else 'Sat 2026-12-05 14:15:17 CST'

    def read(since):
        if reads is not None:
            reads.append(since)
        return journal

    m.journal_launch_token = read
    return m


def test_the_launch_token_kept_for_this_run_is_used_without_the_journal(tmp_path):
    m = launch_world(load(tmp_path), tmp_path, run='run-A', journal=None)
    pathlib.Path(m.LAUNCH_TOKEN).write_text('run-A kept-token\n', encoding='utf-8')
    assert m.launch_token() == 'kept-token'


def test_the_journals_launch_token_is_kept_for_the_run_and_an_earlier_runs_is_not_used(tmp_path):
    reads = []
    m = launch_world(load(tmp_path), tmp_path, run='run-A', journal='from-journal', reads=reads)
    assert m.launch_token() == 'from-journal' and reads == ['2026-12-05 14:15:17']
    cache = pathlib.Path(m.LAUNCH_TOKEN)
    assert cache.read_text(encoding='utf-8') == 'run-A from-journal\n' and oct(cache.stat().st_mode & 0o777) == '0o600'
    assert [p.name for p in cache.parent.glob('launch-token*')] == ['launch-token']
    reads.clear()
    assert m.launch_token() == 'from-journal' and reads == []
    m.muse_cloud_property = lambda name: 'run-B' if name == 'InvocationID' else 'Mon 2026-12-07 20:00:00 CST'
    m.journal_launch_token = lambda since: None
    try:
        m.launch_token()
    except m.Stop as stop:
        assert '也没有留下这次启动的' in str(stop)
    else:
        raise AssertionError("run-A's token was used for run-B")


def test_the_ab_job_keeps_the_launch_token_and_a_missing_one_is_only_reported(tmp_path, capsys):
    m = launch_world(load(tmp_path), tmp_path, run='run-A', journal=None)
    kept = []
    m.keep_launch_token = lambda: kept.append(1)
    ran = []
    m.cmd_ab = lambda args: ran.append('ab')
    m.cmd_hold = lambda args: ran.append('hold')
    assert m.main(['ab']) == 0 and m.main(['hold']) == 0
    assert kept == [1] and ran == ['ab', 'hold']
    m2 = launch_world(load(tmp_path / 'other'), tmp_path / 'other', run='run-A', journal=None)
    m2.keep_launch_token()
    assert '没有留下云上 Muse 的登录令牌' in capsys.readouterr().err


def test_a_shrink_candidate_must_be_shorter_and_a_tie_counts_as_a_win_for_it_only(tmp_path):
    m = ab_setup(tmp_path)
    longer = hand_in_candidate(tmp_path, shrink=True)
    wrong_type = hand_in_candidate(tmp_path, shrink='yes')
    assert m.main(['ab']) == 0
    assert receipt_of(tmp_path, longer)['reason'] == '瘦身候选的 new 要比 old 短'
    assert receipt_of(tmp_path, wrong_type)['reason'] == 'shrink 要是 true 或 false'
    hand_in_candidate(tmp_path, old='二、台词照原声。', new='二、照原声。', shrink=True)
    assert m.main(['ab']) == 0
    [cand] = ab_state(m)['candidates']
    assert cand['shrink'] is True
    _, result = play_round(m, tmp_path, new_wins=False, tie=True)
    assert '这一部算赢（瘦身候选：不输就算赢）' in result and '赢过 1 部' in result
    _, result = play_round(m, tmp_path, new_wins=False, tie=True)
    live = json.loads(pathlib.Path(m.BOTS).read_text(encoding='utf-8'))['capabilities']['items'][0]['content']
    assert '二、照原声。' in live and '已上线' in result
    assert [e['result'] for e in ab_events(m) if e['event'] == 'outcome'] == ['win', 'win']
    assert all(e.get('shrink') for e in ab_events(m) if e['event'] == 'outcome')


def test_a_candidate_that_is_not_a_shrink_still_gets_nothing_from_a_tie_and_a_shrink_loses_when_the_new_pass_is_worse(tmp_path):
    m = ab_setup(tmp_path)
    hand_in_candidate(tmp_path)
    assert m.main(['ab']) == 0
    _, result = play_round(m, tmp_path, new_wins=False, tie=True)
    [cand] = ab_state(m)['candidates']
    assert cand['wins'] == [] and cand['ties'] == 1 and '这一部算平' in result and 'shrink' not in cand
    s = ab_setup(tmp_path / 'other')
    hand_in_candidate(tmp_path / 'other', old='二、台词照原声。', new='二、照原声。', shrink=True)
    assert s.main(['ab']) == 0
    play_round(s, tmp_path / 'other', new_wins=False)
    [shrunk] = ab_state(s)['candidates']
    assert shrunk['wins'] == [] and shrunk['losses'] == 1


def test_a_shrink_candidate_wins_the_sunday_exam_when_neither_new_pass_scores_lower(tmp_path):
    for shrink, totals, expected in ((True, (60, 62, 60, 62), ['11']), (False, (60, 62, 60, 62), []),
                                     (True, (60, 62, 61, 61), []), (True, (60, 62, 59, 70), [])):
        m = ab_setup(tmp_path / f'{shrink}-{totals}')
        home = tmp_path / f'{shrink}-{totals}'
        hand_in_candidate(home, **({'old': '二、台词照原声。', 'new': '二、照原声。', 'shrink': True} if shrink else {}))
        assert m.main(['ab']) == 0
        assert m.main(['slip', '--date', datetime.date(2026, 12, 6).isoformat()]) == 0
        slip = json.loads(pathlib.Path(m.STATE).read_text(encoding='utf-8'))['slips'][-1]
        for n, total in enumerate(totals, 1):
            score(m, f"{slip['passes']}-第{n}遍", total)
        assert m.main(['ab']) == 0 and m.main(['ab']) == 0
        assert ab_state(m)['candidates'][0]['wins'] == expected, (shrink, totals)


def test_the_tool_hands_in_a_shrink_candidate_only_when_the_new_text_is_shorter(tmp_path, capsys):
    spec = importlib.util.spec_from_file_location('exam_propose_under_test', SOURCE.parent / 'exam_propose.py')
    tool = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(tool)
    inbox, done, mirror = tmp_path / 'drop', tmp_path / 'done', tmp_path / 'ab-skills'
    for d in (inbox, done, mirror):
        d.mkdir()
    inbox.chmod(0o1733)
    tool.INBOX, tool.DONE, tool.MIRROR, tool.ROOT_UID = str(inbox), str(done), str(mirror), os.getuid()
    (mirror / 'drama-transcribing.md').write_text(SKILL_TEXT, encoding='utf-8')
    (tmp_path / 'old.md').write_text('二、台词照原声。\n', encoding='utf-8')
    (tmp_path / 'new.md').write_text('二、台词照原声，一个字不改。\n', encoding='utf-8')
    args = ['skill', '--skill', 'drama-transcribing', '--old-file', str(tmp_path / 'old.md'), '--new-file', str(tmp_path / 'new.md'),
            '--why', '整理', '--expect', '更短不更差', '--evidence', '知识库/考后/转写/复盘-1.md', '--by', '技术管理', '--shrink']
    assert tool.main(args) == 2 and '瘦身候选的 new 要比 old 短' in capsys.readouterr().err and not list(inbox.iterdir())
    (tmp_path / 'new.md').write_text('二、照原声。\n', encoding='utf-8')
    assert tool.main(args) == 0
    [kept] = inbox.iterdir()
    assert json.loads(kept.read_text(encoding='utf-8'))['shrink'] is True
