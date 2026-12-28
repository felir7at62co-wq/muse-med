/** Public-player title selection with simulated search pages and an isolated shared store. */
import assert from 'node:assert/strict';
import {test} from 'node:test';
import {setTimeout as sleep} from 'node:timers/promises';
import {startTestService} from './testing.mjs';

const member = {id: 'one'}, other = {id: 'two'};
const title = '剧场，雪后天晴', id = '7360000000000000101', second = '7360000000000000102';
const similar = {seriesId: '7360000000000000103', title: '剧场，雪后天晴之二', episodes: 128};
const drama = {seriesId: id, title, episodes: 45, accessible: 3};
const results = (...found) => ({state: 'ok', found, hasMore: false, page: 1});

async function fixture(t, options = {}) {
  const s = await startTestService({dramas: [drama, {...drama, seriesId: second}], ...options});
  t.after(s.close);
  s.engine.sourceMode = 'public';
  s.engine.search = async () => results(similar);
  return s;
}

async function settle(s, args, account = member) {
  let response = await s.jobs.start({account, ...args});
  for (let i = 0; i < 500 && ['queued', 'running'].includes(response.state); i++) {
    await sleep(10);
    response = s.jobs.get(account.id, response.job_id);
  }
  assert.ok(!['queued', 'running'].includes(response.state));
  return response;
}

test('a first search with a unique exact title uses the full official catalog even when the search count is too low', async t => {
  const s = await fixture(t, {dramas: [{...drama, accessible: 45}]});
  s.engine.search = async () => results(similar, {seriesId: id, title, episodes: 20});
  const job = await settle(s, {title});
  assert.deepEqual([job.state, job.series.id, job.requested, job.done, job.fetched], ['done', id, 45, 45, 45]);
  assert.equal(job.found.by, 'title');
  assert.equal(s.engine.calls.download.length, 45);
});

test('a successful search miss may use only the member’s own exact confirmed title and never shares it', async t => {
  const s = await fixture(t);
  const start = await settle(s, {series_id: id, episodes: [1, 2]});
  assert.equal(start.state, 'done');
  const again = await settle(s, {title, episodes: [1]});
  assert.deepEqual([again.found.source, again.series.id, again.reused, again.fetched], ['own_catalog', id, 1, 0]);
  const all = await settle(s, {title});
  assert.deepEqual([all.code, all.requested, all.reused, all.done, all.fetched], ['public_preview_only', 45, 2, 3, 1]);
  const miss = await settle(s, {title}, other);
  assert.equal(miss.code, 'title_not_exact');
  assert.deepEqual(miss.candidates.map(x => x.series_id), [similar.seriesId]);
  assert.equal(s.jobs.list(other.id).items.length, 0);
  assert.equal((await s.jobs.links(other.id, again.job_id)).code, 'not_found');
  assert.equal((await settle(s, {title: '雪后天晴'})).code, 'title_not_exact');
  assert.deepEqual(s.engine.calls.download.map(x => x.episodes), [[1], [2], [3]]);
});

test('a matching catalog row without a delivered personal episode cannot create a job', async t => {
  const s = await fixture(t);
  s.engine.search = async () => results();
  const closed = await settle(s, {series_id: id, episodes: [7]});
  assert.equal(closed.code, 'public_preview_only');
  await settle(s, {series_id: id, episodes: [1]}, other);
  assert.equal((await settle(s, {title})).code, 'title_not_found');
  assert.equal((await settle(s, {title, episodes: [1]}, other)).found.source, 'own_catalog');
  assert.equal(s.jobs.list(member.id).items.length, 1);
});

test('different series IDs with the same complete title require a choice even when search reports only one', async t => {
  const s = await fixture(t);
  await settle(s, {series_id: id, episodes: [1]});
  s.engine.search = async () => results({...drama, seriesId: second});
  const conflict = await settle(s, {title});
  assert.equal(conflict.code, 'title_ambiguous');
  assert.deepEqual(conflict.candidates.map(x => x.series_id).sort(), [id, second]);
  assert.equal(s.engine.calls.download.length, 1);
  assert.equal(s.jobs.list(member.id).items.length, 1);
});

test('two prior personal catalogs never silently choose a series when a search page misses both', async t => {
  const s = await fixture(t);
  for (const series_id of [id, second]) await settle(s, {series_id, episodes: [1]});
  const conflict = await settle(s, {title});
  assert.equal(conflict.code, 'title_ambiguous');
  assert.deepEqual(conflict.candidates.map(x => x.series_id).sort(), [id, second]);
  assert.equal(s.jobs.list(member.id).items.length, 2);
});

test('expired episodes are excluded independently of the search cache and housekeeping', async t => {
  const s = await fixture(t, {config: {retainMs: 120}});
  const done = await settle(s, {series_id: id, episodes: [2]});
  assert.equal(done.state, 'done');
  await sleep(160);
  assert.equal((await settle(s, {title})).code, 'title_not_exact');
  assert.equal(s.engine.calls.download.length, 1);
});

test('no history lookup after a search failure, closed gate or platform refusal', async t => {
  for (const status of [401, 403, 429, 444, 500]) {
    const s = await fixture(t);
    await settle(s, {series_id: id, episodes: [1]});
    s.engine.search = async () => ({state: 'failed', status, message: 'fixture',
      code: [403, 429, 444].includes(status) ? 'search_refused' : 'search_failed'});
    const failed = await settle(s, {title});
    assert.equal(failed.code, status === 500 ? 'search_failed' : 'search_refused');
    if (status !== 500) assert.equal((await settle(s, {title})).code, 'search_paused');
    assert.equal(s.jobs.list(member.id).items.length, 1);
    assert.equal(s.engine.calls.download.length, 1);
  }
});

test('a substituted catalog title stops before media and never yields links from a later job', async t => {
  const s = await fixture(t, {dramas: [{...drama, title: '另一部剧'}]});
  s.engine.search = async () => results(drama);
  const wrong = await settle(s, {title, episodes: [1]});
  assert.equal(wrong.code, 'title_not_exact');
  assert.equal(s.engine.calls.download.length, 0);
  assert.equal((await settle(s, {series_id: id, episodes: [1]}, other)).state, 'done');
  assert.equal((await s.jobs.links(member.id, wrong.job_id)).items.length, 0);
  assert.equal((await settle(s, {title, episodes: [1]})).code, 'title_not_exact');
  assert.equal(s.engine.calls.download.length, 1);
});

test('legacy selection is unchanged on a search miss', async t => {
  const s = await fixture(t);
  s.engine.sourceMode = 'legacy';
  await settle(s, {series_id: id, episodes: [1]});
  assert.equal((await settle(s, {title, episodes: [1]})).code, 'title_not_exact');
  assert.equal(s.jobs.list(member.id).items.length, 1);
});
