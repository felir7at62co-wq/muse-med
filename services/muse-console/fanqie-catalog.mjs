/**
 * Fanqie books, first admission batches and verified comparisons in the console state database.
 * Writes and their account-scoped receipts commit together. Reading never refreshes a third-party source.
 */
import {createHash} from 'node:crypto';
import {manages} from './access.mjs';
import {archivedSelections} from './fanqie-history.mjs';
import {archiveReceipt, currentShelf, isMetricRequest, metricObservation, metricOnlyBatches, projectMetrics, reconcileMetrics, retainMetricDates} from './fanqie-metrics.mjs';
import {recordChange, transaction} from './state.mjs';
import {
  bands, bookObservation, checkSelection, comparison, fields, filterCatalogBooks,
  evidenceNote, hasBookIdentity, hitEvidence, isCatalogTopic, label, listOptions, platformId, reconcileBook, reject,
} from './fanqie-catalog-rules.mjs';

export {filterCatalogBooks};

/**
 * Install the catalog and its local audit history without touching other console data.
 * @param {import('node:sqlite').DatabaseSync} db Console state.
 * @returns {void} Safe to call again at startup.
 */
export function catalogSchema(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS fanqie_batches (
      seq INTEGER PRIMARY KEY, batch TEXT UNIQUE NOT NULL,
      status TEXT NOT NULL CHECK(status IN ('running','failed','complete')),
      started_at INTEGER NOT NULL, finished_at INTEGER
    );
    CREATE TABLE IF NOT EXISTS fanqie_books (
      book_id TEXT PRIMARY KEY NOT NULL, data TEXT NOT NULL,
      first_batch TEXT REFERENCES fanqie_batches(batch), first_at INTEGER,
      regular INTEGER NOT NULL, updated_at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS fanqie_books_first ON fanqie_books(first_batch);
    CREATE TABLE IF NOT EXISTS fanqie_pairs (
      candidate_id TEXT NOT NULL REFERENCES fanqie_books(book_id),
      original_id TEXT NOT NULL REFERENCES fanqie_books(book_id),
      evidence TEXT NOT NULL, checked_at INTEGER NOT NULL,
      PRIMARY KEY(candidate_id,original_id), CHECK(candidate_id<>original_id)
    );
    CREATE INDEX IF NOT EXISTS fanqie_pairs_original ON fanqie_pairs(original_id);
    CREATE TABLE IF NOT EXISTS fanqie_catalog_log (
      seq INTEGER PRIMARY KEY, actor TEXT NOT NULL, request_id TEXT NOT NULL, op TEXT NOT NULL,
      subject TEXT NOT NULL, at INTEGER NOT NULL, input TEXT NOT NULL, digest TEXT NOT NULL, result TEXT NOT NULL,
      UNIQUE(actor,request_id)
    );
    CREATE INDEX IF NOT EXISTS fanqie_catalog_history ON fanqie_catalog_log(subject,op,seq);
  `);
  // Freeze the old policy boundary exactly once. Book/pair log sequences and immutable per-book
  // edition revisions survive restarts, tied timestamps and VACUUM. Never rewrite source records.
  const versions=db.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name='fanqie_edition_versions'").get();
  const revisions=versions ? '(SELECT json_group_object(book_id,lastRev) FROM '+
    '(SELECT book_id,max(revision) lastRev FROM fanqie_edition_versions GROUP BY book_id))' : "'{}'";
  db.exec(`CREATE TABLE IF NOT EXISTS fanqie_selection_baseline AS
    SELECT coalesce(max(seq),0) catalogSeq, ${revisions} revisions FROM fanqie_catalog_log`);
}

function viewer(ctx, write = false) {
  const id = ctx.me?.id;
  if (typeof id !== 'string' || !id || !['owner', 'admin', 'lead', 'member'].includes(ctx.scope?.role)
    || (ctx.scope.id !== undefined && ctx.scope.id !== id) || (write && !manages(ctx.scope))
    || ctx.me.disabled || ctx.names?.isDisabled?.(id) || (ctx.viewer && (ctx.viewer.state !== 'signed-in'
      || ctx.viewer.account?.id !== id || ctx.viewer.account.disabled))) {
    reject('catalog_forbidden', '当前账号没有此项书单权限。', 403);
  }
  return id;
}

// Only whitelisted JSON reaches storage. Object key order must not change the meaning of a retried request.
function canonical(value, depth = 0) {
  if (depth > 6 || (typeof value === 'number' && !Number.isFinite(value))) {
    reject('invalid_catalog_input', '请核对书单数据层级与数字。');
  }
  if (Array.isArray(value)) return value.map(item => canonical(item, depth + 1));
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.keys(value).sort().map(key => [key, canonical(value[key], depth + 1)]));
  }
  return value;
}

// A receipt can outlive the caller's permission to see its old title, linked books or full batch size.
function visibleReceipt(ctx, op, result) {
  const {state: db, fanqieVisible: visible} = ctx;
  if (visible === undefined) return result;
  const requireVisible = book => {
    if (!book || visible(book) !== true) reject('book_not_found', '未找到当前账号可查看的原著。', 404);
  };
  if (op === 'metrics' && result.archiveMetrics) {
    const id = result.bookId ?? result.book.bookId;
    const current = findBook(db,id) ?? currentShelf(ctx,id);
    requireVisible(current);
    if (result.book) {
      requireVisible(result.book);
      if (current.title !== result.book.title || current.author !== result.book.author) {
        reject('book_not_found', '未找到当前账号可查看的原著。', 404);
      }
    }
    return result;
  }
  if (result.conflict) {
    requireVisible(findBook(db, result.bookId));
    return result;
  }
  if (op === 'pair') {
    requireVisible(findBook(db, result.candidateId));
    requireVisible(findBook(db, result.originalId));
  } else if (op === 'book' || op === 'metrics') {
    requireVisible(result.book);
    const [book] = visibleCatalogBooks(catalogBooks(db, [result.book.bookId]), visible);
    requireVisible(book);
    if (result.book.hasPair && !book.hasPair) {
      return {...result, book: {...result.book, hasPair: false, eligible: result.book.eligible && book.eligible}};
    }
  } else if (op === 'batch' && result.count != null) {
    const books = visibleCatalogBooks(catalogBooks(db), visible);
    const count = Math.min(result.count, books.filter(book => book.firstBatch === result.batch).length);
    return {...result, count: count || result.status === 'complete' ? count : null};
  }
  return result;
}

function mutate(ctx, op, args, keys, apply) {
  const actor = viewer(ctx, true);
  fields(args, ['requestId', ...keys]);
  if (op === 'book' && ctx.fanqieVisible !== undefined && ctx.fanqieVisible(bookObservation(args.book, true)) !== true) {
    reject('book_not_found', '未找到当前账号可查看的原著。', 404);
  }
  const requestId = label(args.requestId);
  const input = JSON.stringify(canonical(args));
  const digest = createHash('sha256').update(input).digest('hex');
  const db = ctx.state;
  return transaction(db, () => {
    const receipt = db.prepare('SELECT op,digest,result FROM fanqie_catalog_log WHERE actor=? AND request_id=?')
      .get(actor, requestId);
    if (receipt) {
      if (receipt.op !== op || receipt.digest !== digest) {
        reject('catalog_request_conflict', '此请求编号已用于其他内容，请先查原记录。', 409);
      }
      return visibleReceipt(ctx, op, JSON.parse(receipt.result));
    }
    const {subject, result} = apply(db);
    const response = visibleReceipt(ctx, op, result);
    db.prepare(`INSERT INTO fanqie_catalog_log(actor,request_id,op,subject,at,input,digest,result)
      VALUES (?,?,?,?,?,?,?,?)`).run(actor, requestId, op, subject, ctx.now, input, digest, JSON.stringify(result));
    // A standalone in-memory catalog has its own log. openState additionally maintains the console change feed.
    if (db.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name='changes'").get()) {
      recordChange(db, {actor, at: ctx.now, kind: 'fanqie_catalog', subject, after: {op, requestId}});
    }
    return response;
  });
}

function batches(db, visibleBooks) {
  const rows = db.prepare(`
    SELECT b.batch,b.status,b.started_at startedAt,b.finished_at finishedAt,
      CASE WHEN b.status='complete' OR COUNT(k.book_id)>0 THEN COUNT(k.book_id) END count
    FROM fanqie_batches b LEFT JOIN fanqie_books k ON k.first_batch=b.batch
    GROUP BY b.seq ORDER BY b.seq DESC
  `).all().map(row => ({...row}));
  if (!visibleBooks) return rows;
  const counts = new Map();
  for (const book of visibleBooks) {
    if (book.firstBatch) counts.set(book.firstBatch, (counts.get(book.firstBatch) ?? 0) + 1);
  }
  return rows.map(row => ({...row, count: counts.get(row.batch) ?? (row.status === 'complete' ? 0 : null)}));
}

function publicationLabel(value) {
  const batch = label(value);
  if (batch.startsWith('history-')) reject('reserved_batch', '往期书单仅供查阅，请另选批次名称。');
  return batch;
}

function startBatch(db, batch, now) {
  db.prepare(`INSERT INTO fanqie_batches(batch,status,started_at) VALUES (?,'running',?)
    ON CONFLICT(batch) DO NOTHING`).run(batch, now);
  return db.prepare('SELECT status FROM fanqie_batches WHERE batch=?').get(batch).status;
}

function requireRunning(db, batch, now) {
  if (startBatch(db, batch, now) !== 'running') {
    reject('catalog_batch_closed', '此批次已结束，请保留原批次并另开新批。', 409);
  }
}

/**
 * Open or close a batch. A failed run retains all accepted books and cannot imply a successful empty result.
 * @param {object} ctx Signed-in publisher and state.
 * @param {{batch:string,status:string,requestId:string}} args Running, complete or failed status and request key.
 * @returns {object} Batch with count null while empty and unfinished or failed.
 */
export function finishBatch(ctx, args) {
  return mutate(ctx, 'batch', args, ['batch', 'status'], db => {
    const batch = publicationLabel(args.batch);
    const {status} = args;
    if (!['running', 'complete', 'failed'].includes(status)) reject('invalid_batch_status', '请选择批次状态。');
    const current = startBatch(db, batch, ctx.now);
    if (current !== 'running' && current !== status) {
      reject('catalog_batch_closed', '不能改写已结束批次的结果。', 409);
    }
    if (status !== current) {
      db.prepare('UPDATE fanqie_batches SET status=?,finished_at=? WHERE batch=?').run(status, ctx.now, batch);
    }
    return {subject: batch, result: batches(db).find(item => item.batch === batch)};
  });
}

const bookColumns = `SELECT b.*, EXISTS(
  SELECT 1 FROM fanqie_pairs p WHERE p.candidate_id=b.book_id
) has_pair FROM fanqie_books b`;

function project(row) {
  const book = JSON.parse(row.data);
  const hasPair = Boolean(row.has_pair);
  const eligible = (book.kind === 'main' || book.kind === 'short') && (Boolean(row.regular) || hasPair)
    && isCatalogTopic(book.topic) && !book.metricsNeedReview && book.reviewOnly !== true;
  return {novelHit: null, genre: null, ...book, ...bands(book), firstBatch: row.first_batch, firstAt: row.first_at,
    updatedAt: row.updated_at, eligible, hasPair};
}

/**
 * Resolve an exact book number, including non-production references and exclusions.
 * @param {import('node:sqlite').DatabaseSync} db Console state.
 * @param {string} bookId Decimal string.
 * @returns {object|null} Current book without recursive links, or null when absent. Only eligible books may enter reserve.
 */
export function findBook(db, bookId) {
  const row = db.prepare(bookColumns + ' WHERE book_id=?').get(platformId(bookId));
  return row ? project(row) : null;
}

function ordinary(book) {
  return book.kind === 'main' || book.kind === 'short';
}

function candidateReady(book) {
  return ordinary(book) && book.tier === '潜力';
}

function originalReady(book) {
  return book.verified === true && book.copyright === '番茄小说' && book.tier === '精品'
    && Number.isSafeInteger(book.words) && book.words > 0 && hasBookIdentity(book);
}

// Only the service can supply a viewer-filtered record. A link in a publisher's payload is not an admission.
function archivedBook(ctx, id) {
  const book = ctx.fanqieArchivedBook?.(id);
  if (book?.bookId !== id || !Number.isSafeInteger(book.checkedAt) || book.checkedAt <= 0 || book.checkedAt > ctx.now
    || (ctx.fanqieVisible && ctx.fanqieVisible(book) !== true)) return;
  return book;
}

function priorAdmission(ctx, book, row) {
  if (!ordinary(book) || row?.regular || !hasBookIdentity(book)) return row;
  const past = archivedBook(ctx, book.bookId);
  // The latest shelf record can be awaiting a new rights check. Its previous admission only exempts
  // the reader threshold; saveBook still validates every current selection fact.
  if (past?.archivedRanked !== true || !Number.isSafeInteger(past.rankedAt) || past.rankedAt <= 0
    || past.rankedAt > past.checkedAt || !hasBookIdentity(past)) return row;
  if (past.title !== book.title || past.author !== book.author) {
    reject('catalog_identity_conflict', '同一书号的书名或作者与已核书单不一致，请核对来源。', 409);
  }
  if (book.checkedAt < past.rankedAt) reject('stale_book_observation', '更新日期不得早于首次上榜日期。', 409);
  return {...row, regular: 1, first_at: row?.first_at ?? past.rankedAt};
}

// A retained archive selection has an admission date but no foreign key to a live batch.
function saveBook(db, book, previous, batch, now, confirming = false) {
  const admitted = ordinary(book) || book.kind === 'preview';
  const added = admitted && !previous?.first_batch && previous?.first_at == null;
  let regular = Boolean(previous?.regular);
  if (ordinary(book)) {
    checkSelection(book);
    if (book.readersStale && !regular && !previous?.has_pair) {
      reject('stale_reader_count', '首次入选请补查当前在读，不能只沿用旧值。');
    }
    if (book.readers >= 10_000 && !book.readersStale) regular = true;
    if (!regular && !confirming && !(candidateReady(book) && previous?.has_pair)) {
      reject('reader_threshold', '首次收录不足一万在读的潜力书请先登记为参考，再核实对标关系。');
    }
  }
  const firstBatch = added ? batch : previous?.first_batch ?? null;
  const firstAt = added ? now : previous?.first_at ?? null;
  db.prepare(`
    INSERT INTO fanqie_books(book_id,data,first_batch,first_at,regular,updated_at)
    VALUES (?,?,?,?,?,?) ON CONFLICT(book_id) DO UPDATE SET data=excluded.data,
      first_batch=excluded.first_batch,first_at=excluded.first_at,regular=excluded.regular,updated_at=excluded.updated_at
  `).run(book.bookId, JSON.stringify(book), firstBatch, firstAt, Number(regular), now);
  // The audit log retains each comparison. An obsolete tier or rights check cannot keep a live link.
  if (!candidateReady(book)) db.prepare('DELETE FROM fanqie_pairs WHERE candidate_id=?').run(book.bookId);
  if (!originalReady(book)) db.prepare('DELETE FROM fanqie_pairs WHERE original_id=?').run(book.bookId);
  return added;
}

// A metric receipt is not a book admission. Never call saveBook, alter a pair, replace a shelf record,
// or assign a first batch here. The log is the only overlay for books with no live registration.
function saveMetrics(ctx, db, args, batch) {
  const observed = metricObservation(args.book);
  const {bookId} = observed;
  if (observed.checkedAt > ctx.now) reject('future_book_observation', '来源观察时间不能晚于本次提交时间。');
  const row = db.prepare('SELECT data FROM fanqie_books WHERE book_id=?').get(bookId);
  const previous = row ? JSON.parse(row.data) : currentShelf(ctx,bookId);
  if (!previous || (ctx.fanqieVisible && ctx.fanqieVisible(previous) !== true)) {
    reject('book_not_found', '指标补录只接受当前账号可查看的已登记书号。',404);
  }
  const update = reconcileMetrics(args.book,observed,previous);
  const receipt = {metricsOnly:true,archiveMetrics:!row,added:false,batch,applied:!!update.book};
  if (update.conflict) return {subject:bookId,result:{...receipt,bookId,conflict:update.conflict}};
  if (update.book) {
    requireRunning(db,batch,ctx.now);
    if (row) {
      if (ordinary(previous) && (previous.words == null || previous.readers == null || !isCatalogTopic(previous.topic))) {
        update.book.metricsNeedReview = true;
      }
      db.prepare('UPDATE fanqie_books SET data=?,updated_at=? WHERE book_id=?')
        .run(JSON.stringify(update.book),ctx.now,bookId);
    }
  } else if (update.unchanged) receipt.unchanged = true;
  else receipt.stale = true;
  const book = row ? findBook(db,bookId) : archiveReceipt(update.book ?? previous);
  return {subject:bookId,result:{...receipt,book}};
}

/**
 * Publish one book. A repeated observation leaves its row untouched. Conflicts are recorded for manager review
 * and return 409 without changing the book, its batch or any reservation. Older observations remain historical.
 * @param {object} ctx Signed-in publisher and state.
 * @param {{batch:string,book:object,requestId:string}} args Book facts, batch number and stable retry key.
 * @returns {{book:object,added:boolean,batch:string,applied:boolean}} Added marks first admission, applied a current update.
 */
export function publishBook(ctx, args) {
  const op = isMetricRequest(args?.book) ? 'metrics' : 'book';
  const receipt = mutate(ctx, op, args, ['batch', 'book'], db => {
    const batch = publicationLabel(args.batch);
    if (op === 'metrics') return saveMetrics(ctx,db,args,batch);
    const observed = bookObservation(args.book, true);
    if (observed.checkedAt > ctx.now || observed.sources.some(source => source.checkedAt > ctx.now)) {
      reject('future_book_observation', '来源观察时间不能晚于本次提交时间。');
    }
    const {bookId} = observed;
    const row = db.prepare(bookColumns + ' WHERE book_id=?').get(bookId);
    // First publication must not detach an existing review from its book, even when the new
    // record is a reference and does not otherwise pass through ordinary admission.
    const pending = !row && ctx.fanqiePendingBook?.(bookId);
    if ((!row && ctx.fanqieBaseline?.identityConflict?.(observed)) ||
        (pending && (pending.title!==observed.title || (pending.author && observed.author && pending.author!==observed.author)))) {
      reject('catalog_identity_conflict', '书名或作者与原书单不一致，请核对书号。', 409);
    }
    const previous = row && JSON.parse(row.data);
    // Shelf observations cannot stand in for a live rights check. A later counter alone
    // cannot suppress an independent update to copyright, topic or active listing data.
    const shelf = !row && currentShelf(ctx,bookId);
    if (shelf?.metricCheckedAt != null) {
      if (shelf.title !== observed.title || (shelf.author && observed.author && shelf.author !== observed.author)) {
        reject('catalog_identity_conflict', '书名或作者与原书单不一致，请核对书号。',409);
      }
      if (observed.checkedAt < shelf.checkedAt) {
        reject('stale_book_observation', '书目核对时间不能早于原存档书目。',409);
      }
    }
    const update = reconcileBook(args.book, observed, previous, shelf?.metricCheckedAt ? shelf : undefined);
    if (!row && update.conflict) reject(update.conflict.code, '同一观察时间有相互矛盾的指标，未改原记录。',409);
    if (update.conflict) return {subject: bookId, result: {bookId, conflict: update.conflict}};
    const applied = !update.archive && !update.unchanged;
    let added = false;
    if (applied) {
      requireRunning(db, batch, ctx.now);
      added = saveBook(db, update.book, priorAdmission(ctx, update.book, row), batch, ctx.now);
    }
    const result = {book: findBook(db, bookId), added, batch, applied};
    // Equal readings from a distinct source still belong in the observation history.
    if (update.unchanged && db.prepare(`SELECT 1 FROM fanqie_catalog_log WHERE op='book' AND subject=?
      AND json_extract(input,'$.book.source')=? AND json_extract(input,'$.book.checkedAt')=?
      AND json_extract(result,'$.conflict') IS NULL LIMIT 1`).get(bookId, args.book.source, observed.checkedAt)) {
      result.unchanged = true;
    }
    return {subject: bookId, result};
  });
  // Keep the rejected observation in the audit history, even if the same request is retried.
  if (receipt.conflict) {
    const message = receipt.conflict.code === 'catalog_identity_conflict'
      ? '同一书号的书名或作者不一致，未改原记录，请管理员核对来源。'
      : '同一观察时间有相互矛盾的书目数据，未改原记录，请管理员核对来源。';
    reject(receipt.conflict.code, message, 409);
  }
  return receipt;
}

function archivedHit(ctx, book) {
  if (book.novelHit != null) return hitEvidence(book.novelHit);
  const editions = book.editions;
  if (!Array.isArray(editions?.items) || (editions.bookId != null && editions.bookId !== book.bookId)) return;
  return editions.items.some(item => item?.bookId === book.bookId && item.dramaHit != null
    && ['novel.book_id', 'related_novel_book_id'].includes(item.relation)
    && (item.observedAt == null || (Number.isSafeInteger(item.observedAt) && item.observedAt > 0 && item.observedAt <= ctx.now))
    && (!ctx.fanqieVisible || ctx.fanqieVisible(item) === true)
    && platformId(item.dramaId) && evidenceNote(item.title, 200) && hitEvidence(item.dramaHit));
}

// Preserve a current, independently verified admission. A reference without that proof can
// anchor a comparison but cannot acquire an admission, edition ownership or a publication date.
function retainOriginal(ctx, id) {
  const past = projectMetrics(archivedBook(ctx,id),currentShelf(ctx,id));
  if (!past) return;
  if (!originalReady(past) || !archivedHit(ctx, past)) {
    reject('ineligible_book_pair', '请先登记参考原著，补齐书号、版权、精品等级、篇幅和爆款依据。');
  }
  const {bookId, title, author, words, readers, finished, topic, tier, verified, copyright, source, checkedAt,
    picked, adapting, listed, oldLive, url, novelHit} = past;
  const keep = past.archivedRanked === true && past.ranked === true && ordinary(past)
    && (past.eligible === true || past.editionPending === true)
    && Number.isSafeInteger(past.rankedAt) && past.rankedAt > 0 && past.rankedAt <= past.checkedAt;
  const raw = {bookId, title, author, words, readers, finished, topic, tier, verified, copyright, source, checkedAt,
    picked, adapting, listed, oldLive, url, novelHit, kind: keep ? past.kind : 'reference'};
  const {book} = reconcileBook(raw, bookObservation(raw));
  retainMetricDates(book,past);
  if (keep) {
    saveBook(ctx.state, {...book, archived:true}, {regular:1,first_at:past.rankedAt}, null, ctx.now);
  } else saveBook(ctx.state, book, undefined, null, ctx.now);
}

function pairBook(ctx, id, allowArchive = false) {
  const lookup = ctx.state.prepare(bookColumns + ' WHERE book_id=?');
  let row = lookup.get(id);
  if (!row && allowArchive) {
    retainOriginal(ctx, id);
    row = lookup.get(id);
  }
  if (!row) reject('missing_pair_book', '请先按书号分别登记候选和对标原著。', 404);
  return row;
}

/**
 * Confirm or remove only the named comparison. A qualified reference can enter its first batch atomically with proof.
 * @param {object} ctx Signed-in publisher and state.
 * @param {object} args Exact candidate and original, status, request key, evidence on confirmation or reason otherwise.
 *   Supply a running batch to admit a reference. Existing candidates need no batch.
 * @returns {object} Identifiers, comparison status and whether this first admitted a book.
 */
export function publishPair(ctx, args) {
  const keys = ['candidateId', 'originalId', 'status', 'evidence', 'reason', 'batch'];
  return mutate(ctx, 'pair', args, keys, db => {
    const candidateId = platformId(args.candidateId);
    const originalId = platformId(args.originalId);
    const {status} = args;
    if (candidateId === originalId || !['confirmed', 'insufficient', 'unavailable', 'rejected'].includes(status)) {
      reject('invalid_book_pair', '配对必须使用两个不同的书号并注明核验结果。');
    }
    const batch = args.batch === undefined ? null : publicationLabel(args.batch);
    const row = pairBook(ctx, candidateId);
    const candidate = JSON.parse(row.data);
    const original = JSON.parse(pairBook(ctx, originalId, status === 'confirmed').data);
    let added = false;
    if (status === 'confirmed') {
      if (args.reason != null) reject('invalid_book_pair', '配对通过时请仅提交核验依据。');
      const evidence = comparison(args.evidence);
      if (!originalReady(original) || candidate.tier !== '潜力'
        || (!ordinary(candidate) && candidate.kind !== 'reference')) {
        reject('ineligible_book_pair', '须核实精品原著版权、篇幅和潜力候选资格，前瞻与排除书不能作候选。');
      }
      if (candidate.kind === 'reference') {
        if (!batch) reject('missing_pair_batch', '首次收录候选请指定选材批次。');
        requireRunning(db, batch, ctx.now);
        candidate.kind = candidate.words <= 70_000 ? 'short' : 'main';
        added = saveBook(db, candidate, priorAdmission(ctx, candidate, row), batch, ctx.now, true);
      }
      db.prepare(`INSERT INTO fanqie_pairs(candidate_id,original_id,evidence,checked_at) VALUES (?,?,?,?)
        ON CONFLICT(candidate_id,original_id) DO UPDATE SET evidence=excluded.evidence,checked_at=excluded.checked_at`)
        .run(candidateId, originalId, JSON.stringify(evidence), ctx.now);
    } else {
      if (args.evidence != null) reject('invalid_book_pair', '未确认的配对只记录原因。');
      label(args.reason, 500);
      db.prepare('DELETE FROM fanqie_pairs WHERE candidate_id=? AND original_id=?').run(candidateId, originalId);
    }
    return {subject: candidateId, result: {candidateId, originalId, status, added}};
  });
}

function pairInfo(row) {
  return {
    candidateId: row.candidate_id, originalId: row.original_id, checkedAt: row.checked_at,
    evidence: JSON.parse(row.evidence),
  };
}

/**
 * Resolve current originals for a candidate. Chapter evidence never implies a drama-to-book relationship.
 * @param {import('node:sqlite').DatabaseSync} db Console state.
 * @param {string} bookId Candidate identifier.
 * @returns {object[]} Confirmed pairs with original book metadata.
 */
export function confirmedPairs(db, bookId) {
  const rows = db.prepare('SELECT * FROM fanqie_pairs WHERE candidate_id=? ORDER BY original_id')
    .all(platformId(bookId));
  return rows.map(row => ({...pairInfo(row), original: findBook(db, row.original_id)}));
}

/**
 * Read a set of books with both comparison directions. Related books remain visible outside the selected set.
 * @param {import('node:sqlite').DatabaseSync} db Console state.
 * @param {string[]} [bookIds] Exact book numbers, all books if omitted, no books when empty.
 * @returns {object[]} Book projections, without batch filtering, ordering or pagination.
 */
export function catalogBooks(db, bookIds) {
  if (bookIds !== undefined && !Array.isArray(bookIds)) reject('invalid_book_ids', '书号须按数组传入。');
  const ids = bookIds === undefined ? null : new Set(bookIds.map(platformId));
  if (ids?.size === 0) return [];
  const requested = ids && JSON.stringify([...ids]);
  const pairs = db.prepare(`
    SELECT * FROM fanqie_pairs
    WHERE ? IS NULL OR candidate_id IN (SELECT value FROM json_each(?))
      OR original_id IN (SELECT value FROM json_each(?))
    ORDER BY candidate_id,original_id
  `).all(requested, requested, requested);
  const related = ids && new Set(ids);
  for (const pair of pairs) {
    related?.add(pair.original_id);
    related?.add(pair.candidate_id);
  }
  const rows = related
    ? db.prepare(bookColumns + ' WHERE book_id IN (SELECT value FROM json_each(?))').all(JSON.stringify([...related]))
    : db.prepare(bookColumns).all();
  const books = new Map(rows.map(row => [row.book_id, project(row)]));
  const output = new Map();
  for (const row of rows) {
    if (ids && !ids.has(row.book_id)) continue;
    const book = {...books.get(row.book_id), pairs: [], candidates: []};
    // Local admission facts must not disclose an otherwise invisible comparison in JSON responses.
    Object.defineProperty(book, 'regularAdmission', {value: Boolean(row.regular)});
    output.set(row.book_id, book);
  }
  for (const row of pairs) {
    const info = pairInfo(row);
    output.get(info.candidateId)?.pairs.push({...info, original: books.get(info.originalId)});
    output.get(info.originalId)?.candidates.push({...info, candidate: books.get(info.candidateId)});
  }
  return [...output.values()];
}

/**
 * Restrict whole books and both directions of their comparisons before searching, counting or paginating.
 * @param {object[]} books Projections from catalogBooks, including immediate related books.
 * @param {(book:object)=>boolean} [visible] Synchronous policy. Omit for unrestricted console reads.
 * @returns {object[]} Books with only permitted references and recalculated comparison eligibility.
 */
export function visibleCatalogBooks(books, visible) {
  if (visible === undefined) return books;
  const allowed = book => visible(book) === true;
  return books.filter(allowed).map(book => {
    const pairs = book.pairs.filter(pair => allowed(pair.original));
    const candidates = book.candidates.filter(pair => allowed(pair.candidate));
    const hasPair = pairs.length > 0;
    return {...book, pairs, candidates, hasPair, eligible: book.eligible && (book.regularAdmission || hasPair)};
  });
}

/**
 * Read accepted counter observations without exposing raw requests or admin-only conflict notes.
 * @param {object} ctx Authenticated reader.
 * @param {string} bookId Exact book number.
 * @returns {object[]} Newest first, with source time distinct from registration time.
 */
export function metricHistory(ctx,bookId) {
  viewer(ctx);
  const id = platformId(bookId);
  const current = findBook(ctx.state,id) ?? currentShelf(ctx,id);
  if (!current || (ctx.fanqieVisible && ctx.fanqieVisible(current) !== true)) return [];
  const rows = ctx.state.prepare(`SELECT at,input,json_extract(result,'$.book') AS facts FROM fanqie_catalog_log
    WHERE op='metrics' AND subject=? AND at<=? AND json_extract(result,'$.applied')=1 ORDER BY seq DESC`).iterate(id,ctx.now);
  const history = [];
  for (const {at,input,facts} of rows) {
    const snapshot = JSON.parse(facts);
    if (snapshot.title !== current.title || snapshot.author !== current.author ||
      (ctx.fanqieVisible && ctx.fanqieVisible(snapshot) !== true)) continue;
    const {batch,book} = JSON.parse(input);
    history.push(publicMetric(at,batch,snapshot,book,manages(ctx.scope)));
  }
  return history;
}

function publicMetric(at,batch,saved,raw,manager,conflict=false) {
  const {source,...facts} = metricObservation(raw);
  // A mixed receipt may contain an older count beside a newly accepted reading.
  // Only advertise accepted observations as evidence. The private log retains the whole request.
  if (!conflict) for (const key of ['readers','words']) {
    if (saved.fieldDates?.[key] !== facts.checkedAt) delete facts[key];
  }
  return {at,...manager && {batch},book:{title:saved.title,kind:saved.kind,...facts,...manager && {source}}};
}

function details(ctx, bookId) {
  const manager = manages(ctx.scope);
  const history = [];
  const conflicts = [];
  const current = findBook(ctx.state,bookId);
  const rows = ctx.state.prepare(`SELECT at,op,input,json_extract(result,'$.conflict') conflict,
    json_extract(result,'$.book') snapshot FROM fanqie_catalog_log WHERE subject=?
      AND (op='book' OR (op='metrics' AND ?=1 AND (json_extract(result,'$.applied')=1 OR json_extract(result,'$.conflict') IS NOT NULL)))
      AND json_extract(result,'$.unchanged') IS NOT 1
    ORDER BY seq DESC`).iterate(bookId,Number(!!current));
  for (const {at,op,input,conflict,snapshot} of rows) {
    if (conflict && !manager) continue;
    const {batch, book: raw} = JSON.parse(input);
    let book;
    if (op === 'metrics') {
      const saved = snapshot ? JSON.parse(snapshot) : current;
      if (saved.title !== current.title || saved.author !== current.author ||
        (ctx.fanqieVisible && ctx.fanqieVisible(saved) !== true)) continue;
      const record = publicMetric(at,batch,saved,raw,manager,!!conflict);
      if (conflict) conflicts.push({...record,...JSON.parse(conflict)});
      else history.push(record);
      continue;
    } else if (raw.topic != null && !isCatalogTopic(raw.topic)) {
      // An old subject is a source quotation only. Never feed it to the current admission rule.
      book = {...bookObservation({...raw,topic:null},true),topic:evidenceNote(raw.topic,80)};
    } else book = bookObservation(raw, true);
    if (ctx.fanqieVisible !== undefined && ctx.fanqieVisible(book) !== true) continue;
    if (conflict) conflicts.push({at, batch, book, ...JSON.parse(conflict)});
    else history.push({at, batch, book});
  }
  return manager ? {history, conflicts} : {history};
}

/**
 * Read registration records, defaulting to the latest batch. The dated ranking calls this with
 * scope all for its historical catalog. Missing listing counts stay unknown, including older records.
 * @param {object} ctx Signed-in console viewer and state.
 * @param {object} [args] Batch, scope, filters and page. An exact bookId also returns its source history.
 * @param {Function} [oldLive] Optional public selection check to run before counting raw registrations.
 * @returns {object} Matched books, counts before pagination, current range and all batches newest first.
 */
export function catalogList(ctx, args = {}, oldLive) {
  viewer(ctx);
  const {ids, scope, batch: requested, offset, limit} = listOptions(args);
  const db = ctx.state;
  const visible = ctx.fanqieVisible;
  const live = catalogBooks(db, !ctx.config?.fanqieHistory && !visible && ids ? [...ids] : undefined);
  const scoped = visible === undefined ? live : visibleCatalogBooks(live, visible);
  const archive = archivedSelections(ctx, live, {requested, bookId: args.bookId});
  const allBatches = [...batches(db, visible ? scoped : null), ...archive.batches];
  const backfills = !requested && !ids && scope === 'current' ? metricOnlyBatches(db,ctx.now) : null;
  const batch = requested ?? (backfills ? allBatches.find(item=>!backfills.has(item.batch))?.batch ?? null : null);
  const books = (archive.selected ? archive.books : [...scoped, ...archive.books]).filter(book => {
    if (ids) return ids.has(book.bookId);
    if (!requested && (scope === 'excluded' || scope === 'reference')) return book.kind === scope;
    return (ordinary(book) || book.kind === 'preview') && (archive.selected || batch === null || book.firstBatch === batch);
  });
  const matches = filterCatalogBooks(books, args, oldLive);
  const items = matches.slice(offset, offset + limit);
  if (args.bookId && items.length) {
    const current = details(ctx, args.bookId);
    Object.assign(items[0], current, {history: [...current.history, ...archive.history]});
  }
  return {
    items, total: matches.length, batches: allBatches, batch, offset, limit,
    hasReferences: scoped.some(book => book.kind === 'reference') || archive.books.some(book => book.kind === 'reference'),
    zeroListed: matches.filter(book => book.listed === 0).length,
    unknownListed: matches.filter(book => book.listed == null).length,
  };
}
