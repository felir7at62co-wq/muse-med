import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { apply } from '../src/index.js';
import { resolveTitle, TITLE_MAX_CHARS } from '../src/title.js';

const seen = '2026-12-10T08:00:00.000Z';
const station = (lookup) => {
  const asked = [];
  return { asked, service: { async find(words) { asked.push(words); return typeof lookup === 'function' ? lookup(words) : lookup; } } };
};

test('a drama name with exactly one recorded series becomes that series ID and keeps the other arguments', async () => {
  const { asked, service } = station({ state: 'ok', total: 2, found: [
    { seriesId: '7550000000000000001', title: '《好一个 乖乖女》', episodes: 88, observedAt: seen },
    { seriesId: '7550000000000000002', title: '好一个乖乖女之重生', observedAt: seen },
  ] });
  const resolved = await resolveTitle({ title: ' 好一个乖乖女 ', episodes: [1, 2], mode: 'background' }, service);
  assert.deepEqual(asked, ['好一个乖乖女']);
  assert.deepEqual(resolved, { args: { episodes: [1, 2], mode: 'background', seriesIds: ['7550000000000000001'] },
    match: { requested: '好一个乖乖女', source: 'data_station', seriesId: '7550000000000000001', title: '《好一个 乖乖女》', episodes: 88, observedAt: seen } });
});

test('a request with series IDs passes unchanged and never reads the station', async () => {
  const { asked, service } = station({ state: 'ok', total: 0, found: [] });
  assert.deepEqual(await resolveTitle({ seriesIds: ['123'], quality: 'auto' }, service), { args: { seriesIds: ['123'], quality: 'auto' } });
  assert.deepEqual(asked, []);
});

test('same-named and near-named dramas come back as candidates without downloading', async () => {
  const same = station({ state: 'ok', total: 2, found: [
    { seriesId: '1', title: '盲女', episodes: 60, observedAt: seen }, { seriesId: '2', title: '盲女', episodes: 80, observedAt: seen },
  ] });
  const ambiguous = await resolveTitle({ title: '盲女' }, same.service);
  assert.equal(ambiguous.result.code, 'title_ambiguous');
  assert.deepEqual(ambiguous.result.candidates.map(row => row.seriesId), ['1', '2']);
  assert.match(ambiguous.result.message, /没有下载/);
  const near = station({ state: 'ok', total: 30, found: [{ seriesId: '3', title: '盲女归来', observedAt: seen }] });
  const partial = await resolveTitle({ title: '盲女' }, near.service);
  assert.equal(partial.result.code, 'title_not_exact');
  assert.deepEqual(partial.result.candidates, [{ seriesId: '3', title: '盲女归来', observedAt: seen }]);
  assert.match(partial.result.message, /前 1 部（共 30 部）/);
  const few = station({ state: 'ok', total: 1, found: [{ seriesId: '3', title: '盲女归来', observedAt: seen }] });
  assert.doesNotMatch((await resolveTitle({ title: '盲女' }, few.service)).result.message, /共/);
});

test('an unrecorded name, a station failure and a missing station each say what to do next', async () => {
  const missing = await resolveTitle({ title: '爱会有天意' }, station({ state: 'ok', total: 0, found: [] }).service);
  assert.equal(missing.result.code, 'title_not_found');
  assert.match(missing.result.message, /剧集页链接/);
  assert.match(missing.result.message, /hongguo_search/);
  assert.match(missing.result.message, /444/);
  const signedOut = await resolveTitle({ title: '爱会有天意' }, station({ state: 'failed', reason: 'sign-in-required' }).service);
  assert.deepEqual([signedOut.result.code, signedOut.result.reason], ['title_lookup_failed', 'sign-in-required']);
  assert.match(signedOut.result.message, /登录 Muse/);
  const down = await resolveTitle({ title: '爱会有天意' }, station({ state: 'failed', reason: 'timeout' }).service);
  assert.doesNotMatch(down.result.message, /登录/);
  for (const service of [undefined, {}, null]) {
    assert.equal((await resolveTitle({ title: '爱会有天意' }, service)).result.code, 'title_lookup_unavailable');
  }
});

test('the request names exactly one of series IDs and a drama name of bounded length', async () => {
  const { service } = station({ state: 'ok', total: 0, found: [] });
  for (const args of [{}, { seriesIds: ['1'], title: '盲女' }, { title: '   ' }, { title: 'x'.repeat(TITLE_MAX_CHARS + 1) }, { title: 7 }]) {
    assert.equal((await resolveTitle(args, service)).result.code, 'invalid_request', JSON.stringify(args));
  }
});

test('both download tools accept a drama name and report which recorded series it used', async t => {
  const root = await mkdtemp(join(tmpdir(), 'muse-hongguo-title-')); t.after(() => rm(root, { recursive: true, force: true }));
  const tools = [], cleanup = [], names = [];
  const agent = { id: 'session-title', session: { id: 'session-title', header: { cwd: root } } };
  const lookup = station({ state: 'ok', total: 1, found: [{ seriesId: '123', title: '公开剧', episodes: 7, observedAt: seen }] });
  apply({ get(name) { names.push(name); return name === 'museHongguoTitles' ? lookup.service : name === 'sandboxPolicy' ? { resolve: () => ({ mode: 'read-only', workspaceRoot: root }) } : undefined; },
    tools: { register(value) { tools.push(value); return () => {}; } }, agents: { requireInitiator() { return agent; }, get(id) { return id === agent.id ? agent : undefined; } },
    subprocess: { spawn() { throw new Error('Unexpected subprocess'); } }, effect(factory) { cleanup.push(factory()); } });
  t.after(() => Promise.all(cleanup.map(fn => fn())));
  for (const tool of tools.slice(0, 2)) {
    assert.equal(tool.parameters.required, undefined);
    assert.equal(tool.parameters.properties.title.maxLength, TITLE_MAX_CHARS);
    assert.match(tool.description, /title/);
  }
  assert.match(tools[1].description, /用户要下载红果上的剧/);
  assert.match(tools[1].description, /不绕过解锁，不付费/);
  names.length = 0;
  const downloaded = await tools[1].execute({ title: '公开剧' }, { signal: new AbortController().signal });
  assert.equal(downloaded.code, 'file_access_denied');
  assert.deepEqual(downloaded.titleMatch, { requested: '公开剧', source: 'data_station', seriesId: '123', title: '公开剧', episodes: 7, observedAt: seen });
  assert.equal(names[0], 'museHongguoTitles');
  const ambiguous = station({ state: 'ok', total: 1, found: [{ seriesId: '9', title: '别的剧', observedAt: seen }] });
  lookup.service.find = ambiguous.service.find;
  const info = await tools[0].execute({ title: '公开剧' }, { signal: new AbortController().signal });
  assert.equal(info.code, 'title_not_exact');
  names.length = 0;
  assert.equal((await tools[0].execute({}, { signal: new AbortController().signal })).code, 'invalid_request');
  assert.deepEqual(names, []);
});
