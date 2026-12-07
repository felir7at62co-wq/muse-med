"""Raw videos in TOS: the mover's manifest merge and index, the Bot lookup and request tool, and the root retrieval service."""
from __future__ import annotations

import hashlib
import importlib.util
import json
import os
import pathlib
import stat

import pytest

HERE = pathlib.Path(__file__).resolve().parents[1] / 'media-tos'
TITLE, WORK_ID = '测试剧', '123456789012345678'
FOLDER = f'{TITLE}-{WORK_ID}'
PREFIX = f'download-video-date/hongguo/20261124/{WORK_ID}/video/'


def load(name: str):
    spec = importlib.util.spec_from_file_location(name + '_under_test', HERE / (name + '.py'))
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def video(ep: int) -> bytes:
    return (f'episode {ep} '.encode() * 4000)[: 20000 + ep]


def entry(ep: int, data: bytes | None = None) -> dict:
    data = video(ep) if data is None else data
    return dict(name=f'{ep:04d}.mp4', key=PREFIX + f'{ep:04d}.mp4', size=len(data), md5=hashlib.md5(data).hexdigest(),
                sha256=hashlib.sha256(data).hexdigest(), mtime=1_700_000_000.0 + ep)


@pytest.fixture()
def world(tmp_path, monkeypatch):
    ws = tmp_path / 'workspace'
    base, lib, mr = ws / '转写生产', ws / '剧本库', ws / '.media-restore'
    for d in (base / FOLDER / '原片', lib / TITLE, mr / 'requests', mr / 'incoming', mr / 'done', mr / 'junk', tmp_path / 'sessions'):
        d.mkdir(parents=True)
    for n in (1, 2, 3):
        (lib / TITLE / f'第{n}集.md').write_text('x')
    mover, tool = load('raw_to_tos'), load('media_restore')
    for module in (mover, tool):
        monkeypatch.setattr(module, 'W', str(ws))
        monkeypatch.setattr(module, 'BASE', str(base))
        monkeypatch.setattr(module, 'RESTORE_DIR', str(mr))
    monkeypatch.setattr(mover, 'LIB', str(lib))
    monkeypatch.setattr(mover, 'SESSIONS_GLOB', str(tmp_path / 'sessions' / '*%s--' / '*' / 'session.v4.jsonl.zstd'))
    monkeypatch.setattr(mover, 'SKIP_FILE', str(ws / '转写监督' / 'SKIP_SERIES-排除剧.md'))
    monkeypatch.setattr(mover, 'FREE_MARGIN_BYTES', 0)
    monkeypatch.setattr(tool, 'POLL_SECONDS', 0.01)
    store: dict[str, bytes] = {}
    calls = {'fetch': 0, 'put': []}

    def head(key):
        return None if key not in store else {'size': len(store[key]), 'etag': hashlib.md5(store[key]).hexdigest()}

    def put(key, body, size, ctype):
        calls['put'].append(key)
        store[key] = body if isinstance(body, bytes) else body.read()
        return hashlib.md5(store[key]).hexdigest()

    def fetch(key, sink):
        calls['fetch'] += 1
        data = store[key]
        sink(data[: len(data) // 2]); sink(data[len(data) // 2:])

    monkeypatch.setattr(mover, 'head', head)
    monkeypatch.setattr(mover, 'put', put)
    monkeypatch.setattr(mover, 'fetch', fetch)

    class World:
        pass

    w = World()
    w.mover, w.tool, w.store, w.calls = mover, tool, store, calls
    w.ws, w.base, w.mr, w.drama, w.raw = ws, base, mr, base / FOLDER, base / FOLDER / '原片'
    w.manifest_path = base / FOLDER / '原片-已移到TOS.json'

    def write_manifest(eps, missing=None):
        m = dict(drama=TITLE, platform='hongguo', work_id=WORK_ID, folder=FOLDER, bucket_prefix=PREFIX, moved_at='2026-11-30T01:00:00+08:00',
                 by='云上运维线（主人 11-30 定）', files=[entry(e) for e in eps])
        if missing is not None:
            m['missing_before_move'] = dict(episodes=missing, count=len(missing), reason='11-24 旧流程删掉', noted_at='2026-11-30T02:00:00+08:00')
        w.manifest_path.write_text(json.dumps(m, ensure_ascii=False))
        for e in eps:
            store[PREFIX + f'{e:04d}.mp4'] = video(e)

    def request_file(body, name=None):
        rid = name or body.get('id', 'r1')
        p = w.mr / 'requests' / f'{rid}.json'
        p.write_text(json.dumps(body, ensure_ascii=False) if isinstance(body, dict) else body)
        return rid

    def done(rid):
        return json.loads((w.mr / 'done' / f'{rid}.json').read_text())

    w.write_manifest, w.request_file, w.done = write_manifest, request_file, done
    return w


def request(rid='r1', **fields):
    return dict(dict(id=rid, folder=FOLDER, episodes=[2], why='重看第2集画面', by='转写3'), **fields)


def test_move_merges_into_the_existing_manifest_and_takes_moved_episodes_out_of_missing(world):
    world.write_manifest([1], missing=[2, 3])
    (world.raw / '0002.mp4').write_bytes(video(2))
    world.mover.run_move()
    m = json.loads(world.manifest_path.read_text())
    assert [x['name'] for x in m['files']] == ['0001.mp4', '0002.mp4']
    assert m['files'][1]['key'] == PREFIX + '0002.mp4' and m['files'][1]['sha256'] == entry(2)['sha256']
    assert m['missing_before_move']['episodes'] == [3] and m['missing_before_move']['count'] == 1
    assert m['missing_before_move']['reason'] == '11-24 旧流程删掉'
    assert m['moved_at'] == '2026-11-30T01:00:00+08:00' and 'updated_at' in m
    assert stat.S_IMODE(world.manifest_path.stat().st_mode) == 0o600
    assert not (world.raw / '0002.mp4').exists()
    assert world.store[PREFIX + '0002.mp4'] == video(2)
    assert not [p for p in world.drama.iterdir() if p.name.endswith('.part')]


def test_a_restored_copy_goes_back_without_a_new_upload(world):
    world.write_manifest([1, 2])
    (world.raw / '0002.mp4').write_bytes(video(2))
    os.utime(world.raw / '0002.mp4', (0, 2_000_000_000))  # a later mtime would give a different date prefix
    world.mover.run_move()
    m = json.loads(world.manifest_path.read_text())
    assert [x['key'] for x in m['files']] == [PREFIX + '0001.mp4', PREFIX + '0002.mp4']
    assert [k for k in world.calls['put'] if k.endswith('.mp4')] == []
    assert not (world.raw / '0002.mp4').exists()


def test_move_leaves_a_drama_on_the_skip_list_or_with_a_recent_session(world, tmp_path):
    (world.raw / '0001.mp4').write_bytes(video(1))
    skip = world.ws / '转写监督' / 'SKIP_SERIES-排除剧.md'
    skip.parent.mkdir()
    skip.write_text(f'- {TITLE}\n')
    assert world.mover.candidates()[0]['skip'] == '排除剧'
    skip.write_text('')
    session = tmp_path / 'sessions' / f'x{WORK_ID}--' / 's1' / 'session.v4.jsonl.zstd'
    session.parent.mkdir(parents=True)
    session.write_bytes(b'')
    assert world.mover.candidates()[0]['skip'] == '2 小时内有会话在写'


def test_index_lists_every_moved_episode_and_the_missing_ones(world):
    world.write_manifest([1, 2], missing=[3])
    world.mover.write_index()
    path = world.base / '原片-TOS索引.json'
    idx = json.loads(path.read_text())
    assert stat.S_IMODE(path.stat().st_mode) == 0o644
    [d] = idx['dramas']
    assert d['folder'] == FOLDER and d['work_id'] == WORK_ID and d['bucket_prefix'] == PREFIX
    assert d['episodes'] == {'1': {'key': PREFIX + '0001.mp4', 'size': entry(1)['size'], 'sha256': entry(1)['sha256']},
                             '2': {'key': PREFIX + '0002.mp4', 'size': entry(2)['size'], 'sha256': entry(2)['sha256']}}
    assert d['missing_before_move'] == [3] and 'generated_at' in idx


@pytest.mark.parametrize('use_index', [True, False])
def test_where_tells_local_tos_missing_and_unknown(world, use_index, capsys):
    world.write_manifest([1, 2], missing=[3])
    if use_index:
        world.mover.write_index()
    (world.raw / '0001.mp4').write_bytes(video(1))
    rows, source = world.tool.where(FOLDER, [1, 2, 3, 4])
    assert source == ('index' if use_index else 'manifest')
    assert [(ep, s) for ep, s, _ in rows] == [(1, 'local'), (2, 'tos'), (3, 'missing'), (4, 'unknown')]
    assert rows[1][2] == {'key': PREFIX + '0002.mp4', 'sha256': entry(2)['sha256']}
    assert world.tool.main(['where', WORK_ID, '--episodes', '1-4']) == 0
    out = capsys.readouterr().out
    assert '第3集  移走前就已删除，需从红果重新下载' in out and '第4集  没有记录' in out and 'key=' + PREFIX + '0002.mp4' in out
    assert world.tool.resolve(TITLE) == FOLDER


def test_the_tool_refuses_episodes_it_cannot_fetch_and_bad_input(world, capsys):
    world.write_manifest([1, 2], missing=[3])
    assert world.tool.main(['request', FOLDER, '--episodes', '2,3', '--why', 'x']) == 2
    assert world.tool.main(['request', FOLDER, '--episodes', '1-201', '--why', 'x']) == 2
    assert world.tool.main(['request', FOLDER, '--episodes', '2', '--why', ' ']) == 2
    assert world.tool.main(['request', '没有这部剧', '--episodes', '2', '--why', 'x']) == 2
    assert world.tool.main(['status', '../etc']) == 2
    assert list((world.mr / 'requests').iterdir()) == []


def test_serve_restores_an_episode_for_the_folder_owner_and_records_it(world, capsys):
    world.write_manifest([1, 2])
    assert world.tool.main(['request', FOLDER, '--episodes', '2', '--why', '重看', '--by', '转写3', '--wait', '0']) == 3
    rid = capsys.readouterr().out.splitlines()[0]
    assert world.tool.main(['status', rid]) == 3
    [served] = world.mover.serve()
    target = world.raw / '0002.mp4'
    assert target.read_bytes() == video(2)
    st, owner = target.stat(), world.drama.stat()
    assert stat.S_IMODE(st.st_mode) == 0o640 and (st.st_uid, st.st_gid) == (owner.st_uid, owner.st_gid)
    assert st.st_mtime == entry(2)['mtime']
    res = world.done(rid)
    assert res['status'] == 'served' and res['results'] == {'2': {'status': 'restored'}} and res['by'] == '转写3'
    assert res['file_uid'] == os.getuid() and served['id'] == rid
    assert stat.S_IMODE((world.mr / 'done' / f'{rid}.json').stat().st_mode) == 0o644
    assert [json.loads(x)['id'] for x in (world.mr / 'restore-log.jsonl').read_text().splitlines()] == [rid]
    assert [json.loads(x)['id'] for x in (world.drama / '原片-取回记录.jsonl').read_text().splitlines()] == [rid]
    assert list((world.mr / 'requests').iterdir()) == []
    assert sorted(p.name for p in world.raw.iterdir()) == ['0002.mp4']
    assert world.tool.main(['status', rid]) == 0
    assert '第2集  restored' in capsys.readouterr().out
    assert world.mover.candidates()[0]['skip'] == '2 小时内取回过'


def test_serve_reports_already_local_not_in_tos_and_unknown(world):
    world.write_manifest([1, 2], missing=[3])
    (world.raw / '0002.mp4').write_bytes(video(2))
    rid = world.request_file(request(episodes=[2, 3, 4]))
    world.mover.serve()
    results = world.done(rid)['results']
    assert results['2'] == {'status': 'already_local'}
    assert results['3']['status'] == 'not_in_tos' and results['4']['status'] == 'unknown'
    assert world.calls['fetch'] == 0
    assert world.tool.main(['status', rid]) == 1


def test_a_checksum_mismatch_fails_and_leaves_no_file(world):
    world.write_manifest([1, 2])
    good = world.store[PREFIX + '0002.mp4']
    world.store[PREFIX + '0002.mp4'] = bytes(len(good))
    rid = world.request_file(request())
    world.mover.serve()
    r = world.done(rid)['results']['2']
    assert r['status'] == 'failed' and 'checksum' in r['reason']
    assert list(world.raw.iterdir()) == []


def test_a_symlinked_raw_folder_is_refused(world, tmp_path):
    world.write_manifest([1, 2])
    outside = tmp_path / 'outside'
    outside.mkdir()
    world.raw.rmdir()
    world.raw.symlink_to(outside)
    rid = world.request_file(request())
    world.mover.serve()
    r = world.done(rid)['results']['2']
    assert r['status'] == 'failed' and '原片' in r['reason']
    assert list(outside.iterdir()) == [] and world.calls['fetch'] == 0


def test_a_manifest_entry_pointing_at_another_key_is_not_fetched(world):
    world.write_manifest([1, 2])
    m = json.loads(world.manifest_path.read_text())
    m['files'][1]['key'] = 'some/other/object.mp4'
    world.manifest_path.write_text(json.dumps(m))
    rid = world.request_file(request())
    world.mover.serve()
    assert world.done(rid)['results']['2']['status'] == 'failed' and world.calls['fetch'] == 0


@pytest.mark.parametrize('folder, reason', [('../x', 'bad drama folder name'), ('a/b', 'bad drama folder name'), ('..', 'bad drama folder name'),
                                            ('', 'bad drama folder name'), ('没有这部剧-1', 'no such drama folder'),
                                            ('link-123456789012345678', 'not a plain directory')])
def test_bad_folders_are_rejected(world, tmp_path, folder, reason):
    (world.base / 'link-123456789012345678').symlink_to(world.drama)
    rid = world.request_file(request(folder=folder))
    world.mover.serve()
    res = world.done(rid)
    assert res['status'] == 'rejected' and reason in res['reason']
    assert list((world.mr / 'requests').iterdir()) == [] and world.calls['fetch'] == 0


@pytest.mark.parametrize('fields, reason', [({'episodes': list(range(1, 202))}, 'more than 200'), ({'episodes': [0]}, '1-9999'),
                                            ({'episodes': ['2']}, '1-9999'), ({'episodes': []}, 'non-empty'),
                                            ({'why': 'x' * 501}, 'why'), ({'by': 7}, 'by'), ({'id': 'other'}, 'id does not match')])
def test_bad_request_fields_are_rejected(world, fields, reason):
    world.write_manifest([1, 2])
    rid = world.request_file(request(**fields), name='r1')
    world.mover.serve()
    res = world.done(rid)
    assert res['status'] == 'rejected' and reason in res['reason']


def test_oversized_non_json_and_symlinked_request_files_are_rejected(world, tmp_path):
    world.write_manifest([1, 2])
    world.request_file(json.dumps(request('big', why='x' * 400)) + ' ' * 17000, name='big')
    world.request_file('{not json', name='bad')
    secret = tmp_path / 'secret.txt'
    secret.write_text('do not read')
    (world.mr / 'requests' / 'link.json').symlink_to(secret)
    world.mover.serve()
    assert 'larger than' in world.done('big')['reason']
    assert world.done('bad')['reason'] == 'not JSON'
    assert world.done('link')['reason'] == 'not a regular file'
    assert list((world.mr / 'requests').iterdir()) == [] and secret.read_text() == 'do not read'


def test_serve_answers_at_most_the_limit_oldest_first(world):
    world.write_manifest([1, 2])
    for rid in ('r3', 'r1', 'r2'):
        world.request_file(request(rid))
    assert [r['id'] for r in world.mover.serve(limit=2)] == ['r1', 'r2']
    assert [p.name for p in (world.mr / 'requests').iterdir()] == ['r3.json']


def test_the_tool_writes_in_incoming_and_renames_into_requests(world, monkeypatch, capsys):
    world.write_manifest([1, 2])
    renames, rename = [], os.rename
    monkeypatch.setattr(world.tool.os, 'rename', lambda src, dst: (renames.append((src, dst)), rename(src, dst)))
    assert world.tool.main(['request', FOLDER, '--episodes', '2', '--why', '重看', '--wait', '0']) == 3
    rid = capsys.readouterr().out.splitlines()[0]
    [(src, dst)] = renames
    assert pathlib.Path(src).parent == world.mr / 'incoming' and pathlib.Path(dst) == world.mr / 'requests' / f'{rid}.json'
    assert [p.name for p in (world.mr / 'requests').iterdir()] == [f'{rid}.json']
    assert list((world.mr / 'incoming').iterdir()) == []


def test_serve_clears_every_other_entry_in_requests_at_once(world):
    world.write_manifest([1, 2])
    req = world.mr / 'requests'
    world.request_file(request('r1'))
    (req / 'notes.txt').write_text('x')
    (req / '.r9.json.tmp').write_text('{')
    (req / 'empty').mkdir()
    (req / 'full').mkdir()
    (req / 'full' / 'inside.json').write_text('{}')
    assert [r['id'] for r in world.mover.serve()] == ['r1']
    assert list(req.iterdir()) == []
    [moved] = (world.mr / 'junk').iterdir()
    assert [p.name for p in moved.iterdir()] == ['inside.json']


def test_serve_removes_only_stale_files_from_incoming(world):
    inc = world.mr / 'incoming'
    (inc / '.old.tmp').write_text('{')
    os.utime(inc / '.old.tmp', (1_700_000_000, 1_700_000_000))
    (inc / '.fresh.tmp').write_text('{')
    world.mover.serve()
    assert [p.name for p in inc.iterdir()] == ['.fresh.tmp']


def test_serve_answers_a_queue_longer_than_one_listing_until_it_is_empty(world, monkeypatch):
    world.write_manifest([1, 2])
    world.request_file(request('r1'))
    served = world.mover.serve_one

    def serve_one(req_fd, done_fd, junk_fd, top_fd, base_fd, name):
        if name == 'r1.json':
            world.request_file(request('r2'))
        return served(req_fd, done_fd, junk_fd, top_fd, base_fd, name)

    monkeypatch.setattr(world.mover, 'serve_one', serve_one)
    assert [r['id'] for r in world.mover.serve()] == ['r1', 'r2']
    assert list((world.mr / 'requests').iterdir()) == []


def test_a_request_whose_serving_raises_is_taken_out_of_the_queue(world, monkeypatch, capsys):
    world.request_file(request('r1'))

    def serve_one(*args):
        raise RuntimeError('broken')

    monkeypatch.setattr(world.mover, 'serve_one', serve_one)
    assert world.mover.serve() == []
    assert list((world.mr / 'requests').iterdir()) == []
    assert 'ERROR serve' in capsys.readouterr().out


def test_auto_moves_then_writes_the_index(world):
    (world.raw / '0001.mp4').write_bytes(video(1))
    (world.drama / 'frames').mkdir()
    (world.drama / 'frames' / 'a.jpg').write_bytes(b'jpg')
    assert world.mover.main(['auto']) == 0
    idx = json.loads((world.base / '原片-TOS索引.json').read_text())
    assert list(idx['dramas'][0]['episodes']) == ['1']
    assert not (world.raw / '0001.mp4').exists() and not (world.drama / 'frames' / 'a.jpg').exists()
    media = json.loads((world.drama / '媒体-已移到TOS.json').read_text())
    assert [x['key'].rsplit('/', 2)[-2:] for x in media['files']] == [['frames', 'a.jpg']]
