/** The retained upstream source joins cancellation before releasing the next lookup. */
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { spawnSync } from 'node:child_process';
import { extract } from 'tar';

const root = resolve('third_party/plugins/muse-hongguo-download');

test('cancellation joins active lookup and skips cancelled queued lookup', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'hongguo-cancellation-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  await extract({ file: join(root, 'upstream/source.tar.gz'), cwd: directory, strict: true });
  const patch = spawnSync('git', ['apply', '--unidiff-zero', join(root, 'patches/0004-muse-node-without-desktop-sdk.patch')], { cwd: directory, encoding: 'utf8' });
  assert.equal(patch.status, 0, patch.stderr);
  const script = `
    const assert = require('node:assert/strict');
    const { createOpenhongguoSource } = require('./src/native/openhongguo-source.js');
    (async () => {
      let finish, calls = 0, firstDone = false;
      const source = createOpenhongguoSource({ getClient: async () => ({ resolvePlayback: () => {
        calls++; return new Promise(resolve => { finish = resolve; });
      } }) });
      const firstAbort = new AbortController(), queuedAbort = new AbortController();
      const first = source.resolve('1', { signal: firstAbort.signal }).catch(error => error.code).finally(() => { firstDone = true; });
      await new Promise(resolve => setImmediate(resolve));
      const queued = source.resolve('2', { signal: queuedAbort.signal }).catch(error => error.code);
      queuedAbort.abort();
      assert.equal(await queued, 'ERR_CANCELED');
      assert.equal(calls, 1);
      firstAbort.abort();
      await new Promise(resolve => setImmediate(resolve));
      assert.equal(firstDone, false);
      finish({ playback: { streams: [] } });
      assert.equal(await first, 'ERR_CANCELED');
      await new Promise(resolve => setImmediate(resolve));
      assert.equal(calls, 1);
    })().catch(error => { console.error(error); process.exitCode = 1; });
  `;
  const child = spawnSync(process.execPath, ['-e', script], { cwd: directory, encoding: 'utf8', timeout: 5000,
    env: { ...process.env, NODE_PATH: join(directory, 'dependencies') } });
  assert.equal(child.status, 0, child.stderr);
  const source = await readFile(join(directory, 'src/native/openhongguo-source.js'), 'utf8');
  assert.match(source, /signal: activeSignal/);
});
