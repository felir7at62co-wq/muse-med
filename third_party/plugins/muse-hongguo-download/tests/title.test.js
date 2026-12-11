import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { apply, HongguoAppSearch, previewFacts, resolveTitle, TITLE_MAX_CHARS } from '../src/index.js';

const seen = '2026-12-10T08:00:00.000Z';
/** The data station service answering every name with `answer`. */
const lookup = (answer) => {
  const asked = [];
  return { asked, find: async (words) => { asked.push(words); return typeof answer === 'function' ? answer(words) : answer; } };
};
/** An App search of three pages answering page N with `answers[N - 1]`, or an empty last page. */
const searching = (...answers) => {
  const asked = [];
  return { asked, pages: 3, find: async (words, _signal, { page = 1 } = {}) => {
    asked.push(page === 1 ? words : `${words}#${page}`);
    return answers[page - 1] ?? found();
  } };
};
const rowsOf = rows => rows.map(([seriesId, title, episodes]) => ({ seriesId, title, ...(episodes ? { episodes } : {}) }));
const found = (...rows) => ({ state: 'ok', cached: false, hasMore: false, found: rowsOf(rows) });
const more = (...rows) => ({ state: 'ok', cached: false, hasMore: true, found: rowsOf(rows) });
const failed = { state: 'failed', code: 'search_failed', message: '红果搜索超时。' };
const refused = { state: 'failed', code: 'search_refused', status: 444, message: '红果搜索暂时用不了（HTTP 444）。' };

test('a name Hongguo search finds exactly once becomes that series ID, keeps the other arguments and skips the station', async () => {
  const appSearch = searching(more(['7713560409357175833', '爱会有天意', 85], ['7706048451624061977', '糯宝寻爹计', 62]));
  const titles = lookup({ state: 'ok', total: 0, found: [] });
  const resolved = await resolveTitle({ title: ' 《爱会有 天意》 ', episodes: [1, 2], mode: 'background' }, { appSearch, titles });
  assert.deepEqual(appSearch.asked, ['《爱会有 天意》']);
  assert.deepEqual(titles.asked, []);
  assert.deepEqual(resolved, { args: { episodes: [1, 2], mode: 'background', seriesIds: ['7713560409357175833'] },
    match: { requested: '《爱会有 天意》', source: 'hongguo_app_search', seriesId: '7713560409357175833', title: '爱会有天意', episodes: 85 } });
});

test('a request with series IDs passes unchanged and searches nothing', async () => {
  const appSearch = searching(), titles = lookup({ state: 'ok', total: 0, found: [] });
  assert.deepEqual(await resolveTitle({ seriesIds: ['123'], quality: 'auto' }, { appSearch, titles }), { args: { seriesIds: ['123'], quality: 'auto' } });
  assert.deepEqual([...appSearch.asked, ...titles.asked], []);
});

test('later pages are read only while no exact name has turned up, at most three', async () => {
  const second = searching(more(['1', '盲女归来']), more(['1', '盲女归来'], ['2', '盲女', 80]));
  assert.deepEqual((await resolveTitle({ title: '盲女' }, { appSearch: second })).args, { seriesIds: ['2'] });
  assert.deepEqual(second.asked, ['盲女', '盲女#2']);
  const three = searching(more(['1', '盲女归来']), more(['1', '盲女归来'], ['2', '盲女之心']), more(['3', '盲女传']));
  const capped = await resolveTitle({ title: '盲女' }, { appSearch: three, titles: lookup({ state: 'ok', total: 0, found: [] }) });
  assert.deepEqual(three.asked, ['盲女', '盲女#2', '盲女#3']);
  assert.equal(capped.result.code, 'title_not_exact');
  assert.deepEqual(capped.result.candidates.map(item => item.seriesId), ['1', '2', '3']);
  assert.match(capped.result.message, /^红果上现在找不到剧名完全一样的剧（搜了前 3 页），没有下载；下面是搜到的前 3 部.*请用户给更准的剧名或红果剧集页链接/);
  const one = searching(more(['1', '盲女归来']));
  await resolveTitle({ title: '盲女' }, { appSearch: { ...one, pages: 1 } });
  assert.deepEqual(one.asked, ['盲女']);
});

test('same-named, near-named and missing dramas from Hongguo search come back without downloading', async () => {
  const ambiguous = await resolveTitle({ title: '盲女' }, { appSearch: searching(found(['1', '盲女', 60], ['2', '盲女', 80], ['3', '盲女归来'])) });
  assert.equal(ambiguous.result.code, 'title_ambiguous');
  assert.deepEqual(ambiguous.result.candidates, [{ seriesId: '1', title: '盲女', episodes: 60 }, { seriesId: '2', title: '盲女', episodes: 80 }]);
  assert.match(ambiguous.result.message, /红果上有几部同名的剧，没有下载/);
  const many = Array.from({ length: 14 }, (_, index) => [String(index + 10), `盲女之${index}`]);
  const near = await resolveTitle({ title: '盲女' }, { appSearch: searching(found(...many)) });
  assert.equal(near.result.code, 'title_not_exact');
  assert.equal(near.result.candidates.length, 10);
  assert.deepEqual(near.result.candidates[0], { seriesId: '10', title: '盲女之0' });
  assert.match(near.result.message, /前 1 页.*前 10 部，按红果给的顺序/);
  const titles = lookup({ state: 'ok', total: 0, found: [] });
  const missing = await resolveTitle({ title: '盲女' }, { appSearch: searching(found()), titles });
  assert.equal(missing.result.code, 'title_not_found');
  assert.match(missing.result.message, /红果上现在搜不到叫这个名字的剧.*已经下架.*核对剧名.*剧集页链接/);
  assert.deepEqual(titles.asked, []);
});

test('when Hongguo search fails the station answers and the result keeps the search problem', async () => {
  const titles = lookup({ state: 'ok', total: 2, found: [
    { seriesId: '7550000000000000001', title: '《好一个 乖乖女》', episodes: 88, observedAt: seen },
    { seriesId: '7550000000000000002', title: '好一个乖乖女之重生', observedAt: seen },
  ] });
  const resolved = await resolveTitle({ title: '好一个乖乖女' }, { appSearch: searching(refused), titles });
  assert.deepEqual(resolved.match, { requested: '好一个乖乖女', source: 'data_station', search: { code: 'search_refused', message: refused.message, status: 444 },
    seriesId: '7550000000000000001', title: '《好一个 乖乖女》', episodes: 88, observedAt: seen });
  const same = lookup({ state: 'ok', total: 2, found: [{ seriesId: '1', title: '盲女', observedAt: seen }, { seriesId: '2', title: '盲女', observedAt: seen }] });
  const ambiguous = await resolveTitle({ title: '盲女' }, { appSearch: searching(failed), titles: same });
  assert.equal(ambiguous.result.code, 'title_ambiguous');
  assert.match(ambiguous.result.message, /^红果搜索超时。改查团队数据站：数据站里有几部同名的剧/);
  const near = lookup({ state: 'ok', total: 30, found: [{ seriesId: '3', title: '盲女归来', observedAt: seen }] });
  const partial = await resolveTitle({ title: '盲女' }, { appSearch: searching(failed), titles: near });
  assert.deepEqual([partial.result.code, partial.result.search.code], ['title_not_exact', 'search_failed']);
  assert.match(partial.result.message, /前 1 部（共 30 部）/);
  const few = lookup({ state: 'ok', total: 1, found: [{ seriesId: '3', title: '盲女归来', observedAt: seen }] });
  assert.doesNotMatch((await resolveTitle({ title: '盲女' }, { appSearch: searching(failed), titles: few })).result.message, /共/);
  const none = await resolveTitle({ title: '盲女' }, { appSearch: searching(failed), titles: lookup({ state: 'ok', total: 0, found: [] }) });
  assert.equal(none.result.code, 'title_not_found');
  assert.match(none.result.message, /只收上过红果榜单的剧/);
});

test('a refused later page keeps the names earlier pages found when the station has none', async () => {
  const titles = lookup({ state: 'ok', total: 0, found: [] });
  const stopped = await resolveTitle({ title: '盲女' }, { appSearch: searching(more(['1', '盲女归来']), refused), titles });
  assert.deepEqual(titles.asked, ['盲女']);
  assert.deepEqual([stopped.result.code, stopped.result.search.code, stopped.result.candidates.length], ['title_not_exact', 'search_refused', 1]);
  assert.match(stopped.result.message, /^红果搜索暂时用不了（HTTP 444）。数据站也没有收录。红果搜索前 1 页里没有剧名完全一样的剧/);
  const alone = await resolveTitle({ title: '盲女' }, { appSearch: searching(more(['1', '盲女归来']), failed) });
  assert.deepEqual([alone.result.code, alone.result.search.code], ['title_not_exact', 'search_failed']);
  assert.match(alone.result.message, /^红果搜索超时。红果搜索前 1 页/);
  const station = lookup({ state: 'ok', total: 1, found: [{ seriesId: '5', title: '盲女', observedAt: seen }] });
  assert.equal((await resolveTitle({ title: '盲女' }, { appSearch: searching(more(['1', '盲女归来']), refused), titles: station })).match.source, 'data_station');
});

test('a station failure after a search failure, and a deployment with neither, each say what to do next', async () => {
  const signedOut = await resolveTitle({ title: '爱会有天意' }, { appSearch: searching(failed), titles: lookup({ state: 'failed', reason: 'sign-in-required' }) });
  assert.deepEqual([signedOut.result.code, signedOut.result.reason], ['title_lookup_failed', 'sign-in-required']);
  assert.match(signedOut.result.message, /^红果搜索超时。.*数据站这次也查不了.*登录 Muse/);
  const down = await resolveTitle({ title: '爱会有天意' }, { appSearch: searching(failed), titles: lookup({ state: 'failed', reason: 'timeout' }) });
  assert.doesNotMatch(down.result.message, /登录/);
  const stopped = await resolveTitle({ title: '爱会有天意' }, { appSearch: searching(refused), titles: {} });
  assert.deepEqual([stopped.result.code, stopped.result.status], ['search_refused', 444]);
  assert.match(stopped.result.message, /HTTP 444.*也没接团队数据站/);
  for (const sources of [undefined, {}, { titles: null }]) {
    const result = (await resolveTitle({ title: '爱会有天意' }, sources)).result;
    assert.equal(result.code, 'search_unavailable');
    assert.match(result.message, /剧集页链接/);
  }
  const station = await resolveTitle({ title: '爱会有天意' }, { titles: lookup({ state: 'ok', total: 0, found: [] }) });
  assert.match(station.result.message, /^这里没有接红果搜索/);
});

test('the request names exactly one of series IDs and a drama name of bounded length', async () => {
  const appSearch = searching();
  for (const args of [{}, { seriesIds: ['1'], title: '盲女' }, { title: '   ' }, { title: 'x'.repeat(TITLE_MAX_CHARS + 1) }, { title: 7 }]) {
    assert.equal((await resolveTitle(args, { appSearch })).result.code, 'invalid_request', JSON.stringify(args));
  }
  assert.deepEqual(appSearch.asked, []);
});

test('both download tools search a drama name with the engine, report the drama, and offer the search to hongguo_search', async t => {
  const root = await mkdtemp(join(tmpdir(), 'muse-hongguo-title-')); t.after(() => rm(root, { recursive: true, force: true }));
  const tools = [], cleanup = [], provided = new Map();
  const agent = { id: 'session-title', session: { id: 'session-title', header: { cwd: root } } };
  const titles = lookup({ state: 'ok', total: 1, found: [{ seriesId: '9', title: '别的剧', observedAt: seen }] });
  apply({ get(name) { return name === 'museHongguoTitles' ? titles : name === 'sandboxPolicy' ? { resolve: () => ({ mode: 'read-only', workspaceRoot: root }) } : undefined; },
    provide(name, value) { provided.set(name, value); return () => provided.delete(name); },
    tools: { register(value) { tools.push(value); return () => {}; } }, agents: { requireInitiator() { return agent; }, get(id) { return id === agent.id ? agent : undefined; } },
    subprocess: { spawn() { throw new Error('Unexpected subprocess'); } }, effect(factory) { cleanup.push(factory()); } });
  t.after(() => Promise.all(cleanup.map(fn => fn())));
  const search = provided.get('hongguoAppSearch');
  assert.ok(search instanceof HongguoAppSearch);
  assert.equal(search.pages, 3);
  const asked = [];
  search.find = async (words) => { asked.push(words); return words === '公开剧' ? found(['123', '公开剧', 7]) : failed; };
  for (const tool of tools.slice(0, 2)) {
    assert.equal(tool.parameters.required, undefined);
    assert.equal(tool.parameters.properties.title.maxLength, TITLE_MAX_CHARS);
    assert.match(tool.description, /红果.*搜索按剧名找编号/);
  }
  assert.match(tools[1].description, /用户要下载红果上的剧/);
  assert.match(tools[1].description, /红果 App 搜索.*不登录.*搜索出错时改查团队数据站.*最多 3 页/);
  assert.match(tools[1].description, /有的剧每集本来只有三四十秒，属正常.*不绕过解锁、不付费、不用任何账号/);
  assert.doesNotMatch(tools[1].description, /只给每集开头一段/);
  const downloaded = await tools[1].execute({ title: '公开剧' }, { signal: new AbortController().signal });
  assert.equal(downloaded.code, 'file_access_denied');
  assert.deepEqual(downloaded.titleMatch, { requested: '公开剧', source: 'hongguo_app_search', seriesId: '123', title: '公开剧', episodes: 7 });
  const info = await tools[0].execute({ title: '找不到' }, { signal: new AbortController().signal });
  assert.deepEqual([info.code, info.search.code], ['title_not_exact', 'search_failed']);
  assert.deepEqual(titles.asked, ['找不到']);
  assert.equal((await tools[0].execute({}, { signal: new AbortController().signal })).code, 'invalid_request');
  assert.deepEqual(asked, ['公开剧', '找不到']);
});

test('the public and manifest modes offer no Hongguo search', async t => {
  for (const sourceMode of ['public', 'manifest']) {
    const provided = new Map(), cleanup = [];
    apply({ get: () => undefined, provide(name, value) { provided.set(name, value); return () => {}; },
      tools: { register() { return () => {}; } }, agents: {}, subprocess: {}, effect(factory) { cleanup.push(factory()); } }, { sourceMode });
    t.after(() => Promise.all(cleanup.map(fn => fn())));
    assert.equal(provided.size, 0, sourceMode);
  }
});

test('the package entry exports the search, name resolution and preview verdicts for a separate service', () => {
  assert.equal(typeof HongguoAppSearch, 'function');
  assert.equal(typeof resolveTitle, 'function');
  assert.equal(previewFacts({ title: '甲' }, []).notice, null);
});
