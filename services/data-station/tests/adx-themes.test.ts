import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createHash } from 'node:crypto';
import { PGlite } from '@electric-sql/pglite';
import { createApp } from '../src/server/app.ts';
import { DataRepository } from '../src/server/repository.ts';
import { ADX_BOARD_URL, adxRunSchema, type AdxSnapshot } from '../src/server/adx/contract.ts';
import { AdxStore } from '../src/server/adx/store.ts';
import { AdxCredentials } from '../src/server/adx/credentials.ts';
import { adxTopics } from '../src/server/adx/themes.ts';
import { resolveHitRules } from '../src/server/hits/rules.ts';
import type { HitRouteOptions } from '../src/server/hits/routes.ts';
import type { HitStore } from '../src/server/hits/store.ts';
import type { UserIdentity } from '../src/shared/types.ts';

type Entry = AdxSnapshot['entries'][number];
const origin = 'http://127.0.0.1:4317';
const member: UserIdentity = { id: 'synthetic-member', name: '合成成员', role: 'member' };
const rules = resolveHitRules({ sink: { directions: { 业主方向: ['婆媳'] } } });
const selector = { ruleSet: rules } as HitRouteOptions['selector'];
const hits = { store: {} as HitStore, selector };
const largeId = '9007199254740995';

function entry(rank: number, sourceId: string, title: string, tags: string[] | null, consumeNum: string | null): Entry {
  return { rank, sourceId, title, tags, sourceMetrics: { consumeNum, totalConsumeNum: '888万' }, materialCount: null };
}
function run(id: number, date: string, hour: string, entries: Entry[]) {
  return adxRunSchema.parse({ schema: 1, runId: `00000000-0000-4000-8000-${String(id).padStart(12, '0')}`,
    finishedAt: `${date}T${hour}:00:01+08:00`, status: 'complete', reason: null,
    snapshot: { schema: 1, source: 'ADX', board: '短剧热力榜', sourceUrl: ADX_BOARD_URL, boardDate: date,
      observedAt: `${date}T${hour}:00:00+08:00`, coverage: { total: entries.length, pagesRead: 1, partial: false }, entries } });
}
const day13 = [entry(1, largeId, '甲', ['家庭', '婆媳'], '1.2万'), entry(2, '12', '乙', ['校园', '未知原标签'], '2'),
  entry(3, '13', '重生系统但无标签', null, null), entry(4, largeId, '重复条目', ['系统'], '9999万'), entry(5, '14', '丁', ['家庭'], '0.5w')];
const day14Earlier = [entry(1, largeId, '旧采集', ['家庭'], '999'), entry(2, '14', '丁', ['家庭'], '999'),
  entry(3, '12', '乙', ['校园'], null), entry(4, '13', '丙', null, null), entry(5, '15', '戊', ['系统'], null)];
const day14Later = [entry(1, '14', '丁', ['家庭'], '0.2'), entry(2, largeId, '甲更新', ['家庭', '婆媳'], '0.1'),
  entry(3, '12', '乙', ['未知原标签'], '1x'), entry(4, '13', '重生系统但无标签', null, null), entry(5, '15', '戊', ['系统'], null)];
const day12Units = [entry(1, largeId, '甲', ['家庭', '婆媳'], '14.9w'), entry(2, '12', '乙', ['家庭', '未知原标签'], '3W'),
  entry(3, '13', '重生系统但无标签', null, null), entry(4, largeId, '重复条目', ['系统'], '99w'), entry(5, '14', '丁', ['家庭'], '2.1w')];
const day15Suspect = [entry(1, '16', '疑似不全', ['家庭'], '9999'), entry(2, '17', '疑似不全乙', ['家庭'], '9999')];
const query = '?windowDays=7&endDate=2026-12-15';

describe('ADX topic reads from stored snapshots', () => {
  let database: PGlite, repository: DataRepository, store: AdxStore, app: ReturnType<typeof createApp>['app'];
  let desktop: ReturnType<typeof createApp>['app'];
  const get = (path: string, headers: Record<string, string> = { 'test-user': 'member' }) => app.request(origin + path, { headers });
  beforeAll(async () => {
    database = new PGlite();
    repository = new DataRepository(database);
    await repository.initialize({ seedDemo: false });
    store = new AdxStore(database, true);
    await store.initialize();
    const credentials = new AdxCredentials(database, Buffer.alloc(32, 42), true);
    await credentials.initialize();
    expect((await store.ingest(run(8, '2026-12-12', '10', day12Units))).stored).toBe('complete');
    expect((await store.ingest(run(1, '2026-12-13', '10', day13))).stored).toBe('complete');
    expect((await store.ingest(run(2, '2026-12-14', '10', day14Earlier))).stored).toBe('complete');
    expect((await store.ingest(run(3, '2026-12-14', '12', day14Later))).stored).toBe('complete');
    expect((await store.ingest(run(4, '2026-12-15', '12', day15Suspect))).stored).toBe('suspect');
    expect((await store.ingest(run(5, '2026-12-14', '15', day15Suspect))).stored).toBe('suspect');
    expect((await store.ingest(run(6, '2026-12-03', '10', day14Earlier))).stored).toBe('complete');
    expect((await store.ingest(run(7, '2026-12-03', '10', day14Later))).stored).toBe('complete');
    app = createApp({ repository, hits, adx: { store, credentials }, identity: async request => request.headers.get('test-user') === 'member' ? member : null }).app;
    desktop = createApp({ repository, hits, adx: { store, credentials }, mode: 'server', publicOrigin: 'https://muse.test', surface: 'machine',
      identity: async () => null, accountIdentity: async request => request.headers.get('X-Muse-Account-Token') === 'synthetic-member-token' ? member : null }).app;
  });
  afterAll(async () => { await database.close(); });

  it('chooses the latest trusted run per day and reports coverage without filling gaps with zeros', async () => {
    const response = await get(`/api/adx/themes${query}`);
    expect(response.status).toBe(200);
    const body = await response.json();
    expect(body).toMatchObject({ source: 'ADX', board: '短剧热力榜', windowDays: 7, startDate: '2026-12-09', endDate: '2026-12-15',
      latestBoardDate: '2026-12-14', latestObservedAt: '2026-12-14T12:00:00+08:00', directionsAvailable: true,
      coverage: { expectedDays: 7, completeDays: 3, suspectDays: 1, missingDays: 3 } });
    expect(body.coverage.days[4]).toMatchObject({ date: '2026-12-13', status: 'complete', total: 5, uniqueWorks: 4,
      taggedWorks: 3, untaggedWorks: 1, unclassifiedTaggedWorks: 0 });
    expect(body.coverage.days[5]).toMatchObject({ date: '2026-12-14', status: 'complete', hasSuspect: true, observedAt: '2026-12-14T12:00:00+08:00',
      total: 5, uniqueWorks: 5, untaggedWorks: 1, unclassifiedTaggedWorks: 1 });
    expect(body.coverage.days[6]).toMatchObject({ date: '2026-12-15', status: 'suspect', hasSuspect: true, total: null, uniqueWorks: null });
    const family = body.themes.find((topic: { id: string }) => topic.id === 'family');
    expect(family).toMatchObject({ kind: 'dictionary', distinctWorks: 3, consecutiveWorks: 2,
      directionHits: [{ direction: '业主方向', evidenceTag: '婆媳', distinctWorks: 1 }] });
    expect(family.series[3]).toMatchObject({ date: '2026-12-12', matchedWorks: 3, heat: { metric: 'consumeNum', validSamples: 3, value: null,
      unitTotals: expect.arrayContaining([{ unit: 'w', validSamples: 2, value: '17' }, { unit: 'W', validSamples: 1, value: '3' }]),
      missingSamples: 0, unsupportedSamples: 0 } });
    expect(family.series[4]).toMatchObject({ date: '2026-12-13', matchedWorks: 2, heat: { metric: 'consumeNum', validSamples: 2, value: null,
      unitTotals: expect.arrayContaining([{ unit: '万', validSamples: 1, value: '1.2' }, { unit: 'w', validSamples: 1, value: '0.5' }]) },
      leader: { sourceId: largeId, rank: 1 } });
    expect(family.series[5]).toMatchObject({ date: '2026-12-14', matchedWorks: 2, heat: { validSamples: 2, value: '0.3' }, leader: { sourceId: '14', rank: 1 } });
    expect(family.series[6]).toMatchObject({ date: '2026-12-15', matchedWorks: null, heat: { validSamples: null, value: null }, leader: null });
    const system = body.themes.find((topic: { id: string }) => topic.id === 'system');
    expect(system.distinctWorks).toBe(1); // The title and discarded duplicate do not supply labels.
  });

  it('uses run ID to break a same-day observation-time tie', async () => {
    const body = await (await get('/api/adx/themes/family/works?windowDays=7&endDate=2026-12-03')).json();
    expect(body.items.find((work: { sourceId: string }) => work.sourceId === largeId)).toMatchObject({
      title: '甲更新', sourceMetrics: { consumeNum: '0.1' }, lastBoardDate: '2026-12-03' });
  });

  it('preserves unmatched source labels, unknown metric text and distinct works across days', async () => {
    const summary = await (await get(`/api/adx/themes${query}`)).json();
    const rawId = `adx-tag-${createHash('sha256').update('未知原标签').digest('hex')}`;
    const raw = summary.themes.find((topic: { id: string }) => topic.id === rawId);
    expect(raw).toMatchObject({ label: '未知原标签', kind: 'source-tag', distinctWorks: 1 });
    expect(raw.series[5]).toMatchObject({ matchedWorks: 1, heat: { validSamples: 0, value: null, unitTotals: [], missingSamples: 0, unsupportedSamples: 1 } });
    const works = await (await get(`/api/adx/themes/family/works${query}&limit=1`)).json();
    expect(works).toMatchObject({ topic: { id: 'family', kind: 'dictionary' }, total: 3, page: 1, limit: 1,
      items: [{ sourceId: '14', title: '丁', rank: 1, lastBoardDate: '2026-12-14', evidence: '家庭', directionHits: null }] });
    const second = await (await get(`/api/adx/themes/family/works${query}&page=2&limit=1`)).json();
    expect(second.items[0]).toMatchObject({ sourceId: largeId, title: '甲更新', tags: ['家庭', '婆媳'],
      sourceMetrics: { consumeNum: '0.1', totalConsumeNum: '888万' }, directionHits: [{ direction: '业主方向', evidenceTag: '婆媳' }],
      appearances: [{ date: '2026-12-12', rank: 1 }, { date: '2026-12-13', rank: 1 }, { date: '2026-12-14', rank: 2 }] });
    const rawWork = await (await get(`/api/adx/themes/${rawId}/works${query}`)).json();
    expect(rawWork.items[0].sourceMetrics.consumeNum).toBe('1x');
    expect((await get(`/api/adx/themes/absent/works${query}`)).status).toBe(404);
  });

  it('filters only on direction evidence from configured rules and does not infer from titles', async () => {
    const all = await (await get(`/api/adx/themes${query}`)).json();
    const filtered = await (await get(`/api/adx/themes${query}&direction=hit`)).json();
    expect(filtered.total).toBeLessThan(all.total);
    expect(filtered.themes.some((row: { id: string }) => row.id === 'family')).toBe(true);
    expect(filtered.themes.every((row: { directionHits: unknown }) => row.directionHits !== null)).toBe(true);
    expect(all.themes.some((row: { id: string }) => row.id === 'rebirth')).toBe(false);
    const unavailable = createApp({ repository, adx: { store, credentials: new AdxCredentials(database, Buffer.alloc(32, 42), true) }, identity: async () => member }).app;
    expect((await unavailable.request(`${origin}/api/adx/themes${query}&direction=hit`)).status).toBe(503);
    expect(await (await unavailable.request(`${origin}/api/adx/themes${query}`)).json()).toMatchObject({ directionsAvailable: false });
  });

  it('uses existing web and desktop member authentication and only forwards the two GET routes', async () => {
    expect((await get(`/api/adx/themes${query}`, {})).status).toBe(401);
    const desktopPath = `/api/muse-client/data/adx/themes${query}`;
    expect((await desktop.request(origin + desktopPath)).status).toBe(401);
    const ok = await desktop.request(origin + desktopPath, { headers: { 'X-Muse-Account-Token': 'synthetic-member-token' } });
    expect(ok.status).toBe(200);
    expect(await ok.json()).toMatchObject({ source: 'ADX', total: expect.any(Number) });
    const detail = await desktop.request(`${origin}/api/muse-client/data/adx/themes/family/works${query}`,
      { headers: { 'X-Muse-Account-Token': 'synthetic-member-token' } });
    expect(detail.status).toBe(200);
    expect((await desktop.request(`${origin}/api/muse-client/data/adx/themes/family/works/extra${query}`,
      { headers: { 'X-Muse-Account-Token': 'synthetic-member-token' } })).status).toBe(404);
    expect((await desktop.request(origin + desktopPath, { method: 'POST', headers: { 'X-Muse-Account-Token': 'synthetic-member-token', 'content-type': 'application/json' }, body: '{}' })).status).toBe(404);
  });

  it('bounds query sizes, validates dates and performs no writes on reads', async () => {
    const before = await database.query('SELECT run_id,status,digest FROM adx_runs ORDER BY run_id');
    for (const path of ['/api/adx/themes?windowDays=8', '/api/adx/themes?endDate=2026-02-30', '/api/adx/themes?limit=51',
      '/api/adx/themes?page=0', '/api/adx/themes?origin=other', '/api/adx/themes/family/works?direction=hit']) {
      expect((await get(path)).status, path).toBe(400);
    }
    const month = await (await get('/api/adx/themes?windowDays=30&endDate=2026-12-15&page=1&limit=1')).json();
    expect(month).toMatchObject({ windowDays: 30, startDate: '2026-11-16', page: 1, limit: 1, themes: [expect.any(Object)] });
    const tooMany = { ...rules.sink, directions: Object.fromEntries(Array.from({ length: 201 }, (_, i) => [`方向${i}`, ['家庭']])) };
    await expect(adxTopics(store, { windowDays: 7, endDate: '2026-12-15', page: 1, limit: 20 }, tooMany, Date.now())).rejects.toThrow('窗口过大');
    expect(await database.query('SELECT run_id,status,digest FROM adx_runs ORDER BY run_id')).toEqual(before);
  });
});
