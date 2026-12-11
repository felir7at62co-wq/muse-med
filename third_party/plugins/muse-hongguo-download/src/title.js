/** Drama names resolved to Hongguo series IDs through the team data station; no request goes to the Hongguo site. */

/** Characters a `title` argument may hold. */
export const TITLE_MAX_CHARS = 100;

const LINK_HINT = '红果剧集页链接里的那串数字就是 seriesId，有链接就直接填 seriesIds。';
const SEARCH_HINT = '也可以用 hongguo_search 查红果官网；官网不回应我们的服务器时会报 444，那不是这部剧的问题。';

/** Fold width, case, spaces and title punctuation so 《好一个 乖乖女》 equals 好一个乖乖女. */
const folded = text => text.normalize('NFKC').toLowerCase().replace(/[\s\p{P}\p{S}]/gu, '');

/** The service `@deepseek-ai/dsh-muse-account` provides as `museHongguoTitles`, checked here because this plugin cannot import its types. */
function lookupService(value) {
  return typeof value === 'object' && value !== null && typeof value.find === 'function' ? value : null;
}

const candidate = ({ seriesId, title, episodes, observedAt }) => ({ seriesId, title, ...(episodes === undefined ? {} : { episodes }), observedAt });

/**
 * Turn a request that names a drama into one with its series ID.
 * @param {Record<string, unknown>} args Tool arguments; exactly one of `seriesIds` and `title`.
 * @param {unknown} service The `museHongguoTitles` service, or undefined when the data station is off.
 * @returns {Promise<{ args: Record<string, unknown>, match?: object } | { result: object }>} The request to run, with the station
 *   record it used; or the result to return without running, naming the candidates or the next step.
 */
export async function resolveTitle(args, service) {
  const { title, ...rest } = args;
  if (title === undefined) {
    if (rest.seriesIds === undefined) return { result: { ok: false, code: 'invalid_request', message: '填 seriesIds（红果剧集编号）或 title（剧名）其中一个。' } };
    return { args: rest };
  }
  if (rest.seriesIds !== undefined) return { result: { ok: false, code: 'invalid_request', message: 'seriesIds 和 title 只填一个：有编号填编号，只有剧名填剧名。' } };
  const name = typeof title === 'string' ? title.trim() : '';
  if (!name || name.length > TITLE_MAX_CHARS) return { result: { ok: false, code: 'invalid_request', message: `title 是剧名，1–${TITLE_MAX_CHARS} 个字。` } };
  const titles = lookupService(service);
  if (!titles) return { result: { ok: false, code: 'title_lookup_unavailable', title: name,
    message: `这里没有接团队数据站，不能按剧名找编号，没有下载。${LINK_HINT}${SEARCH_HINT}` } };
  const lookup = await titles.find(name);
  if (lookup.state !== 'ok') return { result: { ok: false, code: 'title_lookup_failed', title: name, reason: lookup.reason,
    message: `团队数据站这次查不了（${lookup.reason}），没有下载。${lookup.reason === 'sign-in-required' ? '请用户先登录 Muse 账号。' : ''}${LINK_HINT}${SEARCH_HINT}` } };
  const exact = lookup.found.filter(item => folded(item.title) === folded(name));
  const ids = [...new Set(exact.map(item => item.seriesId))];
  if (ids.length === 1) return { args: { ...rest, seriesIds: ids }, match: { requested: name, source: 'data_station', ...candidate(exact[0]) } };
  if (ids.length > 1) return { result: { ok: false, code: 'title_ambiguous', title: name, candidates: exact.map(candidate),
    message: '团队数据站里有几部同名的剧，没有下载。按集数和收录时间挑一部，用它的 seriesId 再调用；分不清就把候选给用户选。' } };
  if (lookup.found.length) return { result: { ok: false, code: 'title_not_exact', title: name, candidates: lookup.found.map(candidate),
    message: `团队数据站没有剧名完全一样的剧，没有下载；下面是名字、简介或标签相近的${lookup.total > lookup.found.length ? `前 ${lookup.found.length} 部（共 ${lookup.total} 部）` : ''}。确认是其中一部就用它的 seriesId 再调用，拿不准就问用户。` } };
  return { result: { ok: false, code: 'title_not_found', title: name,
    message: `团队数据站没有收录这部剧，没有下载。${LINK_HINT}${SEARCH_HINT}` } };
}
