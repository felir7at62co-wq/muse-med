/**
 * Member routes of a drama's Douyin clips and hot comments, read by the console's work page and by desktop Muse, and
 * the audience summary a Bot or person keeps for the drama.
 */
import type { Hono } from 'hono';
import { z } from 'zod';
import { displayName, type UserIdentity } from '../../shared/types.ts';
import type { DataRepository } from '../repository.ts';
import type { DouyinClipCollector } from './douyin-clips.ts';

/** What the clip routes need. */
export interface ClipRouteOptions {
  clips: Pick<DouyinClipCollector, 'clips' | 'saveAudience' | 'status'>;
  repository: Pick<DataRepository, 'getWork'>;
  identity: (request: Request) => Promise<UserIdentity | null>;
}

const readQuery = z.object({ readings: z.coerce.number().int().min(1).max(60).default(8), comments: z.coerce.number().int().min(1).max(200).default(30) }).strict();
const audienceBody = z.object({ text: z.string().trim().min(1).max(1_000) }).strict();

/**
 * Registers `GET /api/works/:id/douyin-clips`, `POST /api/works/:id/douyin-audience` and
 * `GET /api/douyin-clips/status`.
 * @param app - The station's routes.
 * @param options - Collector, works and the viewer.
 */
export function registerClipRoutes(app: Hono, options: ClipRouteOptions): void {
  app.get('/api/works/:id/douyin-clips', async (c) => {
    const query = readQuery.safeParse(c.req.query());
    if (!query.success) return c.json({ error: 'readings 须为 1–60，comments 须为 1–200' }, 400);
    if (!await options.repository.getWork(c.req.param('id'))) return c.json({ error: '作品不存在' }, 404);
    return c.json(await options.clips.clips(c.req.param('id'), query.data));
  });
  app.post('/api/works/:id/douyin-audience', async (c) => {
    const user = await options.identity(c.req.raw);
    if (!user) return c.json({ error: '请先登录' }, 401);
    let body: unknown;
    try { body = await c.req.json(); } catch (error) {
      if (error instanceof SyntaxError) return c.json({ error: '请求体须为 JSON' }, 400);
      throw error;
    }
    const parsed = audienceBody.safeParse(body);
    if (!parsed.success) return c.json({ error: 'text 须为 1–1000 字的观众反馈摘要' }, 400);
    if (!await options.repository.getWork(c.req.param('id'))) return c.json({ error: '作品不存在' }, 404);
    return c.json(await options.clips.saveAudience(c.req.param('id'), parsed.data.text, displayName(user)));
  });
  app.get('/api/douyin-clips/status', async c => c.json(await options.clips.status()));
}
