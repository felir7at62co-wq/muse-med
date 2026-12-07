"""Knowledge-base exam guard hooks: the shared 考题 fingerprint cases, and what a real commit may add."""
from __future__ import annotations

import importlib.util
import json
import os
import pathlib
import subprocess
import sys

ROOT = pathlib.Path(__file__).resolve().parents[3]
SCRIPT = pathlib.Path(__file__).resolve().parents[1] / 'kb-guard' / 'kb_guard.py'
FIXTURE = json.loads((ROOT / 'services' / 'muse-console' / 'fixtures' / 'exam-guard.json').read_text(encoding='utf-8'))
NAME = '星河尽头的约定'


def load():
    spec = importlib.util.spec_from_file_location('kb_guard_under_test', SCRIPT)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def test_fixture_cases():
    guard = load().Guard(FIXTURE['document'])
    for case in FIXTURE['cases']:
        hits = guard.check(case['text'])
        assert sorted(kind for _, kind, _ in hits) == sorted(case['hits']), case['about']
        assert all(entry == FIXTURE['entry'] for entry, _, _ in hits), case['about']


def test_folds_as_the_console_folds():
    kb = load()
    assert kb.fold('Ａ﻿b\x1c\x85 c，。《》＋') == 'abc'
    assert kb.Guard(FIXTURE['document']).check(FIXTURE['cases'][0]['text']) == [(FIXTURE['entry'], 'text', 7)]


def test_refuses_a_document_it_does_not_know():
    kb = load()
    for document in [{'version': 2, 'entries': []}, {**FIXTURE['document'], 'salt': '!'}, {**FIXTURE['document'], 'gram': 0},
                     {**FIXTURE['document'], 'entries': [{'id': 1}]}]:
        try:
            kb.Guard(document)
        except ValueError:
            continue
        raise AssertionError(document)


def repo(tmp_path, fingerprints):
    """A knowledge base whose hooks run kb_guard.py as install.sh writes them, and a logger that records into a file."""
    kb, hooks, bin_ = tmp_path / '知识库', tmp_path / 'hooks', tmp_path / 'bin'
    for d in (kb, hooks, bin_):
        d.mkdir()
    (hooks / 'pre-commit').write_text('#!/bin/sh\nexec "%s" "%s" pre-commit --fingerprints "%s"\n' % (sys.executable, SCRIPT, fingerprints))
    (hooks / 'commit-msg').write_text('#!/bin/sh\nexec "%s" "%s" commit-msg "$1" --fingerprints "%s"\n' % (sys.executable, SCRIPT, fingerprints))
    (bin_ / 'logger').write_text('#!/bin/sh\nprintf "%%s\\n" "$*" >> "%s"\n' % (tmp_path / 'syslog'))
    for f in [hooks / 'pre-commit', hooks / 'commit-msg', bin_ / 'logger']:
        f.chmod(0o755)
    env = dict(os.environ, PATH='%s:%s' % (bin_, os.environ.get('PATH', '/usr/bin:/bin')), GIT_CONFIG_NOSYSTEM='1',
               GIT_CONFIG_GLOBAL=os.devnull, GIT_AUTHOR_NAME='转写1', GIT_AUTHOR_EMAIL='bot@muse.invalid',
               GIT_COMMITTER_NAME='转写1', GIT_COMMITTER_EMAIL='bot@muse.invalid')

    def git(*args):
        return subprocess.run(['git', '-C', str(kb), *args], capture_output=True, text=True, env=env)
    assert git('init', '-q').returncode == 0
    assert git('config', 'core.hooksPath', str(hooks)).returncode == 0

    def commit(path, text, message='笔记'):
        (kb / path).parent.mkdir(parents=True, exist_ok=True)
        (kb / path).write_text(text, encoding='utf-8')
        git('add', '--', path)
        done = git('commit', '-q', '-m', message)
        if done.returncode != 0:
            git('reset', '-q', '--', path)  # a refused page stays in the work tree, out of the next commit
        return done
    return kb, git, commit, tmp_path / 'syslog'


def test_a_commit_that_adds_a_held_name_or_passage_is_refused_with_one_sentence(tmp_path):
    fingerprints = tmp_path / 'fingerprints.json'
    fingerprints.write_text(json.dumps(FIXTURE['document']), encoding='utf-8')
    kb, git, commit, syslog = repo(tmp_path, fingerprints)
    refused = commit('剧目/a.md', '# 笔记\n这部《%s》节奏很快\n' % NAME)
    assert refused.returncode != 0
    assert refused.stderr.strip() == load().REFUSAL
    assert NAME not in refused.stderr + refused.stdout
    record = json.loads(syslog.read_text(encoding='utf-8').strip().split(' -- ', 1)[1])
    assert record == {'hook': 'pre-commit', 'path': '剧目/a.md', 'hits': [{'entry': FIXTURE['entry'], 'kind': 'name', 'size': 7}]}
    assert git('rev-parse', '-q', '--verify', 'HEAD').returncode != 0, 'nothing was committed'
    assert commit('转写/b.md', FIXTURE['cases'][0]['text'] + '\n').returncode != 0
    assert commit('转写/c.md', '今天复盘了节奏。\n').returncode == 0
    assert commit('转写/d.md', '下一部剧开头要更快。\n', message='写到 %s' % NAME).returncode != 0, 'the message is checked too'


def test_lines_already_committed_do_not_hold_a_later_commit(tmp_path):
    fingerprints = tmp_path / 'fingerprints.json'
    kb, git, commit, _ = repo(tmp_path, fingerprints)
    assert commit('old.md', '%s 是以前写的\n节奏一般\n' % NAME).returncode == 0, 'no fingerprint file: let through'
    fingerprints.write_text(json.dumps(FIXTURE['document']), encoding='utf-8')
    assert commit('old.md', '%s 是以前写的\n节奏很快\n' % NAME).returncode == 0
    assert commit('old.md', '%s 是以前写的\n又是%s\n' % (NAME, NAME)).returncode != 0
    git('checkout', '-q', '--', 'old.md')
    assert git('mv', 'old.md', 'moved.md').returncode == 0
    assert git('commit', '-q', '-m', '挪一下').returncode == 0, 'a move adds no line'


def test_a_partial_commit_checks_only_what_it_commits(tmp_path):
    fingerprints = tmp_path / 'fingerprints.json'
    fingerprints.write_text(json.dumps(FIXTURE['document']), encoding='utf-8')
    kb, git, commit, _ = repo(tmp_path, fingerprints)
    (kb / 'held.md').write_text(NAME, encoding='utf-8')
    (kb / 'fine.md').write_text('今天复盘了节奏。', encoding='utf-8')
    git('add', '--', 'held.md', 'fine.md')
    assert git('commit', '-q', '-m', '只交一页', '--', 'fine.md').returncode == 0
    assert git('commit', '-q', '-m', '另一页').returncode != 0
