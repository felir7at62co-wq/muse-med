/** Reader and word snapshots are evidence about a known book, never an admission or a rights check. */
import {bands, evidenceNote, fields, isCatalogTopic, label, platformId, reject} from './fanqie-catalog-rules.mjs';

const counters = ['readers', 'words'];
const hints = ['title', 'kind', 'author', 'topic'];
const allowed = ['bookId', 'checkedAt', 'source', ...counters, ...hints];
const sameBook = (a,b) => a?.bookId === b?.bookId && a?.title === b?.title &&
  a?.author === b?.author && a?.kind === b?.kind && a?.checkedAt === b?.checkedAt;

/**
 * Recognize the narrow update envelope. An older client can echo literal identity fields.
 * @param {object} raw Book observation from the regular publisher.
 * @returns {boolean} Whether the caller can only patch an existing book.
 */
export function isMetricRequest(raw) {
  return !!raw && counters.some(key => Object.hasOwn(raw,key)) &&
    Object.keys(raw).every(key => allowed.includes(key)) &&
    // A title, kind and current topic already constitute a possible new preview or eligibility check.
    !(raw.title != null && raw.kind != null && isCatalogTopic(raw.topic)) &&
    !['reference','excluded'].includes(raw.kind);
}

/**
 * Validate only the two independent integer measurements, never inferred metadata.
 * @param {object} raw Exact publisher fields.
 * @returns {object} Nonempty source observation without any title or status supplied by the caller.
 */
export function metricObservation(raw) {
  fields(raw, allowed);
  const observed = {bookId:platformId(raw.bookId), source:evidenceNote(raw.source,128), checkedAt:raw.checkedAt};
  if (!Number.isSafeInteger(observed.checkedAt) || observed.checkedAt <= 0) {
    reject('invalid_catalog_input', '请提供指标实际核对时间。');
  }
  for (const key of counters) {
    if (!Object.hasOwn(raw,key)) continue;
    if (!Number.isSafeInteger(raw[key]) || raw[key] < (key === 'words' ? 1 : 0)) {
      reject('invalid_catalog_input', '在读须为非负整数，字数须为正整数。未知的指标请省略。');
    }
    observed[key] = raw[key];
  }
  if (!counters.some(key => Object.hasOwn(observed,key))) reject('invalid_catalog_input', '请提供在读或字数。');
  return observed;
}

function metricDate(book,key) {
  return book.fieldDates?.[key] ?? (key === 'readers' ? book.readersAt : null) ??
    (book[key] == null ? 0 : book.checkedAt);
}

// Apply only newer counters. Retain the original issue's checkedAt and source, including on archive rows.
function merge(book, facts, changed) {
  const result = {...book, fieldDates:{...book.fieldDates}, fieldSources:{...book.fieldSources}};
  for (const key of changed) {
    result[key] = facts[key];
    result.fieldDates[key] = metricDate(facts,key);
    result.fieldSources[key] = facts.fieldSources?.[key] ?? facts.source;
    delete result[key+'Display'];
  }
  result.metricCheckedAt = Math.max(book.metricCheckedAt ?? 0, ...changed.map(key=>result.fieldDates[key]));
  if (changed.includes('readers')) {
    result.readersAt = result.fieldDates.readers;
    result.readersStale = result.readersAt < result.checkedAt;
  }
  if (result.staleFields) {
    result.staleFields = result.staleFields.filter(key => !changed.includes(key));
    result.staleFields.push(...changed.filter(key=>result.fieldDates[key] < result.checkedAt));
  }
  return result;
}

/**
 * Match optional identity hints, then reconcile one atomic observation against the saved version.
 * @param {object} raw Publisher input with optional exact echoes.
 * @param {object} observed Validated metric observation.
 * @param {object} previous Authorized registration or shelf projection.
 * @returns {object} Replacement facts or a stale/duplicate/conflict receipt.
 */
export function reconcileMetrics(raw, observed, previous) {
  if (previous?.bookId !== observed.bookId || !previous.title || !Number.isSafeInteger(previous.checkedAt)) {
    reject('book_not_found', '指标补录只接受已登记的书号。',404);
  }
  for (const key of hints) {
    if (Object.hasOwn(raw,key) && label(raw[key],500) !== previous[key]) {
      reject('catalog_identity_conflict', '指标补录不能更改书名、作者、分类或题材。',409);
    }
  }
  const keys = counters.filter(key => Object.hasOwn(observed,key));
  // Readers, words and rights can arrive in any order. The newest observation of a different
  // fact (or the server's acceptance time) is not evidence for this field.
  const conflicts = keys.filter(key => previous[key] != null && observed.checkedAt === metricDate(previous,key)
    && observed[key] !== previous[key]);
  if (conflicts.length) return {conflict:{code:'catalog_observation_conflict',fields:conflicts}};
  const changed = keys.filter(key => observed.checkedAt > metricDate(previous,key));
  if (!changed.length) return keys.some(key=>observed.checkedAt < metricDate(previous,key))
    ? {archive:true} : {unchanged:true};
  if (changed.includes('words') && ((previous.kind === 'short' && observed.words > 70_000) ||
    (['main','preview'].includes(previous.kind) && observed.words <= 70_000))) {
    reject('invalid_catalog_input', '字数跨越长短篇界线，请先按完整书目核对分类。');
  }
  return {book:merge(previous,observed,changed)};
}

/**
 * Copy the independently checked timestamps when an archive book is first retained as a reserve or anchor.
 * @param {object} book Already validated catalog facts copied from that exact issue.
 * @param {object} issue Authorized shelf observation, potentially with newer independent counters.
 * @returns {void} Only the sources and dates of matching counters are retained.
 */
export function retainMetricDates(book,issue) {
  if (!issue.metricCheckedAt || issue.bookId !== book.bookId || issue.title !== book.title || issue.author !== book.author) return;
  for (const key of counters) {
    const at = issue.fieldDates?.[key];
    if (book[key] !== issue[key] || !Number.isSafeInteger(at) || at <= 0 || at > issue.metricCheckedAt) continue;
    book.fieldDates[key] = at;
    book.fieldSources[key] = issue.fieldSources?.[key] ?? issue.source;
    book.metricCheckedAt = Math.max(book.metricCheckedAt ?? 0,at);
    if (key === 'readers') {
      book.readersAt = at;
      book.readersStale = at < book.checkedAt;
    }
    if (at < book.checkedAt && !book.staleFields.includes(key)) book.staleFields.push(key);
  }
}

/**
 * Retain only safe amounts, their dates and the identity needed for archive replay.
 * @param {object} book Viewer-filtered shelf observation, never supplied by a client.
 * @returns {object} Compact evidence without archive internals, drama data or new eligibility.
 */
export function archiveReceipt(book) {
  const {bookId,title,kind,topic,author,readers,words,checkedAt,source,metricCheckedAt,readersAt} = book;
  const metrics = {bookId,title,kind,topic,author,readers,words,checkedAt,source,metricCheckedAt,readersAt,
    fieldDates:{},fieldSources:{}};
  for (const key of counters) {
    if (book.fieldDates?.[key] != null) {
      metrics.fieldDates[key] = book.fieldDates[key];
      metrics.fieldSources[key] = book.fieldSources[key];
    }
  }
  return {...metrics,...bands(metrics)};
}

/**
 * Reapply later measurements without overwriting a corrected archive, its holds, links or rights.
 * @param {object} book Viewer-filtered base row.
 * @param {object} facts Previously accepted snapshot.
 * @returns {object} The same row if superseded, otherwise a new projection.
 */
export function projectMetrics(book, facts) {
  if (!book || !facts || !sameBook(book,facts)) return book;
  const changed = counters.filter(key => facts.fieldDates?.[key] != null &&
    (book[key] == null || facts.fieldDates[key] > metricDate(book,key)));
  if (!changed.length) return book;
  const updated = merge(book,facts,changed);
  return {...updated,...bands(updated)};
}

/**
 * Read an exact shelf book's latest overlay inside the transaction, even with a cached resolver.
 * @param {object} ctx Signed-in catalog context.
 * @param {string} bookId Exact string identifier, never cast through a number.
 * @returns {object|undefined} Matching pending/archive book or nothing when inaccessible.
 */
export function currentShelf(ctx,bookId) {
  const book = ctx.fanqiePendingBook?.(bookId) ?? ctx.fanqieArchivedBook?.(bookId);
  if (!book || book.bookId !== bookId || ctx.fanqieBaseline?.identityConflict?.(book) ||
    (ctx.fanqieVisible && ctx.fanqieVisible(book) !== true)) return;
  const row = ctx.state.prepare(`SELECT json_extract(result,'$.book') AS facts FROM fanqie_catalog_log
    WHERE subject=? AND op='metrics' AND at<=? AND json_extract(result,'$.applied')=1
      AND json_extract(result,'$.archiveMetrics')=1 ORDER BY seq DESC LIMIT 1`).get(bookId,ctx.now);
  return row ? projectMetrics(book,JSON.parse(row.facts)) : book;
}

/**
 * Overlay current archive rows only after the immutable issue and qualification checks have run.
 * @param {object} ctx Viewer and console database.
 * @param {number} end Server acceptance cutoff, not publisher-supplied dates.
 * @param {Map} history Request-local shelf entries.
 * @returns {void} The dated ranking replays its own per-day events separately.
 */
export function overlayShelfMetrics(ctx,end,history) {
  if (!history.size || !ctx.state?.prepare ||
    !ctx.state.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name='fanqie_catalog_log'").get()) return;
  const rows = ctx.state.prepare(`SELECT subject,json_extract(result,'$.book') AS facts FROM fanqie_catalog_log WHERE seq IN
    (SELECT max(seq) FROM fanqie_catalog_log WHERE op='metrics' AND at<=? AND json_extract(result,'$.applied')=1
      AND json_extract(result,'$.archiveMetrics')=1 GROUP BY subject)`).iterate(end);
  for (const {subject,facts} of rows) {
    if (!history.has(subject)) continue;
    const values = JSON.parse(facts);
    history.set(subject,projectMetrics(history.get(subject),values));
  }
}

/**
 * Exclude pure counter backfills from selection rounds, without hiding an actual empty issue.
 * A batch that also includes a book or a pair remains an ordinary issue. Use the query's
 * historical cutoff so a future publication cannot reclassify yesterday's backfill.
 * @param {import('node:sqlite').DatabaseSync} db Catalog database.
 * @param {number} [end] Inclusive server receipt time.
 * @returns {Set<string>} Internal measurement-only labels.
 */
export function metricOnlyBatches(db,end=Number.MAX_SAFE_INTEGER) {
  return new Set(db.prepare(`SELECT json_extract(input,'$.batch') AS id FROM fanqie_catalog_log
    WHERE op='metrics' AND at<=?
    EXCEPT SELECT json_extract(input,'$.batch') FROM fanqie_catalog_log
    WHERE op IN ('book','pair') AND at<=?`).all(end,end).map(row=>row.id).filter(id=>typeof id==='string'));
}
