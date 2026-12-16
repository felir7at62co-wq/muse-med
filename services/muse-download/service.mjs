/**
 * The parts of the service put together: name search, jobs, housekeeping and the internal interface, around a
 * database, a gate, an engine and a storage that the caller opens. The process entry and the test service both build
 * the service here, so they cannot differ.
 */
import {createApi} from './api.mjs';
import {createJobs} from './jobs.mjs';
import {createSweep} from './sweep.mjs';
import {createTitles} from './titles.mjs';

/**
 * Put the service together.
 * @param {object} options
 * @param {object} options.store The service database.
 * @param {object} options.gate The gate.
 * @param {object} options.engine The engine adapter.
 * @param {object} options.storage Episode storage.
 * @param {object} options.jobs Job settings, as `createJobs` takes them.
 * @param {{cacheMs: number, missCacheMs: number, maxPages: number}} options.titles Name search settings.
 * @param {() => number} [options.now] Clock in milliseconds.
 * @param {(event: string, fields?: object) => void} [options.log] Operator log.
 * @returns {{jobs: object, sweep: object, api: object}}
 */
export function assemble({store, gate, engine, storage, novels = null, jobs: jobSettings, titles: titleSettings, now = Date.now, log = () => {}}) {
  const titles = createTitles({store, engine, gate, cacheMs: titleSettings.cacheMs, missCacheMs: titleSettings.missCacheMs, maxPages: titleSettings.maxPages,
    // A refused search closes the gate for downloads too: the refusal is about this server, not about the name.
    onRefusal(refusal) {
      gate.trip(refusal);
      store.addRefusal(refusal);
      log('refused', {stage: refusal.stage, code: refusal.code});
    }});
  const jobs = createJobs({store, engine, gate, storage, titles, config: jobSettings, now, log});
  const sweep = createSweep({store, storage, jobs, workRoot: jobSettings.workRoot, titleCacheMs: titleSettings.cacheMs, now, log});
  const api = createApi({jobs, store, novels, log, status: () => ({storage: storage.kind, housekeeping: sweep.last()})});
  return {jobs, sweep, api};
}
