import test from 'node:test';
import assert from 'node:assert/strict';
import { apply } from '../src/index.js';

/** Register the tools with a context whose `hongguoAppSearch` service is `appSearch`. */
function searchTool(t, appSearch) {
  const definitions = [], cleanups = [];
  apply({ get: name => name === 'hongguoAppSearch' ? appSearch : undefined, tools: { register: definition => { definitions.push(definition); return () => {}; } },
    effect: factory => { cleanups.push(factory()); } }, { requestIntervalMs: 0 });
  t.after(() => { for (const cleanup of cleanups) cleanup(); });
  return definitions.find(definition => definition.name === 'hongguo_search');
}
const signal = () => new AbortController().signal;

test('hongguo_search answers from the download engine App search when it runs', async t => {
  const asked = [];
  t.mock.method(globalThis, 'fetch', async () => { throw new Error('official site must not be read'); });
  const tool = searchTool(t, { async find(words) { asked.push(words); return { state: 'ok', cached: false,
    found: Array.from({ length: 12 }, (_, index) => ({ seriesId: String(7713560409357175833n + BigInt(index)), title: `爱会有天意${index || ''}`, ...(index ? {} : { episodes: 85 }) })) }; } });
  assert.match(tool.description, /红果 App 搜索.*不登录/);
  const result = await tool.execute({ query: ' 爱会有天意 ', limit: 2, offset: 1 }, { signal: signal() });
  assert.deepEqual(asked, ['爱会有天意']);
  assert.equal(result.scope, 'hongguo_app_search_first_page');
  assert.equal(result.availableInWindow, 12);
  assert.deepEqual(result.items.map(item => [item.seriesId, item.title, item.episodeCount]), [['7713560409357175834', '爱会有天意1', null], ['7713560409357175835', '爱会有天意2', null]]);
  assert.deepEqual(result.items[0].collection, { raw: null, value: null, approximate: false, precisionStep: null });
  assert.equal(result.items[0].url, 'https://hongguoduanju.com/detail?series_id=7713560409357175834');
  assert.equal((await tool.execute({ query: '爱会有天意' }, { signal: signal() })).items[0].episodeCount, 85);
  await assert.rejects(tool.execute({ query: '爱', limit: 11 }, { signal: signal() }), /search limit/);
});

test('hongguo_search reads the official site, naming why, when the App search fails, and without the service', async t => {
  const official = JSON.stringify({ searchList: [{ doc_type: 23, video_data: { series_id: '123', series_title: '样例', favorite_text: '120万收藏' } }], totalCount: '1', pageNum: 1, totalPages: 1, hasMore: false });
  t.mock.method(globalThis, 'fetch', async () => new Response(official, { headers: { 'content-type': 'application/json' } }));
  const refused = searchTool(t, { async find() { return { state: 'failed', code: 'search_refused', status: 444, message: '红果现在拒绝我们服务器的搜索请求（HTTP 444）。' }; } });
  const fallback = await refused.execute({ query: '样例' }, { signal: signal() });
  assert.equal(fallback.scope, 'public_keyword_search_initial_window');
  assert.deepEqual(fallback.appSearch, { code: 'search_refused', message: '红果现在拒绝我们服务器的搜索请求（HTTP 444）。' });
  assert.equal(fallback.items[0].seriesId, '123');
  const without = await searchTool(t, undefined).execute({ query: '样例' }, { signal: signal() });
  assert.equal(without.scope, 'public_keyword_search_initial_window');
  assert.equal(without.appSearch, undefined);
  const long = await searchTool(t, { find() { throw new Error('too long for the App search'); } }).execute({ query: '样'.repeat(81) }, { signal: signal() });
  assert.equal(long.scope, 'public_keyword_search_initial_window');
});
