import { describe, expect, it, vi } from 'vitest';
import { PGlite } from '@electric-sql/pglite';
import { DataRepository } from '../src/server/repository.ts';
import { DouyinSearchError } from '../src/server/douyin-search.ts';
import { DouyinIdentityError, DouyinIdentityStore, DouyinSearchPause, DtkAdminClient, identityList, legacyRotationPause, managedDouyinSearch } from '../src/server/douyin-identities.ts';

const HOUR = 3_600_000;
const at = Date.parse('2026-11-24T02:00:00.000Z');
const iso = (ms: number) => new Date(ms).toISOString();
const beijing = (ms: number) => new Intl.DateTimeFormat('zh-CN', { timeZone: 'Asia/Shanghai', month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit', hour12: false }).format(new Date(ms));
let clock = at;

async function opened(options: { legacyPausedUntil?: string | null } = {}): Promise<{ store: DouyinIdentityStore; database: PGlite }> {
  const database = new PGlite();
  await new DataRepository(database).initialize({ seedDemo: false });
  const store = new DouyinIdentityStore(database, { now: () => clock, ...options });
  await store.initialize();
  return { store, database };
}

const login = (path: string) => path === '/api/v1/auth/login';
const signedIn = () => new Response('{}', { status: 200, headers: { 'set-cookie': 'dtk_session=abc; Path=/; HttpOnly' } });
const queued = () => Response.json({ success: true, data: { task_id: '0f0e3f4a-1111-4222-8333-944444444444' } }, { status: 202 });
const failed = (code: string) => new Response(JSON.stringify({ success: false, data: null, error: { code, message: 'private upstream detail' }, meta: {} }), { status: 502 });

describe('Managed Douyin account', () => {
  it('registers one account, replaces it, pauses it, resumes it, checks it and removes it', async () => {
    clock = at;
    const { store, database } = await opened();
    try {
      expect(await store.identity()).toBeNull();
      await store.replace('identity-a', '小号 A');
      expect(await store.identity()).toMatchObject({ id: 'identity-a', label: '小号 A', login: 'unknown', pausedUntil: null });
      await store.pause(iso(at + 6 * HOUR));
      expect(await store.identity()).toMatchObject({ pausedUntil: iso(at + 6 * HOUR) });
      await store.checked({ state: 'live', note: 'live' });
      expect(await store.identity()).toMatchObject({ login: 'live', lastCheckedAt: iso(at), lastCheckNote: 'live' });
      clock = at + 7 * HOUR;
      expect((await store.identity())!.pausedUntil).toBeNull();
      expect(await store.resume()).toBe(true);
      // Registering again replaces the account and starts it unpaused.
      await store.pause(iso(clock + HOUR));
      await store.replace('identity-b', '小号 B');
      expect(await store.identity()).toMatchObject({ id: 'identity-b', pausedUntil: null, login: 'unknown' });
      expect(await store.remove()).toBe(true);
      expect(await store.remove()).toBe(false);
      expect(await store.identity()).toBeNull();
      expect(await store.checked({ state: 'live', note: 'live' })).toBe(false);
      expect(await identityList(store, true, 6 * HOUR)).toEqual({ identity: null, rotationPausedUntil: null, manageable: true, pauseMinutes: 360 });
    } finally { await database.close(); }
  });

  it('keeps a pause and an edit made at the same time', async () => {
    clock = at;
    const { store, database } = await opened();
    try {
      await store.replace('identity-a', '小号 A');
      await Promise.all([store.pause(iso(at + HOUR)), store.checked({ state: 'expired', note: 'logged out' })]);
      expect(await store.identity()).toMatchObject({ pausedUntil: iso(at + HOUR), login: 'expired', lastCheckNote: 'logged out' });
    } finally { await database.close(); }
  });

  it('carries the pre-existing pause into a new record once and refuses a damaged one', async () => {
    clock = at;
    expect(legacyRotationPause({ perHour: 6, perDay: 100, stopped: false, pausedUntil: iso(at + HOUR), lastRiskAt: null })).toBe(iso(at + HOUR));
    expect(legacyRotationPause({ perHour: 6, perDay: 100, stopped: false })).toBeNull();
    expect(legacyRotationPause(null)).toBeNull();
    const { store, database } = await opened({ legacyPausedUntil: iso(at + HOUR) });
    try {
      expect(await store.rotationPausedUntil()).toBe(iso(at + HOUR));
      expect(await store.resume()).toBe(true);
      expect(await store.rotationPausedUntil()).toBeNull();
      // A later start with the same old setting does not pause again.
      const restarted = new DouyinIdentityStore(database, { now: () => clock, legacyPausedUntil: iso(at + HOUR) });
      expect(await restarted.rotationPausedUntil()).toBeNull();
      await database.query("UPDATE data_settings SET value='{\"version\":1,\"identity\":{\"id\":\"x\"},\"rotationPausedUntil\":null}'::jsonb WHERE key='douyin_identity'");
      const damaged = { name: 'DouyinIdentityError', status: 409, code: 'IDENTITY_RECORD_INVALID' };
      await expect(restarted.identity()).rejects.toMatchObject(damaged);
      await expect(restarted.pause(iso(at + HOUR))).rejects.toMatchObject(damaged);
      // The page still answers and offers the repair; a search says so instead of failing as an internal error.
      expect(await identityList(restarted, true, HOUR)).toEqual({ identity: null, rotationPausedUntil: null, manageable: true, pauseMinutes: 60, damaged: true });
      const searching = managedDouyinSearch({ read: async () => ({ ok: true }) }, restarted, { pauseMs: HOUR, budget: { perHour: 6, perDay: 100 }, now: () => clock });
      await expect(searching.search.read('search/posts', {})).rejects.toMatchObject({ status: 503, code: 'SEARCH_IDENTITY_INVALID' });
      // Other reads neither read nor need the record.
      await expect(searching.search.read('video', {})).resolves.toEqual({ ok: true });
      // The repair writes a fresh record without reading the damaged one.
      await restarted.reset();
      expect(await restarted.identity()).toBeNull();
      expect(await identityList(restarted, true, HOUR)).toEqual({ identity: null, rotationPausedUntil: null, manageable: true, pauseMinutes: 60 });
      await restarted.replace('identity-a', '小号 A');
      await expect(searching.search.read('search/posts', {})).resolves.toEqual({ ok: true });
    } finally { await database.close(); }
  });

  it('pauses the account that Douyin asked to verify, fails that search without retrying it, and spends no budget while paused', async () => {
    clock = at;
    const { store, database } = await opened();
    const errors = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      const reads: Array<[string, string | undefined]> = [];
      let refuse = true;
      const reader = { read: async (path: string, query: Record<string, string>) => {
        reads.push([path, query.identity]);
        if (refuse) throw new DouyinSearchError('抖音要求验证，暂时无法搜索，请过几分钟再试', 503, 'UPSTREAM_RISK_CONTROL');
        return { ok: true };
      } };
      // The station and its tests build searches the same way, so this pins the production order.
      const { budget, search: pause } = managedDouyinSearch(reader, store, { pauseMs: 6 * HOUR, budget: { perHour: 2, perDay: 10 }, now: () => clock });
      expect(pause.reader).toBe(budget);
      expect(budget.reader).toBe(reader);
      await store.replace('identity-a', '小号 A');
      // The verification request is answered as refused, with the resume time; the search is not retried.
      await expect(pause.read('search/posts', { keyword: '剧' })).rejects.toMatchObject({ status: 503, code: 'SEARCH_PAUSED', resumeAt: iso(at + 6 * HOUR),
        message: expect.stringContaining(beijing(at + 6 * HOUR)) });
      expect(reads).toHaveLength(1);
      expect(budget.state()).toMatchObject({ lastHour: 1 });
      await expect(pause.read('search/posts', {})).rejects.toMatchObject({ code: 'SEARCH_PAUSED', resumeAt: iso(at + 6 * HOUR) });
      // Downloads, series and topics do not carry the account and are never paused.
      await expect(pause.read('video', { aweme_id: '1' })).rejects.toMatchObject({ code: 'UPSTREAM_RISK_CONTROL' });
      expect(budget.state()).toMatchObject({ lastHour: 1 });
      expect(reads).toEqual([['search/posts', 'identity-a'], ['video', undefined]]);
      expect((await store.identity())!.pausedUntil).toBe(iso(at + 6 * HOUR));
      expect(errors).toHaveBeenCalledWith(expect.stringContaining('(identity identity-a)'));
      refuse = false;
      clock = at + 7 * HOUR;
      await expect(pause.read('search/posts', {})).resolves.toEqual({ ok: true });
      expect(reads.at(-1)).toEqual(['search/posts', 'identity-a']);
      expect(() => new DouyinSearchPause(store, reader, -1)).toThrow('Invalid');
    } finally { errors.mockRestore(); await database.close(); }
  });

  it('uses DTK rotation, with one pause of its own, while no account is registered', async () => {
    clock = at;
    const { store, database } = await opened();
    const errors = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      const reads: Array<string | undefined> = [];
      let refuse = true;
      const pause = new DouyinSearchPause(store, { read: async (_path: string, query: Record<string, string>) => {
        reads.push(query.identity);
        if (refuse) throw new DouyinSearchError('抖音要求验证', 503, 'UPSTREAM_RISK_CONTROL');
        return { ok: true };
      } }, 6 * HOUR, { now: () => clock });
      await expect(pause.read('search/posts', {})).rejects.toMatchObject({ code: 'SEARCH_PAUSED', resumeAt: iso(at + 6 * HOUR) });
      refuse = false;
      await expect(pause.read('search/posts', {})).rejects.toMatchObject({ code: 'SEARCH_PAUSED', message: expect.stringContaining(beijing(at + 6 * HOUR)) });
      expect(reads).toEqual([undefined]);
      expect(await identityList(store, false, 6 * HOUR)).toEqual({ identity: null, rotationPausedUntil: iso(at + 6 * HOUR), manageable: false, pauseMinutes: 360 });
      clock = at + 6 * HOUR;
      await expect(pause.read('search/posts', {})).resolves.toEqual({ ok: true });
      const other = new DouyinSearchPause(store, { read: async () => { throw new DouyinSearchError('x', 429, 'RATE_LIMITED'); } }, HOUR);
      await expect(other.read('search/posts', {})).rejects.toMatchObject({ code: 'RATE_LIMITED' });
      expect(errors).toHaveBeenCalledWith(expect.stringContaining('DTK rotation'));
      // A registered account takes precedence over any rotation pause.
      await store.replace('identity-a', '小号 A');
      await store.pause(iso(clock + HOUR));
      await expect(pause.read('search/posts', {})).rejects.toMatchObject({ resumeAt: iso(clock + HOUR) });
    } finally { errors.mockRestore(); await database.close(); }
  });
});

describe('DTK administrator client', () => {
  it('previews a cookie, stores it reserved only when it carries a login, and never sends the administrator password elsewhere', async () => {
    const calls: Array<{ path: string; body: unknown; headers: Headers }> = [];
    let preview: Record<string, unknown> = { authenticated: true, usable: true, expires_at: '2027-01-23T00:00:00Z' };
    let previewStatus = 200, savedStatus = 201;
    const client = new DtkAdminClient('http://127.0.0.1:19580', { username: 'admin', password: 'private-admin-password' }, {
      fetch: async (url, init) => {
        const path = new URL(url).pathname;
        calls.push({ path, body: init.body === undefined ? null : JSON.parse(String(init.body)), headers: new Headers(init.headers) });
        if (login(path)) return signedIn();
        const body = JSON.parse(String(init.body));
        if (body.dry_run) return Response.json({ success: true, data: { stored: false, report: preview } }, { status: previewStatus });
        return Response.json({ success: true, data: { stored: true, identity_id: 'identity-1' } }, { status: savedStatus });
      },
    });
    expect(await client.import('ttwid=a; sessionid=private-session-cookie', 'Mozilla/5.0 Chrome/157', '小号 A'))
      .toEqual({ identityId: 'identity-1', expiresAt: '2027-01-23T00:00:00Z' });
    expect(calls.map(call => call.path)).toEqual(['/api/v1/auth/login', '/api/v1/admin/identities/import', '/api/v1/admin/identities/import']);
    expect(calls[0]!.body).toEqual({ username: 'admin', password: 'private-admin-password' });
    expect(calls[0]!.headers.has('cookie')).toBe(false);
    expect(calls[1]!.body).toEqual({ platform: 'douyin', cookies: 'ttwid=a; sessionid=private-session-cookie', note: '小号 A', reserved: true,
      user_agent: 'Mozilla/5.0 Chrome/157', dry_run: true });
    expect(calls[2]!.body).toMatchObject({ dry_run: false, reserved: true });
    for (const call of calls.slice(1)) {
      expect(call.headers.get('cookie')).toBe('dtk_session=abc');
      expect(JSON.stringify(call.body)).not.toContain('private-admin-password');
    }
    expect(await client.import('ttwid=a; sessionid=x', null, 'x')).toMatchObject({ identityId: 'identity-1' });
    expect(calls.at(-1)!.body).not.toHaveProperty('user_agent');
    preview = { authenticated: false, usable: true };
    await expect(client.import('ttwid=a', null, 'x')).rejects.toMatchObject({ status: 400, message: expect.stringContaining('没有登录态') });
    preview = { authenticated: true, usable: false };
    await expect(client.import('ttwid=a', null, 'x')).rejects.toMatchObject({ status: 400, message: expect.stringContaining('认不出') });
    preview = { authenticated: true, usable: true };
    previewStatus = 422;
    await expect(client.import('ttwid=a', null, 'x')).rejects.toMatchObject({ status: 400, message: expect.stringContaining('HTTP 422') });
    previewStatus = 200;
    savedStatus = 500;
    await expect(client.import('ttwid=a', null, 'x')).rejects.toMatchObject({ status: 503 });
  });

  it('signs in again once when the administrator session ended, and reports an unreachable or refusing DTK', async () => {
    let logins = 0, expired = true;
    const client = new DtkAdminClient('http://127.0.0.1:19580', { username: 'admin', password: 'x' }, {
      fetch: async url => {
        const path = new URL(url).pathname;
        if (login(path)) { logins++; return signedIn(); }
        if (expired) { expired = false; return new Response('{}', { status: 401 }); }
        return new Response(null, { status: 204 });
      },
    });
    expect(await client.delete('identity-1')).toBe('deleted');
    expect(logins).toBe(2);
    const offline = new DtkAdminClient('http://127.0.0.1:19580', { username: 'admin', password: 'x' }, { fetch: async () => { throw new TypeError('connect ECONNREFUSED'); } });
    await expect(offline.import('ttwid=a', null, 'x')).rejects.toMatchObject({ status: 503, message: expect.stringContaining('连不上') });
    const refusing = new DtkAdminClient('http://127.0.0.1:19580', { username: 'admin', password: 'wrong' }, { fetch: async () => new Response('{}', { status: 401 }) });
    await expect(refusing.check('identity-1')).rejects.toMatchObject({ status: 503, message: expect.stringContaining('管理员登录失败') });
    const unreadable = new DtkAdminClient('http://127.0.0.1:19580', { username: 'admin', password: 'x' }, {
      fetch: async url => login(new URL(url).pathname) ? signedIn() : new Response('not json', { status: 200 }) });
    await expect(unreadable.import('ttwid=a', null, 'x')).rejects.toMatchObject({ status: 503, message: expect.stringContaining('无法识别') });
    const array = new DtkAdminClient('http://127.0.0.1:19580', { username: 'admin', password: 'x' }, {
      fetch: async url => login(new URL(url).pathname) ? signedIn() : Response.json([]) });
    await expect(array.import('ttwid=a', null, 'x')).rejects.toMatchObject({ status: 503 });
    expect(failed('NOT_FOUND')).toBeInstanceOf(Response);
  });

  it('follows a login check until it settles, reports one that does not, and deletes when DTK has the route', async () => {
    clock = at;
    let answer: Record<string, unknown> = { state: 'running' };
    let deleteStatus = 204, queueStatus = 202;
    const client = new DtkAdminClient('http://127.0.0.1:19580', { username: 'admin', password: 'x' }, {
      sleep: async () => {}, now: () => clock,
      fetch: async url => {
        const path = new URL(url).pathname;
        if (login(path)) return signedIn();
        if (path.endsWith('/session')) return queueStatus === 202 ? queued() : new Response('{}', { status: queueStatus });
        if (path.startsWith('/api/v1/tasks/')) {
          const view = answer;
          answer = view.state === 'running' ? { state: 'done', data: { reason: 'live', account_id: '1' } } : view;
          return Response.json({ success: true, data: view });
        }
        return new Response(null, { status: deleteStatus });
      },
    });
    expect(await client.check('identity-1')).toEqual({ state: 'live', note: 'live' });
    answer = { state: 'done', data: { reason: 'logged_out' } };
    expect(await client.check('identity-1')).toEqual({ state: 'expired', note: 'logged_out' });
    answer = { state: 'done', data: {} };
    expect(await client.check('identity-1')).toEqual({ state: 'live', note: 'live' });
    answer = { state: 'failed', error: { code: 'IDENTITY_LOGIN_REQUIRED' } };
    expect(await client.check('identity-1')).toEqual({ state: 'expired', note: 'IDENTITY_LOGIN_REQUIRED' });
    answer = { state: 'failed', error: {} };
    expect(await client.check('identity-1')).toEqual({ state: 'expired', note: 'failed' });
    queueStatus = 500;
    await expect(client.check('identity-1')).rejects.toMatchObject({ status: 503, message: expect.stringContaining('没有排上') });
    expect(await client.delete('identity-1')).toBe('deleted');
    deleteStatus = 405;
    expect(await client.delete('identity-1')).toBe('unconfirmed');
    deleteStatus = 404;
    expect(await client.delete('identity-1')).toBe('unconfirmed');
    deleteStatus = 500;
    await expect(client.delete('identity-1')).rejects.toMatchObject({ status: 503 });
    let stuckClock = at;
    const stuck = new DtkAdminClient('http://127.0.0.1:19580', { username: 'admin', password: 'x' }, {
      sleep: async () => { stuckClock += 60_000; }, now: () => stuckClock, checkMs: 90_000,
      fetch: async url => login(new URL(url).pathname) ? signedIn()
        : new URL(url).pathname.endsWith('/session') ? queued() : Response.json({ success: true, data: { state: 'running' } }),
    });
    expect(await stuck.check('identity-1')).toEqual({ state: 'unknown', note: '检查没有在限定时间内完成' });
  });

  it('reports a store refusal as a typed error', async () => {
    expect(new DouyinIdentityError('x', 409)).toMatchObject({ status: 409, name: 'DouyinIdentityError' });
  });
});
