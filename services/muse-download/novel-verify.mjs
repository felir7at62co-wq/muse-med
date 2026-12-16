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
const text = (value, max = 512) => typeof value === 'string' && value.length <= max && !/[\p{Cc}\p{Cs}]/u.test(value);

/** Only a decimal ID or official page can identify a book; it never becomes a request URL.
 * @param {object} input Untrusted socket input.
 * @returns {string | null} Canonical decimal book ID, or null for an invalid selection.
 */
export function novelBookId(input) {
  if (!input || typeof input !== 'object') return null;
  if (Object.hasOwn(input, 'bookId') === Object.hasOwn(input, 'url')) return null;
  if (typeof input.bookId === 'string' && idPattern.test(input.bookId)) return input.bookId;
  if (typeof input.url !== 'string') return null;
  try {
    const url = new URL(input.url), match = /^\/page\/(\d{10,24})\/?$/u.exec(url.pathname);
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
 * @returns {object | null} Safe metadata, or null for invalid fields.
 */
export function novelBook(item) {
  if (!item || !idPattern.test(item.bookId) || !text(item.title) || !item.title.trim() || !text(item.author ?? '')
    || !Number.isSafeInteger(item.chapterCount) || item.chapterCount < 0
    || !(item.originalTitle == null || text(item.originalTitle))) return null;
  return {bookId: item.bookId, title: item.title, author: item.author ?? '', originalTitle: item.originalTitle ?? null,
    chapterCount: item.chapterCount, url: `https://fanqienovel.com/page/${item.bookId}`};
}

/** Validate an ordered directory; the digest binds metadata and every chapter ID/title.
 * @param {object} result Untrusted engine directory result.
 * @param {string} id Requested book ID.
 * @param {number} maxChapters Deployment chapter bound.
 * @returns {object | null} Complete verified directory metadata, or null.
 */
export function novelCatalog(result, id, maxChapters) {
  const item = result?.items?.[0], book = novelBook(item);
  if (result?.ok !== true || result.items.length !== 1 || !book || book.bookId !== id || !book.chapterCount
    || book.chapterCount > maxChapters || !Array.isArray(item.chapters) || item.chapters.length !== book.chapterCount) return null;
  const chapters = item.chapters.map(chapter => ({itemId: chapter.itemId, title: chapter.title ?? ''}));
  if (chapters.some(chapter => typeof chapter.itemId !== 'string' || !idPattern.test(chapter.itemId) || !text(chapter.title))
    || new Set(chapters.map(chapter => chapter.itemId)).size !== chapters.length) return null;
  return {book, chapters, sha256: digest(JSON.stringify({book, chapters}))};
}

/** Map source failures to fixed explanations without copying private diagnostics.
 * @param {object} result Private engine failure.
 * @returns {object} Safe public failure with its handling category.
 */
export function novelSourceFailure(result) {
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
    || item.bookId !== catalog.book.bookId || item.scope !== 'current-published-directory' || item.title !== catalog.book.title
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
    if (chapter.itemId !== catalog.chapters[index].itemId || chapter.title !== catalog.chapters[index].title
      || !body.trim() || Buffer.byteLength(body) > config.maxChapterBytes || Array.from(body).length !== chapter.characters || digest(body) !== chapter.sha256) return null;
  }
  return {path: item.file, bytes: bytes.length, sha256: digest(bytes)};
}
