"""When the team change tool lets an apply through a release: only the latest switched release can hold it back."""
from __future__ import annotations

import importlib.util
import os
import pathlib

SOURCE = pathlib.Path(__file__).resolve().parents[1] / 'team' / 'team_sprint.py'


def load_module(ops):
    spec = importlib.util.spec_from_file_location('team_sprint_under_test', SOURCE)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    module.OPS = str(ops)
    return module


def release(ops, name, at, *marks):
    folder = ops / f'release-main-{name}'
    folder.mkdir(parents=True)
    for mark in marks:
        path = folder / mark
        path.write_text('')
        os.utime(path, (at, at))
    return folder


def test_an_old_unchecked_switch_does_not_hold_back_a_checked_latest_one(tmp_path):
    release(tmp_path, '0a0a0a0a01', 1_000, 'switched.ok')
    release(tmp_path, '0b0b0b0b02', 2_000, 'switched.ok', 'checked.ok')
    team = load_module(tmp_path)
    assert team.release_waiting() is None
    assert '0b0b0b0b02 已 check' in team.release_line()


def test_the_latest_switch_holds_back_until_it_is_checked(tmp_path):
    release(tmp_path, '0a0a0a0a01', 1_000, 'switched.ok', 'checked.ok')
    latest = release(tmp_path, '0b0b0b0b02', 2_000, 'switched.ok')
    team = load_module(tmp_path)
    assert team.release_waiting() == str(latest)
    assert '还没 check，apply 会被挡' in team.release_line()


def test_a_rolled_back_latest_switch_does_not_hold_back(tmp_path):
    release(tmp_path, '0b0b0b0b02', 2_000, 'switched.ok', 'rolled-back.ok')
    team = load_module(tmp_path)
    assert team.release_waiting() is None


def test_a_prepared_release_that_never_switched_is_not_the_latest_switch(tmp_path):
    release(tmp_path, '0b0b0b0b02', 2_000, 'switched.ok', 'checked.ok')
    (tmp_path / 'release-main-0c0c0c0c03').mkdir()
    team = load_module(tmp_path)
    assert team.latest_switch().endswith('0b0b0b0b02')
    assert team.release_waiting() is None


def test_no_switch_ever_means_nothing_waits(tmp_path):
    team = load_module(tmp_path)
    assert team.latest_switch() is None
    assert team.release_waiting() is None
    assert '没有切换过的发版' in team.release_line()


def test_a_new_bot_with_its_own_instructions_keeps_the_copied_settings_but_not_the_copied_text(tmp_path):
    team = load_module(tmp_path)
    bots = {'审稿': {'id': 'b1', 'name': '审稿', 'role': '剧本审校', 'color': 'blue', 'instructions': '你是审稿。',
                    'model': 'm/flash', 'capabilities': []}}
    payload = {'new_bots': [{'name': '阅卷', 'copy_from': '审稿', 'role': '改编考试阅卷', 'instructions': '你是阅卷。',
                             'brief': '回一句准备好了。', 'workDir': '/w/阅卷'}]}
    [step] = team.build(payload, {'capabilities': []}, {'tasks': []}, bots)
    assert step['body']['instructions'] == '你是阅卷。'
    assert (step['body']['model'], step['body']['color'], step['body']['role']) == ('m/flash', 'blue', '改编考试阅卷')


def test_a_bot_edit_can_rename_the_bot_and_restore_puts_the_old_name_back(tmp_path, capsys):
    team = load_module(tmp_path)
    bots = {'阅卷': {'id': 'b9', 'name': '阅卷', 'role': '改编考试阅卷', 'workDir': team.WORKSPACE + '/改编生产/阅卷',
                    'instructions': '你是阅卷。', 'capabilities': ['adaptation-rubric']},
            '审稿': {'id': 'b1', 'name': '审稿', 'instructions': '你是审稿。'}}
    edit = {'bot': '阅卷', 'instructions': '你是考务。', 'set': {'name': '考务', 'role': '对照考试考务', 'workDir': team.WORKSPACE + '/考务'}}
    [step] = team.build({'bot_edits': [edit]}, {'capabilities': []}, {'tasks': []}, bots)
    assert (step['id'], step['old'], step['new']) == ('b9', '你是阅卷。', '你是考务。')
    assert step['old_set'] == {'name': '阅卷', 'role': '改编考试阅卷', 'workDir': team.WORKSPACE + '/改编生产/阅卷'}
    calls = []
    team.call = lambda endpoint, body: calls.append((endpoint, body)) or {}
    team.live = lambda: ({}, {'tasks': []}, {})
    record = tmp_path / 'before.json'
    record.write_text(team.json.dumps({'at': '20261204T150000', 'steps': [step]}), encoding='utf-8')
    team.restore(str(record), True)
    assert calls == [('update-bot', {'id': 'b9', 'instructions': '你是阅卷。', 'name': '阅卷', 'role': '改编考试阅卷',
                                     'workDir': team.WORKSPACE + '/改编生产/阅卷'})]
    for bad in ({'colour': 'x'}, {'name': '审稿'}, {'workDir': '/etc'}):
        try:
            team.build({'bot_edits': [{'bot': '阅卷', 'append': 'x', 'set': bad}]}, {'capabilities': []}, {'tasks': []}, bots)
        except SystemExit as stop:
            assert 'STOP' in str(stop)
        else:
            raise AssertionError(bad)


def test_a_new_bot_can_copy_the_source_skills_except_some_and_an_unknown_skill_stops_the_plan(tmp_path):
    team = load_module(tmp_path)
    bots = {'改编1': {'id': 'b2', 'name': '改编1', 'instructions': '你是改编1。', 'capabilities': ['muse-retrope', 'remake-writing']}}
    caps = {'capabilities': [{'name': n} for n in ('muse-retrope', 'remake-writing', 'shot-script-creator-9-16')]}
    nb = {'name': '考生', 'copy_from': '改编1', 'instructions': '你是考生。', 'brief': '回一句。', 'workDir': '/w/考场',
          'copy_capabilities': True, 'drop_capabilities': ['muse-retrope'], 'capabilities': ['shot-script-creator-9-16']}
    [step] = team.build({'new_bots': [nb]}, caps, {'tasks': []}, bots)
    assert step['capabilities'] == ['remake-writing', 'shot-script-creator-9-16']
    for payload in ({'new_bots': [dict(nb, capabilities=['muse-video-production'])]},
                    {'attach': [{'bot': '改编1', 'capability': 'muse-video-production'}]}):
        try:
            team.build(payload, caps, {'tasks': []}, bots)
        except SystemExit as stop:
            assert 'no skill named muse-video-production' in str(stop)
        else:
            raise AssertionError(payload)


def test_recreating_a_room_schedule_posts_to_the_same_room_without_needing_an_owner_bot(tmp_path, capsys):
    team = load_module(tmp_path)
    old = {'id': 'task-9c0419db', 'roomId': 'room-1', 'title': '群里日报', 'status': 'active', 'kind': 'daily', 'prompt': '旧提示'}
    when = {'kind': 'daily', 'time': '18:00', 'timeZone': 'Asia/Shanghai'}
    [step] = team.build({'schedules': [{'op': 'recreate', 'title': '群里日报', 'id_tail': '9c0419db', 'prompt': '新提示', 'when': when}]},
                        {'capabilities': []}, {'tasks': [old]}, {})
    assert step['new'] == {'title': '群里日报', 'prompt': '新提示', 'when': when, 'target_bot': None, 'target_room': 'room-1'}
    team.describe([step], str(tmp_path / 'plan.json'))
    assert '群里日报 {"kind": "daily", "time": "18:00", "timeZone": "Asia/Shanghai"}，发在原来的群里，提示 3 -> 3 字' in capsys.readouterr().out


def test_restoring_a_paused_schedule_sets_it_active_again(tmp_path, capsys):
    team = load_module(tmp_path)
    old = {'id': 'task-5d23ede8', 'sessionId': 's1', 'title': '改编考试派单 · 周日', 'status': 'active', 'updatedAt': 1}
    calls = []
    team.call = lambda endpoint, body: calls.append((endpoint, body)) or {}
    team.live = lambda: ({}, {'tasks': [dict(old, status='paused', updatedAt=2)]}, {})
    record = tmp_path / 'before.json'
    record.write_text(team.json.dumps({'at': '20261204T150000', 'steps': [{'op': 'schedule-pause', 'old': old}]}), encoding='utf-8')
    team.restore(str(record), True)
    assert calls == [('schedule-set-active', {'sessionId': 's1', 'id': 'task-5d23ede8', 'active': True, 'updatedAt': 2})]


def test_a_git_commit_writes_and_removes_only_its_paths_under_the_author_and_restore_reverts_it(tmp_path, capsys):
    import pwd
    import subprocess
    team = load_module(tmp_path)
    team.WORKSPACE = str(tmp_path)
    repo = tmp_path / '知识库'
    (repo / '待合并').mkdir(parents=True)
    (repo / '待合并' / 'README.md').write_text('草稿\n', encoding='utf-8')
    (repo / 'README.md').write_text('旧\n', encoding='utf-8')
    (repo / '别人的.md').write_text('没提交\n', encoding='utf-8')
    git = lambda *a: subprocess.run(['git', '-C', str(repo), *a], check=True, capture_output=True, text=True).stdout
    git('init', '-q')
    git('config', 'user.name', '云上 Muse')
    git('config', 'user.email', 'muse@local')
    git('config', 'core.quotepath', 'off')
    (repo / '.gitignore').write_text('待合并/\n', encoding='utf-8')
    git('add', 'README.md', '.gitignore')
    git('commit', '-q', '-m', '起头')
    payload = {'git_commits': [{'repo': str(repo), 'author': '技术管理 <muse@local>', 'message': '建文件夹',
                                'write': [{'path': 'README.md', 'content': '新\n'}, {'path': '公司/目标.md', 'content': '# 目标\n'}],
                                'remove': ['待合并', '.gitignore']}]}
    [step] = team.build(payload, {'capabilities': []}, {'tasks': []}, {})
    assert [w['old'] for w in step['write']] == ['旧\n', None]
    step['commit'] = team.git_commit(step, pwd.getpwuid(os.getuid()), str(tmp_path / 'aside'))
    assert git('log', '-1', '--format=%an|%s') == '技术管理|建文件夹\n'
    assert sorted(git('show', '--name-only', '--format=', 'HEAD').split()) == ['.gitignore', 'README.md', '公司/目标.md']
    assert not (repo / '待合并').exists() and (tmp_path / 'aside' / '待合并' / 'README.md').read_text(encoding='utf-8') == '草稿\n'
    assert '别人的.md' in git('status', '--short')
    record = tmp_path / 'before.json'
    record.write_text(team.json.dumps({'at': '20261204T170000', 'steps': [step]}), encoding='utf-8')
    team.live = lambda: ({}, {'tasks': []}, {})
    team.restore(str(record), True)
    assert (repo / 'README.md').read_text(encoding='utf-8') == '旧\n' and (repo / '待合并' / 'README.md').exists()
    assert (repo / '.gitignore').read_text(encoding='utf-8') == '待合并/\n'
    assert not (repo / '公司' / '目标.md').exists()
    for bad in ('../x', '.git/config', '/etc/passwd'):
        try:
            team.build({'git_commits': [dict(payload['git_commits'][0], write=[{'path': bad, 'content': 'x'}], remove=[])]},
                       {'capabilities': []}, {'tasks': []}, {})
        except SystemExit as stop:
            assert 'STOP' in str(stop)
        else:
            raise AssertionError(bad)


def test_prepend_and_append_add_paragraphs_around_the_edited_text(tmp_path):
    team = load_module(tmp_path)
    bots = {'转写9': {'id': 'b3', 'name': '转写9', 'instructions': '\n你是转写9。\n第二行。\n'}}
    edit = {'bot': '转写9', 'prepend': '**红线**\n- 不重启。\n', 'replace': [['第二行。', '第二行改了。']], 'append': '尾段'}
    [step] = team.build({'bot_edits': [edit]}, {'capabilities': []}, {'tasks': []}, bots)
    assert step['new'] == '**红线**\n- 不重启。\n\n你是转写9。\n第二行改了。\n\n尾段'
    assert step['old'] == '\n你是转写9。\n第二行。\n'


def test_a_file_entry_can_edit_and_append_to_the_live_text_and_keeps_its_mode(tmp_path):
    team = load_module(tmp_path)
    team.WORKSPACE = str(tmp_path)
    spec = tmp_path / '规范.md'
    spec.write_text('# 规范\n\n表：\n| a | 1 |\n', encoding='utf-8')
    spec.chmod(0o600)
    entry = {'path': str(spec), 'edit': [['| a | 1 |\n', '| a | 1 |\n| b | 2 |\n']], 'append': '**新条**：只认 episode_check。\n'}
    [step] = team.build({'files': [entry]}, {'capabilities': []}, {'tasks': []}, {})
    assert step['content'] == '# 规范\n\n表：\n| a | 1 |\n| b | 2 |\n\n**新条**：只认 episode_check。\n'
    assert step['old'] == '# 规范\n\n表：\n| a | 1 |\n'
    assert step['mode'] == '0600'


def test_an_edit_whose_text_is_not_there_once_or_whose_file_is_missing_stops_the_plan(tmp_path):
    team = load_module(tmp_path)
    team.WORKSPACE = str(tmp_path)
    spec = tmp_path / '规范.md'
    spec.write_text('甲\n甲\n', encoding='utf-8')
    for entry in ({'path': str(spec), 'edit': [['甲\n', '乙\n']]}, {'path': str(spec), 'edit': [['丙', '丁']]}, {'path': str(tmp_path / '没有.md'), 'append': 'x'}):
        try:
            team.build({'files': [entry]}, {'capabilities': []}, {'tasks': []}, {})
        except SystemExit as stop:
            assert 'STOP' in str(stop)
        else:
            raise AssertionError(entry)


def test_a_finished_step_is_named_whatever_it_changed(tmp_path):
    team = load_module(tmp_path)
    assert team.step_label({'op': 'write-file', 'path': '/w/a.py', 'content': 'x', 'old': '旧文件的全文'}) == '/w/a.py'
    assert team.step_label({'op': 'write-file', 'path': '/w/b.py', 'content': 'x', 'old': None}) == '/w/b.py'
    assert team.step_label({'op': 'capability-save', 'name': 'frame-truth-check', 'body': {'name': 'frame-truth-check'}}) == 'frame-truth-check'
    assert team.step_label({'op': 'schedule-recreate', 'old': {'title': '晨报'}, 'new': {'title': '晨报'}}) == '晨报'
    assert team.step_label({'op': 'update-bot', 'bot': '转写9'}) == '转写9'


def _schedules(monitor_after=None):
    """A live() stand-in: the new task is marked from the `monitor_after`-th read on (None: never)."""
    reads = {'n': 0}
    bots = {'巡查专家': {'id': 'bot-1', 'name': '巡查专家', 'sessionId': 'session-bot-1'}}

    def live_fn():
        reads['n'] += 1
        marked = monitor_after is not None and reads['n'] >= monitor_after
        task = {'id': 'schedule-aaaa-bbbbccccdddd', 'title': '每小时巡逻', 'status': 'active', 'botId': 'bot-1', 'sessionId': 'session-bot-1',
                'createdAt': '2026-12-07T03:20:18.000Z', **({'monitor': True} if marked else {})}
        old = {'id': 'schedule-old-11112222', 'title': '每小时巡逻', 'status': 'ended', 'botId': 'bot-1', 'sessionId': 'session-bot-1',
               'createdAt': '2026-12-07T01:49:36.000Z', 'monitor': True}
        return {}, {'tasks': [old, task]}, bots
    return live_fn


def test_a_recreated_task_that_was_marked_is_marked_again_by_its_bot_and_read_back(tmp_path):
    team = load_module(tmp_path)
    sent = []
    result = team.remark_monitor(['每小时巡逻'], '2026-12-07T03:19:00', live_fn=_schedules(monitor_after=3),
                                 send=lambda endpoint, body: sent.append((endpoint, body)), sleep=lambda s: None)
    assert result == {'每小时巡逻': True}
    assert len(sent) == 1 and sent[0][0] == 'send' and sent[0][1]['sessionId'] == 'session-bot-1'
    assert 'schedule_monitor' in sent[0][1]['text'] and '「每小时巡逻」' in sent[0][1]['text'] and 'bbbbccccdddd'[-8:] in sent[0][1]['text']


def test_a_mark_that_does_not_come_back_in_time_is_reported_not_hidden(tmp_path, capsys):
    team = load_module(tmp_path)
    slept = []
    result = team.remark_monitor(['每小时巡逻'], '2026-12-07T03:19:00', live_fn=_schedules(), send=lambda *a: None, wait=20, poll=10,
                                 sleep=slept.append)
    assert result == {'每小时巡逻': False} and slept == [10, 10]
    assert '20 秒内没标上' in capsys.readouterr().out


def test_only_a_task_made_since_the_apply_is_asked_and_an_already_marked_one_is_left_alone(tmp_path, capsys):
    team = load_module(tmp_path)
    sent = []
    result = team.remark_monitor(['每小时巡逻'], '2026-12-07T03:30:00', live_fn=_schedules(monitor_after=1),
                                 send=lambda *a: sent.append(a), sleep=lambda s: None)
    assert result == {'每小时巡逻': False} and not sent
    assert '找不到这次新建的任务' in capsys.readouterr().out
    result = team.remark_monitor(['每小时巡逻'], '2026-12-07T03:19:00', live_fn=_schedules(monitor_after=1),
                                 send=lambda *a: sent.append(a), sleep=lambda s: None)
    assert result == {'每小时巡逻': True} and not sent


def test_marks_to_restore_are_the_recreated_tasks_that_were_marked_or_are_listed(tmp_path):
    team = load_module(tmp_path)
    steps = [
        {'op': 'schedule-recreate', 'old': {'title': 'A', 'monitor': True}, 'new': {'title': 'A'}},
        {'op': 'schedule-recreate', 'old': {'title': 'B'}, 'new': {'title': 'B'}},
        {'op': 'schedule-create', 'new': {'title': 'C'}},
        {'op': 'schedule-create', 'new': {'title': 'D'}},
        {'op': 'update-bot', 'bot': 'E'},
    ]
    assert team.marks_to_restore(steps, {'monitor': ['C']}) == ['A', 'C']
    assert team.marks_to_restore(steps, {}) == ['A']


def test_the_plan_says_which_recreated_tasks_lose_their_mark_and_who_is_asked(tmp_path):
    team = load_module(tmp_path)
    bots = {'巡查专家': {'id': 'bot-1', 'name': '巡查专家', 'sessionId': 'session-bot-1'}}
    steps = [{'op': 'schedule-recreate', 'old': {'title': '每小时巡逻', 'monitor': True, 'botId': 'bot-1', 'sessionId': 'session-bot-1'},
              'new': {'title': '每小时巡逻'}},
             {'op': 'schedule-recreate', 'old': {'title': '别的', 'botId': 'bot-1'}, 'new': {'title': '别的'}}]
    lines = team.monitor_plan_lines(steps, bots)
    assert len(lines) == 1 and '每小时巡逻' in lines[0] and '巡查专家' in lines[0] and '标记会丢' in lines[0]


def token_world(team, tmp_path, run='run-A', journal=None, journal_reads=None):
    """Point the launch token lookup at a temporary cache and fake systemd and journal answers."""
    team.TOKEN_CACHE = str(tmp_path / 'exam' / 'launch-token')
    team.muse_cloud_property = lambda name: run if name == 'InvocationID' else 'Sat 2026-12-05 14:15:17 CST'

    def read(since):
        if journal_reads is not None:
            journal_reads.append(since)
        return journal

    team.journal_launch_token = read
    return team


def test_a_token_kept_for_this_run_is_used_without_reading_the_journal(tmp_path):
    team = token_world(load_module(tmp_path), tmp_path, run='run-A', journal=None)
    cache = pathlib.Path(team.TOKEN_CACHE)
    cache.parent.mkdir()
    cache.write_text('run-A kept-token\n', encoding='utf-8')
    assert team.token() == 'kept-token'


def test_the_journals_token_is_kept_for_the_run_in_a_root_only_file(tmp_path):
    reads = []
    team = token_world(load_module(tmp_path), tmp_path, run='run-A', journal='from-journal', journal_reads=reads)
    assert team.token() == 'from-journal' and reads == ['2026-12-05 14:15:17']
    cache = pathlib.Path(team.TOKEN_CACHE)
    assert cache.read_text(encoding='utf-8') == 'run-A from-journal\n'
    assert oct(cache.stat().st_mode & 0o777) == '0o600' and oct(cache.parent.stat().st_mode & 0o777) == '0o700'
    assert [p.name for p in cache.parent.iterdir()] == ['launch-token']
    reads.clear()
    assert team.token() == 'from-journal' and reads == []


def test_a_token_kept_for_an_earlier_run_is_never_used(tmp_path):
    team = token_world(load_module(tmp_path), tmp_path, run='run-B', journal=None)
    cache = pathlib.Path(team.TOKEN_CACHE)
    cache.parent.mkdir()
    cache.write_text('run-A old-token\n', encoding='utf-8')
    try:
        team.token()
    except SystemExit as stop:
        assert 'none kept for this run' in str(stop)
    else:
        raise AssertionError('an earlier run\'s token was used')
    team.journal_launch_token = lambda since: 'new-token'
    assert team.token() == 'new-token' and cache.read_text(encoding='utf-8') == 'run-B new-token\n'


def test_a_cache_that_cannot_be_written_does_not_stop_the_call(tmp_path):
    team = token_world(load_module(tmp_path), tmp_path, run='run-A', journal='from-journal')
    blocker = tmp_path / 'exam'
    blocker.write_text('a file where the folder should be', encoding='utf-8')
    assert team.token() == 'from-journal'
    assert blocker.read_text(encoding='utf-8') == 'a file where the folder should be'
