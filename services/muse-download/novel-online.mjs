/** Official public pages only. The worker receives a typed selection, never a URL, a session or a destination. */
import {spawn} from 'node:child_process';
import {readNovelIndex} from './novel-index.mjs';
import {writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';
import {fileURLToPath} from 'node:url';
import {digest, novelBook, novelBookId} from './novel-verify.mjs';

const worker = fileURLToPath(new URL('./novel-engine/python/public_reader.py', import.meta.url));
const limit = 16 * 1024 ** 2;
const errorResult = code => ({ok: false, code});
// Match spacing and full-width forms in candidate lists only. Never normalize a book's verified identity.
const searchText = value => value.normalize('NFKC').toLowerCase().replace(/\s+/gu, '');

// The callback settles only on close, after the isolated process and both pipes have gone away.
function invoke(config, input, signal) {
  signal.throwIfAborted();
  return new Promise(resolve => {
    const child = spawn(config.pythonExecutable, ['-I', '-B', '-X', 'utf8', worker], {
      stdio: ['pipe', 'pipe', 'ignore'], env: {}, windowsHide: true,
    });
    const parts = [];
    let size = 0, failure;
    const stop = code => { failure ??= errorResult(code); child.kill('SIGKILL'); };
    const cancel = () => stop('cancelled');
    child.once('error', () => { failure ??= errorResult('missing_runtime'); });
    child.stdin.on('error', () => stop('invalid_response'));
    child.stdout.on('error', () => stop('invalid_response'));
    child.stdout.on('data', part => {
      size += part.length;
      if (size > limit) stop('invalid_response');
      else parts.push(part);
    });
    const timer = setTimeout(() => stop('timeout'), config.requestTimeoutMs);
    child.once('close', code => {
      clearTimeout(timer);
      signal.removeEventListener('abort', cancel);
      if (failure || code !== 0) return resolve(failure ?? errorResult('invalid_response'));
      try { resolve(JSON.parse(new TextDecoder('utf-8', {fatal: true}).decode(Buffer.concat(parts)))); }
      catch (error) { void error; resolve(errorResult('invalid_response')); }
    });
    signal.addEventListener('abort', cancel, {once: true});
    child.stdin.end(JSON.stringify({...input, caFile: config.caFile, timeout: config.requestTimeoutMs / 1000}));
  });
}

/** Open the public reader. Startup validates only local state. A disabled network never sends a request.
 * @param {object} config Validated private service settings.
 * @param {object} [options] Optional deterministic transport and clock for isolated tests.
 * @returns {Promise<object>} Reader for the novel owner, which serializes and cancels its operations.
 */
export async function openOnlineReader(config, {transport = invoke, now = Date.now} = {}) {
  const check = await transport(config, {operation: 'check', approvedCatalog: config.approvedCatalog}, AbortSignal.timeout(config.requestTimeoutMs));
  if (check?.ok !== true || (config.approvedCatalog && !Array.isArray(check.approved))) {
    throw new TypeError('小说服务启动检查失败，请核对 Python、系统证书和授权书目。');
  }
  const index = await readNovelIndex(config.indexPath, config.approvedCatalog ? check.approved : []);
  let nextAt = 0;
  async function request(input, signal, stage, permit) {
    const approved = index?.lookup(input.source, input.bookId)?.edition === 'approved';
    if (!approved && !config.network) return {...errorResult('network_disabled'), sourceStage: stage};
    signal.throwIfAborted();
    const wait = approved ? 0 : nextAt - now();
    if (wait > 0) await delay(wait, undefined, {signal});
    signal.throwIfAborted();
    if (permit && !permit()) return errorResult('daily_limit');
    if (!approved) nextAt = now() + config.intervalMs;
    const response = await transport(config, approved ? {...input, approvedCatalog: config.approvedCatalog} : input, signal);
    if (response?.ok !== true) return {...response, ok: false, sourceStage: stage};
    signal.throwIfAborted();
    return response;
  }

  async function info(bookId, _workspace, signal, source, recheck = false) {
    const main = await request({source, bookId, operation: 'book'}, signal, recheck ? 'catalog-recheck' : 'catalog');
    if (!main.ok) return main;
    const book = main.book;
    if (book?.source !== source || book?.bookId !== bookId || !novelBook(book, source)
      || !book.chapterCount || book.chapterCount > config.maxCatalogChapters) return errorResult('invalid_catalog');
    const indexed = index?.lookup(source, bookId);
    if (indexed && (indexed.edition !== book.edition || indexed.author !== book.author || ![indexed.title, indexed.originalTitle].includes(book.title))) return errorResult('book_identity_changed');
    if (source === 'qimao') {
      const listed = await request({source, bookId, operation: 'directory'}, signal, recheck ? 'catalog-recheck' : 'directory');
      if (!listed.ok) return listed;
      if (!Array.isArray(listed.chapters) || listed.chapters.length !== book.chapterCount
        || listed.chapters.at(-1)?.itemId !== main.latestId) return errorResult('invalid_catalog');
      book.chapters = listed.chapters;
    }
    return {ok: true, items: [book]};
  }

  async function platformSearch(query, author, passback, source, signal) {
    const name = author?.trim();
    const stamp = digest(JSON.stringify([source, query, name ?? null])).slice(0, 24);
    let cursor = source === 'fanqie' ? 0 : 1;
    if (passback !== undefined) {
      const match = /^platform:([A-Fa-f0-9]{24}):([1-9]\d{0,6})$/u.exec(passback);
      if (!match || match[1] !== stamp || Number(match[2]) > 1000000) return errorResult('invalid_request');
      cursor = Number(match[2]);
    }
    const result = await request({operation: 'search', source, query, cursor},
      AbortSignal.any([signal, AbortSignal.timeout(config.searchTimeoutMs)]), 'search');
    if (!result.ok) return result;
    const {items, following} = result;
    const hasMore = following !== null;
    if (!Array.isArray(items) || items.length > 50 || items.some(row => !novelBook(row, source) || row.edition !== undefined)
      || hasMore && (!items.length || !Number.isSafeInteger(following) || following <= cursor || following > 1000000)) {
      return {...errorResult('invalid_catalog'), sourceStage: 'search'};
    }
    const word = searchText(query);
    const exact = items.filter(row => (searchText(row.title).includes(word) || searchText(row.author ?? '').includes(word))
      && (!name || row.author === name));
    return {ok: true, items: exact, match: 'platform', hasMore, nextPassback: hasMore ? 'platform:' + stamp + ':' + following : null};
  }

  async function search(query, passback, workspace, signal, source, {hongguo_series_id: series, author, search_in: mode}) {
    if (mode === 'platform') return platformSearch(query, author, passback, source, signal);
    if (!series && novelBookId({bookId: query, source})) {
      if (passback) return errorResult('invalid_request');
      const found = await info(query, workspace, AbortSignal.any([signal, AbortSignal.timeout(config.searchTimeoutMs)]), source);
      if (!found.ok) return found;
      return {ok: true, match: 'book_id', items: found.items, hasMore: false, nextPassback: null};
    }
    if (!index) return errorResult('search_unavailable');
    const relation = series ? index.links.get(series) ?? {seriesId: series, status: 'not_found'} : null;
    const word = searchText(query);
    const hits = index.books.filter(book => book.source === source && (!author || book.author === author.trim())
      && (relation ? relation.status === 'verified' && relation.source === source && relation.bookId === book.bookId
        : [book.title,book.originalTitle,book.author].some(title => title && searchText(title).includes(word))));
    if (passback && !/^\d{1,6}$/u.test(passback)) return errorResult('invalid_request');
    const start = Number(passback ?? 0);
    if (start > hits.length) return errorResult('invalid_request');
    const hasMore = start + 50 < hits.length;
    return {ok: true, match: series ? 'series_index' : 'title_index', items: hits.slice(start, start + 50), ...(relation ? {relation} : {}),
      hasMore, nextPassback: hasMore ? String(start + 50) : null};
  }

  async function download(bookId, workspace, signal, {book, chapters, range}, permit) {
    const {source} = book;
    const parts = [book.title + '\n\n'], receipts = [];
    let bytes = Buffer.byteLength(parts[0]);
    for (const [i, row] of chapters.entries()) {
      const chapter = range.from + i;
      const result = await request({operation: 'chapter', source, bookId, chapter, row, title: book.title, author: book.author}, signal, 'chapter-download', permit);
      if (!result.ok) return {...result, chapter};
      const text = result.text;
      if (result.itemId !== row.itemId || result.bookId !== bookId || result.title !== row.title || typeof text !== 'string'
        || !text.trim() || /\n\n|[\p{Co}\p{Cs}\ufffd\x00-\x08\x0b-\x1f]/u.test(text)
        || Array.from(text.replace(/\s/gu, '')).length < (row.words ?? 1)) {
        return {...errorResult('incomplete_chapter'), sourceStage: 'chapter-download', chapter};
      }
      const body = row.title + '\n' + text;
      bytes += Buffer.byteLength(body) + 2;
      if (Buffer.byteLength(body) > config.maxChapterBytes || bytes > config.maxBookBytes) return errorResult('invalid_download');
      receipts.push({itemId: row.itemId, title: row.title, characters: Array.from(body).length, sha256: digest(body)});
      parts.push(body + '\n\n');
    }
    const content = parts.join(''), file = join(workspace, bookId + '.txt');
    await writeFile(file, content, {flag: 'wx', mode: 0o600, signal});
    return {ok: true, complete: true, items: [{bookId, source, title: book.title, file, bytes, sha256: digest(content),
      chapters: receipts, scope: 'chapter-range', ...range, complete: true, downloadedChapters: receipts.length, chapterCount: receipts.length}]};
  }
  return {info, search, download, dispose() {}};
}
