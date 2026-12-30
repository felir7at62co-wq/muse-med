/** Shared views of the live selection and the company reserve. Both use one book key and one task. */
import {gzipSync} from 'node:zlib';
import {formToken, readForm} from './forms.mjs';
import {manages} from './access.mjs';
import {creatorEntry} from './shortdramas.mjs';
import {readerContent} from './fanqie-reader.mjs';
import {reviewPage} from './fanqie-review.mjs';
import {rankingBootstrap,rankingCovers,rankingPage,viewerVersion} from './fanqie-ranking.mjs';
import {compactRanking,rankingBody} from './pages/fanqie-ranking.mjs';
import {boardList,pendingForReview} from './fanqie-board.mjs';
import {mayPick} from './reserve.mjs';
import {catalogBooks, catalogList, findBook, visibleCatalogBooks} from './fanqie-catalog.mjs';
import {platformId, reject} from './fanqie-catalog-rules.mjs';
import {bookAliases} from './fanqie-aliases.mjs';
import {reviewedEditions} from './fanqie-production.mjs';
import {currentEditions, currentOldLive, editionSummaries, refreshEditions, visibleEditions} from './fanqie-editions.mjs';
import {listReserves, productionBook, reserveTasksFor} from './fanqie-reserve.mjs';
import {fanqieFailure} from './fanqie-mcp-handler.mjs';
import {fanqieView, pickFanqie, requireFanqieViewer, visibleTask} from './fanqie-service.mjs';
import {withRankingRead} from './fanqie-sources.mjs';
import {fanqieBody} from './pages/fanqie.mjs';
import {beginCovers,grantedCovers,storedBookImage,storedDramaImage,withCovers} from './fanqie-covers.mjs';

// Keep the existing production station's destinations. Only managers get its settings link.
function dataBoardViews(base, admin) {
  const views = [['board','榜单'],['topics','题材'],['shortdramas','创作者中心'],['reserve','储备'],...admin ? [['settings','设置']] : []];
  return views.map(([id,label]) => ({label,href:id==='shortdramas'?creatorEntry(base):base+'/data?view='+id}));
}

const writable = ctx => ctx.config.fanqieIP === 'on';
// The private review desk is narrower than the settings and intake surfaces.
const mayCheck = ctx => writable(ctx) && ctx.scope.role === 'owner';
const checkScopes = ['reference','excluded','history'];
const features = ctx => ({
  mayPick: writable(ctx) && mayPick(ctx.scope),
  mayRefresh: writable(ctx) && manages(ctx.scope) && typeof ctx.sources.data?.hongguoEditions === 'function',
});
const queryKeys = ['view', 'bookId', 'q', 'scope', 'batch', 'kind', 'topic', 'tier', 'readers', 'length',
  'picked', 'progress', 'seasonGap', 'hasPair', 'sort', 'offset', 'limit', 'status', 'mine'];

function invalid() {
  reject('invalid_request', '请核对书单查询条件。');
}

// Keep identifiers as strings, including leading zeroes. Never accept client-supplied roles or SQL fields.
function argumentsOf(params, keys) {
  const args = {};
  for (const [key, value] of params) {
    if (!keys.includes(key) || Object.hasOwn(args, key)) invalid();
    if (key === 'limit' || key === 'offset') {
      if (!/^(?:0|[1-9][0-9]{0,8})$/.test(value)) invalid();
      args[key] = Number(value);
    } else if (['seasonGap', 'hasPair', 'hasCandidates', 'hasLead', 'forProduction', 'tripleZero', 'mine', 'discover'].includes(key)) {
      if (value !== 'true' && value !== 'false') invalid();
      args[key] = value === 'true';
    } else args[key] = value;
  }
  return args;
}

// Account IDs and the connection-bound claim identifier are not useful on a reader's page.
function forPage(ctx, task) {
  if (!task) return null;
  const {book, claimId, assignedTo, pickedBy, ...facts} = visibleTask(ctx, task);
  const name = id => id ? ctx.names.nameOf(id) : null;
  return {...facts, assignedTo: name(assignedTo), pickedBy: name(pickedBy)};
}

// Reuse a verified book's private cover in the existing reserve view. Retained books have no
// external cover URL. Check visibility again when the browser requests the image.
function archivedCover(ctx, book) {
  return storedBookImage(ctx,book);
}

// The list only needs edition counts. Fetch the full history and both sides of a comparison on demand.
// A peer may itself belong to another group. Do not recursively serialize that graph.
function decorate(ctx, entries, detail = false) {
  const all = new Map(entries.map(book => [book.bookId, book]));
  const other = new Set();
  for (const book of entries) {
    for (const {candidate} of book.candidates) all.set(candidate.bookId, candidate);
    for (const {original} of book.pairs) {
      if (!all.has(original.bookId)) all.set(original.bookId, original);
      if (detail) other.add(original.bookId);
    }
  }
  for (const parent of visibleCatalogBooks(catalogBooks(ctx.state, [...other]), ctx.fanqieVisible)) {
    all.set(parent.bookId, parent);
    for (const {candidate} of parent.candidates) all.set(candidate.bookId, candidate);
  }
  const tasks = reserveTasksFor(ctx, [...all.values()]);
  const summaries = editionSummaries(ctx.state, [...all.keys()]);
  // Lists and related rows may reference the same book more than once. Reuse only within this request.
  const details = new Map();
  function editionsFor(id) {
    if (!details.has(id)) {
      const data=reviewedEditions(visibleEditions(ctx,currentEditions(ctx,id)));
      const book=all.get(id);
      details.set(id,!detail?data:{...data,items:data.items.map(item=>storedDramaImage(ctx,book,item)
        ? {...item,historicalCover:true,snapshotBatch:'history-drama-'+item.dramaId} : item)});
    }
    return details.get(id);
  }
  // Resolve untouched archive rows exactly as the detail does. Filter any total that
  // might disclose a hidden drama before returning a list or a related original.
  for (const [id, summary] of summaries) {
    const baseline = ctx.fanqieBaseline && (!summary.revision || summary.origin === 'archive' ||
      ctx.fanqieBaseline.reviewed?.(id,summary.revision));
    if (!baseline && !(ctx.hasExam && summary.knownCount)) continue;
    const {items, ...filtered} = editionsFor(id);
    summaries.set(id, filtered);
  }
  function plain(book) {
    const current = book.eligible ? productionBook(ctx, book, editionsFor(book.bookId)) : book;
    const aliases=bookAliases(ctx,current,book.historical ? book.sourceDate : undefined);
    return {...current, ...aliases.length && {aliases}, task: forPage(ctx, tasks.get(book.bookId)), editions: summaries.get(book.bookId),
      ...archivedCover(ctx, book) && {historicalCover:true, snapshotBatch:'history-ranked'}};
  }
  const candidates = book => book.candidates.map(pair => ({...pair, candidate: plain(pair.candidate)}));
  function original(book) {
    const peer = all.get(book.bookId);
    return detail && peer?.candidates
      ? {...plain(peer), candidates: candidates(peer), pairs: [], editions: editionsFor(peer.bookId)}
      : plain(book);
  }
  return entries.map(book => ({
    ...plain(book), pairs: book.pairs.map(pair => ({...pair, original: original(pair.original)})),
    candidates: candidates(book), ...detail && {editions: editionsFor(book.bookId)},
  }));
}

function list(ctx, params) {
  // The original web client retains its historical list. The ranking page and MCP use the same ranking.
  if (params.get('view') === 'board') {
    const {view, ...query} = argumentsOf(params, [...queryKeys, 'fromDate', 'toDate', 'hasCandidates', 'hasLead', 'genre', 'forProduction', 'tripleZero']);
    return {...boardList(ctx, query), ...features(ctx)};
  }
  const {view = 'data', ...args} = argumentsOf(params, queryKeys);
  if (view === 'reserve') {
    delete args.batch;
    delete args.scope;
    const saved = listReserves(ctx, args);
    const books = saved.items.map(item => item.book);
    const items = decorate(ctx, books);
    return {...saved, items, ...features(ctx)};
  }
  if (view !== 'data') invalid();
  const result = catalogList(ctx, args, book => currentOldLive(ctx, book));
  return {...result, items: decorate(ctx, result.items), ...features(ctx)};
}

function detail(ctx, params) {
  const {bookId, batch} = argumentsOf(params, ['bookId', 'batch']);
  const {items} = catalogList(ctx, {bookId: platformId(bookId), batch});
  if (!items.length) reject('book_not_found', '没有这本书。', 404);
  return {...decorate(ctx, items, true)[0], ...features(ctx)};
}

// Do not serialize catalog evidence, request identifiers, hidden titles or the full relationship graph.
function checkRow(ctx, book) {
  const {bookId,title,hold,reason,sourceDate,historical,archived} = book;
  const editions = book.currentEditions ?? book.editions ?? visibleEditions(ctx,currentEditions(ctx,bookId));
  const dramas = editions.items.map(({dramaId,title,format,episodes})=>({dramaId,title,format,episodes}));
  const total = editions.total ?? null;
  return {bookId,title,hold,sourceDate,archived:Boolean(archived || historical),
    reason:ctx.hasExam ? undefined : reason,
    known:dramas.length || (total === null ? null : 0),total,dramas,
    noMatch:editions.status==='no_match' && editions.searchEvidence?.query===title};
}

function maintenance(ctx, params) {
  if (!mayCheck(ctx)) reject('forbidden','当前账号没有核查权限。',403);
  const {scope,q,offset=0} = argumentsOf(params,['include','scope','q','offset']);
  if (!checkScopes.includes(scope)) invalid();
  // Counts use the same server-side visibility and search as the visible page.
  const counts = {};
  let page;
  for (const key of checkScopes) {
    const result = boardList(ctx,{scope:key,q,offset:key===scope?offset:0,limit:key===scope?30:1});
    counts[key] = result.total;
    if (key===scope) page = result;
  }
  return {scope,counts,offset,limit:page.limit,items:page.items.map(book=>checkRow(ctx,book))};
}

/**
 * Bind shared console page rendering, session checks and the private admin intake screen.
 * @param {{base:string,script:string,rankingFiles?:Map,secret:Buffer,page:Function,send:Function,intake:Function,fresh:Function}} options Console helpers.
 * @returns {Function} Handle only authenticated book views and four small same-origin JSON operations.
 */
export function createFanqieWeb({base, script, rankingFiles, secret, page, send, intake, fresh}) {
  return async (req, res, ctx, path, params) => {
    const json = (code, result) => send(res, code, JSON.stringify(result), 'application/json; charset=utf-8',
      {'cache-control':'private, no-store'});
    const recheckFanqie = async () => {
      const current = await fresh(req);
      requireFanqieViewer(current);
      if (current.readsScripts !== true || current.me.id !== ctx.me.id || current.viewer.session !== ctx.viewer.session ||
          current.scope.role !== ctx.scope.role || !writable(current)) {
        reject('permission_changed', '账号权限有变，请重新打开。', 403);
      }
      return fanqieView(current);
    };
    function project(input) {
      const view=fanqieView(input);
      view.mayRefreshEditions=Boolean(view.fanqieArchive && features(view).mayRefresh);
      return view;
    }

    function readPage(input) {
      const ctx=project(input);
      if (path === '/data' || path === '/reserve') {
        if (req.method !== 'GET' && req.method !== 'HEAD') reject('method_not_allowed', '只支持查看。', 405);
        const view = path.slice(1);
        const boards = view === 'data' && ctx.sources.data
          ? dataBoardViews(base, manages(ctx.scope)) : [];
        if (view === 'data' && ctx.fanqieArchive && rankingFiles) {
          const asset = ext => base+'/assets/fanqie-ranking.'+ext+'?v='+rankingFiles.get('fanqie-ranking.'+ext).version;
          // Restrict the landing request to the same calendar days and viewer as the live ranking.
          const range = params.has('fromDate') || params.has('toDate')
            ? argumentsOf(params, ['view','bookId','embed','fromDate','toDate']) : {};
          const body = rankingBody({base,csrf:formToken(secret,ctx.viewer.session),style:asset('css'),boards,mayCheck:mayCheck(ctx),
            initial:req.method==='GET'?rankingBootstrap(ctx,range):null});
          return page(res,ctx,{active:view,ranking:true,title:'番茄 IP · 选材书单',body,script:asset('js')});
        }
        const body = fanqieBody({base, csrf: formToken(secret, ctx.viewer.session), view, boards, ...features(ctx), script});
        return page(res, ctx, {active: view, title: view === 'data' ? '番茄 IP · 选材书单' : '番茄 IP · 储备栏', body});
      }
      if (path === '/fanqie/ranking') {
        if (req.method !== 'GET') reject('method_not_allowed', '只支持查看。', 405);
        if (params.get('include')==='pending') {
          argumentsOf(params,['include']);
          if (!ctx.fanqieArchive) reject('not_found','找不到榜单。',404);
          const visible=pendingForReview(ctx);
          const archiveVersion=viewerVersion(ctx,ctx.fanqieArchive);
          const pending=readerContent(ctx,{...visible,items:withCovers(ctx,archiveVersion,visible.items)});
          // Compress the filtered review projection before adding any viewer-specific controls.
          let pendingGzip;
          if (req.headers?.['x-muse-ranking-rows']==='pending-gzip-v1') {
            const rows=JSON.stringify(pending.items);
            const bytes=Buffer.byteLength(rows);
            if (bytes>=16384) {
              const packed=gzipSync(rows,{level:3}).toString('base64');
              if (packed.length+64+pending.total*8<bytes) pendingGzip=packed;
            }
          }
          if (ctx.mayRefreshEditions) {
            const registered=ctx.state.prepare('SELECT 1 FROM fanqie_books WHERE book_id=?');
            for (const row of pending.items) if (registered.get(row.bookId) || ctx.fanqiePendingBook?.(row.bookId)) row.mayRefresh=true;
          }
          if (pendingGzip) {
            const refreshIndices=pending.items.flatMap((row,i)=>row.mayRefresh?[i]:[]);
            return send(res,200,JSON.stringify({total:pending.total,archiveVersion,pendingGzip,refreshIndices}),
              'application/json; charset=utf-8',{'cache-control':'private, no-store',vary:'X-Muse-Ranking-Rows'});
          }
          return json(200,{...pending,archiveVersion});
        }
        if (params.get('include')==='leads') {
          const {include,...query}=argumentsOf(params,['include','leadType','reviewState','fromDate','toDate','q','bookId','offset','limit']);
          return json(200,reviewPage(ctx,{...query,scope:'leads'}));
        }
        if (params.get('include')==='maintenance') return json(200,maintenance(ctx,params));
        if (params.get('include')==='covers') {
          const args=argumentsOf(params,['include','version','ids']);
          return json(200,rankingCovers(ctx,args));
        }
        const query = argumentsOf(params, ['fromDate','toDate','revision','include']);
        const result=rankingPage(ctx,query);
        const wire=req.headers?.['x-muse-ranking-rows'];
        if (!query.include && (wire==='gzip-v1'||wire==='gzip-v2')) {
          const compact=compactRanking(result,wire==='gzip-v2');
          if (compact) return send(res,200,JSON.stringify(compact),'application/json; charset=utf-8',
            {'cache-control':'private, no-store',vary:'X-Muse-Ranking-Rows'});
        }
        return json(200,result);
      }
    }
    try {
      requireFanqieViewer(ctx);
      if (ctx.readsScripts !== true) reject('forbidden', '当前账号无此操作权限。', 403);
      if (!['read', 'on'].includes(ctx.config.fanqieIP)) reject('fanqie_disabled', '功能尚未开放。', 404);
      if (req.method==='GET' && path==='/fanqie/ranking' && params.get('include')==='covers') {
        const args=argumentsOf(params,['include','version','ids']);
        const cached=grantedCovers(ctx,args);
        if (cached) return json(200,cached);
      }
      // Only these two GETs finish all data access synchronously. Mutations, rechecks and
      // the reserve service always calculate their own current exclusions.
      if (req.method==='GET' && (path==='/fanqie/ranking' || path==='/data')) {
        return withRankingRead({...ctx,coverStart:beginCovers(ctx)}, readPage);
      }
      if (path==='/data' || path==='/reserve' || path==='/fanqie/ranking') return readPage(ctx);
      ctx=project(ctx);

      if (path === '/fanqie/intake') {
        if (!writable(ctx) || !manages(ctx.scope) || ctx.sources.data?.socket !== true ||
            typeof ctx.sources.data.saveFanqieFacts !== 'function' || typeof intake !== 'function') {
          reject('forbidden', '当前账号不可导入。', 403);
        }
        return await intake(req, res, {...ctx, recheckFanqie}, path, params);
      }
      if (path === '/fanqie/cover') {
        if (req.method !== 'GET') reject('method_not_allowed', '只支持查看。', 405);
        const {bookId, batch} = argumentsOf(params, ['bookId', 'batch']);
        const drama=/^history-drama-(\d{18,20})$/.exec(batch)?.[1];
        const [book] = (batch==='history-ranked'||drama) && ctx.fanqieArchive
          ? [findBook(ctx.state,platformId(bookId))]
          : catalogList(ctx, {bookId: platformId(bookId), batch}).items;
        if (!book || !ctx.fanqieVisible(book)) reject('cover_not_found', '没有这本书的封面。', 404);
        const decoded = drama ? storedDramaImage(ctx,book,
          visibleEditions(ctx,currentEditions(ctx,bookId)).items.find(row=>row.dramaId===drama)) : archivedCover(ctx,book);
        const image = decoded ? Buffer.from(decoded,'base64') : !drama && book.historicalCover && ctx.config.fanqieHistory?.cover(bookId);
        if (!image) reject('cover_not_found', '没有这本书的封面。', 404);
        return send(res, 200, image, 'image/jpeg', {'Cache-Control': 'private, no-store'});
      }
      if (path === '/fanqie/list' || path === '/fanqie/detail') {
        if (req.method !== 'GET') reject('method_not_allowed', '只支持查看。', 405);
        return json(200, readerContent(ctx,path.endsWith('/list') ? list(ctx, params) : detail(ctx, params)));
      }
      const add = path === '/fanqie/add';
      if (!add && path !== '/fanqie/refresh') reject('not_found', '找不到页面。', 404);
      if (req.method !== 'POST') reject('method_not_allowed', '只支持提交。', 405);
      if (params.size) invalid();
      if (!(add ? features(ctx).mayPick : features(ctx).mayRefresh || ctx.mayRefreshEditions)) reject('forbidden', '当前账号不能操作。', 403);
      const form = await readForm(req, {secret, session: ctx.viewer.session, publicOrigin: ctx.config.publicOrigin});
      const args = argumentsOf(form, add ? ['bookId', 'requestId', 'originalId', 'dramaId'] : ['bookId','discover']);
      const current = await recheckFanqie();
      if (add) return json(200, readerContent(current,forPage(current, pickFanqie(current, args))));
      const bookId=platformId(args.bookId);
      const permitted=viewer=>{
        const [book]=catalogList(viewer,{bookId}).items;
        return (book && !book.historical) || (manages(viewer.scope) && viewer.fanqiePendingBook?.(bookId));
      };
      if (!permitted(current)) reject('book_not_found', '没有这本书。', 404);
      const result = await refreshEditions({...current, recheckFanqie}, args);
      const last = await recheckFanqie();
      if (!permitted(last)) reject('book_not_found', '没有这本书。', 404);
      return json(200, reviewedEditions(visibleEditions(last, result)));
    } catch (error) {
      if (res.headersSent) throw error;
      const failure = fanqieFailure(error);
      return json(failure.status, failure.body);
    }
  };
}
