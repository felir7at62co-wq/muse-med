/**
 * From what a person gave (a Hongguo series ID, a series page link, or a drama name) to one series ID.
 *
 * A name goes through the engine's own Hongguo App search. Each result page read is kept in the service's database, so
 * the same name is not searched twice: for a day when a kept page has a drama of exactly that name, for an hour when
 * none has, so a drama Hongguo has just added is found soon. Which pages to read and whether a name matches is decided
 * by the engine plugin's `resolveTitle`: only one drama with exactly that name downloads; anything else returns the
 * candidates. The public player also checks verified, unexpired titles belonging to the requesting member.
 */
import {searchRefusal} from './refusal.mjs';

/** A Hongguo series ID: a decimal string, as the engine plugin validates it. */
const ID = /^\d{1,30}$/u;
const LINK_HOSTS = ['hongguoduanju.com', 'www.hongguoduanju.com'];

/**
 * The series ID a Hongguo website link carries: `/detail?series_id=<id>` or `/player/<id>` with an optional episode.
 * @param {string} text A link pasted by a person.
 * @returns {string | null} The ID, or null when the text is not such a link.
 */
export function seriesIdFromUrl(text) {
  let url;
  try { url = new URL(text.trim()); } catch (error) { void error; return null; }
  if (!['http:', 'https:'].includes(url.protocol) || !LINK_HOSTS.includes(url.hostname)) return null;
  const detail = url.pathname === '/detail' ? url.searchParams.get('series_id') : null;
  const player = /^\/player\/(\d{1,30})(?:\/\d+)?\/?$/u.exec(url.pathname)?.[1] ?? null;
  const id = detail ?? player;
  return id && ID.test(id) ? id : null;
}

/**
 * The plugin's wording for its own tool, in this interface's field names.
 * @param {string} text A message of the plugin.
 * @returns {string} The message with `seriesId` and `seriesIds` written as `series_id`.
 */
export function interfaceWords(text) { return text.replaceAll(/seriesIds?/gu, 'series_id'); }

/**
 * Build the resolver.
 * @param {object} options
 * @param {object} options.store The service database (`title`, `saveTitle`).
 * @param {object} options.engine The engine adapter (`search`, `resolveTitle`).
 * @param {object} options.gate The gate (`request`).
 * @param {number} options.cacheMs How long a searched name's result pages are kept when one has a drama of exactly that name.
 * @param {number} options.missCacheMs How long they are kept when none has.
 * @param {number} options.maxPages The furthest result page a caller may ask for.
 * @param {(refusal: object) => void} [options.onRefusal] Called when Hongguo refuses a search, with the refused step,
 *   what Hongguo answered, the asking account and the search's own message.
 * @returns {{resolve: Function}}
 */
export function createTitles({store, engine, gate, cacheMs, missCacheMs, maxPages, onRefusal = () => {}}) {
  /** A kept result page that is still good to answer from; the plugin's own search keeps its pages by the same rule. */
  function keptPage(key, number) {
    const page = store.title(key, number, cacheMs);
    if (!page || page.ageMs < missCacheMs) return page;
    for (let other = 1; other <= maxPages; other++) {
      if (store.title(key, other, cacheMs)?.found.some(item => engine.folded(item.title) === key)) return page;
    }
    return null;
  }

  /** One page of search results for a name, from the database when a kept page is still good. */
  async function readPage(name, number, signal, accountId) {
    const key = engine.folded(name);
    const kept = keptPage(key, number);
    if (kept) return {state: 'ok', found: kept.found, page: number, hasMore: kept.hasMore, cached: true};
    try { await gate.request(signal); } catch (error) {
      if (error?.code !== 'gate_closed') throw error;
      return {state: 'failed', code: 'search_paused', message: `红果刚拒绝过我们服务器的请求，服务器暂停向红果发请求到 ${new Date(error.until).toTimeString().slice(0, 5)}，这段时间不搜索。`};
    }
    const answer = await engine.search(name, number, signal);
    if (answer.state === 'ok') {
      store.saveTitle(key, number, {found: answer.found, hasMore: answer.hasMore === true});
      // A search hint must not overwrite a verified public title, shrink an entire-series request or confirm availability.
      if (engine.sourceMode !== 'public') {
        for (const item of answer.found) store.saveSeries({seriesId: item.seriesId, title: item.title, episodeCount: item.episodes ?? null});
      }
    } else {
      if (answer.code === 'search_failed' && answer.status === 401) {
        const refused = {...answer, code: 'search_refused', message: '红果拒绝了本次剧名搜索（HTTP 401），已暂停请求。'};
        onRefusal({...searchRefusal(refused), accountId, message: refused.message});
        return refused;
      }
      const refusal = searchRefusal(answer);
      if (refusal) onRefusal({...refusal, accountId, message: answer.message});
    }
    return answer;
  }

  return {
    /**
     * Find the series a request means.
     * @param {{series_id?: string, url?: string, title?: string, pages?: number, account?: {id: string}}} request Exactly one
     *   of the three; `pages` (1 to `maxPages`, default 1) is how many result pages a name may read when the first has
     *   no exact match; `account` is recorded with a refused search.
     * @param {AbortSignal} signal Cancels a search.
     * @returns {Promise<{seriesId: string, found: object} | {error: object}>} The series and how it was found, or the answer
     *   to return without creating a job: `invalid_request`, `title_ambiguous`, `title_not_exact`, `title_not_found`,
     *   `search_refused`, `search_paused` or `search_failed`, with candidates when there are any.
     */
    async resolve(request, signal) {
      const given = ['series_id', 'url', 'title'].filter(key => request[key] !== undefined && request[key] !== null && request[key] !== '');
      if (given.length !== 1) return {error: {ok: false, code: 'invalid_request', reason: '剧名（title）、红果编号（series_id）、剧集页链接（url）三样只给一样。'}};
      if (given[0] === 'series_id') {
        if (typeof request.series_id !== 'string' || !ID.test(request.series_id)) return {error: {ok: false, code: 'invalid_request', reason: 'series_id 是红果剧集编号，一串数字。'}};
        return {seriesId: request.series_id, found: {by: 'series_id'}};
      }
      if (given[0] === 'url') {
        const seriesId = typeof request.url === 'string' ? seriesIdFromUrl(request.url) : null;
        if (!seriesId) return {error: {ok: false, code: 'invalid_request', reason: '这不是红果剧集页的链接，或者链接里没有剧集编号。可以改给剧名。'}};
        return {seriesId, found: {by: 'url'}};
      }
      const pages = request.pages === undefined ? 1 : request.pages;
      if (!Number.isSafeInteger(pages) || pages < 1 || pages > maxPages) return {error: {ok: false, code: 'invalid_request', reason: `pages 是 1 到 ${maxPages} 的整数。`}};
      const accountId = typeof request.account?.id === 'string' ? request.account.id : null;
      const read = new Set();
      // The plugin reads a later page only while no drama on the pages so far has exactly this name, up to `pages`.
      const appSearch = {
        pages,
        async find(name, _signal, {page = 1} = {}) {
          const answer = await readPage(name, page, signal, accountId);
          if (answer.state === 'ok') read.add(page);
          return answer;
        },
      };
      const resolved = await engine.resolveTitle({title: request.title}, {appSearch}, signal);
      // Only a successful search can be complemented. Never save a personal match in the shared search cache.
      const miss = ['title_not_found', 'title_not_exact'].includes(resolved.result?.code);
      if (engine.sourceMode === 'public' && accountId && read.size && (miss || resolved.match)) {
        const requested = request.title.trim();
        const own = store.ownCatalogTitles(accountId, requested);
        const hit = resolved.match;
        if (own.length > 1 || (own.length === 1 && hit && own[0].series_id !== hit.seriesId)) {
          const candidates = hit ? [{series_id: hit.seriesId, title: hit.title, episodes: hit.episodes},
            ...own.filter(item => item.series_id !== hit.seriesId)] : own;
          return {error: {ok: false, code: 'title_ambiguous', pages_read: read.size, candidates,
            reason: '有多部同名剧，没有下载。请核对候选剧号，用 series_id 指定一部。'}};
        }
        if (miss && own.length === 1) {
          const {series_id: seriesId, title, episodes} = own[0];
          return {seriesId, found: {by: 'title', source: 'own_catalog', requested, title, episodes, pages_read: read.size}};
        }
      }
      if (resolved.result) {
        // The plugin words its answers for its own tool; this interface calls the same things `series_id`.
        const {candidates, message, ...rest} = resolved.result;
        return {error: {...rest, reason: interfaceWords(message),
          ...(candidates ? {candidates: candidates.map(({seriesId, ...item}) => ({series_id: seriesId, ...item}))} : {}), pages_read: read.size}};
      }
      const {requested, seriesId, title, episodes} = resolved.match;
      return {seriesId, found: {by: 'title', requested, title, ...(episodes === undefined ? {} : {episodes}), pages_read: read.size}};
    },
  };
}
