import assert from 'node:assert/strict';
import {test} from 'node:test';
import {setTimeout as sleep} from 'node:timers/promises';
import {createGate} from './gate.mjs';

const signal = new AbortController().signal;

test('requests leave evenly spaced and are counted', async () => {
  const gate = createGate({maxActive: 1, perMinute: 3000, pauseMs: 1000});
  const started = Date.now();
  for (let turn = 0; turn < 4; turn++) await gate.request(signal);
  assert.ok(Date.now() - started >= 50, 'three gaps of 20 ms');
  assert.deepEqual([gate.status().requestsLastMinute, gate.status().requestsSinceStart], [4, 4]);
});

test('only maxActive dramas run at once; a lower tier number starts first, then first come first served', async () => {
  const gate = createGate({maxActive: 1, perMinute: 60000, pauseMs: 1000});
  const order = [];
  const first = await gate.enter(1, signal);
  const entries = [['test', 2], ['member-a', 1], ['cloud', 0], ['member-b', 1]].map(([name, tier]) => gate.enter(tier, signal).then(release => { order.push(name); release(); }));
  await sleep(10);
  assert.deepEqual([order, gate.status().waiting, gate.status().waitingFor], [[], 4, 'slots']);
  first();
  await Promise.all(entries);
  assert.deepEqual(order, ['cloud', 'member-a', 'member-b', 'test']);
});

test('after a refusal nothing is sent until the pause is over, then one drama goes as a trial', async () => {
  const gate = createGate({maxActive: 2, perMinute: 60000, pauseMs: 80});
  const until = gate.trip({stage: '取播放地址', code: 'HTTP_429', status: 429});
  assert.ok(until > Date.now());
  await assert.rejects(gate.request(signal), {code: 'gate_closed', until});
  const order = [];
  const releases = ['a', 'b'].map(name => gate.enter(1, signal).then(release => { order.push(name); return release; }));
  await sleep(30);
  assert.deepEqual([order, gate.status().waitingFor, gate.status().lastRefusal.code], [[], 'refused', 'HTTP_429']);
  await sleep(90);
  assert.deepEqual([order, gate.status().trial], [['a'], true]);
  gate.confirm();
  await sleep(5);
  assert.deepEqual([order, gate.status().trial, gate.status().closedUntil], [['a', 'b'], false, null]);
  for (const release of await Promise.all(releases)) release();
});

test('new work waits while another program on this machine downloads from Hongguo, and a while after it stops', async () => {
  let busy = true;
  const gate = createGate({maxActive: 1, perMinute: 60000, pauseMs: 1000, quietMs: 40, pollMs: 5, busy: () => busy});
  const entered = gate.enter(1, signal);
  await sleep(20);
  assert.equal(gate.status().waitingFor, 'production');
  busy = false;
  const quietFrom = Date.now();
  // The service socket keeps the real process alive. This isolated gate has only an unreferenced poll
  // timer, so hold the event loop until admission or a bounded failure on Node 22.
  let timeout;
  const deadline = new Promise((_, reject) => { timeout = setTimeout(() => reject(new Error('admission timed out')), 2000); });
  const release = await Promise.race([entered, deadline]).finally(() => clearTimeout(timeout));
  release();
  assert.ok(Date.now() - quietFrom >= 30);
  busy = true;
  const quiet = gate.quiet(signal).then(() => Date.now());
  await sleep(15);
  busy = false;
  const secondQuietFrom = Date.now();
  assert.ok(await quiet - secondQuietFrom >= 30);
});

test('a cancelled wait leaves the queue, and a slot is given back once', async () => {
  const gate = createGate({maxActive: 1, perMinute: 60000, pauseMs: 1000});
  const first = await gate.enter(1, signal);
  const controller = new AbortController();
  const waiting = gate.enter(1, controller.signal);
  controller.abort(new Error('gone'));
  await assert.rejects(waiting, /gone/u);
  assert.equal(gate.status().waiting, 0);
  first();
  first();
  assert.equal(gate.status().active, 0);
  await assert.rejects(gate.enter(1, controller.signal), /gone/u);
});
