/** Parse only JSON data embedded in public Hongguo pages; never execute page scripts. */
export const ORIGIN = 'https://hongguoduanju.com';
export const BOARDS = Object.freeze(['hot-drama', 'hot-real-drama', 'hot-ai-drama', 'hot-comic-drama']);
/** The official keyword endpoint's first window; later pages are not enumerated by this plugin. */
export const SEARCH_WINDOW_LIMIT = 10;

/** Public search did not provide a complete, usable response; this is never an empty-result assertion. */
export class SearchUnavailableError extends Error {
  constructor(reason) {
    super(`HONGGUO_SEARCH_UNAVAILABLE: ${reason}`);
    this.name = 'SearchUnavailableError';
    this.code = 'HONGGUO_SEARCH_UNAVAILABLE';
  }
}

export class IncompletePageError extends Error {
  constructor() { super('Public page ended before its streamed data completed'); this.name = 'IncompletePageError'; }
}

const record = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const text = value => typeof value === 'string' ? value.replace(/\\u002[fF]/g, '/') : '';
const strings = value => Array.isArray(value) ? value.filter(x => typeof x === 'string').map(text) : [];

/** Decode an HTML attribute without interpreting markup or JavaScript. */
export function decodeEntities(value) {
  return value.replace(/&(#x[\da-f]+|#\d+|quot|apos|amp|lt|gt);/gi, (whole, code) => {
    if (code[0] === '#') {
      const n = code[1].toLowerCase() === 'x' ? parseInt(code.slice(2), 16) : Number(code.slice(1));
      return n > 0 && n <= 0x10ffff && !(n >= 0xd800 && n <= 0xdfff) ? String.fromCodePoint(n) : '\ufffd';
    }
    return ({ quot: '"', apos: "'", amp: '&', lt: '<', gt: '>' })[code.toLowerCase()] ?? whole;
  });
}

/** Read the first balanced JSON object following a known assignment. */
function assignmentObject(html, name) {
  const match = new RegExp(`(?:window\\.)?${name}\\s*=\\s*`).exec(html);
  if (!match) return null;
  const start = match.index + match[0].length;
  if (html[start] !== '{') throw new Error(`${name} must contain JSON, not executable code`);
  let depth = 0, quoted = false, escaped = false;
  for (let i = start; i < html.length; i++) {
    const c = html[i];
    if (quoted) {
      if (escaped) escaped = false;
      else if (c === '\\') escaped = true;
      else if (c === '"') quoted = false;
    } else if (c === '"') quoted = true;
    else if (c === '{' || c === '[') depth++;
    else if (c === '}' || c === ']') {
      if (--depth === 0) return JSON.parse(html.slice(start, i + 1));
    }
  }
  throw new Error(`Truncated ${name} JSON`);
}

/**
 * Extract a route's initial JSON plus streamed loader JSON attributes. `mergeLoaderData` announces a streamed key with an
 * `s` entry; the value arrives as a `p` entry there or as a `data-fn-name="r"` script whose arguments are
 * `[route, key, value]`. An `r` script with other arguments resolves nothing.
 * @param {string} html Public page HTML.
 * @param {string} route Loader route ID.
 * @param {{allowPending?: boolean, needed?: string[]}} [options] `allowPending` returns whatever arrived; `needed` names
 *   the keys whose missing value makes the page incomplete, otherwise every announced key must arrive.
 * @returns {Record<string, unknown>} Initial loader data with every streamed value that arrived.
 */
export function routeData(html, route, { allowPending = false, needed } = {}) {
  const root = assignmentObject(html, '_ROUTER_DATA');
  const initial = root?.loaderData?.[route];
  const result = record(initial) ? { ...initial } : {};
  let found = record(initial);
  const pending = new Set(), resolved = new Set();
  const resolve = (key, value) => {
    pending.delete(key); resolved.add(key);
    // Fixed own-property definition also makes __proto__ inert.
    Object.defineProperty(result, key, { value, enumerable: true, configurable: true });
  };
  for (const match of html.matchAll(/<script\b([^>]*)>/gi)) {
    const attrs = {};
    for (const a of match[1].matchAll(/([\w-]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g)) attrs[a[1]] = decodeEntities(a[2] ?? a[3]);
    const name = attrs['data-fn-name'];
    if (name !== 'mergeLoaderData' && name !== 'r') continue;
    const args = JSON.parse(attrs['data-fn-args'] ?? 'null');
    if (!Array.isArray(args) || args[0] !== route) continue;
    found = true;
    if (name === 'r') {
      if (args.length === 3 && typeof args[1] === 'string') resolve(args[1], args[2]);
      continue;
    }
    if (!Array.isArray(args[1])) throw new Error('Invalid streamed loader entries');
    for (const entry of args[1]) {
      if (!record(entry) || typeof entry.key !== 'string' || !Array.isArray(entry.routerDataFnArgs)
        || typeof entry.routerDataFnArgs[0] !== 'string') throw new Error('Invalid streamed loader JSON');
      if (entry.routerDataFnName === 's') { if (!resolved.has(entry.key)) pending.add(entry.key); continue; }
      if (entry.routerDataFnName !== 'p') throw new Error('Unsupported streamed loader encoding');
      if (entry.routerDataFnArgs[1] != null) throw new Error('Public page loader reported an error');
      resolve(entry.key, JSON.parse(entry.routerDataFnArgs[0]));
    }
  }
  const missing = needed ? [...pending].filter(key => needed.includes(key)) : [...pending];
  if (missing.length && !allowPending) throw new IncompletePageError();
  if (!found) throw new Error(`Public page data missing for ${route}; page changed or access is restricted`);
  return result;
}

/** Preserve count text and distinguish absent/unsupported data from zero. */
export function parseCount(raw, label = '收藏') {
  const original = typeof raw === 'string' ? raw : null;
  const normalized = original?.replace(/\s/g, '').replaceAll(',', '').replaceAll('，', '').replace(new RegExp(`${label}$`), '') ?? '';
  const match = /^(\d+(?:\.\d+)?)(万|亿)?$/.exec(normalized);
  if (!match) return { raw: original, value: null, approximate: false, precisionStep: null };
  const multiplier = match[2] === '万' ? 10000 : match[2] === '亿' ? 100000000 : 1;
  if (!match[2] && !/^\d+$/.test(match[1])) return { raw: original, value: null, approximate: false, precisionStep: null };
  const value = Number(match[1]) * multiplier;
  if (!Number.isSafeInteger(Math.round(value)) || value < 0) return { raw: original, value: null, approximate: false, precisionStep: null };
  const decimals = (match[1].split('.')[1] ?? '').length;
  return { raw: original, value: Math.round(value), approximate: !!match[2], precisionStep: multiplier / (10 ** decimals) };
}

function id(value) {
  if (typeof value !== 'string' || !/^\d{1,30}$/.test(value)) throw new Error('Invalid or missing string series ID');
  return value;
}
function publicImage(value) {
  try { const url = new URL(text(value)); return url.protocol === 'https:' ? url.href : null; } catch { return null; }
}
function watchPage(value, seriesId) {
  if (typeof value !== 'string') return null;
  try {
    const url = new URL(text(value), ORIGIN);
    return url.origin === ORIGIN && new RegExp(`^/player/${seriesId}(?:/\\d+)?$`).test(url.pathname) && !url.search && !url.hash ? url.href : null;
  } catch { return null; }
}
function baseItem(value) {
  const seriesId = id(value.seriesId ?? value.series_id);
  const title = text(value.title ?? value.series_name);
  if (!title.trim()) throw new Error(`Missing title for series ${seriesId}`);
  return { seriesId, title, url: `${ORIGIN}/detail?series_id=${seriesId}`, urlKind: 'official_detail_page', watchPageUrl: watchPage(value.playHref, seriesId), watchPageKind: 'official_web_player_page_not_video_file', coverUrl: publicImage(value.cover ?? value.series_cover),
    description: text(value.description ?? value.series_intro), tags: strings(value.tags) };
}
function updateDate(data, html) {
  if (typeof data.updatedText === 'string') return data.updatedText;
  const match = html.match(/(\d{1,2}月\d{1,2}日已更新[^<"]*)/);
  return match ? decodeEntities(match[1]) : null;
}

/** Preserve the three displayed counts and identify unknown source fields on each observation. */
function rankingMetrics(collection, likes, heat) {
  const metrics = { collection, likes, heat };
  const missingMetrics = Object.entries(metrics).filter(([, count]) => count.value === null)
    .map(([field, count]) => ({ field, reason: count.raw === null ? 'not_displayed' : 'unparseable' }));
  return { ...metrics, missingMetrics };
}

/** Parse one ranking page, rejecting wrong-page/cached or changed responses. */
export function parseRanking(html, { board, page, sourceUrl, fetchedAt }) {
  if (!BOARDS.includes(board)) throw new Error('Unknown ranking board');
  let data;
  try { data = routeData(html, `rank_${board}/page`); }
  catch (error) {
    if (!(error instanceof IncompletePageError)) throw error;
    return parseRenderedRanking(html, { board, page, sourceUrl, fetchedAt });
  }
  const content = data.content;
  if (!record(content) || content.isSuccess !== true || !Array.isArray(content.rankList)) throw new Error('Ranking data unavailable');
  const pagination = content.pagination;
  if (!record(pagination) || pagination.pageNum !== page || !Number.isInteger(pagination.totalPages)
    || pagination.totalPages < page || pagination.totalPages > 100) throw new Error('Invalid or mismatched ranking pagination');
  const updated = updateDate(data, html);
  const items = content.rankList.map(row => {
    if (!record(row) || !Number.isInteger(row.rank) || row.rank < 1) throw new Error('Invalid ranking entry');
    const metrics = rankingMetrics(parseCount(row.favoriteText), parseCount(row.likeText, '点赞'), parseCount(row.heatText, '热度'));
    return { ...baseItem(row), collection: metrics.collection, likes: metrics.likes, heat: metrics.heat, scoreText: text(row.scoreText) || null,
      episodeCount: Array.isArray(row.episodeVids) ? row.episodeVids.length : null,
      observation: { board, page, rank: row.rank, sourceUrl, fetchedAt, updateDate: updated, sourceFormat: 'embedded_json', ...metrics } };
  });
  if (items.length === 0) throw new Error('Ranking page unexpectedly empty');
  return { items, page, totalPages: pagination.totalPages, updateDate: updated };
}

/** Extract only visible text from one known server-rendered card element. */
function visibleMarkup(html) {
  return html.replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, '').replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, '').replace(/<!--[\s\S]*?-->/g, '');
}
function visibleText(html) {
  return decodeEntities(visibleMarkup(html).replace(/<\/(?:li|p|div|h2|a|span)>/gi, ' ').replace(/<[^>]*>/g, '')).replace(/\s+/g, ' ').trim();
}
function attr(tag, name) {
  for (const token of tag.matchAll(/([^\s=/>]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/g)) {
    if (token[1].toLowerCase() === name) return decodeEntities(token[2] ?? token[3] ?? token[4] ?? '');
  }
  return null;
}
function sourceWatchLink(html, seriesId) {
  for (const link of visibleMarkup(html).matchAll(/<a\b(?:[^>"']|"[^"]*"|'[^']*')*>/gi)) {
    const verified = watchPage(attr(link[0], 'href'), seriesId);
    if (verified) return verified;
  }
  return null;
}

/** Recover visible SSR cards when the site's matching streamed JSON promise is unfinished. */
function parseRenderedRanking(html, { board, page, sourceUrl, fetchedAt }) {
  const rendered = visibleMarkup(html);
  if (!/<article\b/i.test(rendered)) throw new IncompletePageError();
  const data = routeData(html, `rank_${board}/page`, { allowPending: true });
  if (data.pageNum !== page || typeof data.canonicalUrl !== 'string' || new URL(data.canonicalUrl).origin !== ORIGIN
    || new URL(data.canonicalUrl).pathname !== `/rank/${board}`) throw new Error('Rendered ranking metadata mismatch');
  const navigation = [...rendered.matchAll(/<nav\b([^>]*)>([\s\S]*?)<\/nav>/gi)].find(x => attr(x[1], 'aria-label') === '榜单分页');
  if (!navigation) throw new IncompletePageError();
  let totalPages = page;
  for (const link of navigation[2].matchAll(/<a\b[^>]*>/gi)) {
    const href = attr(link[0], 'href');
    if (!href) continue;
    const url = new URL(href, ORIGIN);
    if (url.origin !== ORIGIN || url.pathname !== `/rank/${board}`) continue;
    const n = Number(url.searchParams.get('page') ?? '1');
    if (Number.isInteger(n) && n > 0 && n <= 100) totalPages = Math.max(totalPages, n);
  }
  const updated = updateDate(data, html);
  const items = [];
  for (const article of rendered.matchAll(/<article\b([^>]*)>([\s\S]*?)<\/article>/gi)) {
    const labelled = attr(article[1], 'aria-labelledby');
    const seriesId = /^rank-title-(\d{1,30})$/.exec(labelled ?? '')?.[1];
    if (!seriesId) continue;
    const body = article[2];
    const heading = [...body.matchAll(/<h2\b([^>]*)>([\s\S]*?)<\/h2>/gi)].find(x => attr(x[1], 'id') === labelled);
    const rankMatch = body.match(/<span\b[^>]*class="[^"]*pc-badge-number-[^"]*"[^>]*>(\d+)<\/span>/);
    if (!heading || !rankMatch) throw new Error('Rendered ranking title or rank missing');
    const rank = Number(rankMatch[1]);
    const engagement = [...body.matchAll(/<ul\b([^>]*)>([\s\S]*?)<\/ul>/gi)].find(x => attr(x[1], 'aria-label') === '作品互动数据');
    const plain = visibleText(engagement?.[2] ?? '');
    const fields = [...(engagement?.[2] ?? '').matchAll(/<li\b[^>]*>([\s\S]*?)<\/li>/gi)].map(row => visibleText(row[1]));
    const metric = label => fields.find(value => value.includes(label)) ?? null;
    const description = body.match(/<p\b[^>]*class="[^"]*pc-description-[^"]*"[^>]*>([\s\S]*?)<\/p>/)?.[1] ?? '';
    const categories = body.match(/<p\b[^>]*class="[^"]*pc-categories-[^"]*"[^>]*>([\s\S]*?)<\/p>/)?.[1] ?? '';
    const tags = [...categories.matchAll(/<span\b[^>]*>([\s\S]*?)<\/span>/gi)].map(x => visibleText(x[1]));
    const imageTag = body.match(/<img\b[^>]*>/)?.[0] ?? '';
    const metrics = rankingMetrics(parseCount(metric('收藏')), parseCount(metric('点赞'), '点赞'),
      parseCount(visibleText(body.match(/<p\b[^>]*class="[^"]*pc-metrics-[^"]*"[^>]*>([\s\S]*?)<\/p>/)?.[1] ?? '') || null, '热度'));
    const base = baseItem({ seriesId, title: visibleText(heading[2]), cover: attr(imageTag, 'src'), description: visibleText(description), tags });
    base.watchPageUrl = sourceWatchLink(body, seriesId);
    items.push({ ...base, collection: metrics.collection, likes: metrics.likes, heat: metrics.heat,
      scoreText: plain.match(/评分\d+(?:\.\d+)?/)?.[0] ?? null, episodeCount: null,
      observation: { board, page, rank, sourceUrl, fetchedAt, updateDate: updated, sourceFormat: 'rendered_html', ...metrics } });
  }
  if (items.length === 0) throw new IncompletePageError();
  if (page < totalPages && items.length < 20) throw new IncompletePageError();
  if (items.some((item, index) => item.observation.rank !== (page - 1) * 20 + index + 1) || items.length > 20) throw new Error('Rendered ranking count or rank sequence changed');
  return { items, page, totalPages, updateDate: updated };
}

/** Parse the requested series only; recommendations cannot substitute for it, and their unfinished stream is not needed. */
export function parseDetail(html, { seriesId, sourceUrl, fetchedAt }) {
  id(seriesId);
  const data = routeData(html, 'detail_page', { needed: ['isSuccess', 'seriesDetail', 'seriesSocialInfo'] });
  if (data.isSuccess !== true || !record(data.seriesDetail)) throw new Error('Series detail unavailable');
  const item = baseItem(data.seriesDetail);
  if (item.seriesId !== seriesId) throw new Error(`Detail ID mismatch: requested ${seriesId}, received ${item.seriesId}`);
  item.watchPageUrl = sourceWatchLink(html, seriesId);
  const social = record(data.seriesSocialInfo) ? data.seriesSocialInfo : {};
  const detail = data.seriesDetail;
  const integerCount = raw => typeof raw === 'string' && /^\d+$/.test(raw) ? parseCount(raw, '') : parseCount(null);
  const total = Number.isSafeInteger(detail.episode_cnt) ? detail.episode_cnt : null, open = detail.accessible_episode_cnt;
  // The website plays only its open episodes in full; a later episode downloaded elsewhere may be only its opening.
  const accessible = Number.isSafeInteger(open) && open >= 0 && (total === null || open <= total) ? open : null;
  return { ...item, episodeCount: total, accessibleEpisodeCount: accessible,
    accessNote: accessible !== null && total !== null && accessible < total
      ? `共 ${total} 集，红果网页不登录能看前 ${accessible} 集；这只是网页的公开范围，和下载能拿到几集、每集多长不是一回事。` : null,
    episodeStatus: text(detail.episode_right_text) || null,
    actors: Array.isArray(detail.celebrities) ? detail.celebrities.filter(record).map(actor => ({ name: text(actor.nickname), role: text(actor.sub_title) })) : [],
    collection: integerCount(social.series_favorite_count), likes: integerCount(social.series_like_count),
    heat: { raw: text(social.hot_score_data?.text) || null, value: integerCount(typeof social.hot_score_data?.score === 'number' ? String(social.hot_score_data.score) : social.hot_score_data?.score).value },
    rating: typeof social.rating === 'number' && Number.isFinite(social.rating) ? social.rating : null,
    sourceUrl, fetchedAt, updateDate: null,
    note: '详情整数来自公开网页 series_favorite_count；不是播放量。该字段可能经过平台处理，不承诺后台实时精度。' };
}

/** Parse the public keyword page's initial result window, without claiming all results. */
export function parseSearch(html, { query, sourceUrl, fetchedAt }) {
  const data = routeData(html, 'search_(keyword)/page');
  if (data.isSuccess !== true || !Array.isArray(data.searchList) || data.query !== query) throw new Error('Search data unavailable or query mismatch');
  return { items: searchItems(data.searchList, { sourceUrl, fetchedAt }, html), sourceReportedTotal: typeof data.totalCount === 'string' ? data.totalCount : null };
}

function searchItems(rows, { sourceUrl, fetchedAt }, html) {
  const items = [];
  for (const row of rows) {
    if (!record(row) || row.doc_type !== 23 || !record(row.video_data)) continue;
    const video = row.video_data;
    if (!video.series_id) continue;
    const item = baseItem({ ...video, series_name: video.series_title ?? row.name,
      tags: Array.isArray(video.category_list) ? video.category_list.map(x => typeof x === 'string' ? x : x?.name).filter(x => typeof x === 'string') : [] });
    if (html !== undefined) item.watchPageUrl = sourceWatchLink(html, item.seriesId);
    items.push({ ...item, episodeCount: Number.isSafeInteger(video.episode_cnt) ? video.episode_cnt : null,
      episodeStatus: text(video.episode_right_text) || null, collection: parseCount(video.favorite_text),
      likes: parseCount(video.like_text, '点赞'), heat: parseCount(video.hot_score_data?.text, '热度'),
      sourceUrl, fetchedAt });
  }
  return [...new Map(items.map(item => [item.seriesId, item])).values()];
}

/** Parse only the official unauthenticated keyword JSON; reject shells, restrictions and contradictory empty pages. */
export function parseSearchResponse(data, { query, sourceUrl, fetchedAt }) {
  const fail = reason => { throw new SearchUnavailableError(reason); };
  if (!record(data) || !Array.isArray(data.searchList)) fail('The official keyword response has no searchList; retry later or use the normal official search page.');
  if (['code', 'Code', 'status_code'].some(key => Object.hasOwn(data, key) && data[key] !== 0 && data[key] !== '0')
    || record(data.BaseResp) && Object.hasOwn(data.BaseResp, 'StatusCode') && ![0, '0'].includes(data.BaseResp.StatusCode)
    || ['isSuccess', 'success'].some(key => Object.hasOwn(data, key) && data[key] !== true)) {
    fail('The official keyword endpoint reported a failure or access restriction; complete any normal website verification outside this tool.');
  }
  if (Object.hasOwn(data, 'query') && data.query !== query) fail('The official keyword response belongs to another query.');
  if (typeof data.totalCount !== 'string' && typeof data.totalCount !== 'number') fail('The official keyword total is absent or unsupported.');
  const countText = typeof data.totalCount === 'string' ? data.totalCount : String(data.totalCount);
  const total = /^\d+$/u.test(countText) ? Number(countText) : NaN;
  if (!Number.isSafeInteger(total) || total < 0 || data.pageNum !== 1 || !Number.isSafeInteger(data.totalPages)
    || data.totalPages < 0 || typeof data.hasMore !== 'boolean' || data.searchList.length > SEARCH_WINDOW_LIMIT) {
    fail('The official keyword response has missing, unsafe or unsupported first-page metadata.');
  }
  if (total === 0 ? data.searchList.length !== 0 || data.hasMore || data.totalPages > 1
    : data.searchList.length === 0 || data.searchList.length > total || data.totalPages < 1
      || data.hasMore !== (data.totalPages > 1) || data.hasMore && total <= data.searchList.length
      || !data.hasMore && total > data.searchList.length) {
    fail('The official keyword counts and page contents disagree; missing data cannot be reported as zero results.');
  }
  if (data.searchList.some(row => !record(row) || row.doc_type === 23 && (!record(row.video_data) || !row.video_data.series_id))) {
    fail('The official keyword response contains an incomplete drama record.');
  }
  let items;
  try { items = searchItems(data.searchList, { sourceUrl, fetchedAt }); }
  catch (error) { void error; fail('The official keyword response contains an invalid drama ID or title.'); }
  if (total > 0 && items.length === 0) fail('The returned keyword window contains no usable drama records; this does not establish zero matches.');
  return { items, sourceReportedTotal: countText };
}
