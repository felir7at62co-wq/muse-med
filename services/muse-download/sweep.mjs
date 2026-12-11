/**
 * The service's own housekeeping, run every hour: delete episodes whose keeping time is over, forget old name
 * searches, clear download leftovers nobody is working on, and check that stored episodes cannot be read without a
 * link. Expiry is done here and not by a bucket rule, so no bucket setting is involved.
 */
import {readdir, rm} from 'node:fs/promises';
import {join} from 'node:path';

/**
 * Build the housekeeping.
 * @param {object} options
 * @param {object} options.store The service database.
 * @param {object} options.storage Episode storage: `remove`, `selfCheck`.
 * @param {object} options.jobs The job manager, for `downloading()`.
 * @param {string} options.workRoot The engine's download directory.
 * @param {number} options.titleCacheMs How long a searched name is kept.
 * @param {() => number} [options.now] Clock in milliseconds.
 * @param {(event: string, fields?: object) => void} [options.log] Operator log.
 * @returns {{run: () => Promise<object>, start: (intervalMs: number) => void, stop: () => void, last: () => object | null}}
 */
export function createSweep({store, storage, jobs, workRoot, titleCacheMs, now = Date.now, log = () => {}}) {
  let timer = null, running = null, last = null;

  async function run() {
    let removed = 0, failed = 0;
    for (const episode of store.expiredEpisodes()) {
      try {
        await storage.remove(episode.key);
        store.dropEpisode(episode.series_id, episode.quality, episode.idx);
        removed++;
      } catch (error) {
        // The row stays, so the next run tries again and the file is never forgotten while it still exists.
        failed++;
        log('expiry_failed', {seriesId: episode.series_id, episode: episode.idx, name: error?.name ?? 'Error', code: error?.code ?? null});
      }
    }
    store.dropOldTitles(titleCacheMs);
    // A download directory without a download in flight is left over from a stop or a crash.
    let leftovers = 0;
    for (const entry of await readdir(workRoot).catch(error => { if (error.code === 'ENOENT') return []; throw error; })) {
      if (jobs.downloading().some(item => `${item.series_id}-${item.quality}` === entry)) continue;
      await rm(join(workRoot, entry), {recursive: true, force: true});
      leftovers++;
    }
    const probe = store.anyEpisode();
    const check = probe ? await storage.selfCheck(probe.key).catch(error => ({ok: null, message: `没查成（${error?.code ?? error?.name ?? 'Error'}）`})) : {ok: true, skipped: true};
    if (check.ok === false) log('storage_readable_without_link', {});
    last = {at: now(), removed, failed, leftovers, storage: check};
    if (removed || failed || leftovers) log('swept', {removed, failed, leftovers});
    return last;
  }

  const once = () => { running ??= run().catch(error => { log('sweep_error', {name: error?.name ?? 'Error', code: error?.code ?? null}); return null; }).finally(() => { running = null; }); return running; };
  return {
    run: once,
    /** Run now and then every `intervalMs`. */
    start(intervalMs) {
      void once();
      timer = setInterval(() => { void once(); }, intervalMs);
      timer.unref?.();
    },
    stop() { if (timer) clearInterval(timer); timer = null; },
    /** The result of the latest run: when, how many episodes were deleted, and the storage check. */
    last: () => last,
  };
}
