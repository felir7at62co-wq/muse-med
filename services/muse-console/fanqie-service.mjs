/**
 * Operations on the console side of the unified MCP. The gateway binds each call to a
 * grant and checks its scopes. The console independently checks the current account, role
 * and the affected record. Browser routes only expose the smaller set of page actions.
 */
import {aliasIndex,bookAliases,normalizeBookQuery} from './fanqie-aliases.mjs';
import {selectionEvidence} from './fanqie-evidence.mjs';
import {manages} from './access.mjs';
import {readerContent} from './fanqie-reader.mjs';
import {publishLeads,suggestPair} from './fanqie-leads.mjs';
import {reviewPage} from './fanqie-review.mjs';
import {displayedSelection, historicalSelection, prepareRankedReserve} from './fanqie-archive-actions.mjs';
import {archiveExclusions} from './fanqie-board-archive.mjs';
import {archiveResolver, boardList} from './fanqie-board.mjs';
import {mayPick} from './reserve.mjs';
import {reviewedEditions} from './fanqie-production.mjs';
import {transaction} from './state.mjs';
import {catalogList, findBook, finishBatch, metricHistory, publishBook, publishPair} from './fanqie-catalog.mjs';
import {fields, label, platformId, reject} from './fanqie-catalog-rules.mjs';
import {currentEditions, refreshEditions, saveEditions, visibleEditions, visibleEditionReference} from './fanqie-editions.mjs';
import {fanqieSources, sourceHeldFor} from './fanqie-sources.mjs';
import {reserveFields} from './fanqie-reserve-rules.mjs';
import {addReserve, getReserve, listReserves, productionBook} from './fanqie-reserve.mjs';

function missing() {
  reject('book_not_found', '未找到当前账号可查看的原著。', 404);
}

function checkedBook(ctx, bookId) {
  const book = findBook(ctx.state, platformId(bookId));
  if (book && !ctx.fanqieVisible(book)) missing();
  return book;
}

// The station can return an older name for a hidden original or a linked drama without its book ID.
// Rebuild the same exclusions after the asynchronous read, even for a broad catalog query.
async function readSources(ctx, args) {
  if (args && !ctx.fanqieVisible({bookId:args.bookId,dramaId:args.dramaId,title:args.q})) missing();
  const recheckSources = async () => {
    const current = await ctx.recheckFanqie?.() ?? ctx;
    if (current.state !== ctx.state || current.me?.id !== ctx.me.id ||
        !fanqieToolsFor(current).includes('fanqie_sources')) reject('forbidden', '当前账号无此操作权限。', 403);
    return fanqieView(current);
  };
  return fanqieSources({...ctx, recheckSources}, args);
}

// Refresh crosses upstream reads. Rebuild the full book filter (including archive and former
// sources) immediately before writing and for each reader awaiting the shared result.
async function refreshVisible(ctx, args) {
  const recheckFanqie = async () => {
    const current = await ctx.recheckFanqie?.() ?? ctx;
    const fresh = fanqieView(current);
    if (fresh.state !== ctx.state || fresh.me?.id !== ctx.me.id ||
        !fanqieToolsFor(fresh).includes('fanqie_refresh_editions')) {
      reject('forbidden', '当前账号无此操作权限。', 403);
    }
    if (!checkedBook(fresh,args.bookId) && !fresh.fanqiePendingBook?.(args.bookId)) missing();
    return fresh;
  };
  const result = await refreshEditions({...ctx, recheckFanqie},args);
  return reviewedEditions(visibleEditions(await recheckFanqie(),result));
}

function editions(ctx, args) {
  fields(args, ['bookId']);
  // A registered book owns its current coverage even when its latest lookup is incomplete.
  if (!checkedBook(ctx, args.bookId)) return find(ctx, args).editions;
  return reviewedEditions(visibleEditions(ctx, currentEditions(ctx, args.bookId)));
}

// Matching is deliberately narrower than the ranking's free-text filter. A hit on
// the title of a peer, author, drama or topic cannot make this book its original.
function reverseEditions(ctx,args) {
  fields(args,['query']);
  const query=label(args.query,200).normalize('NFKC'), id=/^[0-9]+$/.test(query), key=normalizeBookQuery(query);
  if (!key) reject('invalid_request','请输入原著名称或完整书号。');
  const matches=new Map();
  for (const scope of ['all','history','reference']) {
    if (id && matches.size) break;
    for (let offset=0;;offset+=500) {
      const page=boardList(ctx,{scope,offset,limit:500,...id?{bookId:platformId(query)}:{q:query}});
      for (const row of page.items) {
        const {bookId,title,author,aliases=[]}=row;
        if (row.kind==='excluded' || matches.has(bookId) || !ctx.fanqieVisible(row)) continue;
        if (id ? bookId!==query : ![title,...aliases].some(name=>name && normalizeBookQuery(name)===key)) continue;
        if (matches.size>=25) return {status:'ambiguous',matches:[...matches.values()],truncated:true};
        // Use the latest visible edition state rather than a historical popularity peak.
        const current=checkedBook(ctx,bookId) ? visibleEditions(ctx,currentEditions(ctx,bookId))
          : row.currentEditions ?? row.editions ?? editions(ctx,{bookId});
        matches.set(bookId,{bookId,title,author:author??null,aliases,editions:reviewedEditions(current)});
      }
      if (!page.items.length || offset+page.items.length>=page.total) break;
    }
  }
  return {status:matches.size>1?'ambiguous':matches.size?'matched':'not_found',matches:[...matches.values()]};
}

function lookupEvidence(ctx,book,selected) {
  Object.assign(book,selectionEvidence(book,new Date(ctx.now+28800000).toISOString().slice(0,10)));
  if (selected) {
    for (const key of ['direction','bookDate','rankDate','rankReaders','leadCount','confirmedCount','hasLead','hasCandidates']) {
      if (Object.hasOwn(selected,key)) book[key]=selected[key];
    }
  }
}

function find(ctx, args) {
  fields(args, ['bookId']);
  const bookId = platformId(args.bookId);
  const selected = displayedSelection(ctx, bookId);
  // Keep a reference's original catalog status. Its display-only relations use the
  // same dated, viewer-filtered projection that supplied the comparison list.
  const supplemental = !selected
    ? boardList(ctx,{scope:'benchmarks',bookId,limit:1}).items[0] : null;
  const projection = selected ?? supplemental;
  const [entry] = catalogList(ctx, {bookId}).items;
  if (!entry || entry.historical) {
    const snapshot = selected?.archived && !selected.reviewOnly ? selected : historicalSelection(ctx, bookId);
    if (snapshot) {
      const {pairs, candidates, candidateLeads = [], editions, currentEditions: latest, ...book} = snapshot;
      // Retain the public status without exposing internal review records through a member's exact lookup.
      if (selected?.reviewOnly) {
        book.reviewOnly = true;
        book.reviewReason = selected.reviewReason;
        book.editionPending = selected.editionPending;
      }
      const aliases=bookAliases(ctx,book);
      if (aliases.length) book.aliases=aliases;
      lookupEvidence(ctx,book,projection);
      return {book, pairs, candidates: supplemental?.candidates ?? candidates, candidateLeads: projection?.candidateLeads ?? candidateLeads,
        editions: reviewedEditions(latest ?? editions), history: [...(entry?.history ?? []),...metricHistory(ctx,bookId)].sort((a,b)=>b.at-a.at)};
    }
  }
  if (!entry) missing();
  const {pairs, candidates, history, ...current} = entry;
  const editions = visibleEditions(ctx, currentEditions(ctx, bookId));
  const book = {...productionBook(ctx, current, editions), ranked: selected?.ranked === true, reviewOnly: selected?.reviewOnly === true};
  const aliases=bookAliases(ctx,book);
  if (aliases.length) book.aliases=aliases;
  if (selected) {
    book.firstRankDate = selected.firstRankDate ?? null;
    book.rankedAt = selected.rankedAt;
    book.rankBatch = selected.rankBatch;
    if (selected.backfilled) book.backfilled = true;
    book.editionPending = selected.editionPending;
    book.reviewReason = selected.reviewReason;
    book.oldLiveNoAI = selected.oldLiveNoAI;
    book.oldLiveQualified = selected.oldLiveQualified;
  }
  lookupEvidence(ctx,book,projection);
  if (selected || ctx.fanqieArchive || book.archived) book.eligible = book.eligible && selected?.eligible === true;
  // Project related books independently: an admitted anchor is not evidence of a candidate's readiness.
  return {book, history, editions:reviewedEditions(editions),
    pairs:pairs.map(pair=>({...pair,original:productionBook(ctx,pair.original)})),
    candidates:candidates.map(pair=>({...pair,candidate:productionBook(ctx,pair.candidate)})),
    ...(ctx.fanqieArchive || projection?.candidateLeads?.length ? {candidateLeads: projection?.candidateLeads ?? []} : {})};
}

/**
 * Hide restricted references without deleting them from the saved selection.
 * @param {object} ctx Current selection visibility.
 * @param {object|null} task Reserve as visible to this user.
 * @returns {object|null} Reserve with only permitted reference links.
 */
export function visibleTask(ctx, task) {
  if (!task) return null;
  const visible = task.references.filter(ref => {
    const original = findBook(ctx.state, ref.originalId);
    return original && ctx.fanqieVisible(original);
  }).map(ref => visibleEditionReference(ctx, ref));
  const unique = new Map(visible.map(ref => [ref.originalId + '/' + ref.dramaId, ref]));
  return {...task, references: [...unique.values()]};
}

function reserves(ctx, args) {
  const result = listReserves(ctx, args);
  return {...result, items: result.items.map(task => visibleTask(ctx, task))};
}

/**
 * Save a selection from an authorized browser form or MCP grant. The dated board rechecks production
 * eligibility before saving a task. Its first copy of a book and its dramas commits with that task.
 * @param {object} ctx Fresh authenticated selection context.
 * @param {object} args Exact book and any chosen reference.
 * @returns {object} Reserve visible to the current picker.
 */
export function pickFanqie(ctx, args) {
  requireFanqieViewer(ctx);
  if (ctx.config.fanqieIP !== 'on' || !mayPick(ctx.scope) || ctx.readsScripts === false) {
    reject('reserve_forbidden', '当前账号或连接没有这项储备权限。', 403);
  }
  reserveFields(args, ['bookId', 'originalId', 'dramaId', 'requestId']);
  return transaction(ctx.state, () => {
    const book = checkedBook(ctx, args.bookId);
    if (args.originalId !== undefined) checkedBook(ctx, args.originalId);
    if (args.dramaId !== undefined && args.originalId !== undefined &&
        !visibleEditionReference(ctx, {originalId: args.originalId, dramaId: args.dramaId}).dramaId) {
      reject('reference_unavailable', '未找到可选的参考剧，请先核对剧版。', 404);
    }
    if (ctx.fanqieArchive || book?.archived) prepareRankedReserve(ctx, args, book);
    return visibleTask(ctx, addReserve(ctx, args));
  });
}

const signedIn = () => true;
const manager = ctx => manages(ctx.scope);
const picker = ctx => mayPick(ctx.scope);
const read = (run, allowed = signedIn) => ({run, allowed, writes: false});
const write = (run, allowed) => ({run, allowed, writes: true});

// A data grant alone does not establish active company membership. Reuse the live directory.
function companyReader(ctx) {
  const {id, name} = ctx.viewer.account;
  const members = ctx.org?.current?.()?.members;
  if (ctx.readsScripts !== true || !name || !Array.isArray(members)) return false;
  const matches = members.filter(member => member.id === id || member.username === name);
  return matches.length === 1 && matches[0].id === id && matches[0].username === name && !matches[0].disabled;
}

async function selectionGuide(ctx, args) {
  fields(args, []);
  if (!ctx.recheckFanqie || !/^[a-f0-9]{12}$/.test(ctx.connection)) reject('forbidden', '请使用公司连接。', 403);
  // The knowledge API also registers data abilities. Defer this import until registration is complete.
  const {readSelectionGuide} = await import('./fanqie-selection-guide.mjs');
  const fresh = await ctx.recheckFanqie();
  if (!companyReader(fresh) || fresh.me.id !== ctx.me.id || fresh.viewer.account.name !== ctx.viewer.account.name) {
    reject('forbidden', '账号权限有变。', 403);
  }
  return readSelectionGuide({...fresh, bot: 'mcp-' + ctx.connection});
}

// Fixed callable list. A scope held by a previous login cannot override this request's role.
const entries = {
  fanqie_selection_guide: read(selectionGuide, companyReader),
  fanqie_catalog_list: read((ctx,args)=>args?.scope==='leads'?reviewPage(ctx,args):boardList(ctx,args)),
  fanqie_find_book: read(find),
  fanqie_read_editions: read(editions),
  fanqie_reverse_editions: read(reverseEditions),
  fanqie_sources: read(readSources, ctx => Boolean(ctx.sources?.data)),
  fanqie_list_reserves: read(reserves),
  fanqie_get_reserve: read((ctx, args) => ({task: visibleTask(ctx, getReserve(ctx, args))})),
  fanqie_publish_book: write(publishBook, manager),
  fanqie_publish_pair: write((ctx,args)=>args?.status==='lead'?suggestPair(ctx,args):publishPair(ctx,args), manager),
  fanqie_publish_leads: write(publishLeads, manager),
  fanqie_finish_batch: write(finishBatch, manager),
  fanqie_save_editions: write((ctx, args) => reviewedEditions(visibleEditions(ctx, saveEditions(ctx, args))), manager),
  fanqie_refresh_editions: write(refreshVisible, manager),
  fanqie_add_reserve: write(pickFanqie, picker),
};

/**
 * Validate the server-owned account from either the console gateway or the private listener.
 * @param {object} ctx Fresh context assembled by contextOf.
 * @returns {void} Refuses stale, disabled, or inconsistent identities.
 */
export function requireFanqieViewer(ctx) {
  const id = ctx?.me?.id;
  if (!id || ctx.readsScripts === false || ctx.me.disabled || ctx.viewer?.state !== 'signed-in' || ctx.viewer.account?.id !== id ||
      ctx.viewer.account.disabled || ctx.scope?.id !== id || ctx.names?.isDisabled?.(id) ||
      !['member', 'lead', 'admin', 'owner'].includes(ctx.scope.role)) {
    reject('identity_unavailable', '账号未生效，请重新登录。', 403);
  }
}

/**
 * Intersect console rollout mode and current role. The gateway intersects this result with grant scopes.
 * @param {object} ctx Fresh console request context.
 * @returns {string[]} Tool names visible to this account before grant filtering.
 */
export function fanqieToolsFor(ctx) {
  requireFanqieViewer(ctx);
  const mode = ctx.config.fanqieIP;
  return Object.keys(entries).filter(name => {
    const entry = entries[name];
    return (mode === 'on' || (mode === 'read' && !entry.writes)) && entry.allowed(ctx);
  });
}

/**
 * Make the book and its source observations obey the same exclusions across both entry points.
 * @param {object} context Signed-in request context, created anew after any upstream read.
 * @returns {object} Per-request predicates for this reader.
 */
export function fanqieView(context) {
  const held = sourceHeldFor(context);
  const hasExam = Boolean(context.state.prepare('SELECT 1 FROM exam_dramas WHERE opened_at IS NULL LIMIT 1').get());
  const fanqieArchive = context.fanqieArchive ?? context.config?.fanqieArchive;
  const allowed = book => !held(book) && !(Array.isArray(book.sources) && book.sources.some(row => row && held(row)));
  // A prior title or drama can be withheld after a user has already saved the book.
  const fanqieArchiveBlocked = hasExam && fanqieArchive
    ? archiveExclusions({...context, hasExam, fanqieVisible: allowed}, fanqieArchive) : new Set();
  const fanqieAliasIndex=aliasIndex(context);
  if (hasExam) for (const [bookId,names] of fanqieAliasIndex) {
    if (names.some(row=>held({bookId,title:row.alias}))) fanqieArchiveBlocked.add(bookId);
  }
  const blockedDramas = new Set();
  if (hasExam) {
    for (const {data} of context.state.prepare('SELECT data FROM fanqie_books').iterate()) {
      const book=JSON.parse(data);
      if (!allowed(book)) fanqieArchiveBlocked.add(book.bookId);
    }
    const links=context.state.prepare('SELECT book_id,drama_id,titles FROM fanqie_edition_links').all();
    if (!fanqieArchive) for (const link of links) {
      if (JSON.parse(link.titles).some(title=>held({bookId:link.book_id,dramaId:link.drama_id,title}))) {
        fanqieArchiveBlocked.add(link.book_id);
      }
    }
    for (const link of links) if (fanqieArchiveBlocked.has(link.book_id)) blockedDramas.add(link.drama_id);
    if (fanqieArchive) {
      const records=[...fanqieArchive.shelf,...fanqieArchive.pairs,...Object.values(fanqieArchive.daily.daily).flat()];
      for (const item of records) if (fanqieArchiveBlocked.has(item.key)) {
        for (const drama of item.dr??[]) if (drama.id) blockedDramas.add(drama.id);
      }
    }
  }
  const fanqieVisible = book => !fanqieArchiveBlocked.has(book.bookId) && !blockedDramas.has(book.dramaId) && allowed(book);
  const ctx={...context,fanqieAliasIndex,fanqieVisible,hasExam,fanqieArchive,fanqieArchiveBlocked};
  if (fanqieArchive) {
    ctx.fanqieBaseline=archiveResolver(ctx);
    ctx.fanqieArchivedBook=ctx.fanqieBaseline.archivedBook;
    ctx.fanqiePendingBook=ctx.fanqieBaseline.pendingBook;
  }
  return ctx;
}

/**
 * Run an authenticated, scoped operation. The account and connection live outside the submitted arguments.
 * @param {object} context Authoritative console context bound to the grant.
 * @param {string} name Full MCP tool name.
 * @param {object} args Decoded business arguments only.
 * @returns {Promise<object>} A result safe to send on this connection.
 */
export async function callFanqie(context, name, args) {
  if (!fanqieToolsFor(context).includes(name)) reject('forbidden', '当前账号无此操作权限。', 403);
  if (name === 'fanqie_selection_guide') return entries[name].run(context, args);
  const ctx = fanqieView(context);
  for (const key of ['bookId', 'originalId', 'candidateId']) {
    if (Object.hasOwn(args, key)) checkedBook(ctx, args[key]);
  }
  if (name === 'fanqie_publish_book' && args.book) {
    checkedBook(ctx, args.book.bookId);
    if (!ctx.fanqieVisible(args.book)) missing();
  }
  if (name === 'fanqie_catalog_list' && Object.hasOwn(args, 'bookIds')) {
    reject('invalid_request', '请按单个书号或筛选条件查询。');
  }
  const response=await entries[name].run(ctx, args);
  return ['fanqie_catalog_list','fanqie_find_book','fanqie_list_reserves','fanqie_get_reserve','fanqie_add_reserve'].includes(name)
    ? readerContent(ctx,response) : response;
}
