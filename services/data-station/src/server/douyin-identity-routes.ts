import type { Context, Hono } from 'hono';
import { z } from 'zod';
import type { UserIdentity } from '../shared/types.ts';
import { DouyinIdentityError, identityList, MAX_IDENTITIES, type DtkAdminClient, type DouyinIdentityStore } from './douyin-identities.ts';

/** Longest pasted cookie line the station accepts; a logged-in Douyin jar is a few thousand characters. */
const MAX_COOKIE_CHARS = 16_384;
/** Longest pasted user-agent the station accepts. */
const MAX_USER_AGENT_CHARS = 1_024;
const printable = (value: string): boolean => /^[\x20-\x7e]+$/.test(value);
const DEFAULT_LABEL = '抖音搜索小号';

/**
 * Registers the administrator's management of the Douyin accounts. Every response is built from the stored, secret-free
 * record; the pasted cookie is passed to one DTK import and never returned, stored or logged.
 * @param app - Hono application.
 * @param options - The account store, the DTK administrator client when configured, the identity check and the pause length.
 */
export function registerDouyinIdentityRoutes(app: Hono, options: {
  store: DouyinIdentityStore;
  admin?: Pick<DtkAdminClient, 'import' | 'check' | 'delete'>;
  identity: (request: Request) => Promise<UserIdentity | null>;
  pauseMs: number;
}): void {
  const { store, admin } = options;
  const state = () => identityList(store, admin !== undefined, options.pauseMs);
  const answer = async (c: Context, refusal: string, work: () => Promise<object>, created = false): Promise<Response> => {
    if ((await options.identity(c.req.raw))?.role !== 'admin') return c.json({ error: refusal }, 403);
    try { return c.json(await work(), created ? 201 : 200); } catch (error) {
      if (error instanceof DouyinIdentityError) return c.json(error.code === undefined ? { error: error.message } : { error: error.message, code: error.code },
        error.status);
      if (error instanceof z.ZodError || error instanceof SyntaxError) return c.json({ error: '请求参数无效' }, 400);
      throw error;
    }
  };
  const registered = async (id: string): Promise<string> => {
    if (!(await store.identities()).some(identity => identity.id === id)) throw new DouyinIdentityError('没有登记这个抖音号', 404);
    return id;
  };
  const identityId = z.string().regex(/^[A-Za-z0-9_-]{1,128}$/);

  app.get('/api/admin/douyin-identity', c => answer(c, '只有管理员可以管理抖音账号', state));
  app.post('/api/admin/douyin-identity', c => answer(c, '只有管理员可以添加抖音账号', async () => {
    if (admin === undefined) throw new DouyinIdentityError('数据站还没有配置 DTK 管理员凭据，暂时不能添加或检查账号', 503);
    const body = z.object({
      cookie: z.string().max(MAX_COOKIE_CHARS).transform(value => value.trim().replace(/^cookie:\s*/i, '')).refine(value => value.length >= 20 && printable(value) && value.includes('=')),
      userAgent: z.string().max(MAX_USER_AGENT_CHARS).transform(value => value.trim().replace(/^user-agent:\s*/i, '')).refine(value => printable(value) && value.startsWith('Mozilla/')).optional(),
      label: z.string().trim().max(100).optional(),
    }).strict().parse(await c.req.json());
    const label = body.label || DEFAULT_LABEL;
    // Read the record before importing: a damaged or full record cannot store the import, and importing anyway would
    // leave a usable login at DTK that no read names.
    const before = await store.identities();
    if (before.length >= MAX_IDENTITIES) throw new DouyinIdentityError(`最多登记 ${MAX_IDENTITIES} 个抖音号，请先删掉一个`, 409);
    const imported = await admin.import(body.cookie, body.userAgent ?? null, label);
    try { await store.add(imported.identityId, label); }
    catch (error) {
      // The import already created a usable identity at DTK; removing it keeps a failed add from leaving one behind,
      // unless it is an account the station already manages under the same DTK id.
      if (!before.some(identity => identity.id === imported.identityId)) {
        try { await admin.delete(imported.identityId); }
        catch (failed) { console.error('[muse-data-web] the account added for a failed save stays at DTK:', failed instanceof Error ? failed.message : 'Error'); }
      }
      throw error;
    }
    return { ...await state(), added: { id: imported.identityId, expiresAt: imported.expiresAt } };
  }, true));
  app.post('/api/admin/douyin-identity/reset', c => answer(c, '只有管理员可以修复抖音账号记录', async () => {
    z.object({}).strict().parse(await c.req.json().catch(() => ({})));
    const damaged = await store.identities().then(() => false, (error: unknown) => {
      if (error instanceof DouyinIdentityError && error.code === 'IDENTITY_RECORD_INVALID') return true;
      throw error;
    });
    // A readable record is left alone: resetting it would forget which accounts the station reads with.
    if (!damaged) throw new DouyinIdentityError('保存的抖音账号记录可以正常读取，不需要修复', 409);
    await store.reset();
    return { ...await state(), repaired: true };
  }));
  app.post('/api/admin/douyin-identity/resume', c => answer(c, '只有管理员可以解除暂停', async () => {
    const { id } = z.object({ id: identityId.optional() }).strict().parse(await c.req.json().catch(() => ({})));
    // Without an id, every account and DTK's own rotation; with one, only that account.
    if (id !== undefined) await registered(id);
    await store.resume(id ?? null);
    return state();
  }));
  app.post('/api/admin/douyin-identity/check', c => answer(c, '只有管理员可以检查抖音账号', async () => {
    if (admin === undefined) throw new DouyinIdentityError('数据站还没有配置 DTK 管理员凭据，暂时不能检查账号', 503);
    const { id } = z.object({ id: identityId }).strict().parse(await c.req.json());
    await store.checked(id, await admin.check(await registered(id)));
    return state();
  }));
  app.delete('/api/admin/douyin-identity/:id', c => answer(c, '只有管理员可以删除抖音账号', async () => {
    const id = await registered(identityId.parse(c.req.param('id')));
    // The station forgets the account even when DTK keeps it, so a refused DTK delete never leaves it in use.
    let removed: 'deleted' | 'unconfirmed' = 'unconfirmed';
    if (admin !== undefined) {
      try { removed = await admin.delete(id); }
      catch (error) { if (!(error instanceof DouyinIdentityError)) throw error; }
    }
    await store.remove(id);
    return { ...await state(), removed: { id, dtk: removed } };
  }));
}
