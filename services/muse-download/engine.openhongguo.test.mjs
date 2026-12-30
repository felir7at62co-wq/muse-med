/** The Openhongguo engine adapter, against a fake CLI and a fake ffprobe. */
import assert from 'node:assert/strict';
import {chmod, mkdir, mkdtemp, rm, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {test} from 'node:test';
import {loadEngine} from './engine.mjs';

test('the Openhongguo engine maps catalog, title search and download receipts', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'ohg-engine-'));
  t.after(() => rm(directory, {recursive: true, force: true}));
  const engineDir = join(directory, 'engine');
  await mkdir(engineDir);
  const ohg = join(engineDir, 'ohg');
  await writeFile(ohg, `#!/usr/bin/env node
const fs = require('fs');
const args = process.argv.slice(2);
if (args[0] === 'info') console.log(JSON.stringify({id: args[1], title: '测试剧', episode_count: 2}));
else if (args[0] === 'episodes') console.log(JSON.stringify({items: [{number: 1, duration_seconds: 10, playable: true}, {number: 2, duration_seconds: 10, playable: true}]}));
else if (args[0] === 'search') console.log(JSON.stringify({items: [{id: '1234567890123456789', title: '测试剧', episode_count: 2}], has_more: false}));
else if (args[0] === 'download') {
  const dir = args[args.indexOf('--dir') + 1];
  for (const number of args[args.indexOf('--episodes') + 1].split(',').map(Number)) {
    const path = dir + '/第' + String(number).padStart(3, '0') + '集.mp4';
    fs.writeFileSync(path, 'fake');
    console.log(number + '\\t' + path + '\\t4');
  }
} else process.exit(2);
`);
  await chmod(ohg, 0o755);
  const ffprobe = join(directory, 'ffprobe');
  await writeFile(ffprobe, `#!/usr/bin/env node
console.log(JSON.stringify({streams: [{codec_name: 'h264', width: 1080, height: 1920}], format: {duration: '10.0'}}));
`);
  await chmod(ffprobe, 0o755);
  const workRoot = join(directory, 'work');
  await mkdir(workRoot);
  const engine = await loadEngine({directory: engineDir, gate: {request: async () => {}}, workRoot,
    plugin: {ffmpegExecutable: join(directory, 'ffmpeg'), ffprobeExecutable: ffprobe}});
  const signal = new AbortController().signal;
  assert.deepEqual(await engine.info('1234567890123456789', signal), {ok: true, seriesId: '1234567890123456789', title: '测试剧',
    episodeCount: 2, accessibleEpisodeCount: 2});
  assert.deepEqual((await engine.search('测试', 1, signal)).found[0], {seriesId: '1234567890123456789', title: '测试剧', episodes: 2});
  const resolved = await engine.resolveTitle({title: '测试剧'}, {appSearch: {pages: 1, find: async () => ({
    state: 'ok', found: [{seriesId: '1234567890123456789', title: '测试剧', episodes: 2}], hasMore: false})}}, signal);
  assert.equal(resolved.match.seriesId, '1234567890123456789');
  const result = await engine.download({seriesId: '1234567890123456789', quality: 'auto', episodes: [1, 2], outputDir: 'SERIES-auto'}, signal);
  assert.equal(result.ok, true);
  assert.equal(result.complete, true);
  assert.deepEqual(result.items[0].episodes.map(episode => episode.index), [1, 2]);
  assert.equal(result.items[0].episodes[0].width, 1080);
  assert.equal(result.items[0].episodes[0].height, 1920);
  assert.equal(result.items[0].episodes[0].durationSeconds, 10);
  assert.equal(result.items[0].episodes[0].expectedDurationSeconds, 10);
  assert.equal(result.items[0].episodes[0].sha256, 'b5d54c39e66671c9731b9f471e585d8262cd4f54963f0c93082d8dcf334d4c78');
  await engine.dispose();
});
