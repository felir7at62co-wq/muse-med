/** Streamed loader values resolve in both public page encodings, and a detail page needs only its own series fields. */
import test from 'node:test';
import assert from 'node:assert/strict';
import { IncompletePageError, parseDetail, routeData } from '../src/parser.js';
import { HongguoClient } from '../src/client.js';
import { readFileSync } from 'node:fs';

const origin = 'https://hongguoduanju.com';
const options = { seriesId: '123', sourceUrl: `${origin}/detail?series_id=123`, fetchedAt: '2026-12-10T03:30:00Z' };
const quoted = value => JSON.stringify(value).replaceAll('&', '&amp;').replaceAll('"', '&quot;');
const series = { isSuccess: true, recommendations: {}, seriesDetail: { series_id: '123', series_name: '样例', series_intro: '简介', episode_cnt: 80,
  tags: [], celebrities: [] }, seriesSocialInfo: { series_favorite_count: '1200', series_like_count: '900' } };
const initial = (data = series) => `<script>window._ROUTER_DATA = ${JSON.stringify({ loaderData: { detail_layout: {}, detail_page: data } })};</script>`;
const announce = (key, route = 'detail_page') => `<script async="" data-script-src="modern-run-window-fn" data-fn-name="mergeLoaderData" data-fn-args="${
  quoted([route, [{ key, routerDataFnName: 's', routerDataFnArgs: [JSON.stringify(route), JSON.stringify(key)] }]])}">runWindowFn();</script>`;
const resolved = (...args) => `<script async data-fn-name="r" data-script-src="modern-run-router-data-fn" data-fn-args='${quoted(args)}' suppressHydrationWarning>runRouterDataFn();</script>`;
const related = { isSuccess: true, videoList: [], relatedDramas: [{ series_id: '456', title: '推荐剧 & 续集' }] };
/** The detail page as Hongguo serves it since 2026-12-10: the recommendations value arrives in an `r` script after the document. */
const current = `<html><body>${initial()}${announce('recommendations')}</body></html>${resolved('detail_page', 'recommendations', related)}`;

test('the trimmed live detail page of 2026-12-10 and the same page in the earlier p-entry format both parse', () => {
  const live = { seriesId: '7703596559572667454', sourceUrl: `${origin}/detail?series_id=7703596559572667454`, fetchedAt: '2026-12-10T03:48:06Z' };
  for (const name of ['detail-page-2026-12-10.html', 'detail-page-before-2026-12-10.html']) {
    const html = readFileSync(new URL(`./fixtures/${name}`, import.meta.url), 'utf8');
    const drama = parseDetail(html, live);
    assert.deepEqual([drama.title, drama.episodeCount, drama.episodeStatus, drama.collection.value, drama.heat.value],
      ['灵葫仙缘：凡夫问道', 1000, '全1000集', 2748000, 71256931], name);
    assert.equal(routeData(html, 'detail_page').recommendations.relatedDramas[0].series_id, '7713639188150619161', name);
  }
});

test('a value in an r script resolves the key its mergeLoaderData entry announced', () => {
  const data = routeData(current, 'detail_page');
  assert.equal(data.recommendations.relatedDramas[0].series_id, '456');
  assert.equal(data.recommendations.relatedDramas[0].title, '推荐剧 & 续集');
  assert.equal(data.seriesDetail.series_name, '样例');
});

test('the current detail page parses its own series', () => {
  const drama = parseDetail(current, options);
  assert.equal(drama.seriesId, '123');
  assert.equal(drama.description, '简介');
  assert.equal(drama.episodeCount, 80);
  assert.equal(drama.collection.value, 1200);
});

test('an r script before its announcement leaves nothing pending', () => {
  const html = `${initial()}${resolved('detail_page', 'recommendations', related)}${announce('recommendations')}`;
  assert.equal(routeData(html, 'detail_page').recommendations.isSuccess, true);
});

test('a detail page whose recommendations never arrive still parses, while a full route read stays incomplete', () => {
  const html = `${initial()}${announce('recommendations')}`;
  assert.throws(() => routeData(html, 'detail_page'), IncompletePageError);
  assert.equal(parseDetail(html, options).title, '样例');
});

test('a detail page whose series fields are still streaming is incomplete', () => {
  const { seriesDetail, ...rest } = series;
  assert.throws(() => parseDetail(`${initial(rest)}${announce('seriesDetail')}`, options), IncompletePageError);
  const html = `${initial(rest)}${announce('seriesDetail')}${resolved('detail_page', 'seriesDetail', seriesDetail)}`;
  assert.equal(parseDetail(html, options).episodeCount, 80);
});

test('r scripts for another route or with other arguments resolve nothing', () => {
  for (const script of [resolved('rank_hot-drama/page', 'recommendations', related), resolved('detail_page', 'recommendations'),
    resolved('detail_page', 'recommendations', related, 'extra'), resolved('detail_page', 7, related)]) {
    assert.throws(() => routeData(`${initial()}${announce('recommendations')}${script}`, 'detail_page'), IncompletePageError);
  }
  const proto = routeData(`${initial()}${resolved('detail_page', '__proto__', { polluted: true })}`, 'detail_page');
  assert.equal(Object.getPrototypeOf(proto), Object.prototype);
  assert.equal(proto.polluted, undefined);
});

test('the client returns the current detail page on its first fetch', async () => {
  let fetches = 0;
  const client = new HongguoClient({ requestIntervalMs: 0 }, { fetch: async () => {
    fetches++;
    return new Response(current, { headers: { 'content-type': 'text/html' } });
  } });
  try {
    const result = await client.detail({ seriesId: '123' });
    assert.equal(result.episodeCount, 80);
    assert.equal(result.fromCache, false);
    assert.equal(fetches, 1);
  } finally { client.dispose(); }
});
