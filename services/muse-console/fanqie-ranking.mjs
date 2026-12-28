/** Authenticated ranking view. The web table and MCP select rows through the same boardList function. */
import {selectionEvidence,standingVersion} from './fanqie-evidence.mjs';
import {reviewedEditions} from './fanqie-production.mjs';
import {createHash} from 'node:crypto';
import {gzipSync} from 'node:zlib';
import {readFileSync} from 'node:fs';
import {readerContent} from './fanqie-reader.mjs';
import {archiveResolver,boardList,leadRevision,pendingForReview} from './fanqie-board.mjs';
import {catalogBooks,visibleCatalogBooks} from './fanqie-catalog.mjs';
import {adxDay} from './fanqie-date.mjs';
import {reject} from './fanqie-catalog-rules.mjs';
import {reserveTasksFor} from './fanqie-reserve.mjs';
import {mayPick} from './reserve.mjs';
import {visibleTask} from './fanqie-service.mjs';
import {visibleEditions,currentEditions} from './fanqie-editions.mjs';
import {aliasVersion,bookAliases} from './fanqie-aliases.mjs';
import {artworkVersion,firstCovers,grantedCovers,withCovers} from './fanqie-covers.mjs';

const dayOf = at => new Date(at + 28800000).toISOString().slice(0,10);
const hash = value => createHash('sha256').update(value).digest('hex').slice(0,24);
const archives = new WeakMap();

/**
 * Read a private data artifact beside the service, never a route or a client-supplied path.
 * Older installations without this artifact continue to serve their previous view.
 * @param {URL} location Optional file in a local test fixture.
 * @returns {object|null} Dated source records if this release carries them.
 */
export function loadRankingArchive(location = new URL('./fanqie-reference/snapshots.json',import.meta.url)) {
  let bytes;
  try {
    bytes = readFileSync(location);
  } catch (error) {
    if (error.code === 'ENOENT') return null;
    throw error;
  }
  const data = JSON.parse(bytes);
  const events = data?.chronicle?.events;
  if (!Array.isArray(data?.shelf) || !Array.isArray(data?.pairs) || !events?.length ||
      !events.every((e,i) => e.idx === i && adxDay(e.date)) || !events[data.chronicle.current] ||
      !data.daily?.daily || !Object.keys(data.daily.daily).every(adxDay) || !data.credits || !data.audit) {
    throw Error('Invalid Fanqie ranking archive');
  }
  archives.set(data,hash(bytes));
  return data;
}

function allPages(ctx,query,benchmarks) {
  const items = [];
  let page;
  do {
    page = boardList(ctx,{...query,limit:500,offset:items.length},benchmarks);
    items.push(...page.items);
  } while (page.items.length && items.length < page.total);
  return items;
}

/**
 * Invalidate private cached data when the reader or even one withheld work changes.
 * @param {object} ctx Current authenticated reader and visibility rules.
 * @param {object} archive Server-owned reference snapshot.
 * @returns {string} Opaque version shared by the document, covers and pending view.
 */
export function viewerVersion(ctx,archive) {
  if (!archives.has(archive)) archives.set(archive,hash(JSON.stringify(archive)));
  const held = ctx.hasExam && ctx.state.prepare(
    "SELECT id,hide,hold_json FROM exam_dramas WHERE opened_at IS NULL ORDER BY id"
  ).all();
  // Ordinary title updates only refresh rows. During an exam a new alias can seal an
  // already displayed work, so the old page and its covers must be invalidated too.
  return hash(JSON.stringify([archives.get(archive),artworkVersion,ctx.scope.role,ctx.me.id,ctx.config.fanqieIP,
    ctx.readsScripts,held,ctx.fanqieArchiveBlocked && [...ctx.fanqieArchiveBlocked].sort(),
    ...(ctx.hasExam ? [aliasVersion(ctx)] : [])]));
}

function versionOf(ctx,archiveVersion,fromDate,toDate) {
  const changes = ctx.state.prepare(`SELECT
    (SELECT max(seq) FROM fanqie_catalog_log) AS catalog,
    (SELECT max(rowid) FROM fanqie_edition_versions) AS editions,
    (SELECT sum(revision) FROM fanqie_reserves) AS picks,
    (SELECT group_concat(work_id) FROM (SELECT work_id FROM reserve_picks WHERE work_id LIKE 'fanqie:%' ORDER BY work_id)) AS previous`).get();
  // No name, session or raw database cursor is available to the client.
  const end=toDate ? Math.min(ctx.now,Date.parse(toDate+'T23:59:59.999+08:00')) : ctx.now;
  const {chronicle}=ctx.fanqieArchive;
  const issue=chronicle.events[chronicle.current];
  const published=Date.parse(issue.date+'T'+issue.time+':00+08:00')<=end;
  return hash(JSON.stringify(['selection-coverage-v9',standingVersion,leadRevision(end),archiveVersion,published,
    dayOf(ctx.now),fromDate,toDate,changes,aliasVersion(ctx)]));
}

function availableDays(ctx,archive) {
  const dates = new Set(Object.keys(archive.daily.daily));
  const live = ctx.state.prepare(`SELECT DISTINCT date(at/1000,'unixepoch','+8 hours') AS d FROM (
    SELECT at FROM fanqie_catalog_log WHERE at<=? AND (
      op IN ('book','pair') OR (op='metrics' AND json_extract(result,'$.applied')=1)
      OR (op='lead' AND subject IN ('pair','mixed') AND json_extract(result,'$.saved')>0
        AND EXISTS (SELECT 1 FROM json_each(result,'$.changes') changeRow
                    WHERE json_extract(changeRow.value,'$.leadType')='pair')))
    UNION ALL SELECT at FROM fanqie_edition_versions WHERE at<=? AND origin<>'archive'
  )`);
  for (const {d} of live.iterate(ctx.now,ctx.now)) if (adxDay(d)) dates.add(d);
  return [...dates].filter(d=>d<=dayOf(ctx.now)).sort();
}

// Date the two observations independently. A word-count refresh cannot renew an older
// readership number, reclassify the book, or be reported as a new copyright verification.
function trackingRow(book,titles,day) {
  const {bookId,title,author,kind,checkedAt,words,readers,genre,tier,topic,finished,picked,adapting,
    listed,url,coverUrl,novelHit,metricCheckedAt} = book;
  return {bookId,title,...titles,author,kind,checkedAt,words,readers,genre,tier,topic,finished,
    picked,adapting,listed,url,coverUrl,novelHit,metricCheckedAt,
    readersAt:book.fieldDates?.readers??book.readersAt,wordsAt:book.fieldDates?.words??book.wordsAt,
    ...selectionEvidence({...book,...titles},day)};
}

// A metrics-only observation on a frozen preview never promotes it to a live publication.
// Reuse the catalog's filtered shelf snapshot and don't expose the raw maintenance log.
function appendShelfTracking(ctx,tracking,throughDay,end) {
  const ids=ctx.state.prepare(`SELECT DISTINCT subject FROM fanqie_catalog_log
    WHERE op='metrics' AND at<=? AND json_extract(result,'$.archiveMetrics')=1
    AND json_extract(result,'$.applied')=1 AND json_extract(result,'$.book.kind')='preview'
    AND NOT EXISTS (SELECT 1 FROM fanqie_books WHERE book_id=subject)`).all(end);
  if (!ids.length) return;
  const resolve=throughDay?archiveResolver({...ctx,now:end}):(ctx.fanqieBaseline??archiveResolver(ctx));
  for (const {subject} of ids) {
    const book=resolve.archivedBook?.(subject);
    if (book?.kind!=='preview'||!book.metricCheckedAt||!ctx.fanqieVisible(book)||resolve.identityConflict?.(book)) continue;
    const aliases=bookAliases(ctx,book,throughDay);
    tracking.push(trackingRow(book,aliases.length?{aliases}:{},throughDay??dayOf(ctx.now)));
  }
}

// Never expose a raw cross-reference that could identify a held work. When a release contains
// restricted references, the viewer receives only the server-filtered rows and neutral dates.
function archiveForPage(ctx,archive) {
  if (!ctx.hasExam) return archive;
  const events = archive.chronicle.events.map(({date,time,name,idx})=>({
    date,time,name,idx,items:{},titles:{},src:'历史书单',batch:[],first:[],firstPair:[],noId:[],clock:'',
  }));
  return {restricted:true,shelf:[],pairs:[],credits:{},audit:[],
    chronicle:{events,current:archive.chronicle.current,first:{},firstPair:{},record:{},titles:{},proofs:{}},
    daily:{daily:{},holds:{},live:{}}};
}

/**
 * Read one complete, dated selection. Call after requireFanqieViewer and fanqieView.
 * The optional first response contains the original issue references and local covers.
 * Subsequent refreshes only carry the current rank, task state and revised observations.
 * @param {object} ctx Authenticated request and database.
 * @param {object} query Strict query validated by the book route.
 * @returns {object} Selection, an unchanged receipt or no ranking if feature is unavailable.
 */
export function rankingPage(ctx,{fromDate,toDate=fromDate,revision,include}={}) {
  const archive = ctx.fanqieArchive;
  if (!archive) reject('not_found','找不到榜单。',404);
  if (include!==undefined && include!=='archive' ||
      (fromDate!==undefined || toDate!==undefined) && (!adxDay(fromDate)||!adxDay(toDate)||fromDate>toDate) ||
      revision!==undefined && !/^[a-f0-9]{24}$/.test(revision)) {
    reject('invalid_request','请核对榜单查询日期。');
  }
  const archiveVersion = viewerVersion(ctx,archive);
  const version = versionOf(ctx,archiveVersion,fromDate,toDate);
  if (!ctx.hasExam && revision===version && !include) return {unchanged:true,revision:version};
  const dates = availableDays(ctx,archive);
  const range = fromDate ? {fromDate,toDate} : {};
  const benchmarks=[];
  const items = allPages(ctx,range,benchmarks);
  const fresh = allPages(ctx,{...range,scope:'current'});
  const maySave = ctx.readsScripts!==false && ctx.config.fanqieIP==='on' && mayPick(ctx.scope);
  const tasks = ctx.readsScripts===false ? new Map() : reserveTasksFor(ctx,[...new Map([...items,...fresh].map(b=>[b.bookId,b])).values()]);
  // A book's best historic day can predate a stored reference. Use the same current visibility
  // checks as the reserve and MCP, and keep present-day choices out of the dated rank itself.
  const saved = [...tasks].map(([bookId,t])=>({bookId,status:t.status,
    references:visibleTask(ctx,t).references.map(({originalId,dramaId})=>[originalId,dramaId])}));
  const referenceIds = new Set(saved.flatMap(t=>t.references.map(([id])=>id)));
  if (maySave) for (const b of [...items,...fresh,...benchmarks]) if (b.candidates?.length) referenceIds.add(b.bookId);
  const referenceBooks = [];
  // A dated view retains its own evidence, but current authorization always governs a write.
  const canPick = new Set((fromDate ? allPages(ctx,{}) : items).filter(b=>b.eligible===true).map(b=>b.bookId));
  const allowed = maySave ? [...canPick] : [];
  // Keep watch and excluded rows outside the ranked list, including after a reclassification.
  const tracking = [], exclusions = [], reclassified = [];
  const registered=ctx.mayRefreshEditions ? new Set() : null;
  const throughDay=toDate && toDate<dayOf(ctx.now)?toDate:undefined;
  const end=throughDay?Date.parse(throughDay+'T23:59:59.999+08:00'):ctx.now;
  const pastPreview=throughDay && ctx.state.prepare(`SELECT json_extract(result,'$.book') AS facts
    FROM fanqie_catalog_log WHERE subject=? AND op IN ('book','metrics') AND at<=?
    AND json_extract(result,'$.applied')=1 AND coalesce(json_extract(result,'$.archiveMetrics'),0)=0
    ORDER BY at DESC,seq DESC LIMIT 1`);
  for (const book of visibleCatalogBooks(catalogBooks(ctx.state),ctx.fanqieVisible)) {
    registered?.add(book.bookId);
    const aliases = referenceIds.has(book.bookId) || book.kind==='preview' || book.kind==='excluded'
      ? bookAliases(ctx,book,throughDay) : [];
    const titles = aliases.length ? {aliases} : {};
    if (referenceIds.has(book.bookId)) {
      const current = visibleEditions(ctx,currentEditions(ctx,book.bookId));
      const dramas = reviewedEditions(current).items.map(
        ({dramaId,title,format,episodes,coverUrl,heat,plays,favorites,dramaHit,favoritesExact,reviewReason})=>
          ({dramaId,title,format,episodes,coverUrl,heat,plays,favorites,dramaHit,favoritesExact,reviewReason}));
      const active = maySave ? book.candidates.map(p=>p.candidateId) : [];
      referenceBooks.push({bookId:book.bookId,title:book.title,...titles,active,editions:{items:dramas}});
    }
    if (book.archived) continue;
    const {bookId,title,kind,topic} = book;
    if (kind==='preview') {
      const row=pastPreview?JSON.parse(pastPreview.get(bookId,end)?.facts??'null'):book;
      if (row?.kind==='preview' && row.bookId===bookId && ctx.fanqieVisible(row)) {
        tracking.push(trackingRow(row,titles,throughDay??dayOf(ctx.now)));
      }
    } else reclassified.push(bookId);
    if (kind==='excluded') exclusions.push({key:bookId,title,...titles,topic:topic||'—',why:book.reason,cat:'本轮'});
  }
  appendShelfTracking(ctx,tracking,throughDay,end);
  const payload = readerContent(ctx,{revision:version,archiveVersion,dates,items,fresh,benchmarks,saved,allowed,pendingCount:pendingForReview(ctx,true),
    mayPick:maySave,tracking,exclusions,reclassified,referenceBooks});
  // An archived row may have a live registration, including after its first reservation.
  // Send only keys already present on this page. Omit the capability for regular readers.
  if (registered) payload.refreshable=[...new Set([...items,...fresh,...benchmarks,...tracking,...referenceBooks]
    .map(b=>b.bookId).filter(id=>registered.has(id)||ctx.fanqiePendingBook?.(id)))];
  if (include || ctx.hasExam) payload.archive = archiveForPage(ctx,archive);
  for (const key of ['items','fresh','benchmarks','tracking','referenceBooks']) {
    payload[key]=withCovers(ctx,archiveVersion,payload[key]);
  }
  if (ctx.hasExam) {
    // The version cursor alone cannot prove equal visibility. Bind it to this reader's
    // complete filtered response, including cover grants, only after every fresh check.
    payload.revision=hash(JSON.stringify(payload));
    if (!include && revision===payload.revision) return {unchanged:true,revision};
  }
  return payload;
}

// Cache only the immutable reference snapshot. Never store an account's visibility, task state
// or live rank here. Private references are sent solely after the normal view checks.
const packaged=new WeakMap();
function packageArchive(archive) {
  if (packaged.has(archive)) return packaged.get(archive);
  const pictures=new Map(), byBook=new Map();
  const text=JSON.stringify(archive,function(key,value) {
    if (key!=='pic'||typeof value!=='string'||!value.startsWith('data:image/jpeg;base64,')) return value;
    const id=hash(value);
    pictures.set(id,value);
    if (this.key || this.id) byBook.set(this.key || this.id,id);
    return '@'+id;
  });
  // Compress static text separately. No session, form token, or request fields enter this stream.
  const result={text:gzipSync(text,{level:7}).toString('base64'),pictures,byBook};
  packaged.set(archive,result);
  return result;
}

/**
 * Put the current viewer's rank and the first covers in the authenticated HTML response.
 * @param {object} ctx Checked, filtered console context.
 * @param {{fromDate?:string,toDate?:string}} range Optional selection from a dated console link.
 * @returns {object} Complete text and a bounded initial set of private images.
 */
export function rankingBootstrap(ctx,{fromDate,toDate=fromDate}={}) {
  const page=rankingPage(ctx,{fromDate,toDate});
  if (fromDate!==undefined) {
    if (!page.dates.includes(fromDate) || !page.dates.includes(toDate)) reject('invalid_request','所选日期暂无书单。');
    page.initialRange={from:fromDate,to:toDate,day:''};
  }
  const first=firstCovers(ctx,page);
  if (ctx.hasExam) return first?{page,covers:first}:{page};
  const {text,pictures,byBook}=packageArchive(ctx.fanqieArchive);
  if (first) return {page,text,covers:first};
  const covers={};
  let remaining=72*1024;
  for (const row of page.items.slice(0,5)) {
    const ids=[row.bookId,...row.editions.items.slice(0,3).map(d=>d.dramaId),...(row.candidates??[]).slice(0,2).map(c=>c.candidateId)];
    for (const key of ids) {
      const id=byBook.get(key),src=pictures.get(id);
      if (src&&src.length<=remaining&&!Object.hasOwn(covers,id)) {
        covers[id]=src;
        remaining-=src.length;
      }
    }
  }
  return {page,text,covers};
}

/**
 * Resolve at most 24 requested thumbnails, bound to the same viewer and restriction set.
 * @param {object} ctx Current authenticated console reader.
 * @param {{version:string,ids:string}} query Archive version and opaque private picture keys.
 * @returns {object} Thumbnail subset, with no paths or other catalog data.
 */
export function rankingCovers(ctx,{version,ids}) {
  const archive=ctx.fanqieArchive;
  if (!archive||!version||version!==viewerVersion(ctx,archive))
    reject('permission_changed','书单或访问权限已更新。',403);
  const images=grantedCovers(ctx,{version,ids},true);
  if (images && (ctx.hasExam || ids.split(',').every(id=>Object.hasOwn(images.covers,id)))) return images;
  if (ctx.hasExam) reject('permission_changed','书单或访问权限已更新。',403);
  if (typeof ids!=='string'||!/^[a-f0-9]{24}(?:,[a-f0-9]{24}){0,23}$/.test(ids))
    reject('invalid_request','请核对封面编号。');
  const {pictures}=packageArchive(archive);
  const covers=images?.covers??{};
  for (const id of ids.split(',')) if (pictures.has(id)) covers[id]=pictures.get(id);
  return {archiveVersion:version,covers};
}
