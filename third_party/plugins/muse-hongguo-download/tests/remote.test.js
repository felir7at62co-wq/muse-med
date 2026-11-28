/** Downloads through the Muse source service place files and receipts exactly like local downloads. */
import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtemp, readFile, readdir, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { HongguoDownloadClient, resolveConfig } from '../src/client.js';

const sha = text => createHash('sha256').update(text).digest('hex');
const source = { identity: 'jackotom:fixture:auto' };

/**
 * A scripted source service following the `museSource` contract: it announces the work, offers each ready episode to
 * `have`, writes the others into the temporary directory and hands them to `onEpisode`, then reports what it missed.
 */
async function fixture(t, script = {}, config = {}) {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'muse-hongguo-remote-')));
  t.after(() => rm(root, { recursive: true, force: true }));
  const calls = [];
  const remote = {
    available: async () => script.available ?? true,
    async fetch(job, control) {
      calls.push(job);
      if (script.throws) throw script.throws;
      await control.onStart({ title: script.title === undefined ? '测试剧' : script.title, episodeCount: script.episodeCount === undefined ? 3 : script.episodeCount });
      let fetched = 0, held = 0;
      const shortfalls = [];
      for (const index of job.episodes ?? [1, 2, 3]) {
        const shortfall = script.shortfalls?.[index];
        if (shortfall) { shortfalls.push({ episode: index, code: null, reason: null, retryAt: null, ...shortfall }); continue; }
        const content = script.content?.(index) ?? `episode ${index}`;
        const facts = { index, bytes: Buffer.byteLength(content), sha256: script.badHash ? '0'.repeat(64) : sha(content),
          width: 720, height: 1280, durationSeconds: 77, videoCodec: 'h264' };
        if (await control.have?.(facts)) { held++; continue; }
        const tempPath = join(control.tempDir, `${String(index).padStart(4, '0')}.part`);
        await writeFile(tempPath, content);
        await control.onEpisode({ ...facts, tempPath });
        fetched++;
      }
      return { title: '测试剧', episodeCount: 3, fetched, held, shortfalls };
    },
  };
  const client = new HongguoDownloadClient({ outputRoot: root, remoteMode: 'prefer', ...config }, { source, remote });
  t.after(() => client.dispose());
  return { root, client, calls, remote };
}
const find = async (root, name) => (await readdir(root, { recursive: true })).filter(entry => entry.endsWith(name));

test('episodes from the service land in the usual folders with a receipt and a resumable journal', async t => {
  const f = await fixture(t);
  const result = await f.client.download({ seriesIds: ['770'] });
  assert.equal(result.ok, true);
  assert.equal(result.complete, true);
  assert.equal(result.newlyDownloadedEpisodeCount, 3);
  assert.deepEqual(f.calls, [{ platform: 'hongguo', workId: '770', quality: 'auto', purpose: 'view' }]);
  const [item] = result.items;
  assert.equal(item.title, '测试剧');
  assert.equal(item.episodeCount, 3);
  assert.deepEqual(item.episodes.map(e => [e.index, e.width, e.height, e.quality, e.durationSeconds, e.validatedBy]),
    [[1, 720, 1280, '720p', 77, 'muse-source'], [2, 720, 1280, '720p', 77, 'muse-source'], [3, 720, 1280, '720p', 77, 'muse-source']]);
  assert.equal(await readFile(join(item.path, '0002.mp4'), 'utf8'), 'episode 2');
  assert.equal((await find(f.root, 'download-manifest.json')).length, 1);
  const [state] = await find(f.root, 'resume-state.json');
  const journal = JSON.parse(await readFile(join(f.root, state), 'utf8'));
  assert.equal(journal.version, 1);
  assert.equal(journal.completed.length, 3);
  assert.equal(journal.plans[0].episodeCount, 3);
  assert.deepEqual(await find(f.root, '.part'), []);
});

test('the configured purpose goes with every request', async t => {
  const f = await fixture(t, {}, { remotePurpose: 'transcribe' });
  await f.client.download({ seriesIds: ['770'], episodes: [1] });
  assert.equal(f.calls[0].purpose, 'transcribe');
});

test('asking again keeps the files in place without fetching them again', async t => {
  const f = await fixture(t);
  await f.client.download({ seriesIds: ['770'] });
  const again = await f.client.download({ seriesIds: ['770'] });
  assert.equal(again.ok, true);
  assert.equal(again.newlyDownloadedEpisodeCount, 0);
  assert.equal(again.reusedEpisodeCount, 3);
  assert.equal(again.items[0].episodes.length, 3);
  assert.equal(f.calls.length, 2);
});

test('a subset is requested by number and completes only what was asked', async t => {
  const f = await fixture(t);
  const result = await f.client.download({ seriesIds: ['770'], episodes: [2, 3], quality: '720p' });
  assert.deepEqual(f.calls[0], { platform: 'hongguo', workId: '770', episodes: [2, 3], quality: '720p', purpose: 'view' });
  assert.deepEqual(result.items[0].episodes.map(e => e.index), [2, 3]);
  assert.equal(result.complete, false);
});

test('without the work\'s episode count the series is never called complete and no journal is written', async t => {
  const f = await fixture(t, { episodeCount: null, title: null });
  const result = await f.client.download({ seriesIds: ['770'], episodes: [1] });
  assert.equal(result.ok, true);
  assert.equal(result.items[0].episodeCount, null);
  assert.equal(result.items[0].complete, false);
  assert.equal(result.items[0].title, '770');
  assert.deepEqual(await find(f.root, 'resume-state.json'), []);
});

test('episodes the service did not deliver fail the call with the reason and keep the good ones', async t => {
  const at = Date.UTC(2026, 10, 28, 2, 30);
  const f = await fixture(t, { shortfalls: { 2: { kind: 'retry', code: 'operation_failed', retryAt: at } } });
  const result = await f.client.download({ seriesIds: ['770'] });
  assert.equal(result.ok, false);
  assert.equal(result.code, 'operation_failed');
  assert.equal(result.retryable, true);
  assert.match(result.message, /第 2 集暂时失败，服务器在北京时间 10:30 起自动重试/);
  assert.equal(result.retainedEpisodeCount, 2);
  assert.equal(result.remainingEpisodeCount, 1);
  assert.equal((await find(f.root, 'download-manifest.json')).length, 0);
  assert.equal((await find(f.root, '0001.mp4')).length, 1);

  const limited = await fixture(t, { shortfalls: { 3: { kind: 'skipped' } } });
  const skipped = await limited.client.download({ seriesIds: ['770'] });
  assert.equal(skipped.code, 'daily_limit');
  assert.equal(skipped.retryable, false);
  assert.match(skipped.message, /今天的统一下载额度已用完，第 3 集没有下载/);

  const refused = await fixture(t, { shortfalls: { 1: { kind: 'failed', code: 'quality_unavailable', reason: '这一集没有 1080p' } } });
  const final = await refused.client.download({ seriesIds: ['770'], quality: '1080p' });
  assert.equal(final.code, 'quality_unavailable');
  assert.equal(final.retryable, false);
  assert.match(final.message, /第 1 集下载服务没有取到（这一集没有 1080p）/);
});

test('a file whose hash differs from the service receipt is refused and discarded', async t => {
  const f = await fixture(t, { badHash: true });
  const result = await f.client.download({ seriesIds: ['770'] });
  assert.equal(result.ok, false);
  assert.equal(result.code, 'checksum_mismatch');
  assert.deepEqual(await find(f.root, '.mp4'), []);
  assert.deepEqual(await find(f.root, '.part'), []);
});

test('a different file already at the final name is never overwritten', async t => {
  const f = await fixture(t);
  await f.client.download({ seriesIds: ['770'] });
  const manifestDir = (await find(f.root, 'download-manifest.json'))[0];
  const folder = join(f.root, manifestDir, '..', '测试剧-770');
  await writeFile(join(folder, '0001.mp4'), 'someone edited this');
  const result = await f.client.download({ seriesIds: ['770'] });
  assert.equal(result.ok, false);
  assert.equal(result.code, 'output_exists');
  assert.equal(await readFile(join(folder, '0001.mp4'), 'utf8'), 'someone edited this');
  assert.deepEqual(await find(f.root, '.part'), []);
});

test('service failures become coded results with their own sentence', async t => {
  const changed = await fixture(t, { throws: Object.assign(new Error('Muse source download: account-changed'), { code: 'account-changed' }) });
  const result = await changed.client.download({ seriesIds: ['770'] });
  assert.equal(result.ok, false);
  assert.equal(result.code, 'account_changed');
  assert.equal(result.retryable, true);
  assert.match(result.message, /Muse 账号变了/);
  const stopped = await fixture(t, { throws: Object.assign(new Error('Muse source download: cancelled'), { code: 'cancelled' }) });
  assert.equal((await stopped.client.download({ seriesIds: ['770'] })).code, 'source_service_stopped');
  const refused = await fixture(t, { throws: Object.assign(new Error('Muse source download: invalid-input'), { code: 'invalid-input', reason: '这部剧有 400 集，一次最多 300 集，请分批' }) });
  const big = await refused.client.download({ seriesIds: ['770'] });
  assert.equal(big.code, 'invalid_arguments');
  assert.equal(big.retryable, false);
  assert.match(big.message, /拒绝了这个请求：这部剧有 400 集，一次最多 300 集，请分批$/);
});

test('remoteMode decides between the service and the local engine', async t => {
  const unavailable = await fixture(t, { available: false });
  unavailable.client.downloadLocal = async () => ({ ok: true, local: true });
  assert.deepEqual(await unavailable.client.download({ seriesIds: ['770'] }), { ok: true, local: true });
  assert.equal(unavailable.calls.length, 0);

  const only = await fixture(t, { available: false }, { remoteMode: 'only' });
  only.client.downloadLocal = async () => { throw new Error('must not run locally'); };
  const refused = await only.client.download({ seriesIds: ['770'] });
  assert.equal(refused.ok, false);
  assert.equal(refused.code, 'source_service_unavailable');

  const unmounted = new HongguoDownloadClient({ outputRoot: tmpdir(), remoteMode: 'only' }, { source });
  t.after(() => unmounted.dispose());
  unmounted.downloadLocal = async () => { throw new Error('must not run locally'); };
  assert.equal((await unmounted.download({ seriesIds: ['770'] })).code, 'source_service_unavailable');

  const off = await fixture(t, { available: true }, { remoteMode: 'off' });
  off.client.downloadLocal = async () => ({ ok: true, local: true });
  assert.equal((await off.client.download({ seriesIds: ['770'] })).local, true);
  assert.equal(off.calls.length, 0);

  const broken = await fixture(t, {});
  broken.remote.available = async () => { throw new Error('network down'); };
  broken.client.downloadLocal = async () => ({ ok: true, local: true });
  assert.equal((await broken.client.download({ seriesIds: ['770'] })).local, true);
});

test('remoteMode and remotePurpose are validated', () => {
  assert.equal(resolveConfig({}).remoteMode, 'prefer');
  assert.equal(resolveConfig({}).remotePurpose, 'view');
  assert.throws(() => resolveConfig({ remoteMode: 'sometimes' }), /remoteMode/);
  assert.throws(() => resolveConfig({ remotePurpose: 'archive' }), /remotePurpose/);
});
