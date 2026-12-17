/** Member reads and collector uploads for the ADX daily ranking. */
import type { Hono } from 'hono';
import { z } from 'zod';
import { beijingDate } from '../../shared/board-period.ts';
import type { SinkRules } from '../hits/rules.ts';
import type { UserIdentity } from '../../shared/types.ts';
import { adxRunSchema } from './contract.ts';
import { AdxRunConflict, AdxWindowTooLarge, type AdxStore } from './store.ts';
import { adxTopicWorks, adxTopics, type AdxTopicQuery } from './themes.ts';
import { adxCredentialsInput, type AdxCredentials } from './credentials.ts';

const date = z.string().regex(/^20\d{2}-\d{2}-\d{2}$/).refine(value => {
  const parsed = Date.parse(`${value}T00:00:00Z`);
  return Number.isFinite(parsed) && new Date(parsed).toISOString().startsWith(value);
});
const querySchema = z.object({
  windowDays: z.enum(['7', '30']).default('7'), endDate: date.optional(),
  page: z.coerce.number().int().min(1).max(100_000).default(1), limit: z.coerce.number().int().min(1).max(50).default(20),
  direction: z.literal('hit').optional(),
}).strict();

/** Parse only bounded read arguments; the default date is the current Beijing calendar day. */
function queryOf(raw: Record<string, string>, now: number): AdxTopicQuery {
  const query = querySchema.parse(raw);
  return { ...query, windowDays: query.windowDays === '7' ? 7 : 30, endDate: query.endDate ?? beijingDate(new Date(now).toISOString()) };
}

/** Register routes behind the app's member and dedicated service authentication. */
export function registerAdxRoutes(app: Hono, store: AdxStore, credentials: AdxCredentials, identity: (request: Request) => Promise<UserIdentity | null>, directionRules: () => SinkRules | undefined = () => undefined): void {
  app.get('/api/adx/board', async c => {
    const { date: days } = z.object({ date: z.tuple([date]).optional() }).strict().parse(c.req.queries());
    return c.json(await store.board(days?.[0]));
  });
  app.get('/api/adx/themes', async c => {
    const now = Date.now(), query = queryOf(c.req.query(), now), rules = directionRules();
    if (query.direction === 'hit' && !rules) return c.json({ error: '方向规则暂不可用' }, 503);
    try { return c.json(await adxTopics(store, query, rules, now)); }
    catch (error) { if (error instanceof AdxWindowTooLarge) return c.json({ error: error.message }, 413); throw error; }
  });
  app.get('/api/adx/themes/:id/works', async c => {
    const id = c.req.param('id');
    if (!/^[a-z0-9-]{1,120}$/.test(id)) return c.json({ error: '题材不存在' }, 404);
    const now = Date.now(), query = queryOf(c.req.query(), now);
    if (query.direction) return c.json({ error: '请求参数无效' }, 400);
    try {
      const result = await adxTopicWorks(store, query, id, directionRules(), now);
      return result ? c.json(result) : c.json({ error: '题材不存在' }, 404);
    } catch (error) { if (error instanceof AdxWindowTooLarge) return c.json({ error: error.message }, 413); throw error; }
  });
  app.get('/api/admin/adx/credentials', async c => {
    if ((await identity(c.req.raw))?.role !== 'admin') return c.json({ error: '只有管理员可以管理 ADX 连接' }, 403);
    return c.json(await credentials.status());
  });
  app.post('/api/admin/adx/credentials', async c => {
    if ((await identity(c.req.raw))?.role !== 'admin') return c.json({ error: '只有管理员可以管理 ADX 连接' }, 403);
    if (!(await credentials.status()).manageable) return c.json({ error: 'ADX 凭证存储尚未配置' }, 503);
    const input = adxCredentialsInput.parse(await c.req.json());
    await credentials.update(input);
    return c.json(await credentials.status());
  });
  app.get('/api/service/adx/credentials', async c => {
    if (!(await credentials.status()).manageable) return c.json({ error: 'ADX 凭证存储尚未配置' }, 503);
    try {
      const value = await credentials.forCollector();
      return value ? c.json(value) : c.json({ error: 'ADX 凭证尚未保存' }, 404);
    } catch { return c.json({ error: 'ADX 凭证无法读取，请管理员重新保存' }, 503); }
  });
  app.post('/api/service/adx/runs', async c => {
    try { return c.json({ accepted: true, ...await store.ingest(adxRunSchema.parse(await c.req.json())) }); }
    catch (error) {
      if (error instanceof AdxRunConflict) return c.json({ error: error.message }, 409);
      throw error;
    }
  });
}
