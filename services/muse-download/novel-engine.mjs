/** Load the existing Fanqie client and its managed Python subprocess without adding any source protocol. */
import {createRequire} from 'node:module';
import {join, isAbsolute, resolve} from 'node:path';
import {pathToFileURL, fileURLToPath} from 'node:url';
import {FanqieClient} from './novel-engine/src/client.js';
const owned = fileURLToPath(new URL('./novel-engine', import.meta.url));

/** Check Python dependencies without constructing a source session or opening a network connection.
 * @param {object} subprocess Managed subprocess provider.
 * @param {object} config Resolved client runtime settings.
 * @param {string} cwd Installed plugin directory.
 * @returns {Promise<void>} Settles after the probe exits; missing dependencies reject startup.
 */
export async function probeNovelRuntime(subprocess, config, cwd) {
  const signal = AbortSignal.timeout(config.requestTimeoutMs);
  const python = await subprocess.resolveExecutable(config.pythonExecutable, undefined, signal);
  const handle = subprocess.spawn({argv: [python, '-I', '-B', '-X', 'utf8', join(owned, 'python/engine.py'), config.approvedCatalog, '--check'], cwd,
    stdio: {stdout: {maxBytes: 256}, stderr: {maxBytes: 256}}, signal, graceMs: config.graceMs});
  try {
    const outcome = await handle.done; await handle.waitForExit(); signal.throwIfAborted();
    if (outcome.exitCode !== 0 || outcome.signal) throw new TypeError('小说 Python 或已授权书目不可用。');
  } finally { handle.terminate(); await Promise.allSettled([handle.done, handle.waitForExit()]); }
}

/** Adapt a managed FanqieClient; the service never exposes its raw output.
 * @param {object} client Existing client with managed process and staging ownership.
 * @returns {object} Private search, directory, download and disposal operations.
 */
export function adaptNovelClient(client) {
  return {
    search: (query, passback, workspace, signal) => client.call('search', {query, ...(passback ? {passback} : {})}, workspace,
      AbortSignal.any([AbortSignal.timeout(client.config.searchTimeoutMs), ...(signal ? [signal] : [])])),
    info: (bookId, workspace, signal) => client.call('info', {bookIds: [bookId]}, workspace, signal),
    download: (bookId, workspace, signal) => client.call('download', {bookIds: [bookId]}, workspace, signal),
    dispose: () => client.dispose(),
  };
}

/** Load the fixed service-owned client and verify its local runtime before advertising readiness.
 * @param {object} options Deployment settings and built subprocess/Cordis module locations.
 * @returns {Promise<object>} Private engine adapter; disposal waits for all client work.
 */
export async function loadNovelEngine({config, subprocessModule, cordisModule}) {
  if (config.web) {
    const {openOnlineReader} = await import('./novel-online.mjs');
    return openOnlineReader(config);
  }
  if (resolve(config.directory) !== owned || !isAbsolute(config.approvedCatalog || '')) throw new TypeError('请指定服务自有引擎及独立的授权书目。');
  const cordis = cordisModule ?? createRequire(subprocessModule).resolve('@deepseek-ai/cordis');
  const [{Context}, {default: SubprocessLocal}] = await Promise.all([
    import(pathToFileURL(cordis).href), import(pathToFileURL(subprocessModule).href),
  ]);
  const ctx = new Context();
  try {
    await ctx.plugin(SubprocessLocal);
    const client = new FanqieClient({pythonExecutable: config.pythonExecutable, networkMode: 'direct', maxBooks: 1, batchSize: 1,
      maxBookBytes: config.maxBookBytes, maxChapterBytes: config.maxChapterBytes, callTimeoutMs: config.callTimeoutMs,
      searchTimeoutMs: config.searchTimeoutMs, requestTimeoutMs: config.requestTimeoutMs}, ctx.subprocess, config.approvedCatalog);
    await probeNovelRuntime(ctx.subprocess, {...client.config, approvedCatalog: config.approvedCatalog}, owned);
    const adapter = adaptNovelClient(client);
    return {...adapter, async dispose() { await client.dispose(); await ctx.fiber.dispose(); }};
  } catch (error) { await ctx.fiber.dispose(); throw error; }
}
