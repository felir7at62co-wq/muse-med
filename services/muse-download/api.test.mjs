import assert from 'node:assert/strict';
import {mkdtemp, rm, stat} from 'node:fs/promises';
import {request} from 'node:http';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {test} from 'node:test';
import {setTimeout as sleep} from 'node:timers/promises';
import {startTestService} from './testing.mjs';

const DRAMAS = [
  {seriesId: '7500000000000000001', title: '爱会有天意', episodes: 12},
  {seriesId: '7500000000000000002', title: '千山暮雪', episodes: 8},
  {seriesId: '7500000000000000003', title: '千山暮雪', episodes: 30},
];
const ANA = {id: 'acct-ana', name: '安娜'}, BEN = {id: 'acct-ben', name: '阿本'};

/** One request to the service's socket; the body is JSON unless it is a string. */
function call(socketPath, path, body, method = body === undefined ? 'GET' : 'POST') {
  return new Promise((resolve, reject) => {
    const text = body === undefined ? null : typeof body === 'string' ? body : JSON.stringify(body);
    const outgoing = request({socketPath, method, path, headers: text === null ? {} : {'content-type': 'application/json', 'content-length': Buffer.byteLength(text)}}, response => {
      const chunks = [];
      response.on('data', chunk => chunks.push(chunk));
      response.on('end', () => resolve({status: response.statusCode, body: JSON.parse(Buffer.concat(chunks).toString('utf8'))}));
    });
    outgoing.on('error', reject);
    outgoing.end(text ?? undefined);
  });
}

async function service(t, options = {}) {
  const directory = await mkdtemp(join(tmpdir(), 'mdl-'));
  const started = await startTestService({dramas: DRAMAS, socket: join(directory, 's'), ...options});
  t.after(async () => { await started.close(); await rm(directory, {recursive: true, force: true}); });
  return started;
}

test('the gateway opens a job by name, follows it, gets links, and reads usage, all over the socket', async t => {
  const s = await service(t);
  assert.equal((await stat(s.socket)).mode & 0o777, 0o660);
  assert.deepEqual((await call(s.socket, '/healthz')).body, {ok: true});

  const opened = await call(s.socket, '/v1/start', {account: ANA, title: '爱会有天意', episodes: [1, 2], client: 'mcp', agent: 'Codex'});
  assert.deepEqual([opened.status, opened.body.ok, opened.body.series.title], [200, true, '爱会有天意']);
  const id = opened.body.job_id;
  let job;
  for (let turn = 0; turn < 200 && !['done', 'partial', 'failed'].includes(job?.state); turn++) {
    await sleep(5);
    job = (await call(s.socket, '/v1/job', {account: ANA, job_id: id})).body;
  }
  assert.deepEqual([job.state, job.done_episodes], ['done', '1–2']);

  const list = await call(s.socket, '/v1/jobs', {account: ANA, limit: 5});
  assert.deepEqual([list.body.items.map(item => item.job_id), list.body.next], [[id], null]);
  const links = await call(s.socket, '/v1/links', {account: ANA, job_id: id, episodes: [2], ttl_sec: 120});
  assert.deepEqual([links.status, links.body.items.map(item => item.episode)], [200, [2]]);
  assert.match(links.body.items[0].url, /^https:\/\/download\.test\/f\//u);
  const stopped = await call(s.socket, '/v1/stop', {account: ANA, job_id: id});
  assert.equal(stopped.body.state, 'done', 'a finished job stays as it is');

  const usage = await call(s.socket, '/v1/usage', {account_id: ANA.id});
  assert.deepEqual([usage.body.people.map(row => [row.account_id, row.account_name, row.episodes_fetched]), usage.body.jobs.map(row => row.agent)], [[['acct-ana', '安娜', 2]], ['Codex']]);
  assert.equal((await call(s.socket, '/v1/usage', {})).body.people.length, 1);
  const status = await call(s.socket, '/v1/status');
  assert.deepEqual([status.body.ok, status.body.engine, status.body.storage, status.body.stored.episodes, status.body.downloading], [true, 'fake@0000000000', 'local', 2, []]);
});

test('a refusal the caller can act on is HTTP 4xx with a code and a sentence; someone else\'s job does not exist', async t => {
  const s = await service(t);
  const ambiguous = await call(s.socket, '/v1/start', {account: ANA, title: '千山暮雪'});
  assert.deepEqual([ambiguous.status, ambiguous.body.ok, ambiguous.body.code, ambiguous.body.candidates.map(item => item.series_id)],
    [409, false, 'title_ambiguous', ['7500000000000000002', '7500000000000000003']]);
  assert.equal(typeof ambiguous.body.reason, 'string');
  assert.deepEqual([(await call(s.socket, '/v1/start', {account: ANA, title: '没有这部剧'})).status, (await call(s.socket, '/v1/start', {account: ANA, title: '千山'})).status], [404, 409]);

  for (const [path, body] of [['/v1/start', {title: '爱会有天意'}], ['/v1/start', {account: 'acct-ana', title: '爱会有天意'}], ['/v1/start', 'not json'], ['/v1/start', '[1]'],
    ['/v1/jobs', {}], ['/v1/links', {job_id: 'dl-000000000000000000000000'}], ['/v1/start', {account: ANA, series_id: '1', episodes: [0]}]]) {
    const answer = await call(s.socket, path, body);
    assert.deepEqual([answer.status, answer.body.ok, answer.body.code, typeof answer.body.reason], [400, false, 'invalid_request', 'string'], `${path} ${JSON.stringify(body)}`);
  }
  assert.equal((await call(s.socket, '/v1/start', `{"account":{"id":"a"},"title":"${'剧'.repeat(30000)}"}`)).status, 413);

  const opened = await call(s.socket, '/v1/start', {account: ANA, series_id: '7500000000000000001', episodes: [1]});
  for (const [path, body, method] of [['/v1/job', {account: BEN, job_id: opened.body.job_id}], ['/v1/links', {account: BEN, job_id: opened.body.job_id}],
    ['/v1/stop', {account: BEN, job_id: opened.body.job_id}], ['/v1/job', {account: ANA}], ['/v1/nothing', {account: ANA}], ['/', undefined],
    ['/v1/job', undefined, 'GET'], [`/v1/job?account=${ANA.id}&job_id=${opened.body.job_id}`, undefined, 'GET']]) {
    const answer = await call(s.socket, path, body, method);
    assert.deepEqual([answer.status, answer.body.code], [404, 'not_found'], path);
  }
});

test('a slow name search answers "ask again shortly" within the wait limit, and the second ask is served from what the search found', async t => {
  const s = await service(t, {config: {searchWaitMs: 30}});
  s.engine.slowSearch(90);
  const pending = await call(s.socket, '/v1/start', {account: ANA, title: '爱会有天意', episodes: [1]});
  assert.deepEqual([pending.status, pending.body.code, pending.body.retry_after_sec], [429, 'search_pending', 15]);
  await sleep(100);
  const opened = await call(s.socket, '/v1/start', {account: ANA, title: '爱会有天意', episodes: [1]});
  assert.deepEqual([opened.status, opened.body.series.id, s.engine.calls.search.length], [200, '7500000000000000001', 1]);
});
