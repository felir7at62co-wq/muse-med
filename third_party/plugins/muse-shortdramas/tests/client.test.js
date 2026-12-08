import { test } from 'node:test';
import assert from 'node:assert/strict';
import { chmod, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ShortdramasClient } from '../src/client.js';
import { apply } from '../src/index.js';

test('IP list and detail use only verified GET endpoints and retain source identities', async () => {
  const dir = await realpath(await mkdtemp(join(tmpdir(), 'shortdramas-test-')));
  try {
    const file = join(dir, 'cookie');
    await writeFile(file, 'session=synthetic', { mode: 0o600 });
    const calls = [];
    const ip = { ip_id: '123', ip_book_id: '456', ip_name: '测试小说', ip_selected_count: 4 };
    const fakeFetch = async (url, options) => {
      calls.push({ url, options });
      const data = url.pathname.includes('/subject/ranking/')
        ? { items: [{ subject_name: '家庭', ranking: 1, metric_value: 10, rank_type: 2 }], total: 1, has_more: false }
        : url.pathname.includes('/rank/list/')
        ? { list: [{ book_id: '777', title: '测试剧', rank: '1', rank_value: 9.2, rank_type: 'score' }] }
        : url.pathname.includes('/my_list/')
        ? { my_list: [{ apply_id: '111', audit_status: 1, ip_data: ip }], total: 1 }
        : url.pathname.includes('/list/') ? { ip_list: [ip], total: 1, has_more: false } : { ip_data: ip };
      return new Response(JSON.stringify({ code: 0, data }), { status: 200 });
    };
    const client = new ShortdramasClient({ cookieFile: file }, fakeFetch);
    const signal = new AbortController().signal;
    assert.equal((await client.list(1, signal)).items[0].selectedCount, 4);
    assert.equal((await client.detail('123', '456', signal)).bookId, '456');
    assert.equal((await client.mine(1, signal)).items[0].applicationId, '111');
    assert.equal((await client.topics('supply_demand', 1, signal)).items[0].name, '家庭');
    assert.equal(calls.at(-1).url.searchParams.get('rank_type'), '2');
    assert.equal((await client.rankings('hongguo_rating', signal))[0].metricType, 'score');
    assert.equal(calls.at(-1).url.searchParams.get('rank_type'), '2');
    await client.list(1, signal, '清风');
    assert.equal(calls.at(-1).url.searchParams.get('book_name'), '清风');
    assert.ok(calls.every(call => call.options.method === 'GET' && call.options.redirect === 'error'));
    assert.equal(calls[0].url.searchParams.get('page_no'), '1');
    await assert.rejects(client.detail('123', '999', signal), /不一致/);
    await chmod(file, 0o644);
    await assert.rejects(client.list(1, signal), /权限/);
  } finally { await rm(dir, { recursive: true, force: true }); }
});

test('tool exposes only read actions and account records default to disabled', async () => {
  const registered = [];
  apply({ effect: register => register(), tools: { register: definition => registered.push(definition) } });
  assert.equal(registered.length, 1);
  assert.deepEqual(registered[0].parameters.properties.action.enum, ['ranking', 'topics', 'ip_list', 'ip_detail', 'my_ip']);
  await assert.rejects(registered[0].execute({ action: 'my_ip' }, { signal: new AbortController().signal }), /尚未为此用户启用/);
});

test('registered tool reads a source page and never returns the credential', async () => {
  const dir = await realpath(await mkdtemp(join(tmpdir(), 'shortdramas-tool-')));
  const previousFetch = globalThis.fetch;
  try {
    const file = join(dir, 'cookie');
    await writeFile(file, 'session=synthetic-secret', { mode: 0o600 });
    globalThis.fetch = async () => new Response(JSON.stringify({ code: 0, data: {
      ip_list: [{ ip_id: '123', ip_book_id: '456', ip_name: '测试小说', ip_selected_count: 2 }],
      total: 1, has_more: false,
    } }), { status: 200 });
    const definitions = [];
    const disposers = [];
    apply({ effect: factory => disposers.push(factory()), tools: { register: definition => {
      definitions.push(definition);
      return () => definitions.pop();
    } } }, { cookieFile: file });
    const result = await definitions[0].execute({ action: 'ip_list', query: '测试小说' }, { signal: new AbortController().signal });
    assert.equal(result.items[0].selectedCount, 2);
    assert.equal(result.query, '测试小说');
    assert.ok(!JSON.stringify(result).includes('synthetic-secret'));
    disposers[0]();
    assert.equal(definitions.length, 0);
  } finally {
    globalThis.fetch = previousFetch;
    await rm(dir, { recursive: true, force: true });
  }
});


test('unquoted 64-bit source identifiers retain their exact digits', async () => {
  const dir = await realpath(await mkdtemp(join(tmpdir(), 'shortdramas-id-')));
  try {
    const file = join(dir, 'cookie');
    await writeFile(file, 'session=synthetic', { mode: 0o600 });
    const body = '{"code":0,"data":{"ip_list":[{"ip_id":7494176698989036057,"ip_book_id":7418062783700290585,"ip_name":"示例"}],"total":1,"has_more":false}}';
    const client = new ShortdramasClient({ cookieFile: file }, async () => new Response(body));
    const result = await client.list(1, new AbortController().signal);
    assert.equal(result.items[0].ipId, '7494176698989036057');
    assert.equal(result.items[0].bookId, '7418062783700290585');
  } finally { await rm(dir, { recursive: true, force: true }); }
});
