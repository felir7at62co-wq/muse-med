/** Read-only tools for the short drama creator center. */
import { ShortdramasClient } from './client.js';
export const name = 'muse-shortdramas';
export const inject = ['tools'];

/** Register source reads using a credential file configured by the operator. */
export function apply(ctx, config = {}) {
  const client = new ShortdramasClient(config);
  ctx.effect(() => ctx.tools.register({
    name: 'shortdramas_read',
    description: '读取短剧创作者中心的作品榜、题材榜、推荐漫剧 IP 列表、IP 详情或当前账号的 IP 记录。保留来源 ID 和挑选、改编中、上架数；测试次数未提供时保持未知。',
    parameters: { type: 'object', additionalProperties: false, properties: {
      action: { type: 'string', enum: ['ranking', 'topics', 'ip_list', 'ip_detail', 'my_ip'] },
      board: { type: 'string', enum: ['hongguo_hot', 'hongguo_rating', 'hongguo_upcoming', 'douyin_hot', 'comprehensive', 'supply_demand', 'rising'], description: '作品榜默认 hongguo_hot，题材榜默认 comprehensive。' },
      page: { type: 'integer', minimum: 1, maximum: 1000, description: 'IP 列表页码，默认 1。' },
      query: { type: 'string', maxLength: 100, description: '按 IP 名称搜索，留空读取推荐列表。' },
      ipId: { type: 'string', description: 'IP 列表返回的 IP 编号。' },
      bookId: { type: 'string', description: '同一 IP 对应的小说编号。' },
      offset: { type: 'integer', minimum: 0, maximum: 99, description: '榜单起始位置，默认 0。' },
      limit: { type: 'integer', minimum: 1, maximum: 25, description: '榜单返回条数，默认 10。' },
    }, required: ['action'] },
    output: { schema: { type: 'object', additionalProperties: true }, render: (_args, value) => [{ type: 'text', text: JSON.stringify(value) }] },
    timeoutMs: 20000,
    async execute(args, exec) {
      const observedAt = new Date().toISOString();
      if (args.action === 'ranking') {
        const offset = args.offset ?? 0, limit = args.limit ?? 10;
        if (!Number.isInteger(offset) || offset < 0 || offset > 99 || !Number.isInteger(limit) || limit < 1 || limit > 25) throw new Error('榜单分页参数无效。');
        const board = args.board ?? 'hongguo_hot';
        const rows = await client.rankings(board, exec.signal);
        return { source: '短剧创作者中心', sourceUrl: 'https://www.shortdramas.com/page/datacenter/ranking', board, observedAt, returned: rows.length, requested: 100, offset, items: rows.slice(offset, offset + limit) };
      }
      if (args.action === 'topics') {
        const page = args.page ?? 1;
        if (!Number.isInteger(page) || page < 1 || page > 1000) throw new Error('题材榜页码无效。');
        const board = args.board ?? 'comprehensive';
        return { source: '短剧创作者中心', sourceUrl: 'https://www.shortdramas.com/page/datacenter/ranking', board, observedAt, page, ...await client.topics(board, page, exec.signal) };
      }
      if (args.action === 'ip_list') {
        const page = args.page ?? 1;
        if (!Number.isInteger(page) || page < 1 || page > 1000) throw new Error('IP 页码无效。');
        const query = args.query ?? '';
        if (typeof query !== 'string' || query.length > 100 || /[\x00\r\n]/.test(query)) throw new Error('IP 搜索词无效。');
        return { source: '短剧创作者中心', sourceUrl: 'https://www.shortdramas.com/page/copyright/ip/list', list: query ? '漫剧 IP 名称搜索' : '推荐漫剧 IP', observedAt, page, query, ...await client.list(page, exec.signal, query) };
      }
      if (args.action === 'my_ip') {
        if (config.allowAccountRecords !== true) throw new Error('账号 IP 记录尚未为此用户启用。');
        const page = args.page ?? 1;
        if (!Number.isInteger(page) || page < 1 || page > 1000) throw new Error('IP 页码无效。');
        return { source: '短剧创作者中心', sourceUrl: 'https://www.shortdramas.com/page/copyright/ip/list?tab=mine', list: '当前账号的 IP', observedAt, page, ...await client.mine(page, exec.signal) };
      }
      if (args.action === 'ip_detail') {
        if (typeof args.ipId !== 'string' || !/^\d{1,40}$/.test(args.ipId)
            || typeof args.bookId !== 'string' || !/^\d{1,40}$/.test(args.bookId)) throw new Error('请提供 IP 列表返回的两个编号。');
        return { source: '短剧创作者中心', observedAt, item: await client.detail(args.ipId, args.bookId, exec.signal) };
      }
      throw new Error('不支持此读取操作。');
    },
    presentCall: () => ({ card: 'generic', title: '短剧创作者中心', kind: 'read' }),
    presentResult: (_args, result) => ({ card: 'generic', title: '短剧创作者中心', content: result.content }),
  }), 'shortdramas: remove read-only tools');
}
