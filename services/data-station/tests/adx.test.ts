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

const PROFILE = ['client', 'dev tun', 'proto tcp', 'remote 192.0.2.1 37327', 'resolv-retry infinite', 'nobind', 'ca ca.crt', 'cert client.crt', 'key client.key',
  'remote-cert-tls server', 'cipher AES-256-CBC', 'verb 3', 'compress lz4-v2', 'auth-user-pass', ''].join('\n');
const pem = (label: string, body: string) => `-----BEGIN ${label}-----\n${body}\n-----END ${label}-----\n`;
const vpnFiles = { vpnConfig: PROFILE, vpnCa: pem('CERTIFICATE', 'MIIBsyntheticCA'), vpnCert: pem('CERTIFICATE', 'MIIBsyntheticClient'), vpnKey: pem('PRIVATE KEY', 'MIIEsyntheticPrivateKeyBody') };
const noVpnFiles = { vpnConfig: '', vpnCa: '', vpnCert: '', vpnKey: '' };

const uuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
/** A complete-looking board of `total` entries read on `day`. */
function board(n: number, day: string, total: number) {
  return { schema: 1, runId: uuid(n), finishedAt: `${day}T12:00:01+08:00`, status: 'complete', reason: null,
    snapshot: { schema: 1, source: 'ADX', board: '短剧热力榜', sourceUrl: ADX_BOARD_URL, boardDate: day, observedAt: `${day}T12:00:00+08:00`,
      coverage: { total, pagesRead: 1, partial: false }, entries: Array.from({ length: total }, (_, index) => ({ rank: index + 1, sourceId: String(index + 1),
        title: `作品${index + 1}`, sourceMetrics: { consumeNum: null, totalConsumeNum: null }, materialCount: null, tags: null })) } };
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
    expect(await (await put(run)).json()).toEqual({ accepted: true, duplicate: false, stored: 'complete' });
    expect(await (await put(run)).json()).toEqual({ accepted: true, duplicate: true, stored: 'complete' });
    expect((await put({ ...run, finishedAt: '2026-12-06T12:00:02+08:00' })).status).toBe(409);
    const board = await (await call('/api/adx/board', { headers: { 'test-user': 'member' } })).json();
    expect(board.latest).toEqual(run.snapshot);
    expect(board.latest.entries[0].sourceId).toBe('9007199254740995');
    expect(board.latest.entries[0].sourceMetrics).toEqual({ consumeNum: '1.2万', totalConsumeNum: null });
  });

  it('selects a complete board by source day, then observation time and run ID, regardless of ingest order', async () => {
    const view = async (query = '') => (await call('/api/adx/board' + query, { headers: { 'test-user': 'member' } })).json();
    expect(await view()).toMatchObject({ latest: null, previousDate: null, lastAttempt: null });
    const day = '2026-12-06', chosen = complete(uuid(12), day);
    chosen.snapshot.entries[0]!.sourceMetrics.consumeNum = '4.30w';
    const earlier = complete(uuid(13), day);
    earlier.snapshot.observedAt = day + 'T11:00:00+08:00';
    for (const run of [chosen, complete(uuid(11), day), earlier, complete(uuid(14), '2026-12-08'), complete(uuid(15), '2026-12-04')]) {
      expect((await put(run)).status).toBe(200);
    }
    expect(await view()).toMatchObject({ latest: { boardDate: '2026-12-08' }, previousDate: day });
    const dated = await view('?date=' + day);
    expect(dated.latest).toEqual(chosen.snapshot);
    expect(dated).toMatchObject({ requestedDate: day, previousDate: '2026-12-04', lastAttempt: { status: 'complete' } });
    expect(await view('?date=2026-12-07')).toMatchObject({ requestedDate: '2026-12-07', latest: null, previousDate: day });
    expect(await view('?date=2026-12-03')).toMatchObject({ latest: null, previousDate: null });
    for (const query of ['date=2026-02-29', 'date=2026-1-2', 'date=', 'date=2026-12-04&date=2026-12-06', 'runId=1']) {
      expect((await call('/api/adx/board?' + query, { headers: { 'test-user': 'member' } })).status).toBe(400);
    }
    expect((await call('/api/adx/board?date=' + day, { headers: service })).status).toBe(401);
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

  it('does not replace a complete board with one under half as long and records why', async () => {
    const view = async () => (await call('/api/adx/board', { headers: { 'test-user': 'member' } })).json();
    expect(await (await put(board(11, '2026-12-05', 10))).json()).toMatchObject({ stored: 'complete' });
    expect(await (await put(board(12, '2026-12-06', 4))).json()).toEqual({ accepted: true, duplicate: false, stored: 'suspect' });
    const shown = await view();
    expect(shown.latest.boardDate).toBe('2026-12-05');
    expect(shown.latest.coverage.total).toBe(10);
    expect(shown.lastAttempt).toMatchObject({ status: 'suspect', reason: 'shrunk', detail: { total: 4, previousTotal: 10 } });
    expect(await store.board('2026-12-06')).toMatchObject({ latest: null, previousDate: '2026-12-05', lastAttempt: { status: 'suspect' } });
    expect(await (await put(board(12, '2026-12-06', 4))).json()).toEqual({ accepted: true, duplicate: true, stored: 'suspect' });
    expect(await (await put(board(13, '2026-12-07', 5))).json()).toMatchObject({ stored: 'complete' });
    expect((await view()).latest.coverage.total).toBe(5);
  });

  it('accepts a short board once a later day shows about the same length', async () => {
    const view = async () => (await call('/api/adx/board', { headers: { 'test-user': 'member' } })).json();
    await put(board(21, '2026-12-05', 20));
    expect(await (await put(board(22, '2026-12-06', 6))).json()).toMatchObject({ stored: 'suspect' });
    expect(await (await put(board(23, '2026-12-06', 6))).json()).toMatchObject({ stored: 'suspect' });
    expect((await view()).latest.coverage.total).toBe(20);
    expect(await (await put(board(24, '2026-12-07', 7))).json()).toMatchObject({ stored: 'complete' });
    const shown = await view();
    expect(shown.latest).toMatchObject({ boardDate: '2026-12-07', coverage: { total: 7 } });
    expect(shown.lastAttempt).toMatchObject({ status: 'complete', detail: { total: 7, previousTotal: 20, confirmedBy: '2026-12-06' } });
  });

  it('keeps suspecting short boards whose lengths do not agree with each other', async () => {
    const view = async () => (await call('/api/adx/board', { headers: { 'test-user': 'member' } })).json();
    await put(board(41, '2026-12-05', 20));
    expect(await (await put(board(42, '2026-12-06', 6))).json()).toMatchObject({ stored: 'suspect' });
    expect(await (await put(board(43, '2026-12-07', 2))).json()).toMatchObject({ stored: 'suspect' });
    expect(await (await put(board(44, '2026-12-08', 9))).json()).toMatchObject({ stored: 'suspect' });
    expect((await view()).latest.coverage.total).toBe(20);
    expect(await (await put(board(45, '2026-12-09', 10))).json()).toMatchObject({ stored: 'complete' });
  });

  it('trusts the first board whatever its length', async () => {
    expect(await (await put(board(31, '2026-12-06', 1))).json()).toMatchObject({ stored: 'complete' });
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
      { name: 'tokenglobal', domain: '.dataeye.com', value: 'synthetic-global' }]), vpnUsername: 'synthetic-user', vpnPassword: secret, ...vpnFiles };
    const save = (who: string) => call('/api/admin/adx/credentials', { method: 'POST', json: input, headers: { 'test-user': who, origin } });
    expect((await save('member')).status).toBe(403);
    const saved = await save('admin');
    expect(saved.status).toBe(200);
    expect(JSON.stringify(await saved.json())).not.toContain(secret);
    const ciphertext = Buffer.from((await database.query<{ sealed: Uint8Array }>('SELECT sealed FROM adx_credentials WHERE id=1')).rows[0]!.sealed);
    expect(ciphertext.includes(Buffer.from(secret))).toBe(false);
    expect(ciphertext.includes(Buffer.from('MIIEsyntheticPrivateKeyBody'))).toBe(false);
    const status = await call('/api/admin/adx/credentials', { headers: { 'test-user': 'admin' } });
    expect(JSON.stringify(await status.json())).not.toContain('Synthetic');
    expect((await call('/api/admin/adx/credentials', { headers: { 'test-user': 'member' } })).status).toBe(403);
    expect((await call('/api/service/adx/credentials', { headers: { 'test-user': 'admin' } })).status).toBe(401);
    const worker = await call('/api/service/adx/credentials', { headers: service });
    const value = await worker.json();
    expect(value.vpnPassword).toBe(secret);
    expect(value.vpnProfile).toEqual({ config: PROFILE, ca: vpnFiles.vpnCa, cert: vpnFiles.vpnCert, key: vpnFiles.vpnKey });
    expect(value.cookies[0]).not.toHaveProperty('hostOnly');
    expect(worker.headers.get('cache-control')).toBe('no-store');
  });

  it('lets an admin refresh cookies, VPN credentials or the VPN profile without re-entering the others', async () => {
    const oldCookies = [{ name: 'SESSION', domain: 'adxray-app.dataeye.com', value: 'old-session' },
      { name: 'tokenglobal', domain: '.dataeye.com', value: 'old-global' }];
    const input = { cookieJson: JSON.stringify(oldCookies), vpnUsername: 'old-user', vpnPassword: 'old-password', ...vpnFiles };
    const update = (value: Partial<typeof input>) => call('/api/admin/adx/credentials', { method: 'POST', json: { ...noVpnFiles, cookieJson: '', vpnUsername: '', vpnPassword: '', ...value }, headers: { 'test-user': 'admin', origin } });
    expect((await update({ cookieJson: input.cookieJson, vpnUsername: 'old-user', vpnPassword: 'old-password' })).status).toBe(400);
    expect((await update({ ...input, vpnKey: '' })).status).toBe(400);
    expect((await update(input)).status).toBe(200);
    const freshCookies = oldCookies.map(item => ({ ...item, value: 'new-' + item.value }));
    expect((await update({ cookieJson: JSON.stringify(freshCookies) })).status).toBe(200);
    expect(await credentials.forCollector()).toMatchObject({ cookies: freshCookies, vpnUsername: 'old-user', vpnPassword: 'old-password', vpnProfile: { config: PROFILE } });
    expect((await update({ vpnUsername: 'new-user', vpnPassword: 'new-password' })).status).toBe(200);
    expect(await credentials.forCollector()).toMatchObject({ cookies: freshCookies, vpnUsername: 'new-user', vpnPassword: 'new-password', vpnProfile: { config: PROFILE } });
    const newProfile = { vpnConfig: PROFILE.replace('37327', '37328'), vpnCa: pem('CERTIFICATE', 'MIIBnewCA'), vpnCert: pem('CERTIFICATE', 'MIIBnewClient'), vpnKey: pem('PRIVATE KEY', 'MIIEnewKey') };
    expect((await update(newProfile)).status).toBe(200);
    expect(await credentials.forCollector()).toMatchObject({ cookies: freshCookies, vpnUsername: 'new-user', vpnPassword: 'new-password',
      vpnProfile: { config: newProfile.vpnConfig, ca: newProfile.vpnCa, key: newProfile.vpnKey } });
    const concurrentCookies = freshCookies.map(item => ({ ...item, value: 'concurrent-' + item.value }));
    const results = await Promise.all([update({ cookieJson: JSON.stringify(concurrentCookies) }), update({ vpnUsername: 'concurrent-user', vpnPassword: 'concurrent-password' })]);
    expect(results.map(result => result.status)).toEqual([200, 200]);
    expect(await credentials.forCollector()).toMatchObject({ cookies: concurrentCookies, vpnUsername: 'concurrent-user', vpnPassword: 'concurrent-password', vpnProfile: { config: newProfile.vpnConfig } });
    expect((await update({ vpnUsername: 'user-only' })).status).toBe(400);
    expect((await update({})).status).toBe(400);
    expect(await credentials.forCollector()).toMatchObject({ cookies: concurrentCookies, vpnUsername: 'concurrent-user', vpnPassword: 'concurrent-password', vpnProfile: { config: newProfile.vpnConfig } });
  });

  it('says when the login Cookies end, keeps that date while only the VPN part changes, and does not know it for session Cookies', async () => {
    const cookies = (session?: number, global?: number) => JSON.stringify([
      { name: 'SESSION', domain: 'adxray-app.dataeye.com', value: 'synthetic-session', ...session === undefined ? {} : { expirationDate: session } },
      { name: 'tokenglobal', domain: '.dataeye.com', value: 'synthetic-global', ...global === undefined ? {} : { expirationDate: global } }]);
    const save = (value: object) => call('/api/admin/adx/credentials', { method: 'POST', json: { ...noVpnFiles, cookieJson: '', vpnUsername: '', vpnPassword: '', ...value }, headers: { 'test-user': 'admin', origin } });
    const ends = async () => (await credentials.status()).cookieExpiresAt;
    expect(await ends()).toBeNull();
    expect((await save({ cookieJson: cookies(1_796_000_000, 1_795_000_000), vpnUsername: 'u', vpnPassword: 'p', ...vpnFiles })).status).toBe(200);
    expect(await ends()).toBe(new Date(1_795_000_000 * 1000).toISOString());
    expect((await save({ vpnUsername: 'new-user', vpnPassword: 'new-password' })).status).toBe(200);
    expect(await ends()).toBe(new Date(1_795_000_000 * 1000).toISOString());
    expect((await save({ cookieJson: cookies(1_796_000_000) })).status).toBe(200);
    expect(await ends()).toBeNull();
    const status = await (await call('/api/admin/adx/credentials', { headers: { 'test-user': 'admin' } })).json();
    expect(status).toEqual({ manageable: true, saved: true, updatedAt: expect.any(String), cookieExpiresAt: null });
  });

  it('refuses a VPN profile with hooks, other transports or text that is not PEM, and never echoes it', async () => {
    const cookieJson = JSON.stringify([{ name: 'SESSION', domain: 'adxray-app.dataeye.com', value: 'synthetic-session' }, { name: 'tokenglobal', domain: '.dataeye.com', value: 'synthetic-global' }]);
    const save = (change: Partial<typeof vpnFiles>) => call('/api/admin/adx/credentials', { method: 'POST', json: { cookieJson, vpnUsername: 'u', vpnPassword: 'p', ...vpnFiles, ...change }, headers: { 'test-user': 'admin', origin } });
    for (const change of [{ vpnConfig: PROFILE + 'up /tmp/unwanted\n' }, { vpnConfig: PROFILE + 'script-security 2\n' }, { vpnConfig: PROFILE.replace('proto tcp', 'proto udp') },
      { vpnConfig: PROFILE.replace('cipher AES-256-CBC\n', '') }, { vpnConfig: PROFILE.replace('remote 192.0.2.1', 'remote vpn.example.invalid') }, { vpnConfig: PROFILE.replace('key client.key', 'key client.ovpn') },
      { vpnConfig: PROFILE.replace('key client.key', 'key client.crt') }, { vpnKey: 'not a key' }, { vpnCa: '' + 'x'.repeat(17_000) }]) {
      const response = await save(change);
      expect([400, 422]).toContain(response.status);
      expect(JSON.stringify(await response.json())).not.toContain('unwanted');
    }
    expect((await save({ vpnConfig: PROFILE.replace('key client.key', 'key client.crt') })).status).toBe(422);
    expect((await credentials.status()).saved).toBe(false);
    expect((await save({})).status).toBe(200);
  });

  it('accepts an ADX form larger than other forms but not an oversized one', async () => {
    const cookieJson = JSON.stringify([{ name: 'SESSION', domain: 'adxray-app.dataeye.com', value: 'synthetic-session' }, { name: 'tokenglobal', domain: '.dataeye.com', value: 'synthetic-global' }]);
    const big = { ...vpnFiles, vpnConfig: PROFILE + '# ' + 'x'.repeat(30_000) + '\n', vpnKey: pem('PRIVATE KEY', 'A'.repeat(15_000)), vpnCa: pem('CERTIFICATE', 'B'.repeat(15_000)) };
    const send = (json: unknown) => call('/api/admin/adx/credentials', { method: 'POST', json, headers: { 'test-user': 'admin', origin } });
    expect((await send({ cookieJson, vpnUsername: 'u', vpnPassword: 'p', ...big })).status).toBe(200);
    expect((await send({ cookieJson, vpnUsername: 'u', vpnPassword: 'p', ...vpnFiles, extra: 'y'.repeat(140_000) })).status).toBe(413);
  });

  it('fails closed when the key is wrong or its file is public or symlinked', async () => {
    const value = { cookies: [{ name: 'SESSION' as const, domain: 'adxray-app.dataeye.com' as const, value: 'synthetic-session' },
      { name: 'tokenglobal' as const, domain: '.dataeye.com' as const, value: 'synthetic-global' }], vpnUsername: 'u', vpnPassword: 'p' };
    await credentials.update({ cookieJson: JSON.stringify(value.cookies), vpnUsername: value.vpnUsername, vpnPassword: value.vpnPassword, ...vpnFiles });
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
