/** Danmaku reads through a scripted SDK; no platform requests. */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readDanmaku } from '../src/danmaku.js';
import { parseCliArguments, executeCliCommand } from '../src/cli.js';
import { resolveConfig } from '../src/config.js';

const config = resolveConfig({ danmakuMaxEpisodes: 3, danmakuMaxPages: 2, danmakuCatalogPages: 2 });
const signal = () => new AbortController().signal;

/** A scripted SDK: two pages of episodes, and per episode ID a list of danmaku pages or an error. */
function sdk(pages, options = {}) {
  const calls = [];
  return { calls, load: async () => ({
    memoryProfileStore: () => 'memory',
    async createClient(clientOptions) {
      calls.push(['createClient', clientOptions]);
      if (options.createFails) throw Object.assign(new Error('register'), { code: 'DEVICE_REGISTRATION_FAILED', retryable: true });
      return {
        async listEpisodes(seriesId, page) {
          calls.push(['listEpisodes', seriesId, page]);
          if (options.listFails) throw new Error('network');
          return page.cursor === undefined
            ? { items: [{ id: 'v1', number: 1 }, { id: 'v2', number: 2 }, { id: 7, number: 'x' }], has_more: true, cursor: 'c2' }
            : { items: [{ id: 'v3', number: 3 }], has_more: false };
        },
        async listDanmaku(seriesId, episodeId, page) {
          calls.push(['listDanmaku', seriesId, episodeId, page]);
          const script = pages[episodeId];
          if (script instanceof Error) throw script;
          return script[page.cursor === undefined ? 0 : Number(page.cursor)];
        },
      };
    },
  }) };
}

test('reads each episode page by page with bounded text and reports truncation', async () => {
  const long = '好'.repeat(250);
  const fake = sdk({
    v1: [{ items: [{ text: ' 开头就燃 ', offset_ms: 1200, likes: 3, plus_ones: 1, created_at: '2026-11-20T10:00:00Z' }, { text: '', offset_ms: 5 }, { offset_ms: 9 }],
      total: 40, has_more: true, cursor: '1' },
    { items: [{ text: long, offset_ms: 31000 }], total: 41, has_more: true, cursor: '2' }],
    v3: [{ items: [], has_more: false }],
  })
  const result = await readDanmaku({ seriesId: '770', episodes: [1, 3, 9] }, config, signal(), fake.load);
  assert.equal(result.ok, true);
  const [first, third, missing] = result.episodes;
  assert.deepEqual(first.items[0], { offsetMs: 1200, text: '开头就燃', likes: 3, plusOnes: 1, createdAt: '2026-11-20T10:00:00Z' });
  assert.equal([...first.items[1].text].length, 200);
  assert.deepEqual({ total: first.total, pages: first.pages, truncated: first.truncated }, { total: 41, pages: 2, truncated: true });
  assert.deepEqual({ total: third.total, items: third.items, truncated: third.truncated }, { total: null, items: [], truncated: false });
  assert.deepEqual(missing, { episode: 9, ok: false, code: 'episode_not_found', message: '这部剧的分集目录里没有这一集', retryable: false });
  assert.deepEqual(fake.calls[0], ['createClient', { profile: 'memory', retryAttempts: 1, deviceResets: 0, timeoutMs: config.requestTimeoutMs }]);
  assert.equal(fake.calls.filter(call => call[0] === 'listEpisodes').length, 2);
});

test('an SDK failure is reported per episode, or for the whole call when the client or the episode list fails', async () => {
  const refused = Object.assign(new Error('limited'), { code: 'RATE_LIMITED', retryable: true });
  const perEpisode = await readDanmaku({ seriesId: '770', episodes: [1, 2] }, config, signal(),
    sdk({ v1: refused, v2: new Error('odd') }).load);
  assert.deepEqual(perEpisode.episodes.map(e => [e.episode, e.ok, e.code, e.retryable]), [[1, false, 'RATE_LIMITED', true], [2, false, 'operation_failed', false]]);
  assert.deepEqual(await readDanmaku({ seriesId: '770', episodes: [1] }, config, signal(), sdk({}, { createFails: true }).load),
    { ok: false, code: 'DEVICE_REGISTRATION_FAILED', retryable: true, message: '红果返回 DEVICE_REGISTRATION_FAILED' });
  assert.equal((await readDanmaku({ seriesId: '770', episodes: [1] }, config, signal(), sdk({}, { listFails: true }).load)).code, 'operation_failed');
  assert.equal((await readDanmaku({ seriesId: '770', episodes: [1] }, config, signal(), async () => { throw new Error('missing module'); })).ok, false);
});

test('cancellation between requests stops the read', async () => {
  const controller = new AbortController();
  controller.abort(new Error('stopped'));
  await assert.rejects(readDanmaku({ seriesId: '770', episodes: [1] }, config, controller.signal, sdk({ v1: [{ items: [], has_more: false }] }).load), /stopped/);
});

test('the request size and series ID are checked before the SDK loads', async () => {
  let loaded = false;
  const load = async () => { loaded = true; return {}; };
  for (const request of [{ seriesId: '770', episodes: [] }, { seriesId: '770', episodes: [1, 2, 3, 4] }, { seriesId: 'x', episodes: [1] }]) {
    await assert.rejects(readDanmaku(request, config, signal(), load), error => error.code === 'invalid_arguments');
  }
  assert.equal(loaded, false);
});

test('the danmaku command takes one decimal series and an episode list, and reaches the reader', async () => {
  const parsed = parseCliArguments(['danmaku', '-s', '7702841940475120702', '-e', '2,1', '--json']);
  assert.deepEqual(parsed.danmaku, { seriesId: '7702841940475120702', episodes: [2, 1] });
  for (const args of [['danmaku', '-s', '1'], ['danmaku', '-e', '1'], ['danmaku', '-s', '1', '-s', '2', '-e', '1'], ['danmaku', '-s', 'x', '-e', '1'],
    ['danmaku', '-s', '1', '-e', '1', '-q', '720p']]) {
    assert.throws(() => parseCliArguments(args), undefined, JSON.stringify(args));
  }
  // The command's own process turns a thrown failure into one `ok: false` JSON line.
  await assert.rejects(executeCliCommand(parseCliArguments(['danmaku', '-s', '1', '-e', '1,2,3,4,5,6,7,8,9,10,11,12,13,14,15,16,17,18,19,20,21']),
    { config: resolveConfig({}) }, {}, {}, signal()), error => error.code === 'invalid_arguments');
});

test('hongguo_danmaku exists only while museSource is provided and answers through it', async t => {
  const { Context } = await import('@deepseek-ai/cordis');
  const plugin = await import('../src/index.js');
  const ctx = new Context();
  t.after(() => ctx.fiber.dispose());
  const tools = new Map();
  ctx.provide('tools', { register(definition) { tools.set(definition.name, definition); return () => { tools.delete(definition.name); }; } });
  ctx.provide('agents', { requireInitiator() { throw new Error('unused'); } });
  ctx.provide('subprocess', {});
  await ctx.plugin(plugin, {}).await();
  assert.equal(tools.has('hongguo_danmaku'), false);
  const requests = [];
  const withdraw = ctx.provide('museSource', {
    available: async () => true, fetch: async () => { throw new Error('unused'); },
    async danmaku(request) {
      requests.push(request);
      if (request.workId === '9') throw Object.assign(new Error('down'), { code: 'service-unavailable' });
      return request.episodes.map(episode => ({ episode, ok: true, total: 1, pages: 1, truncated: false, items: [] }));
    },
  });
  await new Promise(resolve => setImmediate(resolve));
  const tool = tools.get('hongguo_danmaku');
  assert.ok(tool, 'the tool appears with the service');
  assert.equal(tool.deferLoading, true);
  const exec = { signal: new AbortController().signal };
  const answer = await tool.execute({ seriesId: '770', episodes: [1, 2] }, exec);
  assert.equal(answer.ok, true);
  assert.deepEqual(answer.episodes.map(e => e.episode), [1, 2]);
  assert.match(answer.readAt, /^\d{4}-\d{2}-\d{2}T/);
  assert.deepEqual(requests, [{ platform: 'hongguo', workId: '770', episodes: [1, 2] }]);
  assert.deepEqual(await tool.execute({ seriesId: '9', episodes: [1] }, exec),
    { ok: false, code: 'service-unavailable', message: 'Muse 服务器暂时读不到弹幕，请稍后再试' });
  withdraw();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(tools.has('hongguo_danmaku'), false, 'the tool leaves with the service');
});

test('remoteMode off never offers hongguo_danmaku', async t => {
  const { Context } = await import('@deepseek-ai/cordis');
  const plugin = await import('../src/index.js');
  const ctx = new Context();
  t.after(() => ctx.fiber.dispose());
  const tools = new Map();
  ctx.provide('tools', { register(definition) { tools.set(definition.name, definition); return () => { tools.delete(definition.name); }; } });
  ctx.provide('agents', {});
  ctx.provide('subprocess', {});
  ctx.provide('museSource', { danmaku: async () => [] });
  await ctx.plugin(plugin, { remoteMode: 'off' }).await();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(tools.has('hongguo_danmaku'), false);
  assert.equal(tools.has('hongguo_download'), true);
});
