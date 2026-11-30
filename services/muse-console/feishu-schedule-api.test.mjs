import assert from 'node:assert/strict';
import test from 'node:test';
import {createFeishuScheduleApi} from './feishu-schedule-api.mjs';

const options = {appId: 'cli_fixture', appSecret: 'fixture-secret', appToken: 'baseFixture', tableId: 'tblFixture', viewId: 'vewFixture'};
const table = '/open-apis/bitable/v1/apps/baseFixture/tables/tblFixture';
const auth = '/open-apis/auth/v3/tenant_access_token/internal';
const token = 't-fixture';
const operation = 'ca66cf30-d5f2-4b03-9585-a986e0734c10';
const titles = {field_id: 'fldTitle', field_name: '剧名', type: 1};
const hidden = {field_id: 'fldHidden', field_name: '内部字段', type: 1};
const record = (record_id, fields = {}) => ({record_id, fields});
const ok = data => Response.json({code: 0, data});

function mock(handler) {
  let authRequests = 0;
  const api = createFeishuScheduleApi({...options, fetch: async (url, request) => {
    const target = new URL(url);
    assert.equal(target.origin, 'https://open.feishu.cn');
    assert.equal(request.redirect, 'error');
    assert.ok(request.signal instanceof AbortSignal);
    if (target.pathname === auth) {
      authRequests += 1;
      assert.equal(request.method, 'POST');
      assert.equal(request.headers.authorization, undefined);
      assert.deepEqual(JSON.parse(request.body), {app_id: options.appId, app_secret: options.appSecret});
      return Response.json({code: 0, tenant_access_token: token, expire: 7200});
    }
    assert.equal(request.headers.authorization, 'Bearer ' + token);
    return handler(target, request);
  }});
  return {api, authRequests: () => authRequests};
}

test('reads exact view metadata, ordered view fields and full field inventory while sharing tenant authentication', async () => {
  const view = {view_id: options.viewId, view_name: '制作排期', view_type: 'grid'};
  const {api, authRequests} = mock((url, request) => {
    assert.equal(request.method, 'GET');
    if (url.pathname === table + '/views/' + options.viewId) return ok({view});
    assert.equal(url.pathname, table + '/fields');
    const items = url.searchParams.has('view_id') ? [titles] : [hidden, titles];
    if (url.searchParams.has('view_id')) assert.equal(url.searchParams.get('view_id'), options.viewId);
    return ok({items, has_more: false, total: items.length});
  });
  assert.deepEqual(await Promise.all([api.view(), api.fields({viewOnly: true}), api.fields()]), [
    view, [titles], [hidden, titles],
  ]);
  assert.equal(authRequests(), 1);
});

test('reads every page from the specified record view with unchanged filters', async () => {
  const first = record('recFirst', {剧名: '第一部'});
  const second = record('recSecond', {剧名: '第二部'});
  const seen = [];
  const {api} = mock((url, request) => {
    assert.equal(url.pathname, table + '/records/search');
    assert.equal(request.method, 'POST');
    assert.equal(url.searchParams.get('user_id_type'), 'open_id');
    assert.deepEqual(JSON.parse(request.body), {view_id: options.viewId});
    const continuation = url.searchParams.get('page_token');
    seen.push(continuation);
    return continuation === null ? ok({items: [first], total: 2, has_more: true, page_token: 'next/cursor'}) :
      ok({items: [second], total: 2, has_more: false});
  });
  assert.deepEqual(await api.list(), [first, second]);
  assert.deepEqual(seen, [null, 'next/cursor']);
});

test('rejects repeated cursors and duplicate records instead of returning a partial view', async () => {
  const {api} = mock(url => {
    const continuation = url.searchParams.get('page_token');
    return ok({items: [record(continuation ? 'recSecond' : 'recFirst')], has_more: true, page_token: 'repeat'});
  });
  await assert.rejects(api.list(), {status: 502});
  const {api: duplicate} = mock(url => {
    const more = !url.searchParams.has('page_token');
    return ok({items: [record('recFirst')], has_more: more, page_token: more ? 'next' : ''});
  });
  await assert.rejects(duplicate.list(), {status: 502});
});

test('uses the stable create token, exact record ID and provided fields for writes', async () => {
  const calls = [];
  const fields = {剧名: '新剧', 制作状态: '已交付'};
  const saved = record('recSaved', fields);
  const {api} = mock((url, request) => {
    calls.push({url, method: request.method, body: request.body ? JSON.parse(request.body) : undefined});
    if (url.pathname.endsWith('/batch_get')) {
      assert.equal(url.search, '');
      return ok({records: [saved]});
    }
    return ok({record: saved});
  });
  assert.deepEqual(await api.create(fields, operation), saved);
  assert.deepEqual(await api.create(fields, operation), saved);
  assert.deepEqual(await api.update(saved.record_id, {制作状态: '已交付'}), saved);
  assert.deepEqual(await api.get(saved.record_id), saved);
  assert.deepEqual(calls.map(call => [call.method, call.url.pathname, call.url.searchParams.get('client_token'), call.body]), [
    ['POST', table + '/records', operation, {fields}],
    ['POST', table + '/records', operation, {fields}],
    ['PUT', table + '/records/recSaved', null, {fields: {制作状态: '已交付'}}],
    ['POST', table + '/records/batch_get', null, {record_ids: ['recSaved'], user_id_type: 'open_id'}],
  ]);
});

test('identifies missing records and sanitizes Feishu business and transport errors', async () => {
  const {api} = mock(() => Response.json({code: 1254043, msg: options.appSecret}));
  await assert.rejects(api.get('recMissing'), error =>
    error.status === 404 && error.sourceCode === 1254043 && !error.message.includes(options.appSecret));
  const {api: denied} = mock(() => Response.json({code: 1254302, msg: options.appSecret}, {status: 403}));
  await assert.rejects(denied.update('recMissing', {剧名: '不应保存'}), error =>
    error.status === 502 && error.sourceCode === 1254302 && !error.message.includes(options.appSecret));
  const {api: timeout} = mock(() => { throw new DOMException(options.appSecret, 'TimeoutError'); });
  await assert.rejects(timeout.get('recFirst'), error =>
    error.status === 504 && error.transportCode === 'timeout' && !error.message.includes(options.appSecret));
});

test('rejects invalid record inputs before authentication and mismatched record responses', async () => {
  const {api, authRequests} = mock(() => ok({records: [record('recOther')]}));
  await assert.rejects(api.get('../recOther'), {status: 400});
  await assert.rejects(api.create({剧名: '新剧'}, 'unstable'), {status: 400});
  assert.equal(authRequests(), 0);
  await assert.rejects(api.get('recFirst'), {status: 502});
});

test('exact record reads distinguish absent and forbidden records from ambiguous results', async () => {
  const id = 'recFirst';
  for (const [data, status] of [
    [{records: [], absent_record_ids: [id]}, 404],
    [{forbidden_record_ids: [id]}, 403],
    [{absent_record_ids: ['recOther']}, 502],
    [{records: [record(id)], forbidden_record_ids: [id]}, 502],
    [{records: [record(id), record('recOther')]}, 502],
    [{absent_record_ids: id}, 502],
    [{records: []}, 502],
  ]) {
    const {api} = mock(() => ok(data));
    await assert.rejects(api.get(id), {status});
  }
});

test('treats an explicitly empty view as complete without accepting an incomplete response', async () => {
  const {api} = mock(() => ok({has_more: false, total: 0}));
  assert.deepEqual(await api.list(), []);
  const {api: incomplete} = mock(() => ok({has_more: false, total: 1}));
  await assert.rejects(incomplete.list(), {status: 502});
});

test('renews an invalidated tenant token on the next request', async () => {
  let requests = 0;
  const saved = record('recSaved');
  const {api, authRequests} = mock(() => {
    requests += 1;
    return requests === 1 ? Response.json({code: 99991663}) : ok({records: [saved]});
  });
  await assert.rejects(api.get('recSaved'), {status: 502, sourceCode: 99991663});
  assert.equal(requests, 1);
  assert.deepEqual(await api.get('recSaved'), saved);
  assert.equal(authRequests(), 2);
});
