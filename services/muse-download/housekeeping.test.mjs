import assert from 'node:assert/strict';
import {mkdir, mkdtemp, readdir, rm, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {test} from 'node:test';
import {setTimeout as sleep} from 'node:timers/promises';
import {createBusyProbe} from './busy.mjs';
import {loadConfig} from './config.mjs';
import {startTestService} from './testing.mjs';

const DRAMAS = [{seriesId: '7500000000000000001', title: '爱会有天意', episodes: 12}];
const ANA = {id: 'acct-ana'};
const DAY = 86_400_000;

async function settled(service, id) {
  for (let turn = 0; turn < 400; turn++) {
    const job = service.jobs.get(ANA.id, id);
    if (!['queued', 'running'].includes(job.state)) return job;
    await sleep(5);
  }
  throw new Error('job did not settle');
}

test('episodes are deleted when their keeping time is over, and a later request downloads them again', async t => {
  let ahead = 0;
  const s = await startTestService({dramas: DRAMAS, now: () => Date.now() + ahead});
  t.after(() => s.close());
  const first = await settled(s, (await s.jobs.start({account: ANA, series_id: '7500000000000000001', episodes: [1, 2]})).job_id);
  const key = 'hongguo/7500000000000000001/auto/0001.mp4';
  assert.equal(await s.storage.has(key), true);
  await mkdir(join(s.directory, 'work', '7500000000000000009-auto', 'hongguo-abc'), {recursive: true});

  ahead = 6 * DAY;
  const idle = await s.sweep.run();
  assert.deepEqual(idle, {at: idle.at, removed: 0, failed: 0, leftovers: 2, storage: {ok: true}}, 'the finished download\'s own directory and the stray one');
  assert.deepEqual(await readdir(join(s.directory, 'work')), []);
  assert.equal((await s.jobs.links(ANA.id, first.job_id)).items.length, 2);

  ahead = 7 * DAY + 60_000;
  const original = s.storage.remove;
  s.storage.remove = async () => { throw Object.assign(new Error('disk'), {code: 'EIO'}); };
  assert.deepEqual([(await s.sweep.run()).failed, s.store.expiredEpisodes().length], [2, 2], 'a failed deletion keeps the row for the next run');
  s.storage.remove = original;
  const swept = await s.sweep.run();
  assert.deepEqual([swept.removed, swept.storage, await s.storage.has(key), s.store.expiredEpisodes().length], [2, {ok: true, skipped: true}, false, 0]);
  assert.deepEqual([s.jobs.get(ANA.id, first.job_id).done, (await s.jobs.links(ANA.id, first.job_id)).missing], [0, '1–2']);

  const again = await settled(s, (await s.jobs.start({account: ANA, series_id: '7500000000000000001', episodes: [1]})).job_id);
  assert.deepEqual([again.state, again.reused, again.fetched], ['done', 0, 1]);
  assert.equal(s.engine.calls.download.length, 2);
});

test('the probe sees another user\'s Hongguo video process and ignores this service\'s own', async t => {
  const proc = await mkdtemp(join(tmpdir(), 'mdl-proc-'));
  t.after(() => rm(proc, {recursive: true, force: true}));
  await mkdir(join(proc, '100'));
  await writeFile(join(proc, '100', 'cmdline'), 'node\0server.mjs\0');
  await mkdir(join(proc, 'self'));
  let clock = 0;
  const other = createBusyProbe({patterns: ['hongguo-sdk-playback', '/hongguo-'], procRoot: proc, ownUid: -1, ttlMs: 1000, now: () => clock});
  assert.equal(other(), false);
  await mkdir(join(proc, '200'));
  await writeFile(join(proc, '200', 'cmdline'), '/usr/bin/ffprobe\0-v\0error\0/var/lib/muse/bot/work/hongguo-7500/0001.mp4\0');
  assert.equal(other(), false, 'one look is reused for a while');
  clock = 1000;
  assert.equal(other(), true);
  assert.equal(createBusyProbe({patterns: ['/hongguo-'], procRoot: proc, ttlMs: 0})(), false, 'processes of the service\'s own user do not count');
  assert.equal(createBusyProbe({patterns: [], procRoot: proc, ownUid: -1})(), false);
  assert.equal(createBusyProbe({patterns: ['x'], procRoot: join(proc, 'missing'), ownUid: -1})(), false);
});

test('settings come from the environment with stated defaults, and a bad one stops the start by name', () => {
  const env = {MUSE_DL_DATA_DIR: '/var/lib/muse-dev/download', MUSE_DL_SOCKET: '/run/muse-dev/download.sock', MUSE_DL_ENGINE_DIR: '/opt/engine',
    MUSE_DL_SUBPROCESS_MODULE: '/opt/runtime/lib/index.js', MUSE_DL_FILES_PORT: '18470', MUSE_DL_PUBLIC_BASE: 'https://dev.example/dl/'};
  const config = loadConfig(env);
  assert.deepEqual(config.gate, {maxActive: 1, perMinute: 60, pauseMs: 1_800_000, quietMs: 60_000, busyPatterns: ['hongguo-sdk-playback', '/hongguo-']});
  assert.deepEqual([config.jobs.dailyEpisodes, config.jobs.retainMs, config.jobs.batchSize, config.jobs.minFreeBytes, config.jobs.workRoot],
    [20, 7 * DAY, 5, 25 * 1024 ** 3, '/var/lib/muse-dev/download/work']);
  assert.deepEqual(config.storage, {kind: 'local', publicBase: 'https://dev.example/dl', loopbackBase: 'http://127.0.0.1:18470', prefix: 'muse-download'});
  assert.deepEqual([config.socket, config.titles, config.engine.plugin], [{path: '/run/muse-dev/download.sock', mode: 0o660}, {cacheMs: DAY, missCacheMs: DAY / 24, maxPages: 3}, {}]);

  const tuned = loadConfig({...env, MUSE_DL_MAX_ACTIVE: '2', MUSE_DL_DAILY_EPISODES: '0', MUSE_DL_BUSY_PATTERNS: '', MUSE_DL_FFMPEG: '/usr/bin/ffmpeg', MUSE_DL_SEARCH_PAGES: '2',
    MUSE_DL_STORAGE: 'tos', MUSE_DL_FILES_PORT: '', MUSE_DL_PUBLIC_BASE: ''});
  assert.deepEqual([tuned.gate.maxActive, tuned.jobs.dailyEpisodes, tuned.gate.busyPatterns, tuned.engine.plugin, tuned.titles.maxPages, tuned.storage.kind],
    [2, 0, [], {ffmpegExecutable: '/usr/bin/ffmpeg'}, 2, 'tos']);

  for (const [change, name] of [[{MUSE_DL_DATA_DIR: ''}, 'MUSE_DL_DATA_DIR'], [{MUSE_DL_SOCKET: 'relative.sock'}, 'MUSE_DL_SOCKET'], [{MUSE_DL_FILES_PORT: ''}, 'MUSE_DL_FILES_PORT'],
    [{MUSE_DL_PUBLIC_BASE: 'dev.example'}, 'MUSE_DL_PUBLIC_BASE'], [{MUSE_DL_PER_MINUTE: '0'}, 'MUSE_DL_PER_MINUTE'], [{MUSE_DL_BATCH: '6'}, 'MUSE_DL_BATCH'],
    [{MUSE_DL_QUALITY: '4k'}, 'MUSE_DL_QUALITY'], [{MUSE_DL_STORAGE: 's3'}, 'MUSE_DL_STORAGE'], [{MUSE_DL_SOCKET_MODE: '999'}, 'MUSE_DL_SOCKET_MODE'],
    [{MUSE_DL_LINK_TTL_SEC: '90000'}, 'MUSE_DL_LINK_TTL_SEC'], [{MUSE_DL_FFPROBE: 'ffprobe'}, 'MUSE_DL_FFPROBE'], [{MUSE_DL_TOS_PREFIX: 'Muse/Download'}, 'MUSE_DL_TOS_PREFIX']]) {
    assert.throws(() => loadConfig({...env, ...change}), error => error instanceof TypeError && error.message.startsWith(`${name} `), name);
  }
});
