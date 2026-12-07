"""The weekly rule check reads Bot settings and skills and only reports: each detector on small made-up texts."""
from __future__ import annotations

import importlib.util
import json
import pathlib

SOURCE = pathlib.Path(__file__).resolve().parents[1] / 'team' / 'rule_audit.py'


def load():
    spec = importlib.util.spec_from_file_location('rule_audit_under_test', SOURCE)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


RULE = '**花钱：最严格。** 凡是会扣钱的（出图、出视频、转写、转高清）先报价，写清多少钱、扣谁，等这一轮里的人明说「做」再做，不替人决定，也不替别的 Bot 决定。'


def settings(**by_name):
    return [('设定', name, text) for name, text in by_name.items()]


def test_a_paragraph_copied_into_three_settings_is_counted_once_with_its_extra_copies():
    audit = load()
    docs = settings(a=RULE, b='身份：甲。\n\n' + RULE, c=RULE + '\n\n别的。', d='只有一句短话')
    rows = audit.repeated_paragraphs(docs)
    assert len(rows) == 1 and rows[0][0] == 3 and rows[0][3] == ['a', 'b', 'c']
    assert any('多出' in line and '字' in line for line in audit.report(docs, {}, '')[:3])


def test_a_copy_that_a_few_settings_no_longer_match_is_listed_as_drift():
    audit = load()
    docs = settings(**{f'bot{i}': RULE for i in range(6)}, odd=RULE.replace('不替人决定', '可以先做'))
    drift = audit.drifted_paragraphs(docs)
    assert len(drift) == 1 and '花钱：最严格' in drift[0][0]
    assert drift[0][1][0][0] == 6 and drift[0][1][-1] == (1, ['odd'])
    assert audit.drifted_paragraphs(settings(**{f'bot{i}': RULE for i in range(6)})) == []
    assert audit.drifted_paragraphs(settings(a=RULE, b=RULE + '！', c=RULE + '？')) == []  # no wording is the majority


def test_one_rule_written_two_ways_is_found_across_settings_and_skills():
    audit = load()
    docs = [('设定', '转写8', '字数口径：下限＝片长秒数×7，上限 1000，不为凑下限加字、不写空行；台词不足片长×3 按 7.1 登记豁免。'),
            ('技能', 'drama-transcribing', '字数口径：下限＝片长秒数×7（封顶 800），上限 1000，不为凑下限加字、不写空行；台词不足片长×3 按 7.1 登记豁免。'),
            ('设定', '别的', '完全不相干的一句话，写在这里不该被算进去，因为开头不同。')]
    rows = audit.similar_sentences(docs)
    assert len(rows) == 1 and rows[0][1] == 2 and rows[0][2] == ['技能:drama-transcribing', '设定:转写8'] and rows[0][0].startswith('字数口径')


def test_a_path_that_is_gone_is_listed_and_one_made_on_demand_is_not(tmp_path):
    audit = load()
    (tmp_path / '转写生产' / '在做的剧').mkdir(parents=True)
    docs = settings(a='做完放进 转写生产/在做的剧/ 里；旧的在 转写生产/已经没有的剧/ 里；写进 转写监督/考后待写.md，再看 知识库/考务/技能对照/ 页。')
    assert audit.missing_paths(docs, root=str(tmp_path)) == {'转写生产/已经没有的剧/': ['设定:a']}


def test_model_names_and_money_written_into_a_setting_are_listed():
    audit = load()
    docs = settings(审稿='你和写手用同一个模型（deepseek-v4.1-flash），每集约 3 元，上限 ¥20。') + [('技能', 's', 'SD2.0 为 4–15 秒')]
    facts = audit.model_facts(docs)
    assert set(facts) == {'deepseek-v4.1-flash', '3 元', '¥20', 'SD2.0'} and facts['SD2.0'] == ['技能:s']


def test_a_sentence_that_only_voids_an_old_rule_is_listed():
    audit = load()
    docs = settings(a='旧笔记里的「全停等 08:00」都作废。\n正常的一句规矩，要照做并且写得足够长一些。')
    assert audit.voided_notes(docs) == [('设定:a', '旧笔记里的「全停等 08:00」都作废')]


def test_a_sentence_the_oldest_version_had_is_lost_unless_the_change_log_says_where_it_went():
    audit = load()
    old = '这一句在现在的设定里还在，所以不算丢，写得长一点。\n这一句被删掉了，也没有写它搬去了哪里，所以要列出来。\n这一句搬到了技能里，变更记录里有写，所以不列。'
    now = '这一句在现在的设定里还在，所以不算丢，写得长一点。'
    lost = audit.lost_sentences({'转写1': old}, {'转写1': now}, change_log='6 月 搬到了技能：这一句搬到了技能里，变更记录里有写，所以不列')
    assert lost == {'转写1': ['这一句被删掉了，也没有写它搬去了哪里，所以要列出来']}
    assert audit.lost_sentences({'转写1': old}, {'转写1': old}, '') == {}


def test_the_oldest_saved_text_of_each_setting_comes_from_the_earliest_before_file(tmp_path):
    audit = load()
    for stamp, text in (('20261204T010101', '最早的设定'), ('20261205T010101', '后来的设定')):
        folder = tmp_path / f'batch-{stamp}'
        folder.mkdir()
        (folder / f'before-{stamp}.json').write_text(json.dumps({'steps': [{'op': 'update-bot', 'bot': '转写1', 'old': text}]}), encoding='utf-8')
    (tmp_path / 'broken').mkdir()
    (tmp_path / 'broken' / 'before-20261204T000000.json').write_text('not json', encoding='utf-8')
    assert audit.oldest_settings(str(tmp_path)) == {'转写1': '最早的设定'}


def test_the_report_reads_the_state_and_changes_nothing(tmp_path):
    audit = load()
    state = {'bots': {'1': {'name': '甲', 'instructions': RULE}, '2': {'name': '乙', 'instructions': RULE}, '3': {'name': '丙', 'instructions': RULE}},
             'capabilities': {'items': {'x': {'kind': 'skill', 'name': 'x', 'content': '一条技能的内容。'}, 'y': {'kind': 'mcp', 'name': 'y'}}}}
    docs = audit.load_docs(state)
    assert [d[:2] for d in docs] == [('设定', '甲'), ('设定', '乙'), ('设定', '丙'), ('技能', 'x')]
    before = sorted(p.name for p in tmp_path.iterdir())
    lines = audit.report(docs, {}, '', root=str(tmp_path))
    assert lines[0].startswith('== 总览：3 只 Bot 设定') and sorted(p.name for p in tmp_path.iterdir()) == before
