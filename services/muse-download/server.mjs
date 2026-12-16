/**
 * The download service process: `node server.mjs`, configured by `MUSE_DL_*` environment variables (README.md).
 *
 * It opens the database, loads the engine, serves the internal interface on a Unix socket and, with local storage,
 * the file listener on a loopback port. Jobs that were open when the process last stopped are marked interrupted;
 * nothing is requested from Hongguo for them. On SIGTERM or SIGINT it aborts its downloads, waits for the engine's
 * video processes to exit, and closes.
 */
import {mkdir} from 'node:fs/promises';
import {join} from 'node:path';
import {pathToFileURL} from 'node:url';
import {createApi} from './api.mjs';
import {createBusyProbe} from './busy.mjs';
import {loadConfig} from './config.mjs';
import {loadEngine} from './engine.mjs';
import {createFiles} from './files.mjs';
import {createGate} from './gate.mjs';
import {assemble} from './service.mjs';
import {openLocalStorage} from './storage-local.mjs';
import {openStore} from './store.mjs';

/** One JSON line per event on standard output. Events never carry a link, a key or a media address. */
const log = (event, fields = {}) => { process.stdout.write(`${JSON.stringify({at: new Date().toISOString(), event, ...fields})}\n`); };

async function openStorage(config, env, allow) {
  if (config.storage.kind === 'local') {
    const storage = await openLocalStorage({root: config.paths.objects, secretPath: config.novelsOnly ? null : config.paths.linkSecret, publicBase: config.storage.publicBase,
      loopbackBase: config.storage.loopbackBase});
    const files = createFiles({storage, allow, log});
    await files.listen(config.files.port, config.files.host);
    return {storage, files};
  }
  // Loaded only for TOS, so a machine without the gateway's TOS client and keys can still run on local storage.
  const [{openTosStorage}, {loadTosConfig}] = await Promise.all([import('./storage-tos.mjs'), import('../muse-accounts/tos-client.mjs')]);
  const tos = loadTosConfig(env);
  if (!tos) throw new TypeError('MUSE_DL_STORAGE=tos 需要 FW_TOS_ACCESS_KEY_ID、FW_TOS_ACCESS_KEY_SECRET 和 FW_TOS_BUCKET。');
  return {storage: openTosStorage({config: tos, prefix: config.storage.prefix}), files: null};
}

/**
 * Start the service.
 * @param {Record<string, string | undefined>} [env] Environment to read the settings from.
 * @returns {Promise<{close: () => Promise<void>}>} `close` stops the downloads and releases everything.
 */
export async function startService(env = process.env) {
  const config = loadConfig(env);
  await mkdir(config.paths.workRoot, {recursive: true, mode: 0o700});
  const store = config.novelsOnly ? null : openStore(config.paths.database);
  const gate = config.novelsOnly ? null : createGate({maxActive: config.gate.maxActive, perMinute: config.gate.perMinute, pauseMs: config.gate.pauseMs, quietMs: config.gate.quietMs,
    busy: createBusyProbe({patterns: config.gate.busyPatterns})});
  let engine, storage, files, novels, novelEngine, novelFiles, jobs, sweep, api, novelTimer;
  const close = async () => {
    sweep?.stop(); if (novelTimer) clearInterval(novelTimer);
    const results = [];
    for (const release of [() => api?.close(), () => jobs?.close(), () => novels?.close(), () => novelFiles?.close(), () => files?.close(), () => novelEngine?.dispose(), () => engine?.dispose()]) {
      try { await release(); } catch (error) { results.push(error); }
    }
    store?.close();
    if (results.length) throw new AggregateError(results, 'Download service cleanup failed');
  };
  try {
    if (!config.novelsOnly) engine = await loadEngine({...config.engine, gate, workRoot: config.paths.workRoot});
    ({storage, files} = await openStorage(config, env, config.novels?.web ? key => novels?.allowsFile(key) === true : undefined));
    if (config.novels) {
      const [{loadNovelEngine}, {openNovels}] = await Promise.all([import('./novel-engine.mjs'), import('./novels.mjs')]);
      novelEngine = await loadNovelEngine({config: config.novels, subprocessModule: config.engine.subprocessModule, cordisModule: config.engine.cordisModule});
      let novelStorage = storage;
      if (config.novels.fileDelivery) {
        const {port, publicBase} = config.novels.fileDelivery;
        novelStorage = await openLocalStorage({root: join(config.paths.dataDir, 'novel-objects'), secretPath: join(config.paths.dataDir, 'novel-link-secret'),
          publicBase, loopbackBase: `http://127.0.0.1:${port}`});
        novelFiles = createFiles({storage: novelStorage, log}); await novelFiles.listen(port);
      }
      novels = await openNovels({engine: novelEngine, storage: novelStorage, config: config.novels, log});
      await novels.sweep();
      novelTimer = setInterval(() => { novels.sweep().catch(error => log('novel_sweep_failed', {name: error?.name ?? 'Error'})); }, config.sweep.intervalMs);
      novelTimer.unref();
    }
    if (config.novelsOnly) {
      api = createApi({novels, log, status: () => ({mode: 'novels', storage: storage.kind})});
    } else {
      ({jobs, sweep, api} = assemble({store, gate, engine, storage, novels, jobs: config.jobs, titles: config.titles, log}));
      jobs.recover();
    }
    await api.listen(config.socket.path, config.socket.mode);
    sweep?.start(config.sweep.intervalMs);
    if (config.novelsOnly) log('started', {mode: 'novels', storage: storage.kind, network: !!config.novels.network});
    else log('started', {engine: engine.revision, storage: storage.kind, novels: !!novels, maxActive: config.gate.maxActive, perMinute: config.gate.perMinute, dailyEpisodes: config.jobs.dailyEpisodes});
    return {async close() { await close(); log('stopped'); }};
  } catch (error) {
    await close();
    if (config.novels) throw new TypeError('启用小说的下载服务未能启动，请检查本机依赖、目录和文件端口。', {cause: error});
    throw error;
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const service = await startService().catch(error => {
    log('start_failed', {message: error instanceof TypeError ? error.message : `${error?.name ?? 'Error'}: ${error?.message ?? ''}`});
    process.exit(1);
  });
  let stopping = false;
  for (const signal of ['SIGTERM', 'SIGINT']) {
    process.on(signal, () => {
      if (stopping) return;
      stopping = true;
      service.close().then(() => process.exit(0), error => { log('stop_failed', {name: error?.name ?? 'Error'}); process.exit(1); });
    });
  }
}
