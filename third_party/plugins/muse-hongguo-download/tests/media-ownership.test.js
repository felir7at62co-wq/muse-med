/** Process lease scans report only leases that still exist and that no live episode of this processor owns. */
import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { rmSync } from 'node:fs';
import { mkdtemp, rm, rmdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createMediaLease, mediaCleanupError, pendingMediaProcess } from '../src/media-ownership.js';

const root = await mkdtemp(join(tmpdir(), 'muse-media-lease-'));
after(() => rm(root, { recursive: true, force: true }));
const workspace = () => mkdtemp(join(root, 'case-'));

test('a lease its episode releases after the listing is not reported', async () => {
  const directory = await workspace();
  await createMediaLease(directory, [], new Set());
  // The sibling finishes between readdir and the ownership check: its directory is gone and it has left `owned`.
  const releasedMeanwhile = { has(path) { rmSync(path, { recursive: true, force: true }); return false; } };
  assert.equal(await pendingMediaProcess(directory, releasedMeanwhile), null);
});

test('a lease left by an earlier run is still reported with or without an owner registry', async () => {
  const directory = await workspace();
  const lease = await createMediaLease(directory, [], new Set());
  assert.equal(await pendingMediaProcess(directory, new Set()), lease);
  assert.equal(await pendingMediaProcess(directory), lease);
});

test('an owned lease and a missing workspace are not reported', async () => {
  const directory = await workspace(), owned = new Set();
  await createMediaLease(directory, [], owned);
  assert.equal(await pendingMediaProcess(directory, owned), null);
  assert.equal(await pendingMediaProcess(join(directory, 'missing'), owned), null);
});

test('three episodes releasing leases in the runtime order never report each other', async () => {
  const directory = await workspace(), owned = new Set();
  let started = 0, falseReports = 0;
  await Promise.all(Array.from({ length: 3 }, async () => {
    while (started++ < 3000) {
      if (await pendingMediaProcess(directory, owned)) falseReports++;
      const lease = await createMediaLease(directory, [], owned);
      await rm(join(lease, 'lease.json'));
      await rmdir(lease);
      owned.delete(lease);
    }
  }));
  assert.equal(falseReports, 0);
});

test('cleanup failures name their cause, stage and recovery', () => {
  const exited = mediaCleanupError('/retained/lease', { step: 'decode' });
  assert.deepEqual({ code: exited.code, path: exited.cleanupPendingPath, cause: exited.cleanupCause, step: exited.cleanupStep },
    { code: 'cleanup_unconfirmed', path: '/retained/lease', cause: 'exit_unconfirmed', step: 'decode' });
  assert.match(exited.message, /（decode）已退出；本进程内的红果视频处理已全部暂停，重启 Muse/);
  const left = mediaCleanupError('/retained/lease', { cause: 'pending_lease' });
  assert.equal(left.cleanupCause, 'pending_lease');
  assert.equal(left.cleanupStep, undefined);
  assert.match(left.message, /其他下载不受影响/);
});
