import test from 'node:test';
import assert from 'node:assert/strict';
import { HongguoAppSearch } from '../src/app-search.js';
import { resolveConfig } from '../src/config.js';

const page = (rows, more = false, cursor = null) => ({ success: true, channel: 'app', hasMore: more, cursor,
  results: rows.map(([id, title, episodes]) => ({ series_id: id, series_title: title, episode_count: episodes })) });

/** An engine whose search answers from `answer(words, page, cursor)`; each page sends one fake signed request through the hook. */
function engine(answer) {
  const asked = [];
  return { asked, load: () => ({
    requestJson: async (url, options, _deadline, signal) => {
      assert.equal(options.method, 'GET');
      assert.equal(signal.aborted, false);
      const value = answer(...url);
      if (value instanceof Error) throw value;
      return value;
    },
    async searchApp(words, { page: number, cursor, deadline, request }) {
      asked.push(number === 1 ? words : `${words}#${number}@${cursor?.passback}`);
      assert.ok(deadline > Date.now());
      return request({ url: [words, number, cursor], headers: {} }, deadline);
    },
  }) };
}

const signal = () => new AbortController().signal;
const config = overrides => resolveConfig({ titleSearchIntervalMs: 0, ...overrides });

test('a search returns the first page in Hongguo order and answers the same name from the cache', async () => {
  let now = 1000;
  const fake = engine(() => page([['7713560409357175833', '爱会有天意', 85], ['7706048451624061977', '糯宝寻爹计', 0]]));
  const search = new HongguoAppSearch(config({ titleSearchCacheMs: 60000 }), fake.load, () => now);
  assert.deepEqual(await search.find('爱会有天意', signal()), { state: 'ok', cached: false, page: 1, hasMore: false,
    found: [{ seriesId: '7713560409357175833', title: '爱会有天意', episodes: 85 }, { seriesId: '7706048451624061977', title: '糯宝寻爹计' }] });
  assert.equal((await search.find('《爱会有 天意》', signal())).cached, true);
  now += 60000;
  assert.equal((await search.find('爱会有天意', signal())).cached, false);
  assert.deepEqual(fake.asked, ['爱会有天意', '爱会有天意']);
});

test('pages without a drama of exactly that name are kept for titleSearchMissCacheMs, matched ones for titleSearchCacheMs', async () => {
  let now = 0;
  const fake = engine(words => page(words === '盲女' ? [['1', '盲女归来']] : [['2', words]]));
  const search = new HongguoAppSearch(config({ titleSearchCacheMs: 600000, titleSearchMissCacheMs: 60000 }), fake.load, () => now);
  const cached = async () => [(await search.find('盲女', signal())).cached, (await search.find('爱会有天意', signal())).cached];
  assert.deepEqual(await cached(), [false, false]);
  now = 59999;
  assert.deepEqual(await cached(), [true, true]);
  now = 60000;
  assert.deepEqual(await cached(), [false, true]);
  now = 599999;
  assert.deepEqual(await cached(), [false, true]);
  now = 600000;
  assert.deepEqual(await cached(), [true, false]);
  assert.deepEqual(fake.asked, ['盲女', '爱会有天意', '盲女', '盲女', '爱会有天意']);
});

test('later pages follow the cursor of the page before, are cached per page and stop at the last page', async () => {
  const fake = engine((words, number) => number < 3 ? page([[String(number), `${words}${number}`]], true, { passback: `p${number}` }) : page([['3', '末页']]));
  const search = new HongguoAppSearch(config(), fake.load);
  assert.equal(search.pages, 3);
  const second = await search.find('盲女', signal(), { page: 2 });
  assert.deepEqual(second, { state: 'ok', found: [{ seriesId: '2', title: '盲女2' }], page: 2, hasMore: true, cached: false });
  assert.deepEqual(fake.asked, ['盲女', '盲女#2@p1']);
  assert.equal((await search.find('盲女', signal(), { page: 1 })).cached, true);
  assert.deepEqual((await search.find('盲女', signal(), { page: 3 })).found, [{ seriesId: '3', title: '末页' }]);
  assert.deepEqual(fake.asked, ['盲女', '盲女#2@p1', '盲女#3@p2']);
  const short = new HongguoAppSearch(config(), engine(() => page([['9', '甲']])).load);
  assert.deepEqual(await short.find('甲', signal(), { page: 3 }), { state: 'ok', found: [], page: 3, hasMore: false, cached: false });
  assert.deepEqual(await short.find('甲', signal(), { page: 2 }), { state: 'ok', found: [], page: 2, hasMore: false, cached: true });
  for (const number of [0, 4, 1.5]) assert.throws(() => search.find('盲女', signal(), { page: number }), RangeError);
  assert.throws(() => new HongguoAppSearch(config({ titleSearchPages: 1 }), fake.load).find('盲女', signal(), { page: 2 }), /1–1/);
});

test('the cache keeps the most recent names up to its entry limit', async () => {
  const fake = engine(() => page([]));
  const search = new HongguoAppSearch(config({ titleSearchCacheEntries: 2 }), fake.load);
  for (const words of ['一', '二', '三', '一']) await search.find(words, signal());
  assert.deepEqual(fake.asked, ['一', '二', '三', '一']);
  assert.equal((await search.find('三', signal())).cached, true);
});

test('searches run one at a time with the configured gap between them', async () => {
  const fake = engine(() => page([]));
  const search = new HongguoAppSearch(config({ titleSearchIntervalMs: 60 }), fake.load);
  const started = Date.now();
  const times = await Promise.all(['甲', '乙', '丙'].map(words => search.find(words, signal()).then(() => Date.now() - started)));
  assert.deepEqual(fake.asked, ['甲', '乙', '丙']);
  assert.ok(times[1] >= 55 && times[2] >= 115, JSON.stringify(times));
});

test('a refusal pauses every search for the configured time and says so in plain words', async () => {
  let now = 0, refuse = true;
  const fake = engine(() => refuse ? Object.assign(new Error('App 片源请求失败（HTTP 444）'), { status: 444 }) : page([['1', '甲', 3]]));
  const search = new HongguoAppSearch(config({ titleSearchPauseMs: 600000 }), fake.load, () => now);
  const refused = await search.find('甲', signal());
  assert.deepEqual([refused.state, refused.code, refused.status], ['failed', 'search_refused', 444]);
  assert.equal(refused.message, '红果搜索暂时用不了（HTTP 444，红果拒绝了我们服务器的搜索请求），这不是这部剧的问题。为了不连累下载，约 10 分钟内不再向红果搜索。');
  refuse = false;
  now = 599000;
  assert.match((await search.find('乙', signal())).message, /约 1 分钟内/);
  assert.deepEqual(fake.asked, ['甲']);
  now = 600000;
  assert.equal((await search.find('乙', signal())).state, 'ok');
});

test('a rejected signature and a refused device registration also pause searches', async () => {
  const business = new HongguoAppSearch(config(), engine(() => Object.assign(new Error('App 搜索返回业务错误'), { code: 'APP_BUSINESS' })).load);
  const rejected = await business.find('甲', signal());
  assert.deepEqual([rejected.code, rejected.status], ['search_refused', undefined]);
  assert.match(rejected.message, /^红果搜索暂时用不了（红果不认这次搜索请求，可能是签名被拒）/);
  assert.equal((await business.find('乙', signal())).code, 'search_refused');
  const search = new HongguoAppSearch(config(), () => ({ requestJson() {}, async searchApp() {
    throw Object.assign(new Error('匿名播放设备注册失败'), { code: 'DEVICE_REGISTRATION_FAILED', registrationFailure: 'HTTP_429' });
  } }));
  assert.deepEqual(Object.values(await search.find('甲', signal())).slice(0, 3), ['failed', 'search_refused', 429]);
});

test('other failures name their reason without pausing', async () => {
  const errors = [Object.assign(new Error('x'), { code: 'APP_SCHEMA' }), Object.assign(new Error('x'), { status: 500 }),
    Object.assign(new Error('x'), { name: 'TimeoutError' }), Object.assign(new Error('x'), { code: 'DEVICE_REGISTRATION_FAILED', registrationFailure: 'TIMEOUT' }),
    new Error('socket hang up')];
  let next = 0;
  const search = new HongguoAppSearch(config(), engine(() => errors[next++]).load);
  const messages = [];
  for (const words of ['一', '二', '三', '四', '五']) {
    const result = await search.find(words, signal());
    assert.equal(result.code, 'search_failed');
    messages.push(result.message);
  }
  assert.deepEqual(messages, ['红果搜索的返回格式变了，下载引擎可能要更新。', '红果搜索请求失败（HTTP 500）。', '红果搜索超时。', '红果没有接受匿名播放设备的注册。', '连不上红果搜索。']);
  const older = new HongguoAppSearch(config(), () => ({ fetchEpisodeList() {} }));
  assert.deepEqual(await older.find('一', signal()), { state: 'failed', code: 'search_failed', message: '这份下载引擎没有带红果搜索。' });
});

test('a cancelled search stops waiting and does not ask Hongguo', async () => {
  const fake = engine(() => page([]));
  const search = new HongguoAppSearch(config({ titleSearchIntervalMs: 60000 }), fake.load);
  await search.find('一', signal());
  const controller = new AbortController();
  const waiting = search.find('二', controller.signal);
  controller.abort();
  await assert.rejects(waiting, { name: 'AbortError' });
  const aborted = new AbortController(); aborted.abort();
  await assert.rejects(new HongguoAppSearch(config(), fake.load).find('三', aborted.signal), { name: 'AbortError' });
  assert.deepEqual(fake.asked, ['一']);
});

test('search settings are validated with the other plugin settings', () => {
  const { titleSearchPages, titleSearchCacheMs, titleSearchMissCacheMs, titleSearchIntervalMs } = resolveConfig({});
  assert.deepEqual([titleSearchPages, titleSearchCacheMs, titleSearchMissCacheMs, titleSearchIntervalMs], [3, 86400000, 3600000, 5000]);
  assert.throws(() => resolveConfig({ titleSearchMissCacheMs: -1 }), /titleSearchMissCacheMs/);
  assert.throws(() => resolveConfig({ titleSearchPages: 4 }), /titleSearchPages/);
  assert.throws(() => resolveConfig({ titleSearchTimeoutMs: 10 }), /titleSearchTimeoutMs/);
  assert.throws(() => resolveConfig({ titleSearchCacheEntries: 0 }), /titleSearchCacheEntries/);
});
