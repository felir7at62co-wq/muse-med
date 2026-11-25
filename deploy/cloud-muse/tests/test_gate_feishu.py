"""The post-release Feishu check: the same bindings as always, or, when the owner accepted it, only additions."""
from __future__ import annotations

import hashlib
import importlib.util
import json
import pathlib

import pytest

SOURCE = pathlib.Path(__file__).resolve().parents[1] / 'server' / 'gate.py'


@pytest.fixture(scope='module')
def gate():
    spec = importlib.util.spec_from_file_location('gate_under_test', SOURCE)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def state(chats: dict, bots: dict | None = None) -> dict:
    return {
        'bots': bots if bots is not None else {'main': {'sessionId': 'main'}, 'g1': {'sessionId': 'g1'}},
        'rooms': {},
        'im': {'connections': {'c1': {'platform': 'feishu', 'enabled': True, 'botId': 'main', 'chats': chats}}},
    }


BASE = {
    'dm': {'kind': 'direct'},
    'oc_a': {'kind': 'group', 'target': {'botId': 'g1'}},
}
VIEW = {'imStatus': {'c1': {'state': 'ready'}}}
ROWS = [{'sessionId': 'main'}, {'sessionId': 'g1'}, {'sessionId': 'g2'}]


def test_the_hash_is_what_it_was_before_the_refactor(gate):
    entries = [['c1', 'main', sorted([['dm', 'direct', 'main', None, 'main'], ['oc_a', 'group', 'g1', None, 'g1']])]]
    expected = '1 1 ' + hashlib.sha256(json.dumps(sorted(entries), ensure_ascii=False, separators=(',', ':')).encode()).hexdigest()
    assert gate.feishu_hash(ROWS, VIEW, state(BASE)) == expected


def test_the_bindings_are_one_row_per_chat_and_one_per_connection_for_its_default_bot(gate):
    assert gate.feishu_bindings(ROWS, VIEW, state(BASE)) == sorted([
        ['c1', '(connection)', None, 'main', None, None],
        ['c1', 'dm', 'direct', 'main', None, 'main'], ['c1', 'oc_a', 'group', 'g1', None, 'g1']], key=lambda row: json.dumps(row))


def test_a_saved_state_gives_the_same_table_without_a_running_service(gate):
    assert gate.feishu_bindings(None, None, state(BASE)) == gate.feishu_bindings(ROWS, VIEW, state(BASE))


def test_an_unready_transport_or_a_missing_target_still_stops_the_live_check(gate):
    with pytest.raises(Exception, match='not ready'):
        gate.feishu_bindings(ROWS, {'imStatus': {'c1': {'state': 'connecting'}}}, state(BASE))
    with pytest.raises(Exception, match='missing'):
        gate.feishu_bindings([{'sessionId': 'main'}], VIEW, state(BASE))


def test_without_the_acceptance_any_change_fails_as_always(gate):
    before = gate.feishu_hash(ROWS, VIEW, state(BASE))
    grown = {**BASE, 'oc_b': {'kind': 'group', 'target': {'botId': 'g2'}}}
    after_state = state(grown, {'main': {'sessionId': 'main'}, 'g1': {'sessionId': 'g1'}, 'g2': {'sessionId': 'g2'}})
    after = gate.feishu_hash(ROWS, VIEW, after_state)
    name, ok, _detail = gate.compare_feishu(before, after, None, gate.feishu_bindings(ROWS, VIEW, after_state), accept_additions=False)
    assert (name, ok) == ('Feishu ready with the same bindings', False)
    assert gate.compare_feishu(before, before, None, [], accept_additions=False)[1] is True


def test_with_the_acceptance_only_additions_pass(gate):
    earlier = gate.feishu_bindings(ROWS, VIEW, state(BASE))
    grown = {**BASE, 'oc_b': {'kind': 'group', 'target': {'botId': 'g2'}}}
    after_state = state(grown, {'main': {'sessionId': 'main'}, 'g1': {'sessionId': 'g1'}, 'g2': {'sessionId': 'g2'}})
    after_bindings = gate.feishu_bindings(ROWS, VIEW, after_state)
    name, ok, detail = gate.compare_feishu('x', 'y', earlier, after_bindings, accept_additions=True)
    assert ok is True and '3 earlier, 1 added, 0 missing' in detail and 'additions accepted' in name


def test_with_the_acceptance_a_removed_or_redirected_binding_still_fails(gate):
    earlier = gate.feishu_bindings(ROWS, VIEW, state(BASE))
    removed = gate.feishu_bindings(ROWS, VIEW, state({'dm': {'kind': 'direct'}}))
    assert gate.compare_feishu('x', 'y', earlier, removed, accept_additions=True)[1] is False
    redirected = gate.feishu_bindings(ROWS, VIEW, state({**BASE, 'oc_a': {'kind': 'group', 'target': {'botId': 'g2'}}},
                                                        {'main': {'sessionId': 'main'}, 'g1': {'sessionId': 'g1'}, 'g2': {'sessionId': 'g2'}}))
    ok, detail = gate.compare_feishu('x', 'y', earlier, redirected, accept_additions=True)[1:]
    assert ok is False and '1 missing or changed' in detail


def test_with_the_acceptance_a_changed_default_bot_of_the_connection_fails_even_if_every_chat_is_bound(gate):
    bound = {'oc_a': {'kind': 'group', 'target': {'botId': 'g1'}}}
    earlier = gate.feishu_bindings(ROWS, VIEW, state(bound))
    other = state(bound)
    other['im']['connections']['c1']['botId'] = 'g1'
    after = gate.feishu_bindings(ROWS, VIEW, other)
    ok, detail = gate.compare_feishu('x', 'y', earlier, after, accept_additions=True)[1:]
    assert ok is False and '1 missing or changed' in detail
    # A connection without any chat has only its default Bot to compare.
    empty_before = gate.feishu_bindings(ROWS, VIEW, state({}))
    changed = state({})
    changed['im']['connections']['c1']['botId'] = 'g1'
    assert gate.compare_feishu('x', 'y', empty_before, gate.feishu_bindings(ROWS, VIEW, changed), accept_additions=True)[1] is False


def test_the_added_bindings_are_the_ones_the_owner_can_read_off_after_json(gate):
    earlier = gate.feishu_bindings(ROWS, VIEW, state(BASE))
    grown = {**BASE, 'oc_b': {'kind': 'group', 'target': {'botId': 'g2'}}, 'oc_c': {'kind': 'group', 'target': {'botId': 'g2'}}}
    after = gate.feishu_bindings(ROWS, VIEW, state(grown, {'main': {'sessionId': 'main'}, 'g1': {'sessionId': 'g1'}, 'g2': {'sessionId': 'g2'}}))
    assert gate.feishu_added(earlier, after) == [['c1', 'oc_b', 'group', 'g2', None, 'g2'], ['c1', 'oc_c', 'group', 'g2', None, 'g2']]
    assert gate.feishu_added(earlier, earlier) == []


def test_with_the_acceptance_but_no_table_of_the_earlier_bindings_it_fails_instead_of_passing(gate):
    ok, detail = gate.compare_feishu('x', 'x', None, [], accept_additions=True)[1:]
    assert ok is False and 'no table' in detail


def test_the_check_server_script_takes_the_flag_only_by_name():
    script = (SOURCE.parent / 'check-server.sh').read_text()
    assert '--accept-feishu-additions) ACCEPT_ADD=1;;' in script
    assert 'ACCEPT=(--accept-feishu-additions --earlier-feishu "$OPS/feishu-before.json")' in script
    assert '${ACCEPT[@]+"${ACCEPT[@]}"}' in script
