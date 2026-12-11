import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {test} from 'node:test';
import {setTimeout as sleep} from 'node:timers/promises';
import {startTestService} from './testing.mjs';

const DRAMAS = [
  {seriesId: '7500000000000000001', title: '爱会有天意', episodes: 12},
  {seriesId: '7500000000000000002', title: '千山暮雪', episodes: 8},
  {seriesId: '7500000000000000003', title: '千山暮雪', episodes: 30},
  {seriesId: '7500000000000000004', title: '风雪尽头是良人', episodes: 20, accessible: 3, stated: index => 100 + index * 20, seconds: index => (index <= 3 ? 100 + index * 20 : 42.4)},
];
const ANA = {id: 'acct-ana', name: '安娜'}, BEN = {id: 'acct-ben', name: '阿本'};

async function settled(service, account, id) {
  for (let turn = 0; turn < 400; turn++) {
    const job = service.jobs.get(account.id, id);
    if (!['queued', 'running'].includes(job.state)) return job;
    await sleep(5);
  }
  throw new Error('job did not settle');
}

async function service(t, options = {}) {
  const started = await startTestService({dramas: DRAMAS, ...options});
  t.after(() => started.close());
  return started;
}

test('a drama name that matches exactly one drama downloads, and the receipt lists each episode with its real length', async t => {
  const s = await service(t);
  const opened = await s.jobs.start({account: ANA, title: '《爱会有天意》', episodes: [1, 2, 3]});
  assert.equal(opened.ok, true);
  assert.equal(opened.series.id, '7500000000000000001');
  assert.deepEqual({by: opened.found.by, title: opened.found.title, requested: opened.found.requested}, {by: 'title', title: '爱会有天意', requested: '《爱会有天意》'});
  const job = await settled(s, ANA, opened.job_id);
  assert.equal(job.state, 'done');
  assert.deepEqual([job.done, job.done_episodes, job.fetched, job.reused], [3, '1–3', 3, 0]);
  assert.deepEqual(job.episodes.map(episode => [episode.episode, episode.seconds]), [[1, 61], [2, 62], [3, 63]]);
});

test('a second request for stored episodes is served without asking Hongguo again', async t => {
  const s = await service(t);
  const first = await s.jobs.start({account: ANA, title: '爱会有天意', episodes: [1, 2, 3]});
  await settled(s, ANA, first.job_id);
  const before = {search: s.engine.calls.search.length, download: s.engine.calls.download.length, info: s.engine.calls.info.length};
  const second = await s.jobs.start({account: BEN, title: '爱会有天意', episodes: [2, 3]});
  assert.equal(second.state, 'done');
  assert.deepEqual([second.reused, second.fetched, second.done], [2, 0, 2]);
  assert.deepEqual({search: s.engine.calls.search.length, download: s.engine.calls.download.length, info: s.engine.calls.info.length}, before);
});

test('a later request downloads only the episodes that are not stored yet', async t => {
  const s = await service(t);
  await settled(s, ANA, (await s.jobs.start({account: ANA, series_id: '7500000000000000001', episodes: [1, 2, 3]})).job_id);
  const more = await s.jobs.start({account: BEN, series_id: '7500000000000000001', episodes: [2, 3, 4, 5]});
  const job = await settled(s, BEN, more.job_id);
  assert.deepEqual([job.state, job.reused, job.fetched], ['done', 2, 2]);
  assert.deepEqual(s.engine.calls.download.map(call => call.episodes), [[1, 2, 3], [4, 5]]);
});

test('two people who want the same drama at the same time share one download', async t => {
  const s = await service(t);
  const [a, b] = await Promise.all([s.jobs.start({account: ANA, series_id: '7500000000000000002'}), s.jobs.start({account: BEN, series_id: '7500000000000000002'})]);
  const [first, second] = await Promise.all([settled(s, ANA, a.job_id), settled(s, BEN, b.job_id)]);
  assert.deepEqual([first.state, second.state, first.done, second.done], ['done', 'done', 8, 8]);
  assert.deepEqual(s.engine.calls.download.map(call => call.episodes), [[1, 2, 3, 4, 5], [6, 7, 8]]);
  assert.equal(s.engine.calls.info.length, 1);
});

test('a name shared by several dramas, or matched by none, opens no job and returns the candidates', async t => {
  const s = await service(t);
  const same = await s.jobs.start({account: ANA, title: '千山暮雪'});
  assert.deepEqual([same.ok, same.code, same.candidates.map(item => item.episodes)], [false, 'title_ambiguous', [8, 30]]);
  const near = await s.jobs.start({account: ANA, title: '风雪'});
  assert.deepEqual([near.ok, near.code, near.candidates[0].title], [false, 'title_not_exact', '风雪尽头是良人']);
  const none = await s.jobs.start({account: ANA, title: '不存在的剧'});
  assert.deepEqual([none.ok, none.code], [false, 'title_not_found']);
  assert.equal(s.engine.calls.download.length, 0);
  assert.deepEqual(s.jobs.list(ANA.id).items, []);
});

test('the same name is searched once and then answered from the database', async t => {
  const s = await service(t);
  await s.jobs.start({account: ANA, title: '千山暮雪'});
  await s.jobs.start({account: BEN, title: '千山 暮雪'});
  assert.equal(s.engine.calls.search.length, 1);
});

test('a link or an ID opens a job without a search; a link from another site is refused', async t => {
  const s = await service(t);
  const byLink = await s.jobs.start({account: ANA, url: 'https://hongguoduanju.com/detail?series_id=7500000000000000001', episodes: [1]});
  assert.deepEqual([byLink.ok, byLink.series.id, byLink.found.by], [true, '7500000000000000001', 'url']);
  const player = await s.jobs.start({account: ANA, url: 'https://hongguoduanju.com/player/7500000000000000001/3', episodes: [1]});
  assert.equal(player.series.id, '7500000000000000001');
  const other = await s.jobs.start({account: ANA, url: 'https://example.com/detail?series_id=7500000000000000001'});
  assert.deepEqual([other.ok, other.code], [false, 'invalid_request']);
  const both = await s.jobs.start({account: ANA, title: '爱会有天意', series_id: '7500000000000000001'});
  assert.equal(both.code, 'invalid_request');
  assert.equal(s.engine.calls.search.length, 0);
});

test('when Hongguo refuses, the job stops where it is, the refusal is recorded, and nothing is retried', async t => {
  const s = await service(t, {gate: {pauseMs: 150}});
  await settled(s, ANA, (await s.jobs.start({account: ANA, series_id: '7500000000000000001', episodes: [1, 2]})).job_id);
  s.engine.failNext({ok: false, complete: false, code: 'source_unavailable', message: '红果未返回可用的完整分集片源', retryable: false,
    sourceFailures: [{source: 'app', code: 'HTTP_429'}]});
  const opened = await s.jobs.start({account: ANA, series_id: '7500000000000000001', episodes: [1, 2, 3, 4]});
  const job = await settled(s, ANA, opened.job_id);
  assert.deepEqual([job.state, job.code, job.done_episodes], ['refused', 'HTTP_429', '1–2']);
  assert.match(job.reason, /红果拒绝了我们服务器的请求（取播放地址，对方回 HTTP_429）/u);
  assert.equal(s.engine.calls.download.length, 2);
  const status = s.jobs.status();
  assert.equal(status.refusals.length, 1);
  assert.deepEqual([status.refusals[0].code, status.refusals[0].account_id, status.refusals[0].job_id], ['HTTP_429', ANA.id, opened.job_id]);
  assert.ok(status.gate.closedUntil > Date.now());

  // While the gate is closed a new job is accepted and waits; it sends nothing to Hongguo.
  const waiting = await s.jobs.start({account: BEN, series_id: '7500000000000000002', episodes: [1]});
  assert.equal(waiting.state, 'queued');
  assert.match(waiting.waiting_for, /红果刚拒绝过我们服务器的请求/u);
  await sleep(60);
  assert.equal(s.engine.calls.download.length, 2);
  const after = await settled(s, BEN, waiting.job_id);
  assert.equal(after.state, 'done');
  assert.equal(s.store.usage({accountId: ANA.id})[0].refusals, 1);
});

test('a media request answered with HTTP 403 is a refusal too', async t => {
  const s = await service(t, {gate: {pauseMs: 50}});
  s.engine.failNext({ok: false, complete: false, code: 'http_error', message: '媒体返回 HTTP 403', httpStatus: 403});
  const job = await settled(s, ANA, (await s.jobs.start({account: ANA, series_id: '7500000000000000002', episodes: [1]})).job_id);
  assert.deepEqual([job.state, job.code], ['refused', 'HTTP_403']);
  assert.match(job.reason, /下载视频/u);
});

test('a network failure resumes once; episodes the engine names as failed are reported and the rest is kept', async t => {
  const s = await service(t);
  s.engine.failNext({ok: false, complete: false, code: 'network', message: 'HTTPS 请求失败（ECONNRESET）'});
  const resumed = await settled(s, ANA, (await s.jobs.start({account: ANA, series_id: '7500000000000000002', episodes: [1, 2]})).job_id);
  assert.deepEqual([resumed.state, resumed.done], ['done', 2]);

  s.engine.failNext({ok: false, complete: false, code: 'source_unavailable', message: '第 4 集延后重试仍未取到片源，其余集已下载', retryable: true,
    failedEpisodes: [{seriesId: '7500000000000000002', episode: 4, code: 'source_unavailable'}]});
  const partial = await settled(s, ANA, (await s.jobs.start({account: ANA, series_id: '7500000000000000002', episodes: [3, 4, 5]})).job_id);
  assert.deepEqual([partial.state, partial.done_episodes, partial.failed.map(entry => entry.episode)], ['partial', '3、5', [4]]);
  assert.match(partial.reason, /第 4 集没下成/u);
});

test('an episode that came out shorter than Hongguo states is not delivered and is reported with both lengths', async t => {
  const s = await service(t);
  s.engine.failNext({ok: false, complete: false, code: 'shorter_than_stated', sourceStage: 'probe', retryable: false,
    message: '「千山暮雪」第 2 集红果标 180 秒，实际只拿到 42.4 秒，比标的短，可能没下全，这一集没有交付；未完成文件已清理，已下好的集照常保留。',
    failedEpisodes: [{seriesId: '7500000000000000002', episode: 2, code: 'shorter_than_stated', expectedDurationSeconds: 180, durationSeconds: 42.44},
      {seriesId: '7500000000000000002', episode: 3, code: 'source_unavailable'}]});
  const job = await settled(s, ANA, (await s.jobs.start({account: ANA, series_id: '7500000000000000002', episodes: [1, 2, 3]})).job_id);
  assert.deepEqual([job.state, job.done_episodes, s.engine.calls.download.map(call => call.episodes)], ['partial', '1', [[1, 2, 3], [1]]], 'the named episodes are not asked for again');
  assert.deepEqual(job.failed, [
    {episode: 2, code: 'shorter_than_stated', expected_seconds: 180, seconds: 42.44, reason: '红果标 180 秒，实际只拿到 42.4 秒，比标的短，可能没下全，这一集没有交付。'},
    {episode: 3, code: 'source_unavailable', reason: '这一集没下成（下载引擎报 source_unavailable）。'}]);
  assert.match(job.reason, /第 2–3 集没下成：红果标 180 秒/u);
  assert.equal(s.gate.status().closedUntil, null);
});

test('a drama Hongguo has taken down ends the job at once in plain words, with no second try and no pause', async t => {
  const s = await service(t);
  const gone = {ok: false, code: 'series_unavailable', sourceStage: 'catalog', retryable: false,
    message: '红果上现在找不到这部剧（seriesId 7500000000000000002）：红果自己的分集接口说它暂不可用，多半已经下架。'};
  s.engine.failNext(gone);
  const whole = await settled(s, ANA, (await s.jobs.start({account: ANA, series_id: '7500000000000000002'})).job_id);
  assert.deepEqual([whole.state, whole.code, s.engine.calls.info.length, s.engine.calls.download.length], ['failed', 'series_unavailable', 1, 0]);
  assert.match(whole.reason, /红果上现在找不到这部剧（series_id 7500000000000000002）/u);

  s.engine.failNext({...gone, complete: false});
  const some = await settled(s, ANA, (await s.jobs.start({account: ANA, series_id: '7500000000000000002', episodes: [1, 2]})).job_id);
  assert.deepEqual([some.state, some.code, s.engine.calls.download.length], ['failed', 'series_unavailable', 1], 'the batch is not tried a second time');
  assert.equal(s.gate.status().closedUntil, null);
  assert.deepEqual(s.store.refusals(), []);
});

test('links are time-limited, read only the asking account\'s job, and never outlive the episode', async t => {
  const s = await service(t);
  const job = await settled(s, ANA, (await s.jobs.start({account: ANA, series_id: '7500000000000000001', episodes: [1, 2]})).job_id);
  const links = await s.jobs.links(ANA.id, job.job_id, {ttl_sec: 600});
  assert.deepEqual([links.ok, links.items.length, links.missing], [true, 2, '']);
  assert.match(links.items[0].url, /^https:\/\/download\.test\/f\//u);
  assert.ok(links.items[0].expires_at <= Date.now() + 600000);
  const opened = s.storage.open(links.items[0].url.split('/f/')[1]);
  assert.equal((await readFile(opened.path, 'utf8')), '7500000000000000001/auto/1');
  assert.equal(s.storage.open(`${links.items[0].url.split('/f/')[1]}x`), null);
  const local = await s.jobs.links(ANA.id, job.job_id, {episodes: [2], loopback: true});
  assert.match(local.items[0].url, /^http:\/\/127\.0\.0\.1:1\/f\//u);
  assert.deepEqual([(await s.jobs.links(BEN.id, job.job_id)).code, s.jobs.get(BEN.id, job.job_id).code, s.jobs.stop(BEN.id, job.job_id).code], ['not_found', 'not_found', 'not_found']);
  assert.equal((await s.jobs.links(ANA.id, job.job_id, {episodes: [9]})).code, 'invalid_request');
});

test('episodes that are probably only an opening are named, and the job still completes', async t => {
  const s = await service(t, {config: {batchSize: 10}});
  const job = await settled(s, ANA, (await s.jobs.start({account: ANA, title: '风雪尽头是良人'})).job_id);
  assert.deepEqual([job.state, job.done, job.preview_suspected_episodes], ['done', 20, '4–20']);
  assert.match(job.preview_notice, /第 4–20 集（共 17 集）.*很可能只拿到每集开头一段/u);
  assert.deepEqual(job.episodes.slice(2, 4).map(episode => [episode.episode, episode.seconds, episode.expected_seconds, episode.preview_suspected]), [[3, 160, 160, false], [4, 42.4, 180, true]]);
  const links = await s.jobs.links(ANA.id, job.job_id, {episodes: [3, 4]});
  assert.deepEqual(links.items.map(item => item.preview_suspected), [false, true]);
});

test('stopping a job keeps what is stored and ends the download when nobody else wants it', async t => {
  const s = await service(t, {gate: {perMinute: 600}});
  const opened = await s.jobs.start({account: ANA, series_id: '7500000000000000003'});
  await sleep(250);
  const stopped = s.jobs.stop(ANA.id, opened.job_id);
  assert.equal(stopped.state, 'stopped');
  await sleep(150);
  const calls = s.engine.calls.download.length;
  await sleep(250);
  assert.equal(s.engine.calls.download.length, calls);
  assert.equal(s.jobs.status().downloading.length, 0);
});

test('the daily limit ends a job with what it has and says so', async t => {
  const s = await service(t, {config: {dailyEpisodes: 3}});
  const job = await settled(s, ANA, (await s.jobs.start({account: ANA, series_id: '7500000000000000001', episodes: [1, 2, 3, 4, 5]})).job_id);
  assert.deepEqual([job.state, job.code, job.done_episodes], ['partial', 'daily_limit', '1–3']);
  assert.match(job.reason, /今天的下载上限（3 集）用完了/u);
});

test('cloud production starts before members, and members before tests', async t => {
  const s = await service(t, {gate: {perMinute: 6000}});
  const blocker = await s.jobs.start({account: ANA, series_id: '7500000000000000003', episodes: [1, 2, 3]});
  const test1 = await s.jobs.start({account: ANA, series_id: '7500000000000000001', episodes: [1], client: 'test'});
  const member = await s.jobs.start({account: BEN, series_id: '7500000000000000002', episodes: [1], client: 'mcp'});
  const cloud = await s.jobs.start({account: BEN, series_id: '7500000000000000004', episodes: [1], client: 'cloud'});
  await Promise.all([settled(s, ANA, blocker.job_id), settled(s, ANA, test1.job_id), settled(s, BEN, member.job_id), settled(s, BEN, cloud.job_id)]);
  assert.deepEqual(s.engine.calls.download.map(call => call.seriesId.slice(-1)), ['3', '4', '2', '1']);
});

test('usage is counted per person, and a restart marks unfinished jobs without restarting them', async t => {
  const s = await service(t);
  await settled(s, ANA, (await s.jobs.start({account: ANA, series_id: '7500000000000000001', episodes: [1, 2, 3]})).job_id);
  await settled(s, BEN, (await s.jobs.start({account: BEN, series_id: '7500000000000000001', episodes: [1, 2, 3, 4]})).job_id);
  const usage = Object.fromEntries(s.store.usage().map(row => [row.account_id, row]));
  assert.deepEqual([usage[ANA.id].episodes_fetched, usage[ANA.id].episodes_reused, usage[ANA.id].account_name], [3, 0, '安娜']);
  assert.deepEqual([usage[BEN.id].episodes_fetched, usage[BEN.id].episodes_reused, usage[BEN.id].jobs], [1, 3, 1]);
  assert.ok(usage[ANA.id].bytes_fetched > 0);

  s.store.createJob({id: 'dl-000000000000000000000001', account_id: ANA.id, client: 'mcp', tier: 1, series_id: '7500000000000000002', title: '千山暮雪',
    quality: 'auto', episodes: [1], state: 'running'});
  s.jobs.recover();
  const job = s.jobs.get(ANA.id, 'dl-000000000000000000000001');
  assert.equal(job.state, 'interrupted');
  assert.equal(s.engine.calls.download.some(call => call.seriesId === '7500000000000000002'), false);
});
