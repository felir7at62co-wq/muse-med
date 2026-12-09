/** Member reads and collector uploads for the ADX daily ranking. */
import type { Hono } from 'hono';
import type { UserIdentity } from '../../shared/types.ts';
import { adxRunSchema } from './contract.ts';
import { AdxRunConflict, type AdxStore } from './store.ts';
import { adxCredentialsInput, type AdxCredentials } from './credentials.ts';

/** Register routes behind the app's member and dedicated service authentication. */
export function registerAdxRoutes(app: Hono, store: AdxStore, credentials: AdxCredentials, identity: (request: Request) => Promise<UserIdentity | null>): void {
  app.get('/api/adx/board', async c => c.json(await store.board()));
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
