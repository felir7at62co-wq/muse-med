/** Verified Hongguo drama links, dated public observations and book-specific refreshes. */
import {createHash} from 'node:crypto';
import {manages} from './access.mjs';
import {findBook} from './fanqie-catalog.mjs';
import {fields, label, oldLiveSelection, platformId, reject} from './fanqie-catalog-rules.mjs';
import {dramaEditions, editionReport, isDramaEdition, mergeEditions, searchReport, stationFacts} from './fanqie-editions-facts.mjs';
import {fanqieSources, sourceHeldFor, stationHongguoWork} from './fanqie-sources.mjs';
import {dataViewer} from './sources.mjs';
import {recordChange, transaction} from './state.mjs';

/**
 * Install the per-book cache, revision log and account-scoped receipts.
 * @param {import('node:sqlite').DatabaseSync} db Console state with the Fanqie catalog.
 * @returns {void} Idempotent on startup.
 */
export function editionsSchema(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS fanqie_original_aliases (
      book_id TEXT NOT NULL, alias TEXT NOT NULL, normalized TEXT NOT NULL,
      source TEXT NOT NULL CHECK(source IN ('novel','drama')), drama_id TEXT, observed_at INTEGER NOT NULL,
      PRIMARY KEY(book_id,normalized)
    );
    CREATE TABLE IF NOT EXISTS fanqie_edition_books (
      book_id TEXT PRIMARY KEY NOT NULL REFERENCES fanqie_books(book_id),
      generation INTEGER NOT NULL, revision INTEGER NOT NULL DEFAULT 0
    );
    CREATE TABLE IF NOT EXISTS fanqie_archive_edition_books (
      book_id TEXT PRIMARY KEY NOT NULL, generation INTEGER NOT NULL,
      title TEXT NOT NULL, author TEXT, review_revision INTEGER NOT NULL DEFAULT 0
    );
    CREATE TABLE IF NOT EXISTS fanqie_edition_versions (
      book_id TEXT NOT NULL, revision INTEGER NOT NULL, snapshot TEXT NOT NULL,
      actor TEXT NOT NULL, at INTEGER NOT NULL, origin TEXT NOT NULL,
      PRIMARY KEY(book_id,revision)
    );
    CREATE TABLE IF NOT EXISTS fanqie_edition_links (
      drama_id TEXT PRIMARY KEY NOT NULL, book_id TEXT NOT NULL, titles TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS fanqie_edition_link_book ON fanqie_edition_links(book_id);
    CREATE TABLE IF NOT EXISTS fanqie_edition_receipts (
      actor TEXT NOT NULL, request_key TEXT NOT NULL, digest TEXT NOT NULL,
      book_id TEXT NOT NULL, revision INTEGER NOT NULL, at INTEGER NOT NULL,
      PRIMARY KEY(actor,request_key)
    );
  `);
}

function forbidden() {
  reject('editions_forbidden', '当前账号无权执行此项剧版操作。', 403);
}

function actor(ctx, publish = false) {
  const {me, scope, viewer} = ctx;
  if (typeof me?.id !== 'string' || !me.id || me.disabled || !['owner', 'admin', 'lead', 'member'].includes(scope?.role)
    || scope.id !== undefined && scope.id !== me.id || publish && !manages(scope)
    || viewer?.state !== 'signed-in' || viewer.account?.id !== me.id || viewer.account.disabled
    || ctx.names?.isDisabled?.(me.id)) forbidden();
  if (!Number.isSafeInteger(ctx.now) || ctx.now <= 0) reject('invalid_editions_time', '无法核对剧版日期。', 503);
  return me.id;
}

// Only the service's signed-in archive projection can supply an unregistered book.
// Partial reviews have a concurrency cursor of their own. No placeholder enters the live catalog.
function registered(ctx, bookId) {
  const book = findBook(ctx.state, bookId) ?? (manages(ctx.scope) && ctx.fanqiePendingBook?.(bookId));
  if (!book) reject('edition_book_not_found', '请先登记对应书号。', 404);
  return book;
}

/**
 * Read the last successful result, including the distinction between unknown and a verified empty set.
 * @param {import('node:sqlite').DatabaseSync} db Console state, after the caller checks read access.
 * @param {string} bookId Exact original book number.
 * @returns {object} Cached links with per-field dates. No source call or side effect.
 */
export function readEditions(db, bookId) {
  // Both kinds of cursor publish to the same immutable log, including across first registration.
  const row = db.prepare(`SELECT snapshot FROM fanqie_edition_versions WHERE book_id=?
    ORDER BY revision DESC LIMIT 1`).get(platformId(bookId));
  return row ? dramaEditions(JSON.parse(row.snapshot)) : {...unknownSummary(bookId), items: []};
}

/**
 * Resolve the request's initial book snapshot without publishing an archive observation.
 * @param {object} ctx Authorized caller with an optional service-owned baseline resolver.
 * @param {string} bookId Exact original book number.
 * @returns {object} The resolver's baseline or the currently stored edition snapshot.
 */
export function currentEditions(ctx, bookId) {
  const stored = readEditions(ctx.state, bookId);
  const baseline = ctx.fanqieBaseline?.(bookId, stored);
  return baseline && baseline !== stored ? dramaEditions(baseline) : stored;
}

/**
 * Apply the board's old live-action rule to a reserve or legacy web selection.
 * @param {object} ctx Signed-in caller with the same exclusions as a detail read.
 * @param {object} book Visible registration, or an original dated issue without a live overlay.
 * @returns {boolean} Whether visible editions establish the required single-production count.
 */
export function currentOldLive(ctx, book) {
  if (!book.oldLive) return false;
  const editions = book.historical ? book.editions : visibleEditions(ctx, currentEditions(ctx, book.bookId));
  return oldLiveSelection(book, editions).oldLiveQualified;
}

function unknownSummary(bookId) {
  return {bookId, knownCount: 0, total: null, totalAt: null, checkedAt: null,
    complete: false, status: 'unknown', revision: 0};
}

/**
 * Read a whole web list's summary fields in one query. Each missing book gets its own unknown state.
 * @param {import('node:sqlite').DatabaseSync} db Console state after web read authorization.
 * @param {string[]} bookIds Visible book numbers, with duplicates allowed.
 * @returns {Map<string,object>} One summary per input book in first appearance order, without drama details.
 */
export function editionSummaries(db, bookIds) {
  const summaries = new Map(bookIds.map(id => [platformId(id), unknownSummary(id)]));
  if (!summaries.size) return summaries;
  // Stream one latest snapshot per book. Discard details only after the same check as an exact read.
  const rows = db.prepare(`SELECT book_id, snapshot FROM fanqie_edition_versions
    JOIN (SELECT book_id, MAX(revision) revision FROM fanqie_edition_versions
      WHERE book_id IN (SELECT value FROM json_each(?)) GROUP BY book_id) USING(book_id,revision)`)
    .iterate(JSON.stringify([...summaries.keys()]));
  for (const row of rows) {
    const {items, ...summary} = dramaEditions(JSON.parse(row.snapshot));
    summaries.set(row.book_id, summary);
  }
  return summaries;
}

/**
 * Check a new reserve reference against the current list inside the caller's transaction.
 * @param {import('node:sqlite').DatabaseSync} db Console state.
 * @param {string} bookId Original book number, independent of the selected adaptation candidate.
 * @param {string} dramaId Exact Hongguo series number.
 * @returns {object|null} Active verified edition or null, including when only a past version mentioned it.
 */
export function findEdition(db, bookId, dramaId) {
  platformId(dramaId);
  return readEditions(db, bookId).items.find(item => item.dramaId === dramaId) ?? null;
}

/**
 * Apply current exam exclusions to MCP results, including replayed receipts. Global counts stay private after filtering.
 * @param {object} ctx Current caller and console database.
 * @param {object} editions Complete internal snapshot from a read, write or refresh.
 * @returns {object} Display copy. Filtering cannot remove a shared book or advance its revision.
 */
export function visibleEditions(ctx, editions) {
  return filterEditions(ctx, dramaEditions(editions), sourceHeldFor(ctx));
}

/**
 * Create one lazy filter for a synchronous, read-only board pass. Never store it on
 * the request context, across an await or across a write. A new pass sees new holds.
 * @param {object} ctx Current viewer and databases.
 * @returns {Function} Project a single edition snapshot under this pass's exam rules.
 */
export function editionProjection(ctx) {
  let held;
  return editions => filterEditions(ctx, dramaEditions(editions), held ??= sourceHeldFor(ctx));
}

function filterEditions(ctx, editions, held) {
  const book = findBook(ctx.state, editions.bookId) ?? ctx.fanqiePendingBook?.(editions.bookId);
  const hidden = !book || held(book) || ctx.fanqieVisible?.(book)===false || editions.searchEvidence && held({bookId: editions.bookId, title: editions.searchEvidence.query});
  // A title mark also follows a renamed drama in a later list or an older receipt.
  const blocked = new Set();
  for (const row of ctx.state.prepare('SELECT drama_id,titles FROM fanqie_edition_links WHERE book_id=?').all(editions.bookId)) {
    if (JSON.parse(row.titles).some(title => held({title, dramaId: row.drama_id}))) blocked.add(row.drama_id);
  }
  const items = hidden ? [] : editions.items.filter(item => !blocked.has(item.dramaId) && !held(item));
  if (!hidden && items.length === editions.items.length) return editions;
  return {bookId: editions.bookId, items, knownCount: items.length, total: null, totalAt: null, checkedAt: null,
    revision: 0, complete: false, status: items.length ? 'partial' : 'unknown',
    ...editions.refreshStatus && {refreshStatus: items.length ? 'partial' : 'failed', ...unverified()}};
}

// Ownership survives retirement. A bare alias cannot establish that the series was a video.
function lastEdition(db, bookId, dramaId) {
  const last = db.prepare(`SELECT item.value AS edition FROM fanqie_edition_versions AS v,
    json_each(v.snapshot,'$.items') AS item WHERE v.book_id=? AND json_extract(item.value,'$.dramaId')=?
    ORDER BY v.revision DESC LIMIT 1`).get(bookId, dramaId);
  return last && JSON.parse(last.edition);
}

/**
 * Check a reserve reference against current exam marks. A stored link retains its historical aliases.
 * An unregistered drama requires a current, explicit archive association with the same original.
 * @param {object} ctx Current MCP caller and state.
 * @param {{originalId:string,dramaId:string|null}} reference Historical selection.
 * @returns {{originalId:string,dramaId:string|null}} A hidden or unverifiable drama keeps only the original reference.
 */
export function visibleEditionReference(ctx, {originalId, dramaId}) {
  const book = findBook(ctx.state, originalId);
  const held = sourceHeldFor(ctx);
  const hidden = {originalId, dramaId: null};
  if (!book || !dramaId || dramaId === originalId || held(book) || ctx.fanqieVisible?.(book) === false) return hidden;
  const row = ctx.state.prepare('SELECT book_id,titles FROM fanqie_edition_links WHERE drama_id=?').get(platformId(dramaId));
  if (row) {
    if (row.book_id !== originalId || JSON.parse(row.titles).some(title => held({bookId: originalId, dramaId, title}))) {
      return hidden;
    }
    if (!isDramaEdition(lastEdition(ctx.state, originalId, dramaId), originalId)) return hidden;
    return {originalId, dramaId};
  }
  // Never re-open the shelf directly: a live withdrawal takes precedence over past evidence.
  if (!ctx.fanqieBaseline) return hidden;
  const current = currentEditions(ctx, originalId);
  if (current.bookId !== originalId || current.origin !== 'archive' || current.source !== 'hongguo') return hidden;
  const visible = current.items.some(item => item.bookId === originalId && item.dramaId === dramaId
    && item.origin === 'archive' && item.observationMethod === 'archive'
    && ['novel.book_id', 'related_novel_book_id'].includes(item.relation) && !held(item));
  return {originalId, dramaId: visible ? dramaId : null};
}

// A later save or refresh supersedes an outstanding read, even across database handles.
function beginAttempt(db, book, before) {
  const {bookId}=book;
  if (findBook(db,bookId)) {
    const row=db.prepare(`INSERT INTO fanqie_edition_books(book_id,generation,revision) VALUES (?,1,?)
      ON CONFLICT(book_id) DO UPDATE SET generation=generation+1 RETURNING generation`).get(bookId,before.revision);
    return {generation:row.generation,archive:false};
  }
  // An old shelf must never silently take over a renamed series or discard its earlier drama ids.
  if (book.editions?.items.length && !before.revision && before.origin!=='archive') bookConflict();
  const row=db.prepare(`INSERT INTO fanqie_archive_edition_books(book_id,generation,title,author) VALUES (?,1,?,?)
    ON CONFLICT(book_id) DO UPDATE SET generation=generation+1, title=excluded.title, author=excluded.author
    WHERE review_revision=0 OR (title=excluded.title AND author IS excluded.author) RETURNING generation`).get(bookId,book.title,book.author);
  if (!row) bookConflict();
  return {generation:row.generation,archive:true};
}

function stillCurrent(db,bookId,attempt) {
  if (attempt.archive===!!findBook(db,bookId)) return false;
  const query=attempt.archive ? 'SELECT generation FROM fanqie_archive_edition_books WHERE book_id=?'
    : 'SELECT generation FROM fanqie_edition_books WHERE book_id=?';
  return db.prepare(query).get(bookId)?.generation===attempt.generation;
}

function bookConflict() {
  reject('edition_book_conflict', '该剧号关联的原著书号存在冲突，请复核来源。', 409);
}

// The private archive can own a drama before either original has a live link.
// Check every issue, including rows outside this viewer's ranking, before claiming any ID.
function checkArchiveLinks(ctx, bookId, items, previous) {
  const archive = ctx.fanqieArchive;
  if (!archive || !items.length) return;
  const ids = new Set(items.map(item => item.dramaId));
  const untyped = new Set(items.filter(item => !item.mediaType && !previous.has(item.dramaId)).map(item => item.dramaId));
  for (const rows of [archive.shelf ?? [], ...Object.values(archive.daily?.daily ?? {})]) {
    for (const row of rows) {
      if (row.key === bookId) {
        // An archive-only non-video has no live ownership row yet. Check it before the first claim.
        if (row.dr?.some(d => untyped.has(d.id) &&
          !isDramaEdition({...d, bookId, dramaId: d.id, format: d.form ?? d.format}, bookId))) {
          reject('invalid_editions', '请核对原著关联和剧版类型。');
        }
        continue;
      }
      const match = row.dr?.find(drama => ids.has(drama.id));
      if (!match) continue;
      const held = sourceHeldFor(ctx);
      if (ctx.fanqieArchiveBlocked?.has(row.key) || held({bookId: row.key, title: row.title})
        || held({bookId: row.key, dramaId: match.id, title: match.name})) forbidden();
      bookConflict();
    }
  }
}

function commit(ctx, actorId, before, next, origin) {
  const {state: db, now} = ctx;
  if (JSON.stringify(next) === JSON.stringify(before)) return before;
  const {bookId} = before;
  const previous = new Map(before.items.map(item => [item.dramaId, item.title]));
  checkArchiveLinks(ctx, bookId, next.items, previous);
  const known = db.prepare('SELECT book_id,titles FROM fanqie_edition_links WHERE drama_id=?');
  const claim = db.prepare(`INSERT INTO fanqie_edition_links(drama_id,book_id,titles) VALUES (?,?,?)
    ON CONFLICT(drama_id) DO UPDATE SET titles=excluded.titles WHERE book_id=excluded.book_id`);
  for (const {dramaId, title, mediaType} of next.items) {
    // A matching archived title has no live ownership claim until its first commit.
    if (origin !== 'archive' && before.origin !== 'archive' && previous.get(dramaId) === title) continue;
    const link = known.get(dramaId);
    if (link && link.book_id !== bookId) bookConflict();
    // Legacy submissions are still valid for real series without a subtype. Omitting the
    // field cannot by itself reverse explicit evidence that a retired entry was not video.
    if (link && !mediaType && !previous.has(dramaId)) {
      const prior = lastEdition(db, bookId, dramaId);
      if (prior && !isDramaEdition(prior, bookId)) reject('invalid_editions', '请核对原著关联和剧版类型。');
    }
    const titles = link ? JSON.parse(link.titles) : [];
    if (!titles.includes(title)) claim.run(dramaId, bookId, JSON.stringify([...titles, title]));
  }
  const revision = before.revision + 1;
  const result = {...next, revision};
  db.prepare(`INSERT INTO fanqie_edition_versions(book_id,revision,snapshot,actor,at,origin)
    VALUES (?,?,?,?,?,?)`).run(bookId, revision, JSON.stringify(result), actorId, now, origin);
  const applied=db.prepare('UPDATE fanqie_edition_books SET revision=? WHERE book_id=?').run(revision,bookId);
  if (!applied.changes) db.prepare('UPDATE fanqie_archive_edition_books SET review_revision=? WHERE book_id=?').run(revision,bookId);
  if (db.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name='changes'").get()) {
    recordChange(db, {at: now, actor: actorId, kind: 'fanqie_editions', subject: bookId,
      before: {revision: before.revision}, after: {revision, origin, knownCount: next.knownCount, complete: next.complete}});
  }
  return result;
}

/**
 * Copy verified evidence within the caller's explicit reserve transaction. The next
 * version uses the same link ownership, identity and alias checks as a live report.
 * @param {object} ctx Authorized picker with the new book row in an open transaction.
 * @param {object} before Last persisted observation for this book, if any.
 * @param {object} next Validated full snapshot for the selected issue.
 * @returns {object} Immutable stored revision.
 */
export function retainArchiveEditions(ctx, before, next) {
  if (!ctx.state.isTransaction || next.origin!=='archive' || next.bookId!==before.bookId ||
    !next.complete || !findBook(ctx.state,before.bookId) || visibleEditions(ctx,next)!==next) forbidden();
  return commit(ctx,ctx.me.id,before,next,'archive');
}

const digest = value => createHash('sha256').update(value).digest('hex');

function requestConflict() {
  reject('edition_request_conflict', '请求编号已用于不同内容，请查看原回执。', 409);
}

/**
 * Publish reviewed source facts. Each drama must identify its original. Only the owner may
 * attest to a completed title search with no matches, which does not establish a total.
 * @param {object} ctx Current owner or administrator, after publication scope checks.
 * @param {{bookId:string,items:object[],coverage:'book'|'details'|'search',observedAt:number,requestId:string,
 *   total?:number|null,complete?:boolean,query?:string,source?:string,searchComplete?:boolean}} args
 * Source observation. Only a book query supplies a total. Omitted complete means partial.
 * @returns {object} Committed snapshot. A repeated request returns the original revision, even after newer updates.
 */
export function saveEditions(ctx, args) {
  const actorId = actor(ctx, true);
  const search = args?.coverage === 'search';
  if (search && ctx.scope.role !== 'owner') forbidden();
  const key = digest(label(args?.requestId));
  const db = ctx.state;
  return transaction(db, () => {
    const receipt = db.prepare(`SELECT digest,snapshot FROM fanqie_edition_receipts
      JOIN fanqie_edition_versions USING(book_id,revision) WHERE fanqie_edition_receipts.actor=? AND request_key=?`)
      .get(actorId, key);
    const prior = receipt && JSON.parse(receipt.snapshot);
    // A replay refers to the title at acceptance. New observations must match the current book.
    if (prior && search && (!prior.searchEvidence || prior.bookId !== args.bookId || prior.searchEvidence.query !== args.query)) {
      requestConflict();
    }
    const book = search && (prior ? {bookId: prior.bookId, title: prior.searchEvidence.query}
      : registered(ctx, platformId(args.bookId)));
    const report = search ? searchReport(book, args, ctx.now) : editionReport(args, ctx.now, false, !!receipt);
    const {bookId} = report;
    const hash = digest(JSON.stringify(report));
    if (receipt) {
      if (receipt.digest !== hash) requestConflict();
      return dramaEditions(prior);
    }
    const subject = search ? book : registered(ctx, bookId);
    const before = currentEditions(ctx, bookId);
    const next = mergeEditions(before, report);
    if (visibleEditions(ctx, before) !== before || visibleEditions(ctx, next) !== next) forbidden();
    beginAttempt(db, subject, before);
    const result = commit(ctx, actorId, before, next, 'agent');
    db.prepare(`INSERT INTO fanqie_edition_receipts(actor,request_key,digest,book_id,revision,at)
      VALUES (?,?,?,?,?,?)`).run(actorId, key, hash, bookId, result.revision, ctx.now);
    return result;
  });
}

function rateLimited(error) {
  return error?.status===429 || error?.upstream===429 || error?.code==='rate_limited';
}

function checkReadError(error) {
  if ([401, 403].includes(error?.status) || [401, 403].includes(error?.upstream)
    || ['signin', 'forbidden'].includes(error?.code)) forbidden();
}

// Additional station reads share one budget per detail open. Prefer pages of actual links to individual metrics.
const extraReads = 6;

// The initial upstream call can outlive a grant, a role or the visibility of a drama.
async function beforeMoreReads(ctx, state) {
  const fresh = await ctx.recheckFanqie?.() ?? ctx;
  if (fresh.state !== ctx.state || actor(fresh) !== actor(ctx) || fresh.scope.role !== ctx.scope.role ||
      visibleEditions(fresh,state) !== state) forbidden();
  return fresh;
}

async function workFacts(ctx, state, limit, newLinks = new Set()) {
  const data = ctx.sources?.data;
  if (!limit || data?.socket === false || typeof data?.work !== 'function') return null;
  const eligible = state.items.filter(item => item.dramaId.length <= 32
    && (newLinks.has(item.dramaId) || item.plays === null || item.heat === null || item.favorites === null));
  eligible.sort((a, b) => Number(newLinks.has(b.dramaId)) - Number(newLinks.has(a.dramaId)));
  const selected = eligible.slice(0, limit);
  if (!selected.length) return null;
  const fresh = await beforeMoreReads(ctx,state);
  const results = await Promise.allSettled(selected.map(async item => {
    const result = await data.work(dataViewer(fresh), {id: 'hongguo:' + item.dramaId});
    return result === null ? null : stationHongguoWork(result.work, item.dramaId);
  }));
  // Settle the bounded group without retries. An access denial blocks publication of the entire result.
  const held = sourceHeldFor(ctx);
  const changes = new Map();
  let limited;
  for (const [index, step] of results.entries()) {
    if (step.status === 'rejected') {
      checkReadError(step.reason);
      if (rateLimited(step.reason)) limited=step.reason;
      continue;
    }
    const work = step.value;
    if (!work || held(work)) continue;
    const enriched = stationFacts(selected[index], work, ctx.now);
    if (enriched) changes.set(work.dramaId, enriched);
  }
  if (limited) throw limited;
  return changes.size ? {...state, items: state.items.map(item => changes.get(item.dramaId) ?? item)} : null;
}

// A withheld link must be indistinguishable from a missing observation, even in a refresh receipt.
function unverified() {
  return {sourceStatus: 'unknown', refreshReason: 'not_collected'};
}

function unavailable(refreshReason) {
  return {sourceStatus: 'unavailable', refreshReason};
}

// Only these codes can leave the service. Never forward exception text, request URLs or SDK diagnostics.
const lookupFailures = new Set(['timeout','busy','rate_limited','source_blocked','unreachable','unavailable',
  'content_unavailable','invalid_request','invalid_response','source_mismatch','bad_response']);

function failedRead(error) {
  checkReadError(error);
  if (rateLimited(error)) return unavailable('rate_limited');
  if (error?.code === 'invalid_editions') return unavailable('bad_response');
  if (error?.code === 'edition_conflict') return unavailable('edition_conflict');
  return unavailable(lookupFailures.has(error?.code) ? error.code : 'unavailable');
}

async function readSource(ctx, before) {
  const {bookId} = before;
  if (visibleEditions(ctx, before) !== before) return unverified();
  if (bookId.length > 30) return unavailable('incompatible');
  const read = (offset,reader=ctx) => fanqieSources(reader, {source: 'hongguo', bookId, offset, limit: 50}, true);
  let page = await read(0);
  if (page.status === 'unknown' || page.reason === 'not_configured') {
    const next = await workFacts(ctx, before, extraReads);
    // Metric updates for known dramas do not establish a new same-book count.
    return {next, origin: 'station_metrics', partial: true, sourceStatus: page.status, refreshReason: page.reason};
  }
  if (page.status === 'unavailable') return unavailable(page.reason);
  // A station page filtered by exam access has no knownCount. It cannot narrow the shared cache.
  if (page.knownCount === null) return unverified();
  if (page.source !== 'hongguo' || page.bookId !== bookId || !['ok', 'partial'].includes(page.status)
    || !page.observedAt) return unavailable('bad_response');
  const report = editionReport(page, ctx.now, true);
  const seen = new Set(report.items.map(item => item.dramaId));
  let remaining = extraReads;
  while (page.hasMore && remaining) {
    const fresh = await beforeMoreReads(ctx,before);
    if (visibleEditions(fresh,report) !== report) return unverified();
    const next = await read(page.nextOffset,fresh);
    remaining--;
    if (next.status === 'unavailable') return unavailable(next.reason);
    if (next.knownCount === null) return unverified();
    if (next.status !== 'partial' || next.bookId !== bookId || next.observedAt !== page.observedAt
      || next.knownCount !== page.knownCount || next.total !== page.total || next.coverage !== page.coverage) {
      return unavailable('bad_response');
    }
    for (const item of editionReport(next, ctx.now, true).items) {
      if (seen.has(item.dramaId)) return unavailable('bad_response');
      seen.add(item.dramaId);
      report.items.push(item);
    }
    page = next;
  }
  // Joining pages never upgrades a representative list to a complete check.
  let merged;
  try {
    merged = mergeEditions(before, report);
  } catch (error) {
    if (error?.code === 'older_editions') return {sourceStatus: page.status, refreshReason: 'superseded'};
    if (error?.code === 'edition_conflict') return {sourceStatus: page.status, refreshReason: 'edition_conflict'};
    throw error;
  }
  const existing = new Set(before.items.map(item => item.dramaId));
  const newLinks = new Set([...seen].filter(id => !existing.has(id)));
  const next = await workFacts(ctx, merged, remaining, newLinks) ?? merged;
  return {next, origin: 'station', partial: !report.complete, sourceStatus: page.status, refreshReason: null};
}

function sameBook(a,b) {
  return a.title===b.title && a.author===b.author && a.kind===b.kind && a.checkedAt===b.checkedAt;
}

async function refresh(ctx, bookId, actorId) {
  const db = ctx.state;
  const {attempt, before, book} = transaction(db, () => {
    const book=registered(ctx,bookId), before=currentEditions(ctx,bookId);
    return {attempt:beginAttempt(db,book,before),before,book};
  });
  let update;
  try {
    update = await readSource(ctx, before);
  } catch (error) {
    update = failedRead(error);
  }
  const authorization=await ctx.recheckFanqie?.();
  const latest=authorization?.state ? authorization : ctx;
  if (actor(latest,true)!==actorId || latest.state!==db || actor(ctx,true)!==actorId) forbidden();
  return transaction(db, () => {
    const {sourceStatus, refreshReason} = update;
    const latestBook=registered(latest,bookId);
    if (latest.fanqieVisible?.(latestBook)===false) reject('book_not_found','未找到当前账号可查看的原著。',404);
    if (!stillCurrent(db,bookId,attempt) || refreshReason === 'superseded' ||
        !sameBook(book,latestBook)) {
      return {refreshStatus: 'superseded', sourceStatus, refreshReason: 'superseded'};
    }
    if (visibleEditions(latest,before)!==before || update.next && visibleEditions(latest,update.next)!==update.next) {
      return {refreshStatus:'failed',...unverified()};
    }
    const saved = update.next && commit(ctx,actorId,before,update.next,update.origin);
    const refreshStatus = !saved ? 'failed' : saved===before ? 'unchanged' : update.partial ? 'partial' : 'updated';
    return {refreshStatus,sourceStatus,refreshReason};
  });
}

/**
 * Refresh one visible work through the existing station only. Missing capabilities keep all prior facts.
 * @param {object} ctx Authorized manager with an optional process-owned fanqieEditionReads map.
 * @param {{bookId:string,discover?:boolean}} args Book ID. Explicit discovery is unavailable on this station.
 * @returns {Promise<object>} Current edition state and this lookup's outcome, without changing the saved date on failure.
 */
export async function refreshEditions(ctx, args) {
  fields(args, ['bookId','discover']);
  if (Object.hasOwn(args,'discover') && typeof args.discover!=='boolean') reject('invalid_request','请核对反查选项。');
  const actorId = actor(ctx,true);
  const bookId = platformId(args.bookId);
  registered(ctx,bookId);
  const data=ctx.sources?.data;
  const hasIndex=typeof data?.hongguoEditions==='function' && data.socket!==false;
  if (args.discover || !hasIndex) {
    const before=currentEditions(ctx,bookId);
    // Existing station work metadata can enrich a previously verified ID, never establish a book total.
    if (args.discover || data?.socket!==true || typeof data.work!=='function' || !before.items.length) {
      return {...visibleEditions(ctx,before),refreshStatus:'failed',...unavailable('not_configured')};
    }
  }
  const reads = ctx.fanqieEditionReads;
  const key = JSON.stringify([bookId, actorId, ctx.scope.role, ctx.viewer?.account?.name]);
  const pending = reads?.get(key);
  const work = pending?.db === ctx.state ? pending : {db:ctx.state,bookId,promise:refresh(ctx,bookId,actorId)};
  if (reads && work!==pending) reads.set(key,work);
  try {
    const outcome = await work.promise;
    const latest=await ctx.recheckFanqie?.() ?? ctx;
    if (actor(ctx,true)!==actorId || actor(latest,true)!==actorId || latest.state!==ctx.state) forbidden();
    return {...visibleEditions(latest,currentEditions(latest,bookId)),...outcome};
  } finally {
    if (reads?.get(key)===work) reads.delete(key);
  }
}
