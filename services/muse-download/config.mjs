/**
 * The service's settings, read once from the environment when it starts.
 *
 * A missing or malformed value stops the start with a message that names the variable; nothing is replaced by a guess.
 * The table in README.md lists every variable with its default.
 */
import {isAbsolute, join} from 'node:path';
import {novelConfig} from './novel-config.mjs';

const QUALITIES = ['auto', '720p', '1080p'];

/**
 * Read the settings.
 * @param {Record<string, string | undefined>} env Environment, such as `process.env`.
 * @returns {object} `paths`, `socket`, `files`, `engine`, `gate`, `jobs`, `titles`, `storage` and `sweep` settings.
 * @throws {TypeError} Naming the first variable that is missing or malformed.
 */
export function loadConfig(env) {
  const read = name => (typeof env[name] === 'string' ? env[name].trim() : '');
  const fail = (name, rule) => { throw new TypeError(`${name} ${rule}`); };
  const path = (name, {required = true} = {}) => {
    const value = read(name);
    if (!value) return required ? fail(name, '没有设置；它是一个绝对路径。') : undefined;
    return isAbsolute(value) ? value : fail(name, '必须是绝对路径。');
  };
  const integer = (name, fallback, min, max) => {
    const value = read(name);
    if (!value) return fallback;
    const number = /^\d{1,9}$/u.test(value) ? Number(value) : NaN;
    return number >= min && number <= max ? number : fail(name, `必须是 ${min} 到 ${max} 的整数。`);
  };
  const choice = (name, fallback, allowed) => {
    const value = read(name) || fallback;
    return allowed.includes(value) ? value : fail(name, `只能是 ${allowed.join('、')}。`);
  };

  const dataDir = path('MUSE_DL_DATA_DIR');
  const novelsOnly = choice('MUSE_DL_MODE', 'combined', ['combined', 'novels']) === 'novels';
  const kind = choice('MUSE_DL_STORAGE', 'local', ['local', 'tos']);
  const novels = novelConfig(env, dataDir, {ownFileListener: kind === 'tos'});
  if (novelsOnly && (kind !== 'local' || !novels)) throw new TypeError('小说独立服务需要本地存储和小说引擎。');
  if (novels?.web && !novelsOnly) throw new TypeError('网页小说只允许在 MUSE_DL_MODE=novels 中运行。');
  const port = integer('MUSE_DL_FILES_PORT', 0, 1, 65535);
  const publicBase = read('MUSE_DL_PUBLIC_BASE').replace(/\/+$/u, '');
  if (kind === 'local') {
    if (!port) fail('MUSE_DL_FILES_PORT', '没有设置；本机存放要它来发文件。');
    if (!/^https?:\/\/[^\s/?#]+(?:\/[^\s?#]*)?$/u.test(publicBase)) fail('MUSE_DL_PUBLIC_BASE', '没有设置或不是 http(s) 地址；它是限时链接的开头部分。');
  }
  const prefix = read('MUSE_DL_TOS_PREFIX') || 'muse-download';
  if (!/^[a-z0-9][a-z0-9-]{0,62}$/u.test(prefix)) fail('MUSE_DL_TOS_PREFIX', '只能是小写字母、数字和连字符。');
  const mode = read('MUSE_DL_SOCKET_MODE') || '660';
  if (!/^[0-7]{3}$/u.test(mode)) fail('MUSE_DL_SOCKET_MODE', '是三位八进制权限，例如 660。');
  const retainDays = integer('MUSE_DL_RETAIN_DAYS', 7, 1, 30);
  const pauseMs = integer('MUSE_DL_PAUSE_MINUTES', 30, 1, 1440) * 60000;
  const linkTtlSec = integer('MUSE_DL_LINK_TTL_SEC', 3600, 60, 604800);
  const maxLinkTtlSec = integer('MUSE_DL_MAX_LINK_TTL_SEC', 86400, 60, 604800);
  if (linkTtlSec > maxLinkTtlSec) fail('MUSE_DL_LINK_TTL_SEC', '不能大于 MUSE_DL_MAX_LINK_TTL_SEC。');
  const executables = Object.fromEntries([['ffmpegExecutable', 'MUSE_DL_FFMPEG'], ['ffprobeExecutable', 'MUSE_DL_FFPROBE'], ['bytevc2Executable', 'MUSE_DL_BYTEVC2']]
    .map(([key, name]) => [key, path(name, {required: false})]).filter(([, value]) => value));

  return {
    novelsOnly, novels,
    paths: {dataDir, database: join(dataDir, 'download.sqlite'), workRoot: join(dataDir, 'work'), objects: join(dataDir, 'objects'), linkSecret: join(dataDir, 'link-secret')},
    socket: {path: path('MUSE_DL_SOCKET'), mode: Number.parseInt(mode, 8)},
    files: {host: '127.0.0.1', port},
    engine: {directory: path('MUSE_DL_ENGINE_DIR', {required: !novelsOnly}), subprocessModule: path('MUSE_DL_SUBPROCESS_MODULE', {required: !!novels && !novels.web}), cordisModule: path('MUSE_DL_CORDIS_MODULE', {required: false}),
      plugin: read('MUSE_DL_HONGGUO_SOURCE')
        ? {...executables, sourceMode: choice('MUSE_DL_HONGGUO_SOURCE', 'legacy', ['legacy', 'public'])} : executables},
    gate: {maxActive: integer('MUSE_DL_MAX_ACTIVE', 1, 1, 4), perMinute: integer('MUSE_DL_PER_MINUTE', 60, 1, 600), pauseMs,
      quietMs: integer('MUSE_DL_QUIET_SECONDS', 60, 0, 3600) * 1000,
      busyPatterns: (env.MUSE_DL_BUSY_PATTERNS === undefined ? 'hongguo-sdk-playback,/hongguo-' : read('MUSE_DL_BUSY_PATTERNS')).split(',').map(item => item.trim()).filter(Boolean)},
    jobs: {dramaNetwork: choice('MUSE_DL_HONGGUO_NETWORK', 'on', ['on', 'off']) === 'on',
      quality: choice('MUSE_DL_QUALITY', 'auto', QUALITIES), batchSize: integer('MUSE_DL_BATCH', 5, 1, 5), retainMs: retainDays * 86400000,
      dailyEpisodes: integer('MUSE_DL_DAILY_EPISODES', 20, 0, 100000), pauseMs, workRoot: join(dataDir, 'work'), linkTtlSec, maxLinkTtlSec,
      maxEpisodes: integer('MUSE_DL_MAX_EPISODES', 2000, 1, 10000), resumeDelayMs: 5000, searchWaitMs: integer('MUSE_DL_SEARCH_WAIT_SEC', 10, 1, 60) * 1000, minFreeBytes: integer('MUSE_DL_MIN_FREE_GB', 25, 0, 1000) * 1024 ** 3, diskPollMs: 60000},
    titles: {cacheMs: integer('MUSE_DL_SEARCH_CACHE_HOURS', 24, 1, 168) * 3600000, missCacheMs: integer('MUSE_DL_SEARCH_MISS_CACHE_MINUTES', 60, 0, 10080) * 60000, maxPages: integer('MUSE_DL_SEARCH_PAGES', 3, 1, 3)},
    storage: {kind, publicBase, loopbackBase: `http://127.0.0.1:${port}`, prefix},
    sweep: {intervalMs: integer('MUSE_DL_SWEEP_MINUTES', 60, 1, 1440) * 60000},
  };
}
