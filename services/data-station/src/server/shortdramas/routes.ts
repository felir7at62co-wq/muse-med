/** Routes of the 短剧创作者中心 connector: the administrator's login, switch, probes and syncs, and the members' status and ranking. */
import type { Context, Hono } from 'hono';
import { z } from 'zod';
import { SHORTDRAMAS_BOARDS, type ShortdramasReason } from '../../shared/shortdramas.ts';
import type { UserIdentity } from '../../shared/types.ts';
import { CookieFormatError } from './credentials.ts';
import { ShortdramasReadError } from './parse.ts';
import type { ShortdramasService } from './service.ts';
import { ShortdramasSnapshotError } from './store.ts';

const NOT_ADMIN = '只有管理员可以管理短剧创作者中心连接';
const NOT_CONFIGURED = '短剧创作者中心凭证存储尚未配置';
const credentialsInput = z.object({ cookie: z.string().max(16_384) }).strict();
const settingsInput = z.object({ paused: z.boolean() }).strict();
const syncInput = z.object({ board: z.enum(SHORTDRAMAS_BOARDS) }).strict();
const day = z.string().regex(/^20\d{2}-(?:0[1-9]|1[0-2])-(?:0[1-9]|[12]\d|3[01])$/);
const rankingQuery = z.object({ board: z.enum(SHORTDRAMAS_BOARDS).default('hongguo_hot'),
  offset: z.coerce.number().int().min(0).max(99).default(0), limit: z.coerce.number().int().min(1).max(25).default(10), date: day.optional() });
const periodsQuery = z.object({ board: z.enum(SHORTDRAMAS_BOARDS).default('hongguo_hot') });
const digit = z.string().regex(/^[1-9]$/);
const sourceId = z.string().regex(/^[1-9]\d{0,19}$/);
const ipProbeInput = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('list'), adaptation: digit.default('3'), sortType: digit.default('1'), page: z.number().int().min(1).max(50).default(1) }).strict(),
  z.object({ kind: z.literal('detail'), adaptation: digit.default('3'), ipId: sourceId, bookId: sourceId }).strict(),
]);

/** What each failure means to the person asking, and the HTTP status that carries it. */
const FAILURES: Record<ShortdramasReason, { status: 429 | 502 | 503; text: string }> = {
  'login-expired': { status: 502, text: '短剧创作者中心登录已过期，要管理员在管理台「数据 → 设置」里重新保存 Cookie' },
  'access-denied': { status: 502, text: '创作者中心拒绝访问' },
  'risk-control': { status: 502, text: '创作者中心要求检查账号安全' },
  'rate-limited': { status: 429, text: '创作者中心限制了访问频率' },
  network: { status: 502, text: '数据站连不上创作者中心' },
  'site-changed': { status: 502, text: '创作者中心页面变了，要开发处理' },
  incomplete: { status: 502, text: '榜单没有读完整' },
  paused: { status: 503, text: '管理员暂停了短剧创作者中心的读取' },
  'budget-exhausted': { status: 429, text: '今天的读取次数用完了' },
  'not-configured': { status: 503, text: '短剧创作者中心还没有配置好' },
};

/** Registers the routes behind the app's member authentication; the administrator routes check the role themselves. */
export function registerShortdramasRoutes(app: Hono, service: ShortdramasService, identity: (request: Request) => Promise<UserIdentity | null>): void {
  const admin = async (request: Request): Promise<boolean> => (await identity(request))?.role === 'admin';
  app.get('/api/admin/shortdramas/credentials', async c => {
    if (!await admin(c.req.raw)) return c.json({ error: NOT_ADMIN }, 403);
    return c.json(await service.adminStatus());
  });
  app.post('/api/admin/shortdramas/credentials', async c => {
    if (!await admin(c.req.raw)) return c.json({ error: NOT_ADMIN }, 403);
    if (!(await service.adminStatus()).manageable) return c.json({ error: NOT_CONFIGURED }, 503);
    const input = credentialsInput.safeParse(await c.req.json().catch(() => null));
    if (!input.success) return c.json({ error: '请求内容不对' }, 400);
    try { return c.json(await service.save(input.data.cookie)); } catch (error) {
      if (error instanceof CookieFormatError) return c.json({ error: error.message }, 400);
      throw error;
    }
  });
  app.post('/api/admin/shortdramas/settings', async c => {
    if (!await admin(c.req.raw)) return c.json({ error: NOT_ADMIN }, 403);
    const input = settingsInput.safeParse(await c.req.json().catch(() => null));
    if (!input.success) return c.json({ error: '请求内容不对' }, 400);
    return c.json(await service.setPaused(input.data.paused));
  });
  app.post('/api/admin/shortdramas/probe', async c => {
    if (!await admin(c.req.raw)) return c.json({ error: NOT_ADMIN }, 403);
    return c.json(await service.probe());
  });
  app.post('/api/admin/shortdramas/ip-probe', async c => {
    if (!await admin(c.req.raw)) return c.json({ error: NOT_ADMIN }, 403);
    const input = ipProbeInput.safeParse(await c.req.json().catch(() => null));
    if (!input.success) return c.json({ error: '试读参数不对' }, 400);
    try { return c.json(await service.ipProbe(input.data)); } catch (error) {
      if (!(error instanceof ShortdramasReadError)) throw error;
      const failure = FAILURES[error.reason];
      return c.json({ ok: false, error: failure.text, reason: error.reason }, failure.status);
    }
  });
  app.post('/api/admin/shortdramas/sync', async c => {
    if (!await admin(c.req.raw)) return c.json({ error: NOT_ADMIN }, 403);
    const input = syncInput.safeParse(await c.req.json().catch(() => null));
    if (!input.success) return c.json({ error: '榜单参数不对' }, 400);
    try { return c.json(await service.sync(input.data.board)); } catch (error) {
      if (error instanceof ShortdramasReadError) {
        const failure = FAILURES[error.reason];
        return c.json({ ok: false, error: failure.text, reason: error.reason }, failure.status);
      }
      return c.json({ ok: false, error: '数据站暂时无法完成同步', reason: 'snapshot-unavailable' }, 503);
    }
  });
  app.get('/api/shortdramas/status', async c => c.json(await service.memberStatus()));
  const savedRanking = async (c: Context) => {
    const query = rankingQuery.safeParse(c.req.query());
    if (!query.success) return c.json({ error: '榜单参数不对' }, 400);
    try {
      const ranking = await service.ranking(query.data.board, query.data.offset, query.data.limit, query.data.date);
      if (ranking) return c.json(ranking);
      return query.data.date ? c.json({ error: '这张榜这一天没有采集', reason: 'not-synced' }, 404) : c.json({ error: '这张榜尚未同步', reason: 'not-synced' }, 404);
    } catch (error) {
      if (!(error instanceof ShortdramasSnapshotError)) throw error;
      return c.json({ error: '已保存的榜单暂时不可用', reason: 'snapshot-unavailable' }, 503);
    }
  };
  app.get('/api/shortdramas/snapshot', savedRanking);
  app.get('/api/shortdramas/ranking', savedRanking);
  app.get('/api/shortdramas/periods', async c => {
    const query = periodsQuery.safeParse(c.req.query());
    if (!query.success) return c.json({ error: '榜单参数不对' }, 400);
    try { return c.json(await service.periods(query.data.board)); } catch (error) {
      if (!(error instanceof ShortdramasSnapshotError)) throw error;
      return c.json({ error: '已保存的榜单暂时不可用', reason: 'snapshot-unavailable' }, 503);
    }
  });
}
