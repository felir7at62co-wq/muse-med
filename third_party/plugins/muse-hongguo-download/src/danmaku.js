/**
 * Hongguo danmaku through the bundled openhongguo SDK: anonymous, read-only, one SDK client per call. The server only
 * hands out a selection of each episode's danmaku, in pages of about 30 seconds of playback; entries carry no sender.
 */
import { DownloadError } from './errors.js';

const TEXT_LIMIT = 200;

const record = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const count = value => Number.isSafeInteger(value) && value >= 0 ? value : null;

/** A failure the SDK reported, with its retry advice; other errors become `operation_failed`. */
function sdkFailure(error) {
  const code = typeof error?.code === 'string' && /^[A-Z_]{2,64}$/.test(error.code) ? error.code : 'operation_failed';
  return { code, retryable: error?.retryable === true,
    message: code === 'operation_failed' ? '读取红果弹幕失败' : `红果返回 ${code}` };
}

/** One SDK danmaku entry in the receipt's fields; entries without text or position are dropped. */
function entry(value) {
  if (!record(value) || typeof value.text !== 'string' || !value.text.trim() || count(value.offset_ms) === null) return null;
  return { offsetMs: value.offset_ms, text: [...value.text.trim()].slice(0, TEXT_LIMIT).join(''),
    likes: count(value.likes) ?? 0, plusOnes: count(value.plus_ones) ?? 0,
    ...(typeof value.created_at === 'string' && value.created_at.length <= 64 ? { createdAt: value.created_at } : {}) };
}

/**
 * Read the danmaku of some episodes of one series.
 * @param {{seriesId:string,episodes:number[]}} request Decimal series ID and distinct positive episode numbers.
 * @param {{requestTimeoutMs:number,danmakuMaxEpisodes:number,danmakuMaxPages:number,danmakuCatalogPages:number}} config Validated limits.
 * @param {AbortSignal} signal Checked between SDK requests; the SDK itself cannot be interrupted.
 * @param {() => Promise<{createClient:Function,memoryProfileStore:Function}>} [loadSdk] SDK module, replaced in tests.
 * @returns {Promise<object>} `{ok:true,seriesId,episodes}` with one entry per requested episode, or `{ok:false,code,message,retryable}`.
 */
export async function readDanmaku(request, config, signal, loadSdk = () => import('../upstream/openhongguo/index.js')) {
  if (!/^\d{1,32}$/.test(request.seriesId) || !request.episodes.length || request.episodes.length > config.danmakuMaxEpisodes) {
    throw new DownloadError('invalid_arguments', `弹幕一次读取 1 到 ${config.danmakuMaxEpisodes} 集`);
  }
  let client;
  try {
    const sdk = await loadSdk();
    client = await sdk.createClient({ profile: sdk.memoryProfileStore(), retryAttempts: 1, deviceResets: 0, timeoutMs: config.requestTimeoutMs });
  } catch (error) {
    return { ok: false, ...sdkFailure(error) };
  }
  // Episode numbers map to the SDK's episode IDs through the series' episode list.
  const ids = new Map();
  try {
    let cursor, pages = 0;
    do {
      signal.throwIfAborted();
      const page = await client.listEpisodes(request.seriesId, cursor === undefined ? {} : { cursor });
      pages++;
      for (const item of Array.isArray(page?.items) ? page.items : []) {
        if (record(item) && Number.isSafeInteger(item.number) && typeof item.id === 'string' && item.id) ids.set(item.number, item.id);
      }
      cursor = page?.has_more === true && typeof page.cursor === 'string' && page.cursor ? page.cursor : undefined;
    } while (cursor !== undefined && pages < config.danmakuCatalogPages && !request.episodes.every(number => ids.has(number)));
  } catch (error) {
    signal.throwIfAborted();
    return { ok: false, ...sdkFailure(error) };
  }
  const episodes = [];
  for (const number of request.episodes) {
    const id = ids.get(number);
    if (id === undefined) {
      episodes.push({ episode: number, ok: false, code: 'episode_not_found', message: '这部剧的分集目录里没有这一集', retryable: false });
      continue;
    }
    const items = [];
    let total = null, pages = 0, cursor, more = false;
    try {
      do {
        signal.throwIfAborted();
        const page = await client.listDanmaku(request.seriesId, id, cursor === undefined ? {} : { cursor });
        pages++;
        for (const value of Array.isArray(page?.items) ? page.items : []) {
          const item = entry(value);
          if (item !== null) items.push(item);
        }
        if (count(page?.total) !== null) total = Math.max(total ?? 0, page.total);
        more = page?.has_more === true;
        cursor = more && typeof page.cursor === 'string' && page.cursor ? page.cursor : undefined;
      } while (cursor !== undefined && pages < config.danmakuMaxPages);
    } catch (error) {
      signal.throwIfAborted();
      episodes.push({ episode: number, ok: false, ...sdkFailure(error) });
      continue;
    }
    episodes.push({ episode: number, ok: true, total, pages, truncated: more, items });
  }
  return { ok: true, seriesId: request.seriesId, episodes };
}
