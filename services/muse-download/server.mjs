/**
 * The download service process: `node server.mjs`, configured by `MUSE_DL_*` environment variables (README.md).
 *
 * It opens the database, loads the engine, serves the internal interface on a Unix socket and, with local storage,
 * the file listener on a loopback port. Jobs that were open when the process last stopped are marked interrupted;
 * nothing is requested from Hongguo for them. On SIGTERM or SIGINT it aborts its downloads, waits for the engine's
 * video processes to exit, and closes.
 */
import {mkdir} from 'node:fs/promises';
import {pathToFileURL} from 'node:url';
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

async function openStorage(config, env) {
  if (config.storage.kind === 'local') {
    const storage = await openLocalStorage({root: config.paths.objects, secretPath: config.paths.linkSecret, publicBase: config.storage.publicBase,
      loopbackBase: config.storage.loopbackBase});
    const files = createFiles({storage, log});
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
  const store = openStore(config.paths.database);
  const gate = createGate({maxActive: config.gate.maxActive, perMinute: config.gate.perMinute, pauseMs: config.gate.pauseMs, quietMs: config.gate.quietMs,
    busy: createBusyProbe({patterns: config.gate.busyPatterns})});
  const engine = await loadEngine({...config.engine, gate, workRoot: config.paths.workRoot});
  const {storage, files} = await openStorage(config, env);
  const {jobs, sweep, api} = assemble({store, gate, engine, storage, jobs: config.jobs, titles: config.titles, log});
  jobs.recover();
  await api.listen(config.socket.path, config.socket.mode);
  sweep.start(config.sweep.intervalMs);
  log('started', {engine: engine.revision, storage: storage.kind, maxActive: config.gate.maxActive, perMinute: config.gate.perMinute, dailyEpisodes: config.jobs.dailyEpisodes});
  return {
    async close() {
      sweep.stop();
      await api.close();
      await jobs.close();
      await files?.close();
      await engine.dispose();
      store.close();
      log('stopped');
    },
  };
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
