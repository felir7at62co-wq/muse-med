/**
 * Test support: a stand-in for Hongguo, and the whole service on top of it, with no network.
 *
 * The stand-in answers searches, catalogs and downloads from a list of made-up dramas and writes small files where the
 * real engine writes validated episodes. Name matching and preview verdicts are the real plugin functions, read from
 * the plugin copy in this repository. The gateway's tests for its download tools can start the service with
 * `startTestService` and talk to its socket.
 */
import {createHash} from 'node:crypto';
import {mkdir, mkdtemp, rm, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {setTimeout as sleep} from 'node:timers/promises';
import {fileURLToPath} from 'node:url';
import {pluginParts} from './engine.mjs';
import {createGate} from './gate.mjs';
import {assemble} from './service.mjs';
import {openLocalStorage} from './storage-local.mjs';
import {openStore} from './store.mjs';

/** The plugin copy tests read: `MUSE_DL_TEST_PLUGIN_DIR`, or the one in this repository. */
export const PLUGIN_DIR = process.env.MUSE_DL_TEST_PLUGIN_DIR
  || fileURLToPath(new URL('../../third_party/plugins/muse-hongguo-download/', import.meta.url));

/**
 * A stand-in engine.
 * @param {object} options
 * @param {Array<{seriesId: string, title: string, episodes: number, accessible?: number, seconds?: (index: number) => number, stated?: (index: number) => number}>} options.dramas
 *   What this Hongguo has: `seconds` is an episode's downloaded length, `stated` the length Hongguo states for it.
 * @param {string} options.workRoot Directory the stand-in writes episode files into.
 * @param {number} [options.pageSize] Dramas on one search result page.
 * @param {object} [options.gate] When given, each pretended request takes its turn at the gate like a real one.
 * @returns {Promise<object>} The engine adapter, plus `calls` (every search, catalog read and download it was asked for),
 *   `failNext(result)` to make the next search, catalog read or download return a failure result, and `slowSearch(ms)`.
 */
export async function fakeEngine({dramas, workRoot, gate, pageSize = 10}) {
  const parts = await pluginParts(PLUGIN_DIR);
  const calls = {search: [], info: [], download: []};
  const failures = [];
  const delays = {search: 0};
  const drama = id => dramas.find(item => item.seriesId === id);
  const turn = async signal => { if (gate) await gate.request(signal); };
  return {
    ...parts, revision: 'fake@0000000000', calls,
    failNext(result) { failures.push(result); },
    /** Make every later search take this long. */
    slowSearch(ms) { delays.search = ms; },
    async search(name, page, signal) {
      calls.search.push({name, page});
      signal?.throwIfAborted();
      if (delays.search) await sleep(delays.search, undefined, {signal});
      const failure = failures[0]?.state === 'failed' ? failures.shift() : null;
      if (failure) return failure;
      const key = parts.folded(name);
      const all = dramas.filter(item => parts.folded(item.title).includes(key)).map(item => ({seriesId: item.seriesId, title: item.title, episodes: item.episodes}));
      return {state: 'ok', found: all.slice((page - 1) * pageSize, page * pageSize), page, hasMore: all.length > page * pageSize, cached: false};
    },
    async info(seriesId, signal) {
      calls.info.push(seriesId);
      await turn(signal);
      if (failures.length) return failures.shift();
      const item = drama(seriesId);
      if (!item) return {ok: false, code: 'invalid_catalog', message: '红果目录不完整、集号异常或包含未开放分集'};
      return {ok: true, seriesId, title: item.title, episodeCount: item.episodes, accessibleEpisodeCount: item.accessible ?? null};
    },
    async download({seriesId, quality, episodes, outputDir}, signal) {
      calls.download.push({seriesId, quality, episodes: [...episodes]});
      await turn(signal);
      if (failures.length) return failures.shift();
      const item = drama(seriesId);
      if (!item || episodes.some(number => number > item.episodes)) return {ok: false, complete: false, code: 'episode_not_found', message: '请求集号不在此剧完整列表中'};
      const folder = join(workRoot, outputDir, `hongguo-${createHash('sha256').update(episodes.join(',')).digest('hex').slice(0, 12)}`);
      await mkdir(folder, {recursive: true});
      const records = [];
      for (const index of episodes) {
        await turn(signal);
        const bytes = Buffer.from(`${seriesId}/${quality}/${index}`);
        const path = join(folder, `${String(index).padStart(4, '0')}.mp4`);
        await writeFile(path, bytes);
        records.push({index, title: `第${index}集`, path, bytes: bytes.length, sha256: createHash('sha256').update(bytes).digest('hex'),
          durationSeconds: item.seconds ? item.seconds(index) : 60 + index, expectedDurationSeconds: item.stated ? item.stated(index) : null,
          webAvailable: item.accessible === undefined ? null : index <= item.accessible, width: 720, height: 1280, videoCodec: 'h264'});
      }
      return {ok: true, complete: episodes.length === item.episodes, path: folder,
        items: [{seriesId, title: item.title, episodeCount: item.episodes, accessibleEpisodeCount: item.accessible ?? null, episodes: records}]};
    },
    async dispose() {},
  };
}

/**
 * The service on a stand-in engine, in a temporary directory.
 * @param {object} [options]
 * @param {Array<object>} [options.dramas] What the stand-in Hongguo has.
 * @param {object} [options.gate] Gate settings that replace the defaults (`maxActive`, `perMinute`, `pauseMs`, `busy`, ...).
 * @param {object} [options.config] Job settings that replace the defaults.
 * @param {number} [options.maxPages] The furthest search result page a request may ask for.
 * @param {number} [options.pageSize] Dramas on one search result page of the stand-in.
 * @param {() => number} [options.now] Clock in milliseconds.
 * @param {string} [options.socket] Unix socket path to serve the internal interface on.
 * @returns {Promise<object>} `jobs`, `sweep`, `engine`, `gate`, `store`, `storage`, `directory`, `socket` (when served) and `close()`.
 */
export async function startTestService({dramas = [], gate: gateOptions = {}, config = {}, maxPages = 3, pageSize = 10, now = Date.now, socket} = {}) {
  const directory = await mkdtemp(join(tmpdir(), 'muse-download-test-'));
  const workRoot = join(directory, 'work');
  await mkdir(workRoot, {recursive: true});
  const store = openStore(':memory:', {now});
  const gate = createGate({maxActive: 1, perMinute: 600000, pauseMs: 60000, quietMs: 0, pollMs: 5, now, ...gateOptions});
  const engine = await fakeEngine({dramas, workRoot, gate, pageSize});
  const storage = await openLocalStorage({root: join(directory, 'objects'), secretPath: join(directory, 'link-secret'),
    publicBase: 'https://download.test', loopbackBase: 'http://127.0.0.1:1', now});
  const settings = {quality: 'auto', batchSize: 5, retainMs: 7 * 86400000, dailyEpisodes: 0, pauseMs: gateOptions.pauseMs ?? 60000, workRoot,
    linkTtlSec: 3600, maxLinkTtlSec: 86400, maxEpisodes: 2000, resumeDelayMs: 1, searchWaitMs: 2000, minFreeBytes: 0, diskPollMs: 5, ...config};
  const {jobs, sweep, api} = assemble({store, gate, engine, storage, jobs: settings, titles: {cacheMs: 86400000, missCacheMs: 3600000, maxPages}, now});
  if (socket) await api.listen(socket);
  return {jobs, sweep, engine, gate, store, storage, directory, socket,
    async close() {
      await api.close();
      await jobs.close();
      store.close();
      await rm(directory, {recursive: true, force: true});
    }};
}
