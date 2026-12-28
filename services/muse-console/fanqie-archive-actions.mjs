/** Resolve an admitted daily snapshot and retain its source facts only when the book is selected. */
import {boardList, incomplete} from './fanqie-board.mjs';
import {bookObservation, checkSelection, reconcileBook, reject} from './fanqie-catalog-rules.mjs';
import {currentEditions, readEditions, retainArchiveEditions, visibleEditions} from './fanqie-editions.mjs';
import {editionReport, mergeEditions} from './fanqie-editions-facts.mjs';
import {mayPick} from './reserve.mjs';
import {recordChange} from './state.mjs';
import {retainMetricDates} from './fanqie-metrics.mjs';

/**
 * Use the visible row from the all-books view. A pending entry may be displayed without admission.
 * Both live-only and archived deployments apply the same composite viewer filter.
 * @param {object} ctx Signed-in request with the server's archive and current exclusions.
 * @param {string} bookId Validated platform book number.
 * @returns {object|null} A visible book with its current coverage, or null for an absent book.
 */
export function displayedSelection(ctx, bookId) {
  const [row] = boardList(ctx, {scope: 'all', bookId}).items;
  return row?.bookId === bookId ? row : null;
}

/**
 * Restrict a reserve operation to admitted books with verified rights.
 * @param {object} ctx Current authenticated selection context.
 * @param {string} bookId Exact original book number.
 * @returns {object|null} Ranked evidence, never a review-only row.
 */
export function rankedSelection(ctx, bookId) {
  const row = displayedSelection(ctx, bookId);
  return row?.ranked && row.verified && !row.reviewOnly ? row : null;
}

/**
 * Look up read-only observations outside the ranking. A title-only legacy issue can share the id,
 * so retain the viewer's full exclusion set but do not let that issue hide the newer shelf's dramas.
 * @param {object} ctx Authorized viewer after applying title and id exclusions across all issues.
 * @param {string} bookId Validated book number without a live row or a ranked daily observation.
 * @returns {object|null} Visible history or exclusion record. Pair suggestions alone are not books.
 */
export function historicalSelection(ctx, bookId) {
  if (!ctx.fanqieArchive) return null;
  const view = ctx.config.fanqieHistory ? {...ctx, config: {...ctx.config, fanqieHistory: null}} : ctx;
  // A reference can also be explicitly excluded. Only the filtered exclusion view may supply its reason.
  const excluded = ctx.fanqieArchive.shelf.some(b => b.key === bookId && b.excl);
  for (const scope of excluded ? ['excluded', 'history'] : ['history', 'excluded']) {
    const [row] = boardList(view, {scope, bookId}).items;
    if (row?.bookId === bookId && row.archived && !row.ranked && !row.eligible && !row.verified) return row;
  }
  return null;
}

function ineligible() {
  reject('book_not_eligible', '这本书目前不符合入储条件，请先核对榜单和剧版。', 409);
}

function selectionFacts(row) {
  const {bookId, title, author, kind, words, readers, finished, topic, tier, verified, copyright,
    source, checkedAt, oldLive, picked, adapting, listed, url, genre, novelHit} = row;
  const raw = {bookId, title, author, kind, words, readers, finished, topic, tier, verified, copyright,
    source, checkedAt, oldLive, picked, adapting, listed, url, genre, novelHit,
    hasAI: row.oldLiveNoAI === true ? false : row.hasAI};
  const {book} = reconcileBook(raw, bookObservation(raw));
  checkSelection(book);
  // The reserve operation copies a previously checked issue, not a new rights observation.
  // Attach independently observed counters only after the ordinary admission checks.
  retainMetricDates(book,row);
  const {sourceDate, issueIndex, rankDate, rankedAt, rankBatch, firstRankDate, readersDisplay, wordsDisplay} = row;
  return {...book, archived: true, sourceDate, issueIndex, rankDate, rankedAt, rankBatch, firstRankDate,
    readersDisplay, wordsDisplay};
}

function editionFacts(ctx, row, current) {
  const {bookId, coverage, total, complete, checkedAt, items} = row.editions;
  const report = editionReport({bookId, coverage, total, complete, observedAt: checkedAt,
    items: items.map(({bookId, dramaId, title, relation, format, mediaType, url, episodes, seasons, observedAt,
      plays, favorites, heat, dramaHit}) => ({bookId, dramaId, title, relation, format, url, episodes, seasons,
      ...mediaType && {mediaType}, observedAt, plays, favorites, heat, dramaHit}))}, ctx.now, false);
  // Validation is shared with editor reports. The actor selected an old snapshot and made no new observation.
  report.origin = 'archive';
  report.items = report.items.map((item, index) => {
    const {season, titleSeason, seasonEvidence, release, updated, stalled, uncheckedAI, sourceUrl, favoritesExact} = items[index];
    return {...item, origin: 'archive', observationMethod: 'archive', season, titleSeason, seasonEvidence,
      release, updated, stalled, uncheckedAI, sourceUrl, favoritesExact};
  });
  return mergeEditions(current, report);
}

// The picker is not publishing a batch. Keep the issue date separate from the time the user selected it.
function retainSelection(ctx, row) {
  const {state: db, me, now} = ctx;
  const book = selectionFacts(row);
  const {bookId, rankedAt, issueIndex, checkedAt} = book;
  const current=readEditions(db,bookId);
  if (ctx.fanqieBaseline?.identityConflict?.(book)) ineligible();
  const existing = current.revision && row.editions.revision===current.revision;
  if (existing) {
    // An editor already saved the current coverage. Do not replay an earlier partial issue.
    if (incomplete(book,current)) ineligible();
  } else if (current.revision) {
    // A later verified issue may supersede an earlier, unregistered repair. Only use
    // the very same read-only projection that the exact book lookup would return.
    const latest=ctx.fanqieBaseline?.(bookId,current);
    if (row.editions.revision!==0 || latest?.origin!=='archive' || latest.checkedAt!==row.editions.checkedAt ||
      !latest.complete || !(latest.checkedAt>current.checkedAt)) ineligible();
  }
  db.prepare('INSERT INTO fanqie_books(book_id,data,first_at,regular,updated_at) VALUES(?,?,?,1,?)')
    .run(bookId,JSON.stringify(book),rankedAt,now);
  db.prepare('INSERT INTO fanqie_edition_books(book_id,generation,revision) VALUES(?,1,?)').run(bookId,current.revision);
  const editions=existing ? current : retainArchiveEditions(ctx,current,editionFacts(ctx,row,current));
  if (incomplete(book,editions)) ineligible();
  recordChange(db,{kind:'fanqie_archive_pick',actor:me.id,at:now,subject:bookId,
    after:{issueIndex,checkedAt,rankedAt,revision:editions.revision,knownCount:editions.knownCount}});
}

/**
 * Check the current ranking and any live facts inside the authorized reserve transaction. Only
 * direct picks can materialize an absent book. The caller must run addReserve in the same transaction.
 * @param {object} ctx Current picker and database with a dated archive.
 * @param {object} args Validated identifiers from a reserve request.
 * @param {object|null} live Current visible book, or null when not registered.
 * @returns {void} A failure cancels the entire selection, including the first copy of its facts.
 */
export function prepareRankedReserve(ctx, args, live) {
  if (!ctx.state.isTransaction || ctx.config.fanqieIP !== 'on' || !mayPick(ctx.scope) || ctx.readsScripts === false) {
    reject('reserve_forbidden', '请通过有权限的储备操作保存榜单书目。', 403);
  }
  const row = rankedSelection(ctx, args.bookId);
  if (!row && !live) reject('book_not_found', '未找到当前账号可查看的上榜原著。', 404);
  // The best day determines rank. Only the current record can authorize or supply a pick.
  const editions = row?.currentEditions ?? row?.editions;
  if (!row?.eligible || editions?.bookId !== args.bookId || incomplete(row, editions)) ineligible();
  if (live) {
    if (!live.eligible || incomplete(live, visibleEditions(ctx, currentEditions(ctx, live.bookId)))) ineligible();
    return;
  }
  if (!row.archived || (ctx.fanqieArchive.daily.holds?.[row.bookId] && !editions.revision)) ineligible();
  if (args.originalId !== undefined || args.dramaId !== undefined) {
    reject('unverified_pair', '请先核实候选与对标原著的关联依据。', 409);
  }
  retainSelection(ctx, {...row, editions});
}
