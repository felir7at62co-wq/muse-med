/**
 * Drama names resolved to Hongguo series IDs: through the engine's own Hongguo App search, reading a later result page only
 * while no exact name has turned up, and through the team data station only when that search cannot answer.
 */
import { folded } from './app-search.js';

/** Characters a `title` argument may hold. */
export const TITLE_MAX_CHARS = 100;

/** Candidates a name that matches no drama exactly lists at most. */
const CANDIDATE_LIMIT = 10;

const LINK_HINT = '红果剧集页链接里的那串数字就是 seriesId，有链接就直接填 seriesIds。';

/** The service `@deepseek-ai/dsh-muse-account` provides as `museHongguoTitles`, checked here because this plugin cannot import its types. */
function stationService(value) {
  return typeof value === 'object' && value !== null && typeof value.find === 'function' ? value : null;
}

const searchCandidate = ({ seriesId, title, episodes }) => ({ seriesId, title, ...(episodes === undefined ? {} : { episodes }) });
const stationCandidate = ({ seriesId, title, episodes, observedAt }) => ({ seriesId, title, ...(episodes === undefined ? {} : { episodes }), observedAt });

/** Exact-name matches among `found`: one downloads, several are candidates; null when there is none. */
function exactMatch(name, rest, found) {
  const exact = found.filter(item => folded(item.title) === folded(name));
  const ids = [...new Set(exact.map(item => item.seriesId))];
  if (ids.length === 1) return { args: { ...rest, seriesIds: ids }, match: { requested: name, source: 'hongguo_app_search', ...searchCandidate(exact[0]) } };
  if (ids.length > 1) return { result: { ok: false, code: 'title_ambiguous', title: name, candidates: exact.map(searchCandidate),
    message: '红果上有几部同名的剧，没有下载。按集数挑一部，用它的 seriesId 再调用；分不清就把候选给用户选。' } };
  return null;
}

/** Names Hongguo search found without an exact match, or nothing at all; `pages` says how many pages were read. */
function notExact(name, found, pages, extra = {}, before = '') {
  if (!found.length) return { result: { ok: false, code: 'title_not_found', title: name, ...extra,
    message: `${before}红果上现在搜不到叫这个名字的剧，没有下载；可能剧名有出入，也可能已经下架。先和用户核对剧名（错字、漏字、第几季）。${LINK_HINT}` } };
  const shown = found.slice(0, CANDIDATE_LIMIT);
  return { result: { ok: false, code: 'title_not_exact', title: name, candidates: shown.map(searchCandidate), ...extra,
    message: `${before}${before ? `红果搜索前 ${pages} 页里没有剧名完全一样的剧` : `红果上现在找不到剧名完全一样的剧（搜了前 ${pages} 页）`}，没有下载；下面是搜到的前 ${shown.length} 部，按红果给的顺序。`
      + '确认是其中一部就用它的 seriesId 再调用；都不是就请用户给更准的剧名或红果剧集页链接。' } };
}

/** The answer from the team data station after the App search failed for `problem`. */
async function fromStation(name, rest, titles, problem) {
  const before = `${problem.message}改查团队数据站：`;
  const lookup = await titles.find(name);
  if (lookup.state !== 'ok') return { result: { ok: false, code: 'title_lookup_failed', title: name, search: problem, reason: lookup.reason,
    message: `${before}数据站这次也查不了（${lookup.reason}），没有下载。${lookup.reason === 'sign-in-required' ? '请用户先登录 Muse 账号。' : ''}${LINK_HINT}` } };
  const exact = lookup.found.filter(item => folded(item.title) === folded(name));
  const ids = [...new Set(exact.map(item => item.seriesId))];
  if (ids.length === 1) return { args: { ...rest, seriesIds: ids }, match: { requested: name, source: 'data_station', search: problem, ...stationCandidate(exact[0]) } };
  if (ids.length > 1) return { result: { ok: false, code: 'title_ambiguous', title: name, search: problem, candidates: exact.map(stationCandidate),
    message: `${before}数据站里有几部同名的剧，没有下载。按集数和收录时间挑一部，用它的 seriesId 再调用；分不清就把候选给用户选。` } };
  if (lookup.found.length) return { result: { ok: false, code: 'title_not_exact', title: name, search: problem, candidates: lookup.found.map(stationCandidate),
    message: `${before}没有剧名完全一样的剧，没有下载；下面是名字、简介或标签相近的${lookup.total > lookup.found.length ? `前 ${lookup.found.length} 部（共 ${lookup.total} 部）` : ''}。确认是其中一部就用它的 seriesId 再调用，拿不准就问用户。` } };
  return { result: { ok: false, code: 'title_not_found', title: name, search: problem,
    message: `${before}数据站只收上过红果榜单的剧，这部没收录，没有下载。${LINK_HINT}` } };
}

/**
 * Turn a request that names a drama into one with its series ID.
 * @param {Record<string, unknown>} args Tool arguments; exactly one of `seriesIds` and `title`.
 * @param {{ appSearch?: { find: Function }, titles?: unknown }} sources The App search, and the `museHongguoTitles` service
 *   when the data station is on.
 * @param {AbortSignal} signal Cancels the search.
 * @returns {Promise<{ args: Record<string, unknown>, match?: object } | { result: object }>} The request to run, with the
 *   drama it found and where; or the result to return without running, naming the candidates or the next step.
 */
export async function resolveTitle(args, { appSearch, titles } = {}, signal = new AbortController().signal) {
  const { title, ...rest } = args;
  if (title === undefined) {
    if (rest.seriesIds === undefined) return { result: { ok: false, code: 'invalid_request', message: '填 seriesIds（红果剧集编号）或 title（剧名）其中一个。' } };
    return { args: rest };
  }
  if (rest.seriesIds !== undefined) return { result: { ok: false, code: 'invalid_request', message: 'seriesIds 和 title 只填一个：有编号填编号，只有剧名填剧名。' } };
  const name = typeof title === 'string' ? title.trim() : '';
  if (!name || name.length > TITLE_MAX_CHARS) return { result: { ok: false, code: 'invalid_request', message: `title 是剧名，1–${TITLE_MAX_CHARS} 个字。` } };
  let problem = { code: 'search_unavailable', message: '这里没有接红果搜索（只在开源引擎模式下可用）。' };
  const found = [];
  let pages = 0;
  if (appSearch) {
    for (let page = 1; page <= appSearch.pages; page++) {
      const search = await appSearch.find(name, signal, { page });
      if (search.state !== 'ok') {
        problem = { code: search.code, message: search.message, ...(search.status === undefined ? {} : { status: search.status }) };
        break;
      }
      pages = page;
      for (const item of search.found) if (!found.some(seen => seen.seriesId === item.seriesId)) found.push(item);
      const exact = exactMatch(name, rest, found);
      if (exact) return exact;
      if (!search.hasMore) return notExact(name, found, pages);
    }
    if (pages === appSearch.pages) return notExact(name, found, pages);
  }
  const station = stationService(titles);
  if (station) {
    const answer = await fromStation(name, rest, station, problem);
    // When a later page failed, the station's empty answer would hide what the earlier pages found.
    return answer.result?.code === 'title_not_found' && found.length
      ? notExact(name, found, pages, { search: problem }, `${problem.message}数据站也没有收录。`) : answer;
  }
  if (found.length) return notExact(name, found, pages, { search: problem }, problem.message);
  return { result: { ok: false, code: problem.code, title: name, ...(problem.status === undefined ? {} : { status: problem.status }),
    message: `${problem.message}这里也没接团队数据站，没法按剧名找编号，没有下载。${LINK_HINT}` } };
}
