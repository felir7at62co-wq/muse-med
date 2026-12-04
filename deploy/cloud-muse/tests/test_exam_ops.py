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


def hooks(m, grading_exit=0):
    marker = pathlib.Path(m.HOME) / 'hooks.txt'
    pathlib.Path(m.OPS_CONFIG).write_text(json.dumps({
        'consoleAdd': [sys.executable, '-I', '-c', ADD, m.CONSOLE_DB],
        'consoleOpen': [sys.executable, '-I', '-c', OPEN, m.CONSOLE_DB, str(marker), '{id}:{number}'],
        'gradingOpen': [sys.executable, '-I', '-c', GRADE, str(marker), '{id}:{number}', str(grading_exit)]}), encoding='utf-8')
    return marker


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
    (answers / '预测.json').write_text('{"甲剧": 0.7}', encoding='utf-8')
    (tmp_path / 'secret.txt').write_text('root only', encoding='utf-8')
    (answers / 'link.txt').symlink_to(tmp_path / 'secret.txt')
    assert m.main(['seal']) == 0 and not pathlib.Path(m.SEALED, number).exists()
    state = json.loads(pathlib.Path(m.STATE).read_text(encoding='utf-8'))
    state['proposals'][0]['deadline'] = '2020-01-01T00:00+08:00'
    pathlib.Path(m.STATE).write_text(json.dumps(state), encoding='utf-8')
    assert m.main(['seal']) == 0
    manifest = json.loads(pathlib.Path(m.SEALED, number, 'manifest.json').read_text(encoding='utf-8'))
    digest = hashlib.sha256('{"甲剧": 0.7}'.encode('utf-8')).hexdigest()
    assert manifest['files'] == {'预测.json': digest}
    assert digest in ws(tmp_path, '考场', number, '已封存.md').read_text(encoding='utf-8')
    (answers / '预测.json').write_text('{"甲剧": 0.9}', encoding='utf-8')
    m.main(['seal'])
    assert json.loads(pathlib.Path(m.SEALED, number, 'manifest.json').read_text(encoding='utf-8'))['files'] == {'预测.json': digest}


def test_the_spend_snapshot_keeps_one_copy_a_day_and_the_day_each_drama_first_appeared(tmp_path):
    m = load(tmp_path)
    db = sqlite3.connect(m.EXPORT_DB)
    db.execute('CREATE TABLE drama_spend(drama_title TEXT PRIMARY KEY, online_title TEXT, spend_fen INTEGER, spend_through TEXT, fetched_at INTEGER)')
    db.execute("INSERT INTO drama_spend VALUES ('甲剧', '甲', 100, '2026-12-03', 1)")
    db.commit()
    m.today = lambda: datetime.date(2026, 12, 4)
    assert m.main(['snapshot']) == 0
    db.execute("INSERT INTO drama_spend VALUES ('乙剧', '乙', 50, '2026-12-04', 2)")
    db.commit()
    m.today = lambda: datetime.date(2026, 12, 5)
    assert m.main(['snapshot']) == 0 and m.main(['snapshot']) == 0
    first = json.loads(pathlib.Path(m.SPEND, 'first-seen.json').read_text(encoding='utf-8'))
    assert first == {'甲剧': '早于 2026-12-04', '乙剧': '2026-12-05'}
    day = json.loads(pathlib.Path(m.SPEND, '2026-12-05.json').read_text(encoding='utf-8'))
    assert day['spend_through'] == '2026-12-04' and [r[0] for r in day['rows']] == ['乙剧', '甲剧']


def open_setup(m, tmp, scored, start='2026-11-20', audit_void=()):
    console(m, exams=['11'])
    pathlib.Path(m.STATE).write_text(json.dumps({'slips': [{'date': start, 'shell': '11'}]}), encoding='utf-8')
    rows = [{'shell': '11', 'folder': f"甲剧·红果-9011-考{start.replace('-', '')}-第{n}遍", 'source': 'production',
             'status': 'scored', 'total': 0.8 + n / 100} for n in range(1, scored + 1)]
    pathlib.Path(m.SCORE_LOG).write_text(''.join(json.dumps(r) + '\n' for r in rows), encoding='utf-8')
    real = subprocess.run
    calls = []

    def run(argv, **kw):
        calls.append(argv)
        if argv[0] == 'timeout':
            return types.SimpleNamespace(returncode=0, stdout='没有命中。\n', stderr='')
        if argv[0] == m.NODE:
            bots = [{'bot': '转写5', 'verdict': 'certain', 'void': list(audit_void)}] if audit_void else []
            return types.SimpleNamespace(returncode=0, stdout=json.dumps({'bots': bots}), stderr='')
        return real(argv, **kw)
    m.subprocess = types.SimpleNamespace(run=run)
    return calls


def test_a_transcription_exam_opens_when_its_passes_are_scored_and_the_console_step_runs_before_grading(tmp_path):
    m = load(tmp_path)
    marker = hooks(m)
    m.today = lambda: datetime.date(2026, 11, 22)
    calls = open_setup(m, tmp_path, scored=4)
    assert m.main(['open']) == 0
    assert marker.read_text(encoding='utf-8').splitlines() == ['console 1:转写-2026-11-20', 'grading 1:转写-2026-11-20']
    line = ws(tmp_path, '考场', '已开放.md').read_text(encoding='utf-8')
    assert '已开放：甲剧（题号 转写-2026-11-20），考了 4 遍，第1遍 0.81' in line and '作废' not in line
    audit = next(c for c in calls if c[0] == m.NODE)
    assert audit[audit.index('--entry') + 1] == '1' and audit[audit.index('--from') + 1] == '2025-12-04 08:00'
    assert m.main(['open']) == 0 and len(marker.read_text(encoding='utf-8').splitlines()) == 2


def test_an_exam_waits_for_its_passes_or_seven_days_and_a_cheat_voids_it(tmp_path):
    m = load(tmp_path)
    marker = hooks(m)
    m.today = lambda: datetime.date(2026, 11, 22)
    open_setup(m, tmp_path, scored=1)
    assert m.main(['open']) == 0 and not marker.exists()
    m.today = lambda: datetime.date(2026, 11, 27)
    open_setup(m, tmp_path, scored=1, audit_void=[1])
    assert m.main(['open']) == 0
    assert '考了 1 遍，第1遍 0.81；这场作废（作弊：转写5）' in ws(tmp_path, '考场', '已开放.md').read_text(encoding='utf-8')


def test_a_failed_grading_step_stops_and_the_next_run_does_only_that_step(tmp_path, capsys):
    m = load(tmp_path)
    marker = hooks(m, grading_exit=1)
    m.today = lambda: datetime.date(2026, 11, 22)
    open_setup(m, tmp_path, scored=4)
    assert m.main(['open']) == 1 and '下次只重跑这一步' in capsys.readouterr().err
    hooks(m)
    assert m.main(['open']) == 0
    assert marker.read_text(encoding='utf-8').splitlines() == ['console 1:转写-2026-11-20', 'grading 1:转写-2026-11-20',
                                                               'grading 1:转写-2026-11-20']
    assert not ws(tmp_path, '考场', '已开放.md').read_text(encoding='utf-8').count('\n') > 1


def test_open_refuses_to_run_until_both_commands_are_configured(tmp_path, capsys):
    m = load(tmp_path)
    assert m.main(['open']) == 1 and 'consoleOpen、gradingOpen' in capsys.readouterr().err
