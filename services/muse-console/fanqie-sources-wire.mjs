/** Query checks and public fields for the console's two private, read-only station indexes. */
import {adxDay} from './fanqie-date.mjs';
import {classifyMedia} from './hongguo-media.mjs';

const record = value => !!value && typeof value === 'object' && !Array.isArray(value);
const label = (value, max) => typeof value === 'string' && value.trim() !== '' && value.length <= max && !/[\p{Cc}\p{Cs}]/u.test(value);
const bookNumber = value => typeof value === 'string' && /^\d{1,30}$/.test(value);
const dramaNumber = value => typeof value === 'string' && /^\d{1,32}$/.test(value);
const count = value => Number.isSafeInteger(value) && value >= 0;
const positive = value => count(value) && value > 0;
const optional = (value, check) => value == null || check(value);
const editionMethods = ['hongguo_detail', 'hongguo_book', 'series_index'];
const copyrightMethods = ['ip_list', 'ip_detail', 'shortdramas_ip'];
const argumentsOfRead = ['source', 'bookId', 'dramaId', 'q', 'board', 'date', 'offset', 'limit'];

/**
 * Check untrusted arguments before choosing a station operation. Identifiers never pass through a number.
 * @param {object} args Requested source and at most one selector.
 * @returns {object|null} A paged query, an ordered list of exact Fanqie book IDs, or null for invalid input.
 */
export function sourceQuery(args) {
  if (!record(args) || ![Object.prototype, null].includes(Object.getPrototypeOf(args))) return null;
  if (Object.hasOwn(args, 'bookIds')) {
    const {source, bookIds} = args;
    if (source !== 'fanqie' || !Object.hasOwn(args, 'source') || Object.keys(args).length !== 2
      || !Array.isArray(bookIds) || bookIds.length < 1 || bookIds.length > 50) return null;
    const ids = [...bookIds];
    if (!ids.every(bookNumber) || new Set(ids).size !== ids.length) return null;
    return {source, bookIds: ids};
  }
  if (Object.keys(args).some(key => !argumentsOfRead.includes(key))) return null;
  const {source, bookId, dramaId, q, board, date, offset = 0, limit = 50} = args;
  if (!['copyright', 'fanqie', 'hongguo', 'adx'].includes(source)
    || [bookId, dramaId, q, board].filter(value => value !== undefined).length > 1
    || (bookId !== undefined && (source === 'adx' || !bookNumber(bookId)))
    || (dramaId !== undefined && (source !== 'hongguo' || !dramaNumber(dramaId)))
    || (q !== undefined && !label(q, 80))
    || (board !== undefined && (!['fanqie', 'hongguo'].includes(source) || !label(board, 160)))
    || (date !== undefined && (!adxDay(date) || (source !== 'adx' && !board)))
    || !count(offset) || offset > (source === 'copyright' ? 20000 : 10000) || !positive(limit) || limit > 50) return null;
  return {source, offset, limit, ...bookId && {bookId}, ...dramaId && {dramaId}, ...q && {q: q.trim()},
    ...board && {board: board.trim()}, ...date && {date}};
}

/**
 * Keep public image references, excluding authentication, tracking and temporary signed parameters.
 * @param {unknown} value Image reference from station metadata.
 * @returns {string|null} HTTPS cover or null.
 */
export function sourceCover(value) {
  if (!label(value, 2048)) return null;
  const url = URL.parse(value);
  return url?.protocol === 'https:' && !/[\s?#@\\%]/u.test(value) && !url.username && !url.password && !url.port && !url.search && !url.hash
    && /(^|\.)(hongguoduanju\.com|fanqienovel\.com|byteimg\.com|pstatp\.com|fqnovelpic\.com|novelpic\.com)$/u.test(url.hostname)
    && /^\/[a-z0-9_./~:-]+$/iu.test(url.pathname) ? url.href : null;
}

const rightsLabel = value => label(value,500) &&
  !/[\p{Cf}<>]|:\/\/|(?:cookie|authorization|password|session|secret|token|api[_-]?key)\s*[:=]|bearer\s+|\bsk-[a-z0-9_-]{8,}/iu.test(value);

// A previous observation can explain a gap, never fill a field in the current snapshot.
// Copy only reviewed values and source times. Do not pass database identifiers, actors or raw fields.
function previousRights(row) {
  const evidence = row.previousEvidence, previous = {};
  if (evidence === undefined) return previous;
  if (!record(evidence) || Object.keys(evidence).some(key => !['copyright','adapting'].includes(key))) return null;
  for (const [key, item] of Object.entries(evidence)) {
    if (row[key] != null || !record(item) || !positive(item.observedAt) || item.observedAt >= row.observedAt ||
        !copyrightMethods.includes(item.origin) || !(key === 'copyright' ? rightsLabel(item.value) : count(item.value))) return null;
    previous[key] = {value:item.value, observedAt:item.observedAt, origin:item.origin};
  }
  return previous;
}

function copyrightItem(row) {
  if (!bookNumber(row.ipId) || !optional(row.author, value => label(value, 500))
    || !optional(row.words, positive) || !optional(row.copyright, rightsLabel)
    || row.included !== true
    || !optional(row.tier, value => ['潜力', '精品', '典藏'].includes(value))
    || ![row.picked, row.adapting, row.listed].every(value => optional(value, count))) return null;
  const previousEvidence = previousRights(row);
  if (!previousEvidence) return null;
  return {...Object.keys(previousEvidence).length > 0 && {previousEvidence}, ipId: row.ipId, author: row.author ?? null, words: row.words ?? null, copyright: row.copyright ?? null,
    included: row.included, tier: row.tier ?? null, picked: row.picked ?? null,
    adapting: row.adapting ?? null, listed: row.listed ?? null};
}

const formats = ['真人剧', '漫剧', 'AI剧', '仿真人', '3D漫', '2D漫', '漫剧或AI剧'];
const dramaTypes = new Set(['live_action', 'comic', 'drama']);
const nonDrama = new Set(['novel', 'book', 'audiobook', 'actor', 'other', '小说', '书籍', '图书', '有声书', '听书', '有声', '有声小说', '音频', '广播剧', 'audio', '非剧', '演员']);
const comicFormats = new Set(['漫剧', '2D漫', '3D漫']);

/**
 * Check media evidence on an independently verified series link. An older link may omit a subtype.
 * @param {object} row Edition or station work, never a title-only search hit.
 * @returns {boolean} False for books, other non-video media and contradictory observations.
 */
export function isDramaMedia(row) {
  if (!record(row) || row.conflict === true || (Object.hasOwn(row, 'isDrama') && row.isDrama !== true)
    || (Object.hasOwn(row, 'mediaType') && !dramaTypes.has(row.mediaType))
    || nonDrama.has(row.kind) || nonDrama.has(row.format) || nonDrama.has(row.mediaLabel)
    || row.chapters != null || row.audioEpisodes != null || row.relatedBook != null) return false;
  // The station's platform name identifies the provider, not the SDK's numeric video platform.
  let sdk;
  if (row.content_type != null || row.mediaHint != null || typeof row.platform === 'number') {
    sdk = classifyMedia(row.platform === 'hongguo' ? {...row, platform: undefined} : row);
    if (sdk.conflict || !sdk.isDrama) return false;
  }
  const live = row.mediaType === 'live_action' || sdk?.mediaType === 'live_action' || row.format === '真人剧' || row.mediaLabel === '真人剧';
  const comic = row.mediaType === 'comic' || sdk?.mediaType === 'comic' || comicFormats.has(row.format) || comicFormats.has(row.mediaLabel);
  return !(live && comic);
}

function editionItem(row) {
  if (!dramaNumber(row.dramaId) || row.dramaId === row.bookId || !isDramaMedia(row)
    || !['related_novel_book_id', 'novel.book_id', 'series_index'].includes(row.relation)
    || !optional(row.format, value => formats.includes(value))
    || ![row.episodes, row.seasons].every(value => optional(value, positive))
    || ![row.heat, row.favorites, row.plays].every(value => optional(value, count))
    || !optional(row.url, value => value === 'https://hongguoduanju.com/detail?series_id=' + row.dramaId)) return null;
  return {dramaId: row.dramaId, relation: row.relation, format: row.format ?? null,
    ...Object.hasOwn(row, 'mediaType') && {mediaType: row.mediaType},
    coverUrl: sourceCover(row.coverUrl), episodes: row.episodes ?? null, seasons: row.seasons ?? null,
    heat: row.heat ?? null, favorites: row.favorites ?? null, plays: row.plays ?? null, url: row.url ?? null};
}

/**
 * Distinguish a page of the reviewed index from an observed same-book total. Only a complete
 * book-level check can establish zero editions. Never forward other station fields.
 * @param {object} request Normalized private index query.
 * @param {object} page Reply from the private station socket.
 * @returns {object|null} Verified facts or null when source, identity, timestamps or coverage disagree.
 */
export function stationIpPage(request, page) {
  const {source, bookId, dramaId, offset, limit} = request;
  if (!record(page) || page.source !== source || page.offset !== offset || page.limit !== limit
    || page.bookId !== bookId || page.dramaId !== dramaId || !Array.isArray(page.items)
    || !count(page.knownCount) || typeof page.complete !== 'boolean') return null;
  const {observedAt, coverage, total, knownCount, complete, hasMore, nextOffset, observationMethod = null} = page;
  if (observationMethod !== null && !(source === 'hongguo' && bookId && editionMethods.includes(observationMethod)
    && (coverage === 'book') === (observationMethod === 'hongguo_book'))) return null;
  const size = Math.min(limit, Math.max(0, knownCount - offset));
  if (page.items.length !== size || hasMore !== (offset + size < knownCount)
    || nextOffset !== (hasMore ? offset + size : null)
    || !['details', 'book', 'unknown'].includes(coverage)
    || (coverage === 'unknown' ? observedAt !== null || knownCount !== 0 : !positive(observedAt))
    || (coverage === 'details' && knownCount === 0)
    || ((dramaId || (source === 'copyright' && bookId)) && knownCount > 1)) return null;
  if (coverage === 'book') {
    if (source !== 'hongguo' || !bookId || !count(total) || total < knownCount
      || (complete && total !== knownCount) || (total === 0 && !complete)) return null;
  } else if (total !== null || complete) return null;

  const items = [], seen = new Set();
  for (const row of page.items) {
    if (!record(row) || !bookNumber(row.bookId) || (bookId && row.bookId !== bookId)
      || (dramaId && row.dramaId !== dramaId) || !label(row.title, 500)
      || !positive(row.observedAt) || row.observedAt > observedAt) return null;
    const fields = source === 'copyright' ? copyrightItem(row) : editionItem(row);
    const key = source === 'copyright' ? row.bookId : row.dramaId;
    const method = row.observationMethod;
    if (!fields || seen.has(key) || (method != null && !(source === 'copyright' ? copyrightMethods : editionMethods).includes(method))
      || (source === 'hongguo' && method != null && (method === 'series_index') !== (row.relation === 'series_index'))) return null;
    seen.add(key);
    items.push({bookId: row.bookId, title: row.title, observedAt: row.observedAt, observationMethod: method ?? null, ...fields});
  }
  return {source, ...bookId && {bookId}, ...dramaId && {dramaId}, observedAt, coverage, total, knownCount, observationMethod,
    complete, offset, limit, hasMore, nextOffset, items};
}
