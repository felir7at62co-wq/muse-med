/** Account-owned novel work: explicit selection, bounded execution, verified atomic publication and honest terminal states. */
import {randomUUID} from 'node:crypto';
import {mkdir, readdir, rm, statfs} from 'node:fs/promises';
import {join} from 'node:path';
import {createGate} from './gate.mjs';
import {openNovelStore} from './novel-store.mjs';
import {digest, hashPattern, novelBook, novelBookId, novelCatalog, novelFailure as fail, novelInput, novelSourceFailure, verifyNovelDownload} from './novel-verify.mjs';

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
  let refused = new AbortController();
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
      reused: job.reused ?? false,
      ...(job.catalog ? {catalog: job.catalog} : {}), ...(state === 'done' ? {artifact: {bytes: job.artifact.bytes, sha256: job.artifact.sha256, expires_at: job.artifact.expires_at}} : {}),
      ...(expired ? {code: 'expired', reason: '文件保留时间已过，请重新提交。'} : job.code ? {code: job.code, reason: job.reason} : {})};
  };
  function sourceFailure(result, id) {
    const failure = novelSourceFailure(result);
    if (failure.code === 'source_refused') { store.block('source', now() + config.refusalPauseMs); refused.abort(); log('novel_source_blocked'); }
    if (failure.code === 'authorization_required' && id) store.block(`book:${id}`, now() + config.retainMs);
    return failure;
  }
  function execute(account, callSignal, action) {
    if (store.blocked('source', now())) return Promise.resolve(blocked());
    if (!available(account) || (refused.signal.aborted && operations.size)) return Promise.resolve(busy());
    if (refused.signal.aborted) refused = new AbortController();
    const signal = AbortSignal.any([lifetime.signal, refused.signal, AbortSignal.timeout(config.callTimeoutMs), ...(callSignal ? [callSignal] : [])]);
    accounts.set(account, (accounts.get(account) ?? 0) + 1);
    const pending = (async () => {
      const release = await slots.enter(1, signal);
      try { signal.throwIfAborted(); return await action(signal); } finally { release(); }
    })();
    operations.add(pending);
    const settle = () => { operations.delete(pending); const count = accounts.get(account) - 1; if (count) accounts.set(account, count); else accounts.delete(account); };
    return pending.then(value => { settle(); return value; }, error => { settle(); throw error; });
  }
  async function temporary(action) {
    const path = join(config.workRoot, randomUUID());
    await mkdir(path, {mode: 0o700});
    try { return await action(path); } finally { await rm(path, {recursive: true, force: true}); }
  }
  async function metadata(input, signal, action) {
    try { return await execute(input.account.id, signal, inner => temporary(path => action(path, inner))); }
    catch (error) {
      if (store.blocked('source', now())) return blocked();
      if (signal?.aborted || closing) return fail('cancelled', '请求已取消，没有创建下载任务。');
      log('novel_metadata_failed', {name: safeName(error)});
      return fail('internal_error', '小说服务处理失败，请联系维护者。');
    }
  }
  async function catalog(id, workspace, signal) {
    const result = await engine.info(id, workspace, signal);
    signal.throwIfAborted();
    if (!result?.ok) return sourceFailure(result, id);
    return novelCatalog(result, id, config.maxCatalogChapters) ?? fail('invalid_catalog', '来源目录不完整或超出服务上限，未下载正文。');
  }
  async function runJob(id, controller) {
    let storedKey, reservation = 0;
    try {
      const initial = store.get(id);
      const result = await execute(initial.account, controller.signal, signal => temporary(async workspace => {
        let job = update(store.get(id), {state: 'running'});
        const before = await catalog(job.book.bookId, workspace, signal);
        if (before.ok === false) return before;
        if (job.expected_catalog_sha256 && job.expected_catalog_sha256 !== before.sha256) return fail('catalog_changed', '目录已变化，请核对当前目录后重新提交。');
        job = update(job, {book: before.book, catalog: {chapterCount: before.chapters.length, sha256: before.sha256, observed_at: now()}});
        const disk = await statfs(config.workRoot);
        const stored = new Map(store.all().filter(item => item.artifact).map(item => [item.artifact.key, item.artifact.bytes]));
        const reserve = config.maxBookBytes + 4096;
        if (disk.bavail * disk.bsize < config.minFreeBytes + reservedBytes + reserve
          || [...stored.values()].reduce((sum, bytes) => sum + bytes, 0) + reservedBytes + reserve > config.maxStoredBytes) return busy();
        reservation = reserve; reservedBytes += reservation;
        const downloaded = await engine.download(job.book.bookId, workspace, signal);
        signal.throwIfAborted();
        if (!downloaded?.ok) return sourceFailure(downloaded, job.book.bookId);
        const verified = await verifyNovelDownload(downloaded, before, workspace, config);
        if (!verified) return fail('invalid_download', 'TXT 或逐章收据校验失败，未发布正文。');
        const after = await catalog(job.book.bookId, workspace, signal);
        if (after.ok === false) return after;
        if (after.sha256 !== before.sha256) return fail('catalog_changed', '下载期间目录发生变化，未发布过时或缺章文件。');
        signal.throwIfAborted();
        storedKey = `novels/${digest(job.account)}/${job.job_id}/${job.book.bookId}.txt`;
        update(store.get(id), {pending_key: storedKey});
        await storage.put(storedKey, verified.path, {contentType: 'text/plain; charset=utf-8'});
        signal.throwIfAborted();
        return {ok: true, artifact: {key: storedKey, bytes: verified.bytes, sha256: verified.sha256, expires_at: now() + config.retainMs}};
      }));
      if (result.ok === true) {
        controller.signal.throwIfAborted(); lifetime.signal.throwIfAborted(); refused.signal.throwIfAborted();
        update(store.get(id), {state: 'done', artifact: result.artifact, pending_key: null}); storedKey = undefined;
      }
      if (result.ok === false && OPEN.includes(store.get(id).state)) update(store.get(id), {state: ['authorization_required', 'source_refused'].includes(result.code) ? 'refused' : 'failed', code: result.code, reason: result.reason});
    } catch (error) {
      const job = store.get(id);
      if (OPEN.includes(job.state)) {
        const failure = store.blocked('source', now()) ? blocked() : controller.signal.aborted || closing
          ? fail(closing ? 'interrupted' : 'cancelled', closing ? '服务已停止，未完成任务不会自动续传。' : '任务已停止，未发布部分正文。')
          : fail('internal_error', '小说服务处理失败，未发布正文。');
        update(job, {state: failure.code === 'source_refused' ? 'refused' : closing ? 'interrupted' : controller.signal.aborted ? 'stopped' : 'failed', code: failure.code, reason: failure.reason});
      }
      if (!controller.signal.aborted && !closing && !store.blocked('source', now())) log('novel_job_failed', {name: safeName(error)});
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

  const api = {
    async search(input, signal) {
      if (!novelInput(input, ['query', 'author', 'passback']) || typeof input.query !== 'string' || !input.query.trim() || input.query.length > 256
        || /\p{Cc}/u.test(input.query) || (input.author !== undefined && (typeof input.author !== 'string' || !input.author.trim() || input.author.length > 256 || /\p{Cc}/u.test(input.author)))
        || (input.passback !== undefined && (typeof input.passback !== 'string' || !input.passback || input.passback.length > 4096 || /\p{Cc}/u.test(input.passback)))) return invalid();
      return metadata(input, signal, async (path, inner) => {
        const result = await engine.search(input.query.trim(), input.passback, path, inner);
        inner.throwIfAborted();
        if (!result?.ok) return sourceFailure(result);
        if (!Array.isArray(result.items) || result.items.length > config.maxCatalogChapters || typeof result.hasMore !== 'boolean'
          || (result.hasMore ? typeof result.nextPassback !== 'string' || !result.nextPassback || result.nextPassback.length > 4096 : result.nextPassback !== null)) return fail('invalid_catalog', '来源搜索结果未通过校验。');
        const books = result.items.map(novelBook);
        if (books.some(book => !book) || new Set(books.map(book => book.bookId)).size !== books.length) return fail('invalid_catalog', '来源搜索结果未通过校验。');
        return {ok: true, items: books.filter(book => input.author === undefined || book.author === input.author.trim()), hasMore: result.hasMore, nextPassback: result.nextPassback};
      });
    },
    async info(input, signal) {
      const offset = input?.offset ?? 0, limit = input?.limit ?? Math.min(50, config.maxCatalogPageSize);
      if (!novelInput(input, ['bookId', 'url', 'offset', 'limit', 'catalog_sha256']) || !novelBookId(input)
        || !Number.isSafeInteger(offset) || offset < 0 || !Number.isSafeInteger(limit) || limit < 1 || limit > config.maxCatalogPageSize
        || (input.catalog_sha256 !== undefined && !hashPattern.test(input.catalog_sha256)) || (offset > 0 && !input.catalog_sha256)) return invalid();
      if (store.blocked(`book:${novelBookId(input)}`, now())) return paid();
      return metadata(input, signal, async (path, inner) => {
        const result = await catalog(novelBookId(input), path, inner);
        if (result.ok === false) return result;
        if (input.catalog_sha256 && input.catalog_sha256 !== result.sha256) return fail('catalog_changed', '目录已变化，请从第一页重新核对。');
        if (offset > result.chapters.length) return invalid();
        return {ok: true, book: result.book, catalog: {chapterCount: result.chapters.length, sha256: result.sha256, observed_at: now()},
          chapters: result.chapters.slice(offset, offset + limit).map((chapter, index) => ({index: offset + index + 1, ...chapter})),
          page: {offset, limit, nextOffset: offset + limit < result.chapters.length ? offset + limit : null}, ...scope, downloadVerified: false, complete: false};
      });
    },
    async submit(input) {
      const id = novelBookId(input);
      if (!novelInput(input, ['bookId', 'url', 'request_id', 'expected_catalog_sha256']) || !id
        || typeof input.request_id !== 'string' || !/^[A-Za-z0-9_-]{1,128}$/u.test(input.request_id)
        || (input.expected_catalog_sha256 !== undefined && !hashPattern.test(input.expected_catalog_sha256))) return invalid();
      const fingerprint = digest(JSON.stringify({bookId: id, expected: input.expected_catalog_sha256 ?? null}));
      const previous = store.request(input.account.id, input.request_id);
      if (previous) return previous.fingerprint === fingerprint ? publicJob(previous) : fail('idempotency_conflict', '同一请求编号已用于不同参数，请勿改写重试请求。');
      if (store.blocked(`book:${id}`, now())) return paid();
      if (!available(input.account.id) || store.all().length >= config.maxJobs) return busy();
      const reusable = input.expected_catalog_sha256 ? store.all().find(job => job.account === input.account.id && job.state === 'done'
        && job.book.bookId === id && job.catalog.sha256 === input.expected_catalog_sha256 && job.artifact.expires_at > now()) : null;
      if (reusable) {
        if (!await storage.verify(reusable.artifact.key, reusable.artifact)) return fail('invalid_download', '保留文件未通过摘要校验，未复用；请明确重新下载。');
        const raced = store.request(input.account.id, input.request_id);
        if (raced) return raced.fingerprint === fingerprint ? publicJob(raced) : fail('idempotency_conflict', '同一请求编号已用于不同参数。');
        if (store.all().length >= config.maxJobs || reusable.artifact.expires_at <= now()) return busy();
        return publicJob(save({...reusable, job_id: `novel-${randomUUID()}`, request_id: input.request_id, fingerprint, reused: true,
          expected_catalog_sha256: input.expected_catalog_sha256, created_at: now(), updated_at: now(), forget_at: now() + 2 * config.retainMs}));
      }
      if (store.blocked('source', now())) return blocked();
      const job = save({job_id: `novel-${randomUUID()}`, account: input.account.id, request_id: input.request_id, fingerprint,
        expected_catalog_sha256: input.expected_catalog_sha256 ?? null, state: 'queued', book: {bookId: id}, created_at: now(), updated_at: now(), forget_at: now() + 2 * config.retainMs});
      const controller = new AbortController(), pending = runJob(job.job_id, controller);
      runners.set(job.job_id, {controller, pending});
      pending.finally(() => { runners.delete(job.job_id); }).catch(error => { closing = true; lifetime.abort(); log('novel_state_untrusted', {name: safeName(error)}); });
      return publicJob(job);
    },
    get(input) {
      if (!novelInput(input, ['job_id']) || typeof input.job_id !== 'string' || !/^novel-[0-9a-f-]{36}$/u.test(input.job_id)) return invalid();
      const job = store.get(input.job_id);
      return job?.account === input.account.id ? publicJob(job) : fail('not_found', '没有找到这条任务。');
    },
    async links(input) {
      if (!novelInput(input, ['job_id', 'ttl_sec'])) return invalid();
      const found = this.get({account: input.account, job_id: input.job_id});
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
      if (closing) return fail('cancelled', '服务正在停止，未签发取件结果。');
      if (signed.expiresAt <= now() || store.get(job.job_id)?.state !== 'done') return fail('expired', '文件已不可用，请重新提交。');
      return {ok: true, job_id: job.job_id, items: [{bookId: job.book.bookId, url: signed.url, expires_at: signed.expiresAt,
        bytes: artifact.bytes, sha256: artifact.sha256, content_type: 'text/plain; charset=utf-8'}]};
    },
    async stop(input) {
      const found = this.get(input);
      if (!found.ok) return found;
      const runner = runners.get(input.job_id);
      if (runner) { runner.controller.abort(); await runner.pending; }
      return this.get(input);
    },
    sweep() { sweepRunning ??= sweep().finally(() => { sweepRunning = null; }); return sweepRunning; },
    capabilities: () => ({version: 1, enabled: true, chapterPagination: true, sourceBlocked: store.blocked('source', now())}),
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
  return api;
}
