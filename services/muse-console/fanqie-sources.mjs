/** Read saved selection evidence as the signed-in viewer. No collection, title-based joins or account cache. */
import {adxDay} from './fanqie-date.mjs';
import {examSkip} from './candidates.mjs';
import {pageHeldFor} from './exams.mjs';
import {isDramaMedia, sourceCover, sourceQuery, stationIpPage} from './fanqie-sources-wire.mjs';
import {dataViewer, SourceError} from './sources.mjs';

const count = value => Number.isSafeInteger(value) && value >= 0;
const text = (value, max) => typeof value === 'string' && value.length <= max ? value : null;
const quantity = value => count(value) ? value : null;
const positive = value => count(value) && value > 0 ? value : null;
const workUnits = {words: '字', readers: '人'};
const editionUnits = {episodes: '集', seasons: '季', heat: '红果热度', favorites: '收藏', plays: '播放'};
const sourceUnits = {copyright: {words: '字', picked: '次', adapting: '部', listed: '部'}, hongguo: editionUnits,
  fanqie: workUnits, adx: {consumeNum: '当日热力原文', totalConsumeNum: '累计热力原文', materialCount: '条'}};

function forbidden() {
  throw Object.assign(Error('当前账号无权读取该来源。'), {code: 'source_forbidden', status: 403});
}

function check(value) {
  if (!value) throw new SourceError('bad_response', 200);
}

function viewerOf(ctx) {
  const id = ctx?.me?.id;
  if (typeof id !== 'string' || !/^[A-Za-z0-9_-]{1,64}$/.test(id) || ctx.me.disabled || ctx.readsScripts === false || ctx.names?.isDisabled?.(id)
    || ctx.viewer?.state !== 'signed-in' || ctx.viewer.account?.disabled || ctx.viewer.account?.id !== id
    || !['owner', 'admin', 'lead', 'member'].includes(ctx.scope?.role)
    || (ctx.scope.id !== undefined && ctx.scope.id !== id)) forbidden();
  return dataViewer(ctx);
}

function stamp(value) {
  if (typeof value !== 'string' || !/^20\d\d-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d+)?(?:Z|[+-]\d\d:\d\d)$/.test(value)
    || !adxDay(value.slice(0, 10))) return null;
  return positive(Date.parse(value));
}

function missing(query, reason, status = 'unknown') {
  return {...query, reason, status, observedAt: null, coverage: 'unknown', complete: false,
    total: null, knownCount: null, hasMore: false, nextOffset: null, items: []};
}

// A page describes only the named station scope, never the whole publisher's catalog.
function result(query, coverage, items, total, observedAt) {
  const {offset, limit} = query;
  const hasMore = offset + items.length < total;
  const complete = offset === 0 && total === items.length;
  return {...query, status: complete ? 'ok' : 'partial', coverage, observedAt, total, knownCount: total,
    complete, hasMore, nextOffset: hasMore ? offset + limit : null, units: sourceUnits[query.source], items};
}

function tagPreview(tags) {
  check(tags == null || (Array.isArray(tags) && tags.length <= 100 && tags.every(tag => text(tag, 200) !== null)));
  return {tags: tags?.slice(0, 8) ?? null, tagCount: tags?.length ?? null, tagsTruncated: tags?.length > 8};
}

function metricList(metrics) {
  check(Array.isArray(metrics) && metrics.length <= 40);
  return metrics.map(row => {
    check(text(row?.key, 80) && text(row.label, 80) && (row.value === null || Number.isFinite(row.value))
      && (row.unit == null || text(row.unit, 30) !== null));
    return {key: row.key, label: row.label, value: row.value, unit: row.unit ?? null};
  });
}

function workItem(work, source, id, day) {
  const novel = source === 'fanqie';
  const number = work?.sourceId;
  const url = (novel ? 'https://fanqienovel.com/page/' : 'https://hongguoduanju.com/detail?series_id=') + number;
  check(typeof number === 'string' && (novel ? /^\d{1,30}$/ : /^\d{1,32}$/).test(number)
    && (!id || number === id) && work.id === source + ':' + number && work.platform === source
    && work.kind === (novel ? 'novel' : 'drama') && work.origin === 'live' && work.sourceUrl === url
    && (text(work.title, 500)?.trim() || (work.title === null && work.metadataStatus === 'unavailable')));
  const observedAt = stamp(work.observedAt);
  // Historical boards project that day's rank and metrics onto the current book or drama metadata.
  const metricsObservedAt = day || work.metricsObservedAt === undefined ? observedAt : stamp(work.metricsObservedAt);
  check(observedAt && (!day || (work.board === day.board && observedAt === day.observedAt))
    && metricsObservedAt && metricsObservedAt <= observedAt);
  const metrics = metricList(work.metrics);
  const metric = (key, units) => {
    const rows = metrics.filter(row => row.key === key);
    return rows.length === 1 && units.includes(rows[0].unit) ? quantity(rows[0].value) : null;
  };
  const description = text(work.description, 30000);
  const fields = {title: work.title, url, sourceId: number, observedAt, metricsObservedAt, metrics,
    metadataStatus: ['verified', 'unavailable'].includes(work.metadataStatus) ? work.metadataStatus : null,
    sourceUpdatedText: text(work.sourceUpdatedAt, 200), firstCollectedAt: stamp(work.firstCollectedAt),
    board: text(work.board, 200) || null, rank: positive(work.rank), coverUrl: sourceCover(work.coverUrl),
    ...tagPreview(work.tags), description: description?.slice(0, 500) || null, descriptionTruncated: description?.length > 500};
  if (novel) {
    const serialStatus = text(work.serialStatus, 100);
    return {...fields, bookId: number, author: text(work.author, 500), words: positive(work.wordCount), serialStatus,
      readers: metric('currentReaders', [null, '', '人']),
      finished: serialStatus === '已完结' ? true : serialStatus === '连载中' ? false : null};
  }
  check(isDramaMedia(work) && work.bookId !== number);
  return {...fields, dramaId: number, bookId: null, relation: null, format: null, seasons: null,
    ...Object.hasOwn(work, 'mediaType') && {mediaType: work.mediaType},
    episodes: positive(work.episodeCount), plays: metric('play', [null, '', '次']),
    heat: metric('heat', [null, '']), favorites: metric('collection', [null, '', '次'])};
}

/**
 * Extract station metrics for an existing, independently verified book link. The caller retains the
 * link's original date and verifies the work measurement against the time of the current request.
 * @param {object} work Stored work returned by the station.
 * @param {string} dramaId Exact drama ID already linked to the book.
 * @returns {object} Public work metadata, units and separate measurement times.
 * @throws SourceError when identity, fields or timestamps disagree.
 */
export function stationHongguoWork(work, dramaId) {
  check(typeof dramaId === 'string' && /^\d{1,32}$/.test(dramaId));
  return workItem(work, 'hongguo', dramaId);
}

async function catalog(data, viewer, query) {
  const {source, offset, limit, q} = query;
  // An unaligned offset may cross two station pages. Do not join pages with a changed total or duplicate IDs.
  const size = offset % limit ? 100 : limit;
  const first = Math.floor(offset / size) + 1;
  const read = async page => {
    const answer = await data.collected(viewer, {platform: source, q, sort: 'recent', page, limit: size});
    check(answer?.page === page && answer.limit === size && count(answer.total) && Array.isArray(answer.items)
      && answer.items.length === Math.min(size, Math.max(0, answer.total - (page - 1) * size)));
    return answer;
  };
  const page = await read(first);
  const rows = page.items.slice(offset % size);
  if (rows.length < limit && offset + rows.length < page.total) {
    const later = await read(first + 1);
    check(later.total === page.total);
    rows.push(...later.items);
  }
  const items = rows.slice(0, limit).map(row => workItem(row, source));
  check(new Set(items.map(row => row.sourceId)).size === items.length);
  const boards = Array.isArray(page.boards) ? page.boards.filter(row => text(row, 160)) : [];
  return {...result(query, 'catalog', items, page.total, null), boards: boards.slice(0, 100), boardsTruncated: boards.length > 100};
}

async function board(data, viewer, query) {
  const {source, board, date, offset, limit} = query;
  const answer = await data.boards(viewer, {platform: source, board, date, period: 'day'});
  check(answer?.platform === source && answer.board === board);
  const view = answer.view;
  if (view === null) return missing(query, 'not_collected');
  check(view?.platform === source && view.origin === 'live' && view.board === board && view.period === 'day'
    && adxDay(view.date) && (!date || view.date === date) && Array.isArray(view.days) && Array.isArray(view.items));
  if (!view.days.length && !view.items.length) return missing(query, 'not_collected');
  const observedAt = stamp(view.days[0]?.observedAt);
  check(view.days.length === 1 && view.days[0].date === view.date && observedAt
    && new Date(observedAt + 8 * 3600000).toISOString().slice(0, 10) === view.date);
  const items = view.items.slice(offset, offset + limit).map(row => {
    check(row?.lastDate === view.date && row.position === row.work?.rank);
    return workItem(row.work, source, undefined, {board, observedAt});
  });
  check(new Set(items.map(item => item.sourceId)).size === items.length);
  return {...result(query, 'board', items, view.items.length, observedAt), date: view.date,
    note: '名次与指标取该北京日最后一次采集，作品资料取当前收录。'};
}

async function adx(data, viewer, query) {
  const {date, q, offset, limit} = query;
  if (data.socket === false) return missing(query, 'not_configured', 'unavailable');
  const answer = await (data.selectionAdx ?? data.adxBoard).call(data, viewer, {date});
  check(answer && answer.requestedDate === date && typeof answer.configured === 'boolean');
  const {latest, lastAttempt} = answer;
  const history = {previousDate: adxDay(answer.previousDate) ? answer.previousDate : null,
    lastAttempt: lastAttempt ? {at: stamp(lastAttempt.finishedAt),
      status: ['complete', 'suspect', 'failed'].includes(lastAttempt.status) ? lastAttempt.status : null} : null};
  if (latest === null) return {...missing(query, 'not_collected'), ...history};
  const observedAt = stamp(latest?.observedAt);
  check(observedAt && adxDay(latest.boardDate) && (!date || latest.boardDate === date)
    && latest.source === 'ADX' && latest.board === '短剧热力榜'
    && latest.sourceUrl === 'https://adxray-app.dataeye.com/rank/playlet-popularity'
    && latest.coverage?.partial === false && positive(latest.coverage.pagesRead)
    && Array.isArray(latest.entries) && latest.entries.length > 0
    && latest.entries.length <= 1000 && latest.entries.length === latest.coverage.total);
  const ranks = new Set(), found = [], search = q?.toLowerCase();
  for (const row of latest.entries) {
    check(positive(row?.rank) && row.rank <= latest.entries.length && !ranks.has(row.rank)
      && typeof row.sourceId === 'string' && /^\d{1,40}$/.test(row.sourceId)
      && text(row.title, 500)?.trim() && row.sourceMetrics);
    ranks.add(row.rank);
    const {consumeNum, totalConsumeNum} = row.sourceMetrics;
    check([consumeNum, totalConsumeNum].every(value => value === null || text(value, 100) !== null));
    const tags = tagPreview(row.tags);
    const matchedTag = search ? row.tags?.find(tag => tag.toLowerCase().includes(search)) : null;
    if (search && !row.title.toLowerCase().includes(search) && !matchedTag) continue;
    found.push({sourceId: row.sourceId, title: row.title, rank: row.rank, bookId: null, dramaId: null,
      ...tags, matchedTag: matchedTag ?? null, materialCount: quantity(row.materialCount),
      sourceMetrics: {consumeNum, totalConsumeNum}, observedAt});
  }
  const items = found.sort((a, b) => a.rank - b.rank).slice(offset, offset + limit);
  return {...result(query, 'board', items, found.length, observedAt), ...history,
    date: latest.boardDate, board: latest.board, url: latest.sourceUrl, covered: latest.coverage.total,
    pagesRead: latest.coverage.pagesRead, note: '热力值沿用 ADX 原文，不能换算成金额或播放量。剧名仅供核对线索。'};
}

async function privateIndex(data, viewer, query, method) {
  const {source, ...args} = query;
  if (data.socket === false) return missing(query, 'not_configured', 'unavailable');
  const page = stationIpPage(query, await data[method](viewer, args));
  check(page);
  if (page.coverage === 'unknown') return missing(query, 'not_collected');
  const complete = page.complete && page.offset === 0 && page.items.length === page.total;
  return {...page, complete, status: complete ? 'ok' : 'partial', units: sourceUnits[source],
    note: source === 'copyright' ? '版权中心已核样本。收录、挑选、改编与上架分别记录。previousEvidence 仅作历史对照，不可替代当前缺项，使用授权另核。'
      : '仅列有明确书号关联的剧版。已核明细数、同书号总数和季数分别记录。'};
}

async function stationRead(data, viewer, query) {
  const {source, bookId, dramaId} = query;
  const method = source === 'copyright' ? 'fanqieCopyright'
    : source === 'hongguo' && (bookId || dramaId) ? 'hongguoEditions'
    : source === 'adx' ? 'adxBoard' : query.board ? 'boards' : bookId ? 'work' : 'collected';
  if (typeof data?.[method] !== 'function') return missing(query, 'not_configured', 'unavailable');
  if (method === 'fanqieCopyright' || method === 'hongguoEditions') return privateIndex(data, viewer, query, method);
  if (method === 'adxBoard') return adx(data, viewer, query);
  if (method === 'boards') return board(data, viewer, query);
  if (method === 'collected') return catalog(data, viewer, query);
  const detail = await data.work(viewer, {id: 'fanqie:' + bookId});
  if (detail === null) return missing(query, 'not_collected');
  const item = workItem(detail?.work, source, bookId);
  return result(query, 'work', query.offset ? [] : [item], 1, item.observedAt);
}

const rankingPass=Symbol('synchronous ranking read');

/**
 * Reuse one examiner only while composing this viewer's read-only ranking response.
 * @param {object} ctx Fresh authenticated console context.
 * @param {Function} read Synchronous projection without writes or upstream requests.
 * @returns {*} Result of that projection. Even a retained context loses its pass on return.
 */
export function withRankingRead(ctx,read) {
  const pass={ctx,held:sourceHeldFor(ctx)};
  try { return read({...ctx,[rankingPass]:pass}); }
  finally { pass.held=null; pass.ctx=null; }
}

/**
 * Check both ends of a reviewed link using the console's current exam exclusions.
 * @param {object} ctx Console request with state and the optional read-only export database.
 * @returns {(row:object)=>boolean} Predicate for titles and exact platform work IDs withheld from the reader.
 */
export function sourceHeldFor(ctx) {
  const pass=ctx[rankingPass], input=pass?.ctx;
  if (input && input.state===ctx.state && input.records===ctx.records && input.viewer===ctx.viewer &&
      input.me===ctx.me && input.scope===ctx.scope && input.readsScripts===ctx.readsScripts) return pass.held;
  const db = ctx.state;
  const configured = db.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name='exam_dramas'").get();
  const skip = configured && db.prepare('SELECT 1 FROM exam_dramas LIMIT 1').get()
    ? examSkip(db, {records: ctx.records?.() ?? null}) : null;
  return row => !!skip && (skip({title: row.title ?? '', data: {workId: row.dramaId ? 'hongguo:' + row.dramaId : undefined}})
    || !!row.bookId && skip({title: '', data: {workId: 'fanqie:' + row.bookId}}));
}

function heldSources(ctx) {
  const blocked = ctx.fanqieVisible ? row => !ctx.fanqieVisible(row) : sourceHeldFor(ctx);
  const textHeld = ctx.hasExam ? pageHeldFor(ctx) : null;
  return row => blocked(row) || !!textHeld?.({scripts:[],shells:[],title:row.title,body:JSON.stringify(row)});
}

function visible(ctx, query, answer) {
  const held = heldSources(ctx);
  if (ctx.hasExam && held(query)) throw Object.assign(Error('未找到可访问的记录。'),{status:404,code:'book_not_found'});
  if (!answer.items.length && (answer.coverage === 'unknown' || !(query.bookId || query.dramaId))) return answer;
  // An empty page can still expose a checked count for a held work.
  if ((query.bookId || query.dramaId) && held(query)) return missing(query, 'not_collected');
  const items = answer.items.filter(row => !held(row));
  if (items.length === answer.items.length) return answer;
  if (!items.length) return missing(query, 'not_collected');
  // A filtered page cannot retire old links or establish an observed total for an original.
  return {...answer, items, total: null, knownCount: null, covered: null, complete: false, status: 'partial',
    coverage: answer.coverage === 'book' ? 'details' : answer.coverage};
}

// An empty private index replies with 200 and unknown coverage. Its 404 is a missing route.
// Keep arbitrary station text, HTTP bodies and exception messages out of the reader's result.
function failureReason(error, query) {
  if (['signin', 'forbidden'].includes(error?.code) || [401, 403].includes(error?.status)
    || [401, 403].includes(error?.upstream)) forbidden();
  if (!(error instanceof SourceError)) return 'unavailable';
  if (['copyright','adx'].includes(query.source) && error.upstream === 503 &&
    ['index_not_configured', 'snapshot_unavailable'].includes(error.detail)) return error.detail;
  if (error.upstream === 404 && (query.source === 'copyright'
    || query.source === 'hongguo' && (query.bookId || query.dramaId))) return 'incompatible';
  return ['rate_limited', 'timeout', 'unreachable', 'bad_response', 'incompatible'].includes(error.code)
    ? error.code : 'unavailable';
}

// Grant and account changes invalidate the entire response, including earlier successes.
function sameReader(ctx, viewer, current) {
  const after = viewerOf(current);
  if (current.state !== ctx.state || viewer.account !== after.account
    || viewer.role !== after.role || viewer.username !== after.username) forbidden();
}

const unknownSnapshot = bookId => ({bookId, status: 'unknown', reason: 'not_collected'});

function snapshotSummary(row) {
  const {bookId, title, author, words, readers, finished, serialStatus, observedAt, metricsObservedAt, url, metadataStatus} = row;
  return {bookId, status: 'ok', title, author, words, readers, finished, serialStatus, observedAt, metricsObservedAt, url, metadataStatus};
}

// Never fan out to network origins. The private station owns saved observations; a serial read
// stops at the first service error and leaves time for the gateway's final permission check.
async function snapshots(ctx, viewer, query) {
  const {source, bookIds} = query;
  const data = ctx.sources?.data;
  const before = heldSources(ctx);
  const deadline = performance.now() + 7000;
  const recheck = ctx.recheckFanqie ?? ctx.recheckSources;
  let stop = data?.socket === true && typeof data.fanqieSnapshot === 'function' ? null : 'not_configured';
  const rows = [];
  for (const bookId of bookIds) {
    if (!stop && before({bookId})) {
      rows.push(unknownSnapshot(bookId));
      continue;
    }
    if (!stop && rows.length && recheck) sameReader(ctx, viewer, await recheck());
    const wait = Math.floor(deadline - performance.now());
    if (!stop && wait < 1) stop = 'timeout';
    if (stop) {
      rows.push({bookId, status: 'not_requested', reason: stop});
      continue;
    }
    try {
      const detail = await data.fanqieSnapshot(viewer, {bookId, wait});
      rows.push(detail === null ? unknownSnapshot(bookId) : workItem(detail?.work, source, bookId));
    } catch (error) {
      stop = failureReason(error, query);
      rows.push({bookId, status: 'unavailable', reason: stop});
    }
  }

  // Check the full record, including text omitted from the compact response, against the latest exclusions.
  const finalCheck = ctx.recheckSources ?? ctx.recheckFanqie;
  const current = finalCheck ? await finalCheck() : ctx;
  sameReader(ctx, viewer, current);
  const after = heldSources(current);
  const items = rows.map(row => {
    if (row.status) return row;
    if (before(row) || after({bookId: row.bookId}) || after(row)) return unknownSnapshot(row.bookId);
    return snapshotSummary(row);
  });
  const matched = items.filter(item => item.status === 'ok').length;
  const complete = matched === bookIds.length;
  const status = complete ? 'ok' : stop && !matched ? 'unavailable' : 'partial';
  return {source, coverage: 'batch', status, complete, requested: bookIds.length, matched, units: workUnits, items,
    ...stop && {reason: stop}};
}

/**
 * Read a bounded page or up to 50 named local snapshots. Missing evidence is unknown, and a
 * transport, rate or validation failure is unavailable. Neither case authorizes replacing saved facts.
 * @param {object} ctx Freshly resolved console account, role, state and data source.
 * @param {object} args Source, selector and paging, or just source=fanqie and distinct bookIds.
 * @param {boolean} [refresh] Only the edition refresher needs to distinguish a missing local listener.
 * Ordinary station reads, including fanqie_sources, never get the internal routing flag.
 * @returns {Promise<object>} Source page or ordered batch with per-ID status. Batch completeness counts
 * available snapshots; an unknown field in an available snapshot remains null.
 * @throws A public 400 on invalid input or 403 when the viewer or station refuses access.
 */
export async function fanqieSources(ctx, args, refresh = false) {
  const viewer = viewerOf(ctx);
  const query = sourceQuery(args);
  if (!query) throw Object.assign(Error('请核对来源、书号或剧号、榜单、日期和分页条件。'),
    {code: 'invalid_source_query', status: 400});
  if (query.bookIds) return snapshots(ctx, viewer, query);
  let answer;
  try {
    answer = await stationRead(ctx.sources?.data, viewer, query);
  } catch (error) {
    answer = missing(query, failureReason(error, query), 'unavailable');
    if (refresh && query.source === 'hongguo' && query.bookId && query.offset === 0 && ctx.sources?.data?.socket === true &&
        error instanceof SourceError && error.stationDisconnected === true && answer.reason === 'unreachable') {
      answer.stationDisconnected = true;
    }
  }
  const current = ctx.recheckSources ? await ctx.recheckSources() : ctx;
  sameReader(ctx, viewer, current);
  const safe = visible(current, query, answer);
  if (ctx.sources?.data?.selectionArchive !== true || !['copyright','adx'].includes(query.source) ||
      safe.status === 'unavailable') return safe;
  const rights = query.source === 'copyright';
  return {...safe, live:false, readMode:'archive',
    timeBasis:rights ? 'export_file_time' : 'captured_at',
    note:[rights ? '创作者中心历史导出，observedAt 是原文件留存时间。未命中不能判定未收录，转正及制作前须另核当前版权和进度。'
      : 'ADX 历史完整日榜。按原榜日及采集时间展示，未收录的日期不以其他日期替代。',safe.note].filter(Boolean).join('')};

}
