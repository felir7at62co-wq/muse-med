import assert from 'node:assert/strict';
import { test } from 'node:test';
import { resolveBoard } from './resolve.mjs';

test('only the fixed board name goes to the selected resolver', async () => {
  const log = [];
  const resolver = {
    setServers(addresses) { log.push(addresses); },
    resolve4(domain) { log.push(domain); return Promise.resolve(['192.0.2.2']); },
  };
  assert.deepEqual(await resolveBoard('10.0.0.2', resolver), ['192.0.2.2']);
  assert.deepEqual(log, [['10.0.0.2'], 'adxray-app.dataeye.com.']);
  await assert.rejects(resolveBoard('10.0.0.2\nother', resolver), /invalid resolver/);
  await assert.rejects(resolveBoard('10.0.0.2:53', resolver), /invalid resolver/);
  assert.equal(log.length, 2);
});

test('a failed lookup propagates without a system resolver fallback', async () => {
  const resolver = {
    setServers(servers) { assert.deepEqual(servers, ['10.0.0.2']); },
    resolve4() { throw new Error('timeout'); },
  };
  await assert.rejects(resolveBoard('10.0.0.2', resolver), /timeout/);
});
