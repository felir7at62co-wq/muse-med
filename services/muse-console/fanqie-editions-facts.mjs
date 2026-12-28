/** Validate explicit Hongguo links and keep the observation date of each public fact. */
import {isDeepStrictEqual} from 'node:util';
import {evidenceNote, fields, hitEvidence, platformId, reject} from './fanqie-catalog-rules.mjs';
import {adxDay} from './fanqie-date.mjs';
import {isDramaMedia} from './fanqie-sources-wire.mjs';

const formats = ['真人剧', '漫剧', 'AI剧', '仿真人', '3D漫', '2D漫', '漫剧或AI剧'];
const relations = ['related_novel_book_id', 'novel.book_id', 'series_index'];
const counts = ['episodes', 'seasons', 'plays', 'favorites', 'heat'];
const facts = ['title', 'format', 'mediaType', 'coverUrl', 'url', ...counts];
const reviewed = ['release', 'updated', 'stalled', 'seasonEvidence', 'dramaHit'];
const unsafe = /[\p{Cc}\p{Cs}\p{Cf}<>]|:\/\/|(?:cookie|authorization|password|session|secret|token|api[_-]?key)\s*[:=]|bearer\s+|\bsk-[a-z0-9_-]{8,}/iu;

function invalid() {
  reject('invalid_editions', '请核对原著关联、来源范围、指标和观察时间。');
}

/**
 * Apply the media gate to an existing series association. Legacy verified series need no subtype.
 * @param {object} row Dated edition or an archive row with normalized identifiers.
 * @param {string} bookId Exact original book number.
 * @returns {boolean} Whether the row can still represent an adaptation of this book.
 */
export function isDramaEdition(row, bookId) {
  return row?.bookId === bookId && typeof row.dramaId === 'string' && /^[0-9]{1,64}$/.test(row.dramaId)
    && row.dramaId !== bookId && isDramaMedia(row);
}

/**
 * Recheck stored observations without changing versions, ownership, aliases or receipts.
 * A mixed-media total cannot prove either complete video coverage or a verified zero.
 * @param {object} snapshot An accepted observation from the edition log or an archive baseline.
 * @returns {object} The original object for clean observations, otherwise a dated partial projection.
 */
export function dramaEditions(snapshot) {
  if (snapshot.items.every(row => isDramaEdition(row, snapshot.bookId))) return snapshot;
  const items = snapshot.items.filter(row => isDramaEdition(row, snapshot.bookId));
  const clean = {...snapshot, items, knownCount: items.length, complete: false, total: null,
    totalAt: null, totalOrigin: null, lastCompleteAt: null, coverage: items.length ? 'details' : 'unknown',
    status: items.length ? 'partial' : 'unknown'};
  delete clean.searchEvidence;
  return clean;
}

function conflict() {
  reject('edition_conflict', '剧版总数、明细或观察时间有冲突，请核实来源后更新。', 409);
}

function number(value, min = 0, max = Number.MAX_SAFE_INTEGER) {
  if (!Number.isSafeInteger(value) || value < min || value > max) invalid();
  return value;
}

function cover(value) {
  if (typeof value !== 'string' || value.length > 2048 || /[\s?#@\\%]/u.test(value)) return null;
  const url = URL.parse(value);
  if (!url || url.href !== value || url.protocol !== 'https:' || url.port || !/^\/[a-z0-9_./~:-]+$/iu.test(url.pathname)
    || !/(^|\.)(hongguoduanju\.com|byteimg\.com|pstatp\.com|fqnovelpic\.com|novelpic\.com)$/u.test(url.hostname)) return null;
  return url.href;
}

function detailUrl(value, dramaId) {
  return value === 'https://hongguoduanju.com/detail?series_id=' + dramaId ? value : null;
}

// Omitted extensions must leave the pre-existing receipt digest intact.
function reviewedFacts(item, row) {
  if (row.source != null) item.source = evidenceNote(row.source, 200);
  if (row.dramaHit !== undefined) item.dramaHit = hitEvidence(row.dramaHit);
  for (const key of ['release', 'updated']) {
    const day = row[key];
    if (day === undefined) continue;
    if (day !== null && (!item.source || !adxDay(day)
      || Date.parse(day + 'T00:00:00+08:00') > item.observedAt)) invalid();
    item[key] = day;
  }
  if (row.seasonEvidence !== undefined) {
    item.seasonEvidence = row.seasonEvidence === null ? null : evidenceNote(row.seasonEvidence, 500);
  }
  if (row.stalled !== undefined) {
    if (![true, false, null].includes(row.stalled) || (row.stalled !== null && !item.source)) invalid();
    if (row.stalled === true && (item.seasons !== 1 || !item.seasonEvidence
      || /^第?\s*[一1]\s*季$/u.test(item.seasonEvidence))) invalid();
    item.stalled = row.stalled;
  }
}

function edition(row, bookId, at, fromStation, coverage) {
  if (!fromStation) fields(row, ['bookId', 'dramaId', 'relation', 'observedAt', 'source', ...facts, ...reviewed]);
  if (!row || row.bookId !== bookId || typeof row.title !== 'string' || !row.title.trim()
    || row.title.length > 500 || unsafe.test(row.title) || !relations.includes(row.relation)) invalid();
  if (!fromStation && coverage === 'book' && row.relation === 'series_index') invalid();
  const dramaId = platformId(row.dramaId);
  const observedAt = number(row.observedAt === undefined ? at : row.observedAt, 1, at);
  const method = row.relation === 'series_index' ? 'series_index' : coverage === 'book' ? 'hongguo_book' : 'hongguo_detail';
  const item = {bookId, dramaId, observedAt, relation: row.relation, origin: fromStation ? 'station' : 'agent',
    observationMethod: fromStation ? row.observationMethod ?? null : method,
    title: row.title.trim(), format: formats.includes(row.format) ? row.format : null,
    coverUrl: cover(row.coverUrl), url: detailUrl(row.url, dramaId)};
  // Preserve the exact normalization and digest for requests predating the media field.
  if (Object.hasOwn(row, 'mediaType')) item.mediaType = row.mediaType;
  // A station may include an expiring image URL or its own categories. Never persist them as supplied.
  if (!fromStation && ['format', 'coverUrl', 'url'].some(key => row[key] != null && item[key] === null)) invalid();
  for (const field of counts) {
    item[field] = row[field] == null ? null : number(row[field], field === 'episodes' || field === 'seasons' ? 1 : 0);
  }
  if (!fromStation) reviewedFacts(item, row);
  return item;
}

// A search claim needs a named Hongguo search surface or a traceable record.
// Completion is an explicit attestation. A failed, approximate or truncated query cannot provide it.
function searchSource(value) {
  const source = evidenceNote(value, 200);
  const key = source.normalize('NFKC').replace(/[\s\p{P}\p{S}]/gu, '').toLowerCase();
  const unperformed = /(?:未|没有|尚未|不曾)(?:实际|成功)?(?:执行|发起|进行|搜索|查询|检索|搜剧|搜书|完成|搜完|查完|查全|翻完)(?!到|出|见|命中)/u;
  const incomplete = /模糊|近似|猜测|待核|待查|不详|未知|模拟|占位|未核|不完整|部分|仅首|第[一1]页|首屏|截断|缓存|快照|榜单|partial|incomplete|unknown|fuzzy/u;
  const failure = /未登录|无权限|未授权|限流|拒绝|超时|失败|报错|异常|错误|不可用|无法|中断|failed|failure|timeout|unavailable|denied|error/u;
  if (!/(?:红果|hongguo)/u.test(key) || !/(?:搜索|检索|查询|搜剧|搜书|search|query)/u.test(key)
    || !/(?:短剧|客户端|官网|网页|全站|站内|全平台|结果页|接口|回执|记录|流水|编号|书名|剧名|精确|app|api|openhongguo|hongguosearch|\d{2})/u.test(key)
    || unperformed.test(key) || incomplete.test(key) || failure.test(key)
    || /\b(?:maa|mar)_[a-z\d_-]{43}/iu.test(source)) invalid();
  return source;
}

/**
 * Validate an exact, completed title search with no matching Hongguo dramas.
 * @param {{bookId:string,title:string}} book Registered original at the time of the search.
 * @param {object} args Decoded search observation, without a source total or any drama rows.
 * @param {number} [now] Latest permitted observation time in milliseconds.
 * @returns {object} Search evidence for mergeEditions. It never asserts a book-level count.
 */
export function searchReport(book, args, now = Date.now()) {
  fields(args, ['bookId', 'observedAt', 'requestId', 'coverage', 'items', 'total', 'complete', 'query', 'source', 'searchComplete']);
  const bookId = platformId(args.bookId);
  const observedAt = number(args.observedAt, 1, now);
  if (args.coverage !== 'search' || args.complete !== false || args.searchComplete !== true
    || args.total != null || !Array.isArray(args.items) || args.items.length
    || book?.bookId !== bookId || !book.title || args.query !== book.title || unsafe.test(args.query)) invalid();
  const query = evidenceNote(args.query, 200);
  const source = searchSource(args.source);
  return {bookId, observedAt, coverage: 'search', items: [], total: null, complete: false, origin: 'agent',
    searchEvidence: {bookId, query, source, checkedAt: observedAt}};
}

/**
 * Parse a bounded source result. A representative list cannot assert a total or an empty book.
 * @param {object} input Agent report or the trusted source adapter's projected result.
 * @param {number} now Latest permitted observation in milliseconds.
 * @param {boolean} fromStation True only for a server-initiated read of verified associations.
 * @param {boolean} [replay] Rebuild a prior digest only. The saved version is filtered separately.
 * @returns {object} Normalized public fields. No credentials, raw response, or caller-supplied identity.
 */
export function editionReport(input, now, fromStation, replay = false) {
  if (!fromStation) fields(input, ['bookId', 'observedAt', 'requestId', 'items', 'coverage', 'complete', 'total']);
  const {items, observedAt, complete = false, total = null, coverage} = input;
  const bookId = platformId(input.bookId);
  number(observedAt, 1, now);
  if (!Array.isArray(items) || items.length > 50 || typeof complete !== 'boolean'
    || !['details', 'book'].includes(coverage) || (coverage === 'book') !== (total !== null)) invalid();
  if (total !== null) number(total, items.length);
  if ((complete && total !== items.length) || (!complete && (total === 0 || !items.length && total === null))) invalid();
  const rows = items.map(row => {
    const item = edition(row, bookId, observedAt, fromStation, coverage);
    if ((!replay || Object.hasOwn(row, 'mediaType')) && !isDramaEdition(row, bookId)) invalid();
    return item;
  });
  if (new Set(rows.map(item => item.dramaId)).size !== rows.length) invalid();
  return {bookId, items: rows, observedAt, coverage, total, complete, origin: fromStation ? 'station' : 'agent'};
}

// A second season or a new update after the check supersedes a prior pause, even for legacy reports.
// Preserve the original observation in its version. A withdrawn claim does not mean verified active.
function reconcilePause(next, item) {
  if (item.origin === 'archive') return;
  if (next.stalled && item.seasonEvidence === null) invalid();
  const resumed = next.updated && Date.parse(next.updated + 'T00:00:00+08:00') > next.fieldDates.stalled;
  if (!next.stalled || (next.seasons === 1 && !resumed)) return;
  if (item.stalled === true) invalid();
  for (const key of ['stalled', 'seasonEvidence']) {
    next[key] = null;
    next.fieldDates[key] = item.observedAt;
    next.fieldSources[key] = item.source ?? item.origin;
  }
}

function mergeItem(previous, item) {
  if (previous && previous.observedAt > item.observedAt) return previous;
  const next = {...previous, ...item, fieldDates: {...previous?.fieldDates}, fieldSources: {...previous?.fieldSources}};
  // The supplied label applies only to facts observed in this report.
  delete next.source;
  for (const key of [...facts, ...reviewed]) {
    if (!Object.hasOwn(item, key)) continue;
    if ((item[key] === null && !reviewed.includes(key)) || next.fieldDates[key] > item.observedAt) {
      next[key] = previous?.[key] ?? null;
      continue;
    }
    if (next.fieldDates[key] === item.observedAt) {
      if (!isDeepStrictEqual(previous[key], item[key])) conflict();
      continue;
    }
    next.fieldDates[key] = item.observedAt;
    next.fieldSources[key] = (key === 'dramaHit' ? item.dramaHit?.origin : null) ?? item.source ?? item.origin;
    // A different metric or a title update cannot turn a rounded archival count into a raw one.
    if (key === 'favorites' && item.origin !== 'archive') next.favoritesExact = true;
  }
  if (next.release && next.updated && next.updated < next.release) invalid();
  reconcilePause(next, item);
  if (previous?.seasons != null && previous.seasons !== next.seasons) {
    // The legacy label was copied into both fields. A corrected count replaces that
    // label, never an independent review note or the evidence in the saved version.
    if (previous.season && previous.season === previous.seasonEvidence && item.seasonEvidence === undefined) {
      delete next.seasonEvidence;
      delete next.fieldDates.seasonEvidence;
      delete next.fieldSources.seasonEvidence;
    }
    delete next.season;
  }
  if (next.format !== '真人剧') delete next.uncheckedAI;
  return next;
}

/**
 * Merge independently dated links. Only a complete book result can retire a previously known drama.
 * @param {object} before Current public book state.
 * @param {object} report Normalized and source-checked book report.
 * @returns {object} Next state with the old revision, for the caller to compare and commit atomically.
 */
export function mergeEditions(before, report) {
  const {observedAt, complete} = report;
  // A title search can replace only an earlier search or an unknown record. Verified links and
  // totals, including a confirmed zero, take priority even if the search was more recent.
  if (observedAt < before.checkedAt && (before.coverage !== 'search' || report.coverage === 'search')) {
    reject('older_editions', '已有更新的剧版记录，请先查看当前结果。', 409);
  }
  if (report.coverage === 'search') {
    if (before.bookId !== report.bookId || before.total != null || before.complete || before.items.length || before.knownCount
      || before.lastCompleteAt || before.searchEvidence && observedAt === before.checkedAt
        && !isDeepStrictEqual(before.searchEvidence, report.searchEvidence)) conflict();
    return {...before, source: 'hongguo', origin: report.origin, coverage: 'search', status: 'no_match',
      checkedAt: observedAt, total: null, totalAt: null, totalOrigin: null, complete: false, knownCount: 0, items: [],
      searchEvidence: report.searchEvidence};
  }
  // Individual series can have a more recent observation than the complete list's total.
  // A stale replacement (including a zero) must never retire one of those series.
  if (complete) {
    const reported=new Set(report.items.map(d=>d.dramaId));
    if (before.items.some(d=>!reported.has(d.dramaId) && d.observedAt>=observedAt)) {
      if (before.items.some(d=>!reported.has(d.dramaId) && d.observedAt>observedAt))
        reject('older_editions','已有更新的剧版明细，请先查看当前结果。',409);
      conflict();
    }
  }
  const old = new Map(before.items.map(item => [item.dramaId, item]));
  const merged = complete ? new Map() : new Map(old);
  for (const item of report.items) {
    // A new envelope cannot revive an old representative that a later full check did not find.
    if (!old.has(item.dramaId) && item.observedAt <= before.lastCompleteAt) conflict();
    const next = mergeItem(old.get(item.dramaId), item);
    // A partial update can contradict the production format retained from another observation.
    if (!isDramaEdition(next, report.bookId)) invalid();
    merged.set(item.dramaId, next);
  }
  const sameTime = observedAt === before.checkedAt;
  if (sameTime && (before.totalAt === observedAt && report.total !== null && report.total !== before.total
    || before.complete && merged.size !== old.size || complete && before.items.some(item => !merged.has(item.dramaId)))) conflict();
  const items = [...merged.values()];
  const full = complete || sameTime && before.complete;
  let total = report.total ?? before.total;
  let totalAt = report.total === null ? before.totalAt : observedAt;
  // A smaller new count conflicts with known links. An old count may simply have become outdated.
  if (report.total !== null && report.total < items.length) conflict();
  if (total !== null && total < items.length) {
    total = null;
    totalAt = null;
  }
  const next = {...before, items, knownCount: items.length, total, totalAt, checkedAt: observedAt,
    totalOrigin: total === null ? null : report.total === null ? before.totalOrigin : report.origin,
    source: 'hongguo', coverage: full ? 'book' : report.coverage, origin: report.origin,
    lastCompleteAt: complete ? observedAt : before.lastCompleteAt ?? null,
    complete: full, status: full ? 'complete' : 'partial'};
  delete next.searchEvidence;
  return next;
}

/**
 * Enrich only the already verified drama. Neither tags nor a newer reading of its metrics identify an original.
 * @param {object} item Existing link with individually dated facts.
 * @param {object} work Public metadata checked by stationHongguoWork.
 * @param {number} now Upper bound on station observations.
 * @returns {object|null} Updated item or null if the station metadata is unavailable or from the future.
 */
export function stationFacts(item, work, now) {
  if (work.dramaId !== item.dramaId || work.observedAt > now || work.metadataStatus === 'unavailable'
    || !isDramaMedia(work)) return null;
  const next = {...item, fieldDates: {...item.fieldDates}, fieldSources: {...item.fieldSources}};
  function add(key, value, date) {
    if (value == null || date <= (next.fieldDates[key] ?? 0)) return;
    next[key] = value;
    next.fieldDates[key] = date;
    next.fieldSources[key] = 'station_metrics';
    if (key === 'favorites') next.favoritesExact = true;
  }
  add('url', detailUrl(work.url, item.dramaId), work.observedAt);
  add('coverUrl', cover(work.coverUrl), work.observedAt);
  add('episodes', work.episodes, work.observedAt);
  for (const key of ['heat', 'favorites', 'plays']) add(key, work[key], work.metricsObservedAt);
  return next;
}
