/** A full-series request spans server calendar days. All sources and time changes are local fixtures. */
import assert from 'node:assert/strict';
import {test} from 'node:test';
import {setTimeout as sleep} from 'node:timers/promises';
import {startTestService} from './testing.mjs';

const member = {id: 'member'}, other = {id: 'other'};
const series = '7500000000000000062';

async function settle(jobs, request) {
  const started = await jobs.start(request);
  assert.equal(started.ok, true);
  for (let i = 0; i < 400; i++) {
    const current = jobs.get(request.account.id, started.job_id);
    if (!['running', 'queued'].includes(current.state)) return current;
    await sleep(10);
  }
  assert.fail('job did not settle');
}

for (const total of [45, 62]) {
  test(`omitting episodes requests all ${total}, returns only stored links and resumes on a new request`, async t => {
    const at = new Date(2026, 0, 12, 12);
    const {jobs, engine, close} = await startTestService({now: () => at.getTime(), config: {dailyEpisodes: 20},
      dramas: [{seriesId: series, title: '合成限额样本', episodes: total}, {seriesId: '98765', title: '另一个样本', episodes: 3}]});
    t.after(close);
    let previous;
    for (let stored = 0; stored < total; stored += 20) {
      assert.equal(jobs.status().stored_today, 0);
      if (previous) assert.equal(jobs.get(member.id, previous.job_id).state, 'partial');
      const job = await settle(jobs, {account: member, series_id: series, quality: 'auto'});
      const end = Math.min(stored + 20, total);
      assert.deepEqual([job.requested, job.series.episode_count, job.reused, job.fetched, job.done],
        [total, total, stored, end - stored, end]);
      assert.deepEqual([job.state, job.code], end === total ? ['done', undefined] : ['partial', 'daily_limit']);
      assert.deepEqual(job.failed, [], 'unattempted episodes are missing, not media failures');
      const links = await jobs.links(member.id, job.job_id);
      assert.deepEqual(links.items.map(item => item.episode), Array.from({length: end}, (_, i) => i + 1));
      assert.equal(links.missing, end === total ? '' : `${end + 1}–${total}`);
      assert.equal(jobs.status().stored_today, end - stored);
      if (stored === 0) {
        assert.equal((await jobs.links(other.id, job.job_id)).code, 'not_found');
        const cached = await settle(jobs, {account: other, series_id: series, episodes: [1, 20]});
        assert.deepEqual([cached.state, cached.reused, cached.fetched], ['done', 2, 0]);
        const second = await settle(jobs, {account: other, series_id: '98765', episodes: [1]});
        assert.deepEqual([second.state, second.code, second.done], ['failed', 'daily_limit', 0]);
        assert.equal(jobs.status().stored_today, 20);
      }
      previous = job;
      at.setDate(at.getDate() + 1);
    }
    assert.deepEqual(engine.calls.download.flatMap(call => call.episodes), Array.from({length: total}, (_, i) => i + 1));
  });
}

test('an isolated node rejects before a search, job creation or upstream call', async t => {
  const {jobs, engine, close} = await startTestService({config: {dramaNetwork: false}});
  t.after(close);
  assert.equal(jobs.status().drama_network, false);
  for (const query of [{title: '测试'}, {series_id: series}, {url: `https://www.hongguoduanju.com/player/${series}`}]) {
    assert.equal((await jobs.start({account: member, ...query})).code, 'drama_offline');
  }
  assert.deepEqual(jobs.list(member.id).items, []);
  assert.deepEqual(engine.calls, {search: [], info: [], download: []});
});

test('a later daily limit preserves actual episode failures separately from unattempted episodes', async t => {
  const {jobs, engine, close} = await startTestService({dramas: [{seriesId: series, title: '混合错误', episodes: 24}], config: {dailyEpisodes: 20}});
  t.after(close);
  engine.failNext({ok: false, code: 'source_unavailable', message: '测试片段未开放',
    failedEpisodes: [{seriesId: series, episode: 2, code: 'source_unavailable'}]});
  const job = await settle(jobs, {account: member, series_id: series, episodes: Array.from({length: 24}, (_, i) => i + 1)});
  assert.deepEqual([job.state, job.code, job.done], ['partial', 'daily_limit', 20]);
  assert.deepEqual(job.failed.map(item => [item.episode, item.code]), [[2, 'source_unavailable']]);
  assert.equal((await jobs.links(member.id, job.job_id)).missing, '2、22–24');
});

test('zero daily total allows consecutive whole dramas, repeat tasks and owner-only pagination in one day', async t => {
  let now = new Date(2026, 0, 12, 12).getTime();
  const dramas = [45, 62, 83].map((episodes, i) => ({seriesId: String(87001 + i), title: '不限量合成片' + i, episodes}));
  const {jobs, engine, close} = await startTestService({now: () => now, config: {dailyEpisodes: 0}, dramas});
  t.after(close);
  assert.equal(jobs.status().daily_limit, null);
  for (const item of dramas) {
    now++;
    const job = await settle(jobs, {account: member, series_id: item.seriesId});
    const links = await jobs.links(member.id, job.job_id);
    assert.deepEqual([job.state, job.requested, job.fetched, job.done, job.failed, links.items.length, links.missing],
      ['done', item.episodes, item.episodes, item.episodes, [], item.episodes, '']);
    assert.deepEqual(links.items.map(link => link.episode), Array.from({length: item.episodes}, (_, i) => i + 1));
  }
  for (let i = 0; i < 22; i++) {
    now++;
    const repeated = await settle(jobs, {account: member, series_id: dramas[2].seriesId});
    assert.deepEqual([repeated.state, repeated.reused, repeated.fetched], ['done', 83, 0]);
  }
  assert.equal(jobs.status().stored_today, 190);
  assert.equal(engine.calls.download.flatMap(x => x.episodes).length, 190);
  const first = jobs.list(member.id);
  assert.equal(first.items.length, 20);
  assert.ok(first.next);
  assert.equal(jobs.list(member.id, {cursor: first.next}).items.length, 5);
  assert.equal(jobs.list(other.id).items.length, 0);
});
