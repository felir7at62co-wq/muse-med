import assert from 'node:assert/strict';
import {test} from 'node:test';
import {setTimeout as sleep} from 'node:timers/promises';
import {startTestService} from './testing.mjs';
import {seriesIdFromUrl} from './titles.mjs';

const DRAMAS = [
  {seriesId: '7500000000000000001', title: '爱会有天意', episodes: 12},
  {seriesId: '7500000000000000002', title: '爱会有天意2', episodes: 8},
];
const ANA = {id: 'acct-ana'};

async function service(t, options = {}) {
  const started = await startTestService({dramas: DRAMAS, ...options});
  t.after(() => started.close());
  return started;
}

test('only Hongguo series page links carry a series ID', () => {
  assert.equal(seriesIdFromUrl(' https://hongguoduanju.com/detail?series_id=7500000000000000001 '), '7500000000000000001');
  assert.equal(seriesIdFromUrl('https://www.hongguoduanju.com/player/7500000000000000001'), '7500000000000000001');
  assert.equal(seriesIdFromUrl('https://hongguoduanju.com/player/7500000000000000001/12/'), '7500000000000000001');
  for (const other of ['https://hongguoduanju.com.evil.example/detail?series_id=1', 'https://hongguoduanju.com/detail?id=1', 'https://hongguoduanju.com/player/abc',
    'ftp://hongguoduanju.com/player/1', '爱会有天意', '']) assert.equal(seriesIdFromUrl(other), null);
});

// Different public series can differ by just one internal punctuation mark. No remote requests here.
const original = {seriesId: '8000000000000000011', title: '合成短剧：标点测试', episodes: 48};
const other = {seriesId: '8000000000000000022', title: '合成短剧，标点测试', episodes: 24};

test('punctuation-only near matches never open a job or mask the requested work in the cache', async t => {
  const s = await service(t, {dramas: [other]});
  const answer = await s.jobs.start({account: ANA, title: original.title, episodes: [1]});
  assert.equal(answer.code, 'title_not_exact');
  assert.equal(answer.candidates[0].series_id, other.seriesId);
  assert.deepEqual(s.jobs.list(ANA.id).items, []);
  assert.equal(s.engine.calls.download.length, 0);
  assert.equal(s.engine.calls.info.length, 0);
});

test('the exact title wins across punctuation variants, including a requested second page', async t => {
  const s = await service(t, {dramas: [other, original], maxPages: 2, pageSize: 1});
  const result = await s.jobs.start({account: ANA, title: '《合成短剧: 标点测试》', pages: 2, episodes: [1]});
  assert.equal(result.series?.id, original.seriesId);
  assert.equal(result.found.pages_read, 2);
  const again = await s.jobs.start({account: ANA, title: original.title, pages: 2, episodes: [1]});
  assert.equal(again.series?.id, original.seriesId);
  assert.equal(s.engine.calls.search.length, 2);
  const alternate = await s.jobs.start({account: ANA, title: other.title, episodes: [1]});
  assert.equal(alternate.series?.id, other.seriesId);
  assert.equal(s.engine.calls.search.length, 3);
});

test('one literal match wins on a shared search page and duplicate literal titles still need an ID', async t => {
  const s = await service(t, {dramas: [other, original]});
  assert.equal((await s.jobs.start({account: ANA, title: original.title, episodes: [1]})).series?.id, original.seriesId);
  const duplicate = await service(t, {dramas: [original, {...original, seriesId: '777'}]});
  assert.equal((await duplicate.jobs.start({account: ANA, title: original.title, episodes: [1]})).code, 'title_ambiguous');
});

test('a name with other dramas around it still downloads when exactly one drama has that name', async t => {
  const s = await service(t);
  const opened = await s.jobs.start({account: ANA, title: '爱会有天意', episodes: [1]});
  assert.deepEqual([opened.ok, opened.series.id, opened.found.pages_read], [true, '7500000000000000001', 1]);
});

test('a later result page is read only when asked for, only while no exact name has turned up, and only up to the configured page', async t => {
  const s = await service(t, {maxPages: 2, pageSize: 1});
  const one = await s.jobs.start({account: ANA, title: '天意'});
  assert.deepEqual([one.code, one.candidates, one.pages_read], ['title_not_exact', [{series_id: '7500000000000000001', title: '爱会有天意', episodes: 12}], 1]);
  assert.match(one.reason, /用它的 series_id 再调用/u);
  const two = await s.jobs.start({account: ANA, title: '天意', pages: 2});
  assert.deepEqual([two.code, two.candidates.length, two.pages_read, s.engine.calls.search.map(call => call.page)], ['title_not_exact', 2, 2, [1, 2]]);
  assert.equal((await s.jobs.start({account: ANA, title: '天意', pages: 3})).code, 'invalid_request');
  assert.equal((await s.jobs.start({account: ANA, title: '天意', pages: 0})).code, 'invalid_request');
  const exact = await s.jobs.start({account: ANA, title: '爱会有天意', pages: 2, episodes: [1]});
  assert.deepEqual([exact.ok, exact.found.pages_read, s.engine.calls.search.map(call => call.page)], [true, 1, [1, 2, 1]], 'an exact name on the first page stops there');
});

test('a refused search opens no job, closes the gate for downloads too, and is recorded for the person who searched', async t => {
  const s = await service(t, {gate: {pauseMs: 120}});
  s.engine.failNext({state: 'failed', code: 'search_refused', status: 429, message: '红果现在拒绝我们服务器的搜索请求（HTTP 429）。'});
  const refused = await s.jobs.start({account: ANA, title: '爱会有天意'});
  assert.deepEqual([refused.ok, refused.code], [false, 'search_refused']);
  assert.ok(s.gate.status().closedUntil > Date.now());
  assert.deepEqual(s.store.refusals().map(row => [row.stage, row.code, row.account_id, row.job_id]), [['按剧名搜索', 'HTTP_429', ANA.id, null]]);
  assert.equal(s.store.usage({accountId: ANA.id})[0].refusals, 1);

  // While the gate is closed another name is not searched at all.
  const paused = await s.jobs.start({account: ANA, title: '爱会有天意2'});
  assert.deepEqual([paused.ok, paused.code, s.engine.calls.search.length], [false, 'search_paused', 1]);
  assert.match(paused.reason, /红果刚拒绝过我们服务器的请求/u);
  await sleep(130);
  assert.equal((await s.jobs.start({account: ANA, title: '爱会有天意2', episodes: [1]})).ok, true);
});

test('a search that fails for another reason is reported and closes nothing', async t => {
  const s = await service(t);
  s.engine.failNext({state: 'failed', code: 'search_failed', message: '红果搜索超时。'});
  const failed = await s.jobs.start({account: ANA, title: '爱会有天意'});
  assert.deepEqual([failed.ok, failed.code, s.gate.status().closedUntil, s.store.refusals().length], [false, 'search_failed', null, 0]);
  assert.equal((await s.jobs.start({account: ANA, title: '爱会有天意', episodes: [1]})).ok, true);
});

test('a name no drama has exactly is searched again after an hour, a name one drama has only after a day', async t => {
  let clock = Date.parse('2026-12-11T12:00:00Z');
  const s = await service(t, {now: () => clock});
  const names = () => s.engine.calls.search.map(call => call.name);
  await s.jobs.start({account: ANA, title: '天意'});
  await s.jobs.start({account: ANA, title: '爱会有天意2', episodes: [1]});
  clock += 59 * 60000;
  await s.jobs.start({account: ANA, title: '天意'});
  assert.deepEqual(names(), ['天意', '爱会有天意2'], 'within the hour both answers come from the database');
  clock += 2 * 60000;
  await s.jobs.start({account: ANA, title: '天意'});
  await s.jobs.start({account: ANA, title: '爱会有天意2', episodes: [1]});
  assert.deepEqual(names(), ['天意', '爱会有天意2', '天意']);
  clock += 24 * 3600000;
  await s.jobs.start({account: ANA, title: '爱会有天意2', episodes: [1]});
  assert.deepEqual(names(), ['天意', '爱会有天意2', '天意', '爱会有天意2']);
});
