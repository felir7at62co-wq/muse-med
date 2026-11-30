import { describe, expect, it, vi } from 'vitest';
import { PGlite } from '@electric-sql/pglite';
import { chmod, mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createApp } from '../src/server/app.ts';
import { resolveConfig } from '../src/server/config.ts';
import { DataRepository } from '../src/server/repository.ts';
import { DouyinSearchBudget, DouyinSearchCache, DouyinSearchError, DouyinSearchService } from '../src/server/douyin-search.ts';
import { DouyinIdentityError, DouyinIdentityStore, managedDouyinSearch } from '../src/server/douyin-identities.ts';
import { readDtkAdminCredentials } from '../src/server/douyin-identities-credentials.ts';
import type { DouyinIdentityList } from '../src/shared/douyin-accounts.ts';

const HOUR = 3_600_000;
const at = Date.parse('2026-11-24T02:00:00.000Z');
const iso = (ms: number) => new Date(ms).toISOString();
let clock = at;

async function database(): Promise<PGlite> {
  const opened = new PGlite();
  await new DataRepository(opened).initialize({ seedDemo: false });
  return opened;
}

describe('Douyin search cache', () => {
  it('answers a repeated search from the cache for a day without spending the budget, then reads Douyin again', async () => {
    clock = at;
    const db = await database();
    try {
      const reads: Array<Record<string, string>> = [];
      const budget = new DouyinSearchBudget({ read: async (_path, query) => { reads.push(query); return { items: [], has_more: false }; } }, { perHour: 2, perDay: 10, now: () => clock });
      const service = new DouyinSearchService(budget, async () => new Map(), { now: () => clock, cache: new DouyinSearchCache(db, { ttlMs: 24 * HOUR, now: () => clock }) });
      expect(await service.searchPosts('member', '万物有声')).toMatchObject({ cached: false, observedAt: iso(at) });
      clock = at + HOUR / 2;
      // The same words with different spacing or width are the same search.
      expect(await service.searchPosts('member', ' 万物有声 ')).toMatchObject({ cached: true, observedAt: iso(at) });
      expect(await service.searchPosts('member', '萬物有聲')).toMatchObject({ cached: false });
      expect(budget.state()).toMatchObject({ lastHour: 2 });
      // Over budget, a cached page is still answered.
      expect(await service.searchPosts('member', '万物有声')).toMatchObject({ cached: true });
      await expect(service.searchAccounts('member', '万物有声')).rejects.toMatchObject({ code: 'SEARCH_BUDGET' });
      expect(reads).toHaveLength(2);
      clock = at + 24 * HOUR;
      expect(await service.searchPosts('member', '万物有声')).toMatchObject({ cached: false, observedAt: iso(at + 24 * HOUR) });
      expect(reads).toHaveLength(3);
    } finally { await db.close(); }
  });

  it('keeps only successful pages, keys them per cursor, and drops expired pages', async () => {
    clock = at;
    const db = await database();
    try {
      const cache = new DouyinSearchCache(db, { ttlMs: HOUR, now: () => clock });
      let refuse = false;
      const reads: string[] = [];
      const service = new DouyinSearchService({ read: async (_path, query) => {
        reads.push(query.cursor ?? 'first');
        if (refuse) throw new DouyinSearchError('抖音搜索太频繁，请稍等一会儿再试', 429);
        return { items: [], has_more: false };
      } }, async () => new Map(), { now: () => clock, cache });
      await service.searchPosts('member', '剧');
      await service.searchPosts('member', '剧', '10:session');
      expect(await service.searchPosts('member', '剧', '10:session')).toMatchObject({ cached: true });
      refuse = true;
      await expect(service.searchAccounts('member', '剧')).rejects.toMatchObject({ status: 429 });
      await expect(service.searchAccounts('member', '剧')).rejects.toMatchObject({ status: 429 });
      expect(reads).toEqual(['first', '10:session', 'first', 'first']);
      expect((await db.query<{ count: string }>('SELECT count(*)::text AS count FROM douyin_search_cache')).rows[0]!.count).toBe('2');
      clock = at + HOUR;
      await cache.put('other', {});
      expect((await db.query<{ count: string }>('SELECT count(*)::text AS count FROM douyin_search_cache')).rows[0]!.count).toBe('1');
      expect(() => new DouyinSearchCache(db, { ttlMs: 1_000 })).toThrow('Invalid');
    } finally { await db.close(); }
  });

  it('does not keep a page it cannot read, so the next search asks Douyin again', async () => {
    clock = at;
    const db = await database();
    try {
      let reads = 0;
      let readable = false;
      const service = new DouyinSearchService({ read: async () => {
        reads++;
        return readable ? { items: [], has_more: false } : { nope: true };
      } }, async () => new Map(), { now: () => clock, cache: new DouyinSearchCache(db, { ttlMs: 24 * HOUR, now: () => clock }) });
      await expect(service.searchPosts('member', '剧')).rejects.toMatchObject({ status: 502 });
      readable = true;
      expect(await service.searchPosts('member', '剧')).toMatchObject({ cached: false });
      expect(reads).toBe(2);
      expect(await service.searchPosts('member', '剧')).toMatchObject({ cached: true });
      expect(reads).toBe(2);
    } finally { await db.close(); }
  });

  it('treats a cursor as opaque, so two cursors that differ only in case are different pages', async () => {
    clock = at;
    const db = await database();
    try {
      const reads: string[] = [];
      const service = new DouyinSearchService({ read: async (_path, query) => {
        reads.push(query.cursor ?? 'first');
        return { items: [], has_more: false };
      } }, async () => new Map(), { now: () => clock, cache: new DouyinSearchCache(db, { ttlMs: HOUR, now: () => clock }) });
      await service.searchPosts('member', '剧', 'Aa');
      await service.searchPosts('member', '剧', 'aa');
      expect(reads).toEqual(['Aa', 'aa']);
      expect(await service.searchPosts('member', '剧', 'Aa')).toMatchObject({ cached: true });
      expect(reads).toEqual(['Aa', 'aa']);
    } finally { await db.close(); }
  });

  it('hides a cached page while the account is paused or the administrator stopped searches', async () => {
    clock = at;
    const db = await database();
    try {
      const store = new DouyinIdentityStore(db, { now: () => clock });
      await store.initialize();
      await store.add('identity-a', '小号 A');
      let reads = 0;
      const managed = managedDouyinSearch({ read: async () => {
        reads++;
        return { items: [{ content_id: '1' }], has_more: false };
      } }, store, { pauseMs: 6 * HOUR, budget: { perHour: 6, perDay: 100 }, now: () => clock });
      // main.ts gives the service the same reader and refusal, so this is the production assembly.
      const service = new DouyinSearchService(managed.search, async () => new Map(), { now: () => clock,
        cache: new DouyinSearchCache(db, { ttlMs: 24 * HOUR, now: () => clock }), refuseSearch: managed.refuse });
      expect(await service.searchPosts('member', '剧')).toMatchObject({ cached: false, items: [{ id: '1' }] });
      expect(reads).toBe(1);
      // A pause hides the cached page and says it is paused, rather than answering an empty list.
      await store.pause('identity-a', iso(at + HOUR));
      await expect(service.searchPosts('member', '剧')).rejects.toMatchObject({ status: 503, code: 'SEARCH_PAUSED',
        message: expect.stringContaining('暂停到') });
      expect(reads).toBe(1);
      // With a second account that may search, the cached page answers again.
      await store.add('identity-b', '小号 B');
      expect(await service.searchPosts('member', '剧')).toMatchObject({ cached: true });
      await store.remove('identity-b');
      // The administrator's stop hides it for every search kind.
      await store.resume(null);
      await managed.budget.configure({ stopped: true });
      await expect(service.searchPosts('member', '剧')).rejects.toMatchObject({ status: 503, code: 'SEARCH_STOPPED' });
      await expect(service.searchAccounts('member', '剧')).rejects.toMatchObject({ code: 'SEARCH_STOPPED' });
      expect(reads).toBe(1);
      // Running out of budget is not a stop: the cached page still answers.
      await managed.budget.configure({ stopped: false, perHour: 1, perDay: 1 });
      expect(await service.searchPosts('member', '剧')).toMatchObject({ cached: true, items: [{ id: '1' }] });
      expect(reads).toBe(1);
    } finally { await db.close(); }
  });
});

describe('Douyin account management routes', () => {
  const users: Record<string, { id: string; name: string; role: 'admin' | 'member' }> = { admin: { id: 'a', name: '管理员', role: 'admin' }, member: { id: 'm', name: '成员', role: 'member' } };
  const cookie = 'ttwid=private-ttwid; sessionid=private-session-cookie';

  async function fixture(options: { admin?: boolean; deleteFails?: boolean } = {}) {
    clock = at;
    const db = await database();
    const store = new DouyinIdentityStore(db, { now: () => clock });
    await store.initialize();
    const imported: Array<[string, string | null, string]> = [];
    let next = 1;
    const admin = options.admin === false ? undefined : {
      import: async (cookies: string, userAgent: string | null, label: string) => {
        imported.push([cookies, userAgent, label]);
        if (!cookies.includes('sessionid')) throw new DouyinIdentityError('这份 cookie 没有登录态（缺 sessionid 等），没有保存。请确认小号已在这个浏览器登录抖音', 400);
        return { identityId: `identity-${next++}`, expiresAt: '2027-01-23T00:00:00.000Z' };
      },
      check: async () => ({ state: 'live' as const, note: 'live' }),
      delete: async () => { if (options.deleteFails) throw new DouyinIdentityError('DTK 没有删除这个账号，请稍后再试', 503); return 'deleted' as const; },
    };
    const { app } = createApp({ repository: new DataRepository(db), douyinIdentity: { store, ...(admin ? { admin } : {}), pauseMs: 6 * HOUR },
      identity: async request => users[request.headers.get('test-user') ?? ''] ?? null });
    const call = (user: string, method = 'GET', path = '', body?: unknown) => app.request(`http://127.0.0.1:4317/api/admin/douyin-identity${path}`,
      { method, headers: { 'test-user': user, 'content-type': 'application/json', origin: 'http://127.0.0.1:4317' }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
    return { call, store, imported, database: db, close: () => db.close() };
  }

  it('adds, checks, resumes and deletes each account for administrators without ever returning or logging the cookie', async () => {
    const f = await fixture();
    const logged: string[] = [];
    const spies = (['error', 'warn', 'log', 'info'] as const).map(level => vi.spyOn(console, level).mockImplementation((...args: unknown[]) => { logged.push(args.map(String).join(' ')); }));
    try {
      for (const [method, path, body] of [['GET', '', undefined], ['POST', '', { cookie }], ['POST', '/resume', {}], ['POST', '/check', { id: 'identity-1' }], ['DELETE', '/identity-1', undefined]] as const) {
        expect((await f.call('member', method, path, body)).status, `${method} ${path}`).toBe(403);
      }
      expect(await (await f.call('admin')).json()).toEqual({ identities: [], rotationPausedUntil: null, manageable: true, pauseMinutes: 360, maxIdentities: 10 });
      const added = await f.call('admin', 'POST', '', { cookie: `Cookie: ${cookie}`, userAgent: 'user-agent: Mozilla/5.0 Chrome/157', label: ' 小号 A ' });
      expect(added.status).toBe(201);
      const addedText = await added.text();
      expect(addedText).not.toContain('private-session-cookie');
      expect(JSON.parse(addedText)).toMatchObject({ added: { id: 'identity-1', expiresAt: '2027-01-23T00:00:00.000Z' },
        identities: [{ id: 'identity-1', label: '小号 A', login: 'unknown', pausedUntil: null }] });
      expect(f.imported).toEqual([[cookie, 'Mozilla/5.0 Chrome/157', '小号 A']]);
      // Adding again keeps the first account; nothing is deleted from DTK.
      const second = await f.call('admin', 'POST', '', { cookie });
      expect(second.status).toBe(201);
      expect(f.imported.at(-1)!.slice(1)).toEqual([null, '抖音搜索小号']);
      expect(((await (await f.call('admin')).json()) as DouyinIdentityList).identities.map(item => item.id)).toEqual(['identity-1', 'identity-2']);
      const listedText = await (await f.call('admin')).text();
      expect(listedText).not.toContain('private-session-cookie');
      const checked = (await (await f.call('admin', 'POST', '/check', { id: 'identity-2' })).json()) as DouyinIdentityList;
      expect(checked.identities.map(item => item.login)).toEqual(['unknown', 'live']);
      await f.store.pause('identity-1', iso(at + HOUR));
      await f.store.pause('identity-2', iso(at + HOUR));
      const one = (await (await f.call('admin', 'POST', '/resume', { id: 'identity-1' })).json()) as DouyinIdentityList;
      expect(one.identities.map(item => item.pausedUntil)).toEqual([null, iso(at + HOUR)]);
      const all = (await (await f.call('admin', 'POST', '/resume', {})).json()) as DouyinIdentityList;
      expect(all.identities.map(item => item.pausedUntil)).toEqual([null, null]);
      const removed = await (await f.call('admin', 'DELETE', '/identity-2')).json();
      expect(removed).toMatchObject({ identities: [{ id: 'identity-1' }], removed: { id: 'identity-2', dtk: 'deleted' } });
      expect((await f.call('admin', 'DELETE', '/identity-2')).status).toBe(404);
      expect((await f.call('admin', 'DELETE', '/not%20an%20id')).status).toBe(400);
      expect((await f.call('admin', 'POST', '/check', { id: 'identity-2' })).status).toBe(404);
      expect((await f.call('admin', 'POST', '/check', {})).status).toBe(400);
      expect((await f.call('admin', 'POST', '/resume', { id: 'identity-2' })).status).toBe(404);
      for (const body of [{ cookie: 'ttwid=short' }, { cookie, surprise: 1 }, { cookie, userAgent: 'curl/8' }, { cookie: 'ttwid=1 and more words but no pair' }]) {
        expect((await f.call('admin', 'POST', '', body)).status, JSON.stringify(body).slice(0, 40)).toBe(400);
      }
      expect((await f.call('admin', 'POST', '', { cookie: 'ttwid=1; other=private-other-value' })).status).toBe(400);
      expect((await f.store.identities()).map(item => item.id)).toEqual(['identity-1']);
      for (const line of logged) expect(line).not.toMatch(/private-(session|ttwid|other)/);
    } finally {
      for (const spy of spies) spy.mockRestore();
      await f.close();
    }
  });

  it('refuses an eleventh account before importing it', async () => {
    const f = await fixture();
    try {
      for (let index = 1; index <= 10; index++) await f.store.add(`identity-old-${index}`, `小号 ${index}`);
      const full = await f.call('admin', 'POST', '', { cookie });
      expect([full.status, await full.json()]).toEqual([409, { error: expect.stringContaining('最多登记 10 个') }]);
      expect(f.imported).toEqual([]);
    } finally { await f.close(); }
  });

  it('refuses every change while the saved record is damaged, keeps the page readable, and repairs only on request', async () => {
    const f = await fixture();
    try {
      await f.store.add('identity-1', '小号 A');
      await f.database.query("UPDATE data_settings SET value='{\"version\":1,\"identity\":{\"id\":\"x\"},\"rotationPausedUntil\":null}'::jsonb WHERE key='douyin_identity'");
      // The page shows a repairable state instead of failing.
      expect(await (await f.call('admin')).json()).toMatchObject({ identities: [], damaged: true });
      // An add refuses before reaching DTK: importing first would leave a usable login that no search names.
      const added = await f.call('admin', 'POST', '', { cookie });
      expect([added.status, await added.json()]).toEqual([409, { error: expect.stringContaining('修复'), code: 'IDENTITY_RECORD_INVALID' }]);
      expect(f.imported).toEqual([]);
      for (const [method, path, body] of [['POST', '/check', { id: 'identity-1' }], ['POST', '/resume', {}], ['DELETE', '/identity-1', undefined]] as const) {
        expect((await f.call('admin', method, path, body)).status, `${method} ${path}`).toBe(409);
      }
      // Repair clears the station's record; the DTK identities are untouched.
      expect(await (await f.call('admin', 'POST', '/reset', {})).json())
        .toEqual({ identities: [], rotationPausedUntil: null, manageable: true, pauseMinutes: 360, maxIdentities: 10, repaired: true });
      // A readable record is never reset by accident, and adding works again.
      const again = await f.call('admin', 'POST', '/reset', {});
      expect([again.status, await again.json()]).toEqual([409, { error: '保存的抖音账号记录可以正常读取，不需要修复' }]);
      expect((await f.call('admin', 'POST', '', { cookie })).status).toBe(201);
    } finally { await f.close(); }
  });

  it('stays read-only without a DTK administrator and forgets an account even when DTK refuses to delete it', async () => {
    const readOnly = await fixture({ admin: false });
    try {
      expect(await (await readOnly.call('admin')).json()).toMatchObject({ manageable: false });
      expect((await readOnly.call('admin', 'POST', '', { cookie })).status).toBe(503);
      await readOnly.store.add('identity-1', '小号 A');
      expect((await readOnly.call('admin', 'POST', '/check', { id: 'identity-1' })).status).toBe(503);
      expect(await (await readOnly.call('admin', 'DELETE', '/identity-1')).json()).toMatchObject({ identities: [], removed: { dtk: 'unconfirmed' } });
    } finally { await readOnly.close(); }
    const refusing = await fixture({ deleteFails: true });
    try {
      await refusing.store.add('identity-1', '小号 A');
      expect(await (await refusing.call('admin', 'DELETE', '/identity-1')).json()).toMatchObject({ identities: [], removed: { id: 'identity-1', dtk: 'unconfirmed' } });
    } finally { await refusing.close(); }
  });
});

describe('Douyin routes for desktop Muse', () => {
  it('serves search by account token with the refusal code and resume time, and refuses everything else', async () => {
    const db = await database();
    try {
      const calls: string[] = [];
      let refusal: DouyinSearchError | undefined;
      const page = { items: [], cursor: null, hasMore: false, cached: false, observedAt: iso(at) };
      const service = {
        searchPosts: async (member: string, keyword: string) => { calls.push(member); if (refusal) throw refusal; return { ...page, cached: true, keyword }; },
        searchAccounts: async (member: string) => { calls.push(member); return page; },
        mixPosts: async (member: string) => { calls.push(member); return page; },
      };
      const accountIdentity = async (request: Request) => request.headers.get('x-muse-account-token') === 'a'.repeat(32)
        ? { id: 'desktop-member', name: '桌面成员', role: 'member' as const } : { denied: 'login' as const };
      const { app } = createApp({ repository: new DataRepository(db), douyinSearch: service, accountIdentity, identity: async () => null });
      const desktop = (path: string, headers: Record<string, string> = {}) => app.request(`http://127.0.0.1:4317/api/muse-client/douyin${path}`, { headers: { 'x-muse-account-token': 'a'.repeat(32), ...headers } });
      expect(await (await desktop('/status')).json()).toEqual({ enabled: true });
      expect(await (await desktop('/search?type=posts&q=%E9%89%B4%E5%AE%9D')).json()).toMatchObject({ keyword: '鉴宝', cached: true });
      expect(await (await desktop('/search?type=accounts&q=x')).json()).toMatchObject({ items: [] });
      expect((await desktop('/search?type=videos&q=x')).status).toBe(400);
      expect(calls).toEqual(['desktop-member', 'desktop-member']);
      refusal = new DouyinSearchError('抖音要求验证，搜索暂停到 11/24 16:00', 503, 'SEARCH_PAUSED', iso(at + 6 * HOUR));
      const paused = await desktop('/search?q=x');
      expect([paused.status, await paused.json()]).toEqual([503, { error: '抖音要求验证，搜索暂停到 11/24 16:00', code: 'SEARCH_PAUSED', resumeAt: iso(at + 6 * HOUR) }]);
      refusal = new DouyinSearchError('一分钟内搜索太多次了，请稍等一会儿再试', 429);
      expect(await (await desktop('/search?q=x')).json()).toEqual({ error: '一分钟内搜索太多次了，请稍等一会儿再试' });
      expect((await desktop('/comments?id=1')).status).toBe(404);
      expect((await app.request('http://127.0.0.1:4317/api/muse-client/douyin/status')).status).toBe(401);
      expect((await desktop('/status', { origin: 'https://evil.example' })).status).toBe(403);
      refusal = undefined;
      const { app: web } = createApp({ repository: new DataRepository(db), douyinSearch: service, identity: async () => ({ id: 'web-member', name: '成员', role: 'member' }) });
      expect(await (await web.request('http://127.0.0.1:4317/api/douyin/search?type=posts&q=x')).json()).toMatchObject({ items: [] });
      expect(calls.at(-1)).toBe('web-member');
      expect((await web.request('http://127.0.0.1:4317/api/muse-client/douyin/status', { headers: { 'x-muse-account-token': 'a'.repeat(32) } })).status).toBe(404);
      const { app: off } = createApp({ repository: new DataRepository(db), accountIdentity, identity: async () => null });
      expect((await off.request('http://127.0.0.1:4317/api/muse-client/douyin/search?q=x', { headers: { 'x-muse-account-token': 'a'.repeat(32) } })).status).toBe(503);
    } finally { await db.close(); }
  });
});

describe('DTK administrator credential and configuration', () => {
  it('accepts only a private absolute JSON file with a username and password', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'muse-data-dtk-admin-'));
    const file = join(directory, 'dtk-admin.json');
    await writeFile(file, JSON.stringify({ username: 'admin', password: 'private-admin-password', extra: true }), { mode: 0o600 });
    expect(await readDtkAdminCredentials(file)).toEqual({ username: 'admin', password: 'private-admin-password' });
    await chmod(file, 0o644);
    await expect(readDtkAdminCredentials(file)).rejects.toThrow(/0600 or 0640/);
    await chmod(file, 0o600);
    await writeFile(file, 'not json');
    const unreadable = await readDtkAdminCredentials(file).catch((error: Error) => error.message);
    expect(unreadable).toBe('MUSE_DATA_DTK_ADMIN_FILE is not valid JSON');
    await writeFile(file, JSON.stringify({ username: 'admin' }));
    await expect(readDtkAdminCredentials(file)).rejects.toThrow('does not hold');
    await expect(readDtkAdminCredentials(join(directory, 'missing.json'))).rejects.toThrow('must be a regular file');
    await expect(readDtkAdminCredentials('relative.json')).rejects.toThrow('must be an absolute path');
  });

  it('reads the cache lifetime, the pause and the optional DTK administrator file from configuration', () => {
    expect(resolveConfig({})).toMatchObject({ douyinSearchCacheMs: 24 * HOUR, douyinIdentityPauseMs: 6 * HOUR });
    expect(resolveConfig({ MUSE_DATA_DOUYIN_SEARCH_CACHE_HOURS: '12', MUSE_DATA_DOUYIN_SEARCH_PAUSE_MINUTES: '30' }))
      .toMatchObject({ douyinSearchCacheMs: 12 * HOUR, douyinIdentityPauseMs: 30 * 60_000 });
    expect(() => resolveConfig({ MUSE_DATA_DOUYIN_SEARCH_CACHE_HOURS: '0' })).toThrow();
    expect(resolveConfig({ MUSE_DATA_DTK_ORIGIN: 'http://127.0.0.1:19580', MUSE_DATA_DTK_KEY_FILE: '/etc/key', MUSE_DATA_DTK_ADMIN_FILE: '/etc/admin.json' }))
      .toMatchObject({ dtkAdminFile: '/etc/admin.json' });
    expect(resolveConfig({ MUSE_DATA_DTK_ORIGIN: 'http://127.0.0.1:19580', MUSE_DATA_DTK_KEY_FILE: '/etc/key' })).not.toHaveProperty('dtkAdminFile');
    expect(() => resolveConfig({ MUSE_DATA_DTK_ADMIN_FILE: 'relative.json' })).toThrow(/DTK_ADMIN_FILE/);
    expect(() => resolveConfig({ MUSE_DATA_DTK_ADMIN_FILE: '/etc/admin.json' })).toThrow(/requires MUSE_DATA_DTK_ORIGIN/);
  });
});
