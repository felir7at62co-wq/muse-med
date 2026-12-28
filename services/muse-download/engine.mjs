/**
 * The download engine, loaded from a directory that holds one copy of the `muse-hongguo-download` plugin.
 *
 * Nothing of the engine is rewritten here. The plugin's client downloads, decrypts, validates and resumes; its App
 * search finds dramas by name with the same anonymous device; its `resolveTitle` and `previewFacts` decide name matches
 * and preview verdicts. This module adds what a shared server needs around it: every request to Hongguo first takes
 * its turn at the gate, and the engine directory can be swapped for another copy without touching the service.
 */
import {readFile} from 'node:fs/promises';
import {createRequire} from 'node:module';
import {join} from 'node:path';
import {pathToFileURL} from 'node:url';

const plugin = (directory, file) => import(pathToFileURL(join(directory, file)).href);

/**
 * The plugin's pure functions and its pinned upstream revision.
 * @param {string} directory The plugin copy.
 * @returns {Promise<{revision: string, folded: Function, resolveTitle: Function, preview: Function}>} `revision` reads
 *   `<upstream version>@<first ten characters of the upstream commit>`.
 */
export async function pluginParts(directory) {
  const [source, search, title, preview] = await Promise.all([readFile(join(directory, 'SOURCE.json'), 'utf8').then(JSON.parse),
    plugin(directory, 'src/app-search.js'), plugin(directory, 'src/title.js'), plugin(directory, 'src/preview.js')]);
  return {revision: `${source.version}@${String(source.revision).slice(0, 10)}`, folded: search.folded, resolveTitle: title.resolveTitle,
    preview: (series, episodes) => preview.previewFacts(series, episodes)};
}

/** Let every catalog and play-address lookup of the plugin's source take its turn at the gate, one lookup per turn. */
function gatedSource(source, gate) {
  return {
    get identity() { return source.identity; },
    load: () => source.load(),
    withQuality: quality => gatedSource(source.withQuality(quality), gate),
    async episodes(id, signal) {
      await gate.request(signal);
      return source.episodes(id, signal);
    },
    async videoUrls(ids, signal, seriesId, options = {}) {
      const result = new Map();
      for (const vid of ids) {
        await gate.request(signal);
        for (const [key, value] of await source.videoUrls([vid], signal, seriesId, options)) result.set(key, value);
      }
      return result;
    },
  };
}

/**
 * Enable the service's open-prefix catalog format only for the official public player. All item, playback, host, DNS
 * and file checks still run in the plugin. The queue submits explicit episode numbers and never asks for a closed one.
 * @param {typeof import('../../third_party/plugins/muse-hongguo-download/src/client.js').HongguoDownloadClient} Client Base plugin.
 * @returns The official-player client for the server.
 */
export function officialPlayerClient(Client) {
  return class extends Client {
    player(id, episode, signal, options) {
      return super.player(id, episode, signal, {...options, allowOpenPrefix: true});
    }
  };
}

/**
 * Load the engine.
 * @param {object} options
 * @param {string} options.directory The plugin copy to load.
 * @param {string} options.subprocessModule File of the `@deepseek-ai/dsh-subprocess-local` entry the plugin's video
 *   processes run under: `lib/index.js` of a built checkout, or `src/index.ts` when the service runs under tsx.
 * @param {string} [options.cordisModule] File of the `@deepseek-ai/cordis` entry; by default the one the subprocess
 *   module itself resolves, so both use one Cordis.
 * @param {object} options.gate The gate; each request to Hongguo waits for `gate.request`.
 * @param {string} options.workRoot Directory the engine downloads into before episodes are stored.
 * @param {object} options.plugin Plugin settings: `ffmpegExecutable`, `ffprobeExecutable`, `bytevc2Executable`, `quality`,
 *   and any other field the plugin's configuration accepts.
 * @returns {Promise<object>} The adapter the service uses: `revision`, `folded`, `resolveTitle`, `preview`, `search`,
 *   `info`, `download`, `dispose`.
 */
export async function loadEngine({directory, subprocessModule, cordisModule, gate, workRoot, plugin: settings}) {
  const parts = await pluginParts(directory);
  const cordis = cordisModule ?? createRequire(subprocessModule).resolve('@deepseek-ai/cordis');
  const [{HongguoDownloadClient}, {HongguoAppSearch}, {JackotomSource}, {officialRequest}, {resolveConfig}, {Context}, {default: SubprocessLocal}] = await Promise.all([
    plugin(directory, 'src/client.js'), plugin(directory, 'src/app-search.js'), plugin(directory, 'src/jackotom.js'), plugin(directory, 'src/network.js'),
    plugin(directory, 'src/config.js'), import(pathToFileURL(cordis).href), import(pathToFileURL(subprocessModule).href)]);
  const ctx = new Context();
  await ctx.plugin(SubprocessLocal);
  const request = async (value, kind, signal, options) => {
    await gate.request(signal);
    return officialRequest(value, kind, signal, options);
  };
  // No waiting retry after a refusal: `retries: 0` makes an HTTP 429 or 5xx end the batch, and the job manager decides.
  const official = settings?.sourceMode === 'public';
  const config = resolveConfig({sourceMode: 'legacy', outputRoot: workRoot, maxSeries: 1, sourceRetries: 1, requestTimeoutMs: 60000,
    ...settings, retries: 0, ...(official ? {sourceRetries: 0, rateLimitResumes: 0, concurrency: 1, mediaBatchSize: 1} : {})});
  // One source for the whole process. Its engine holds the anonymous device, so every batch and every search reuses one
  // registration; a source per batch would register a new device with Hongguo each time.
  const source = gatedSource(new JackotomSource(config, undefined, ctx.subprocess), gate);
  const Client = official ? officialPlayerClient(HongguoDownloadClient) : HongguoDownloadClient;
  const client = new Client(config, {subprocess: ctx.subprocess, request, source});
  const appSearch = new HongguoAppSearch(client.config, () => source.load());

  return {
    ...parts, sourceMode: config.sourceMode,
    /** One page of Hongguo App search results for a drama name, with whether Hongguo has a later page. */
    search: (name, page, signal) => appSearch.find(name, signal, {page}),
    /** A drama's title and episode counts, or the plugin's failure result. */
    async info(seriesId, signal) {
      const result = await client.info({seriesIds: [seriesId]}, signal);
      return result.ok ? {ok: true, ...result.items[0]} : result;
    },
    /** Download and validate the given episodes; returns the plugin's receipt, or its failure result. */
    download: ({seriesId, quality, episodes, outputDir}, signal) => client.download({seriesIds: [seriesId], episodes, quality, outputDir}, signal, workRoot, {mode: 'workspace-write'}),
    async dispose() {
      await client.dispose();
      await ctx.fiber.dispose();
    },
  };
}
