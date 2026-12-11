/**
 * Try one engine copy against the real Hongguo with a few episodes, before the service is switched to it.
 *
 *   node verify-engine.mjs --engine <plugin dir> --subprocess <module file> --work <new empty dir> \
 *     [--cordis <module file>] [--episodes 1,2] [--per-minute 30] [--quality auto] [--ffmpeg <file>] [--ffprobe <file>] [--bytevc2 <file>] \
 *     <drama name | series ID | series page link> ...
 *
 * It runs the same code as the service (name search, gate, jobs, local storage) on a database in memory, one drama
 * after another, and stops at the first refusal. It prints one JSON report: per drama what was found and each
 * downloaded episode's real length, then how many episodes and requests this run cost. The exit status is 0 only when
 * every drama finished. The episodes stay under `<work>/objects` for a look; delete the directory afterwards.
 */
import {mkdir, readdir} from 'node:fs/promises';
import {isAbsolute, join} from 'node:path';
import {setTimeout as sleep} from 'node:timers/promises';
import {parseArgs} from 'node:util';
import {loadEngine} from './engine.mjs';
import {createGate} from './gate.mjs';
import {assemble} from './service.mjs';
import {openLocalStorage} from './storage-local.mjs';
import {openStore} from './store.mjs';

const {values, positionals} = parseArgs({allowPositionals: true, options: {
  engine: {type: 'string'}, subprocess: {type: 'string'}, cordis: {type: 'string'}, work: {type: 'string'}, episodes: {type: 'string', default: '1,2'},
  'per-minute': {type: 'string', default: '30'}, quality: {type: 'string', default: 'auto'}, ffmpeg: {type: 'string'}, ffprobe: {type: 'string'}, bytevc2: {type: 'string'},
}});
const usage = message => { process.stderr.write(`${message}\n用法见本文件开头的说明。\n`); process.exit(2); };
for (const name of ['engine', 'subprocess', 'work']) if (!values[name] || !isAbsolute(values[name])) usage(`--${name} 要给绝对路径。`);
for (const name of ['cordis', 'ffmpeg', 'ffprobe', 'bytevc2']) if (values[name] && !isAbsolute(values[name])) usage(`--${name} 要给绝对路径。`);
const episodes = values.episodes.split(',').map(Number);
if (!episodes.length || episodes.some(number => !Number.isSafeInteger(number) || number < 1)) usage('--episodes 是逗号分开的集号。');
const perMinute = Number(values['per-minute']);
if (!Number.isSafeInteger(perMinute) || perMinute < 1 || perMinute > 600) usage('--per-minute 是 1 到 600 的整数。');
if (!positionals.length) usage('至少给一部剧：剧名、红果编号或剧集页链接。');

await mkdir(values.work, {recursive: true, mode: 0o700});
if ((await readdir(values.work)).length) usage('--work 要是一个空目录：下载的文件各放各的空目录。');
const workRoot = join(values.work, 'work');
await mkdir(workRoot, {mode: 0o700});

const store = openStore(':memory:');
const gate = createGate({maxActive: 1, perMinute, pauseMs: 3_600_000});
const engine = await loadEngine({directory: values.engine, subprocessModule: values.subprocess, cordisModule: values.cordis, gate, workRoot,
  plugin: Object.fromEntries([['ffmpegExecutable', values.ffmpeg], ['ffprobeExecutable', values.ffprobe], ['bytevc2Executable', values.bytevc2]].filter(([, value]) => value))});
const storage = await openLocalStorage({root: join(values.work, 'objects'), secretPath: join(values.work, 'link-secret'), publicBase: 'http://verify.invalid',
  loopbackBase: 'http://verify.invalid'});
const {jobs} = assemble({store, gate, engine, storage, titles: {cacheMs: 86_400_000, maxPages: 3},
  jobs: {quality: values.quality, batchSize: 5, retainMs: 86_400_000, dailyEpisodes: episodes.length * positionals.length, pauseMs: 3_600_000, workRoot, linkTtlSec: 3600,
    maxLinkTtlSec: 86_400, maxEpisodes: 100, resumeDelayMs: 5000, searchWaitMs: 120_000, minFreeBytes: 0, diskPollMs: 60_000}});

const account = {id: 'verify-engine', name: '引擎验证'};
const dramas = [];
let stopped = false;
const stop = () => { stopped = true; };
process.once('SIGINT', stop);
process.once('SIGTERM', stop);
try {
  for (const drama of positionals) {
    if (stopped || gate.status().closedUntil) { dramas.push({asked: drama, state: 'skipped', reason: '前面已经被红果拒绝或被中止，这部没有试。'}); continue; }
    const how = /^\d{1,30}$/u.test(drama) ? {series_id: drama} : /^https?:\/\//iu.test(drama) ? {url: drama} : {title: drama, pages: 3};
    let job = await jobs.start({account, client: 'test', episodes, quality: values.quality, ...how});
    while (job.ok && ['queued', 'running'].includes(job.state) && !stopped) {
      await sleep(1000);
      job = jobs.get(account.id, job.job_id);
    }
    if (!job.ok) { dramas.push({asked: drama, state: 'not_started', code: job.code, reason: job.reason, ...(job.candidates ? {candidates: job.candidates} : {})}); continue; }
    dramas.push({asked: drama, state: job.state, ...(job.code ? {code: job.code} : {}), ...(job.reason ? {reason: job.reason} : {}), series: job.series, found: job.found,
      done_episodes: job.done_episodes, failed: job.failed, preview_notice: job.preview_notice,
      episodes: job.episodes.map(({episode, seconds, expected_seconds: stated, bytes, width, height, preview_suspected: preview}) => ({episode, seconds, stated_seconds: stated, bytes, width, height, preview_suspected: preview}))});
  }
} finally {
  await jobs.close();
  await engine.dispose();
}
const status = gate.status();
const report = {engine: engine.revision, ok: dramas.every(drama => drama.state === 'done'), dramas, episodes_downloaded: store.storedTotals().episodes,
  requests_sent: status.requestsSinceStart, refused: status.lastRefusal, files: join(values.work, 'objects')};
store.close();
process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
process.exit(report.ok ? 0 : 1);
