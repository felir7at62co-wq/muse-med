/** Dated Fanqie selections and visible review items. A list read never changes admission or reserve state. */
import {createHash} from 'node:crypto';
import {readFileSync} from 'node:fs';
import {selectionEvidence} from './fanqie-evidence.mjs';
import {manages} from './access.mjs';
import {catalogList} from './fanqie-catalog.mjs';
import {metricOnlyBatches,projectMetrics} from './fanqie-metrics.mjs';
import {isCatalogTopic} from './fanqie-catalog-rules.mjs';
import {bands, filterCatalogBooks, hasBookIdentity, listOptions, oldLiveSelection, oldLiveWithoutAI, reject} from './fanqie-catalog-rules.mjs';
import {readEditions, editionProjection} from './fanqie-editions.mjs';
import {dramaEditions} from './fanqie-editions-facts.mjs';
import {productionPending, productionReason, reviewedEditions} from './fanqie-production.mjs';
import {adxDay} from './fanqie-date.mjs';
import {archiveObservation, boardArchive, observedEditions, withArchiveHistory} from './fanqie-board-archive.mjs';
import {bookAliases, normalizeBookQuery} from './fanqie-aliases.mjs';
import {pairLeads} from './fanqie-leads.mjs';

const beijing = at => new Date(at + 8 * 3600000).toISOString().slice(0, 10);
const endOf = day => Date.parse(day + 'T23:59:59.999+08:00');
const ordinary = b => b?.kind === 'short' || b?.kind === 'main';
const validCount = n => Number.isSafeInteger(n) && n >= 0;

// An editorial addendum is independent of the frozen source issue and carries no book metrics.
function leadIssue() {
  let bytes;
  try {
    bytes=readFileSync(new URL('./fanqie-reference/lead-facts.json',import.meta.url));
  } catch (error) {
    if (error.code==='ENOENT') return null;
    throw error;
  }
  const {date,time,issue,leads}=JSON.parse(bytes);
  const text=s=>typeof s==='string' && s.trim() && s.length<=300 && !/[\p{Cc}]/u.test(s);
  const id=s=>typeof s==='string' && /^\d{19}$/.test(s);
  if (!adxDay(date) || typeof time!=='string' || !/^(?:[01]\d|2[0-3]):[0-5]\d$/.test(time) || !text(issue) || !Array.isArray(leads) ||
    leads.some(p=>!id(p.originalId)||!id(p.candidateId)||p.originalId===p.candidateId||!validCount(p.number)||!p.number||
      ![p.originalTitle,p.originalAuthor,p.candidateTitle,p.candidateAuthor,p.same,p.difference,p.hook].every(text))) {
    throw Error('Invalid Fanqie lead issue');
  }
  return {date,time,issue,leads,at:Date.parse(date+'T'+time+':00+08:00'),
    revision:createHash('sha256').update(bytes).digest('hex').slice(0,24)};
}
const addendum=leadIssue();

/**
 * Refresh the cached board when a supplemental issue becomes visible.
 * @param {number} end Inclusive cutoff in milliseconds.
 * @returns {string|null} Only the issue revision, never unpublished contents.
 */
export function leadRevision(end) {
  return addendum?.at<=end ? addendum.revision : null;
}

const validLink = d => d.url === 'https://hongguoduanju.com/detail?series_id=' + d.dramaId;
// Admission relaxes only Hongguo coverage. Reserve checks still use incomplete() directly.
const editionHolds = new Set(['unknown_total','incomplete_coverage','drama_facts']);
/**
 * Distinguish missing adaptation evidence from a book or selection problem.
 * @param {string|null} reason Result of incomplete() or a stricter admission check.
 * @returns {boolean} Whether only Hongguo coverage remains unresolved.
 */
export function editionPending(reason) {
  return editionHolds.has(reason) || productionPending(reason);
}
const rankable = reason => reason === null || editionPending(reason);
const invalid = () => reject('invalid_request', '请核对榜单日期、筛选项和查询范围。');
const observation = d => [d.heat ?? -1, d.plays ?? -1, d.favorites ?? -1];
const orderDrama = (a, b) => {
  const left = observation(a), right = observation(b);
  return Number(!!b.dramaHit)-Number(!!a.dramaHit) ||
    right[0] - left[0] || right[1] - left[1] || right[2] - left[2];
};

// Use the same observation for a drama's metrics and the reader count that breaks a tie.
const rankingReaders = book => (Object.hasOwn(book,'rankReaders') ? book.rankReaders : book.readers) ?? -1;
function compare(a, b) {
  const x = a.editions.items[0], y = b.editions.items[0];
  return Number(!!(b.novelHit||y?.dramaHit))-Number(!!(a.novelHit||x?.dramaHit)) ||
    (x && y ? orderDrama(x, y) : Number(!!y) - Number(!!x)) ||
    rankingReaders(b) - rankingReaders(a) || a.bookId.localeCompare(b.bookId);
}

function exactMiss(b, ed) {
  return ed?.status==='no_match' && ed.coverage==='search' && ed.complete===false &&
    ed.bookId===b.bookId && ed.total===null && ed.knownCount===0 && ed.items?.length===0 &&
    ed.searchEvidence?.bookId===b.bookId && ed.searchEvidence.query===b.title &&
    ed.checkedAt>0 && ed.checkedAt===ed.searchEvidence.checkedAt && !!ed.searchEvidence.source;
}

/**
 * Check ranking facts independently of admission, ownership and the caller's visibility.
 * @param {object} b Registered or archived book facts.
 * @param {object|undefined} ed Matching edition observation, absent while its total is unknown.
 * @returns {string|null} First reason for holding the book, or null if all facts are present.
 */
export function incomplete(b, ed) {
  if (!b.verified || b.copyright !== '番茄小说' || !b.tier || !b.finished || !b.author ||
    !isCatalogTopic(b.topic) || b.metricsNeedReview || b.reviewOnly === true || !b.words ||
    ![b.readers, b.listed, b.adapting, b.picked].every(validCount)) return 'book_facts';
  return coverageReason(b,ed);
}

function coverageReason(b,ed) {
  // Even a partial list can already establish that this book is excluded.
  const production = productionReason(ed);
  if (production === 'photoreal_series') return production;
  // No matching search results can qualify a triple-zero book without asserting a platform total.
  // Never carry that exception across a rename, contradictory edition, or changed rights counts.
  if (exactMiss(b,ed) && b.listed===0 && b.adapting===0 && b.picked===0) return null;
  if (!ed || ed.total === null) return 'unknown_total';
  if (!validCount(ed.total) || !ed.complete || ed.status !== 'complete' || ed.coverage !== 'book' ||
    ed.knownCount !== ed.total || ed.items.length !== ed.total ||
    new Set(ed.items.map(d => d.dramaId)).size !== ed.total) return 'incomplete_coverage';
  if (ed.items.some(d => d.bookId !== b.bookId || !['novel.book_id','related_novel_book_id'].includes(d.relation) ||
    !d.title || !validLink(d) || !d.episodes ||
    ![d.heat,d.plays,d.favorites].some(validCount))) return 'drama_facts';
  return production;
}

const directions = ['新选候选','复刻候选','方向待核'];

// An archive can supply an editorial label only once its issue is visible. A pair suggestion
// cannot classify the candidate. Derive a new selection only from a checked low-competition book.
function selectionDirection(book, ed, selected, archived) {
  if (selected.oldLiveQualified) return '复刻候选';
  if (book.genre==='新选候选' || book.genre==='复刻候选') return book.genre;
  if (!book.ranked || !book.verified || book.copyright!=='番茄小说') return '方向待核';
  if (ordinary(archived) && archived.title===book.title && archived.author===book.author &&
    archived.kind===book.kind && archived.listed===book.listed && validCount(book.listed) &&
    (archived.genre==='新选候选' || archived.genre==='复刻候选')) return archived.genre;
  if (book.picked===0 && book.listed===0 && book.adapting===0 &&
    (exactMiss(book,ed) || ed.total===0 && !coverageReason(book,ed))) return '新选候选';
  return '方向待核';
}

function options(args) {
  const {fromDate, toDate = fromDate, scope = 'all', sort = scope==='current'?'zero':'popularity',
    hasCandidates, hasLead, genre, forProduction, tripleZero, ...rest} = args;
  if (!['all','current','pending'].includes(scope) || !['popularity','readers','zero'].includes(sort)) invalid();
  if (hasCandidates !== undefined && typeof hasCandidates !== 'boolean') invalid();
  if (hasLead !== undefined && typeof hasLead !== 'boolean') invalid();
  if ([forProduction,tripleZero].some(v=>v!==undefined && typeof v!=='boolean')) invalid();
  if (genre !== undefined && !directions.includes(genre)) invalid();
  if (Object.hasOwn(rest, 'bookIds')) invalid();
  if (fromDate !== undefined || toDate !== undefined) {
    if (!adxDay(fromDate) || !adxDay(toDate) || fromDate > toDate || rest.batch !== undefined) invalid();
  }
  const filter = {...rest, ...(sort === 'readers' ? {sort} : {})};
  const {offset,limit,batch} = listOptions(filter);
  // Validate search terms and choices before any replay, including empty and future dates.
  filterCatalogBooks([],filter);
  return {fromDate,toDate,scope,sort,filter,offset,limit,batch,hasCandidates,hasLead,genre,forProduction,tripleZero};
}

// Use server acceptance times. A backdated source observation can never fill a historical gap.
// Only replay accepted rows and normalized evidence. Never select actor ids, request ids or secrets.
function observations(db, end) {
  return db.prepare(
    "SELECT seq, at, op, subject, json_extract(result,'$.book') facts, NULL evidence, " +
    "json_extract(result,'$.batch') admissionBatch FROM fanqie_catalog_log " +
    "WHERE op IN ('book','metrics') AND at<=? AND json_extract(result,'$.applied')=1 " +
    "UNION ALL SELECT seq, at, op, subject, result, json_extract(input,'$.evidence'), " +
    "json_extract(input,'$.batch') FROM fanqie_catalog_log " +
    "WHERE op='pair' AND at<=? " +
    "UNION ALL SELECT revision, at, 'versions', book_id, snapshot, NULL, NULL FROM fanqie_edition_versions WHERE at<=? AND origin<>'archive' " +
    "ORDER BY at, seq, op"
  ).iterate(end, end, end);
}

// A day marker closes the previous issue even if the live database has no observations on this date.
function* timeline(rows, days) {
  let i = 0;
  for (const row of rows) {
    const date = beijing(row.at);
    while (i<days.length && days[i]<=date) yield {date:days[i++]};
    yield {date,row};
  }
  while (i<days.length) yield {date:days[i++]};
}

// A peer is one display level only. Its adaptations are counted only on its own row.
function summary(b) {
  return {bookId:b.bookId,title:b.title,author:b.author,kind:b.kind,tier:b.tier,words:b.words,
    readers:b.readers,readersAt:b.readersAt,readersStale:b.readersStale,topic:b.topic,listed:b.listed,
    adapting:b.adapting,picked:b.picked,coverUrl:b.coverUrl,url:b.url,ranked:b.ranked===true,
    eligible:b.ranked===true && b.eligible===true,editionPending:b.editionPending===true,reviewReason:b.reviewReason??null};
}

// Resolve aliases only after visibility and relationship checks, at the requested cutoff.
// A historical popularity peak can precede the accepted title change shown in today's list.
function titled(ctx, book, throughDay) {
  if (book.historicalOnly) return book;
  const aliases = bookAliases(ctx,book,throughDay);
  if (aliases.length) return {...book,aliases};
  if (!Object.hasOwn(book,'aliases')) return book;
  // A copied display row cannot carry another request's aliases past this date or visibility check.
  const {aliases:previous,...plain}=book;
  return plain;
}

function withTitles(ctx, book, throughDay) {
  const visible = titled(ctx,book,throughDay);
  const cutoff=throughDay ?? beijing(ctx.now);
  const row = visible.historicalOnly ? visible : {...visible,...selectionEvidence(visible,cutoff)};
  const peers = (rows,key) => rows.map(r=>({...r,[key]:titled(ctx,r[key],throughDay)}));
  if (!row.pairs?.length && !row.candidates?.length && !row.candidateLeads?.length) return row;
  return {...row,
    ...row.pairs?.length && {pairs:peers(row.pairs,'original')},
    ...row.candidates?.length && {candidates:peers(row.candidates,'candidate')},
    ...row.candidateLeads?.length && {candidateLeads:peers(row.candidateLeads,'candidate')}};
}

// Keep identifiers as full decimal strings. Punctuation alone must not match every title.
function bookSearch(q,history=false) {
  if (!q) return null;
  const query=normalizeBookQuery(q);
  const match=value=>typeof value==='string' && normalizeBookQuery(value).includes(query);
  const title=b=>match(b.title) || b.aliases?.some(match);
  const drama=d=>match(d.title)||match(d.dramaId);
  return b=>!!query && (title(b) || match(b.bookId) || match(b.author) || match(b.topic) ||
    b.editions?.items.some(drama) || b.currentEditions?.items.some(drama) ||
    b.pairs?.some(p=>title(p.original)||history&&(match(p.original.bookId)||match(p.original.author))) ||
    b.candidates?.some(p=>title(p.candidate)) ||
    b.candidateLeads?.some(p=>title(p.candidate)));
}

function pairIndex(books, pending, links) {
  for (const pair of links.values()) {
    const {candidateId,originalId} = pair;
    const candidate = books.get(candidateId) ?? pending.get(candidateId), original = books.get(originalId);
    if (!original || !candidate?.ranked) continue;
    original.candidates.push({...pair,candidate:summary(candidate)});
    candidate.pairs.push({...pair,original:summary(original)});
    candidate.hasPair = true;
  }
}

function statusOf(book, editions, regular, linked) {
  if (!ordinary(book)) return 'not_candidate';
  if (!isCatalogTopic(book.topic) || book.metricsNeedReview || book.reviewOnly === true) return 'book_facts';
  if (!regular && !linked) return 'pair_needed';
  return incomplete(book, editions);
}

// Existing installations have immutable first admissions under the previous, stricter policy.
// A read-only preview of an unupgraded database treats all of its observations as pre-upgrade.
function beforeSelectionChange(db) {
  if (!db.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name='fanqie_selection_baseline'").get()) return () => true;
  const {catalogSeq,revisions}=db.prepare('SELECT catalogSeq,revisions FROM fanqie_selection_baseline').get();
  const editions=JSON.parse(revisions);
  return row=>row.seq<=(row.op==='versions' ? (editions[row.subject]??0) : catalogSeq);
}

// Label only the cards in this published issue. A pair's first recommendation may be days
// earlier. Dated title-only views and exam projections must not reveal later source material.
function identifyCollectedLeads(ctx,archive) {
  if (ctx.hasExam || !archive.latestAt) return;
  const {chronicle,pairs}=ctx.fanqieArchive;
  const issue=chronicle.events[chronicle.current];
  if (issue.idx!==chronicle.current || issue.clock!=='生成' || issue.name!=='午版' || !Array.isArray(issue.pairs)) return;
  for (const {num,anchorKey,key,title} of pairs) {
    if (!Number.isSafeInteger(num) || num<1) continue;
    const slot=issue.pairs[num-1];
    if (!Array.isArray(slot) || slot[0]!==anchorKey || slot[1]!==key) continue;
    const lead=archive.leads.get(anchorKey)?.find(p=>p.candidateId===key);
    if (!lead || lead.source || lead.historicalOnly || lead.candidate.title!==title) continue;
    lead.source=issue.name+' '+issue.time+' · 第 '+num+' 组（'+issue.date+' 收录）';
  }
}

// Overlay the latest submitted comparison on this request's visible issue. Never use an
// unverified suggestion to invent a ranked book, a benchmark, or a confirmed relationship.
function projectPairLeads(ctx,end,archive,entries,atEnd,available,identityConflict) {
  const saved=pairLeads(ctx,end);
  if (!saved.length) return;
  const throughDay=beijing(end), grouped=new Map();
  const shelf=archive.latestAt ? new Map(ctx.fanqieArchive.shelf.map(b=>[b.key,b])) : new Map();
  const resolve=id=>entries.get(id)?.book ?? atEnd.get(id) ?? archive.history.get(id) ?? archive.leadAnchors.get(id);
  function matches(book,id,title,author) {
    if (!book || book.bookId!==id || !available(id) || entries.get(id)?.restricted ||
      typeof book.title!=='string' || typeof title!=='string' ||
      shelf.get(id)?.mismatch || !ctx.fanqieVisible(book) || identityConflict(book) ||
      (author && book.author && author!==book.author)) return false;
    // Do not use fuzzy search to join identities. Accept only a same-id registered title or alias.
    const key=title.normalize('NFKC');
    return book.title.normalize('NFKC')===key || bookAliases(ctx,book,throughDay).some(t=>t.normalize('NFKC')===key);
  }
  for (const p of saved) {
    const {bookId:id,candidateId:peer,reviewState}=p;
    if (!grouped.has(id)) grouped.set(id,new Map((archive.leads.get(id)??[]).map(r=>[r.candidateId,r])));
    const rows=grouped.get(id);
    if (reviewState==='closed') {
      rows.delete(peer);
      continue;
    }
    const original=resolve(id);
    if (!matches(original,id,p.title,p.author)) continue;
    const known=resolve(peer) ?? rows.get(peer)?.candidate;
    const other=known ?? {bookId:peer,title:p.candidateTitle,author:p.candidateAuthor};
    if (!matches(other,peer,p.candidateTitle,p.candidateAuthor) || other.kind==='excluded' || shelf.get(peer)?.excl ||
      productionReason(entries.get(peer)?.editions??other.editions)==='photoreal_series') continue;
    const facts=known && !known.historicalOnly ? {...summary(other),finished:other.finished} :
      {bookId:peer,title:other.title,author:other.author,identityOnly:true};
    // The proposal date and the time the service first saw it have distinct meanings.
    // Review notes, revision keys, and private maintenance fields stay off the public list.
    rows.set(peer,{status:'unverified',submitted:true,reviewState,originalId:id,candidateId:peer,
      recommendedAt:p.recordedAt,recommendedDate:p.observedOn,
      ...!ctx.hasExam && {source:p.source,same:p.same,difference:p.difference,hook:p.hook},
      candidate:{...facts,reviewOnly:true,ranked:false,eligible:false,verified:false}});
  }
  // Keep untouched recommendations in issue order. A fresh review is shown ahead of the old issue.
  for (const [id,rows] of grouped) {
    if (!rows.size) archive.leads.delete(id);
    else archive.leads.set(id,[...rows.values()].sort((a,b)=>
      (b.submitted?b.recommendedAt:0)-(a.submitted?a.recommendedAt:0)));
  }
}

function ranking(ctx, opts) {
  const db = ctx.state;
  const {scope,fromDate,toDate,filter,sort,batch,hasCandidates} = opts;
  const {q,hasPair,...facets} = filter;
  const matchesBook = bookSearch(q);
  const end = toDate === undefined ? ctx.now : Math.min(ctx.now, endOf(toDate));
  const throughDay=beijing(end);
  const archive = boardArchive(ctx,end,orderDrama,incomplete);
  identifyCollectedLeads(ctx,archive);
  const identityConflict = ctx.fanqieBaseline?.identityConflict ?? archiveIdentities(db);
  const legacy = beforeSelectionChange(db);
  const acrossDays = !!fromDate || scope==='all';
  const backfills=metricOnlyBatches(db,end);
  const batches = db.prepare('SELECT batch,started_at startedAt FROM fanqie_batches WHERE started_at<=? ORDER BY seq DESC')
    .all(end).filter(item=>!backfills.has(item.batch));
  const current = archive.latestAt && archive.latestAt > (batches[0]?.startedAt??0) ? archive.latestBatch : batches[0]?.batch ?? null;
  const currentBooks = new Map(db.prepare('SELECT book_id, data FROM fanqie_books').all().map(r =>
    [r.book_id, ctx.fanqieVisible(JSON.parse(r.data))]));
  const directionSources = new Map();
  for (const item of ctx.fanqieArchive?.shelf ?? []) {
    if (item.excl || item.mismatch || !['short','long','old'].includes(item.type)) continue;
    const prior=archive.history.get(item.key);
    if (prior && ctx.fanqieVisible(prior)) directionSources.set(item.key,prior);
  }
  const available = id => !archive.blocked.has(id) && currentBooks.get(id)!==false;
  const visible = b => available(b.bookId) && (currentBooks.has(b.bookId) || archive.pending.has(b.bookId)) &&
    ctx.fanqieVisible(b) === true;
  const entries = new Map(), relations = new Map(), first = new Map(), selected = new Map();
  const atEnd = new Map(), reviewed = new Set(), outstanding = new Map(), lastIssue = new Map();
  // Undated review only takes one snapshot, skipping the earlier days visited by "all".
  // Use the same last verified book for a shelf-only hold. Its current review still decides
  // coverage and eligibility, and a dated query still sees only its own period.
  if (scope==='pending' && !fromDate && archive.pending.size) {
    for (const records of archive.days.values()) for (const [id,book] of records) {
      const hold=archive.pending.get(id);
      if (hold?.historical && hold.ranked && !hold.verified && available(id)) lastIssue.set(id,book);
    }
  }
  const leadsFor = id => (archive.leads.get(id)??[]).filter(({candidateId,submitted})=>{
    const peer=entries.get(candidateId);
    // Submitted leads already honor dated closure decisions. An old static suggestion must stay hidden.
    return available(candidateId) && (submitted || !reviewed.has(candidateId+'/'+id)) &&
      !peer?.restricted && peer?.book?.kind!=='excluded' && productionReason(peer?.editions)!=='photoreal_series';
  });
  // Reserving an archived book copies it once. This copy is not a new observation. It can supply the
  // unchanged half of a subsequent live book or drama update, but never introduce an extra ranked day.
  const seeds = new Map();
  if (archive.latest) {
    for (const row of db.prepare("SELECT book_id,at,snapshot FROM fanqie_edition_versions WHERE origin='archive' AND at<=?").iterate(end)) {
      const editions=dramaEditions(JSON.parse(row.snapshot));
      const registeredDay=Number.isSafeInteger(editions.checkedAt) ? beijing(editions.checkedAt) : archive.latest;
      const book=archive.days.get(registeredDay)?.get(row.book_id);
      if (!book || !available(row.book_id)) continue;
      seeds.set(row.book_id,{at:row.at,book,regular:true,editions:{...editions,items:editions.items.sort(orderDrama)}});
    }
  }
  // A confirmed pair can name an archive-only anchor. It stays a reference until separately admitted.
  const registered = (id,at) => entries.get(id) ?? (seeds.get(id)?.at<=at ? seeds.get(id) : undefined);
  function anchorAt(id,at) {
    const current=registered(id,at);
    if (current?.book) return current;
    const book=archive.days.get(archive.latest)?.get(id);
    if (book?.checkedAt<=at && visible(book)) return {book,editions:book.editions};
  }
  function hasLink(id) {
    for (const pair of relations.values()) {
      if (pair.candidateId !== id) continue;
      const original = anchorAt(pair.originalId,pair.checkedAt);
      if (original?.book && !original.restricted && visible(original.book)) return true;
    }
    return false;
  }

  function reasonFor(entry,id) {
    const {book,editions,regular,archiveReview}=entry;
    if (archiveReview && !book.verified) {
      const coverage=coverageReason(book,editions);
      if (coverage==='photoreal_series' || entry.previousRank && coverage) return coverage;
      // A previous admission preserves ranking only. Current rights must still be checked.
      return book.reviewReason==='pair_needed' ? 'pair_needed' : 'book_facts';
    }
    return statusOf(book,editions,regular,hasLink(id));
  }

  // Book sequence numbers and drama revisions come from separate tables. At equal
  // timestamps the drama can sort first. Keep unattached revisions out of the
  // visible rows until the matching book arrives or a later archive supersedes it.
  const beforeBook = new Map();
  const projectEditions = editionProjection(ctx);
  function applyEditions(entry,value) {
    const ed = ctx.hasExam ? projectEditions(value) : value;
    entry.restricted = ed.items.length !== value.items.length;
    entry.editions = {...ed,items:[...ed.items].sort(orderDrama)};
  }

  const metricSnapshots = new Map();
  function update(row) {
    const {at, op, subject} = row;
    const entry = registered(subject,at) ?? {regular:false};
    // Media correction affects coverage and ordering. Only the separate exam gate can hide a book.
    const raw = JSON.parse(row.facts);
    const value = op === 'versions' ? dramaEditions(raw) : raw;
    // Counter snapshots cannot create an admission, promote a low-reader comparison or change links.
    if (op === 'metrics') {
      metricSnapshots.set(subject,value);
      if (entry.book) {
        entry.book = projectMetrics(entry.book,value);
        if (value.metricsNeedReview) entry.book = {...entry.book,metricsNeedReview:true};
      }
      return;
    }
    if (op === 'book') {
      const waiting=beforeBook.get(subject);
      if (waiting?.at===at && !identityConflict(value)) applyEditions(entry,waiting.value);
      beforeBook.delete(subject);
      const earlier = archiveObservation(archive,value,at);
      if (earlier) {
        if (archive.first.has(subject)) entry.regular=true;
        // A first registration can follow an unregistered correction and a newer
        // complete issue. Keep the same revision cursor as the exact book read.
        const baseline=waiting && !entry.editions && ctx.fanqieBaseline?.(subject,waiting.value);
        entry.editions=baseline?.origin==='archive' && baseline.checkedAt===earlier.editions?.checkedAt
          ? baseline : observedEditions(ctx,earlier,entry.editions);
      }
      delete entry.archiveReview;
      delete entry.previousRank;
      entry.book = value;
      if (ordinary(value) && !value.readersStale && value.readers >= 10000) entry.regular = true;
      const anchor = value.verified && value.copyright === '番茄小说' && value.tier === '精品' && value.words && hasBookIdentity(value);
      // Mirror the two relation invalidations in saveBook. An invalidated comparison never reappears by itself.
      for (const [key, pair] of relations) {
        if ((subject === pair.candidateId && (!ordinary(value) || value.tier !== '潜力')) ||
            (subject === pair.originalId && !anchor)) relations.delete(key);
      }
    } else if (op === 'pair') {
      const key = value.candidateId + '/' + value.originalId;
      // Inconclusive replies remove confirmation. A dated editorial suggestion can still be
      // consulted as such. An explicit rejection suppresses it altogether.
      if (['confirmed','rejected'].includes(value.status)) reviewed.add(key);
      if (value.status !== 'confirmed') relations.delete(key);
      else if (entry.book && anchorAt(value.originalId,at)?.book && row.evidence) {
        if (entry.book.kind === 'reference') {
          entry.book = {...entry.book,kind:entry.book.words <= 70000 ? 'short' : 'main'};
          if (entry.book.readers >= 10000 && !entry.book.readersStale) entry.regular = true;
        }
        relations.set(key, {candidateId:subject,originalId:value.originalId,checkedAt:at,evidence:JSON.parse(row.evidence)});
      }
    } else {
      // A pair can register an already ranked anchor without publishing a fresh book observation.
      // Keep its issue date and title when the next event only changes edition details.
      if (!entry.book) {
        const issue = projectMetrics(archive.pending.get(subject),metricSnapshots.get(subject));
        const past = issue?.checkedAt<=at ? issue : anchorAt(subject,at)?.book;
        // A stale event without a book must not suppress a newer issue or cross a name change.
        if (past && identityConflict(past)) return;
        if (past?.ranked && past.verified) {
          entry.book=past;
          entry.regular=true;
          entry.archiveReview=issue===past;
        } else if (issue && issue===past) {
          // A drama update can resolve coverage, never confer rights or approve a comparison.
          entry.book=issue;
          entry.archiveReview=true;
          entry.reviewBatch=issue.reviewBatch;
          if (issue.ranked) entry.previousRank=[...archive.days.values()].some(books=>{
            const old=books.get(subject);
            return old?.verified && old.title===issue.title && old.author===issue.author;
          });
        }
        if (!entry.book) {
          if (currentBooks.get(subject)===true) beforeBook.set(subject,{at,value});
          return;
        }
      }
      applyEditions(entry,value);
    }
    entries.set(subject, entry);
    if (entry.book && !entry.restricted && visible(entry.book)) {
      const reason=reasonFor(entry,subject);
      // A later review-only period belongs to the batch that opened it, never to the first rank.
      // The logged batch also disambiguates two publishers working in the same millisecond.
      const activeBatch=()=>batches.find(x=>x.startedAt<=at)?.batch ?? null;
      const acceptedBatch=()=>row.admissionBatch ?? activeBatch();
      if (rankable(reason)) {
        entry.reviewBatch=null;
        const prior=first.get(subject);
        // Before the change only the first complete check counted as a new book. A provisional
        // appearance was never a new arrival. After the change even 3/4 can establish first rank,
        // and completing a backfill or the missing fourth drama cannot move that first rank again.
        if (legacy(row)) {
          // The old check required a format on every drama. Generic formats and unresolved
          // seasons counted then. Preserve that admission date only, never production rights.
          const admitted=!reason || (productionPending(reason) && entry.book.verified &&
            entry.editions.items.every(d=>d.format));
          if (admitted && (!prior || prior.backfilled)) first.set(subject,{rankedAt:at,rankBatch:activeBatch(),legacyAdmission:true});
          else if (!prior) first.set(subject,{rankedAt:at,rankBatch:acceptedBatch(),backfilled:true});
        } else if (!prior) first.set(subject,{rankedAt:at,rankBatch:acceptedBatch()});
      } else entry.reviewBatch??=acceptedBatch();
    }
  }

  function snapshot(date, final = false) {
    if (fromDate && (date < fromDate || date > toDate)) return;
    const ranked = final ? atEnd : new Map(), pending = new Map();
    // The latest archive remains available after its last issue. Within the archive, missing days stay empty.
    // Once a live book exists it owns its date and all later dates, even while incomplete or withdrawn.
    const day = archive.latest && date>archive.latest ? archive.latest : date;
    for (const [id,book] of archive.days.get(day)??[]) {
      if (entries.has(id) || !available(id)) continue;
      const facts={...projectMetrics(book,metricSnapshots.get(id)),pairs:[],candidates:[]};
      ranked.set(id,facts);
      lastIssue.set(id,facts);
    }
    if (day===archive.latest) for (const [id,book] of archive.pending) {
      if (!entries.has(id) && available(id)) pending.set(id,projectMetrics(book,metricSnapshots.get(id)));
    }
    for (const [id,entry] of entries) {
      const {book:b,editions,restricted} = entry;
      if (!ordinary(b) || !visible(b) || restricted) continue;
      const reason = reasonFor(entry,id);
      const old = archive.first.get(id), live = first.get(id);
      const record = old && old.rankedAt<=endOf(date) && old.rankedAt<(live?.rankedAt??Infinity) &&
        !(old.backfilled && live && !live.backfilled && live.legacyAdmission) ? old : live;
      const keepRank=rankable(reason) || (entry.previousRank===true && reason==='book_facts');
      if (keepRank && !record) continue;
      const facts = {...b,...bands(b),pairs:[],candidates:[],hasPair:false,eligible:!reason,ranked:keepRank,
        editionPending:editionPending(reason),reviewReason:reason,
        // A metric-only update makes the edition live. Preserve the same checked negative
        // used at reserve time, but only while those verified live-action dramas remain.
        ...(b.archived && oldLiveWithoutAI(b,editions) && {hasAI:false}),
        ...(ctx.fanqieArchive && {archived:!!entry.archiveReview}),
        rankDate:date,rankedAt:record?.rankedAt ?? null,rankBatch:record?.rankBatch ?? null,
        firstRankDate:record ? beijing(record.rankedAt) : null,...(record?.backfilled && {backfilled:true}),
        editions:editions ?? {bookId:id,total:null,knownCount:0,complete:false,status:'unknown',items:[]}};
      if (entry.archiveReview) {
        delete facts.hold;
        delete facts.missing;
      }
      if (reason) {
        const missing = editions?.total == null ? null : Math.max(0, editions.total - editions.items.length);
        pending.set(id, {...facts,hold:reason,missing,reviewBatch:entry.reviewBatch});
      }
      if (facts.ranked) ranked.set(id,facts);
    }
    // Pair evidence is dated separately. Resolve it once at the requested cutoff, before any search
    // or pagination, so a later retraction cannot be undone by picking an earlier, hotter day.
    if (final) {
      pairIndex(ranked, pending, relations);
      // Pair evidence is useful even when its explicit benchmark cannot be selected for production.
      // A verified preview can also be a benchmark. It never receives production eligibility here.
      // An ordinary original with missing book facts cannot supply a confirmed candidate summary.
      for (const pair of relations.values()) {
        const peer = entries.get(pair.originalId), candidate = ranked.get(pair.candidateId);
        if (!candidate || ranked.has(pair.originalId) || peer?.restricted ||
            !['reference','excluded','preview'].includes(peer?.book?.kind) || !visible(peer.book)) continue;
        candidate.pairs.push({...pair,original:summary({...peer.book,ranked:false})});
        candidate.hasPair=true;
      }
      for (const [id,b] of pending) outstanding.set(id,b);
    }
    // Review is a cutoff state. Joining it after the dated rankings prevents a resolved or later
    // hold from rewriting an earlier issue, supplying a first admission or qualifying a comparison.
    if (scope==='pending' && !final) return;
    const pool = scope === 'pending' ? pending : ranked;
    const matches = [...pool.values()].filter(book => {
      if (filter.bookId !== undefined && filter.bookId !== book.bookId) return false;
      if (batch && (scope === 'pending' ? book.reviewBatch ?? book.rankBatch ?? book.firstBatch : book.rankBatch) !== batch) return false;
      if (scope === 'current' && book.backfilled) return false;
      if (scope !== 'current' || batch) return true;
      if (!fromDate && archive.latest && current===archive.latestBatch) return book.firstRankDate===archive.latest;
      return fromDate ? beijing(book.rankedAt) === date : current !== null && book.rankBatch === current;
    });
    // Choose a peak before filtering. The most recent facts in range govern all book filters.
    for (const book of matches) {
      const previous = selected.get(book.bookId);
      if (!previous || scope === 'pending' || compare(book,previous) <= 0) selected.set(book.bookId,book);
    }
    if (scope==='all' && final) for (const [id,book] of pending) {
      if (filter.bookId!==undefined && filter.bookId!==id) continue;
      if (batch && (book.reviewBatch??book.rankBatch??book.firstBatch)!==batch) continue;
      // Keep an admitted book's best day. A failed admission must show only its current review
      // facts, even if the book once had an older, hotter qualifying observation.
      if (!book.ranked || !selected.has(id)) selected.set(id,book);
    }
  }

  // All-time and explicit ranges use the same selection. Only days with observations and the requested
  // start day need a snapshot. The latter also carries forward live facts from before the selected range.
  let date = null;
  if (!fromDate || fromDate <= beijing(ctx.now)) {
    const days = acrossDays ? [...archive.days.keys()].filter(d=>!fromDate || d>fromDate) : [];
    if (fromDate) days.unshift(fromDate);
    for (const {date:d,row} of timeline(observations(db,end),days)) {
      if (acrossDays && date && date!==d) snapshot(date);
      if (row) update(row);
      date = d;
    }
    snapshot(acrossDays && date ? date : beijing(ctx.now), true);
  }
  // Merge only after replay. Supplemental comparisons cannot create a book, an admission, a
  // production right, a drama or a confirmed link. Existing lead filters still honor decisions.
  if (archive.latestAt && !ctx.hasExam && leadRevision(end)) {
    const omitted=new Set(ctx.fanqieArchive.shelf.filter(b=>b.excl || b.mismatch).map(b=>b.key));
    for (const b of ctx.fanqieArchive.audit??[]) omitted.add(b.key);
    const identity=(id,title,author)=>{
      const live=entries.get(id);
      const book=live?.book??archive.history.get(id);
      if (!book || !available(id) || omitted.has(id) || live?.restricted || book.kind==='excluded' ||
        book.bookId!==id || book.title!==title || book.author!==author || !ctx.fanqieVisible(book) ||
        (!currentBooks.has(id) && !archive.history.has(id)) || identityConflict(book)) return;
      return book;
    };
    for (const p of addendum.leads) {
      const {candidateId,originalId,same,difference,hook}=p;
      const original=identity(originalId,p.originalTitle,p.originalAuthor);
      const candidate=identity(candidateId,p.candidateTitle,p.candidateAuthor);
      if (original?.tier!=='精品' || (!ordinary(original) && original.kind!=='reference') ||
        !ordinary(candidate) || candidate.tier!=='潜力' || reviewed.has(candidateId+'/'+originalId)) continue;
      const rows=archive.leads.get(originalId)??[];
      if (rows.some(row=>row.candidateId===candidateId)) continue;
      archive.leads.set(originalId,[...rows,{status:'unverified',originalId,candidateId,
        recommendedAt:addendum.at,recommendedDate:addendum.date,
        source:addendum.issue+' '+addendum.time+' · 第 '+p.number+' 组',same,difference,hook,
        candidate:{...summary(candidate),finished:candidate.finished,ranked:false,eligible:false,verified:false}}]);
    }
  }
  projectPairLeads(ctx,end,archive,entries,atEnd,available,identityConflict);
  const matched = [];
  for (const [id,book] of selected) {
    const latest = entries.get(id), review=outstanding.get(id);
    if (latest && (latest.restricted || !ordinary(latest.book) || !visible(latest.book))) continue;
    if (review && !review.ranked && book!==review) continue;
    if (latest && !atEnd.has(id) && !review) continue;
    const linked = atEnd.get(id);
    const cutoff = review ?? linked ?? lastIssue.get(id) ?? book;
    // A legacy shelf hold changes coverage without certifying a replacement rights record.
    // Keep the last verified issue when available, and continue to block production on the hold.
    const facts = cutoff.historical && cutoff.ranked && !cutoff.verified
      ? lastIssue.get(id) ?? cutoff : linked ?? cutoff;
    if (opts.forProduction!==undefined && opts.forProduction!==(cutoff.eligible===true)) continue;
    if (opts.tripleZero!==undefined && opts.tripleZero!==(facts.picked===0 && facts.listed===0 && facts.adapting===0)) continue;
    const ed = cutoff.editions;
    const newer = ed.checkedAt!==book.editions.checkedAt || ed.revision!==book.editions.revision;
    const pairs = linked?.pairs ?? [], candidates = linked?.candidates ?? [];
    // Original-table suggestions can be newer than this book's highest-ranked issue. Once reviewed,
    // even a rejection takes precedence over an older suggestion. They never satisfy hasPair or admission.
    const candidateLeads = leadsFor(id);
    const confirmedCount=candidates.length, leadCount=candidateLeads.length;
    const hasLead=confirmedCount>0 || leadCount>0;
    if (opts.hasLead !== undefined && opts.hasLead !== hasLead) continue;
    if (hasCandidates !== undefined && hasCandidates !== (candidates.length > 0)) continue;
    if (hasPair !== undefined && hasPair !== (pairs.length > 0)) continue;
    // Never replay today's catalog into yesterday's results. Both observations came through
    // this request's dated, viewer-filtered replay. Only performance comes from the peak.
    const selection=oldLiveSelection(cutoff,ed);
    const direction=selectionDirection(facts,ed,selection,directionSources.get(id));
    if (opts.genre !== undefined && opts.genre!==direction) continue;
    const row={...facts,bookDate:facts.checkedAt ? beijing(facts.checkedAt) : null,direction,
      rankDate:book.rankDate,rankReaders:book.readers??null,editions:book.editions,novelHit:book.novelHit,
      pairs,candidates,hasPair:pairs.length > 0,hasCandidates:confirmedCount>0,hasLead,confirmedCount,leadCount,
      oldLiveNoAI:selection.oldLiveNoAI || (book.archived===true && cutoff.archived===true && !cutoff.oldLive && oldLiveWithoutAI(book,ed)),
      oldLiveQualified:selection.oldLiveQualified,eligible:cutoff.eligible,
      editionPending:cutoff.editionPending,reviewReason:cutoff.reviewReason,
      seasonGap:ed.items.some(d=>d.seasons===1 && d.stalled===true)?true:cutoff.seasonGap??null,
      reviewOnly:!!review && !review.ranked,
      ...(review && {hold:review.hold,missing:review.missing}),
      ...(newer && {currentEditions:ed}),
      ...((ctx.fanqieArchive || leadCount) && {candidateLeads})};
    const visibleRow=opts.countOnly?row:withTitles(ctx,row,throughDay);
    if (!matchesBook || matchesBook(visibleRow)) matched.push(visibleRow);
  }
  const result = filterCatalogBooks(matched,facets,b=>b.oldLiveQualified);
  if (sort === 'popularity') result.sort(compare);
  // Reference works can inform the comparison tab, never the ranking or reserve eligibility.
  // Never expose the internal reason for an exclusion, or a later day's data in a historical view.
  if (opts.benchmarks && (!fromDate || fromDate<=beijing(end))) {
    const references=new Map(), rankedIds=new Set(result.map(b=>b.bookId));
    const ids=new Set([...archive.leads.keys(),...[...relations.values()].map(p=>p.originalId)]);
    for (const id of ids) {
      if (rankedIds.has(id) || !available(id)) continue;
      const entry=entries.get(id), previous=archive.history.get(id)??archive.leadAnchors.get(id);
      if (entry?.restricted || (entry?.book && !visible(entry.book))) continue;
      const base=entry?.book??previous;
      if (!base || !ctx.fanqieVisible(base)) continue;
      const ed=entry?.editions??(!entry?.book?previous?.editions:null)??{items:[],total:null,knownCount:0};
      const candidateLeads=leadsFor(id);
      references.set(id,{...summary(base),kind:'reference',eligible:false,ranked:false,
        ...(base.historicalOnly && {historicalOnly:true,verified:false}),
        finished:base.finished,checkedAt:base.checkedAt,novelHit:base.novelHit,
        editions:ed,candidateLeads,candidates:[],pairs:[]});
    }
    const peers=new Map(outstanding);
    for (const [id,b] of atEnd) peers.set(id,{...b,pairs:[]});
    pairIndex(references,peers,relations);
    for (const b of references.values()) if (b.candidates.length||b.candidateLeads.length) {
      opts.benchmarks.push(reviewedBook(withTitles(ctx,{...b,...bands(b),
        hasLead:true,hasCandidates:b.candidates.length>0,hasPair:false,
        confirmedCount:b.candidates.length,leadCount:b.candidateLeads.length},throughDay)));
    }
  }
  return {result,current};
}

// The optional table is absent when comparing a not-yet-activated build to the old
// read-only database. An unsuccessful lookup alone must never bind a book identity.
function archiveIdentities(db) {
  let identities;
  function lookup(bookId) {
    if (!identities) {
      identities=new Map();
      if (db.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name='fanqie_archive_edition_books'").get()) {
        for (const row of db.prepare('SELECT book_id,title,author,review_revision FROM fanqie_archive_edition_books WHERE review_revision>0').iterate()) {
          identities.set(row.book_id,row);
        }
      }
    }
    return identities.get(bookId);
  }
  const conflicts=book=>{
    const prior=lookup(book.bookId);
    return !!prior && (prior.title!==book.title || prior.author!==book.author);
  };
  return Object.assign(conflicts,{reviewed:(id,revision)=>!!revision && lookup(id)?.review_revision===revision});
}

/**
 * Resolve the active archive once per request. A metadata-only update must not shadow its dramas.
 * @param {object} ctx Authorized console context, with the current book visibility filter.
 * @returns {Function} Lazy reader for the private issue and the current SQLite revision.
 */
export function archiveResolver(ctx) {
  let projection;
  const identityConflict=archiveIdentities(ctx.state);
  const archivedBook = bookId=>{
    if (!ctx.fanqieArchive) return;
    projection??=boardArchive(ctx,ctx.now,orderDrama,incomplete);
    if (projection.blocked.has(bookId)) return;
    const source = projection.history.get(bookId);
    const row=projectMetrics(projection.days.get(projection.latest)?.get(bookId) ?? source,source);
    if (row && ctx.fanqieVisible(row)) return {...row,...projection.first.get(bookId),archivedRanked:projection.first.has(bookId)};
  };
  // A visible hold in the current issue is a real book even before its first live publication.
  // Do not accept arbitrary ids, old search hits, preview-only works or excluded references.
  const pendingBook=bookId=>{
    if (!ctx.fanqieArchive) return;
    projection??=boardArchive(ctx,ctx.now,orderDrama,incomplete);
    const row=projectMetrics(projection.pending.get(bookId),projection.history.get(bookId));
    if (ordinary(row) && !projection.blocked.has(bookId) && ctx.fanqieVisible(row) && !identityConflict(row)) return row;
  };
  const resolve=(bookId,stored)=>{
    if (!ctx.fanqieArchive) return stored;
    if (stored?.revision && stored.origin!=='archive') {
      // Only an earlier archive repair can yield to a later, fully verified issue of
      // the exact same book. Any post-registration update owns its version outright.
      if (!identityConflict.reviewed(bookId,stored.revision)) return stored;
      const newer=archivedBook(bookId);
      if (!newer?.eligible || !newer.verified || !newer.editions?.complete || identityConflict(newer) ||
        !(newer.editions.checkedAt>stored.checkedAt) ||
        stored.items.some(item=>item.observedAt>=newer.editions.checkedAt)) return stored;
      const ed=observedEditions(ctx,newer);
      return ed ? {...ed,revision:stored.revision} : stored;
    }
    projection??=boardArchive(ctx,ctx.now,orderDrama,incomplete);
    const raw=ctx.state.prepare('SELECT data FROM fanqie_books WHERE book_id=?').get(bookId);
    if (!raw) return observedEditions(ctx,pendingBook(bookId),stored);
    const book=JSON.parse(raw.data);
    if (!ctx.fanqieVisible(book)) return stored;
    return observedEditions(ctx,archiveObservation(projection,book,ctx.now),stored);
  };
  return Object.assign(resolve,{archivedBook,pendingBook,identityConflict,reviewed:identityConflict.reviewed});
}

/**
 * Read the combined book list, new admissions, a manager's pending list or historical records.
 * @param {object} ctx Current signed-in console request after its viewer and visibility checks.
 * @param {object} [args] Optional Beijing dates and filters. Current defaults to zero listings first,
 *   then readers descending. All and pending default to popularity. A genre filter uses direction.
 *   hasLead includes confirmed candidates and unresolved recommendations. hasCandidates counts only confirmed pairs.
 * @param {object[]} [benchmarks] Internal side output used by the authenticated page and reference query.
 * @returns {object} Visible counts before pagination and one row per book. Book fields and filters use
 *   the latest visible facts through the cutoff. rankDate, rankReaders, novelHit and editions retain
 *   the peak observation. currentEditions supplies the cutoff evidence when it differs. Verified
 * aliases, when present, use the same cutoff and visibility as the title search. Only a
 *   row's ranked and eligible flags establish admission and current production readiness.
 */
export function boardList(ctx,args={},benchmarks) {
  if (!args || typeof args !== 'object' || Array.isArray(args)) invalid();
  if (args.scope==='benchmarks') {
    // Resolve the visible anchor set before applying filters. A filtered-out main-list book
    // must never reappear as a supplemental benchmark. References never affect rank totals.
    const {scope,...query}=args;
    const opts=options(query);
    const {offset,limit,fromDate,toDate,filter,sort,hasLead,hasCandidates}=opts;
    if (opts.batch || [opts.genre,opts.tripleZero,opts.forProduction,query.bookIds].some(v=>v!==undefined)) invalid();
    const anchors=[];
    boardList(ctx,{...(fromDate && {fromDate,toDate}),limit:1},anchors);
    const {q,bookId,...facets}=filter;
    const match=bookSearch(q,true);
    const books=filterCatalogBooks(anchors,facets,()=>false).filter(b=>
      (!match || match(b)) && (!bookId || b.bookId===bookId) &&
      (hasCandidates===undefined || b.hasCandidates===hasCandidates) &&
      (hasLead===undefined || b.hasLead===hasLead));
    if (sort==='popularity') books.sort(compare);
    return {view:scope,ranked:false,total:books.length,offset,limit,sort,
      ...(fromDate && {fromDate,toDate}),items:books.slice(offset,offset+limit)};
  }
  if (['history','reference','excluded'].includes(args.scope) || args.kind === 'preview' && !args.scope) {
    if ([args.genre,args.tripleZero,args.hasLead,args.forProduction].some(v=>v!==undefined)) invalid();
    const history = args.scope === 'history' || args.scope === undefined;
    // Catalog search alone cannot see a later verified title or an archived adaptation.
    // Validate q here but apply it only after resolving the visible books and their editions.
    const {q,...query}=history?{...args,scope:'all'}:args;
    if (q!==undefined) filterCatalogBooks([],{q});
    // The original registration tag alone cannot establish the threshold. Apply it
    // with the visible production list, after merging the archive but before paging.
    const selectLive=query.kind==='oldLive';
    if (selectLive) delete query.kind;
    const page=catalogList(ctx,query);
    const resolve=ctx.fanqieArchive && (ctx.fanqieBaseline??archiveResolver(ctx));
    const matches=bookSearch(q,true);
    const projectEditions = editionProjection(ctx);
    const issueDay=query.batch && page.batches.find(b=>b.batch===query.batch && b.historical)?.sourceDate;
    function project(row) {
      const book=withTitles(ctx,row,query.batch && row.historical ? issueDay??row.sourceDate : undefined);
      if (!resolve && (book.historical || !ordinary(book) && !(selectLive && book.oldLive))) return book;
      if (book.historical) {
        // A dated issue keeps only its own observations. An unbatched, title-only legacy
        // record can share the exact id of a newer public shelf without gaining its rights.
        if (query.batch) return book;
        const pending=resolve.pendingBook?.(book.bookId);
        if (pending) {
          const saved=readEditions(ctx.state,book.bookId);
          if (saved.revision) return {...book,editions:projectEditions(saved)};
        }
        if (book.editions && !selectLive) return book;
        const newer=pending??resolve.archivedBook?.(book.bookId);
        if (!newer?.editions || newer.bookId!==book.bookId || !ordinary(newer) || resolve.identityConflict?.(newer) ||
          book.author && newer.author && book.author!==newer.author) return book;
        return {...book,editions:newer.editions,...selectLive && {oldLive:newer.oldLive,archived:newer.archived}};
      }
      const saved=readEditions(ctx.state,book.bookId);
      const editions=projectEditions(resolve ? resolve(book.bookId,saved) : saved);
      if (!book.eligible) return {...book,editions};
      const reviewReason=incomplete(book,editions);
      return {...book,editions,eligible:!reviewReason,reviewReason,editionPending:editionPending(reviewReason)};
    }
    const search=matches || selectLive ? rows=>{
      const projected=rows.map(project);
      const filtered=matches?projected.filter(matches):projected;
      if (!selectLive) return filtered;
      return filtered.map(book=>({...book,...oldLiveSelection(book,book.editions)})).filter(b=>b.oldLiveQualified);
    } : undefined;
    const combined=withArchiveHistory(ctx,query,page,orderDrama,incomplete,search);
    if (!search) combined.items=combined.items.map(project);
    combined.items=combined.items.map(reviewedBook);
    return {...combined,view:history?'history':args.scope,ranked:false};
  }
  const opts = options(args);
  if (benchmarks && opts.scope==='all' && !opts.offset) opts.benchmarks=benchmarks;
  if (opts.scope === 'pending' && !manages(ctx.scope)) reject('forbidden','当前账号没有维护权限。',403);
  const {result,current} = ranking(ctx,opts);
  const {scope,batch,offset,limit,fromDate,toDate,sort} = opts;
  return {view:scope,ranked:scope!=='pending',batch:batch ?? (scope==='current' && !fromDate ? current : null),
    ...(fromDate && {fromDate,toDate}),sort,offset,limit,total:result.length,
    zeroListed:result.filter(b=>b.listed===0).length,unknownListed:result.filter(b=>b.listed==null).length,
    dramaCount:new Set(result.flatMap(b=>(b.currentEditions??b.editions).items.map(d=>d.dramaId))).size,
    items:result.slice(offset,offset+limit).map(book=>book.reviewOnly?reviewBook(book):reviewedBook(book))};
}

function reviewedBook(book) {
  return {...book, ...book.editions && {editions:reviewedEditions(book.editions)},
    ...book.currentEditions && {currentEditions:reviewedEditions(book.currentEditions)}};
}

// A member can read public edition facts without learning the original search text, source notes,
// private batch names or task data. The compact drama list remains available to older web clients.
function reviewBook(b) {
  const {bookId,title,author,kind,tier,words,readers,topic,listed,picked,adapting,finished,genre,coverUrl,url,
    checkedAt,sourceDate,bookDate,direction,rankDate,rankReaders,firstRankDate,rankedAt,verified,ranked,eligible,editionPending,reviewReason,
    reviewOnly,backfilled,archived,historical,readerBand,length,hasPair,hasCandidates,hasLead,confirmedCount,leadCount,seasonGap,
    hold,missing,editions:ed,pairs,candidates,candidateLeads=[],novelHit,oldLive,oldLiveNoAI,oldLiveQualified}=b;
  const items=reviewedEditions(ed).items.map(({dramaId,title,format,mediaType,episodes,relation,coverUrl,url,observedAt,season,titleSeason,seasons,uncheckedAI,
    reviewReason,favoritesExact,
    release,updated,seasonEvidence,stalled,heat,plays,favorites,dramaHit})=>({bookId,dramaId,title,format,...mediaType && {mediaType},
      episodes,relation,coverUrl,url,observedAt,season,titleSeason,seasons,uncheckedAI,release,updated,seasonEvidence,stalled,heat,plays,
      favorites,dramaHit,reviewReason,favoritesExact}));
  const dramas=items.map(({dramaId,title,format,mediaType,episodes})=>({dramaId,title,format,...mediaType && {mediaType},episodes}));
  const total=ed.total??null, noMatch=exactMiss(b,ed);
  const editions={bookId,items,total,knownCount:items.length,complete:ed.complete,status:ed.status,
    coverage:ed.coverage,checkedAt:ed.checkedAt??null,observedAt:ed.observedAt??ed.checkedAt??null};
  return {bookId,title,...b.aliases?.length && {aliases:b.aliases},author,kind,tier,words,readers,topic,listed,picked,adapting,finished,genre,coverUrl,url,
    checkedAt,sourceDate,bookDate,direction,rankDate,rankReaders,firstRankDate,rankedAt,verified,ranked,eligible,editionPending,reviewReason,
    reviewOnly,backfilled,archived,historical,readerBand,length,hasPair,hasCandidates,hasLead,confirmedCount,leadCount,seasonGap,
    hold,missing,editions,pairs,candidates,candidateLeads,novelHit,oldLive,oldLiveNoAI,oldLiveQualified,
    ...(b.metricCheckedAt && {metricCheckedAt:b.metricCheckedAt,readersAt:b.readersAt,wordsAt:b.fieldDates?.words}),
    ...(b.novelRanking && {novelRanking:b.novelRanking}),
    known:items.length||(total===null?null:0),total,dramas,noMatch};
}

/**
 * Project only the review facts a signed-in reader may see. The managed catalog
 * operation still checks its own scope. No source notes or task records leave here.
 * @param {object} ctx Current viewer after the web identity and visibility checks.
 * @param {boolean} countOnly Return the count without constructing a second list for the first paint.
 * @returns {number|object} Visible count or read-only pending rows for the web list.
 */
export function pendingForReview(ctx,countOnly=false) {
  const {result}=ranking(ctx,{...options({scope:'pending'}),countOnly});
  if (countOnly) return result.length;
  const items=result.map(reviewBook);
  return {total:items.length,items};
}
