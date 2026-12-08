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


# ---- archive, retrieval of frames and other files, leases and notes (12-08) -----------------------------------------------------

import datetime


def jpg(ep: int, n: int) -> bytes:
    return (f'frame {ep}-{n} '.encode() * 30)[: 200 + n]


@pytest.fixture()
def frames(world, tmp_path, monkeypatch):
    """A drama with frames of four naming styles and a work file, all older than the busy window."""
    monkeypatch.setattr(world.mover, 'TMP_DIR', str(tmp_path))
    layout = {'frames/0049': 3, 'frames/第50集': 2, 'frames/51': 2, 'frames/0052-sheets': 1, 'work/_shots': 2}
    made = {}
    for rel, n in layout.items():
        d = world.drama / rel
        d.mkdir(parents=True)
        for i in range(1, n + 1):
            f = d / f'f{i:03d}.jpg'
            f.write_bytes(jpg(len(made), i))
            os.utime(f, (1_700_000_000 + i, 1_700_000_000 + i))
            made[f'{rel}/f{i:03d}.jpg'] = f.read_bytes()
    world.made = made
    return world


def today(world):
    return datetime.datetime.now(world.mover.TZ).strftime('%Y%m%d')


def archive_req(rid='a1', **fields):
    return dict(dict(id=rid, kind='archive', folder=FOLDER, paths=['frames/0049'], why='审完了，腾地方', by='转写3', pack=False, dry_run=False), **fields)


def restore_req(rid='b1', **fields):
    base = dict(id=rid, kind='restore_media', folder=FOLDER, why='复核', by='巡查专家', episodes=[49])
    if 'paths' in fields or 'all' in fields:
        base.pop('episodes')
    return dict(base, **fields)


def served(world, body, name=None):
    rid = world.request_file(body, name=name)
    world.mover.serve()
    return world.done(rid)


def test_archive_uploads_checks_lists_then_deletes_and_leaves_a_note(frames):
    res = served(frames, archive_req())
    assert res['status'] == 'served' and res['kind'] == 'archive'
    r = res['results']['frames/0049']
    assert r['status'] == 'archived' and r['files'] == 3 and r['bytes'] == sum(len(v) for k, v in frames.made.items() if k.startswith('frames/0049'))
    assert sorted(p.name for p in (frames.drama / 'frames' / '0049').iterdir()) == ['已归档到TOS.txt']
    prefix = f'archive/{WORK_ID}/{today(frames)}/frames/0049/'
    assert {k: v for k, v in frames.store.items() if k.startswith('archive/')} == {prefix + f'f{i:03d}.jpg': frames.made[f'frames/0049/f{i:03d}.jpg'] for i in (1, 2, 3)}
    path = frames.drama / '归档-已移到TOS.json'
    m = json.loads(path.read_text())
    assert stat.S_IMODE(path.stat().st_mode) == 0o600 and (path.stat().st_uid, path.stat().st_gid) == (frames.drama.stat().st_uid, frames.drama.stat().st_gid)
    [x1, *_] = m['files']
    data = frames.made['frames/0049/f001.jpg']
    assert x1 == dict(path=str(frames.drama / 'frames/0049/f001.jpg'), key=prefix + 'f001.jpg', size=len(data), md5=hashlib.md5(data).hexdigest(),
                      sha256=hashlib.sha256(data).hexdigest(), mtime=1_700_000_001.0)
    note = (frames.drama / 'frames' / '0049' / '已归档到TOS.txt').read_text()
    assert '不是丢失' in note and '3 个文件' in note and '--episodes 49' in note and '审完了，腾地方' in note and '转写3' in note
    assert not (frames.drama / '原片-取回记录.jsonl').exists() and not (frames.drama / '租约-TOS.json').exists()
    assert (frames.drama / 'frames' / '第50集' / 'f001.jpg').exists()


def test_a_plan_changes_nothing_and_counts_what_would_move(frames):
    res = served(frames, archive_req(paths=['frames', 'work'], dry_run=True, pack=True))
    assert res['results']['frames']['status'] == 'plan' and res['results']['frames']['files'] == 8 and res['results']['frames']['packs'] == 4
    assert res['results']['work']['files'] == 2
    assert frames.calls['put'] == [] and not (frames.drama / '归档-已移到TOS.json').exists()
    assert (frames.drama / 'frames' / '0049' / 'f001.jpg').exists()
    assert not (frames.drama / '原片-取回记录.jsonl').exists()


@pytest.mark.parametrize('path', ['episodes/第1集.md', 'final/第1集.docx', '原片', 'qa/x', 'transcript/../qa', '.muse/x', 'frames/归档-已移到TOS.json'])
def test_archive_refuses_what_is_not_a_bot_s_to_move(frames, path):
    for d in ('episodes', 'final', 'qa'):
        (frames.drama / d).mkdir(exist_ok=True)
    res = served(frames, archive_req(rid='r1', paths=[path]))
    if res['status'] == 'rejected':
        assert 'bad path' in res['reason']
        return
    assert res['results'][path]['status'] == 'refused'
    assert frames.calls['put'] == []


def test_archive_takes_old_exports_under_final_and_leaves_current_ones(frames):
    old = frames.drama / 'final' / '_旧版-2026-12-07-abc'
    old.mkdir(parents=True)
    (old / '第1集.docx').write_bytes(b'old')
    os.utime(old / '第1集.docx', (1_700_000_000, 1_700_000_000))
    res = served(frames, archive_req(paths=['final/_旧版-2026-12-07-abc']))
    assert res['results']['final/_旧版-2026-12-07-abc']['status'] == 'archived'
    assert not (old / '第1集.docx').exists() and (old / '已归档到TOS.txt').exists()


def test_archive_leaves_out_links_busy_oversized_foreign_and_protected_files(frames, tmp_path, monkeypatch):
    d = frames.drama / 'work' / 'mix'
    d.mkdir(parents=True)
    old = 1_700_000_000
    ok = d / 'ok.jpg'
    ok.write_bytes(b'ok')
    big = d / 'big.jpg'
    big.write_bytes(b'x' * 50)
    busy = d / 'busy.jpg'
    busy.write_bytes(b'busy')
    (d / 'link.jpg').symlink_to(ok)
    (d / 'orig.jpg').write_bytes(b'orig')
    os.link(d / 'orig.jpg', d / 'hard.jpg')
    (d / '租约-TOS.json').write_text('{}')
    sub = d / 'sub'
    sub.mkdir()
    (sub / 'deep.jpg').write_bytes(b'deep')
    for f in (ok, big, d / 'orig.jpg', d / 'hard.jpg', d / '租约-TOS.json', sub / 'deep.jpg'):
        os.utime(f, (old, old), follow_symlinks=False)
    monkeypatch.setattr(frames.mover, 'MAX_PUT', 20)
    res = served(frames, archive_req(paths=['work/mix']))
    r = res['results']['work/mix']
    assert r['status'] == 'archived' and r['files'] == 2
    assert r['skipped'] == {'symlink': 1, 'hard_linked': 2, 'being_written': 1, 'too_big': 1, 'protected': 1}
    assert not (d / 'ok.jpg').exists() and (d / '已归档到TOS.txt').exists() and (d / 'hard.jpg').exists() and (d / 'orig.jpg').exists()
    assert not (sub / 'deep.jpg').exists() and (d / 'big.jpg').exists() and (d / 'busy.jpg').exists() and (d / 'link.jpg').is_symlink()


def test_a_symlinked_folder_or_missing_path_is_not_followed(frames, tmp_path):
    outside = tmp_path / 'outside'
    outside.mkdir()
    (outside / 'secret.jpg').write_bytes(b'secret')
    os.utime(outside / 'secret.jpg', (1_700_000_000, 1_700_000_000))
    (frames.drama / 'frames' / 'link').symlink_to(outside)
    res = served(frames, archive_req(paths=['frames/link', 'frames/nothing', 'frames/link/secret.jpg']))
    assert res['results']['frames/link']['status'] == 'nothing' and res['results']['frames/link']['skipped'] == {'symlink': 1}
    assert res['results']['frames/nothing']['status'] == 'missing'
    assert res['results']['frames/link/secret.jpg']['status'] == 'refused'
    assert (outside / 'secret.jpg').read_bytes() == b'secret' and frames.calls['put'] == []


def test_a_key_taken_by_other_bytes_gets_a_suffix_and_a_second_clash_stops_the_path(frames):
    key = f'archive/{WORK_ID}/{today(frames)}/frames/0049/f001.jpg'
    frames.store[key] = b'somebody else'
    res = served(frames, archive_req(rid='a1'))
    assert res['results']['frames/0049']['status'] == 'archived'
    m = json.loads((frames.drama / '归档-已移到TOS.json').read_text())
    md5 = hashlib.md5(frames.made['frames/0049/f001.jpg']).hexdigest()
    assert m['files'][0]['key'] == key + '.' + md5[:8] and frames.store[key] == b'somebody else'
    f = frames.drama / 'frames' / '第50集' / 'f001.jpg'
    key2 = f'archive/{WORK_ID}/{today(frames)}/frames/第50集/f001.jpg'
    md52 = hashlib.md5(frames.made['frames/第50集/f001.jpg']).hexdigest()
    frames.store[key2] = b'x'
    frames.store[key2 + '.' + md52[:8]] = b'y'
    res = served(frames, archive_req(rid='a2', paths=['frames/第50集']))
    r = res['results']['frames/第50集']
    assert r['status'] == 'failed' and 'CONFLICT' in r['reason'] and f.exists()


def test_a_failed_check_after_the_upload_deletes_nothing_and_writes_no_manifest(frames, monkeypatch):
    real_head = frames.mover.head
    monkeypatch.setattr(frames.mover, 'head', lambda key: (lambda h: h and dict(h, etag='0' * 32) if key.endswith('f002.jpg') and key in frames.store else h)(real_head(key)))
    res = served(frames, archive_req())
    r = res['results']['frames/0049']
    assert r['status'] == 'failed' and 'VERIFY FAILED' in r['reason']
    assert len(list((frames.drama / 'frames' / '0049').iterdir())) == 3 and not (frames.drama / '归档-已移到TOS.json').exists()


def test_a_file_that_changes_during_the_upload_stops_the_path(frames, monkeypatch):
    real_put = frames.mover.put
    target = frames.drama / 'frames' / '0049' / 'f002.jpg'

    def put(key, body, size, ctype):
        out = real_put(key, body, size, ctype)
        if key.endswith('f002.jpg'):
            with open(target, 'ab') as f:
                f.write(b'more')
        return out

    monkeypatch.setattr(frames.mover, 'put', put)
    r = served(frames, archive_req())['results']['frames/0049']
    assert r['status'] == 'failed' and 'changed' in r['reason']
    assert len(list((frames.drama / 'frames' / '0049').iterdir())) == 3 and not (frames.drama / '归档-已移到TOS.json').exists()


def test_a_file_changed_after_the_manifest_is_kept(frames, monkeypatch):
    real = frames.mover.write_at
    target = frames.drama / 'frames' / '0049' / 'f003.jpg'

    def write_at(dir_fd, name, body, mode, uid=None, gid=None):
        if name == '归档-已移到TOS.json':
            target.write_bytes(b'rewritten after the upload')
        return real(dir_fd, name, body, mode, uid, gid)

    monkeypatch.setattr(frames.mover, 'write_at', write_at)
    r = served(frames, archive_req())['results']['frames/0049']
    assert r['status'] == 'archived' and r['files'] == 2 and r['kept_changed'] == 1
    assert sorted(p.name for p in (frames.drama / 'frames' / '0049').iterdir()) == ['f003.jpg', '已归档到TOS.txt']


def test_an_unreadable_archive_manifest_stops_the_archive_before_any_delete(frames):
    (frames.drama / '归档-已移到TOS.json').write_text('{not json')
    r = served(frames, archive_req())['results']['frames/0049']
    assert r['status'] == 'failed' and 'manifest' in r['reason']
    assert len(list((frames.drama / 'frames' / '0049').iterdir())) == 3


def test_packing_uploads_one_tar_per_group_and_the_files_come_back_exactly(frames, monkeypatch):
    monkeypatch.setattr(frames.mover, 'PACK_MAX', len(frames.made['frames/0049/f001.jpg']) + len(frames.made['frames/0049/f002.jpg']))
    res = served(frames, archive_req(pack=True))
    r = res['results']['frames/0049']
    assert r['status'] == 'archived' and r['files'] == 3 and r['packs'] == 2
    tars = [k for k in frames.store if k.endswith('.tar')]
    assert len(tars) == 2 and all(f'archive/{WORK_ID}/{today(frames)}/packs/frames/0049/pack-' in k for k in tars)
    m = json.loads((frames.drama / '归档-已移到TOS.json').read_text())
    assert [x['member'] for x in m['files']] == ['f001.jpg', 'f002.jpg', 'f003.jpg'] and all(x['pack_md5'] and x['pack_size'] for x in m['files'])
    back = served(frames, restore_req(episodes=[49]))['results']
    assert back['49']['status'] == 'restored' and back['49']['files'] == 3
    for i in (1, 2, 3):
        f = frames.drama / 'frames' / '0049' / f'f{i:03d}.jpg'
        assert f.read_bytes() == frames.made[f'frames/0049/f{i:03d}.jpg'] and f.stat().st_mtime == 1_700_000_000 + i
    assert not (frames.drama / 'frames' / '0049' / '已归档到TOS.txt').exists()


def test_a_tampered_pack_restores_nothing(frames):
    served(frames, archive_req(pack=True))
    [key] = [k for k in frames.store if k.endswith('.tar')]
    frames.store[key] = frames.store[key][:-600] + b'x' * 600
    r = served(frames, restore_req(episodes=[49]))['results']['49']
    assert r['status'] == 'failed' and 'checksum' in r['reason']
    assert sorted(p.name for p in (frames.drama / 'frames' / '0049').iterdir()) == ['已归档到TOS.txt']


def test_frames_come_back_by_episode_in_every_naming_style_and_other_files_by_path(frames):
    served(frames, archive_req(paths=['frames', 'work']), name='a1')
    assert not any(p.suffix == '.jpg' for p in frames.drama.rglob('*'))
    res = served(frames, restore_req(episodes=[49, 50, 51, 52, 60]))
    r = res['results']
    assert [r[str(e)]['status'] for e in (49, 50, 51, 52)] == ['restored'] * 4 and [r[str(e)]['files'] for e in (49, 50, 51, 52)] == [3, 2, 2, 1]
    assert r['60']['status'] == 'not_in_tos'
    assert not (frames.drama / 'work' / '_shots' / 'f001.jpg').exists()
    for rel, data in frames.made.items():
        if rel.startswith('frames/'):
            assert (frames.drama / rel).read_bytes() == data
    assert r['lease']['status'] == 'held'
    res = served(frames, restore_req(rid='b2', paths=['work/_shots']))
    assert res['results']['work/_shots']['status'] == 'restored' and res['results']['work/_shots']['files'] == 2
    for p in ((frames.drama / 'frames' / '0049' / 'f001.jpg'), (frames.drama / 'work' / '_shots' / 'f001.jpg')):
        st, owner = p.stat(), frames.drama.stat()
        assert stat.S_IMODE(st.st_mode) == 0o640 and (st.st_uid, st.st_gid) == (owner.st_uid, owner.st_gid)
    assert [p.name for p in frames.drama.rglob('*.part')] == []


def test_all_restores_everything_in_scope(frames):
    served(frames, archive_req(paths=['frames', 'work']), name='a1')
    res = served(frames, restore_req(all=True, scope='frames'))
    assert res['results']['all']['files'] == 8 and not (frames.drama / 'work' / '_shots' / 'f001.jpg').exists()
    res = served(frames, restore_req(rid='b2', all=True, scope='media'))
    assert res['results']['all']['status'] == 'restored' and res['results']['all']['files'] == 2 and res['results']['all']['local'] == 8


def test_restore_reports_files_already_there_and_never_replaces_a_different_one(frames):
    served(frames, archive_req(), name='a1')
    (frames.drama / 'frames' / '0049' / 'f001.jpg').write_bytes(frames.made['frames/0049/f001.jpg'])
    (frames.drama / 'frames' / '0049' / 'f002.jpg').write_bytes(b'newer work of the Bot')
    r = served(frames, restore_req())['results']['49']
    assert r['status'] == 'failed' and r['files'] == 1 and r['local'] == 1 and '1 files not restored' in r['reason']
    assert (frames.drama / 'frames' / '0049' / 'f002.jpg').read_bytes() == b'newer work of the Bot'
    assert (frames.drama / 'frames' / '0049' / 'f003.jpg').read_bytes() == frames.made['frames/0049/f003.jpg']
    assert not (frames.drama / 'frames' / '0049' / '已归档到TOS.txt').exists()


def test_a_damaged_object_is_not_put_in_place(frames):
    served(frames, archive_req(), name='a1')
    key = f'archive/{WORK_ID}/{today(frames)}/frames/0049/f002.jpg'
    frames.store[key] = bytes(len(frames.store[key]))
    r = served(frames, restore_req())['results']['49']
    assert r['status'] == 'failed' and 'checksum' in r['reason'] and r['files'] == 2
    assert not (frames.drama / 'frames' / '0049' / 'f002.jpg').exists()
    assert [p.name for p in (frames.drama / 'frames' / '0049').iterdir() if p.name.endswith('.part')] == []


def test_forged_manifest_entries_are_ignored(frames, tmp_path):
    served(frames, archive_req(), name='a1')
    path = frames.drama / '归档-已移到TOS.json'
    m = json.loads(path.read_text())
    good = m['files'][0]
    other_key = good['key'].replace(WORK_ID, '999999999999999999')
    forged = [dict(good, path='/etc/passwd'), dict(good, path=str(frames.drama / 'frames' / '0049' / '..' / '..' / '..' / 'x.jpg')),
              dict(good, path=str(frames.drama / 'frames' / '0049' / 'k.jpg'), key=other_key), dict(good, path=str(frames.drama / 'frames' / '0049' / 'm.jpg'), md5='zz'),
              dict(good, path=str(frames.drama / 'frames' / '0049' / 'n.jpg'), key='download-video-date/hongguo/20261124/' + WORK_ID + '/../other/x'),
              dict(good, path=str(frames.drama / 'frames' / '0049' / 'p.jpg'), member='a/b', pack_size=5, pack_md5='0' * 32), 'text', 5]
    m['files'] = forged
    path.write_text(json.dumps(m))
    fetches = frames.calls['fetch']
    r = served(frames, restore_req())['results']['49']
    assert r['status'] == 'not_in_tos' and 'unusable manifest entries' in r['reason']
    assert frames.calls['fetch'] == fetches and not (tmp_path / 'x.jpg').exists()


def test_restore_does_not_follow_a_symlink_swapped_in_for_a_folder(frames, tmp_path):
    served(frames, archive_req(), name='a1')
    outside = tmp_path / 'outside'
    outside.mkdir()
    (frames.drama / 'frames' / '0049').rename(frames.drama / 'frames' / 'moved')
    (frames.drama / 'frames' / '0049').symlink_to(outside)
    r = served(frames, restore_req())['results']['49']
    assert r['status'] == 'failed' and list(outside.iterdir()) == []


def test_a_restore_after_a_rename_of_the_drama_folder_goes_to_the_new_folder(frames):
    served(frames, archive_req(), name='a1')
    new = frames.base / f'改名版-{WORK_ID}'
    frames.drama.rename(new)
    r = served(frames, restore_req(folder=new.name))['results']['49']
    assert r['status'] == 'restored' and (new / 'frames' / '0049' / 'f001.jpg').exists()


def test_a_plan_of_a_restore_counts_and_leaves_no_trace(frames):
    served(frames, archive_req(), name='a1')
    (frames.drama / 'frames' / '0049' / 'f001.jpg').write_bytes(b'x')
    fetches = frames.calls['fetch']
    res = served(frames, restore_req(dry_run=True))
    assert res['results']['49'] == {'status': 'plan', 'files': 2, 'bytes': len(frames.made['frames/0049/f002.jpg']) + len(frames.made['frames/0049/f003.jpg']), 'local': 1}
    assert frames.calls['fetch'] == fetches and not (frames.drama / '原片-取回记录.jsonl').exists() and not (frames.drama / '租约-TOS.json').exists()
    assert 'lease' not in res['results']


def test_a_retrieval_larger_than_the_limit_is_refused_whole(frames, monkeypatch):
    served(frames, archive_req(), name='a1')
    monkeypatch.setattr(frames.mover, 'RESTORE_MAX_FILES', 2)
    r = served(frames, restore_req())
    assert 'more than one request fetches' in r['results']['49']['reason'] and frames.drama.joinpath('frames/0049/f001.jpg').exists() is False


def test_a_retrieval_writes_the_fetch_log_and_a_lease_and_the_hourly_move_stays_away(frames, monkeypatch):
    frames.write_manifest([1, 2, 3])
    served(frames, archive_req(), name='a1')
    res = served(frames, restore_req(hours=3))
    lease = json.loads((frames.drama / '租约-TOS.json').read_text())
    end = datetime.datetime.fromisoformat(lease['lease_until'])
    assert 2.9 * 3600 < (end - datetime.datetime.now(frames.mover.TZ)).total_seconds() <= 3 * 3600 and lease['by'] == '巡查专家'
    assert res['results']['lease']['lease_until'] == lease['lease_until']
    assert [json.loads(x)['id'] for x in (frames.drama / '原片-取回记录.jsonl').read_text().splitlines()] == ['b1']
    assert frames.mover.busy_reason(FOLDER, WORK_ID) == '2 小时内取回过'
    (frames.drama / '原片-取回记录.jsonl').unlink()
    assert frames.mover.busy_reason(FOLDER, WORK_ID) == '租约中'
    assert frames.mover.delivered_with_raw_moved() == []
    for r in frames.mover.candidates():
        assert r['skip'] in (None, '租约中')
    lease['lease_until'] = (datetime.datetime.now(frames.mover.TZ) - datetime.timedelta(minutes=1)).isoformat()
    (frames.drama / '租约-TOS.json').write_text(json.dumps(lease))
    assert frames.mover.busy_reason(FOLDER, WORK_ID) is None and len(frames.mover.delivered_with_raw_moved()) == 1


def test_a_lease_file_that_is_a_symlink_or_huge_or_garbage_is_no_lease(frames, tmp_path):
    p = frames.drama / '租约-TOS.json'
    target = tmp_path / 'lease.json'
    target.write_text(json.dumps({'lease_until': '2999-01-01T00:00:00+08:00'}))
    p.symlink_to(target)
    assert frames.mover.lease_active(FOLDER) is False
    p.unlink()
    p.write_text('x' * 5000)
    assert frames.mover.lease_active(FOLDER) is False
    p.write_text('{"lease_until": "not a date"}')
    assert frames.mover.lease_active(FOLDER) is False


def test_hold_extends_but_never_shortens_and_release_lets_go(frames):
    r = served(frames, dict(id='h1', kind='hold', folder=FOLDER, hours=3, why='审核', by='巡查专家'))['results']['lease']
    assert r['status'] == 'held'
    first = datetime.datetime.fromisoformat(r['lease_until'])
    r2 = served(frames, dict(id='h2', kind='hold', folder=FOLDER, hours=1, why='再看一眼'))['results']['lease']
    assert datetime.datetime.fromisoformat(r2['lease_until']) >= first
    r3 = served(frames, dict(id='h3', kind='hold', folder=FOLDER, hours=24, why='长'))['results']['lease']
    assert (datetime.datetime.fromisoformat(r3['lease_until']) - datetime.datetime.now(frames.mover.TZ)).total_seconds() <= 24 * 3600
    assert frames.mover.lease_active(FOLDER) is True and not (frames.drama / '原片-取回记录.jsonl').exists()
    assert served(frames, dict(id='h4', kind='release', folder=FOLDER, why='done'))['results']['lease']['status'] == 'released'
    assert frames.mover.lease_active(FOLDER) is False
    assert served(frames, dict(id='h5', kind='release', folder=FOLDER, why='again'))['results']['lease']['status'] == 'released'


@pytest.mark.parametrize('fields, reason', [
    ({'kind': 'wipe'}, 'unknown kind'),
    ({'kind': 'restore_media'}, 'exactly one'), ({'kind': 'restore_media', 'episodes': [1], 'all': True}, 'exactly one'),
    ({'kind': 'restore_media', 'all': False, 'episodes': None}, 'exactly one'), ({'kind': 'restore_media', 'paths': ['a'], 'all': True}, 'exactly one'),
    ({'kind': 'restore_media', 'episodes': [1], 'scope': 'x'}, 'scope'), ({'kind': 'restore_media', 'episodes': [1], 'hours': 25}, 'hours'),
    ({'kind': 'restore_media', 'episodes': [1], 'hours': True}, 'hours'), ({'kind': 'restore_media', 'episodes': [1], 'dry_run': 'yes'}, 'dry_run'),
    ({'kind': 'restore_media', 'episodes': [0]}, '1-9999'), ({'kind': 'restore_media', 'episodes': list(range(1, 202))}, 'more than 200'),
    ({'kind': 'restore_media', 'all': 'yes'}, 'all must be true'),
    ({'kind': 'archive'}, 'paths'), ({'kind': 'archive', 'paths': []}, 'paths'), ({'kind': 'archive', 'paths': ['frames/..']}, 'bad path'),
    ({'kind': 'archive', 'paths': ['/frames']}, 'bad path'), ({'kind': 'archive', 'paths': ['frames//a']}, 'bad path'), ({'kind': 'archive', 'paths': ['frames/']}, 'bad path'),
    ({'kind': 'archive', 'paths': ['a\0b']}, 'bad path'), ({'kind': 'archive', 'paths': [5]}, 'bad path'), ({'kind': 'archive', 'paths': ['frames'] * 201}, 'more than 200'),
    ({'kind': 'archive', 'paths': ['frames'], 'pack': 'yes'}, 'pack'), ({'kind': 'archive', 'paths': ['frames'], 'dry_run': 1}, 'dry_run'),
    ({'kind': 'hold'}, 'hours'), ({'kind': 'hold', 'hours': 0}, 'hours'), ({'kind': 'hold', 'hours': 'x'}, 'hours'),
    ({'kind': 'release', 'why': ''}, 'why')])
def test_bad_requests_of_the_new_kinds_are_rejected(frames, fields, reason):
    body = dict(id='r1', folder=FOLDER, why='x', by='转写3')
    body.update(fields)
    res = served(frames, body, name='r1')
    assert res['status'] == 'rejected' and reason in res['reason'], res
    assert frames.calls['put'] == [] and frames.calls['fetch'] == 0


def test_the_hourly_move_leaves_a_note_and_reuses_an_object_archived_before(frames, monkeypatch):
    frames.write_manifest([1, 2, 3])
    served(frames, archive_req(), name='a1')
    served(frames, restore_req(hours=1), name='b1')
    (frames.drama / '原片-取回记录.jsonl').unlink()
    (frames.drama / '租约-TOS.json').unlink()
    puts = list(frames.calls['put'])
    frames.mover.run_media()
    m = json.loads((frames.drama / '媒体-已移到TOS.json').read_text())
    assert sorted(frames.calls['put']) == sorted(puts + [x['key'] for x in m['files'] if not x['key'].startswith('archive/')])
    assert {x['key'] for x in m['files'] if x['path'].endswith('frames/0049/f001.jpg')} == {f'archive/{WORK_ID}/{today(frames)}/frames/0049/f001.jpg'}
    for rel in ('frames/0049', 'frames/第50集', 'frames/51', 'frames/0052-sheets', 'work/_shots'):
        note = (frames.drama / rel / '已归档到TOS.txt').read_text()
        assert '每小时归档任务' in note and '不是丢失' in note
    assert '--episodes 50' in (frames.drama / 'frames' / '第50集' / '已归档到TOS.txt').read_text()
    assert '--paths "work/_shots"' in (frames.drama / 'work' / '_shots' / '已归档到TOS.txt').read_text()
    back = served(frames, restore_req(rid='b3', episodes=[50]))['results']['50']
    assert back['status'] == 'restored' and back['files'] == 2
    assert not (frames.drama / 'frames' / '第50集' / '已归档到TOS.txt').exists() and (frames.drama / 'frames' / '0049' / '已归档到TOS.txt').exists()


def test_the_hourly_moves_frames_come_back_through_a_request(frames):
    frames.write_manifest([1, 2, 3])
    frames.mover.run_media()
    r = served(frames, restore_req(episodes=[49, 50]))['results']
    assert r['49']['status'] == 'restored' and r['50']['status'] == 'restored'
    assert (frames.drama / 'frames' / '0049' / 'f003.jpg').read_bytes() == frames.made['frames/0049/f003.jpg']


def test_the_media_step_skips_a_drama_under_lease_or_fetched_from_lately(frames):
    frames.write_manifest([1, 2, 3])
    (frames.drama / '租约-TOS.json').write_text(json.dumps({'lease_until': (datetime.datetime.now(frames.mover.TZ) + datetime.timedelta(hours=1)).isoformat()}))
    frames.mover.run_media()
    assert (frames.drama / 'frames' / '0049' / 'f001.jpg').exists() and not (frames.drama / '媒体-已移到TOS.json').exists()


def test_where_tells_how_many_frames_are_in_tos_and_how_to_get_them(frames, capsys):
    frames.write_manifest([1, 2, 3])
    frames.mover.run_media()
    served(frames, restore_req(episodes=[49]))
    assert frames.tool.main(['where', WORK_ID, '--episodes', '1']) == 0
    out = capsys.readouterr().out
    assert '帧图：TOS 上有 8 张（4 集，归档于' in out and '本机已有 3 张' in out and 'media_restore.py restore' in out and 'hold' in out
    assert frames.tool.main(['where', WORK_ID, '--episodes', '1,49']) == 0
    assert '第49集  帧图 TOS 3 张，本机 3 张' in capsys.readouterr().out
    assert frames.tool.main(['where', WORK_ID, '--json']) == 0
    info = json.loads(capsys.readouterr().out)['frames']
    assert info['tos'] == 8 and info['local'] == 3 and info['episodes']['50'] == {'tos': 2, 'local': 0}


def test_where_says_nothing_about_frames_when_there_are_none(frames, capsys):
    frames.write_manifest([1, 2])
    assert frames.tool.main(['where', WORK_ID]) == 0
    assert '帧图' not in capsys.readouterr().out


def request_written(world, capsys, argv):
    assert world.tool.main(argv + ['--wait', '0']) == 3
    rid = capsys.readouterr().out.splitlines()[0]
    return json.loads((world.mr / 'requests' / f'{rid}.json').read_text())


def test_the_tool_writes_the_new_requests_and_prints_the_answers(frames, capsys):
    req = request_written(frames, capsys, ['restore', FOLDER, '--episodes', '3,5-6', '--why', '复核', '--by', '巡查专家', '--hours', '4', '--scope', 'frames'])
    assert req['kind'] == 'restore_media' and req['episodes'] == [3, 5, 6] and req['hours'] == 4 and req['scope'] == 'frames' and req['by'] == '巡查专家'
    for f in (frames.mr / 'requests').iterdir():
        f.unlink()
    req = request_written(frames, capsys, ['restore', FOLDER, '--paths', 'work/_shots/', 'frames/0049', '--why', 'x', '--plan'])
    assert req['paths'] == ['work/_shots', 'frames/0049'] and req['dry_run'] is True and 'episodes' not in req
    for f in (frames.mr / 'requests').iterdir():
        f.unlink()
    req = request_written(frames, capsys, ['archive', FOLDER, '--paths', 'frames/0049', '--why', '审完', '--pack'])
    assert req['kind'] == 'archive' and req['pack'] is True and req['dry_run'] is False
    for f in (frames.mr / 'requests').iterdir():
        f.unlink()
    assert request_written(frames, capsys, ['hold', FOLDER, '--hours', '5', '--why', '审核'])['hours'] == 5
    for f in (frames.mr / 'requests').iterdir():
        f.unlink()
    assert request_written(frames, capsys, ['release', FOLDER])['kind'] == 'release'
    for f in (frames.mr / 'requests').iterdir():
        f.unlink()
    assert frames.tool.main(['archive', FOLDER, '--paths', 'frames/0049', '--why', '审完', '--wait', '0']) == 3


@pytest.mark.parametrize('argv', [['restore', FOLDER, '--paths', '../x', '--why', 'x'], ['restore', FOLDER, '--paths', '/etc', '--why', 'x'],
                                  ['archive', FOLDER, '--paths', 'frames//a', '--why', 'x'], ['archive', FOLDER, '--paths', 'a', '--why', ' '],
                                  ['restore', FOLDER, '--episodes', '0', '--why', 'x'], ['restore', '没有这部剧', '--all', '--why', 'x']])
def test_the_tool_refuses_bad_paths_and_missing_reasons(frames, argv):
    assert frames.tool.main(argv) == 2
    assert list((frames.mr / 'requests').iterdir()) == []


def test_the_answer_of_an_archive_and_a_failed_one_have_the_right_exit_status(frames, capsys):
    assert frames.tool.main(['archive', FOLDER, '--paths', 'frames/0049', '--why', '审完', '--wait', '0']) == 3
    rid = capsys.readouterr().out.splitlines()[0]
    frames.mover.serve()
    assert frames.tool.main(['status', rid]) == 0
    out = capsys.readouterr().out
    assert 'frames/0049  archived' in out and '文件 3' in out
    assert frames.tool.main(['archive', FOLDER, '--paths', 'episodes/x', '--why', 'x', '--wait', '0']) == 3
    rid = capsys.readouterr().out.splitlines()[0]
    frames.mover.serve()
    assert frames.tool.main(['status', rid]) == 1
    assert 'refused' in capsys.readouterr().out
