import test from 'node:test';
import assert from 'node:assert/strict';
import { JackotomSource } from '../src/jackotom.js';
import { resolveSdkPlaybackExecutable } from '../src/sdk-playback.js';
import { resolveConfig } from '../src/config.js';
const signal = () => new AbortController().signal;
const id = '7691229866846325822', vid = '7691231894586805273';
const catalog = { series_id: id, series_title: '目录测试', total: 1, episodes: [{ vid, vid_index: 1, title: '第1集' }] };
test('preserves long ids and checks complete ordered unlocked catalogs', async () => {
  const engine = { fetchEpisodeList: async () => catalog };
  const source = new JackotomSource(resolveConfig(), engine);
  assert.equal((await source.episodes(id, signal())).episodes[0].vid, vid);
  for (const changed of [{ ...catalog, total: 2 }, { ...catalog, episodes: [{ vid, vid_index: 2 }] }, { ...catalog, episodes: [{ vid, vid_index: 1, locked: true }] }]) {
    engine.fetchEpisodeList = async () => changed;
    await assert.rejects(source.episodes(id, signal()), { code: 'invalid_catalog' });
  }
});
test('a series Hongguo reports unavailable is said to be gone from Hongguo, not a network problem', async () => {
  const gone = '获取分集失败：openhongguo（剧集暂不可用），App详情（接口暂时拒绝请求），官网数据源（Request failed with status code 404；重试失败：加载超时或连接中断），备用接口（接口返回空响应（HTTP 200））';
  const engine = { fetchEpisodeList: async () => { throw new Error(gone); } };
  const source = new JackotomSource(resolveConfig(), engine);
  const error = await source.episodes(id, signal()).then(() => null, failure => failure);
  assert.deepEqual([error.code, error.retryable, error.sourceStage], ['series_unavailable', false, 'catalog']);
  assert.match(error.message, new RegExp(`^红果上现在找不到这部剧（seriesId ${id}）.*官网这部剧的页面也是 404，多半已经下架。这不是网络问题`));
  engine.fetchEpisodeList = async () => { throw new Error(gone.replace('status code 404', 'status code 500')); };
  assert.doesNotMatch((await source.episodes(id, signal()).catch(failure => failure)).message, /404/);
  const offline = new Error('获取分集失败：openhongguo（网络连接失败），官网数据源（timeout）');
  engine.fetchEpisodeList = async () => { throw offline; };
  assert.equal(await source.episodes(id, signal()).catch(failure => failure), offline);
});
test('keeps the website openness the catalog states and leaves it unknown otherwise', async () => {
  const second = '7691231894586805274';
  const engine = { fetchEpisodeList: async () => ({ ...catalog, total: 2, web_accessible_episodes: 1,
    episodes: [{ vid, vid_index: 1, web_available: true }, { vid: second, vid_index: 2, web_available: false }] }) };
  const source = new JackotomSource(resolveConfig(), engine);
  const open = await source.episodes(id, signal());
  assert.equal(open.accessibleEpisodeCount, 1);
  assert.deepEqual(open.episodes.map(episode => episode.webAvailable), [true, false]);
  engine.fetchEpisodeList = async () => ({ ...catalog, web_accessible_episodes: null, episodes: [{ vid, vid_index: 1, web_available: null }] });
  const unknown = await source.episodes(id, signal());
  assert.equal(unknown.accessibleEpisodeCount, null); assert.equal(unknown.episodes[0].webAvailable, null);
  engine.fetchEpisodeList = async () => ({ ...catalog, web_accessible_episodes: 5 });
  assert.equal((await source.episodes(id, signal())).accessibleEpisodeCount, null);
});

test('records which engine route served each episode', async () => {
  let route = 'openhongguo';
  const source = new JackotomSource(resolveConfig(), { fetchPlayUrlSingle: async () => ({ vid, url: 'https://a.qznovelvod.com/video', source: route, width: 1080, height: 1920 }) });
  assert.equal((await source.videoUrls([vid], signal(), id)).get(vid).sourceRoute, 'openhongguo');
  route = 'https://private.example/';
  assert.equal('sourceRoute' in (await source.videoUrls([vid], signal(), id)).get(vid), false);
});

test('passes requested quality without exposing keys in catalog or changing episode identity', async () => {
  let options;
  const source = new JackotomSource(resolveConfig(), { fetchPlayUrlSingle: async (_vid, _id, o) => { options = o; return { vid, url: 'https://a.qznovelvod.com/video', contentKey: 'a'.repeat(32), width: 1080, height: 1920 }; } });
  const media = (await source.videoUrls([vid], signal(), id)).get(vid);
  assert.equal(options.quality, 'auto'); assert.equal(media.encryption.contentKey, 'a'.repeat(32));
});
test('stops on denied source and missing decoder configuration before subsequent episode requests', async () => {
  let calls = 0;
  const engine = { fetchPlayUrlSingle: async () => { calls++; return { error: 'private signed URL', url: null }; } };
  const source = new JackotomSource(resolveConfig(), engine);
  await assert.rejects(source.videoUrls([vid, '123'], signal(), id), error => error.code === 'source_unavailable' && !error.message.includes('private'));
  assert.equal(calls, 1);
  engine.fetchPlayUrlSingle = async () => ({ vid, url: 'https://a.qznovelvod.com/video', codec: 'bytevc2' });
  await assert.rejects(source.videoUrls([vid], signal(), id), { code: 'missing_bytevc2_runtime' });
});
test('pre-cancelled source lookup does no work', async () => {
  const controller = new AbortController(); controller.abort(); let calls = 0;
  const source = new JackotomSource(resolveConfig(), { fetchPlayUrlSingle: async () => { calls++; } });
  await assert.rejects(source.videoUrls([vid], controller.signal, id)); assert.equal(calls, 0);
});

test('ByteVC2 sources reach conversion only with an explicitly configured decoder', async () => {
  const source = new JackotomSource(resolveConfig({ bytevc2Executable: '/runtime/librempeg' }), {
    fetchPlayUrlSingle: async () => ({ vid, url: 'https://a.qznovelvod.com/video', codec: 'bytevc2', width: 1080, height: 1920, duration: 12.34 }) });
  const media = (await source.videoUrls([vid], signal(), id)).get(vid);
  assert.equal(media.codec, 'bytevc2');
  assert.equal(media.encryption, null);
  assert.equal(media.expectedWidth, 1080);
});

test('retries transient source failures with a fresh lookup and then succeeds', async () => {
  const calls = [];
  const engine = { fetchPlayUrlSingle: async (_vid, _id, options) => {
    calls.push(options.force === true);
    return calls.length < 3 ? { url: null, error: 'private detail', code: 'SOURCE_UNAVAILABLE', sources: [{ source: 'app', code: 'TIMEOUT', message: 'private' }] }
      : { vid, url: 'https://a.qznovelvod.com/video', width: 1080, height: 1920 };
  } };
  const source = new JackotomSource(resolveConfig({ sourceRetryDelayMs: 0 }), engine);
  assert.equal((await source.videoUrls([vid], signal(), id)).get(vid).url, 'https://a.qznovelvod.com/video');
  assert.deepEqual(calls, [false, true, true]);
});

test('reports enumerated failure codes without retrying an explicit App refusal', async () => {
  let calls = 0;
  const engine = { fetchPlayUrlSingle: async () => { calls++; return { url: null, error: 'private signed URL', code: 'SOURCE_UNAVAILABLE',
    sources: [{ source: 'web', code: 'PREVIEW_ONLY', message: 'private' }, { source: 'app', code: 'HTTP_429', message: 'private' }, { source: 'app', code: 'bad code' }] }; } };
  const source = new JackotomSource(resolveConfig({ sourceRetryDelayMs: 0 }), engine);
  await assert.rejects(source.videoUrls([vid], signal(), id), error => {
    assert.equal(error.code, 'source_unavailable'); assert.equal(error.retryable, false); assert.equal(error.upstreamCode, 'SOURCE_UNAVAILABLE');
    assert.deepEqual(error.sourceFailures, [{ source: 'web', code: 'PREVIEW_ONLY' }, { source: 'app', code: 'HTTP_429' }]);
    assert.match(error.message, /网页：PREVIEW_ONLY；App：HTTP_429/); assert.ok(!error.message.includes('private'));
    return true;
  });
  assert.equal(calls, 1);
});

test('reports the enumerated registration reason without disclosing source details', async () => {
  const source = new JackotomSource(resolveConfig(), { fetchPlayUrlSingle: async () => ({
    url: null, code: 'SOURCE_UNAVAILABLE',
    sources: [
      { source: 'app', code: 'DEVICE_REGISTRATION_FAILED', registrationFailure: 'INVALID_RESPONSE', message: 'private signed URL' },
      { source: 'app', code: 'DEVICE_REGISTRATION_FAILED', registrationFailure: 'untrusted response body' },
      { source: 'web', code: 'HTTP_404', registrationFailure: 'HTTP_429' },
    ],
  }) });
  await assert.rejects(source.videoUrls([vid], signal(), id), {
    code: 'source_unavailable', retryable: false,
    sourceFailures: [
      { source: 'app', code: 'DEVICE_REGISTRATION_FAILED', registrationFailure: 'INVALID_RESPONSE' },
      { source: 'app', code: 'DEVICE_REGISTRATION_FAILED' },
      { source: 'web', code: 'HTTP_404' },
    ],
  });
});

test('marks a transient failure retryable after the configured retries are spent', async () => {
  let calls = 0;
  const engine = { fetchPlayUrlSingle: async () => { calls++; return { url: null, code: 'SOURCE_UNAVAILABLE', sources: [{ source: 'app', code: 'NETWORK_ERROR' }] }; } };
  const source = new JackotomSource(resolveConfig({ sourceRetries: 1, sourceRetryDelayMs: 0 }), engine);
  await assert.rejects(source.videoUrls([vid], signal(), id), { code: 'source_unavailable', retryable: true });
  assert.equal(calls, 2);
});

test('retries a local SDK timeout instead of treating it as a platform refusal', async () => {
  let calls = 0;
  const engine = { fetchPlayUrlSingle: async () => {
    calls++;
    return { url: null, code: 'SOURCE_UNAVAILABLE', sources: [{ source: 'sdk', code: 'SDK_TIMEOUT', message: '/Applications/private helper path' }] };
  } };
  const source = new JackotomSource(resolveConfig({ sourceRetries: 1, sourceRetryDelayMs: 0 }), engine);
  await assert.rejects(source.videoUrls([vid], signal(), id), error => {
    assert.equal(error.code, 'source_unavailable');
    assert.equal(error.retryable, true);
    assert.deepEqual(error.sourceFailures, [{ source: 'sdk', code: 'SDK_TIMEOUT' }]);
    assert.ok(!error.message.includes('/Applications'));
    return true;
  });
  assert.equal(calls, 2);
});

test('retries a helper process failure and succeeds on the fresh lookup', async () => {
  const calls = [];
  const engine = { fetchPlayUrlSingle: async (_vid, _id, options) => {
    calls.push(options.force === true);
    return calls.length < 2
      ? { url: null, code: 'SOURCE_UNAVAILABLE', sources: [{ source: 'sdk', code: 'SDK_HELPER_FAILED' }] }
      : { vid, url: 'https://a.qznovelvod.com/video', width: 480, height: 854 };
  } };
  const source = new JackotomSource(resolveConfig({ sourceRetryDelayMs: 0 }), engine);
  assert.equal((await source.videoUrls([vid], signal(), id)).get(vid).url, 'https://a.qznovelvod.com/video');
  assert.deepEqual(calls, [false, true]);
});

test('reports an engine SDK budget timeout as retryable and a missing helper as final', async () => {
  const budget = new JackotomSource(resolveConfig({ sourceRetries: 1, sourceRetryDelayMs: 0 }), {
    fetchPlayUrlSingle: async () => ({ url: null, code: 'SOURCE_UNAVAILABLE', sources: [{ source: 'sdk', code: 'TIMEOUT' }] }) });
  await assert.rejects(budget.videoUrls([vid], signal(), id), { code: 'source_unavailable', retryable: true });
  let calls = 0;
  const missing = new JackotomSource(resolveConfig({ sourceRetries: 1, sourceRetryDelayMs: 0 }), {
    fetchPlayUrlSingle: async () => { calls++; return { url: null, code: 'SOURCE_UNAVAILABLE',
      sources: [{ source: 'sdk', code: 'SDK_SPAWN_FAILED' }, { source: 'sdk', code: 'SDK_INVALID_RESPONSE' }] }; } });
  await assert.rejects(missing.videoUrls([vid], signal(), id), error => {
    assert.equal(error.retryable, false);
    assert.deepEqual(error.sourceFailures, [{ source: 'sdk', code: 'SDK_SPAWN_FAILED' }, { source: 'sdk', code: 'SDK_INVALID_RESPONSE' }]);
    return true;
  });
  assert.equal(calls, 1);
});

test('cancellation during a retry wait stops further lookups', async () => {
  const controller = new AbortController(); let calls = 0;
  const engine = { fetchPlayUrlSingle: async () => { calls++; setTimeout(() => controller.abort(), 5); return { url: null, sources: [{ source: 'app', code: 'TIMEOUT' }] }; } };
  const source = new JackotomSource(resolveConfig({ sourceRetryDelayMs: 60000 }), engine);
  await assert.rejects(source.videoUrls([vid], controller.signal, id));
  assert.equal(calls, 1);
});

test('an SDK failure names why the helper could not run', async () => {
  const failing = code => new JackotomSource(resolveConfig({ sourceRetryDelayMs: 0 }), { fetchPlayUrlSingle: async () => ({
    url: null, code: 'SOURCE_UNAVAILABLE', sources: [{ source: 'sdk', code }, { source: 'web', code: 'PREVIEW_ONLY' }] }) });
  assert.equal(resolveSdkPlaybackExecutable({ env: { MUSE_SDK_PLAYBACK_BIN: '/missing/hongguo-sdk-playback' }, platform: 'linux', arch: 'x64',
    packageRoot: '/missing/package' }), null);
  await assert.rejects(failing('SDK_UNAVAILABLE').videoUrls([vid], signal(), id),
    error => /SDK 助手找不到：MUSE_SDK_PLAYBACK_BIN 指向的文件不存在，插件包未含 linux-x64 的执行文件，未设置 MUSE_SDK_PLAYBACK_PY，macOS 专用兜底，当前平台不适用；/.test(error.message));
  await assert.rejects(failing('SDK_TIMEOUT').videoUrls([vid], signal(), id), error => !error.message.includes('SDK 助手'));
  assert.ok(resolveSdkPlaybackExecutable({ env: { MUSE_SDK_PLAYBACK_BIN: process.execPath } }));
  await assert.rejects(failing('SDK_SPAWN_FAILED').videoUrls([vid], signal(), id), error => error.message.includes(`SDK 助手无法启动：${process.execPath}`));
  await assert.rejects(failing('SDK_UNAVAILABLE').videoUrls([vid], signal(), id), error => !error.message.includes('SDK 助手'));
});
