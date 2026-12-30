import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { PGlite } from '@electric-sql/pglite';
import { chmod, mkdtemp, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createApp } from '../src/server/app.ts';
import { DataRepository } from '../src/server/repository.ts';
import { loadKeyFile } from '../src/server/key-file.ts';
import { RequestGate, ShortdramasClient, type Fetcher } from '../src/server/shortdramas/client.ts';
import { CookieFormatError, ShortdramasCredentials, parseCookieInput } from '../src/server/shortdramas/credentials.ts';
import { ShortdramasReadError, parseRanking } from '../src/server/shortdramas/parse.ts';
import { ShortdramasService } from '../src/server/shortdramas/service.ts';
import { ShortdramasStore, beijingDay } from '../src/server/shortdramas/store.ts';
import type { UserIdentity } from '../src/shared/types.ts';

const origin = 'http://127.0.0.1:4317';
const SECRET = 'abc123secretvalue';
const COOKIE = `sid_guard=${SECRET}; uid=u-9`;
const identities: Record<string, UserIdentity> = { member: { id: 'm', name: '成员', role: 'member' }, admin: { id: 'a', name: '管理员', role: 'admin' } };

/** A 100-row source response; every field the station keeps is present. */
function board(total = 100): { code: 0; data: { list: Record<string, unknown>[] } } {
  return { code: 0, data: { list: Array.from({ length: total }, (_, index) => ({
    book_id: String(7714349585551854654n + BigInt(index)), rank: String(index + 1), title: `测试剧${index + 1}`, genre_type: 2, rank_type: 'hot', rank_value: 42.5 - index * 0.1,
    change_type: 1, change_num: '3', hot_value_trend: [{ Date: '20261207', HotValue: 42.5 }, { Date: 'bad', HotValue: 1 }],
    directors: [{ user_name: '导演甲', role_name: '导演' }], script_writers: [{ user_name: '编剧乙' }], actors: [{ user_name: '演员丙', role_name: '主演' }],
    production_companies: [{ user_name: '测试剧场' }], video_desc: '测试简介', extra_secret_field: 'must-not-pass' })) } };
}

describe('Cookie paste', () => {
  it('takes a header line, with or without the Cookie: prefix, and keeps the first of a repeated name', () => {
    expect(parseCookieInput('a=1; b=2;')).toEqual({ header: 'a=1; b=2', expiresAt: null });
    expect(parseCookieInput('Cookie: a=1; b=2; a=3').header).toBe('a=1; b=2');
  });

  it('takes a Cookie-Editor export and finds the earliest end', () => {
    const exported = JSON.stringify([{ name: 'sid', value: 'x', domain: '.shortdramas.com', expirationDate: 1_900_000_000 }, { name: 'uid', value: 'y', expirationDate: 1_800_000_000 }, { name: 'sess', value: 'z' }]);
    const parsed = parseCookieInput(exported);
    expect(parsed.header).toBe('sid=x; uid=y; sess=z');
    expect(parsed.expiresAt?.toISOString()).toBe(new Date(1_800_000_000 * 1000).toISOString());
  });

  it.each([
    ['', 'empty'], ['a=1\nb=2', 'control'], ['a b=1', 'segment'], ['a=1 2', 'segment'], ['novalue', 'segment'], [';;', 'none'], ['[1]', 'json'], ['[]', 'json'], ['[{"name":"a b","value":"1"}]', 'segment'], ['x'.repeat(16_385), 'too-long'],
  ])('refuses %j as %s without quoting it', (input, problem) => {
    expect.assertions(3);
    try { parseCookieInput(input); } catch (error) {
      expect(error).toBeInstanceOf(CookieFormatError);
      expect((error as CookieFormatError).problem).toBe(problem);
      expect((error as Error).message).not.toContain(input.trim() || 'never-empty');
    }
  });
});

describe('credential storage', () => {
  let database: PGlite;
  beforeEach(() => { database = new PGlite(); });
  afterEach(async () => { await database.close(); });

  it('stores the Cookie encrypted, reports only state and decrypts it for the station alone', async () => {
    const credentials = new ShortdramasCredentials(database, Buffer.alloc(32, 7));
    await credentials.initialize();
    expect(await credentials.status()).toEqual({ manageable: true, saved: false, updatedAt: null, cookieExpiresAt: null });
    await credentials.save(COOKIE);
    const status = await credentials.status();
    expect(status).toMatchObject({ manageable: true, saved: true });
    expect(JSON.stringify(status)).not.toContain(SECRET);
    const row = (await database.query<{ sealed: Uint8Array }>('SELECT sealed FROM shortdramas_credentials')).rows[0]!;
    expect(Buffer.from(row.sealed).toString('latin1')).not.toContain(SECRET);
    expect(await credentials.header()).toBe(COOKIE);
    await expect(new ShortdramasCredentials(database, Buffer.alloc(32, 8)).header()).rejects.toThrow();
  });

  it('refuses to save without a key and reports that nothing can be managed', async () => {
    const credentials = new ShortdramasCredentials(database, undefined);
    await credentials.initialize();
    expect((await credentials.status()).manageable).toBe(false);
    await expect(credentials.save(COOKIE)).rejects.toThrow('尚未配置');
    expect(await credentials.header()).toBeNull();
  });

  it('accepts only a private key file of 32 bytes', async () => {
    const directory = await realpath(await mkdtemp(join(tmpdir(), 'shortdramas-key-')));
    try {
      const key = join(directory, 'key');
      await writeFile(key, Buffer.alloc(32, 1), { mode: 0o600 });
      expect(await loadKeyFile(key, 'MUSE_DATA_SHORTDRAMAS_KEY_FILE')).toHaveLength(32);
      await chmod(key, 0o644);
      await expect(loadKeyFile(key, 'MUSE_DATA_SHORTDRAMAS_KEY_FILE')).rejects.toThrow('MUSE_DATA_SHORTDRAMAS_KEY_FILE must be a private 32-byte key file');
      await chmod(key, 0o600);
      await symlink(key, join(directory, 'link'));
      await expect(loadKeyFile(join(directory, 'link'), 'MUSE_DATA_SHORTDRAMAS_KEY_FILE')).rejects.toThrow();
      await writeFile(join(directory, 'short'), Buffer.alloc(8), { mode: 0o600 });
      await expect(loadKeyFile(join(directory, 'short'), 'MUSE_DATA_SHORTDRAMAS_KEY_FILE')).rejects.toThrow();
    } finally { await rm(directory, { recursive: true, force: true }); }
  });
});

describe('ranking validation', () => {
  it('keeps the listed fields, drops the rest and turns a missing book id into null', () => {
    const value = board();
    value.data.list[0]!.book_id = 0;
    const rows = parseRanking(value);
    expect(rows).toHaveLength(100);
    expect(rows[0]).toMatchObject({ id: null, rank: 1, title: '测试剧1', directors: [{ name: '导演甲', role: '导演' }], writers: [{ name: '编剧乙', role: null }], companies: ['测试剧场'], heatTrend: [{ date: '20261207', value: 42.5 }] });
    expect(JSON.stringify(rows)).not.toContain('must-not-pass');
  });

  it('keeps a shorter window but fails the whole ranking on a duplicate, a gap, a missing title or a bad number', () => {
    expect(parseRanking(board(99))).toHaveLength(99);
    const failing = (change: (list: Record<string, unknown>[]) => void) => { const value = board(); change(value.data.list); return () => parseRanking(value); };
    for (const check of [
      failing(list => { list[1]!.book_id = list[0]!.book_id; }), failing(list => { list[1]!.rank = '3'; }),
      failing(list => { list[2]!.title = '  '; }), failing(list => { list[2]!.rank_value = 'x'; }), failing(list => { list.push({ ...list[0]! }); }),
    ]) expect(check).toThrow(expect.objectContaining({ reason: 'incomplete' }));
  });

  it('names a failure code by the source\'s own words without passing them on', () => {
    const reason = (code: number, msg: string) => { try { parseRanking({ code, msg }); } catch (error) { return (error as ShortdramasReadError).reason; } return null; };
    expect(reason(-3, '请先登录')).toBe('login-expired');
    expect(reason(1, '操作过于频繁')).toBe('rate-limited');
    expect(reason(1, '需要安全验证')).toBe('risk-control');
    expect(reason(403, 'x')).toBe('access-denied');
    expect(reason(7, '???')).toBe('site-changed');
    expect(() => parseRanking({ data: {} })).toThrow(expect.objectContaining({ reason: 'site-changed' }));
    expect(() => parseRanking({ code: 0, data: { list: 'x' } })).toThrow(expect.objectContaining({ reason: 'site-changed' }));
  });
});

/** A station with a fake source, a fake clock that only moves when the gate waits or a test moves it, and a captured log. */
async function station(options: { key?: Buffer | null; limit?: number; cacheMs?: number; databasePath?: string } = {}) {
  const database = new PGlite(options.databasePath);
  const repository = new DataRepository(database);
  await repository.initialize({ seedDemo: false });
  let time = Date.parse('2026-12-08T04:00:00.000Z');
  const now = () => time;
  const sleeps: number[] = [];
  const calls: { url: URL; init: RequestInit; at: number }[] = [];
  const logs: string[] = [];
  const control: { respond: (url: URL, init: RequestInit) => Response | Promise<Response> } = { respond: () => new Response(JSON.stringify(board())) };
  const fetcher: Fetcher = async (url, init) => { calls.push({ url, init, at: time }); return control.respond(url, init); };
  const credentials = new ShortdramasCredentials(database, options.key === null ? undefined : options.key ?? Buffer.alloc(32, 5));
  await credentials.initialize();
  const store = new ShortdramasStore(database, options.limit ?? 500, now);
  await store.initialize();
  const gate = new RequestGate(2_000, now, async ms => { sleeps.push(ms); time += ms; });
  const service = new ShortdramasService(credentials, store, new ShortdramasClient(fetcher), gate, { now, log: line => logs.push(line), ...(options.cacheMs ? { cacheMs: options.cacheMs } : {}) });
  const member = identities.member!;
  const { app } = createApp({ repository, shortdramas: { service }, identity: async request => identities[request.headers.get('test-user') ?? ''] ?? null,
    accountIdentity: async request => request.headers.get('X-Muse-Account-Token') === 'a'.repeat(32) ? member
      : request.headers.get('X-Muse-Account-Token') === 'b'.repeat(32) ? identities.admin! : { denied: 'login' } });
  const call = (path: string, init: { user?: string; method?: string; json?: unknown; headers?: Record<string, string>; desktop?: boolean } = {}) => app.request(`${origin}${path}`, {
    method: init.method ?? 'GET', headers: { ...(init.method === 'POST' && !init.desktop ? { origin } : {}), ...(init.user ? { 'test-user': init.user } : {}), ...(init.json !== undefined ? { 'content-type': 'application/json' } : {}), ...init.headers },
    ...(init.json !== undefined ? { body: JSON.stringify(init.json) } : {}) });
  const save = async () => {
    const response = await call('/api/admin/shortdramas/credentials', { user: 'admin', method: 'POST', json: { cookie: COOKIE } });
    expect(response.status, await response.clone().text()).toBe(200);
    return response;
  };
  const sync = (board: string = 'hongguo_hot') => call('/api/admin/shortdramas/sync', { user: 'admin', method: 'POST', json: { board } });
  return { database, credentials, service, store, calls, logs, sleeps, control, call, save, sync, advance: (ms: number) => { time += ms; }, clock: () => time, close: () => database.close() };
}

describe('connector routes', () => {
  let s: Awaited<ReturnType<typeof station>>;
  beforeEach(async () => { s = await station(); });
  afterEach(async () => { await s.close(); });

  it('lets only an administrator see and change the connector, and never shows the Cookie', async () => {
    for (const [path, method] of [['/api/admin/shortdramas/credentials', 'GET'], ['/api/admin/shortdramas/credentials', 'POST'], ['/api/admin/shortdramas/settings', 'POST'], ['/api/admin/shortdramas/probe', 'POST'], ['/api/admin/shortdramas/sync', 'POST']] as const) {
      expect((await s.call(path, { user: 'member', method, ...(method === 'POST' ? { json: { cookie: COOKIE, paused: true } } : {}) })).status).toBe(403);
    }
    expect((await s.call('/api/admin/shortdramas/credentials')).status).toBe(401);
    const saved = await s.save();
    expect(saved.status).toBe(200);
    const text = await saved.text();
    expect(JSON.parse(text)).toMatchObject({ manageable: true, saved: true, paused: false, lastRead: null, budget: { usedToday: 0, limit: 500 } });
    expect(text).not.toContain(SECRET);
    expect(await (await s.call('/api/admin/shortdramas/credentials', { user: 'admin' })).text()).not.toContain(SECRET);
  });

  it('answers a bad paste with the kind of problem and never repeats it', async () => {
    const bad = await s.call('/api/admin/shortdramas/credentials', { user: 'admin', method: 'POST', json: { cookie: `a b=${SECRET}` } });
    expect(bad.status).toBe(400);
    expect(await bad.text()).not.toContain(SECRET);
    expect((await s.call('/api/admin/shortdramas/credentials', { user: 'admin', method: 'POST', json: { cookie: COOKIE, extra: 1 } })).status).toBe(400);
  });

  it('answers 503 when no key is configured', async () => {
    const bare = await station({ key: null });
    try {
      expect((await bare.call('/api/admin/shortdramas/credentials', { user: 'admin', method: 'POST', json: { cookie: COOKIE } })).status).toBe(503);
      expect(await (await bare.call('/api/shortdramas/status', { user: 'member' })).json()).toMatchObject({ configured: false });
    } finally { await bare.close(); }
  });

  it('serves saved pages and marks their age without reading the account', async () => {
    await s.save();
    expect(await (await s.sync()).json()).toMatchObject({ ok: true, board: 'hongguo_hot', returned: 100 });
    const first = await s.call('/api/shortdramas/ranking?board=hongguo_hot&offset=2&limit=3', { user: 'member' });
    expect(first.status).toBe(200);
    const body = await first.json() as { source: string; board: string; returned: number; requested: number; offset: number; fromCache: boolean; stale: boolean; observedAt: string; cachedAt: string; items: { rank: number; id: string }[] };
    expect(body).toMatchObject({ source: '短剧创作者中心', board: 'hongguo_hot', returned: 100, requested: 100, offset: 2, fromCache: true, stale: false });
    expect(body.items.map(item => item.rank)).toEqual([3, 4, 5]);
    expect(body.items[0]!.id).toBe('7714349585551854656');
    expect(body.cachedAt).toBe(body.observedAt);
    s.advance(10 * 60_000);
    const second = await (await s.call('/api/shortdramas/ranking?board=hongguo_hot', { user: 'member' })).json() as { fromCache: boolean; observedAt: string; items: unknown[] };
    expect(second).toMatchObject({ fromCache: true, observedAt: body.observedAt });
    expect(second.items).toHaveLength(10);
    expect(s.calls).toHaveLength(1);
    s.advance(25 * 60_000);
    expect(await (await s.call('/api/shortdramas/snapshot', { user: 'member' })).json()).toMatchObject({ fromCache: true, stale: true, observedAt: body.observedAt });
    expect(s.calls).toHaveLength(1);
  });

  it('checks the query, the sign-in and the board name', async () => {
    await s.save();
    for (const route of ['ranking', 'snapshot']) {
      expect((await s.call(`/api/shortdramas/${route}`)).status).toBe(401);
      for (const query of ['board=nope', 'offset=100', 'offset=-1', 'limit=0', 'limit=26', 'limit=x']) expect((await s.call(`/api/shortdramas/${route}?${query}`, { user: 'member' })).status).toBe(400);
    }
    expect(s.calls).toHaveLength(0);
  });

  it('keeps the last result visible to members and reaches desktop Muse by the data prefix, and only the member reads', async () => {
    await s.save();
    await s.sync();
    expect(await (await s.call('/api/shortdramas/status', { user: 'member' })).json()).toMatchObject({ configured: true, paused: false, lastRead: { status: 'ok', reason: null, board: 'hongguo_hot', returned: 100 }, budget: { usedToday: 1, limit: 500 } });
    const desktop = { 'X-Muse-Account-Token': 'a'.repeat(32) };
    expect((await s.call('/api/muse-client/data/shortdramas/status', { headers: desktop })).status).toBe(200);
    expect((await s.call('/api/muse-client/data/shortdramas/ranking?board=hongguo_hot', { headers: desktop })).status).toBe(200);
    expect((await s.call('/api/muse-client/data/shortdramas/snapshot?board=hongguo_hot', { headers: desktop })).status).toBe(200);
    expect((await s.call('/api/muse-client/data/admin/shortdramas/credentials', { headers: desktop })).status).toBe(404);
  });
});

describe('administrator sync and member snapshots', () => {
  let s: Awaited<ReturnType<typeof station>>;
  beforeEach(async () => { s = await station(); });
  afterEach(async () => { await s.close(); });

  it('never opens the source account on missing or stored member reads', async () => {
    const header = vi.spyOn(s.credentials, 'header');
    for (const route of ['snapshot', 'ranking']) {
      const missing = await s.call(`/api/shortdramas/${route}`, { user: 'member' });
      expect(missing.status).toBe(404);
      expect(await missing.json()).toMatchObject({ reason: 'not-synced' });
    }
    expect(s.calls).toHaveLength(0);
    expect(header).not.toHaveBeenCalled();
    await s.save();
    expect((await s.sync()).status).toBe(200);
    header.mockClear();
    const before = s.calls.length;
    for (const route of ['snapshot', 'ranking']) {
      const response = await s.call(`/api/shortdramas/${route}?offset=2&limit=3`, { user: 'member' });
      expect(response.status).toBe(200);
      expect(await response.json()).toMatchObject({ source: '短剧创作者中心', fromCache: true, stale: false, returned: 100, offset: 2 });
    }
    expect(s.calls).toHaveLength(before);
    expect(header).not.toHaveBeenCalled();
  });

  it('keeps each board separate and rejects an invalid administrator request', async () => {
    await s.save();
    for (const json of [{}, { board: 'other' }, { board: 'hongguo_hot', extra: true }]) {
      expect((await s.call('/api/admin/shortdramas/sync', { user: 'admin', method: 'POST', json })).status).toBe(400);
    }
    expect(s.calls).toHaveLength(0);
    for (const board of ['hongguo_hot', 'hongguo_rating', 'hongguo_upcoming', 'douyin_hot'] as const) {
      expect(await (await s.sync(board)).json()).toMatchObject({ ok: true, board, returned: 100 });
      expect(await (await s.call(`/api/shortdramas/snapshot?board=${board}`, { user: 'member' })).json()).toMatchObject({ board, returned: 100 });
    }
    expect(s.calls).toHaveLength(4);
    const rows = await s.database.query<{ count: number }>('SELECT count(*)::integer AS count FROM shortdramas_snapshots');
    expect(rows.rows[0]!.count).toBe(4);
  });

  it('allows member snapshots through the desktop proxy but denies every administrator action for both member and admin tokens', async () => {
    await s.save();
    await s.sync();
    for (const token of ['a', 'b']) {
      const headers = { 'X-Muse-Account-Token': token.repeat(32) };
      expect((await s.call('/api/muse-client/data/shortdramas/snapshot', { headers, desktop: true })).status).toBe(200);
      for (const action of ['sync', 'probe', 'settings', 'credentials']) {
        const response = await s.call(`/api/muse-client/data/admin/shortdramas/${action}`, { method: 'POST', json: { board: 'hongguo_hot' }, headers, desktop: true });
        expect(response.status).toBe(404);
      }
      expect((await s.call('/api/muse-client/data/shortdramas/snapshot', { method: 'POST', json: {}, headers, desktop: true })).status).toBe(404);
    }
    expect((await s.call('/api/admin/shortdramas/sync', { user: 'member', method: 'POST', json: { board: 'hongguo_hot' } })).status).toBe(403);
    expect((await s.call('/api/admin/shortdramas/sync', { method: 'POST', json: { board: 'hongguo_hot' } })).status).toBe(401);
    expect((await s.call('/api/shortdramas/snapshot')).status).toBe(401);
    expect(s.calls).toHaveLength(1);
  });

  it('retains a stale success through failure, pause and an expired synthetic login', async () => {
    await s.save();
    const success = await (await s.sync()).json() as { observedAt: string };
    s.advance(30 * 60_000);
    s.control.respond = () => new Response('', { status: 401 });
    expect(await (await s.sync()).json()).toMatchObject({ ok: false, reason: 'login-expired' });
    const saved = await (await s.call('/api/shortdramas/snapshot', { user: 'member' })).json();
    expect(saved).toMatchObject({ observedAt: success.observedAt, cachedAt: success.observedAt, fromCache: true, stale: true, returned: 100 });
    await s.call('/api/admin/shortdramas/settings', { user: 'admin', method: 'POST', json: { paused: true } });
    expect(await (await s.sync()).json()).toMatchObject({ ok: false, reason: 'paused' });
    expect(await (await s.call('/api/shortdramas/snapshot', { user: 'member' })).json()).toEqual(saved);
    await s.call('/api/admin/shortdramas/settings', { user: 'admin', method: 'POST', json: { paused: false } });
    const expired = JSON.stringify([{ name: 'fake', value: 'fixture', expirationDate: 1_700_000_000 }]);
    await s.call('/api/admin/shortdramas/credentials', { user: 'admin', method: 'POST', json: { cookie: expired } });
    const before = s.calls.length;
    expect(await (await s.sync()).json()).toMatchObject({ ok: false, reason: 'login-expired' });
    expect(s.calls).toHaveLength(before);
    expect(await (await s.call('/api/shortdramas/snapshot', { user: 'member' })).json()).toEqual(saved);
  });

  it('does not replace the saved ranking if paused while a source read is in flight', async () => {
    await s.save();
    await s.sync();
    const before = await (await s.call('/api/shortdramas/snapshot', { user: 'member' })).json();
    let release: () => void = () => undefined;
    s.control.respond = () => new Promise(resolve => { release = () => resolve(new Response(JSON.stringify(board(3)))); });
    const pending = s.sync();
    await vi_waitFor(() => s.calls.length === 2);
    await s.call('/api/admin/shortdramas/settings', { user: 'admin', method: 'POST', json: { paused: true } });
    release();
    expect(await (await pending).json()).toMatchObject({ ok: false, reason: 'paused' });
    expect(await (await s.call('/api/shortdramas/snapshot', { user: 'member' })).json()).toEqual(before);
    expect((await s.service.memberStatus()).lastRead).toMatchObject({ status: 'failed', reason: 'paused' });
  });

  it('reports a failed snapshot write without replacing the previous result', async () => {
    await s.save();
    await s.sync();
    const before = await (await s.call('/api/shortdramas/snapshot', { user: 'member' })).json();
    vi.spyOn(s.store, 'saveSnapshot').mockRejectedValueOnce(new Error('synthetic failure'));
    const result = await s.sync();
    expect(result.status).toBe(503);
    expect(await result.json()).toMatchObject({ ok: false, reason: 'snapshot-unavailable' });
    expect(await (await s.call('/api/shortdramas/snapshot', { user: 'member' })).json()).toEqual(before);
  });

  it('treats a malformed persisted snapshot as unavailable without fetching a replacement', async () => {
    await s.save();
    await s.sync();
    await s.database.query("UPDATE shortdramas_snapshots SET items='[{\"title\":\"incomplete\"}]'::jsonb");
    const before = s.calls.length;
    const result = await s.call('/api/shortdramas/snapshot', { user: 'member' });
    expect(result.status).toBe(503);
    expect(await result.json()).toMatchObject({ reason: 'snapshot-unavailable' });
    expect(s.calls).toHaveLength(before);
  });
});

it('reopens a persistent PGlite snapshot without touching the synthetic source account', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'shortdramas-snapshot-'));
  const databasePath = join(directory, 'db');
  try {
    const first = await station({ databasePath });
    try { await first.save(); expect((await first.sync('douyin_hot')).status).toBe(200); } finally { await first.close(); }
    const reopened = await station({ databasePath });
    try {
      const header = vi.spyOn(reopened.credentials, 'header');
      const response = await reopened.call('/api/shortdramas/snapshot?board=douyin_hot&offset=10&limit=5', { user: 'member' });
      expect(response.status).toBe(200);
      const result = await response.json() as { observedAt: string; cachedAt: string; items: unknown[] };
      expect(result).toMatchObject({ board: 'douyin_hot', fromCache: true, stale: false, returned: 100, offset: 10 });
      expect(result.cachedAt).toBe(result.observedAt);
      expect(result.items).toHaveLength(5);
      expect(reopened.calls).toHaveLength(0);
      expect(header).not.toHaveBeenCalled();
    } finally { await reopened.close(); }
  } finally { await rm(directory, { recursive: true, force: true }); }
}, 30_000);

describe('what leaves the station', () => {
  let s: Awaited<ReturnType<typeof station>>;
  beforeEach(async () => { s = await station(); await s.save(); });
  afterEach(async () => { await s.close(); });

  it('sends one fixed GET to the source host with the Cookie only in its header', async () => {
    await s.service.sync('douyin_hot');
    const { url, init } = s.calls[0]!;
    expect(init.method).toBe('GET');
    expect(init.redirect).toBe('error');
    expect(init.body).toBeUndefined();
    expect(url.origin).toBe('https://www.shortdramas.com');
    expect(url.pathname).toBe('/api/origin/cp/playlet/rank/list/v:version/');
    expect(Object.fromEntries(url.searchParams)).toEqual({ rank_channel: '2', rank_type: '1', genre_type: '0', count: '100', aid: '791322' });
    expect(url.toString()).not.toContain(SECRET);
    expect((init.headers as Record<string, string>).cookie).toBe(COOKIE);
    expect(init.signal).toBeInstanceOf(AbortSignal);
    for (const [board, query] of [['hongguo_hot', '1&rank_type=1'], ['hongguo_rating', '1&rank_type=2'], ['hongguo_upcoming', '1&rank_type=3']] as const) {
      await s.service.sync(board);
      expect(s.calls.at(-1)!.url.search).toContain(`rank_channel=${query}`);
    }
    expect(s.calls.every(call => call.init.method === 'GET' && call.url.host === 'www.shortdramas.com')).toBe(true);
  });

  it('holds two requests at least 2 seconds apart, one at a time', async () => {
    let release: () => void = () => undefined;
    // Only the first request waits; the second must not even start until the first has ended and the gap has passed.
    s.control.respond = () => s.calls.length === 1
      ? new Promise(resolve => { release = () => resolve(new Response(JSON.stringify(board()))); })
      : new Response(JSON.stringify(board()));
    const first = s.service.sync('hongguo_hot'), second = s.service.sync('hongguo_rating');
    await vi_waitFor(() => s.calls.length === 1);
    await new Promise(resolve => setTimeout(resolve, 20));
    expect(s.calls).toHaveLength(1);
    s.advance(500);
    release();
    await Promise.all([first, second]);
    expect(s.calls).toHaveLength(2);
    expect(s.calls[1]!.at - s.calls[0]!.at).toBeGreaterThanOrEqual(2_500);
    expect(s.sleeps).toEqual([2_000]);
  });

  it('turns every failure into a fixed code and keeps response, URL and Cookie out of the answer, the status and the log', async () => {
    const cases: [() => Response | Promise<Response>, string, number][] = [
      [() => new Response('login', { status: 401 }), 'login-expired', 502], [() => new Response(`${SECRET}`, { status: 403 }), 'access-denied', 502],
      [() => new Response('', { status: 429 }), 'rate-limited', 429], [() => new Response('', { status: 503 }), 'network', 502],
      [() => new Response('', { status: 404 }), 'site-changed', 502], [() => new Response(`<html>${SECRET}`), 'site-changed', 502],
      [() => new Response(JSON.stringify({ code: -3, msg: `请先登录 ${SECRET}` })), 'login-expired', 502],
      [() => { throw new TypeError('fetch failed', { cause: new Error('unexpected redirect') }); }, 'login-expired', 502],
      [() => { throw new TypeError(`fetch failed ${SECRET}`); }, 'network', 502],
      [() => new Response(JSON.stringify((() => { const value = board(); value.data.list[1]!.rank = '5'; return value; })())), 'incomplete', 502],
      [() => new Response('x'.repeat(4_000_001)), 'site-changed', 502],
    ];
    for (const [respond, reason, status] of cases) {
      s.control.respond = respond;
      s.advance(31 * 60_000);
      const response = await s.sync('hongguo_upcoming');
      const text = await response.text();
      expect(response.status, reason).toBe(status);
      expect(JSON.parse(text).reason).toBe(reason);
      expect(text).not.toContain(SECRET);
      expect(text).not.toContain('shortdramas.com');
    }
    const everything = JSON.stringify([s.logs, await s.service.adminStatus()]);
    expect(everything).not.toContain(SECRET);
    expect(everything).not.toContain('sid_guard');
    expect(s.logs.every(line => /^shortdramas read: [a-z_]+ (ok|failed) [a-z-]+$/.test(line))).toBe(true);
    expect((await s.service.adminStatus()).lastRead).toMatchObject({ status: 'failed', reason: 'site-changed' });
  });

  it('does not let a failed read take a good ranking away', async () => {
    await s.service.sync('hongguo_hot');
    s.control.respond = () => new Response('', { status: 401 });
    expect((await s.service.probe())).toMatchObject({ ok: false, reason: 'login-expired', returned: 0, sample: [] });
    const again = await s.service.ranking('hongguo_hot', 0, 1);
    expect(again?.fromCache).toBe(true);
  });

  it('keeps reading on the budget of a Beijing day and counts every request, kept across a restart', async () => {
    const small = await station({ limit: 3 });
    try {
      await small.save();
      for (const board of ['hongguo_hot', 'hongguo_rating', 'hongguo_upcoming'] as const) await small.service.sync(board);
      await expect(small.service.sync('douyin_hot')).rejects.toMatchObject({ reason: 'budget-exhausted' });
      expect((await small.sync('douyin_hot')).status).toBe(429);
      expect(small.calls).toHaveLength(3);
      expect((await small.service.memberStatus()).budget).toEqual({ usedToday: 3, limit: 3 });
      const reopened = new ShortdramasStore(small.database, 3, small.clock);
      expect((await reopened.state()).budget.usedToday).toBe(3);
      small.advance(24 * 3_600_000);
      expect(beijingDay(small.clock())).toBe('2026-12-09');
      expect((await small.service.memberStatus()).budget.usedToday).toBe(0);
      await small.service.sync('douyin_hot');
      expect(small.calls).toHaveLength(4);
    } finally { await small.close(); }
  });

  it('sends nothing while paused, but still serves a fresh cached ranking, and says so', async () => {
    await s.service.sync('hongguo_hot');
    expect(await (await s.call('/api/admin/shortdramas/settings', { user: 'admin', method: 'POST', json: { paused: true } })).json()).toMatchObject({ paused: true });
    const before = s.calls.length;
    const miss = await s.call('/api/shortdramas/ranking?board=hongguo_rating', { user: 'member' });
    expect(miss.status).toBe(404);
    expect((await miss.json() as { reason: string }).reason).toBe('not-synced');
    expect((await s.service.probe())).toMatchObject({ ok: false, reason: 'paused' });
    expect((await s.sync('hongguo_rating')).status).toBe(503);
    expect((await s.service.ranking('hongguo_hot', 0, 1))?.fromCache).toBe(true);
    expect(s.calls).toHaveLength(before);
    expect((await s.service.memberStatus()).paused).toBe(true);
    await s.call('/api/admin/shortdramas/settings', { user: 'admin', method: 'POST', json: { paused: false } });
    await s.service.sync('hongguo_rating');
    expect(s.calls).toHaveLength(before + 1);
  });

  it('runs a supervised probe past the cache, counts it, caches nothing and returns three names', async () => {
    const probe = await (await s.call('/api/admin/shortdramas/probe', { user: 'admin', method: 'POST', json: {} })).json();
    expect(probe).toMatchObject({ ok: true, reason: null, returned: 100, sample: [{ rank: 1, title: '测试剧1' }, { rank: 2, title: '测试剧2' }, { rank: 3, title: '测试剧3' }] });
    await s.call('/api/admin/shortdramas/probe', { user: 'admin', method: 'POST', json: {} });
    expect(s.calls).toHaveLength(2);
    expect((await s.service.adminStatus()).budget.usedToday).toBe(2);
    expect(await s.service.ranking('hongguo_hot', 0, 1)).toBeNull();
  });

  it('shows that nothing is configured without sending a request', async () => {
    const empty = await station();
    try {
      expect(await empty.service.probe()).toMatchObject({ ok: false, reason: 'not-configured' });
      expect((await empty.call('/api/shortdramas/ranking', { user: 'member' })).status).toBe(404);
      expect(await (await empty.sync()).json()).toMatchObject({ reason: 'not-configured' });
      expect(empty.calls).toHaveLength(0);
    } finally { await empty.close(); }
  });

  it('fails closed when the stored record cannot be read', async () => {
    await s.database.query("UPDATE shortdramas_credentials SET sealed='\\x00'::bytea");
    expect(await s.service.probe()).toMatchObject({ ok: false, reason: 'not-configured' });
    expect(s.calls).toHaveLength(0);
  });

  it('shares one request between simultaneous administrator syncs of the same ranking', async () => {
    const results = await Promise.all([s.service.sync('hongguo_hot'), s.service.sync('hongguo_hot'), s.service.sync('hongguo_hot')]);
    expect(results.map(result => result.returned)).toEqual([100, 100, 100]);
    expect(s.calls).toHaveLength(1);
  });
});

/** A source response from rows in board order: ranks are renumbered and every other field is kept. */
function ranked(rows: Record<string, unknown>[]): { code: 0; data: { list: Record<string, unknown>[] } } {
  return { code: 0, data: { list: rows.map((row, index) => ({ ...row, rank: String(index + 1) })) } };
}

describe('history by Beijing day', () => {
  let s: Awaited<ReturnType<typeof station>>;
  beforeEach(async () => { s = await station(); await s.save(); });
  afterEach(async () => { await s.close(); });
  const DAY = 24 * 3_600_000;
  type Page = { period: string; previousPeriod: string | null; observedAt: string; returned: number; items: { rank: number; title: string; id: string | null; previousRank: number | null; previousRankAmbiguous?: true }[] };
  const page = async (query: string) => {
    const response = await s.call(`/api/shortdramas/snapshot?${query}`, { user: 'member' });
    expect(response.status, await response.clone().text()).toBe(200);
    return await response.json() as Page;
  };

  it('resolves creator identities across both full days before slicing a member snapshot', async () => {
    const prior = board(30).data.list;
    const put = (rows: typeof prior, rank: number, title: string, id: unknown = 0) => {
      rows[rank - 1] = { ...rows[rank - 1], title, book_id: id };
    };
    put(prior, 1, '两天重名');
    put(prior, 26, '两天重名', '0');
    put(prior, 5, '当天重名');
    put(prior, 6, '前期重名');
    put(prior, 27, '前期重名');
    put(prior, 3, '编号互换', '8800000000000000003');
    put(prior, 4, '编号互换', '8800000000000000004');
    put(prior, 7, '后来有编号');
    put(prior, 8, '后来无编号', '88');
    put(prior, 9, '编号冲突', '89');
    put(prior, 10, '原名', '90');
    put(prior, 12, '混合重名', '92');
    put(prior, 13, '无编号唯一');
    s.control.respond = () => new Response(JSON.stringify(ranked(prior)));
    expect((await s.sync('douyin_hot')).status).toBe(200);
    s.advance(DAY);
    const current = structuredClone(prior);
    put(current, 30, '当天重名');
    put(current, 27, '新上榜');
    put(current, 3, '编号互换', '8800000000000000004');
    put(current, 4, '编号互换', '8800000000000000003');
    put(current, 7, '后来有编号', '87');
    put(current, 8, '后来无编号');
    put(current, 9, '编号冲突', '99');
    put(current, 10, '原名');
    put(current, 11, '改名', '90');
    put(current, 28, '混合重名');
    s.control.respond = () => new Response(JSON.stringify(ranked(current)));
    expect((await s.sync('douyin_hot')).status).toBe(200);
    const head = await page('board=douyin_hot&limit=25');
    const tail = await page('board=douyin_hot&limit=25&offset=25&date=' + head.period);
    const all = [...head.items, ...tail.items];
    expect([head.items.length, tail.items.length, tail.returned]).toEqual([25, 5, 30]);
    expect(all.filter(item => item.previousRankAmbiguous).map(item => item.rank)).toEqual([1, 5, 6, 9, 10, 26, 28, 30]);
    expect(all.filter(item => item.previousRankAmbiguous).every(item => item.previousRank === null)).toBe(true);
    expect([3, 4, 7, 8, 11, 12, 13, 27].map(rank => all[rank - 1]!.previousRank)).toEqual([4, 3, 7, 8, 10, 12, 13, null]);
    expect(tail.items[0]).toMatchObject({ title: '两天重名', rank: 26, description: '测试简介', metricValue: 40 });
    const single = await page('board=douyin_hot&offset=29&limit=1');
    expect(single.items[0]).toEqual(tail.items[4]);
    const firstDay = await page('board=douyin_hot&date=' + head.previousPeriod);
    expect(firstDay.items.every(item => item.previousRank === null && !item.previousRankAmbiguous)).toBe(true);
    expect(s.calls).toHaveLength(2);
  });

  it('keeps the last reading of each day and gives every work its rank on the previous stored day', async () => {
    const first = board().data.list;
    first[5] = { ...first[5], book_id: 0 };
    s.control.respond = () => new Response(JSON.stringify(ranked(first)));
    await s.sync();
    s.advance(DAY);
    const second = [first[1]!, first[0]!, ...first.slice(2, 5), ...first.slice(6, 99), first[5]!, { ...first[99]!, book_id: '9000000000000000001', title: '新上榜的剧' }];
    s.control.respond = () => new Response(JSON.stringify(ranked(second)));
    const morning = await (await s.sync()).json() as { observedAt: string };
    s.advance(6 * 3_600_000);
    const evening = await (await s.sync()).json() as { observedAt: string };
    expect(evening.observedAt).not.toBe(morning.observedAt);

    const latest = await page('board=hongguo_hot&limit=3');
    expect(latest).toMatchObject({ period: '2026-12-09', previousPeriod: '2026-12-08', observedAt: evening.observedAt, returned: 100 });
    expect(latest.items.map(item => [item.rank, item.previousRank])).toEqual([[1, 2], [2, 1], [3, 3]]);
    const tail = await page('board=hongguo_hot&offset=98&limit=2');
    expect(tail.items.map(item => [item.title, item.id, item.previousRank])).toEqual([['测试剧6', null, 6], ['新上榜的剧', '9000000000000000001', null]]);

    const earlier = await page('board=hongguo_hot&date=2026-12-08&limit=2');
    expect(earlier).toMatchObject({ period: '2026-12-08', previousPeriod: null, stale: true });
    expect(earlier.items.map(item => item.previousRank)).toEqual([null, null]);

    const days = await (await s.call('/api/shortdramas/periods?board=hongguo_hot', { user: 'member' })).json();
    expect(days).toEqual({ board: 'hongguo_hot', periods: [
      { period: '2026-12-09', observedAt: evening.observedAt, returned: 100 }, { period: '2026-12-08', observedAt: expect.any(String), returned: 100 }] });
    expect(await (await s.call('/api/shortdramas/periods?board=douyin_hot', { user: 'member' })).json()).toEqual({ board: 'douyin_hot', periods: [] });
    expect(s.calls).toHaveLength(3);
  });

  it('answers a day without a reading as not synced and refuses a malformed day or board', async () => {
    await s.sync();
    const missing = await s.call('/api/shortdramas/snapshot?date=2026-12-07', { user: 'member' });
    expect(missing.status).toBe(404);
    expect(await missing.json()).toMatchObject({ reason: 'not-synced' });
    for (const query of ['date=2026-13-01', 'date=20261208', 'date=2026-12-08x']) {
      expect((await s.call(`/api/shortdramas/snapshot?${query}`, { user: 'member' })).status).toBe(400);
    }
    expect((await s.call('/api/shortdramas/periods?board=other', { user: 'member' })).status).toBe(400);
    expect((await s.call('/api/shortdramas/periods')).status).toBe(401);
  });

  it('keeps a failed or paused read out of the history', async () => {
    await s.sync();
    s.advance(DAY);
    s.control.respond = () => new Response(JSON.stringify({ code: 429, msg: '操作过于频繁' }));
    expect((await s.sync()).status).toBe(429);
    await s.call('/api/admin/shortdramas/settings', { user: 'admin', method: 'POST', json: { paused: true } });
    expect((await s.sync()).status).toBe(503);
    const days = await (await s.call('/api/shortdramas/periods', { user: 'member' })).json() as { periods: { period: string }[] };
    expect(days.periods.map(item => item.period)).toEqual(['2026-12-08']);
  });

  it('turns a snapshot saved before history existed into the reading of its day', async () => {
    await s.sync('douyin_hot');
    await s.database.exec('DROP TABLE shortdramas_history');
    await s.store.initialize();
    await s.store.initialize();
    const days = await (await s.call('/api/shortdramas/periods?board=douyin_hot', { user: 'member' })).json() as { periods: { period: string; returned: number }[] };
    expect(days.periods).toEqual([{ period: '2026-12-08', observedAt: expect.any(String), returned: 100 }]);
    expect(await page('board=douyin_hot&limit=1')).toMatchObject({ period: '2026-12-08', previousPeriod: null });
  });

  it('fails closed on a malformed stored day, read directly or as the previous day, instead of reading the source', async () => {
    await s.sync();
    await s.database.query("UPDATE shortdramas_history SET items='[{\"rank\":\"x\"}]'::jsonb");
    expect((await s.call('/api/shortdramas/snapshot?date=2026-12-08', { user: 'member' })).status).toBe(503);
    s.advance(DAY);
    await s.sync();
    expect((await s.call('/api/shortdramas/snapshot', { user: 'member' })).status).toBe(503);
    expect(s.calls).toHaveLength(2);
  });
});

/** Waits (by yielding) until a condition holds. */
async function vi_waitFor(condition: () => boolean): Promise<void> {
  for (let attempt = 0; attempt < 200 && !condition(); attempt++) await new Promise(resolve => setTimeout(resolve, 5));
  expect(condition()).toBe(true);
}
