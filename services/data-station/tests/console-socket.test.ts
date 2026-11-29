import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { PGlite } from '@electric-sql/pglite';
import { createAdaptorServer } from '@hono/node-server';
import { chmod, mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import http from 'node:http';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { createApp } from '../src/server/app.ts';
import { resolveConfig } from '../src/server/config.ts';
import { consoleIdentity } from '../src/server/identity.ts';
import { DataRepository } from '../src/server/repository.ts';
import { createServiceIdentity } from '../src/server/hits/service-auth.ts';
import type { UserIdentity } from '../src/shared/types.ts';

const publicOrigin = 'https://muse.aigc-pipeline.cn';
const tcp = 'http://127.0.0.1:19617';
const TOKEN = 't'.repeat(43);
const viewer = (role: string, account = 'acc_1', name = encodeURIComponent('成员甲')) =>
  ({ 'X-Muse-Console-Account': account, 'X-Muse-Console-Name': name, 'X-Muse-Console-Role': role });
const request = (headers: Record<string, string>) => new Request('http://localhost/api/session', { headers });

describe('console viewer headers', () => {
  it('maps the console owner and administrators to station administrators, and leads and members to members', () => {
    expect(consoleIdentity(request(viewer('owner')))).toEqual({ id: 'muse-acc_1', name: '成员甲', role: 'admin', console: { account: 'acc_1', role: 'owner' } });
    expect(consoleIdentity(request(viewer('admin')))?.role).toBe('admin');
    expect(consoleIdentity(request(viewer('lead')))).toMatchObject({ role: 'member', console: { role: 'lead' } });
    expect(consoleIdentity(request(viewer('member')))?.role).toBe('member');
    expect(consoleIdentity(request(viewer('member', 'acc_1', '')))?.name).toBe('acc_1');
  });

  it('names nobody for a missing or malformed header', () => {
    for (const headers of [{}, viewer('staff'), viewer('admin', 'has space'), viewer('admin', 'acc_1', '%E6'), viewer('admin', 'acc_1', encodeURIComponent('a\nb')),
      { 'X-Muse-Console-Account': 'acc_1', 'X-Muse-Console-Name': 'x' }]) {
      expect(consoleIdentity(request(headers as Record<string, string>))).toBeNull();
    }
  });
});

describe('console and machine listeners', () => {
  let database: PGlite;
  let repository: DataRepository;
  let socketApp: ReturnType<typeof createApp>['app'];
  let machineApp: ReturnType<typeof createApp>['app'];
  const member: UserIdentity = { id: 'm1', name: '成员甲', role: 'member' };
  beforeEach(async () => {
    database = new PGlite();
    repository = new DataRepository(database);
    await repository.initialize({ seedDemo: false });
    socketApp = createApp({ repository, mode: 'server', authentication: 'console', publicOrigin, surface: 'console', identity: async r => consoleIdentity(r) }).app;
    machineApp = createApp({ repository, mode: 'server', authentication: 'console', publicOrigin, port: 19617, surface: 'machine', identity: async () => null,
      service: createServiceIdentity(TOKEN), accountIdentity: async r => r.headers.get('X-Muse-Account-Token') === 'a'.repeat(32) ? member : { denied: 'login' } }).app;
  });
  afterEach(async () => { await database.close(); });

  it('serves the console socket the member and administrator API as the viewer the console names, without pages', async () => {
    const call = (path: string, headers: Record<string, string>, init: RequestInit = {}) =>
      socketApp.request(`http://localhost${path}`, { ...init, headers: { host: 'localhost', ...headers, ...init.headers as Record<string, string> } });
    expect(await (await call('/api/session', viewer('lead'))).json()).toMatchObject({ id: 'muse-acc_1', role: 'member', console: { role: 'lead' } });
    expect((await call('/api/boards?platform=hongguo', viewer('member'))).status).toBe(200);
    expect((await call('/api/boards?platform=hongguo', {})).status).toBe(401);
    expect((await call('/', viewer('owner'))).status).toBe(404);
    expect((await call('/index.html', viewer('owner'))).status).toBe(404);
    const write = (role: string) => call('/api/admin/settings', viewer(role), { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ intervalHours: 4 }) });
    expect((await write('lead')).status).toBe(403);
    expect((await write('member')).status).toBe(403);
    const saved = await write('admin');
    expect(saved.status).toBe(200);
    expect(await saved.json()).toEqual({ intervalHours: 4 });
    expect((await call('/api/collectors', viewer('owner'))).status).toBe(200);
    expect((await call('/api/collectors', viewer('lead'))).status).toBe(403);
    expect((await call('/api/hits/hongguo:1/rush', viewer('owner'), { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' })).status).toBe(404);
    expect((await call('/api/service/hits/candidates', { authorization: `Bearer ${TOKEN}` })).status).toBe(404);
    expect((await call('/api/muse-client/data/boards?platform=hongguo', { 'X-Muse-Account-Token': 'a'.repeat(32) })).status).toBe(404);
    expect(await (await call('/api/health', {})).json()).toMatchObject({ auth: 'console' });
  });

  it('keeps the TCP port to the machine routes and desktop Muse, and gives the console headers no trust there', async () => {
    const call = (path: string, headers: Record<string, string> = {}) => machineApp.request(`${tcp}${path}`, { headers });
    expect((await call('/api/boards?platform=hongguo', viewer('owner'))).status).toBe(404);
    expect((await call('/api/session', viewer('owner'))).status).toBe(404);
    expect((await call('/', viewer('owner'))).status).toBe(404);
    expect((await call('/api/boards?platform=hongguo', { 'x-muse-data-desktop-member': 'guess' })).status).toBe(404);
    expect((await call('/api/health')).status).toBe(200);
    expect((await call('/api/muse-client/data/boards?platform=hongguo', { 'X-Muse-Account-Token': 'a'.repeat(32) })).status).toBe(200);
    expect((await call('/api/muse-client/data/boards?platform=hongguo', { 'X-Muse-Account-Token': 'z'.repeat(32) })).status).toBe(401);
    expect((await call('/api/service/hits/candidates', { authorization: `Bearer ${'x'.repeat(43)}` })).status).toBe(401);
    expect((await call('/api/service/hits/candidates', { authorization: `Bearer ${TOKEN}` })).status).toBe(404);
  });

  it('answers over a Unix socket whatever Host the caller sends', async () => {
    // A short temporary directory: a Unix socket path is limited to about 100 bytes.
    const directory = await realpath(await mkdtemp(join(tmpdir(), 'ds-')));
    const path = join(directory, 's.sock');
    const server = createAdaptorServer({ fetch: socketApp.fetch });
    await new Promise<void>(done => server.listen(path, done));
    try {
      const body = await new Promise<string>((done, fail) => {
        const sent = http.request({ socketPath: path, path: '/api/session', headers: { host: 'data-station', ...viewer('owner') } }, response => {
          let text = ''; response.setEncoding('utf8'); response.on('data', chunk => { text += chunk; }); response.on('end', () => done(text));
        });
        sent.on('error', fail); sent.end();
      });
      expect(JSON.parse(body)).toMatchObject({ id: 'muse-acc_1', role: 'admin' });
    } finally {
      await new Promise<void>(done => server.close(() => done()));
      await rm(directory, { recursive: true, force: true });
    }
  });

  it('refuses pages on the console and machine listeners and needs server mode for them', () => {
    expect(() => createApp({ repository, surface: 'console', identity: async () => null })).toThrow('server mode');
    expect(() => createApp({ repository, mode: 'server', publicOrigin, surface: 'machine', identity: async () => null, staticRoot: '/tmp' })).toThrow('serve no pages');
  });
});

describe('console mode configuration', () => {
  let directory: string;
  let identityFile: string;
  beforeAll(async () => {
    await mkdir(resolve('.data'), { recursive: true });
    directory = await realpath(await mkdtemp(resolve('.data/console-config-')));
    identityFile = join(directory, 'identities.json');
    await writeFile(identityFile, JSON.stringify({ version: 1, proxySecret: 'c3'.repeat(32), users: [{ username: 'a', id: 'p1', name: '甲', role: 'admin' }] }), { mode: 0o600 });
    await chmod(identityFile, 0o600);
  });
  afterAll(async () => { await rm(directory, { recursive: true, force: true }); });
  const server = (extra: Record<string, string>) => ({ MUSE_DATA_MODE: 'server', MUSE_DATA_PUBLIC_ORIGIN: publicOrigin, MUSE_DATA_IDENTITY_FILE: identityFile, ...extra });

  it('needs an absolute socket path in console mode and reads it in no other mode', () => {
    expect(resolveConfig(server({ MUSE_DATA_AUTHENTICATION: 'console', MUSE_DATA_CONSOLE_SOCKET: '/run/muse-data/station.sock' })))
      .toMatchObject({ authentication: 'console', consoleSocket: '/run/muse-data/station.sock' });
    expect(() => resolveConfig(server({ MUSE_DATA_AUTHENTICATION: 'console' }))).toThrow('MUSE_DATA_CONSOLE_SOCKET');
    for (const bad of ['run/station.sock', '/run/../run/station.sock', `/run/${'x'.repeat(100)}.sock`]) {
      expect(() => resolveConfig(server({ MUSE_DATA_AUTHENTICATION: 'console', MUSE_DATA_CONSOLE_SOCKET: bad }))).toThrow('MUSE_DATA_CONSOLE_SOCKET');
    }
    expect(resolveConfig(server({ MUSE_DATA_AUTHENTICATION: 'muse-session', MUSE_DATA_CONSOLE_SOCKET: '/run/muse-data/station.sock' }))).not.toHaveProperty('consoleSocket');
    expect(() => resolveConfig({ MUSE_DATA_AUTHENTICATION: 'console', MUSE_DATA_CONSOLE_SOCKET: '/run/muse-data/station.sock' })).toThrow('explicit server mode');
  });
});
