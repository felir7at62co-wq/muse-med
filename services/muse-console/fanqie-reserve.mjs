/** Book-keyed selections and read-only reserve facts. Saving references never claims, assigns or submits work. */
import {createHash} from 'node:crypto';
import {mayPick} from './reserve.mjs';
import {recordChange, transaction} from './state.mjs';
import {editionPending, incomplete} from './fanqie-board.mjs';
import {catalogBooks, filterCatalogBooks, visibleCatalogBooks} from './fanqie-catalog.mjs';
import {platformId, reject} from './fanqie-catalog-rules.mjs';
import {currentEditions, currentOldLive, visibleEditions} from './fanqie-editions.mjs';
import {chapterBounds, coverage, reserveFields, scopeChanged} from './fanqie-reserve-rules.mjs';

/**
 * Install the book-keyed task and idempotency tables beside the original reserve.
 * @param {import('node:sqlite').DatabaseSync} db Console state with catalog and legacy picks.
 * @returns {void} Existing records, including title-only picks, remain untouched.
 */
export function fanqieReserveSchema(db) {
  db.exec('CREATE TABLE IF NOT EXISTS fanqie_reserves(' +
    'book_id TEXT PRIMARY KEY NOT NULL REFERENCES fanqie_books(book_id), revision INTEGER NOT NULL CHECK(revision>0),' +
    'data TEXT NOT NULL CHECK(json_valid(data)))');
  db.exec("CREATE UNIQUE INDEX IF NOT EXISTS fanqie_reserved_script ON fanqie_reserves(json_extract(data,'$.scriptId'))");
  db.exec('CREATE TABLE IF NOT EXISTS fanqie_reserve_requests(' +
    'actor TEXT NOT NULL, request_hash TEXT NOT NULL, digest TEXT NOT NULL,' +
    'book_id TEXT NOT NULL REFERENCES fanqie_reserves(book_id), revision INTEGER NOT NULL, PRIMARY KEY(actor,request_hash))');
}

function forbidden() {
  reject('reserve_forbidden', '当前账号或连接没有这项储备权限。', 403);
}

function viewer(ctx) {
  const id = ctx.me?.id;
  if (typeof id !== 'string' || !id || !['owner', 'admin', 'lead', 'member'].includes(ctx.scope?.role) ||
    (ctx.scope.id !== undefined && ctx.scope.id !== id) || ctx.readsScripts === false ||
    ctx.me.disabled || ctx.names?.isDisabled?.(id) || (ctx.viewer && (ctx.viewer.state !== 'signed-in' ||
      ctx.viewer.account?.id !== id || ctx.viewer.account.disabled))) forbidden();
  return id;
}

const digest = value => createHash('sha256').update(value).digest('hex');
const connectionOf = ctx => ctx.connection == null ? null : digest(ctx.connection);
const canSee = (ctx, id) => id === ctx.me.id || ctx.scope.all === true || ctx.scope.sees?.has(id) === true;
const holds = (ctx, task) => task.assignedTo === ctx.me.id && task.connectionHash === connectionOf(ctx);
const editable = book => {
  if (book?.eligible !== true) reject('book_not_eligible', '当前书目尚不可改编，请先核实选材和来源。', 409);
};

const unobserved = ed => ed.revision === 0 && ed.status === 'unknown' && ed.total === null &&
  ed.checkedAt === null && ed.items?.length === 0;

// Removing a previously known count cannot turn a tracked book into a pre-board assignment.
function previouslyCounted(db, bookId) {
  return db.prepare("SELECT 1 FROM fanqie_catalog_log WHERE subject=? AND op='book' AND json_extract(result,'$.applied')=1 " +
    "AND json_extract(result,'$.book.kind') IN ('main','short') AND json_extract(result,'$.book.picked') IS NOT NULL " +
    "AND json_extract(result,'$.book.adapting') IS NOT NULL AND json_extract(result,'$.book.listed') IS NOT NULL LIMIT 1")
    .get(bookId);
}

/**
 * Apply the current production check to an already visible catalog book. Admission, the best
 * historical rank and a saved assignment never certify the current state of its adaptations.
 * @param {object} ctx Signed-in console request with its archive and exam filters.
 * @param {object} book Current catalog record, with viewer-specific admission and pair eligibility.
 * @param {object} [editions] Full, currently visible snapshot for this book, never a historical best day.
 * @returns {object} Book with a restricted production flag and the current reason for a hold.
 */
export function productionBook(ctx, book, editions) {
  if (!book || !['main', 'short'].includes(book.kind)) return book;
  // Standalone pre-board installations can have a catalog-only assignment. An exam-filtered
  // observation can also look empty, so check the original observation before applying this exception.
  const archive = ctx.fanqieArchive ?? ctx.config?.fanqieArchive;
  const legacy = !archive && !ctx.config?.fanqieHistory && !ctx.fanqieBaseline &&
    !ctx.fanqieArchivedBook && !book.archived && !book.ranked && book.eligible === true &&
    book.verified === true && book.copyright === '番茄小说' && book.finished === true &&
    [book.picked, book.adapting, book.listed].some(n => n == null);
  const stored = !editions || legacy ? currentEditions(ctx, book.bookId) : null;
  if (legacy && unobserved(stored) && (!editions || unobserved(editions))
    && !previouslyCounted(ctx.state, book.bookId)) return book;
  const current = editions ?? visibleEditions(ctx, stored);
  let reason = book.eligible !== true ? book.reviewReason ?? 'pair_needed'
    : current.bookId !== book.bookId || !Array.isArray(current.items) ? 'incomplete_coverage'
    : incomplete(book, current);
  // A retained archive copy is usable for history after detachment. It cannot vouch for its
  // own authority, or cancel a later review hold with the same saved edition list.
  if (!reason && book.archived && (!archive ||
    (archive.daily?.holds?.[book.bookId] && (current.origin === 'archive' || !current.revision)))) reason = 'archive_review';
  return {...book, eligible: reason === null, editionPending: editionPending(reason), reviewReason: reason};
}

function pending(pickedBy, pickedAt) {
  return {
    pickedBy, pickedAt, updatedAt:pickedAt, status:'pending', references:[],
    assignedTo:null, claimId:null, connectionHash:null, scope:null, scopeDefaulted:false, scriptId:null, version:null,
    episodes:[], actualWrittenThrough:0, correctedThrough:null, blocker:null, reportedReading:null,
    chapterFrom:null, chapterTo:null, sourceVersion:null, totalChapters:null, adaptedChapters:[], chapterBounds:[],
  };
}

// Legacy titles are ambiguous. Only the exact platform, work identifier and matching key
// can establish the first selection, and only once the catalog has verified the book.
const legacySelect = "SELECT substr(work_id,8) book_id,picked_by,picked_at,NULL revision,NULL data FROM reserve_picks " +
  "WHERE platform='fanqie' AND key=work_id AND substr(work_id,1,7)='fanqie:'";

function reserveRows(db, ids) {
  const rows = new Map();
  if (ids?.length === 0) return rows;
  const oldFilter = ids ? " AND key IN (SELECT 'fanqie:'||value FROM json_each(?1))" : '';
  const newFilter = ids ? ' WHERE book_id IN (SELECT value FROM json_each(?1))' : '';
  const statement = db.prepare(legacySelect + oldFilter +
    ' UNION ALL SELECT book_id,NULL,NULL,revision,data FROM fanqie_reserves' + newFilter);
  const matches = ids ? statement.all({'?1':JSON.stringify(ids)}) : statement.all();
  for (const row of matches) {
    if (/^[0-9]{1,64}$/.test(row.book_id) && (row.data || !rows.has(row.book_id))) rows.set(row.book_id, row);
  }
  return rows;
}

function visibleTasks(db, rows, books) {
  const tasks = new Map();
  const history = new Map();
  for (const book of books) {
    const row = rows.get(book.bookId);
    if (row?.data) {
      const task = {bookId:row.book_id, revision:row.revision, ...JSON.parse(row.data)};
      tasks.set(task.bookId, task);
      if (task.chapterBounds === undefined) history.set(task.bookId, []);
    } else if (row && book.eligible) {
      tasks.set(book.bookId, {bookId:row.book_id, revision:1, ...pending(row.picked_by, row.picked_at)});
    }
  }
  if (!history.size) return tasks;
  // Only older visible tasks need the audit. Recover the whole page together, without rewriting
  // any task until its next authorised mutation.
  const prior = db.prepare("SELECT subject,after FROM changes WHERE kind='fanqie_reserve' AND after IS NOT NULL " +
    "AND subject IN (SELECT value FROM json_each(?))");
  for (const row of prior.iterate(JSON.stringify([...history.keys()]))) {
    history.get(row.subject).push(JSON.parse(row.after));
  }
  for (const [id, entries] of history) {
    const task = tasks.get(id);
    task.chapterBounds = [...chapterBounds(task, entries)];
  }
  return tasks;
}

function load(ctx, bookId) {
  const db = ctx.state;
  const rows = reserveRows(db, [bookId]);
  const [book] = visibleCatalogBooks(catalogBooks(db, [bookId]), ctx.fanqieVisible);
  const task = book ? visibleTasks(db, rows, [book]).get(bookId) ?? null : null;
  // Keep old exact-id picks visible during a hold. Only the returned production facts change.
  return {book:productionBook(ctx, book), task, stored:!!rows.get(bookId)?.data};
}

function expose(ctx, task, book) {
  if (!task) return null;
  const {pickedBy, assignedTo, claimId, connectionHash, chapterBounds:bounds, ...facts} = task;
  const knownSourceVersion = task.sourceVersion ?? task.reportedReading?.sourceVersion ?? null;
  const result = {
    ...facts, book, ...coverage(task), scopeNeedsConfirmation:scopeChanged(task, book),
    knownSourceVersion, knownChapterTo:chapterBounds(task).get(knownSourceVersion) ?? null,
    writtenThrough:task.correctedThrough ?? task.actualWrittenThrough,
    pickedBy:canSee(ctx, pickedBy) ? pickedBy : null, assignedTo:canSee(ctx, assignedTo) ? assignedTo : null,
    claimed:assignedTo !== null, mine:assignedTo === ctx.me.id, claimId:holds(ctx, task) ? claimId : null,
  };
  // Staging, preflight and review share these edition facts. Keep unrelated edition names out of replies.
  return Object.defineProperty(result, 'chapterBounds', {value:bounds});
}

/**
 * Attach reserve badges to a prefiltered catalog page and its related books in a batch.
 * @param {object} ctx Fresh console viewer.
 * @param {object[]} books Catalog records whose nested relationships have already been filtered for this viewer.
 * @returns {Map<string,object>} Reserved books only, in input order, with account visibility applied.
 */
export function reserveTasksFor(ctx, books) {
  viewer(ctx);
  const visible = books.filter(book => ctx.fanqieVisible === undefined || ctx.fanqieVisible(book) === true);
  const rows = reserveRows(ctx.state, visible.map(book => platformId(book.bookId)));
  const loaded = visibleTasks(ctx.state, rows, visible);
  const tasks = new Map();
  for (const book of visible) {
    const task = loaded.get(book.bookId);
    if (task) tasks.set(book.bookId, expose(ctx, task, book.ranked == null ? productionBook(ctx, book) : book));
  }
  return tasks;
}

/**
 * Look up a single reserve by the chosen novel's exact book number.
 * @param {object} ctx Fresh signed-in console context.
 * @param {{bookId:string}} args Decimal book number.
 * @returns {object|null} Current task including read-only catalog metadata, or null if not reserved.
 */
export function getReserve(ctx, args) {
  viewer(ctx);
  reserveFields(args, ['bookId']);
  const {book, task} = load(ctx, platformId(args.bookId));
  return expose(ctx, task, book);
}

/**
 * List saved books, retaining every completed task. Counts precede the optional status filter.
 * @param {object} ctx Fresh signed-in console context.
 * @param {object} [args] Catalog filters, bookId, status, mine and page bounds. Defaults to the first 100.
 * @returns {object} Matching tasks, total, four counts and applied page bounds.
 */
export function listReserves(ctx, args = {}) {
  const actor = viewer(ctx);
  reserveFields(args, ['status', 'mine', 'bookId', 'q', 'kind', 'topic', 'tier', 'readers', 'length', 'picked',
    'progress', 'seasonGap', 'hasPair', 'sort', 'offset', 'limit']);
  const {status, mine = false, offset = 0, limit = 100} = args;
  const counts = {pending:0, writing:0, continuation:0, completed:0};
  if ((status !== undefined && (typeof status !== 'string' || !Object.hasOwn(counts, status))) || typeof mine !== 'boolean' ||
      !Number.isSafeInteger(offset) || offset < 0 || !Number.isSafeInteger(limit) || limit < 1 || limit > 500) {
    reject('invalid_reserve_filter', '请核对改编状态、领取或分页条件。');
  }
  const wanted = args.bookId === undefined ? null : platformId(args.bookId);
  const db = ctx.state;
  const rows = reserveRows(db, wanted === null ? null : [wanted]);
  const ids = [...rows.keys()];
  const books = filterCatalogBooks(visibleCatalogBooks(catalogBooks(db, ids), ctx.fanqieVisible), args,
    book => currentOldLive(ctx, book));
  const tasks = visibleTasks(db, rows, books);
  const items = [];
  let total = 0;
  for (const book of books) {
    const task = tasks.get(book.bookId);
    if (!task || (mine && task.assignedTo !== actor)) continue;
    counts[task.status]++;
    if (status && task.status !== status) continue;
    if (total >= offset && items.length < limit) items.push(expose(ctx, task, productionBook(ctx, book)));
    total++;
  }
  return {items, total, counts, offset, limit};
}

function conflict(task, code = 'reserve_changed') {
  const current = {
    bookId:task.bookId, revision:task.revision, status:task.status, episodes:task.episodes,
    writtenThrough:task.correctedThrough ?? task.actualWrittenThrough, ...coverage(task),
  };
  const issue = code === 'already_claimed' ? '该书已被领取。' : '储备进度已有更新。';
  throw Object.assign(Error(issue + '当前第' + current.writtenThrough + '集，请先查看最新进度。'), {code, status:409, current});
}

function audit(task) {
  if (!task) return null;
  const {revision, status, assignedTo, scope, scriptId, version, actualWrittenThrough, correctedThrough, blocker} = task;
  return {revision, status, assignedTo, scope, scriptId, version, actualWrittenThrough, correctedThrough,
    writtenThrough:correctedThrough ?? actualWrittenThrough, scopeDefaulted:task.scopeDefaulted, blocker};
}

function save(ctx, action, state, changes, details) {
  const {task, book, stored} = state;
  const next = {...task, ...changes, updatedAt:ctx.now};
  next.chapterBounds = [...chapterBounds(next)];
  const {bookId, revision, ...data} = next;
  const db = ctx.state;
  // Supplementing a reference cannot invalidate a writer's staged batch or its pending review.
  const number = revision ?? 1;
  if (stored) {
    const result = db.prepare('UPDATE fanqie_reserves SET revision=?,data=? WHERE book_id=? AND revision=?')
      .run(number, JSON.stringify(data), bookId, revision);
    if (!result.changes) conflict(load(ctx, bookId).task);
  } else {
    db.prepare('INSERT INTO fanqie_reserves(book_id,revision,data) VALUES(?,?,?)').run(bookId, number, JSON.stringify(data));
  }
  next.revision = number;
  recordChange(db, {actor:ctx.me.id, at:ctx.now, kind:'fanqie_reserve', subject:bookId,
    before:audit(task), after:{action, ...audit(next), ...details}});
  return expose(ctx, next, book);
}

// Only request digests persist here. Re-reading a receipt reprojects current facts with current
// visibility. In particular a replay cannot recover a released claim or the previous user's grant.
function canonical(value, depth = 0) {
  if (depth > 3) reject('invalid_reserve_input', '请核对储备参数的层级。');
  if (value && typeof value === 'object') {
    if (Array.isArray(value)) reject('invalid_reserve_input', '请核对储备参数的类型。');
    return Object.fromEntries(Object.keys(value).sort().map(key => [key, canonical(value[key], depth + 1)]));
  }
  return value;
}

function requestHash(requestId) {
  if (typeof requestId !== 'string' || !requestId || requestId.length > 128 ||
      requestId.trim() !== requestId || /[\p{Cc}]/u.test(requestId)) {
    reject('invalid_request_id', '请使用 1 至 128 字符的请求编号。');
  }
  return digest(requestId);
}

function mutate(ctx, args, change) {
  const actor = viewer(ctx);
  if (!mayPick(ctx.scope)) forbidden();
  reserveFields(args, ['bookId', 'requestId', 'originalId', 'dramaId']);
  const bookId = platformId(args.bookId);
  const hash = args.requestId === undefined ? null : requestHash(args.requestId);
  const signature = hash && digest(JSON.stringify(['add', canonical(args), connectionOf(ctx)]));
  const db = ctx.state;
  return transaction(db, () => {
    const state = load(ctx, bookId);
    const {task, book} = state;
    if (!book) reject('book_not_found', '未找到该书，请先核对书号。', 404);
    if (hash) {
      const receipt = db.prepare('SELECT digest FROM fanqie_reserve_requests WHERE actor=? AND request_hash=?').get(actor, hash);
      if (receipt) {
        if (receipt.digest !== signature) reject('reserve_request_conflict', '请求编号已用，请先核对原操作。', 409);
        return expose(ctx, task, book);
      }
    }
    const result = change(state);
    if (hash) db.prepare('INSERT INTO fanqie_reserve_requests(actor,request_hash,digest,book_id,revision) VALUES(?,?,?,?,?)')
      .run(actor, hash, signature, bookId, result.revision);
    return result;
  });
}

function reference(ctx, book, args) {
  if (args.originalId === undefined && args.dramaId === undefined) return null;
  const originalId = platformId(args.originalId);
  const pair = book.pairs.find(item => item.originalId === originalId);
  if (!pair) reject('unverified_pair', '请先核实候选与对标原著的关联依据。', 409);
  const dramaId = args.dramaId === undefined ? null : platformId(args.dramaId);
  const edition = dramaId && visibleEditions(ctx, currentEditions(ctx, originalId)).items
    .find(item => item.bookId === originalId && item.dramaId === dramaId);
  if (dramaId && !edition) reject('unverified_edition', '参考剧尚未核实为该对标原著的剧版。', 409);
  return {originalId, dramaId, originalTitle:pair.original.title, dramaTitle:edition?.title ?? null,
    pairCheckedAt:pair.checkedAt, editionObservedAt:edition?.observedAt ?? null};
}

/**
 * Select once by book number, retaining the first selector and any earlier verified references.
 * @param {object} ctx Signed-in owner, administrator or lead.
 * @param {{bookId:string,originalId?:string,dramaId?:string,requestId?:string}} args Ordinary selection or
 *   one confirmed original with an optional verified drama. A request key additionally guards replay.
 * @returns {object} The current task. Adding a reference never changes its assignment, scope or delivery.
 */
export function addReserve(ctx, args) {
  return mutate(ctx, args, state => {
    const {book, task, stored} = state;
    editable(book);
    const selected = reference(ctx, book, args);
    const existing = task?.references ?? [];
    const extra = selected && !existing.some(item => item.originalId === selected.originalId &&
      (selected.dramaId === null || item.dramaId === selected.dramaId));
    if (stored && !extra) return expose(ctx, task, book);
    const references = extra
      ? [...existing.filter(item => item.originalId !== selected.originalId || item.dramaId !== null), selected] : existing;
    const initial = task ?? {bookId:args.bookId, ...pending(ctx.me.id, ctx.now)};
    return save(ctx, 'add', state, {...initial, references}, {
      pickedBy:initial.pickedBy, pickedAt:initial.pickedAt, reference:extra ? selected : null,
    });
  });
}
