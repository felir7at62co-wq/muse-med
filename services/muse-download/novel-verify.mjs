/** Validation at the novel request, engine-result and TXT publication boundaries. No raw diagnostics reach callers. */
import {createHash} from 'node:crypto';
import {lstat, readFile, realpath} from 'node:fs/promises';
import {isAbsolute, relative, sep} from 'node:path';

/** Stable failure values are part of the socket protocol, including background job failures.
 * @param {string} code Declared failure category.
 * @param {string} reason Fixed safe explanation.
 * @returns {object} An explicit failure, never a successful download.
 */
export const novelFailure = (code, reason) => ({ok: false, code, reason});
/** SHA-256 of exact bytes or UTF-8 text.
 * @param {string | Uint8Array} value Bytes or text to hash.
 * @returns {string} Lowercase hexadecimal digest.
 */
export const digest = value => createHash('sha256').update(value).digest('hex');
export const hashPattern = /^[a-f0-9]{64}$/u;
const idPattern = /^\d{10,24}$/u;
const seriesBook = /^\d{1,24}(?:_0)?$/u;
const validId = (id, source) => typeof id === 'string' && (source === 'qimao' ? seriesBook : idPattern).test(id);
const text = (value, max = 512) => typeof value === 'string' && value.length <= max && !/[\p{Cc}\p{Cs}]/u.test(value);

/** Only a decimal ID or official page can identify a book; it never becomes a request URL.
 * @param {object} input Untrusted socket input.
 * @returns {string | null} Canonical decimal book ID, or null for an invalid selection.
 */
export function novelBookId(input) {
  if (!input || typeof input !== 'object') return null;
  if (Object.hasOwn(input, 'bookId') === Object.hasOwn(input, 'url')) return null;
  if (validId(input.bookId, input.source)) return input.bookId;
  if (typeof input.url !== 'string') return null;
  try {
    const url = new URL(input.url);
    if (input.source === 'qimao') {
      const match = /^\/shuku\/(\d{1,24}(?:_0)?)\/?$/u.exec(url.pathname);
      return url.origin === 'https://www.qimao.com' && !url.username && !url.password && match ? match[1] : null;
    }
    const match = /^\/page\/(\d{10,24})\/?$/u.exec(url.pathname);
    return url.protocol === 'https:' && url.hostname === 'fanqienovel.com' && !url.port && !url.username && !url.password && match ? match[1] : null;
  } catch (error) { void error; return null; }
}

/** Reject unknown wire fields, including model-controlled paths and engine settings.
 * @param {object} input Untrusted socket input.
 * @param {string[]} allowed Fields the specific operation accepts.
 * @returns {boolean} Whether account and field declarations are valid.
 */
export function novelInput(input, allowed) {
  return input && typeof input === 'object' && !Array.isArray(input) && Object.keys(input).every(key => ['account', ...allowed].includes(key))
    && input.account && typeof input.account === 'object' && !Array.isArray(input.account)
    && Object.keys(input.account).every(key => ['id', 'name'].includes(key))
    && text(input.account.id, 256) && input.account.id.length > 0
    && (input.account.name === undefined || text(input.account.name, 256));
}

/** Project only bounded public bibliographic fields.
 * @param {object} item Engine bibliographic metadata.
 * @param {string} [source] Web platform, absent for the offline engine.
 * @returns {object | null} Safe metadata, or null for invalid fields.
 */
export function novelBook(item, source) {
  if (!item || !validId(item.bookId, source) || (source && item.source !== source) || !text(item.title) || !item.title.trim() || !text(item.author ?? '')
    || (!(source && item.chapterCount === null) && (!Number.isSafeInteger(item.chapterCount) || item.chapterCount < 0))
    || !(item.originalTitle == null || text(item.originalTitle))) return null;
  if (item.edition !== undefined && !(source === 'fanqie' && item.edition === 'approved')) return null;
  return {...item.edition ? {edition: item.edition} : {}, bookId: item.bookId, title: item.title, author: item.author ?? '', originalTitle: item.originalTitle ?? null,
    chapterCount: item.chapterCount, ...(source ? {source} : {}), url: source === 'qimao' ? 'https://www.qimao.com/shuku/' + item.bookId + '/' : `https://fanqienovel.com/page/${item.bookId}`};
}

/** Validate an ordered directory; the digest binds metadata and every chapter ID/title.
 * @param {object} result Untrusted engine directory result.
 * @param {string} id Requested book ID.
 * @param {number} maxChapters Deployment chapter bound.
 * @param {string} [source] Platform to bind into the directory, omitted on legacy offline calls.
 * @returns {object | null} Complete verified directory metadata, or null.
 */
export function novelCatalog(result, id, maxChapters, source) {
  const item = result?.items?.[0], book = novelBook(item, source);
  if (result?.ok !== true || !Array.isArray(result.items) || result.items.length !== 1 || !book || book.bookId !== id || !book.chapterCount
    || book.chapterCount > maxChapters || !Array.isArray(item.chapters) || item.chapters.length !== book.chapterCount) return null;
  if (source && item.chapters.some(chapter => typeof chapter?.free !== 'boolean' || !text(chapter.title) || !chapter.title.trim()
    || !(chapter.words === null || (Number.isSafeInteger(chapter.words) && chapter.words >= 0))
    || !(chapter.updated === null || text(chapter.updated, 64)))) return null;
  if (book.edition && item.chapters.some(row => typeof row.bodySha256 !== 'string' || !hashPattern.test(row.bodySha256))) return null;
  const chapters = item.chapters.map(chapter => ({...(book.edition ? {bodySha256: chapter.bodySha256} : {}), itemId: chapter.itemId, title: chapter.title ?? '',
    ...(source ? {free: chapter.free, words: chapter.words, updated: chapter.updated} : {})}));
  if (chapters.some(chapter => typeof chapter.itemId !== 'string' || !(source ? /^\d{1,30}$/u : idPattern).test(chapter.itemId) || !text(chapter.title))
    || new Set(chapters.map(chapter => chapter.itemId)).size !== chapters.length) return null;
  return {book, chapters, sha256: digest(JSON.stringify({book, chapters}))};
}

/** Map source failures to fixed explanations without copying private diagnostics.
 * @param {object} result Private engine failure.
 * @returns {object} Safe public failure with its handling category.
 */
export function novelSourceFailure(result) {
  if (result?.code === 'novel_denied') return novelFailure('novel_denied', '该账号的小说下载权限已收回。');
  if (result?.code === 'catalog_changed') return novelFailure('catalog_changed', '授权版本已经变更，请重新核对目录。');
  if (result?.code === 'invalid_request') return novelFailure('invalid_request', '搜索页码无效。');
  if (result?.code === 'book_identity_changed') return novelFailure('book_identity_changed', '官网书名或作者与已审核书目不符，已停止。');
  if (result?.code === 'search_unavailable') return novelFailure('search_unavailable', '没有可检索的已授权书目，请使用官网书号或数据站收录结果。');
  if (result?.code === 'invalid_download') return novelFailure('invalid_download', '目标内容超过文件限制，未发布正文。');
  if (result?.code === 'body_unreadable') return novelFailure('body_unreadable', '来源未返回可核对的明文，未发布正文。');
  if (result?.code === 'network_disabled') return novelFailure('network_disabled', '尚未开通官网读取，未发送请求。');
  if (result?.code === 'source_missing') return novelFailure('source_missing', '官网找不到这本书或指定章节。');
  if (result?.code === 'daily_limit') return novelFailure('daily_limit', '今天的章节读取额度不足，已停止。');
  if (result?.code === 'source_limited') return novelFailure('source_limited', '平台限流，已停止，不自动重试。');
  if (result?.code === 'incomplete_chapter') return novelFailure('incomplete_chapter', '网页正文缺失、截断或无法核对，未发布任何章节。');
  if (result?.code === 'invalid_catalog') return novelFailure('invalid_catalog', '网页目录身份、数量或顺序未通过核验。');
  if (result?.code === 'authorization_required') return novelFailure('authorization_required', '来源要求额外授权或付费，未下载正文。');
  if ([401, 403, 429, 444].includes(result?.error?.httpStatus) || ['platform_rejected', 'registration_failed'].includes(result?.code)) return novelFailure('source_refused', '来源拒绝了本次请求；已停止，不自动重试。');
  if (result?.code === 'cancelled') return novelFailure('cancelled', '任务已停止，未发布部分正文。');
  if (result?.code === 'missing_runtime') return novelFailure('missing_runtime', '小说 Python 运行时不可用，请联系服务维护者。');
  return novelFailure('source_failed', '来源读取或引擎校验未成功；未发布正文，不自动重试。');
}

/** Recompute TXT and chapter receipts before storage, refusing links and files outside the workspace.
 * @param {object} result Private engine download result.
 * @param {object} catalog Verified directory.
 * @param {string} workspace Private job staging directory.
 * @param {object} config Deployment byte limits.
 * @returns {Promise<object | null>} Verified private file descriptor, or null for an invalid receipt.
 */
export async function verifyNovelDownload(result, catalog, workspace, config) {
  const item = result?.items?.[0];
  if (result?.ok !== true || result.complete !== true || result.items.length !== 1 || item?.complete !== true
    || item.bookId !== catalog.book.bookId || item.scope !== (catalog.range ? 'chapter-range' : 'current-published-directory')
    || (catalog.range && (item.source !== catalog.book.source || item.from !== catalog.range.from || item.to !== catalog.range.to)) || item.title !== catalog.book.title
    || item.chapterCount !== catalog.chapters.length || item.downloadedChapters !== catalog.chapters.length
    || !Array.isArray(item.chapters) || item.chapters.length !== catalog.chapters.length || !hashPattern.test(item.sha256)
    || typeof item.file !== 'string' || !isAbsolute(item.file)) return null;
  const root = await realpath(workspace), actual = await realpath(item.file), rel = relative(root, actual);
  const stat = await lstat(item.file);
  if (!rel || isAbsolute(rel) || rel === '..' || rel.startsWith(`..${sep}`) || stat.isSymbolicLink() || !stat.isFile()
    || stat.size < 1 || stat.size !== item.bytes || stat.size > config.maxBookBytes) return null;
  const bytes = await readFile(item.file);
  if (digest(bytes) !== item.sha256) return null;
  let content;
  try { content = new TextDecoder('utf-8', {fatal: true}).decode(bytes); } catch (error) { void error; return null; }
  const prefix = `${catalog.book.title}\n\n`;
  if (!content.startsWith(prefix) || !content.endsWith('\n\n') || /[\u0000\ufffd\ue000-\uf8ff]/u.test(content)) return null;
  const bodies = content.slice(prefix.length, -2).split('\n\n');
  if (bodies.length !== catalog.chapters.length) return null;
  for (const [index, chapter] of item.chapters.entries()) {
    const body = bodies[index];
    if (catalog.range && (!body.startsWith(chapter.title + '\n') || !body.slice(chapter.title.length + 1).trim())) return null;
    if (chapter.itemId !== catalog.chapters[index].itemId || chapter.title !== catalog.chapters[index].title
      || !body.trim() || Buffer.byteLength(body) > config.maxChapterBytes || Array.from(body).length !== chapter.characters || digest(body) !== chapter.sha256) return null;
  }
  return {path: item.file, bytes: bytes.length, sha256: digest(bytes)};
}
