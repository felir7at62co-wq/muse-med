/**
 * Drama names looked up through the pinned engine's own Hongguo App search, which signs its requests with the same anonymous
 * playback device as downloads and does not log in. Searches run one at a time with a configured gap, pages are cached by
 * name, and a refusal pauses every search for a configured time, because a search channel blocked for asking too often
 * also stops downloads.
 */
import { setTimeout as sleep } from 'node:timers/promises';

/** Fold width, case, spaces and title punctuation so 《好一个 乖乖女》 equals 好一个乖乖女. */
export const folded = text => text.normalize('NFKC').toLowerCase().replace(/[\s\p{P}\p{S}]/gu, '');

/** HTTP statuses with which Hongguo refuses this server's searches; they say nothing about the drama. */
const REFUSED = new Set([403, 429, 444]);

const REASONS = {
  APP_TIMEOUT: '红果搜索超时', ETIMEDOUT: '红果搜索超时', APP_EMPTY: '红果搜索返回了空响应', EMPTY_RESPONSE: '红果搜索返回了空响应',
  APP_SCHEMA: '红果搜索的返回格式变了，下载引擎可能要更新', APP_TAB_MISSING: '红果搜索这次没有返回短剧结果',
  APP_CURSOR: '红果搜索的翻页凭据失效了', DEVICE_REGISTRATION_FAILED: '红果没有接受匿名播放设备的注册',
};

/** The HTTP status of a refused request or device registration, when the engine reports one. */
function statusOf(error, status) {
  if (Number.isSafeInteger(status)) return status;
  const registration = /^HTTP_(\d{3})$/u.exec(String(error?.registrationFailure ?? ''));
  return registration ? Number(registration[1]) : undefined;
}

/** Search Hongguo by drama name for the download tools and, as the `hongguoAppSearch` service, for `hongguo_search`. */
export class HongguoAppSearch {
  /**
   * @param {object} config Resolved plugin config: `titleSearchPages`, `titleSearchIntervalMs`, `titleSearchCacheMs`,
   *   `titleSearchMissCacheMs`, `titleSearchCacheEntries`, `titleSearchPauseMs` and `titleSearchTimeoutMs`.
   * @param {() => { searchApp?: Function, requestJson?: Function }} engine Loads the pinned engine; its one anonymous
   *   playback device serves searches and downloads alike.
   * @param {() => number} [now] Clock for the cache, the gap and the pause.
   */
  constructor(config, engine, now = Date.now) {
    this.config = config;
    this.engine = engine;
    this.now = now;
    this.cache = new Map();
    this.tail = Promise.resolve();
    this.lastAt = -Infinity;
    this.paused = null;
  }

  /** Result pages a name may read; each page is one search request. */
  get pages() { return this.config.titleSearchPages; }

  /**
   * Read one result page for a drama name. A cached page returns at once; otherwise the search waits for the searches
   * before it, then requests the pages it lacks up to `page` in order, because each page needs the cursor of the one before.
   * @param {string} words Drama name, at most 80 characters after cleaning.
   * @param {AbortSignal} signal Cancels the wait and the request.
   * @param {{ page?: number }} [options] Page number from 1 to `pages`; default 1.
   * @returns {Promise<{ state: 'ok', found: Array<{ seriesId: string, title: string, episodes?: number }>, page: number,
   *   hasMore: boolean, cached: boolean } | { state: 'failed', code: string, message: string, status?: number }>} That
   *   page in Hongguo's order, with whether Hongguo has a later page; or why there is none: `search_refused` while searches
   *   are paused after a refusal, `search_failed` otherwise.
   */
  find(words, signal, { page = 1 } = {}) {
    if (!Number.isSafeInteger(page) || page < 1 || page > this.pages) throw new RangeError(`page 必须是 1–${this.pages} 的整数`);
    const cached = this.cached(folded(words), page);
    if (cached) return Promise.resolve(cached);
    const run = this.tail.then(() => this.search(words, page, signal));
    this.tail = run.then(() => undefined, () => undefined);
    return run;
  }

  /**
   * The cached pages of a name, or an empty list once they are older than `titleSearchCacheMs` when they hold a drama of
   * exactly that name, or older than `titleSearchMissCacheMs` when they do not, so a new drama or a corrected name is found soon.
   */
  fresh(key) {
    const hit = this.cache.get(key);
    if (!hit) return [];
    const exact = hit.pages.some(page => page.found.some(item => folded(item.title) === key));
    return this.now() - hit.at < (exact ? this.config.titleSearchCacheMs : this.config.titleSearchMissCacheMs) ? hit.pages : [];
  }

  cached(key, page) {
    const pages = this.fresh(key), result = pages[page - 1];
    if (result) return { state: 'ok', found: result.found, page, hasMore: result.hasMore, cached: true };
    return pages.length && !pages.at(-1).hasMore ? { state: 'ok', found: [], page, hasMore: false, cached: true } : null;
  }

  refused() {
    const minutes = Math.max(1, Math.ceil((this.paused.until - this.now()) / 60000));
    return { state: 'failed', code: 'search_refused', ...(this.paused.status === undefined ? {} : { status: this.paused.status }),
      message: `红果搜索暂时用不了（${this.paused.reason}），这不是这部剧的问题。为了不连累下载，约 ${minutes} 分钟内不再向红果搜索。` };
  }

  async search(words, page, signal) {
    signal.throwIfAborted();
    const key = folded(words);
    const cached = this.cached(key, page);
    if (cached) return cached;
    if (this.paused && this.now() < this.paused.until) return this.refused();
    const engine = this.engine();
    if (typeof engine.searchApp !== 'function' || typeof engine.requestJson !== 'function') {
      return { state: 'failed', code: 'search_failed', message: '这份下载引擎没有带红果搜索。' };
    }
    const pages = this.fresh(key);
    while (pages.length < page && (!pages.length || pages.at(-1).hasMore)) {
      const failure = await this.fetchPage(words, pages, engine, signal);
      if (failure) return failure;
      this.cache.delete(key);
      this.cache.set(key, { at: this.now(), pages });
      while (this.cache.size > this.config.titleSearchCacheEntries) this.cache.delete(this.cache.keys().next().value);
    }
    const result = pages[page - 1];
    return { state: 'ok', found: result?.found ?? [], page, hasMore: result?.hasMore ?? false, cached: false };
  }

  /** Request the page after `pages` once the configured gap has passed; append it, or return why it failed. */
  async fetchPage(words, pages, { searchApp, requestJson }, signal) {
    const wait = this.lastAt + this.config.titleSearchIntervalMs - this.now();
    if (wait > 0) await sleep(wait, undefined, { signal });
    this.lastAt = this.now();
    let status;
    const request = async (signed, deadline) => {
      try {
        return await requestJson(signed.url, { method: 'GET', headers: signed.headers }, deadline,
          AbortSignal.any([signal, AbortSignal.timeout(Math.max(1, deadline - Date.now()))]));
      } catch (error) {
        status = Number(error?.status) || undefined;
        throw error;
      }
    };
    try {
      const result = await searchApp(words, { page: pages.length + 1, cursor: pages.at(-1)?.cursor ?? null,
        deadline: Date.now() + this.config.titleSearchTimeoutMs, request });
      const found = result.results.map(item => ({ seriesId: String(item.series_id), title: String(item.series_title),
        ...(Number.isSafeInteger(item.episode_count) && item.episode_count > 0 ? { episodes: item.episode_count } : {}) }));
      pages.push({ found, hasMore: result.hasMore === true, cursor: result.cursor });
      return null;
    } catch (error) {
      signal.throwIfAborted();
      const refusal = statusOf(error, status);
      // A business error on a signed request is how Hongguo rejects a signature it does not accept.
      if ((refusal !== undefined && REFUSED.has(refusal)) || error?.code === 'APP_BUSINESS') {
        this.paused = { until: this.now() + this.config.titleSearchPauseMs, status: refusal,
          reason: refusal !== undefined ? `HTTP ${refusal}，红果拒绝了我们服务器的搜索请求` : '红果不认这次搜索请求，可能是签名被拒' };
        return this.refused();
      }
      const reason = REASONS[error?.code] ?? (error?.name === 'TimeoutError' ? REASONS.APP_TIMEOUT
        : refusal !== undefined ? `红果搜索请求失败（HTTP ${refusal}）` : '连不上红果搜索');
      return { state: 'failed', code: 'search_failed', ...(refusal === undefined ? {} : { status: refusal }), message: `${reason}。` };
    }
  }
}
