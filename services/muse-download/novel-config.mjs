/** Optional novel deployment settings; an absent engine directory leaves Hongguo-only installations unchanged. */
import {isAbsolute, join} from 'node:path';

/** Resolve the novel settings once at process startup, rejecting partial configuration.
 * @param {object} env Deployment environment.
 * @param {string} dataDir Private service data directory.
 * @param {object} [options] Whether the video storage needs a separate TXT listener.
 * @returns {object | null} Validated settings, or null when disabled.
 */
export function novelConfig(env, dataDir, {ownFileListener = false} = {}) {
  const read = key => (env[key] ?? '').trim();
  const directory = read('MUSE_DL_NOVEL_ENGINE_DIR'), pythonExecutable = read('MUSE_DL_NOVEL_PYTHON');
  const engineMode = read('MUSE_DL_NOVEL_MODE') || 'offline';
  if (!['offline', 'web'].includes(engineMode)) throw new TypeError('MUSE_DL_NOVEL_MODE 必须是 offline 或 web。');
  const web = engineMode === 'web';
  if (!web && !directory && !pythonExecutable) return null;
  const indexPath = read('MUSE_DL_NOVEL_INDEX'), caFile = read('MUSE_DL_NOVEL_CA_FILE');
  const approvedCatalog = read('MUSE_DL_NOVEL_APPROVED_CATALOG');
  const network = read('MUSE_DL_NOVEL_NETWORK') || 'off';
  if (web && (directory || (approvedCatalog && !isAbsolute(approvedCatalog)) || !isAbsolute(pythonExecutable)
    || (indexPath && !isAbsolute(indexPath)) || (caFile && !isAbsolute(caFile)) || !['off','on'].includes(network))) {
    throw new TypeError('网页小说服务需要绝对路径 Python、可选的书目、授权原文和 CA 文件，联网开关只能为 on 或 off，不可设置引擎目录。');
  }
  if (!web && (!isAbsolute(directory) || !isAbsolute(pythonExecutable))) throw new TypeError('MUSE_DL_NOVEL_ENGINE_DIR 和 MUSE_DL_NOVEL_PYTHON 必须同时设置为绝对路径。');
  const number = (key, fallback, min, max) => {
    const raw = read(`MUSE_DL_NOVEL_${key}`), value = raw ? Number(raw) : fallback;
    if (!/^\d+$/u.test(String(value)) || !Number.isSafeInteger(value) || value < min || value > max) throw new TypeError(`MUSE_DL_NOVEL_${key} 超出允许范围。`);
    return value;
  };
  const linkTtlSec = number('LINK_TTL_SEC', 300, 1, 3600), maxLinkTtlSec = number('MAX_LINK_TTL_SEC', 3600, 1, 3600);
  if (linkTtlSec > maxLinkTtlSec) throw new TypeError('MUSE_DL_NOVEL_LINK_TTL_SEC 不能大于 MAX_LINK_TTL_SEC。');
  let fileDelivery = null;
  if (ownFileListener) {
    const publicBase = read('MUSE_DL_NOVEL_PUBLIC_BASE').replace(/\/+$/u, '');
    if (!/^https?:\/\/[^\s/?#]+(?:\/[^\s?#]*)?$/u.test(publicBase)) throw new TypeError('MUSE_DL_NOVEL_PUBLIC_BASE 必须是受控 TXT 文件入口的 http(s) 地址。');
    fileDelivery = {port: number('FILES_PORT', 0, 1, 65535), publicBase};
  }
  const maxRange = number('MAX_RANGE', 30, 1, 100);
  return {web, ...(web ? {indexPath, caFile, network: network === 'on', maxRange,
    intervalMs: number('INTERVAL_MS', 1000, 1000, 60000),
    userDaily: number('USER_DAILY_CHAPTERS', 60, 1, 100000),
    totalDaily: number('TOTAL_DAILY_CHAPTERS', 300, 1, 1000000)} : {}), directory, pythonExecutable, approvedCatalog, database: join(dataDir, 'novels.sqlite'), workRoot: join(dataDir, 'novel-work'),
    fileDelivery,
    maxActive: number('MAX_ACTIVE', 1, 1, web ? 1 : 4), maxPending: number('MAX_PENDING', 64, 1, 1000), maxPerAccount: number('MAX_PER_ACCOUNT', 8, 1, 100),
    maxJobs: number('MAX_JOBS', 1000, 1, 100000), maxStoredBytes: number('MAX_STORED_MIB', 1024, 1, 1048576) * 1024 ** 2,
    maxBookBytes: number('MAX_BOOK_MIB', 128, 1, 1024) * 1024 ** 2, maxChapterBytes: number('MAX_CHAPTER_MIB', 2, 1, 16) * 1024 ** 2,
    maxCatalogChapters: number('MAX_CATALOG_CHAPTERS', 20000, 1, 100000), minFreeBytes: number('MIN_FREE_MIB', 256, 0, 1048576) * 1024 ** 2,
    maxCatalogPageSize: number('CATALOG_PAGE_SIZE', 200, 1, 1000),
    callTimeoutMs: number('TIMEOUT_SEC', 1800, 1, 7200) * 1000, searchTimeoutMs: number('SEARCH_TIMEOUT_SEC', 45, 1, 300) * 1000,
    requestTimeoutMs: number('REQUEST_TIMEOUT_SEC', 30, 1, 120) * 1000,
    refusalPauseMs: number('REFUSAL_MINUTES', 30, 1, 1440) * 60000,
    retainMs: number('RETAIN_DAYS', 7, 1, 30) * 86400000, linkTtlSec, maxLinkTtlSec};
}
