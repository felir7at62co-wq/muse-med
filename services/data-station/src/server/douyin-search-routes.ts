import type { Context, Hono } from 'hono';
import type { UserIdentity } from '../shared/types.ts';
import type { DouyinSearchStatus } from '../shared/douyin-search.ts';
import { DouyinSearchError, type DouyinSearchService } from './douyin-search.ts';

/** What the member and desktop routes need from the search service. */
export type DouyinSearchReads = Pick<DouyinSearchService, 'searchPosts' | 'searchAccounts' | 'mixPosts'>;

/**
 * Answers one read; a refusal carries the member-facing message plus, for callers that act on it, the station's code
 * and the time a paused search runs again.
 */
async function answer(context: Context, work: () => Promise<unknown>): Promise<Response> {
  try { return context.json(await work()); } catch (error) {
    if (error instanceof DouyinSearchError) {
      return context.json({ error: error.message, ...(error.code ? { code: error.code } : {}), ...(error.resumeAt ? { resumeAt: error.resumeAt } : {}) }, error.status);
    }
    throw error;
  }
}

/**
 * Registers member Douyin search and series listing; without a configured service every read answers 503.
 * @param app - Hono application.
 * @param options - Search service, the member identity check and an optional desktop check.
 */
export function registerDouyinSearchRoutes(app: Hono, options: {
  service?: DouyinSearchReads;
  identity: (request: Request) => Promise<UserIdentity | null>;
  /** Desktop Muse's account-token check; absent leaves `/api/muse-client/douyin/{status,search}` unregistered. */
  client?: (request: Request) => Promise<UserIdentity | null>;
}): void {
  const { service } = options;
  type Lookup = (request: Request) => Promise<UserIdentity | null>;
  const member = async (c: Context, lookup: Lookup): Promise<UserIdentity | Response> => {
    const user = await lookup(c.req.raw);
    if (!user) return c.json({ error: '请先登录' }, 401);
    if (!service) return c.json({ error: '抖音搜索尚未配置' }, 503);
    return user;
  };
  const search = async (c: Context, lookup: Lookup): Promise<Response> => {
    const user = await member(c, lookup);
    if (user instanceof Response) return user;
    const type = c.req.query('type') ?? 'posts';
    const keyword = c.req.query('q') ?? '';
    const cursor = c.req.query('cursor');
    if (type === 'posts') return answer(c, () => service!.searchPosts(user.id, keyword, cursor));
    if (type === 'accounts') return answer(c, () => service!.searchAccounts(user.id, keyword, cursor));
    return c.json({ error: '搜索类型只能是作品或账号' }, 400);
  };
  const mix = async (c: Context, lookup: Lookup): Promise<Response> => {
    const user = await member(c, lookup);
    if (user instanceof Response) return user;
    return answer(c, () => service!.mixPosts(user.id, c.req.query('id') ?? '', c.req.query('cursor')));
  };

  app.get('/api/douyin/status', c => c.json({ enabled: service !== undefined } satisfies DouyinSearchStatus));
  app.get('/api/douyin/search', c => search(c, options.identity));
  app.get('/api/douyin/mix', c => mix(c, options.identity));
  if (!options.client) return;
  // Desktop Muse reads the same pages as the signed-in member; the global middleware checked its account token.
  const client = options.client;
  app.get('/api/muse-client/douyin/status', c => c.json({ enabled: service !== undefined } satisfies DouyinSearchStatus));
  app.get('/api/muse-client/douyin/search', c => search(c, client));
}
