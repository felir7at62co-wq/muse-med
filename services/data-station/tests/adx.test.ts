import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { PGlite } from '@electric-sql/pglite';
import { chmod, mkdtemp, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createApp } from '../src/server/app.ts';
import { DataRepository } from '../src/server/repository.ts';
import { createServiceIdentity } from '../src/server/hits/service-auth.ts';
import { ADX_BOARD_URL } from '../src/server/adx/contract.ts';
import { AdxStore } from '../src/server/adx/store.ts';
import { AdxCredentials, loadAdxKey } from '../src/server/adx/credentials.ts';
import type { UserIdentity } from '../src/shared/types.ts';

const origin = 'http://127.0.0.1:4317';
const token = 'a'.repeat(43), other = 'b'.repeat(43);
const identities: Record<string, UserIdentity> = { member: { id: 'm', name: '成员', role: 'member' }, admin: { id: 'a', name: '管理员', role: 'admin' } };
const service = { 'x-muse-data-service-token': token };

function complete(runId = '00000000-0000-4000-8000-000000000001', day = '2026-12-06') {
  return { schema: 1, runId, finishedAt: `${day}T12:00:01+08:00`, status: 'complete', reason: null,
    snapshot: { schema: 1, source: 'ADX', board: '短剧热力榜', sourceUrl: ADX_BOARD_URL, boardDate: day, observedAt: `${day}T12:00:00+08:00`,
      coverage: { total: 2, pagesRead: 2, partial: false }, entries: [
        { rank: 1, sourceId: '9007199254740995', title: '测试作品甲', sourceMetrics: { consumeNum: '1.2万', totalConsumeNum: null }, materialCount: 1, tags: ['家庭'] },
        { rank: 2, sourceId: '12', title: '测试作品乙', sourceMetrics: { consumeNum: null, totalConsumeNum: '80' }, materialCount: null, tags: null },
      ] } };
}

describe('ADX ranking receiver', () => {
  let database: PGlite, repository: DataRepository, store: AdxStore, credentials: AdxCredentials, app: ReturnType<typeof createApp>['app'];
  const call = (path: string, init: RequestInit & { json?: unknown } = {}) => app.request(`${origin}${path}`, {
    ...init, headers: { ...(init.json !== undefined ? { 'content-type': 'application/json' } : {}), ...init.headers as Record<string, string> },
    ...(init.json !== undefined ? { body: JSON.stringify(init.json) } : {}) });
  const put = (run: unknown, headers: Record<string, string> = service) => call('/api/service/adx/runs', { method: 'POST', json: run, headers });
  beforeEach(async () => {
    database = new PGlite();
    repository = new DataRepository(database);
    await repository.initialize({ seedDemo: false });
    store = new AdxStore(database, true);
    await store.initialize();
    credentials = new AdxCredentials(database, Buffer.alloc(32, 42), true);
    await credentials.initialize();
    ({ app } = createApp({ repository, service: createServiceIdentity(other), adx: { store, credentials, service: createServiceIdentity(token) },
      identity: async request => identities[request.headers.get('test-user') ?? ''] ?? null }));
  });
  afterEach(async () => { await database.close(); });

  it('keeps collector and member permissions separate', async () => {
    expect((await put(complete(), {})).status).toBe(401);
    expect((await put(complete(), { 'x-muse-data-service-token': other })).status).toBe(401);
    expect((await put(complete(), { ...service, origin })).status).toBe(403);
    expect((await call('/api/adx/board', { headers: service })).status).toBe(401);
    expect((await put(complete())).status).toBe(200);
    const member = await call('/api/adx/board', { headers: { 'test-user': 'member' } });
    const admin = await call('/api/adx/board', { headers: { 'test-user': 'admin' } });
    expect(member.status).toBe(200);
    expect(await member.json()).toEqual(await admin.json());
  });

  it('stores source identifiers and metric text and treats repeated uploads as idempotent', async () => {
    const run = complete();
    expect(await (await put(run)).json()).toEqual({ accepted: true, duplicate: false });
    expect(await (await put(run)).json()).toEqual({ accepted: true, duplicate: true });
    expect((await put({ ...run, finishedAt: '2026-12-06T12:00:02+08:00' })).status).toBe(409);
    const board = await (await call('/api/adx/board', { headers: { 'test-user': 'member' } })).json();
    expect(board.latest).toEqual(run.snapshot);
    expect(board.latest.entries[0].sourceId).toBe('9007199254740995');
    expect(board.latest.entries[0].sourceMetrics).toEqual({ consumeNum: '1.2万', totalConsumeNum: null });
  });

  it('keeps the last complete board after a failed run and a late older upload', async () => {
    await put(complete());
    const failed = { schema: 1, runId: '00000000-0000-4000-8000-000000000002', finishedAt: '2026-12-07T12:00:00+08:00', status: 'failed', reason: 'vpn-down', snapshot: null };
    expect((await put(failed)).status).toBe(200);
    await put(complete('00000000-0000-4000-8000-000000000003', '2026-12-05'));
    const board = await (await call('/api/adx/board', { headers: { 'test-user': 'member' } })).json();
    expect(board.latest.boardDate).toBe('2026-12-06');
    expect(board.lastAttempt).toMatchObject({ status: 'failed', reason: 'vpn-down' });
    const auth = { ...failed, runId: '00000000-0000-4000-8000-000000000004', reason: 'vpn-auth', finishedAt: '2026-12-07T12:00:01+08:00' };
    expect((await put(auth)).status).toBe(200);
    const afterAuth = await (await call('/api/adx/board', { headers: { 'test-user': 'member' } })).json();
    expect(afterAuth.latest.boardDate).toBe('2026-12-06');
    expect(afterAuth.lastAttempt).toMatchObject({ status: 'failed', reason: 'vpn-auth' });
  });

  it('rejects missing pages, duplicate ranks, untrusted source URLs and unexpected credentials', async () => {
    const run = complete();
    for (const snapshot of [
      { ...run.snapshot, entries: run.snapshot.entries.slice(0, 1) },
      { ...run.snapshot, entries: [run.snapshot.entries[0], { ...run.snapshot.entries[1], rank: 1 }] },
      { ...run.snapshot, sourceUrl: 'https://example.invalid/' },
      { ...run.snapshot, cookie: 'not-accepted' },
    ]) expect((await put({ ...run, snapshot })).status).toBe(400);
    expect((await (await call('/api/adx/board', { headers: { 'test-user': 'member' } })).json()).latest).toBeNull();
  });

  it('leaves the collector endpoint disabled without its own token', async () => {
    ({ app } = createApp({ repository, service: createServiceIdentity(other), adx: { store, credentials },
      identity: async request => identities[request.headers.get('test-user') ?? ''] ?? null }));
    expect((await put(complete(), { 'x-muse-data-service-token': other })).status).toBe(404);
  });

  it('stores credentials encrypted, lets only admins save them, and gives them only to the ADX collector', async () => {
    const secret = 'synthetic-password-unique';
    const input = { cookieJson: JSON.stringify([{ name: 'SESSION', domain: 'adxray-app.dataeye.com', value: 'synthetic-session', hostOnly: true },
      { name: 'tokenglobal', domain: '.dataeye.com', value: 'synthetic-global' }]), vpnUsername: 'synthetic-user', vpnPassword: secret };
    const save = (who: string) => call('/api/admin/adx/credentials', { method: 'POST', json: input, headers: { 'test-user': who, origin } });
    expect((await save('member')).status).toBe(403);
    const saved = await save('admin');
    expect(saved.status).toBe(200);
    expect(JSON.stringify(await saved.json())).not.toContain(secret);
    const ciphertext = (await database.query<{ sealed: Uint8Array }>('SELECT sealed FROM adx_credentials WHERE id=1')).rows[0]!.sealed;
    expect(Buffer.from(ciphertext).includes(Buffer.from(secret))).toBe(false);
    const status = await call('/api/admin/adx/credentials', { headers: { 'test-user': 'admin' } });
    expect(JSON.stringify(await status.json())).not.toContain(secret);
    expect((await call('/api/admin/adx/credentials', { headers: { 'test-user': 'member' } })).status).toBe(403);
    expect((await call('/api/service/adx/credentials', { headers: { 'test-user': 'admin' } })).status).toBe(401);
    const worker = await call('/api/service/adx/credentials', { headers: service });
    const value = await worker.json();
    expect(value.vpnPassword).toBe(secret);
    expect(value.cookies[0]).not.toHaveProperty('hostOnly');
    expect(worker.headers.get('cache-control')).toBe('no-store');
  });

  it('lets an admin refresh cookies or VPN credentials without re-entering the other secret', async () => {
    const oldCookies = [{ name: 'SESSION', domain: 'adxray-app.dataeye.com', value: 'old-session' },
      { name: 'tokenglobal', domain: '.dataeye.com', value: 'old-global' }];
    const input = { cookieJson: JSON.stringify(oldCookies), vpnUsername: 'old-user', vpnPassword: 'old-password' };
    const update = (value: typeof input) => call('/api/admin/adx/credentials', { method: 'POST', json: value, headers: { 'test-user': 'admin', origin } });
    expect((await update({ ...input, vpnUsername: '', vpnPassword: '' })).status).toBe(400);
    expect((await update(input)).status).toBe(200);
    const freshCookies = oldCookies.map(item => ({ ...item, value: 'new-' + item.value }));
    expect((await update({ cookieJson: JSON.stringify(freshCookies), vpnUsername: '', vpnPassword: '' })).status).toBe(200);
    expect(await credentials.forCollector()).toMatchObject({ cookies: freshCookies, vpnUsername: 'old-user', vpnPassword: 'old-password' });
    expect((await update({ cookieJson: '', vpnUsername: 'new-user', vpnPassword: 'new-password' })).status).toBe(200);
    expect(await credentials.forCollector()).toMatchObject({ cookies: freshCookies, vpnUsername: 'new-user', vpnPassword: 'new-password' });
    const concurrentCookies = freshCookies.map(item => ({ ...item, value: 'concurrent-' + item.value }));
    const results = await Promise.all([update({ cookieJson: JSON.stringify(concurrentCookies), vpnUsername: '', vpnPassword: '' }),
      update({ cookieJson: '', vpnUsername: 'concurrent-user', vpnPassword: 'concurrent-password' })]);
    expect(results.map(result => result.status)).toEqual([200, 200]);
    expect(await credentials.forCollector()).toMatchObject({ cookies: concurrentCookies, vpnUsername: 'concurrent-user', vpnPassword: 'concurrent-password' });
    expect((await update({ cookieJson: '', vpnUsername: 'user-only', vpnPassword: '' })).status).toBe(400);
    expect((await update({ cookieJson: '', vpnUsername: '', vpnPassword: '' })).status).toBe(400);
    expect(await credentials.forCollector()).toMatchObject({ cookies: concurrentCookies, vpnUsername: 'concurrent-user', vpnPassword: 'concurrent-password' });
  });

  it('fails closed when the key is wrong or its file is public or symlinked', async () => {
    const value = { cookies: [{ name: 'SESSION' as const, domain: 'adxray-app.dataeye.com' as const, value: 'synthetic-session' },
      { name: 'tokenglobal' as const, domain: '.dataeye.com' as const, value: 'synthetic-global' }], vpnUsername: 'u', vpnPassword: 'p' };
    await credentials.update({ cookieJson: JSON.stringify(value.cookies), vpnUsername: value.vpnUsername, vpnPassword: value.vpnPassword });
    await expect(new AdxCredentials(database, Buffer.alloc(32, 43), true).forCollector()).rejects.toThrow();
    const dir = await mkdtemp(join(await realpath(tmpdir()), 'adx-key-test-'));
    try {
      const file = join(dir, 'key');
      await writeFile(file, '42'.repeat(32), { mode: 0o600 });
      expect(await loadAdxKey(file)).toEqual(Buffer.alloc(32, 0x42));
      await chmod(file, 0o644); await expect(loadAdxKey(file)).rejects.toThrow();
      await chmod(file, 0o600); const link = join(dir, 'link'); await symlink(file, link);
      await expect(loadAdxKey(link)).rejects.toThrow();
    } finally { await rm(dir, { recursive: true, force: true }); }
  });
});
