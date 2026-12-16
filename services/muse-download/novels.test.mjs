/** Offline novel lifecycle, source refusal, account isolation and exact content receipts over the real service socket. */
import assert from 'node:assert/strict';
import {readdir, readFile, writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {setTimeout as sleep} from 'node:timers/promises';
import {test} from 'node:test';
import {novelConfig} from './novel-config.mjs';
import {openNovels} from './novels.mjs';
import {openNovelStore} from './novel-store.mjs';
import {digest} from './novel-verify.mjs';
import {NOVEL_FIXTURE, downloadCall, fakeNovelEngine, startNovelTestService} from './novel-testing.mjs';
import {startTestService} from './testing.mjs';

const ANA = {id: 'novel-user-a'}, BEN = {id: 'novel-user-b'}, ID = NOVEL_FIXTURE.bookId;
const input = (request_id = 'first', extra = {}) => ({account: ANA, bookId: ID, request_id, ...extra});
async function service(t, options) { const value = await startNovelTestService(options); t.after(() => value.close()); return value; }
const keys = async s => (await readdir(join(s.directory, 'objects'), {recursive: true})).filter(value => value.endsWith('.txt'));

test('novels are optional and reject partial or invalid enabled configuration', () => {
  assert.equal(novelConfig({}, '/tmp/offline'), null);
  for (const env of [{MUSE_DL_NOVEL_ENGINE_DIR: '/plugin'}, {MUSE_DL_NOVEL_PYTHON: '/python'},
    {MUSE_DL_NOVEL_ENGINE_DIR: '/plugin', MUSE_DL_NOVEL_PYTHON: '/python', MUSE_DL_NOVEL_MAX_ACTIVE: '0'},
    {MUSE_DL_NOVEL_ENGINE_DIR: '/plugin', MUSE_DL_NOVEL_PYTHON: '/python', MUSE_DL_NOVEL_MAX_LINK_TTL_SEC: '2'}]) assert.throws(() => novelConfig(env, '/tmp/offline'), TypeError);
});

test('search returns explicit title/author candidates, and info reads a fresh directory without claiming a finished book', async t => {
  const other = {...NOVEL_FIXTURE, bookId: '7000000000000000002', author: '另一作者'};
  const s = await service(t, {books: [NOVEL_FIXTURE, other]});
  assert.deepEqual((await downloadCall(s.socket, '/v1/status')).body.capabilities.novels, {version: 1, enabled: true, chapterPagination: true, sourceBlocked: false});
  assert.equal(s.engine.calls.info.length, 0, 'capability discovery never accesses a source');
  const search = await s.call('search', {account: ANA, query: NOVEL_FIXTURE.title});
  assert.deepEqual(search.body.items.map(book => book.bookId), [ID, other.bookId]);
  assert.equal(s.engine.calls.download.length, 0);
  const byAuthor = await s.call('search', {account: ANA, query: NOVEL_FIXTURE.title, author: '另一作者'});
  assert.deepEqual(byAuthor.body.items.map(book => book.bookId), [other.bookId]);
  const info = (await s.call('info', {account: ANA, url: `https://fanqienovel.com/page/${ID}?source=share`})).body;
  assert.deepEqual([info.ok, info.complete, info.downloadVerified, info.bookFinished, info.scope, info.catalog.chapterCount],
    [true, false, false, null, 'current-published-directory', 2]);
  assert.match(info.catalog.sha256, /^[a-f0-9]{64}$/u);
  await s.call('info', {account: ANA, bookId: ID});
  assert.equal(s.engine.calls.info.length, 2);
  assert.equal((await s.call('submit', {account: ANA, title: NOVEL_FIXTURE.title, request_id: 'no-selection'})).status, 400);
  assert.deepEqual(await keys(s), []);
});

test('same-user retries are idempotent; verified TXT stays private until its owner receives a short bearer link', async t => {
  const logs = [], s = await service(t, {log: (event, fields) => logs.push({event, fields})});
  const opened = (await s.call('submit', input())).body;
  const repeated = (await s.call('submit', {account: ANA, url: `https://fanqienovel.com/page/${ID}`, request_id: 'first'})).body;
  assert.equal(repeated.job_id, opened.job_id);
  const done = await s.wait(ANA, opened.job_id);
  assert.deepEqual([done.state, done.complete, done.downloadVerified, done.catalog.chapterCount, done.bookFinished], ['done', true, true, 2, null]);
  assert.equal(s.engine.calls.download.length, 1);
  assert.equal((await s.call('submit', input())).body.job_id, opened.job_id);
  const links = (await s.call('links', {account: ANA, job_id: opened.job_id, ttl_sec: 30})).body;
  const link = links.items[0], url = new URL(link.url);
  const file = await fetch(`http://127.0.0.1:${s.port}${url.pathname}`), bytes = Buffer.from(await file.arrayBuffer());
  assert.equal(file.headers.get('content-type'), 'text/plain; charset=utf-8');
  assert.equal(file.headers.get('x-content-type-options'), 'nosniff');
  assert.equal(file.headers.get('content-disposition'), `attachment; filename="${ID}.txt"`);
  assert.equal(digest(bytes), link.sha256);
  assert.equal(bytes.length, link.bytes);
  assert.equal(link.expires_at <= Date.now() + 30000, true);
  assert.equal((await fetch(`http://127.0.0.1:${s.port}${url.pathname}`)).status, 200, 'a copied bearer link is usable within its lifetime');
  // Change a full byte. The last base64url character can contain unused bits.
  const [prefix, encoded] = url.pathname.split(".");
  const changed = Buffer.from(encoded, "base64url");
  changed[0] ^= 1;
  const modified = prefix + "." + changed.toString("base64url");
  assert.notEqual(modified, url.pathname);
  assert.equal((await fetch(`http://127.0.0.1:${s.port}${modified}`)).status, 403);
  const text = JSON.stringify({opened, done, links, logs});
  for (const privateValue of [s.directory, '/offline/python', NOVEL_FIXTURE.chapters[0].body, 'device_id', 'outputDir']) assert.equal(text.includes(privateValue), false);
  for (const action of ['job', 'stop', 'links']) {
    const value = await s.call(action, {account: BEN, job_id: opened.job_id});
    assert.deepEqual([value.status, value.body.code], [404, 'not_found']);
  }
  assert.equal((await s.call('links', {account: ANA, job_id: opened.job_id, ttl_sec: 3601})).status, 400);
  assert.equal((await s.call('submit', input('first', {bookId: '7000000000000000002'}))).body.code, 'idempotency_conflict');
});

test('unknown settings, ranges, arbitrary URLs and identity fields never reach the source', async t => {
  const s = await service(t);
  for (const extra of [{outputDir: '/tmp/stolen'}, {bookIds: [ID, ID]}, {chapters: [1]}, {proxy: 'http://localhost'},
    {account: {id: 'a', token: 'secret'}}, {url: `https://evil.test/page/${ID}`}, {bookId: 7000000000000000001}]) {
    assert.equal((await s.call('submit', input('unsafe', extra))).status, 400);
  }
  for (const url of [`file:///tmp/${ID}`, `https://fanqienovel.com@evil.test/page/${ID}`, `https://fanqienovel.com/reader/${ID}`, `https://fanqienovel.com:444/page/${ID}`]) {
    assert.equal((await s.call('info', {account: ANA, url})).status, 400);
  }
  assert.equal((await s.call('job', {job_id: 'novel-00000000-0000-0000-0000-000000000000'})).status, 400);
  assert.equal(s.engine.calls.info.length + s.engine.calls.download.length, 0);
});

test('an expected directory mismatch stops before downloading, and a later directory change prevents publication', async t => {
  const s = await service(t);
  const opened = (await s.call('submit', input('wrong-version', {expected_catalog_sha256: '0'.repeat(64)}))).body;
  assert.equal((await s.wait(ANA, opened.job_id)).code, 'catalog_changed');
  assert.equal(s.engine.calls.download.length, 0);
  const books = [structuredClone(NOVEL_FIXTURE)];
  const changed = await service(t, {books, before: async (operation, _args, _signal, calls) => {
    if (operation === 'info' && calls.info.length === 2) books[0].chapters.push({itemId: '7100000000000000003', title: '新增章', body: '新增章\n新的已发布正文。'});
  }});
  const job = await changed.novels.submit(input());
  const result = await changed.wait(ANA, job.job_id);
  assert.deepEqual([result.state, result.code, result.complete], ['failed', 'catalog_changed', false]);
  assert.deepEqual(await keys(changed), []);
  assert.deepEqual(await readdir(changed.config.workRoot), []);
});

test('paid content is refused and a new request key cannot trigger another anonymous attempt for that book', async t => {
  const s = await service(t, {before: async operation => operation === 'download' ? {ok: false, code: 'authorization_required'} : null});
  const opened = await s.novels.submit(input());
  assert.deepEqual([(await s.wait(ANA, opened.job_id)).state, (await s.wait(ANA, opened.job_id)).code], ['refused', 'authorization_required']);
  assert.equal((await s.call('submit', input('new-key'))).body.code, 'authorization_required');
  assert.equal((await s.call('submit', input('first'))).body.job_id, opened.job_id);
  assert.equal(s.engine.calls.download.length, 1);
  assert.deepEqual(await keys(s), []);
});

test('an explicit source refusal blocks every account persistently and drops sensitive engine diagnostics', async t => {
  const logs = [], s = await service(t, {log: (event, fields) => logs.push({event, fields}), before: async () => ({ok: false, code: 'HTTPError',
    sourceStage: 'registration', host: 'log.snssdk.com', networkMode: 'direct', error: {type: 'HTTPError', httpStatus: 429,
      message: 'SECRET_DEVICE_AND_TOKEN /private/runtime/book.txt'}})});
  const result = await s.call('search', {account: ANA, query: '小说'});
  assert.deepEqual([result.status, result.body.code], [429, 'source_refused']);
  assert.equal(JSON.stringify({result, logs}).includes('SECRET_DEVICE_AND_TOKEN'), false);
  assert.equal((await s.call('info', {account: BEN, bookId: ID})).body.code, 'source_refused');
  assert.equal((await s.call('submit', input())).body.code, 'source_refused');
  assert.equal(s.engine.calls.search.length, 1);
  await s.novels.close();
  const other = fakeNovelEngine(), reopened = await openNovels({engine: other, storage: s.storage, config: s.config});
  t.after(async () => { await reopened.close(); await other.dispose(); });
  assert.equal((await reopened.info({account: ANA, bookId: ID})).code, 'source_refused');
  assert.equal(other.calls.info.length, 0);
});

test('stopping queued or running work waits for cancellation and removes every partial file', async t => {
  let entered;
  const started = new Promise(resolve => { entered = resolve; });
  const s = await service(t, {before: async (operation, _args, signal) => {
    if (operation === 'download') { entered(); await sleep(60000, undefined, {signal}); }
  }});
  const first = await s.novels.submit(input('active')); await started;
  const queued = await s.novels.submit(input('queued'));
  assert.equal((await s.call('stop', {account: ANA, job_id: queued.job_id})).body.state, 'stopped');
  assert.equal((await s.call('stop', {account: ANA, job_id: first.job_id})).body.state, 'stopped');
  assert.equal(s.engine.calls.download.length, 1);
  assert.deepEqual(await keys(s), []);
  assert.deepEqual(await readdir(s.config.workRoot), []);
  assert.equal((await s.call('links', {account: ANA, job_id: first.job_id})).body.code, 'not_ready');
});

test('resource bounds reject excess jobs while idempotent retries still return the original', async t => {
  let entered;
  const started = new Promise(resolve => { entered = resolve; });
  const s = await service(t, {config: {maxPerAccount: 1}, before: async (operation, _args, signal) => {
    if (operation === 'download') { entered(); await sleep(60000, undefined, {signal}); }
  }});
  const first = await s.novels.submit(input()); await started;
  assert.equal((await s.novels.submit(input('other'))).code, 'busy');
  assert.equal((await s.novels.submit(input())).job_id, first.job_id);
  await s.novels.stop({account: ANA, job_id: first.job_id});
});

test('chapter order, exact body hashes, UTF-8 and complete flags are required before publication', async t => {
  for (const kind of ['wrong-id', 'wrong-body', 'invalid-utf8', 'incomplete']) {
    const s = await service(t, {before: async (operation, args) => {
      if (operation !== 'download') return null;
      const body = '第一章\n虚构正文', text = `${NOVEL_FIXTURE.title}\n\n${body}\n\n${body}\n\n`, file = `${ID}.txt`;
      await writeFile(join(args.staging, file), kind === 'invalid-utf8' ? Buffer.from([255, 254, 0]) : text);
      return {ok: true, complete: kind !== 'incomplete', items: [{bookId: ID, title: NOVEL_FIXTURE.title, chapterCount: 2, downloadedChapters: 2,
        complete: true, scope: 'current-published-directory', file, bytes: kind === 'invalid-utf8' ? 3 : Buffer.byteLength(text),
        sha256: digest(kind === 'invalid-utf8' ? Buffer.from([255, 254, 0]) : text),
        chapters: NOVEL_FIXTURE.chapters.map((chapter, index) => ({itemId: kind === 'wrong-id' && !index ? '7999999999999999999' : chapter.itemId,
          title: chapter.title, characters: Array.from(body).length, sha256: kind === 'wrong-body' ? '0'.repeat(64) : digest(body)}))}]};
    }});
    const opened = await s.novels.submit(input());
    assert.equal((await s.wait(ANA, opened.job_id)).state, 'failed', kind);
    assert.deepEqual(await keys(s), [], kind);
    assert.deepEqual(await readdir(s.config.workRoot), [], kind);
  }
});

test('expiry revokes bearer links and sweeping removes TXT while keeping the old drama interface usable', async t => {
  let now = Date.now();
  const s = await service(t, {now: () => now, config: {retainMs: 60000}});
  const opened = await s.novels.submit(input()), done = await s.wait(ANA, opened.job_id);
  const link = (await s.call('links', {account: ANA, job_id: done.job_id, ttl_sec: 1})).body.items[0];
  now += 2000;
  assert.equal((await fetch(`http://127.0.0.1:${s.port}${new URL(link.url).pathname}`)).status, 403);
  now += 60000;
  assert.equal((await s.call('job', {account: ANA, job_id: done.job_id})).body.state, 'expired');
  assert.equal((await s.call('links', {account: ANA, job_id: done.job_id})).body.code, 'expired');
  await s.novels.sweep(); assert.deepEqual(await keys(s), []);
  const drama = await s.jobs.start({account: ANA, series_id: '7500000000000000001'});
  assert.equal(drama.ok, true);
  for (let count = 0; count < 100 && ['queued', 'running'].includes(s.jobs.get(ANA.id, drama.job_id).state); count++) await sleep(5);
  assert.equal(s.jobs.get(ANA.id, drama.job_id).state, 'done');
  assert.equal(s.hongguo.calls.info.length > 0, true);
});

test('disabled novel routes preserve old service status and do not load a novel engine', async t => {
  const root = await service(t);
  const old = await startTestService({socket: join(root.directory, 'old-s')}); t.after(() => old.close());
  assert.deepEqual((await downloadCall(old.socket, '/v1/status')).body.capabilities.novels,
    {version: 1, enabled: false, chapterPagination: false, sourceBlocked: false});
  assert.deepEqual([(await downloadCall(old.socket, '/v1/novels/info', {account: ANA, bookId: ID})).status,
    (await downloadCall(old.socket, '/v1/novels/info', {account: ANA, bookId: ID})).body.code], [503, 'novels_disabled']);
});

test('chapter pagination binds later pages to a fresh matching directory version', async t => {
  const books = [structuredClone(NOVEL_FIXTURE)], s = await service(t, {books});
  const first = (await s.call('info', {account: ANA, bookId: ID, limit: 1})).body;
  assert.deepEqual([first.chapters.map(chapter => chapter.index), first.page.nextOffset], [[1], 1]);
  assert.equal((await s.call('info', {account: ANA, bookId: ID, offset: 1, limit: 1})).status, 400);
  const second = (await s.call('info', {account: ANA, bookId: ID, offset: 1, limit: 1, catalog_sha256: first.catalog.sha256})).body;
  assert.deepEqual([second.chapters.map(chapter => chapter.itemId), second.page.nextOffset], [[books[0].chapters[1].itemId], null]);
  books[0].chapters[0].title = '改过的章节标题';
  const changed = await s.call('info', {account: ANA, bookId: ID, offset: 1, limit: 1, catalog_sha256: first.catalog.sha256});
  assert.equal(changed.body.code, 'catalog_changed'); assert.equal(changed.body.chapters, undefined);
  assert.equal((await s.call('info', {account: ANA, bookId: ID, limit: 201})).status, 400);
});

test('source cooldown expires without automatic attempts, while a paid book never blocks another book', async t => {
  let now = Date.now(), reject = true;
  const books = [NOVEL_FIXTURE, {...NOVEL_FIXTURE, bookId: '7000000000000000002'}];
  const s = await service(t, {books, now: () => now, config: {refusalPauseMs: 1000}, before: async (operation, args) => {
    if (operation === 'search' && reject) { reject = false; return {ok: false, code: 'platform_rejected'}; }
    if (operation === 'download' && args.bookIds[0] === ID) return {ok: false, code: 'authorization_required'};
  }});
  assert.equal((await s.call('search', {account: ANA, query: '小说'})).body.code, 'source_refused');
  now += 1001; await sleep(5); assert.equal(s.engine.calls.search.length, 1);
  assert.equal((await s.call('search', {account: BEN, query: '小说'})).body.ok, true);
  const denied = await s.novels.submit(input()); assert.equal((await s.wait(ANA, denied.job_id)).state, 'refused');
  const accepted = await s.novels.submit(input('other-book', {account: BEN, bookId: books[1].bookId}));
  assert.equal((await s.wait(BEN, accepted.job_id)).state, 'done');
});

test('shutdown persists interruption and restarting never resumes an unfinished novel', async t => {
  let entered;
  const started = new Promise(resolve => { entered = resolve; });
  const s = await service(t, {before: async (operation, _args, signal) => {
    if (operation === 'download') { entered(); await sleep(60000, undefined, {signal}); }
  }});
  const opened = await s.novels.submit(input()); await started; await s.novels.close();
  const engine = fakeNovelEngine(), reopened = await openNovels({engine, storage: s.storage, config: s.config});
  t.after(async () => { await reopened.close(); await engine.dispose(); });
  assert.equal(reopened.get({account: ANA, job_id: opened.job_id}).state, 'interrupted');
  assert.equal(engine.calls.info.length + engine.calls.download.length, 0);
  assert.deepEqual(await readdir(s.config.workRoot), []);
});

test('a verified same-account directory version can be collected again without downloading or becoming a shared library', async t => {
  const s = await service(t), original = await s.novels.submit(input());
  const done = await s.wait(ANA, original.job_id);
  const again = await s.novels.submit(input('collect-again', {expected_catalog_sha256: done.catalog.sha256}));
  assert.deepEqual([again.state, again.reused, again.artifact.sha256], ['done', true, done.artifact.sha256]);
  assert.equal((await s.novels.submit(input('collect-again', {expected_catalog_sha256: done.catalog.sha256}))).job_id, again.job_id);
  assert.equal(s.engine.calls.download.length, 1);
  const other = await s.novels.submit(input('collect-again', {account: BEN, expected_catalog_sha256: done.catalog.sha256}));
  assert.equal((await s.wait(BEN, other.job_id)).state, 'done');
  assert.equal(s.engine.calls.download.length, 2, 'no other account inherits a private result');
});

test('storage limits stop before fetching chapters, and crash-recovery deletes a journaled unpublished object', async t => {
  const full = await service(t, {config: {maxStoredBytes: 1}});
  const declined = await full.novels.submit(input());
  assert.equal((await full.wait(ANA, declined.job_id)).code, 'busy');
  assert.equal(full.engine.calls.download.length, 0);
  const s = await service(t); await s.novels.close();
  const job_id = 'novel-00000000-0000-0000-0000-000000000001', key = `novels/${digest(ANA.id)}/${job_id}/${ID}.txt`;
  const path = join(s.directory, 'unpublished.txt'); await writeFile(path, 'unpublished invented text'); await s.storage.put(key, path);
  const db = openNovelStore(s.config.database);
  db.save({job_id, account: ANA.id, request_id: 'crashed', fingerprint: '0'.repeat(64), state: 'running', book: {bookId: ID}, pending_key: key,
    created_at: Date.now(), updated_at: Date.now(), forget_at: Date.now() + 86400000}); db.close();
  const engine = fakeNovelEngine(), recovered = await openNovels({engine, storage: s.storage, config: s.config});
  t.after(async () => { await recovered.close(); await engine.dispose(); });
  assert.equal(recovered.get({account: ANA, job_id}).state, 'interrupted');
  await recovered.sweep(); assert.deepEqual(await keys(s), []);
  assert.equal(engine.calls.download.length, 0);
});

test('cancel during storage waits for cleanup and never exposes a success or a partial link', async t => {
  const s = await service(t), put = s.storage.put;
  let reached, release;
  const uploading = new Promise(resolve => { reached = resolve; }), finishUpload = new Promise(resolve => { release = resolve; });
  s.storage.put = async (...args) => { await put(...args); reached(); await finishUpload; };
  const opened = await s.novels.submit(input()); await uploading;
  const stopping = s.novels.stop({account: ANA, job_id: opened.job_id});
  release(); const stopped = await stopping;
  assert.equal(stopped.state, 'stopped'); assert.equal(stopped.complete, false);
  assert.equal((await s.call('links', {account: ANA, job_id: opened.job_id})).body.code, 'not_ready');
  assert.deepEqual(await keys(s), []);
});

test('stored corruption is detected before version reuse or link issuance', async t => {
  const s = await service(t), opened = await s.novels.submit(input()), done = await s.wait(ANA, opened.job_id);
  const path = join(s.directory, 'objects', (await keys(s))[0]); await writeFile(path, 'tampered invented file');
  const reused = await s.novels.submit(input('corrupt-reuse', {expected_catalog_sha256: done.catalog.sha256}));
  assert.equal(reused.code, 'invalid_download'); assert.equal(s.engine.calls.download.length, 1);
  const links = (await s.call('links', {account: ANA, job_id: done.job_id})).body;
  assert.equal(links.code, 'invalid_download'); assert.equal(links.items, undefined);
  assert.equal(s.novels.get({account: ANA, job_id: done.job_id}).complete, false);
});

test('the complete TXT including its title must fit the configured book byte budget', async t => {
  const s = await service(t, {config: {maxBookBytes: 30}}), opened = await s.novels.submit(input());
  const result = await s.wait(ANA, opened.job_id);
  assert.deepEqual([result.state, result.code], ['failed', 'invalid_download']);
  assert.deepEqual(await keys(s), []);
});
