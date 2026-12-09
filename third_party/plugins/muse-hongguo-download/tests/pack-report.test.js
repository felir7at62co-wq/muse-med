/** Pack report: which platforms' SDK playback helpers a packed tarball carries (feedback 5ad3a795). */
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { c as createTar } from 'tar';
import { packedSdkPlayback, sdkPlaybackPackReport } from '../scripts/sdk-playback-payload.mjs';

/** Pack the given relative files into `<directory>/plugin.tgz` the way `npm pack` lays them out, and return its path. */
async function tarball(directory, files) {
  for (const file of files) {
    await mkdir(dirname(join(directory, file)), { recursive: true });
    await writeFile(join(directory, file), '');
  }
  const archive = join(directory, 'plugin.tgz');
  await createTar({ gzip: true, file: archive, cwd: directory }, files);
  return archive;
}

test('lists the platforms whose helper sits at the path the plugin resolves, in resolver order', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'hongguo-pack-report-'));
  try {
    const archive = await tarball(directory, [
      'package/package.json',
      'package/native/sdk-playback/linux-x64/hongguo-sdk-playback',
      'package/native/sdk-playback/darwin-arm64/hongguo-sdk-playback',
      'package/native/sdk-playback/win32-x64/hongguo-sdk-playback',
      'native/sdk-playback/darwin-x64/hongguo-sdk-playback',
    ]);
    const platforms = packedSdkPlayback(archive);
    assert.deepEqual(platforms, ['darwin-arm64', 'linux-x64']);
    assert.deepEqual(sdkPlaybackPackReport(platforms), { warning: false, message: 'SDK playback helper packed for: darwin-arm64, linux-x64' });
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test('warns when the tarball carries no helper and names where an installed host can still find one', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'hongguo-pack-report-'));
  try {
    const report = sdkPlaybackPackReport(packedSdkPlayback(await tarball(directory, ['package/package.json'])));
    assert.equal(report.warning, true);
    assert.match(report.message, /carries no SDK playback helper/u);
    assert.match(report.message, /MUSE_SDK_PLAYBACK_BIN/u);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});
