import assert from 'node:assert/strict';
import {mkdtemp, rm, stat} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {test} from 'node:test';
import {networkFailure, refusalOf, refusalText, searchRefusal} from './refusal.mjs';
import {openStore} from './store.mjs';

const episode = (index, extra = {}) => ({seriesId: '7500', quality: 'auto', index, key: `hongguo/7500/auto/${String(index).padStart(4, '0')}.mp4`, bytes: 1000,
  sha256: 'a'.repeat(64), seconds: 61.5, expectedSeconds: null, width: 720, height: 1280, codec: 'h264', webAvailable: index <= 3, engine: 'e@1', expiresAt: 10_000, ...extra});
const job = (id, accountId, extra = {}) => ({id, account_id: accountId, account_name: accountId === 'ana' ? '安娜' : null, client: 'mcp', tier: 1, series_id: '7500',
  title: '爱会有天意', quality: 'auto', episodes: [1, 2], found: {by: 'series_id'}, state: 'done', ...extra});

test('the database file is private, and an episode exists once per drama, quality and number until its time is over', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'mdl-store-'));
  t.after(() => rm(directory, {recursive: true, force: true}));
  let clock = 1000;
  const store = openStore(join(directory, 'data', 'download.sqlite'), {now: () => clock});
  t.after(() => store.close());
  assert.equal((await stat(join(directory, 'data', 'download.sqlite'))).mode & 0o777, 0o600);
  assert.equal((await stat(join(directory, 'data'))).mode & 0o777, 0o700);

  store.putEpisode(episode(1));
  store.putEpisode(episode(1, {bytes: 2000}));
  store.putEpisode(episode(2, {expiresAt: 5000}));
  store.putEpisode(episode(1, {quality: '1080p', key: 'hongguo/7500/1080p/0001.mp4'}));
  assert.deepEqual(store.episodes('7500', 'auto').map(row => [row.idx, row.bytes, row.web_available]), [[1, 2000, true], [2, 1000, true]]);
  assert.deepEqual({...store.storedTotals()}, {episodes: 3, bytes: 4000, series: 1});
  assert.equal(store.storedSince(1000), 3);
  clock = 6000;
  assert.deepEqual(store.episodes('7500', 'auto').map(row => row.idx), [1]);
  assert.deepEqual(store.expiredEpisodes().map(row => row.idx), [2]);
  store.dropEpisode('7500', 'auto', 2);
  assert.deepEqual(store.expiredEpisodes(), []);
  assert.equal(store.anyEpisode().series_id, '7500');
});

test('a catalog fills in what a search did not know and never erases it', () => {
  const store = openStore(':memory:');
  store.saveSeries({seriesId: '7500', title: '爱会有天意', episodeCount: 80});
  store.saveSeries({seriesId: '7500', title: '爱会有天意', accessibleEpisodeCount: 10});
  const {title, episode_count: count, accessible_count: open} = store.series('7500');
  assert.deepEqual([title, count, open], ['爱会有天意', 80, 10]);
  assert.equal(store.series('1'), null);
  store.close();
});

test('jobs page newest first for their owner, and usage adds up per person with refused searches', () => {
  let clock = 0;
  const store = openStore(':memory:', {now: () => ++clock});
  for (let index = 1; index <= 5; index++) store.createJob(job(`dl-${index}`, 'ana', {fetched: 2, bytes_fetched: 2000}));
  store.createJob(job('dl-ben', 'ben', {reused: 2, state: 'queued'}));
  const firstPage = store.jobs({accountId: 'ana', limit: 2});
  assert.deepEqual(firstPage.map(row => row.id), ['dl-5', 'dl-4']);
  assert.deepEqual(store.jobs({accountId: 'ana', limit: 2, before: firstPage[1].created_at}).map(row => row.id), ['dl-3', 'dl-2']);
  assert.deepEqual(store.jobs({accountId: 'ben', state: 'done'}), []);
  assert.deepEqual(store.openJobs().map(row => row.id), ['dl-ben']);
  assert.deepEqual(store.updateJob('dl-ben', {state: 'refused', refusals: 1, failed: [{episode: 2}], ignored: 'x'}).failed, [{episode: 2}]);

  store.addRefusal({stage: '按剧名搜索', code: 'HTTP_429', status: 429, accountId: 'ana', message: 'x'});
  store.addRefusal({stage: '按剧名搜索', code: 'HTTP_429', status: 429, accountId: 'cat', message: 'x'});
  store.addRefusal({stage: '取播放地址', code: 'HTTP_429', jobId: 'dl-ben', accountId: 'ben', message: 'x'});
  const usage = Object.fromEntries(store.usage().map(row => [row.account_id, row]));
  assert.deepEqual([usage.ana.jobs, usage.ana.series, usage.ana.episodes_fetched, usage.ana.bytes_fetched, usage.ana.refusals, usage.ana.account_name], [5, 1, 10, 10000, 1, '安娜']);
  assert.deepEqual([usage.ben.episodes_reused, usage.ben.refusals], [2, 1]);
  assert.deepEqual([usage.cat.jobs, usage.cat.refusals], [0, 1]);
  assert.deepEqual(store.usage({accountId: 'ben'}).map(row => row.account_id), ['ben']);
  assert.equal(store.usageJobs({accountId: 'ana'}).length, 5);
  assert.equal(store.refusals().length, 3);
  store.close();
});

test('a searched name is answered from the database for a day and dropped afterwards', () => {
  let clock = 0;
  const store = openStore(':memory:', {now: () => clock});
  const page = {found: [{seriesId: '7500', title: '爱会有天意'}], hasMore: false};
  store.saveTitle('爱会有天意', 1, page);
  clock = 86_399_999;
  assert.deepEqual(store.title('爱会有天意', 1, 86_400_000), {...page, ageMs: 86_399_999});
  assert.equal(store.title('爱会有天意', 2, 86_400_000), null);
  clock = 86_400_001;
  assert.equal(store.title('爱会有天意', 1, 86_400_000), null);
  store.dropOldTitles(86_400_000);
  assert.equal(store.title('爱会有天意', 1, Infinity), null);
  store.close();
});

test('a refusal is an answer about this server; everything else is not', () => {
  const failed = extra => ({ok: false, complete: false, ...extra});
  assert.deepEqual(refusalOf(failed({code: 'http_error', httpStatus: 429, sourceStage: 'catalog'})), {stage: '读剧集目录', code: 'HTTP_429', status: 429});
  assert.deepEqual(refusalOf(failed({code: 'http_error', httpStatus: 444})), {stage: '下载视频', code: 'HTTP_444', status: 444});
  assert.deepEqual(refusalOf(failed({code: 'source_unavailable', sourceFailures: [{code: 'EMPTY'}, {code: 'DEVICE_REJECTED'}]})), {stage: '取播放地址', code: 'DEVICE_REJECTED'});
  assert.deepEqual(refusalOf(failed({code: 'source_unavailable', sourceFailures: [{code: 'DEVICE_REGISTRATION_FAILED', registrationFailure: 'HTTP_403'}]})).code, 'DEVICE_REGISTRATION_FAILED');
  for (const other of [failed({code: 'http_error', httpStatus: 404}), failed({code: 'http_error', httpStatus: 503}), failed({code: 'source_unavailable', sourceFailures: [{code: 'EMPTY'}]}),
    failed({code: 'network'}), {ok: true}, null]) assert.equal(refusalOf(other), null);
  assert.deepEqual(searchRefusal({state: 'failed', code: 'search_refused', status: 429}), {stage: '按剧名搜索', code: 'HTTP_429', status: 429});
  assert.equal(searchRefusal({state: 'failed', code: 'search_failed', status: 500}), null);
  assert.deepEqual([networkFailure(failed({code: 'network'})), networkFailure(failed({code: 'incomplete_media'})), networkFailure(failed({code: 'http_error', httpStatus: 429}))], [true, true, false]);
  assert.match(refusalText({stage: '下载视频', code: 'HTTP_403'}, 1800000), /没有重试；接下来约 30 分钟服务器不再向红果发请求/u);
});
