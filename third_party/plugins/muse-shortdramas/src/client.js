/** Read only the verified shortdramas.com ranking and IP endpoints. */
import { constants } from 'node:fs';
import { lstat, open, realpath } from 'node:fs/promises';
import { isAbsolute, resolve } from 'node:path';
import { parseRanking } from './ranking.js';
import { parseIpDetail, parseIpList } from './ip.js';

const origin = 'https://www.shortdramas.com';
const common = { aid: '791322' };

async function readCookie(path) {
  if (typeof path !== 'string' || !isAbsolute(path) || resolve(path) !== path || await realpath(path) !== path) {
    throw new Error('请配置私有的短剧创作者中心登录文件。');
  }
  const info = await lstat(path);
  if (!info.isFile() || (info.mode & 0o077) !== 0 || info.uid !== process.getuid?.() || info.size > 16384) {
    throw new Error('短剧创作者中心登录文件的权限或格式无效。');
  }
  const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW);
  try {
    const current = await file.stat();
    if (current.dev !== info.dev || current.ino !== info.ino || (current.mode & 0o077) !== 0
        || current.uid !== process.getuid?.() || current.size > 16384) throw new Error('登录文件发生变化。');
    const buffer = Buffer.alloc(16385);
    const { bytesRead } = await file.read(buffer, 0, buffer.length, 0);
    if (bytesRead > 16384) throw new Error('登录文件格式无效。');
    const cookie = buffer.subarray(0, bytesRead).toString('utf8').trim();
    if (!cookie || /[\r\n\x00]/.test(cookie) || cookie.length > 16384) throw new Error('登录文件格式无效。');
    return cookie;
  } finally { await file.close(); }
}

export class ShortdramasClient {
  constructor(config, fetcher = fetch) {
    this.cookieFile = config?.cookieFile;
    this.fetcher = fetcher;
  }

  async request(path, params, signal) {
    const cookie = await readCookie(this.cookieFile);
    const url = new URL(path, origin);
    url.search = new URLSearchParams({ ...params, ...common }).toString();
    let response;
    try {
      response = await this.fetcher(url, { method: 'GET', headers: { cookie, accept: 'application/json' },
        redirect: 'error', signal: AbortSignal.any([signal, AbortSignal.timeout(15000)]) });
    } catch { throw new Error('短剧创作者中心连接失败，请检查网络和登录状态。'); }
    if (!response.ok) throw new Error(`短剧创作者中心读取失败（HTTP ${response.status}）。`);
    const chunks = []; let bytes = 0;
    if (!response.body) throw new Error('短剧创作者中心没有返回数据。');
    for await (const chunk of response.body) {
      bytes += chunk.length;
      if (bytes > 4_000_000) throw new Error('短剧创作者中心返回的数据过大。');
      chunks.push(chunk);
    }
    try {
      return JSON.parse(Buffer.concat(chunks).toString('utf8'), (_key, value, context) => {
        if (typeof value === 'number' && Number.isInteger(value) && !Number.isSafeInteger(value)
            && typeof context?.source === 'string' && /^-?\d+$/.test(context.source)) return context.source;
        return value;
      });
    } catch { throw new Error('短剧创作者中心返回了无法读取的数据。'); }
  }

  async rankings(board, signal) {
    const choices = { hongguo_hot: ['1', '1'], hongguo_rating: ['1', '2'], hongguo_upcoming: ['1', '3'], douyin_hot: ['2', '1'] };
    if (!Object.hasOwn(choices, board)) throw new Error('不支持的榜单类型。');
    const [rank_channel, rank_type] = choices[board];
    const value = await this.request('/api/origin/cp/playlet/rank/list/v:version/',
      { rank_channel, rank_type, genre_type: '0', count: '100' }, signal);
    return parseRanking(value);
  }

  async topics(board, page, signal) {
    const choices = { comprehensive: '1', supply_demand: '2', rising: '3' };
    if (!Object.hasOwn(choices, board)) throw new Error('不支持的题材榜类型。');
    const response = await this.request('/api/origin/cp/playlet/subject/ranking/list/v:version/',
      { rank_type: choices[board], page_no: String(page), page_size: '24', image_fmt: '160x214' }, signal);
    const data = response?.data;
    if (response?.code !== 0 || !Array.isArray(data?.items) || !Number.isSafeInteger(data.total)
        || typeof data.has_more !== 'boolean') throw new Error('题材榜读取失败，请检查登录和访问权限。');
    return { total: data.total, hasMore: data.has_more, items: data.items.map(row => ({
      name: typeof row.subject_name === 'string' ? row.subject_name : null,
      rank: Number.isSafeInteger(row.ranking) ? row.ranking : null,
      metricValue: typeof row.metric_value === 'number' && Number.isFinite(row.metric_value) ? row.metric_value : null,
      sourceRankType: Number.isSafeInteger(row.rank_type) ? row.rank_type : null,
      themes: Array.isArray(row.core_gimmicks) ? row.core_gimmicks.filter(value => typeof value === 'string') : [],
      newWorksText: typeof row.new_book_count_text === 'string' ? row.new_book_count_text : null,
      topBooks: Array.isArray(row.top_books) ? row.top_books.map(item => ({
        id: typeof item.book_id === 'string' ? item.book_id : null,
        title: typeof item.book_name === 'string' ? item.book_name : null,
        rank: Number.isSafeInteger(item.rank_num) ? item.rank_num : null,
      })) : [],
    })) };
  }

  async list(page, signal, query = '') {
    const value = await this.request('/api/origin/cp/playlet/ip/list/v:version/',
      { page_no: String(page), page_count: '12', ...(query ? { book_name: query } : {}), image_fmt: '180x240', op_channel: '2', ip_adaptation_type: '3', sort_type: '1' }, signal);
    return parseIpList(value);
  }

  async mine(page, signal) {
    const response = await this.request('/api/origin/cp/playlet/ip/my_list/v:version/',
      { page_no: String(page), page_count: '10', apply_type: '2', is_filter_down_shelf: 'false' }, signal);
    if (response?.code !== 0 || !Array.isArray(response.data?.my_list) || !Number.isSafeInteger(response.data.total)) {
      throw new Error('无法读取账号 IP 记录，请检查登录与访问权限。');
    }
    return { total: response.data.total, items: response.data.my_list.map(row => ({
      applicationId: typeof row.apply_id === 'string' ? row.apply_id : null,
      applicationStatus: Number.isSafeInteger(row.apply_status) ? row.apply_status : null,
      auditStatus: Number.isSafeInteger(row.audit_status) ? row.audit_status : null,
      sourceStatus: Number.isSafeInteger(row.op_status) ? row.op_status : null,
      auditTimeUnixSeconds: typeof row.audit_time === 'string' ? row.audit_time : null,
      linkedBookIds: Array.isArray(row.playlet_book_id_list) ? row.playlet_book_id_list.filter(value => typeof value === 'string') : [],
      ip: parseIpDetail({ code: 0, data: { ip_data: row.ip_data } }),
    })) };
  }

  async detail(ipId, bookId, signal) {
    const value = await this.request('/api/origin/cp/playlet/ip/detail/v:version/',
      { ip_id: ipId, book_id: bookId, image_fmt: '380x510', op_channel: '2', ip_adaptation_type: '3' }, signal);
    const result = parseIpDetail(value);
    if (result.ipId !== ipId || result.bookId !== bookId) throw new Error('返回的 IP 与请求不一致。');
    return result;
  }
}
