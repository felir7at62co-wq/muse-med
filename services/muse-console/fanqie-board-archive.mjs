/** Read-only daily Fanqie issues. Archive records never create live books, confirmed pairs or reservations. */
import {adxDay} from './fanqie-date.mjs';
import {bands,filterCatalogBooks,hasBookIdentity} from './fanqie-catalog-rules.mjs';
import {catalogList} from './fanqie-catalog.mjs';
import {overlayShelfMetrics} from './fanqie-metrics.mjs';
import {isDramaEdition} from './fanqie-editions-facts.mjs';
import {productionPending, productionReason, seasonNumber} from './fanqie-production.mjs';

const kinds = new Set(['long','short','old']);
const topics = new Set(['锦鲤萌宝','做饭美食类','肥妻逆袭','年代甜宠糙汉军官','穿梭两界带全家致富','年代打猎宠妻系统空间','都市甜宠/萌宝寻亲']);
const aliases = {'穿梭两界':'穿梭两界带全家致富','年代甜宠 · 随军':'年代甜宠糙汉军官',
  '年代 · 糙汉军官':'年代甜宠糙汉军官','年代甜宠糙汉':'年代甜宠糙汉军官','年代打猎＋萌宝':'年代打猎宠妻系统空间'};
const count = n => Number.isSafeInteger(n) && n >= 0;
const text = s => typeof s === 'string' && s.trim() && s.length <= 1000 && !/[\p{Cc}]/u.test(s) ? s : null;
const bookId = id => typeof id === 'string' && /^\d{19}$/.test(id);
const dramaId = id => typeof id === 'string' && /^\d{18,20}$/.test(id);
const hit = evidence => text(evidence?.origin) && text(evidence?.item)
  ? {origin:evidence.origin,item:evidence.item} : null;
const batch = issue => 'history-v2-'+issue.date+'-'+issue.idx;
const instant = e => adxDay(e?.date) && /^(?:[01]\d|2[0-3]):[0-5]\d$/.test(e.time)
  ? Date.parse(e.date+'T'+e.time+':00+08:00') : NaN;

function quantity(value) {
  if (count(value)) return value;
  const s = typeof value === 'string' ? value.replace(/[,\s]/g,'') : '';
  if (!/^\d+(?:\.\d+)?[万亿]?$/.test(s)) return null;
  const n = Math.round(Number.parseFloat(s)*(s.endsWith('万') ? 10000 : s.endsWith('亿') ? 100000000 : 1));
  return count(n) ? n : null;
}

// Unit abbreviations are display values. Only raw integers or exact thousands groups are evidence.
function exactCount(value) {
  return count(value) || typeof value==='string' && /^(?:\d+|\d{1,3}(?:,\d{3})+)$/u.test(value.trim()) && quantity(value)!==null;
}

// Supplemental credits belong to the published shelf. A drama id alone is insufficient if it
// appears under two originals, or if the shelf cannot identify it in the current issue.
function currentCredits(archive,issue) {
  const result=new Map(), owners=new Map();
  if (!archive.credits) return result;
  for (const b of [...archive.shelf,...archive.pairs,...Object.values(archive.daily.daily).flat()]) {
    for (const d of b.dr??[]) {
      if (!dramaId(d?.id) || !archive.credits[d.id]) continue;
      if (!owners.has(d.id)) owners.set(d.id,b.key);
      else if (owners.get(d.id)!==b.key) owners.set(d.id,null);
    }
  }
  for (const b of archive.shelf) {
    if (!bookId(b.key) || !issue.items?.[b.key] || !Array.isArray(b.dr)) continue;
    for (const d of b.dr) {
      if (owners.get(d?.id)!==b.key || !text(d.name)) continue;
      const credit=archive.credits[d.id];
      if (credit.bookId!=null && credit.bookId!==b.key || credit.dramaId!=null && credit.dramaId!==d.id ||
        credit.release!=null && (!adxDay(credit.release) || credit.release>issue.date)) continue;
      result.set(d.id,{bookId:b.key,title:d.name,credit});
    }
  }
  return result;
}

function version(d, id, at, supplements) {
  if (!dramaId(d?.id) || !text(d.name)) return null;
  const link = ['https://hongguoduanju.com/detail?series_id=','https://novelquickapp.com/detail?series_id=',
    'https://www.hongguoduanju.com/play/'].some(prefix=>d.link===prefix+d.id);
  const extra=supplements?.get(d.id);
  const credit=link && extra?.bookId===id && extra.title===d.name ? extra.credit : null;
  if (credit && (!credit.form || !d.form || credit.form===d.form)) {
    d={...d,form:d.form||credit.form,release:d.release||credit.release,titleSeason:d.titleSeason||credit.titleSeason,
      stalled:d.stalled??credit.stalled,uncheckedAI:d.uncheckedAI??credit.uncheckedAI};
  }
  const form = d.form === '真人' ? '真人剧' : ['漫剧/AI剧','AI剧/漫剧(未区分)'].includes(d.form) ? '漫剧或AI剧' : d.form;
  const format = form === 'AI真人' ? '仿真人' : text(form);
  // A season in a title is a hint. Only explicit season metadata can prove a pause or exclusion.
  const season = text(d.season);
  const titleSeason = text(d.titleSeason) && d.name.includes(d.titleSeason) ? d.titleSeason : null;
  const seasons = seasonNumber(d.seasons) ?? seasonNumber(d.season);
  return {bookId:id,dramaId:d.id,title:d.name,format,...Object.hasOwn(d,'mediaType') && {mediaType:d.mediaType},
    relation:'novel.book_id',observedAt:at,
    url:link ? 'https://hongguoduanju.com/detail?series_id='+d.id : null,
    sourceUrl:link ? d.link : null,episodes:count(d.n) && d.n>0 ? d.n : null,
    season,titleSeason,seasons,release:adxDay(d.release) ? d.release : null,
    updated:adxDay(d.updated) ? d.updated : null,seasonEvidence:text(d.seasonEvidence)??season,
    stalled:d.stalled===false?false:d.stalled===true && seasons===1?true:null,
    uncheckedAI:format==='真人剧' && d.uncheckedAI===true,
    heat:quantity(d.heat),plays:quantity(d.plays),favorites:quantity(d.saved),favoritesExact:exactCount(d.saved),dramaHit:hit(d.dramaHit)};
}

function metadata(b) {
  const kind = b.type==='watch' ? 'preview' : b.type==='ref'||b.type==='lead' ? 'reference' : b.count<=70000 ? 'short' : 'main';
  return {bookId:b.key,title:text(b.title),author:text(b.author),kind,oldLive:b.type==='old',
    words:count(b.count)?b.count:null,readers:count(b.r)?b.r:null,readersDisplay:text(b.read),wordsDisplay:text(b.words),
    tier:text(b.ip),topic:aliases[b.topic]??text(b.topic),finished:b.finished===true,
    picked:count(b.choice)?b.choice:null,listed:count(b.on)?b.on:null,adapting:count(b.shoot)?b.shoot:null,
    url:'https://fanqienovel.com/page/'+b.key,genre:text(b.genre),novelHit:hit(b.novelHit)};
}

function editions(b, at, order, supplements, verifyIssue) {
  const rows = [], rejected = new Set();
  for (const d of b.dr) {
    const row=version(d,b.key,at,supplements);
    if (!row) continue;
    // Inspect upstream type hints before projecting public archive fields or picking the hottest duplicate.
    if (!isDramaEdition({...d,...row},b.key)) rejected.add(row.dramaId);
    rows.push(row);
  }
  const unique = new Map();
  for (const d of rows.sort(order)) if (!unique.has(d.dramaId)) unique.set(d.dramaId,d);
  const items = [...unique.values()];
  // Older exports used 0 as a placeholder for missing coverage. Only a verified
  // empty result can state that a book has no adaptations.
  const knownZero = b.hg === 0 && b.zeroConfirmed === true && b.dr.length === 0;
  const complete=!!verifyIssue;
  const total = count(b.hg) && (b.hg > 0 || knownZero) ? b.hg : null;
  const coverage=total!==null?'book':items.length?'details':'unknown';
  const original={bookId:b.key,checkedAt:at,coverage,complete,total,knownCount:items.length,items,
    status:complete?'complete':total===null?'unknown':'partial',revision:0};
  // Validate the entire issue first. Removing a row must not turn missing links, duplicate
  // ids or incomplete source evidence into a previously verified historical admission.
  if (verifyIssue && !verifyIssue(original)) return null;
  if (!rejected.size) return original;
  const videos=items.filter(d=>!rejected.has(d.dramaId));
  return {...original,items:videos,knownCount:videos.length,total:null,complete:false,
    coverage:videos.length?'details':'unknown',status:videos.length?'partial':'unknown'};
}

// Older shelves omit the issue index. Only a matching dated record can establish that
// a newly excluded production belongs to the same previously admitted book.
function currentPhotorealMatch(b,ed,last,daily,days,order) {
  if (b.idx!=null || b.mismatch || !text(b.author)) return false;
  const sameBook=book=>book?.title===b.title && book.author===b.author;
  if (![...days.values()].some(books=>sameBook(books.get(b.key)))) return false;
  const records=(daily.daily[last.date]??[]).filter(row=>row.key===b.key && row.idx===last.idx);
  const [record]=records;
  if (records.length!==1 || !sameBook(record) || record.issuer!==true || record.mismatch ||
      record.firstVerified!==daily.firstProof?.[b.key] || !Array.isArray(record.dr)) return false;
  const dated=editions(record,instant(last),order);
  return dated.items.some(d=>d.format==='仿真人' && d.seasons>=2 && d.url &&
    ed.items.some(s=>s.dramaId===d.dramaId && s.title===d.title && s.format===d.format && s.seasons===d.seasons));
}

// Only an exact same-issue rights record can admit a new archived title. Neither a source-table
// suggestion nor a later IP tier alone proves who owns the copyright.
function rightsMatch(b,c,original,p) {
  return p?.owner==='番茄小说' && p.rights===b.ip && p.batch===c.current && p.book===b.key &&
    original?.new===true && !original.excl && original.finished===true && original.ip===b.ip &&
    c.record[b.key]===c.current && c.first[b.key]===c.current &&
    Array.isArray(p.copyright) && p.copyright.length===3 &&
    [b.choice,b.shoot,b.on].every((n,i)=>count(n) && n===p.copyright[i]);
}

// Complete archived observations still require matching evidence for every drama.
function proofMatches(b, archive, shelf) {
  const {chronicle:c,daily} = archive;
  if (b.idx !== c.current) return true;
  if (daily.holds?.[b.key]) return false;
  const p = c.proofs?.[b.key];
  if (!p) return b.firstVerified !== c.current;
  return p.checked===true && rightsMatch(b,c,shelf.get(b.key),p) && p.reasons?.length===0 &&
    p.hg===b.hg && Array.isArray(p.dramas) && p.dramas.length===b.hg &&
    b.dr.every(d=>p.dramas.includes(d.id)) && (b.hg ? !!text(p.linkedTitle) : p.zeroConfirmed===true);
}

function rankedBook(b, day, archive, shelf, end, order, incomplete, supplements) {
  const {chronicle:c,daily} = archive;
  const issue = c.events[b.idx], first = c.events[b.firstVerified];
  if (!bookId(b.key) || !kinds.has(b.type) || b.issuer!==true || b.mismatch || b.excl || b.two ||
    !Number.isInteger(b.idx) || issue?.date!==day || issue.idx!==b.idx || !(instant(issue)<=end) ||
    !['书单','短篇','老真人原著'].includes(issue.items?.[b.key]?.[0]) ||
    !Number.isInteger(b.firstVerified) || first?.idx!==b.firstVerified || !first.items?.[b.key] ||
    !(instant(first)<=instant(issue)) || daily.firstProof?.[b.key]!==b.firstVerified ||
    !count(b.hg) || !Array.isArray(b.dr) || b.dr.length!==b.hg || (!b.hg && b.zeroConfirmed!==true) ||
    !proofMatches(b,archive,shelf)) return null;
  const book = {...metadata(b),verified:true,copyright:'番茄小说'};
  const checkedAt=instant(issue), rankedAt=instant(first);
  if (!book.title || !topics.has(book.topic) || !['精品','潜力','典藏'].includes(book.tier)) return null;
  const ed=editions(b,checkedAt,order,b.idx===c.current?supplements:null,source=>{
    const reason=incomplete(book,source);
    return !reason || productionPending(reason);
  });
  if (!ed) return null;
  const reviewReason=ed.complete?productionReason(ed):'unknown_total';
  return {...book,...bands(book),archived:true,eligible:!reviewReason,ranked:true,editionPending:!!reviewReason,
    reviewReason,
    rankDate:day,rankedAt,rankBatch:batch(first),
    firstRankDate:first.date,issueIndex:issue.idx,sourceDate:day,source:text(issue.name),checkedAt,readersAt:checkedAt,
    readersStale:false,firstBatch:batch(first),firstAt:rankedAt,editions:ed,pairs:[],candidates:[],hasPair:false};
}

// The old export omits incomplete rows from daily.daily. Recover only the independently proven
// current cohort, and only for documented Hongguo gaps. Never infer admission from a shelf flag.
const coverageOnly = reasons => Array.isArray(reasons) && reasons.length > 0 && reasons.every(reason=>
  /^(?:红果(?:同书号)?(?:总数待核|待查|查询失败)|剧版缺 [1-9]\d* 部|剧版资料不全)$/.test(reason));

function heldAdmission(b,row,held,c,incomplete) {
  const p=c.proofs?.[b.key], issue=c.events[c.current], ed=row.editions;
  if (p?.checked!==false || !rightsMatch(b,c,b,p) || !coverageOnly(p.reasons) || !coverageOnly(held.why) ||
    issue?.idx!==c.current || !['书单','短篇','老真人原著'].includes(issue.items?.[b.key]?.[0]) ||
    b.issuer===false || b.mismatch || b.two || b.exhausted || b.consecutiveHit || b.finished!==true ||
    !hasBookIdentity(row) || !topics.has(row.topic) || !['精品','潜力','典藏'].includes(row.tier) ||
    row.readers<10000 || !row.words || (b.type==='short')!==(row.kind==='short') ||
    held.n!==ed.total || held.listed!==ed.knownCount || b.hg!==ed.total || p.hg!==ed.total ||
    !Array.isArray(p.dramas) || p.dramas.length!==ed.knownCount || ed.knownCount!==b.dr.length ||
    ed.items.some(d=>!p.dramas.includes(d.dramaId)) || ed.total!==null && ed.total<ed.knownCount) return;
  const book={...row,verified:true,copyright:'番茄小说'};
  const reason=incomplete(book,ed);
  if (!['unknown_total','incomplete_coverage','drama_facts'].includes(reason) && !productionPending(reason)) return;
  return {...book,historical:false,ranked:true,eligible:false,backfilled:true,editionPending:true,reviewReason:reason,issueIndex:issue.idx,
    firstRankDate:issue.date,rankDate:issue.date,rankedAt:row.checkedAt,rankBatch:batch(issue),
    firstAt:row.checkedAt,readersAt:row.checkedAt,readersStale:false};
}

/**
 * Apply a title or id block to every edition and alias, including books with no live database row.
 * @param {object} ctx Console request with the underlying viewer policy, before archive exclusions.
 * @param {object} archive Private dated corpus.
 * @returns {Set<string>} Book ids to remove before matching, projecting relationships or counting.
 */
export function archiveExclusions(ctx, archive) {
  const blocked = new Set();
  const inspect = (id, title, dramaId) => {
    if (bookId(id) && !ctx.fanqieVisible({bookId:id,title:text(title)??'',dramaId})) blocked.add(id);
  };
  for (const b of [...archive.shelf,...archive.pairs,...Object.values(archive.daily.daily).flat()]) {
    inspect(b.key,b.title);
    for (const d of b.dr??[]) inspect(b.key,d.name,d.id);
  }
  for (const [id,p] of Object.entries(archive.chronicle.proofs??{})) inspect(id,p.linkedTitle);
  for (const [id,title] of Object.entries(archive.chronicle.titles??{})) inspect(id,title);
  for (const e of archive.chronicle.events) for (const [id,title] of Object.entries(e.titles??{})) inspect(id,title);
  for (const row of archive.audit??[]) inspect(row.key,row.title);
  for (const edition of ctx.config?.fanqieHistory?.editions??[]) {
    for (const book of edition.books.values()) inspect(book.bookId,book.title);
  }
  if (ctx.hasExam) {
    for (const row of ctx.state.prepare('SELECT book_id,drama_id,titles FROM fanqie_edition_links').iterate()) {
      for (const title of JSON.parse(row.titles)) inspect(row.book_id,title,row.drama_id);
    }
  }
  return blocked;
}

// The chronicle stores a title index by first sighting, plus optional per-issue names.
// A later shelf or candidate row cannot supply an earlier title or any of its metadata.
function datedIdentity(c,event,id) {
  if (!event.items?.[id]?.length) return;
  const first=c.events[c.first?.[id]];
  const indexed=first && first.idx===c.first[id] && first.idx<=event.idx &&
    instant(first)<=instant(event) && first.items?.[id]?.length && first.first?.includes(id);
  const title=text(Object.hasOwn(event.titles??{},id) ? event.titles[id] : indexed ? c.titles?.[id] : null);
  if (title) return {bookId:id,title,kind:'reference',historicalOnly:true,ranked:false,eligible:false,verified:false};
}

// Before the full issue was published, only the dated pair itself and its two identities
// can be shown. The first-pair index must point to that exact directed relation.
function datedLeads(c,end,blocked,visible,anchors) {
  const result=new Map();
  for (const [key,idx] of Object.entries(c.firstPair??{})) {
    const [originalId,candidateId]=key.split('/');
    if (!bookId(originalId) || !bookId(candidateId) || key!==originalId+'/'+candidateId ||
        originalId===candidateId || blocked.has(originalId) || blocked.has(candidateId) ||
        !Number.isSafeInteger(idx) || idx<0 || idx>c.current) continue;
    const event=c.events[idx], at=instant(event);
    if (!(at<=end) || event.idx!==idx ||
        !event.pairs?.some(p=>p[0]===originalId && p[1]===candidateId)) continue;
    const original=datedIdentity(c,event,originalId), candidate=datedIdentity(c,event,candidateId);
    if (!original || !candidate || !visible(original) || !visible(candidate)) continue;
    if (!anchors.has(originalId) || at>anchors.get(originalId).checkedAt) anchors.set(originalId,{...original,checkedAt:at});
    const rows=result.get(originalId)??[];
    rows.push({status:'unverified',originalId,candidateId,recommendedAt:at,recommendedDate:event.date,
      historicalOnly:true,candidate});
    result.set(originalId,rows);
  }
  return result;
}

function leads(archive,end,blocked,hasExam) {
  const result = new Map(), seen = new Set(), c = archive.chronicle;
  for (const p of archive.pairs) {
    const key=p.anchorKey+'/'+p.key, event=c.events[c.firstPair?.[key]], at=instant(event);
    if (!bookId(p.key) || !bookId(p.anchorKey) || p.key===p.anchorKey || !text(p.title) ||
      blocked.has(p.key) || blocked.has(p.anchorKey) || seen.has(key) || !(at<=end) ||
      !event.pairs?.some(pair=>pair[0]===p.anchorKey && pair[1]===p.key)) continue;
    seen.add(key);
    const rows = result.get(p.anchorKey)??[];
    rows.push({status:'unverified',originalId:p.anchorKey,candidateId:p.key,recommendedAt:at,recommendedDate:event.date,
      candidate:{...metadata(p),ranked:false,eligible:false,verified:false},
      ...!hasExam && {same:text(p.same),hook:text(p.hook),trope:text(p.trope)}});
    result.set(p.anchorKey,rows);
  }
  return result;
}

/**
 * Project the viewer's dated observations and independent editorial suggestions. No archive yields empty maps.
 * @param {object} ctx Authenticated console request with an optional server-owned archive.
 * @param {number} end Inclusive server cutoff in milliseconds.
 * @param {Function} order Board ordering for a single production.
 * @param {Function} incomplete Shared verification checks for book and drama facts.
 * @returns {object} Visible daily snapshots, first admissions, pending rows, blocked ids and unverified leads.
 */
export function boardArchive(ctx,end,order,incomplete) {
  const archive=ctx.fanqieArchive;
  const days=new Map(),first=new Map(),pending=new Map(),history=new Map(),leadAnchors=new Map();
  if (!archive) return {days,first,pending,history,leadAnchors,blocked:new Set(),leads:new Map()};
  const {daily,chronicle:c}=archive, blocked=ctx.fanqieArchiveBlocked??archiveExclusions(ctx,archive);
  const shelf = new Map(archive.shelf.map(b=>[b.key,b]));
  const last = c.events[c.current], published = instant(last)<=end;
  const supplements=published?currentCredits(archive,last):null;
  for (const day of Object.keys(daily.daily).sort()) {
    if (!adxDay(day) || !(Date.parse(day+'T00:00:00+08:00')<=end)) continue;
    const books = new Map();
    for (const b of daily.daily[day]) {
      if (blocked.has(b.key)) continue;
      const book = rankedBook(b,day,archive,shelf,end,order,incomplete,supplements);
      if (!book || (book.readers<10000 && !first.has(b.key))) continue;
      if (!first.has(b.key)) first.set(b.key,{rankedAt:book.rankedAt,rankBatch:book.rankBatch});
      books.set(b.key,book);
      if (published && day===last.date && book.editionPending) {
        pending.set(b.key,{...book,hold:book.reviewReason,missing:book.editions.complete?0:null});
      }
    }
    days.set(day,books);
  }
  if (published) for (const [id,b] of shelf) {
    if (blocked.has(id) || !bookId(id) || !text(b.title) || !Array.isArray(b.dr)) continue;
    const issue = c.events[c.record[id]], checkedAt=instant(last);
    const book = metadata(b), ed=editions(b,checkedAt,order,supplements);
    const row = {...book,...bands(book),archived:true,historical:true,verified:false,ranked:false,eligible:false,
      editionPending:false,reviewReason:null,
      firstBatch:issue?batch(issue):null,sourceDate:last.date,source:text(last.name),checkedAt,
      hasPair:false,pairs:[],candidates:[],editions:ed};
    history.set(id,row);
    const held=daily.holds?.[id];
    if (!kinds.has(b.type) || b.excl || days.get(last.date)?.has(id)) continue;
    const prior=first.get(id), production=productionReason(ed);
    // A newly identified multi-season adaptation can remove a work from the latest
    // eligible issue. Do not let an older peak silently authorize it again.
    if (!held && !(prior && production && last.idx===c.current && last.items?.[id] &&
      (b.idx===c.current || production==='photoreal_series' && currentPhotorealMatch(b,ed,last,daily,days,order)))) continue;
    const admitted=held && heldAdmission(b,row,held,c,incomplete);
    if (admitted && !first.has(id) && days.has(last.date)) {
      first.set(id,{rankedAt:admitted.rankedAt,rankBatch:admitted.rankBatch,backfilled:true});
      days.get(last.date).set(id,admitted);
      pending.set(id,{...admitted,hold:admitted.reviewReason,missing:ed.total===null?null:ed.total-ed.knownCount});
      continue;
    }
    const hold=production==='photoreal_series'?production:
      ed.total===null?'unknown_total':ed.total!==ed.knownCount?'incomplete_coverage':
      held?.why?.includes('剧版资料不全')?'drama_facts':production??'archive_review';
    const reviewReason=production==='photoreal_series'?production:
      !topics.has(row.topic) || !hasBookIdentity(row) || !row.finished || !row.words || b.mismatch?'book_facts':
      !prior && row.readers!=null && row.readers<10000?'pair_needed':prior?hold:'archive_review';
    // Shelf holds are attested only by the last published issue. Its original registration
    // can be older and is not evidence that this hold existed then.
    const ranked=!!prior && reviewReason===hold && hold!=='photoreal_series';
    pending.set(id,{...row,hold,rankDate:last.date,editionPending:hold!=='archive_review' && hold!=='photoreal_series',
      reviewReason,ranked,reviewBatch:batch(last),
      ...(prior && {...prior,firstRankDate:c.events[daily.firstProof[id]].date}),
      missing:ed.total===null?null:Math.max(0,ed.total-ed.knownCount)});
  }
  // Keep raw dated issues immutable. Eligibility and first admission have already been computed.
  if (published) overlayShelfMetrics(ctx,end,history);
  const suggestions=published ? leads(archive,end,blocked,ctx.hasExam) :
    datedLeads(c,end,blocked,ctx.fanqieVisible,leadAnchors);
  return {days,first,pending,history,leadAnchors,blocked,leads:suggestions,
    latest:published?last.date:null,latestAt:published?instant(last):null,latestBatch:published?batch(last):null};
}

/**
 * Resolve the latest issue whose title and author still match the live book.
 * A shelf-only or held record supplies evidence, never complete coverage.
 * @param {object} archive A viewer-filtered boardArchive projection.
 * @param {object} book Registered facts for the same id.
 * @param {number} at Inclusive time cutoff, including during historical replay.
 * @returns {object|null} Matching private issue or null.
 */
export function archiveObservation(archive, book, at) {
  if (!book || !archive?.latest || archive.latestAt > at || archive.blocked.has(book.bookId)) return null;
  const row = archive.days.get(archive.latest)?.get(book.bookId) ?? archive.history.get(book.bookId);
  if (!row || row.checkedAt > at || row.title !== book.title ||
      (book.author && row.author && row.author !== book.author)) return null;
  return row;
}

/**
 * Project dated drama evidence without creating rows, revisions or artificial new observations.
 * Only an untouched archive copy may yield to a more recent issue. Live revisions, even a
 * verified zero or intentional withdrawal, always win over the original shelf.
 * @param {object} ctx Current console context.
 * @param {object} row The matching archive observation.
 * @param {object} [stored] A possible live edition revision for the book.
 * @returns {object|undefined} The current observation, preserving its storage revision.
 */
export function observedEditions(ctx, row, stored) {
  if (!row || stored?.revision && stored.origin !== 'archive') return stored;
  const ed=row.editions;
  if (!ed || !ed.items.length && ed.total===null || stored?.checkedAt>=ed.checkedAt) return stored;
  const linked=ctx.state.prepare('SELECT book_id FROM fanqie_edition_links WHERE drama_id=?');
  const seen=new Set();
  for (const d of ed.items) {
    const claim=linked.get(d.dramaId);
    if (d.bookId !== row.bookId || seen.has(d.dramaId) || claim && claim.book_id!==row.bookId) return stored;
    seen.add(d.dramaId);
  }
  return {...ed,revision:stored?.revision??0,source:'hongguo',origin:'archive',
    coverage:ed.total===null?'details':'book',totalAt:ed.total===null?null:ed.checkedAt,
    totalOrigin:ed.total===null?null:'archive',lastCompleteAt:ed.complete?ed.checkedAt:null,
    items:ed.items.map(item=>{
      const fields=Object.keys(item).filter(k=>item[k]!=null);
      return {...item,origin:'archive',observationMethod:'archive',
        fieldSources:Object.fromEntries(fields.map(k=>[k,k==='dramaHit'?item.dramaHit.origin:'archive'])),
        fieldDates:Object.fromEntries(fields.map(k=>[k,item.observedAt]))};
    })};
}

// A reason can name another work. Apply the same protection as the browser and
// withhold the archival review notes altogether while a private exam is active.
function excludedHistory(ctx,archive) {
  const rows = new Map();
  const {audit,chronicle} = ctx.fanqieArchive;
  const issue = chronicle.events[chronicle.current];
  if (ctx.hasExam || !(instant(issue)<=ctx.now)) return rows;
  for (const row of audit??[]) {
    const id = row.key, title = text(row.title), reason = text(row.why);
    if (!bookId(id) || !title || !reason || archive.blocked.has(id) || rows.has(id) ||
        !ctx.fanqieVisible({bookId:id,title})) continue;
    const topic = aliases[row.topic] ?? text(row.topic);
    const reading = text(row.reading);
    const book = {bookId:id,title,kind:'excluded',reason,topic:topics.has(topic)?topic:null,
      originalTopic:text(row.topic),source:text(issue.name),sourceDate:issue.date,sourceGroup:text(row.cat),
      readerEstimate:quantity(reading),readersDisplay:reading,readers:null,listed:null,
      picked:null,adapting:null,words:null,firstBatch:null,author:null,tier:null,
      archived:true,historical:true,verified:false,ranked:false,eligible:false,
      hasPair:false,pairs:[],candidates:[],url:'https://fanqienovel.com/page/'+id};
    const editions = archive.history.get(id)?.editions ?? {bookId:id,checkedAt:null,
      coverage:'unknown',total:null,knownCount:0,items:[],complete:false,status:'unknown',revision:0};
    rows.set(id,{...book,...bands(book),editions});
  }
  return rows;
}

function catalogRows(ctx,query) {
  const books=[];
  let page;
  do {
    page=catalogList(ctx,{...query,offset:books.length,limit:500});
    books.push(...page.items);
  } while (page.items.length && books.length<page.total);
  return {books,page};
}

function historyPage(page,books) {
  return {...page,total:books.length,items:books.slice(page.offset,page.offset+page.limit),
    zeroListed:books.filter(b=>b.listed===0).length,unknownListed:books.filter(b=>b.listed==null).length};
}

/**
 * Supplement an unbatched catalog request with archive-only records. The live catalog and old imported
 * editions win by identifier. These rows can explain a missing drama without granting reserve eligibility.
 * @param {object} ctx Authenticated console request.
 * @param {object} query Validated historical filters and pagination.
 * @param {object} page Existing catalog page with counts.
 * @param {Function} order Board order for productions.
 * @param {Function} incomplete Shared verification checks.
 * @param {Function} [search] Resolve and filter visible titles before slicing. Omit when no text was requested.
 * @returns {object} Filtered catalog, retaining the original pagination and batch metadata.
 */
export function withArchiveHistory(ctx,query,page,order,incomplete,search) {
  if (!ctx.fanqieArchive || query.batch) {
    if (!search) return page;
    const books=page.items.length===page.total?page.items:catalogRows(ctx,query).books;
    return historyPage(page,search(books));
  }
  const archive=boardArchive(ctx,ctx.now,order,incomplete);
  const occupied=new Set(ctx.state.prepare('SELECT book_id FROM fanqie_books').all().map(r=>r.book_id));
  const excluded = query.scope==='excluded';
  if (!excluded) for (const edition of ctx.config?.fanqieHistory?.editions??[]) {
    for (const id of edition.books.keys()) occupied.add(id);
  }
  const additions=[];
  const records = excluded ? excludedHistory(ctx,archive) : archive.history;
  for (const [id,b] of records) {
    if (occupied.has(id) || (query.bookId && query.bookId!==id) ||
        (query.bookIds && !query.bookIds.includes(id))) continue;
    if (!excluded && !query.bookId && ((query.scope==='reference')!==(b.kind==='reference'))) continue;
    additions.push(b);
  }
  const scoped = {...ctx,fanqieVisible:b=>!archive.blocked.has(b.bookId)&&ctx.fanqieVisible(b)};
  // Defer counter filters until a newer shelf observation replaces its V1 display value.
  const currentQuery = {...query};
  if (!excluded && ctx.config?.fanqieHistory) {
    delete currentQuery.readers;
    delete currentQuery.length;
  }
  const {books,page:current}=catalogRows(scoped,currentQuery);
  // A bookId lookup in the legacy catalog ignores scope. Do not describe a
  // re-admitted book as excluded or duplicate a live exclusion in the audit.
  // A V1 display-only snapshot may overlap a newer V2 shelf. Return the current V2 counter
  // evidence for an exact match; a named archive batch is still read untouched above.
  const currentBooks=excluded ? books.filter(b=>b.kind==='excluded') : books.map(book=>{
    const latest=book.historical && archive.history.get(book.bookId);
    return latest?.metricCheckedAt && latest.title===book.title && latest.author===book.author &&
      latest.kind===book.kind && latest.sourceDate>=book.sourceDate ? latest : book;
  });
  const all=filterCatalogBooks([...currentBooks,...additions],query);
  return historyPage({...current,offset:page.offset,limit:page.limit,
    hasReferences:current.hasReferences||[...archive.history.values()].some(b=>b.kind==='reference')},
    search?search(all):all);
}
