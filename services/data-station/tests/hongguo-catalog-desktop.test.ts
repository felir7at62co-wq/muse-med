import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { PGlite } from '@electric-sql/pglite';
import { createApp } from '../src/server/app.ts';
import { DataRepository } from '../src/server/repository.ts';
import type { UserIdentity, Work } from '../src/shared/types.ts';

const host = 'http://127.0.0.1:4317';
const base = '/api/muse-client/data/catalog/hongguo/themes';
const member: UserIdentity = { id: 'synthetic-member', name: '测试成员', role: 'member' };
const memberHeaders = { 'X-Muse-Account-Token': 'synthetic-member-token' };
const observedAt = '2026-11-01T04:00:00.000Z';

function work(id: string, tags: string[]): Work {
  return { id: `hongguo:${id}`, sourceId: id, platform: 'hongguo', kind: 'drama', title: `合成剧${id}`,
    author: null, description: '', coverUrl: null, sourceUrl: 'https://example.com/work', tags, category: '',
    episodeCount: null, wordCount: null, serialStatus: null, publishedAt: null, metrics: [{ key: 'heat', label: '热度', value: null }],
    rank: null, rankChange: null, board: '', origin: 'live', observedAt, sourceUpdatedAt: null };
}

describe('Desktop read access to Hongguo catalog topics', () => {
  let database: PGlite;
  let repository: DataRepository;
  let desktop: ReturnType<typeof createApp>['app'];
  let consoleApp: ReturnType<typeof createApp>['app'];
  let collectionCalls = 0;

  beforeAll(async () => {
    database = new PGlite();
    repository = new DataRepository(database);
    await repository.initialize({ seedDemo: false });
    await repository.ingestBatch({ platform: 'hongguo', observedAt, coverage: 'synthetic',
      works: [work('01', ['都市']), work('02', ['都市', '重生']), work('03', [])] });
    const settings = { repository, mode: 'server' as const, authentication: 'console' as const, publicOrigin: 'https://muse.test',
      collectHongguo: async () => { collectionCalls++; throw new Error('unexpected collection'); } };
    desktop = createApp({ ...settings, surface: 'machine', identity: async () => null,
      accountIdentity: async request => {
        const token = request.headers.get('X-Muse-Account-Token');
        if (token === 'synthetic-member-token') return member;
        if (token === 'synthetic-forbidden-token') return { denied: 'forbidden' };
        if (token === 'synthetic-unavailable-token') return { denied: 'unavailable' };
        return { denied: 'login' };
      } }).app;
    consoleApp = createApp({ ...settings, surface: 'console', identity: async () => member }).app;
  });
  afterAll(async () => { await database.close(); });

  const get = (path: string, headers: Record<string, string> = memberHeaders) => desktop.request(host + path, { headers });

  it('forwards the two GET paths under the same member identity and returns the same summary and pages', async () => {
    const summary = await get(`${base}?windowDays=8`);
    const consoleSummary = await consoleApp.request(`${host}/api/catalog/hongguo/themes?windowDays=8`);
    expect(summary.status).toBe(200);
    expect(consoleSummary.status).toBe(200);
    expect(await summary.json()).toEqual(await consoleSummary.json());
    const first = await get(`${base}/urban/works?page=1&limit=1`);
    const second = await get(`${base}/urban/works?page=2&limit=1`);
    const consoleFirst = await consoleApp.request(`${host}/api/catalog/hongguo/themes/urban/works?page=1&limit=1`);
    expect(first.status).toBe(200);
    expect(second.status).toBe(200);
    expect(await first.json()).toEqual(await consoleFirst.json());
    expect(await second.json()).toMatchObject({ total: 2, page: 2, limit: 1, items: [{ id: 'hongguo:02' }] });
    expect(await (await get(`${base}/unclassified/works?page=1&limit=50`)).json()).toMatchObject({ total: 1, items: [{ id: 'hongguo:03' }] });
    expect((await get(`${base}?windowDays=31`)).status).toBe(200);
  });

  it('keeps the existing account, member-list, browser and machine-listener restrictions', async () => {
    expect((await get(base, {})).status).toBe(401);
    expect((await get(base, { Cookie: 'synthetic-session=1' })).status).toBe(401);
    expect((await get(base, { 'X-Muse-Account-Token': 'synthetic-forbidden-token' })).status).toBe(403);
    expect((await get(base, { 'X-Muse-Account-Token': 'synthetic-unavailable-token' })).status).toBe(503);
    expect((await get(base, { ...memberHeaders, Origin: 'https://muse.test' })).status).toBe(403);
    expect((await get(base, { 'X-Muse-Data-Desktop-Member': 'guessed-ticket' })).status).toBe(401);
    expect((await get('/api/catalog/hongguo/themes', { 'X-Muse-Data-Desktop-Member': 'guessed-ticket' })).status).toBe(404);
    const off = createApp({ repository, mode: 'server', publicOrigin: 'https://muse.test', surface: 'machine', identity: async () => null }).app;
    expect((await off.request(host + base, { headers: memberHeaders })).status).toBe(404);
  });

  it('rejects non-GET methods and paths outside the two allowlisted reads', async () => {
    for (const path of [base, `${base}/urban/works`]) for (const method of ['POST', 'PUT', 'PATCH', 'DELETE', 'HEAD', 'OPTIONS']) {
      const response = await desktop.request(host + path, { method, headers: { ...memberHeaders, 'Content-Type': 'application/json' },
        ...(['POST', 'PUT', 'PATCH'].includes(method) ? { body: '{}' } : {}) });
      expect(response.status, `${method} ${path}`).toBe(404);
    }
    for (const path of [`${base}/urban/works/extra`, `${base}/urban/works-extra`, `${base}/urban/admin`,
      `${base}/UPPER/works`, `${base}/${'a'.repeat(121)}/works`, '/api/muse-client/data/catalog/fanqie/themes']) {
      expect((await get(path)).status, path).toBe(404);
    }
    expect((await get(`${base}/absent/works`)).status).toBe(404);
  });

  it('preserves strict query validation and bounds for both forwarded routes', async () => {
    for (const path of [`${base}?windowDays=0`, `${base}?windowDays=91`, `${base}?windowDays=1.5`, `${base}?origin=demo`,
      `${base}?board=other`, `${base}/urban/works?page=0`, `${base}/urban/works?page=100001`,
      `${base}/urban/works?limit=0`, `${base}/urban/works?limit=101`, `${base}/urban/works?origin=demo`]) {
      expect((await get(path)).status, path).toBe(400);
    }
  });

  it('performs no collection and changes no persisted data on these reads or rejected requests', async () => {
    const dump = async () => Promise.all([
      database.query('SELECT id,payload FROM works ORDER BY id'),
      database.query('SELECT work_id,board,origin,observed_at,payload FROM observations ORDER BY work_id,board,origin,observed_at'),
      database.query('SELECT work_id,first_seen_at FROM work_first_seen ORDER BY work_id'),
      database.query('SELECT platform,payload FROM collector_status ORDER BY platform'),
    ]);
    const before = await dump();
    await get(`${base}?windowDays=8`);
    await get(`${base}/urban/works?page=1&limit=1`);
    await get(`${base}/urban/works?limit=101`);
    const after = await dump();
    expect(after).toEqual(before);
    expect(collectionCalls).toBe(0);
  });
});
