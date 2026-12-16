/** Account-owned novel work: explicit selection, bounded execution, verified atomic publication and honest terminal states. */
import {randomUUID} from 'node:crypto';
import {mkdir, readdir, rm, statfs} from 'node:fs/promises';
import {join} from 'node:path';
import {createGate} from './gate.mjs';
import {openNovelStore} from './novel-store.mjs';
import {digest, hashPattern, novelBook, novelBookId, novelCatalog, novelFailure as fail, novelInput, novelSourceFailure, verifyNovelDownload} from './novel-verify.mjs';

const platforms = ['fanqie', 'qimao'];
const accessDenied = new Set(['authorization_required', 'source_refused', 'source_limited']);
const details = result => {
  const {sourceStage, code, error, chapter} = result ?? {};
  const kind = ['platform_rejected','source_limited','authorization_required','source_missing','incomplete_chapter',
    'invalid_catalog','network_error','timeout','invalid_response','search_unavailable','body_unreadable','network_disabled'].includes(code) ? code : undefined;
  return {
    ...(['catalog','directory','search','chapter-download','catalog-recheck'].includes(sourceStage) ? {stage: sourceStage} : {}),
    ...(kind ? {source_code: kind} : {}),
    ...(Number.isSafeInteger(chapter) && chapter > 0 ? {chapter} : {}),
    ...(Number.isSafeInteger(error?.platformCode) && Math.abs(error.platformCode) < 1e10 ? {platform_code: error.platformCode} : {}),
    ...(Number.isInteger(error?.httpStatus) && error.httpStatus >= 100 && error.httpStatus <= 599 ? {http_status: error.httpStatus} : {}),
  };
};
const OPEN = ['queued', 'running'];
const scope = {scope: 'current-published-directory', bookFinished: null};
const invalid = () => fail('invalid_request', '请提供有效账号、明确的书籍 ID 或官方书页及本次请求所需参数。');
const busy = () => fail('busy', '小说服务已到资源上限，请稍后再提交。');
const blocked = () => fail('source_refused', '来源已拒绝服务请求，后续访问已停止，冷却结束后可由用户重新明确请求。');
const paid = () => fail('authorization_required', '这本书要求额外授权或付费，服务不会继续尝试。');
const safeName = error => typeof error?.name === 'string' && /^[A-Za-z_]{1,64}$/u.test(error.name) ? error.name : 'Error';

/** Open the separate novel owner; callers must await close before releasing its dependencies.
 * @param {object} options Engine, local signed storage, validated deployment settings, clock and safe operator log.
 * @returns {Promise<object>} Account-checked operations, lifecycle and housekeeping.
 */
export async function openNovels({engine, storage, config, now = Date.now, log = () => {}}) {
  await mkdir(config.workRoot, {recursive: true, mode: 0o700});
  const store = openNovelStore(config.database), lifetime = new AbortController();
  const pauses = new Map(), owners = new Map();
  const denied = () => novelSourceFailure({code: 'novel_denied'});
  const allowed = account => !config.web || store.allowed(account);
  const platform = input => config.web ? input?.source ?? 'fanqie' : 'offline';
  const accepts = input => config.web ? input?.source !== null && platforms.includes(platform(input)) : input?.source === undefined;
  const keyFor = source => source === 'offline' ? 'source' : 'source:' + source;
  const isPaused = source => store.blocked(keyFor(source), now());
  const cooldown = source => ({...blocked(), ...(config.web ? {details: {retry_after_ms: Math.max(0, store.until(keyFor(source)) - now())}} : {})});
  const count = (account, source, key, amount) => store.count(now(), account, source, key, amount);
  const slots = createGate({maxActive: config.maxActive, perMinute: 1, pauseMs: 1});
  const accounts = new Map(), requestAccounts = new Map(), operations = new Set(), requests = new Set(), runners = new Map();
  let closing = false, sweepRunning = null, closePromise = null, reservedBytes = 0;
  const save = job => { store.save(job); return job; };
  const update = (job, patch) => save({...job, ...patch, updated_at: now()});
  const available = account => !closing && operations.size < config.maxActive + config.maxPending && (accounts.get(account) ?? 0) < config.maxPerAccount;
  const publicJob = job => {
    const expired = job.state === 'done' && job.artifact.expires_at <= now(), state = expired ? 'expired' : job.state;
    return {ok: true, job_id: job.job_id, state, book: job.book, created_at: job.created_at, updated_at: job.updated_at,
      complete: state === 'done', downloadVerified: state === 'done', ...scope,
      ...(job.source ? {source: job.source, scope: 'chapter-range', range: job.range, ...(job.details ? {details: job.details} : {})} : {}),
      reused: job.reused ?? false,
      ...(job.catalog ? {catalog: job.catalog} : {}), ...(state === 'done' ? {artifact: {bytes: job.artifact.bytes, sha256: job.artifact.sha256, expires_at: job.artifact.expires_at}} : {}),
      ...(expired ? {code: 'expired', reason: '文件保留时间已过，请重新提交。'} : job.code ? {code: job.code, reason: job.reason} : {})};
  };
  function sourceFailure(result, source, account, id) {
    const failure = novelSourceFailure(result);
    if (config.web) failure.details = details(result);
    if (accessDenied.has(failure.code)) count(account, source, 'refusals');
    if (failure.code === 'source_refused' || failure.code === 'source_limited') {
      const reported = result?.error?.retryAfterMs;
      const pauseMs = config.web && Number.isSafeInteger(reported) ? Math.max(config.refusalPauseMs, Math.min(315360000000, reported)) : config.refusalPauseMs;
      store.block(keyFor(source), now() + pauseMs);
      pauses.get(source)?.abort();
      if (config.web) failure.details.retry_after_ms = pauseMs;
      log('novel_source_blocked', {source, code: failure.code});
    }
    if (!config.web && failure.code === 'authorization_required' && id) store.block('book:' + id, now() + config.retainMs);
    return failure;
  }
  // A late platform refusal still closes the source, even if the caller has disconnected.
  function acceptResponse(result, signal, source, account, id) {
    if (signal.aborted && config.web && !result?.ok && ['source_refused', 'source_limited'].includes(novelSourceFailure(result).code)) {
      sourceFailure(result, source, account, id);
    }
    signal.throwIfAborted();
    return result?.ok ? null : sourceFailure(result, source, account, id);
  }
  function execute(account, source, callSignal, action) {
    if (!allowed(account)) return Promise.resolve(denied());
    if (isPaused(source)) return Promise.resolve(cooldown(source));
    if (!available(account)) return Promise.resolve(busy());
    if (!pauses.has(source) || pauses.get(source).signal.aborted) pauses.set(source, new AbortController());
    if (!owners.has(account)) owners.set(account, new AbortController());
    const signal = AbortSignal.any([lifetime.signal, owners.get(account).signal, pauses.get(source).signal, AbortSignal.timeout(config.callTimeoutMs), ...(callSignal ? [callSignal] : [])]);
    accounts.set(account, (accounts.get(account) ?? 0) + 1);
    const pending = (async () => {
      const release = await slots.enter(1, signal);
      try { signal.throwIfAborted(); return await action(signal); } finally { release(); }
    })();
    operations.add(pending);
    const settle = () => { operations.delete(pending); const count = accounts.get(account) - 1; if (count) accounts.set(account, count); else { accounts.delete(account); owners.delete(account); } };
    return pending.then(value => { settle(); return value; }, error => { settle(); throw error; });
  }
  async function temporary(action) {
    const path = join(config.workRoot, randomUUID());
    await mkdir(path, {mode: 0o700});
    try { return await action(path); } finally { await rm(path, {recursive: true, force: true}); }
  }
  async function metadata(input, signal, action) {
    try { return await execute(input.account.id, platform(input), signal, inner => temporary(path => action(path, inner))); }
    catch (error) {
      if (!allowed(input.account.id) || error?.name === 'NovelAccessRevoked') return denied();
      if (isPaused(platform(input))) return cooldown(platform(input));
      if (signal?.aborted || closing) return fail('cancelled', '请求已取消，没有创建下载任务。');
      log('novel_metadata_failed', {name: safeName(error)});
      return fail('internal_error', '小说服务处理失败，请联系维护者。');
    }
  }
  async function catalog(id, workspace, signal, source, account, recheck = false) {
    const result = await engine.info(id, workspace, signal, source, recheck);
    const failure = acceptResponse(result, signal, source, account, id);
    if (failure) return failure;
    return novelCatalog(result, id, config.maxCatalogChapters, config.web ? source : undefined) ?? fail('invalid_catalog', '来源目录不完整或超出服务上限，未下载正文。');
  }
  async function runJob(id, controller) {
    let storedKey, reservation = 0, source;
    try {
      const initial = store.get(id);
      source = initial.source ?? 'offline';
      const result = await execute(initial.account, source, controller.signal, signal => temporary(async workspace => {
        let job = update(store.get(id), {state: 'running'});
        const before = await catalog(job.book.bookId, workspace, signal, source, job.account);
        if (before.ok === false) return before;
        if (job.expected_catalog_sha256 && job.expected_catalog_sha256 !== before.sha256) return fail('catalog_changed', '目录已变化，请核对当前目录后重新提交。');
        job = update(job, {book: before.book, catalog: {chapterCount: before.chapters.length, sha256: before.sha256, observed_at: now()}});
        let edition = before;
        if (config.web) {
          const range = {from: job.range.from, to: job.range.to ?? Math.min(before.chapters.length, config.maxRange, 20)};
          if (range.to > before.chapters.length) return fail('range_invalid', '指定的最后一章超出目录，未下载正文。');
          job = update(job, {range});
          const chapters = before.chapters.slice(range.from - 1, range.to);
          const denied = chapters.findIndex(chapter => !chapter.free);
          if (denied !== -1) return sourceFailure({code: 'authorization_required', sourceStage: 'directory', chapter: range.from + denied}, source, job.account);
          if (!store.allowance(now(), job.account, chapters.length, config)) return novelSourceFailure({code: 'daily_limit'});
          edition = {...before, range, chapters};
        }
        const disk = await statfs(config.workRoot);
        const stored = new Map(store.all().filter(item => item.artifact).map(item => [item.artifact.key, item.artifact.bytes]));
        const reserve = config.maxBookBytes + 4096;
        if (disk.bavail * disk.bsize < config.minFreeBytes + reservedBytes + reserve
          || [...stored.values()].reduce((sum, bytes) => sum + bytes, 0) + reservedBytes + reserve > config.maxStoredBytes) return busy();
        reservation = reserve; reservedBytes += reservation;
        const downloaded = await engine.download(job.book.bookId, workspace, signal, edition, () => {
          const at = now();
          if (!store.allowance(at, job.account, 1, config)) return false;
          store.count(at, job.account, source, 'requested');
          return true;
        });
        const failure = acceptResponse(downloaded, signal, source, job.account, job.book.bookId);
        if (failure) return failure;
        const verified = await verifyNovelDownload(downloaded, edition, workspace, config);
        if (!verified) return fail('invalid_download', 'TXT 或逐章收据校验失败，未发布正文。');
        const after = await catalog(job.book.bookId, workspace, signal, source, job.account, true);
        if (after.ok === false) return after;
        if (after.sha256 !== before.sha256) return fail('catalog_changed', '下载期间目录发生变化，未发布过时或缺章文件。');
        signal.throwIfAborted();
        storedKey = `novels/${digest(job.account)}/${job.job_id}/${job.book.bookId}.txt`;
        update(store.get(id), {pending_key: storedKey});
        await storage.put(storedKey, verified.path, {contentType: 'text/plain; charset=utf-8'});
        signal.throwIfAborted();
        return {ok: true, chapters: edition.chapters.length, artifact: {key: storedKey, bytes: verified.bytes, sha256: verified.sha256, expires_at: now() + config.retainMs}};
      }));
      if (result.ok === true) {
        if (!allowed(initial.account)) throw new DOMException('Access revoked', 'NovelAccessRevoked');
        controller.signal.throwIfAborted(); lifetime.signal.throwIfAborted(); pauses.get(source).signal.throwIfAborted();
        count(initial.account, source, 'chapters', result.chapters);
        count(initial.account, source, 'bytes', result.artifact.bytes);
        update(store.get(id), {state: 'done', artifact: result.artifact, pending_key: null}); storedKey = undefined;
      }
      if (result.ok === false && OPEN.includes(store.get(id).state)) update(store.get(id), {state: accessDenied.has(result.code) ? 'refused' : 'failed', code: result.code, reason: result.reason, details: result.details});
    } catch (error) {
      const job = store.get(id);
      if (OPEN.includes(job.state)) {
        const failure = !allowed(job.account) || error?.name === 'NovelAccessRevoked' || controller.signal.reason?.name === 'NovelAccessRevoked'
          ? denied() : isPaused(source) ? cooldown(source) : controller.signal.aborted || closing
          ? fail(closing ? 'interrupted' : 'cancelled', closing ? '服务已停止，未完成任务不会自动续传。' : '任务已停止，未发布部分正文。')
          : fail('internal_error', '小说服务处理失败，未发布正文。');
        update(job, {state: ['source_refused','novel_denied'].includes(failure.code) ? 'refused' : closing ? 'interrupted' : controller.signal.aborted ? 'stopped' : 'failed', code: failure.code, reason: failure.reason});
      }
      if (!controller.signal.aborted && !closing && allowed(job.account) && !isPaused(source)) log('novel_job_failed', {name: safeName(error)});
    } finally {
      reservedBytes -= reservation;
      if (storedKey) {
        try { await storage.remove(storedKey); update(store.get(id), {pending_key: null}); } catch (error) {
          update(store.get(id), {state: 'failed', code: 'cleanup_failed', reason: '任务未成功，暂存文件清理未确认，请联系维护者。', orphan_key: storedKey});
          log('novel_cleanup_failed', {name: safeName(error)});
        }
      }
    }
  }
  async function sweep() {
    let removed = 0;
    for (let job of store.all()) {
      if (OPEN.includes(job.state) || runners.has(job.job_id)) continue;
      const key = job.orphan_key ?? (job.artifact?.expires_at <= now() ? job.artifact.key : null);
      if (key) {
        await storage.remove(key);
        job = update(job, {state: job.artifact ? 'expired' : job.state, artifact: null, orphan_key: null, pending_key: null});
        removed++;
      }
      if (job.forget_at <= now() && !job.artifact && !job.orphan_key) store.drop(job.job_id);
    }
    return {removed};
  }
  try {
    for (const job of store.all()) if (OPEN.includes(job.state)) update(job, {state: 'interrupted', orphan_key: job.pending_key ?? null,
      pending_key: null, code: 'interrupted', reason: '服务曾停止，未完成任务不会自动续传。'});
    for (const entry of await readdir(config.workRoot)) await rm(join(config.workRoot, entry), {recursive: true, force: true});
  } catch (error) { store.close(); throw error; }

  function find(input) {
      if (!novelInput(input, ['job_id']) || typeof input.job_id !== 'string' || !/^novel-[0-9a-f-]{36}$/u.test(input.job_id)) return invalid();
      const job = store.get(input.job_id);
      return job?.account === input.account.id ? publicJob(job) : fail('not_found', '没有找到这条任务。');
  }
  const api = {
    async search(input, signal) {
      if (!accepts(input) || !novelInput(input, ['query', 'author', 'passback', ...(config.web ? ['source', 'hongguo_series_id', 'search_in'] : [])])
        || (input.search_in !== undefined && (!['catalog','platform'].includes(input.search_in)
          || input.hongguo_series_id !== undefined || input.search_in === 'platform' && novelBookId({bookId:typeof input.query === 'string' ? input.query.trim() : null, source:platform(input)})))
        || (input.hongguo_series_id !== undefined
          ? input.query !== undefined || typeof input.hongguo_series_id !== 'string' || !/^\d{1,30}$/u.test(input.hongguo_series_id)
          : typeof input.query !== 'string' || !input.query.trim() || input.query.length > 256 || /[\p{Cc}\p{Cs}]/u.test(input.query))
        || (input.author !== undefined && (typeof input.author !== 'string' || !input.author.trim() || input.author.length > 256 || /\p{Cc}/u.test(input.author)))
        || (input.passback !== undefined && (typeof input.passback !== 'string' || !input.passback || input.passback.length > 4096 || /\p{Cc}/u.test(input.passback)))) return invalid();
      return metadata(input, signal, async (path, inner) => {
        const result = await engine.search(input.query?.trim() ?? '', input.passback, path, inner, platform(input), input);
        const failure = acceptResponse(result, inner, platform(input), input.account.id);
        if (failure) return failure;
        if (!Array.isArray(result.items) || result.items.length > config.maxCatalogChapters || typeof result.hasMore !== 'boolean'
          || (result.hasMore ? typeof result.nextPassback !== 'string' || !result.nextPassback || result.nextPassback.length > 4096 : result.nextPassback !== null)) return fail('invalid_catalog', '来源搜索结果未通过校验。');
        const books = result.items.map(item => novelBook(item, config.web ? platform(input) : undefined));
        if (books.some(book => !book) || new Set(books.map(book => book.bookId)).size !== books.length) return fail('invalid_catalog', '来源搜索结果未通过校验。');
        return {ok: true, ...(config.web ? {source: platform(input), match: result.match, ...(result.relation ? {relation: result.relation} : {})} : {}), items: books.filter(book => input.author === undefined || book.author === input.author.trim()), hasMore: result.hasMore, nextPassback: result.nextPassback};
      });
    },
    async info(input, signal) {
      const offset = input?.offset ?? 0, limit = input?.limit ?? Math.min(50, config.maxCatalogPageSize);
      if (!accepts(input) || !novelInput(input, ['bookId', 'url', 'offset', 'limit', 'catalog_sha256', 'source']) || !novelBookId(input)
        || !Number.isSafeInteger(offset) || offset < 0 || !Number.isSafeInteger(limit) || limit < 1 || limit > config.maxCatalogPageSize
        || (input.catalog_sha256 !== undefined && !hashPattern.test(input.catalog_sha256)) || (offset > 0 && !input.catalog_sha256)) return invalid();
      if (!config.web && store.blocked(`book:${novelBookId(input)}`, now())) return paid();
      return metadata(input, signal, async (path, inner) => {
        const result = await catalog(novelBookId(input), path, inner, platform(input), input.account.id);
        if (result.ok === false) return result;
        if (input.catalog_sha256 && input.catalog_sha256 !== result.sha256) return fail('catalog_changed', '目录已变化，请从第一页重新核对。');
        if (offset > result.chapters.length) return invalid();
        return {ok: true, book: result.book, catalog: {chapterCount: result.chapters.length, sha256: result.sha256, observed_at: now()},
          chapters: result.chapters.slice(offset, offset + limit).map((chapter, index) => ({index: offset + index + 1, ...chapter})),
          page: {offset, limit, nextOffset: offset + limit < result.chapters.length ? offset + limit : null}, ...scope, ...(result.book.edition ? {scope: 'approved-edition'} : {}), downloadVerified: false, complete: false};
      });
    },
    async submit(input) {
      const id = novelBookId(input);
      const source = platform(input);
      const from = input?.from_chapter, to = input?.to_chapter;
      const range = config.web ? {from: from ?? 1, to: to ?? null} : null;
      if (!accepts(input) || !novelInput(input, ['bookId', 'url', 'request_id', 'expected_catalog_sha256', ...(config.web ? ['source', 'from_chapter', 'to_chapter'] : [])]) || !id
        || ((from !== undefined || to !== undefined) && (!Number.isSafeInteger(from) || from < 1 || !Number.isSafeInteger(to) || to < from || to - from + 1 > config.maxRange))
        || typeof input.request_id !== 'string' || !/^[A-Za-z0-9_-]{1,128}$/u.test(input.request_id)
        || (input.expected_catalog_sha256 !== undefined && !hashPattern.test(input.expected_catalog_sha256))) return invalid();
      const fingerprint = digest(JSON.stringify({bookId: id, ...(config.web ? {source, range} : {}), expected: input.expected_catalog_sha256 ?? null}));
      const previous = store.request(input.account.id, input.request_id);
      if (previous) return previous.fingerprint === fingerprint ? publicJob(previous) : fail('idempotency_conflict', '同一请求编号已用于不同参数，请勿改写重试请求。');
      if (!config.web && store.blocked(`book:${id}`, now())) return paid();
      if (!available(input.account.id) || store.all().length >= config.maxJobs) return busy();
      const reusable = input.expected_catalog_sha256 ? store.all().find(job => job.account === input.account.id && job.state === 'done'
        && (job.source ?? 'offline') === source && (!config.web || job.range.from === from && job.range.to === to
          || from === undefined && job.range.from === 1 && job.range.to === Math.min(job.catalog.chapterCount, config.maxRange, 20))
        && job.book.bookId === id && job.catalog.sha256 === input.expected_catalog_sha256 && job.artifact.expires_at > now()) : null;
      if (reusable) {
        if (!await storage.verify(reusable.artifact.key, reusable.artifact)) return fail('invalid_download', '保留文件未通过摘要校验，未复用；请明确重新下载。');
        if (!allowed(input.account.id)) return denied();
        const raced = store.request(input.account.id, input.request_id);
        if (raced) return raced.fingerprint === fingerprint ? publicJob(raced) : fail('idempotency_conflict', '同一请求编号已用于不同参数。');
        if (store.all().length >= config.maxJobs || reusable.artifact.expires_at <= now()) return busy();
        return publicJob(save({...reusable, job_id: `novel-${randomUUID()}`, request_id: input.request_id, fingerprint, reused: true,
          expected_catalog_sha256: input.expected_catalog_sha256, created_at: now(), updated_at: now(), forget_at: now() + 2 * config.retainMs}));
      }
      if (isPaused(platform(input))) return cooldown(platform(input));
      const job = save({...(config.web ? {source, range} : {}), job_id: `novel-${randomUUID()}`, account: input.account.id, request_id: input.request_id, fingerprint,
        expected_catalog_sha256: input.expected_catalog_sha256 ?? null, state: 'queued', book: {bookId: id}, created_at: now(), updated_at: now(), forget_at: now() + 2 * config.retainMs});
      count(job.account, source, 'jobs');
      const controller = new AbortController(), pending = runJob(job.job_id, controller);
      runners.set(job.job_id, {controller, pending});
      pending.finally(() => { runners.delete(job.job_id); }).catch(error => { closing = true; lifetime.abort(); log('novel_state_untrusted', {name: safeName(error)}); });
      return publicJob(job);
    },
    get(input) { return find(input); },
    async links(input) {
      if (!novelInput(input, ['job_id', 'ttl_sec'])) return invalid();
      const found = find({account: input.account, job_id: input.job_id});
      if (!found.ok) return found;
      if (found.state !== 'done') return fail(found.state === 'expired' ? 'expired' : 'not_ready', '这条任务目前没有可领取的完整文件。');
      const ttl = input.ttl_sec ?? config.linkTtlSec;
      if (!Number.isSafeInteger(ttl) || ttl < 1 || ttl > config.maxLinkTtlSec) return invalid();
      const job = store.get(input.job_id), artifact = job.artifact;
      if (!await storage.has(artifact.key)) return fail('expired', '文件已不可用，请重新提交。');
      if (!await storage.verify(artifact.key, artifact)) {
        update(job, {state: 'failed', code: 'invalid_download', reason: '保留文件未通过摘要校验，未签发链接。'});
        return fail('invalid_download', '保留文件未通过摘要校验，未签发链接。');
      }
      const signed = await storage.link(artifact.key, {expiresAt: Math.min(now() + ttl * 1000, artifact.expires_at)});
      if (!allowed(job.account)) return denied();
      if (closing) return fail('cancelled', '服务正在停止，未签发取件结果。');
      if (signed.expiresAt <= now() || store.get(job.job_id)?.state !== 'done') return fail('expired', '文件已不可用，请重新提交。');
      return {ok: true, job_id: job.job_id, items: [{...(job.source ? {source: job.source, range: job.range} : {}), bookId: job.book.bookId, url: signed.url, expires_at: signed.expiresAt,
        bytes: artifact.bytes, sha256: artifact.sha256, content_type: 'text/plain; charset=utf-8'}]};
    },
    async stop(input) {
      const found = find(input);
      if (!found.ok) return found;
      const runner = runners.get(input.job_id);
      if (runner) { runner.controller.abort(); await runner.pending; }
      return find(input);
    },
    sweep() { sweepRunning ??= sweep().finally(() => { sweepRunning = null; }); return sweepRunning; },
    usage: range => store.usage(range),
    allowsFile(key) {
      if (!config.web) return true;
      if (closing || !key.startsWith('novels/')) return false;
      const job = store.get(key.split('/')[2]);
      return job?.state === 'done' && job.artifact.key === key && job.artifact.expires_at > now() && allowed(job.account);
    },
    // Only the gateway calls these operations on the private socket. Never project them into the MCP catalog.
    access(input) {
      if (!config.web || closing) return fail('novels_disabled', '小说管理未开启。');
      if (input?.action === 'summary' && Object.keys(input).length === 1) {
        const time = now();
        return {ok: true, denied: store.denied(), today: store.usage({from: time, to: time + 1}), network: config.network};
      }
      if (!novelInput(input, ['action']) || !['check','grant','deny'].includes(input.action)) return invalid();
      const account = input.account.id;
      if (input.action !== 'check') store.setAllowed(account, input.action === 'grant');
      if (input.action === 'deny') {
        const reason = new DOMException('Access revoked', 'NovelAccessRevoked');
        owners.get(account)?.abort(reason);
        for (const [id, runner] of runners) if (store.get(id)?.account === account) runner.controller.abort(reason);
      }
      return {ok: true, allowed: allowed(account)};
    },
    capabilities: () => ({version: 1, enabled: true, chapterPagination: true, sourceBlocked: config.web ? platforms.some(isPaused) : isPaused('offline'),
      ...(config.web ? {sources: platforms, ranges: true, platformSearch: true, memberAccess: true, maxRange: config.maxRange, network: config.network, paused: platforms.filter(isPaused)} : {})}),
    close() {
      closePromise ??= (async () => {
        closing = true; lifetime.abort();
        await Promise.allSettled([...operations, ...requests, ...Array.from(runners.values(), runner => runner.pending), ...(sweepRunning ? [sweepRunning] : [])]);
        store.close();
      })();
      return closePromise;
    },
  };
  for (const name of ['submit', 'links', 'stop']) {
    const operation = api[name];
    api[name] = (...args) => {
      if (closing) return Promise.resolve(fail('cancelled', '服务正在停止，请稍后再请求。'));
      const account = args[0]?.account?.id;
      if (requests.size >= config.maxPending + config.maxActive || (requestAccounts.get(account) ?? 0) >= config.maxPerAccount) return Promise.resolve(busy());
      requestAccounts.set(account, (requestAccounts.get(account) ?? 0) + 1);
      const pending = Promise.resolve().then(() => operation.apply(api, args));
      requests.add(pending);
      const remove = () => { requests.delete(pending); const count = requestAccounts.get(account) - 1; if (count) requestAccounts.set(account, count); else requestAccounts.delete(account); };
      return pending.then(value => { remove(); return value; }, error => { remove(); throw error; });
    };
  }
  for (const name of ['search', 'info', 'submit', 'get', 'links', 'stop']) {
    const invoke = api[name];
    api[name] = function counted(input, ...rest) {
      const account = input?.account?.id;
      if (!closing && typeof account === 'string' && account.length > 0 && account.length <= 256 && accepts(input)) {
        if (!allowed(account)) return name === 'get' ? denied() : Promise.resolve(denied());
        const existing = typeof input.job_id === 'string' && input.job_id.length === 42 ? store.get(input.job_id) : null;
        const source = existing?.account === account ? existing.source ?? 'offline' : input.job_id ? 'unknown' : platform(input);
        count(account, source, name === 'get' ? 'job' : name);
      }
      return invoke.call(api, input, ...rest);
    };
  }
  return api;
}
