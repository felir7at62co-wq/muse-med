import test from 'node:test';
import assert from 'node:assert/strict';
import {createWorkshopScriptReader} from './workshop-script.mjs';

const origin = 'https://muse.example';
const cookieName = '__Host-muse';
const cookie = 'other=value; __Host-muse=fixture';
const script = {
  id: 42, title: ' 巷口 ', style: 'realistic', status: 'in_production',
  picked: {version: 2}, project: {id: 'project-42', title: '项目'},
};
const payload = version => ({script, content: {version}});
const reader = fetch => createWorkshopScriptReader({origin, cookieName, fetch});

test('reads the exact Workshop version with only the current session cookie', async () => {
  const read = reader(async (url, request) => {
    assert.equal(url, origin + '/jubengongfang/v1/script-library/42?version=2');
    assert.equal(request.method, 'GET');
    assert.equal(request.redirect, 'error');
    assert.equal(request.headers.cookie, '__Host-muse=fixture');
    return Response.json(payload(2));
  });
  assert.deepEqual(await read(cookie, {id: 42, version: 2}), {
    id: 42, version: 2, title: '巷口', style: '仿真人', projectId: 'project-42',
  });
});

test('another Workshop version does not inherit the production project', async () => {
  const read = reader(async () => Response.json(payload(1)));
  assert.equal((await read(cookie, {id: 42, version: 1})).projectId, null);
  await assert.rejects(read(cookie, {id: 42, version: 2}), {status: 502});
});

test('rejects anonymous, invalid and unavailable Workshop references', async () => {
  let requests = 0;
  const read = reader(async () => {
    requests += 1;
    return Response.json({}, {status: 404});
  });
  await assert.rejects(read(cookie, {id: 0, version: 1}), {status: 400});
  await assert.rejects(read('other=value', {id: 42, version: 1}), {status: 403});
  assert.equal(requests, 0);
  await assert.rejects(read(cookie, {id: 42, version: 1}), {status: 404});
  assert.equal(requests, 1);
});
