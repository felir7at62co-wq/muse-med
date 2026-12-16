import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { PGlite } from '@electric-sql/pglite';
import { createApp } from '../src/server/app.ts';
import { DataRepository } from '../src/server/repository.ts';
import { projectHongguoCatalogThemes, type HongguoCatalogThemes, type HongguoCatalogThemeWorks } from '../src/server/hongguo-catalog-themes.ts';
import type { Platform, Work } from '../src/shared/types.ts';

const host = 'http://127.0.0.1:4317';
const board = '综合热播榜';
const bj = (local: string) => new Date(`${local.replace(' ', 'T')}:00.000+08:00`).toISOString();

function work(id: string, tags: string[], heat: number | null, at: string, onBoard = '', platform: Platform = 'hongguo'): Work {
  return { id: `${platform}:${id}`, sourceId: id, platform, kind: 'drama', title: '同名剧', author: null,
    description: '', coverUrl: null, sourceUrl: 'https://example.com/work', tags, category: '', episodeCount: null,
    wordCount: null, serialStatus: null, publishedAt: null, metrics: [{ key: 'heat', label: '热度', value: heat },
      { key: 'likes', label: '点赞', value: 9999 }], rank: onBoard ? 1 : null, rankChange: null, board: onBoard,
    origin: 'live', observedAt: bj(at), sourceUpdatedAt: null };
}

async function ingest(repository: DataRepository, rows: Work[]): Promise<void> {
  const first = rows[0]!;
  await repository.ingestBatch({ platform: first.platform, observedAt: first.observedAt, coverage: 'synthetic', works: rows });
}

describe('Hongguo catalog topics and separate board samples', () => {
  let database: PGlite, repository: DataRepository;
  beforeAll(async () => {
    database = new PGlite();
    repository = new DataRepository(database);
    await repository.initialize({ seedDemo: false });
    await ingest(repository, [work('03', ['都市'], 55, '2026-10-31 12:00'), work('04', ['都市'], null, '2026-10-31 12:00'),
      work('05', ['穿越'], 0, '2026-10-31 12:00'), work('06', [], null, '2026-10-31 12:00')]);
    await ingest(repository, [work('01', ['都市', '重生'], 999, '2026-11-01 09:00', board)]);
    await ingest(repository, [work('01', ['都市', '重生'], 100, '2026-11-01 21:00', board), work('02', ['都市'], null, '2026-11-01 21:00', board)]);
    await ingest(repository, [work('01', ['都市', '重生'], 140, '2026-11-04 21:00', board), work('02', ['都市'], 10, '2026-11-04 21:00', board)]);
    await ingest(repository, [work('01', ['都市', '重生'], 200, '2026-11-08 21:00', board), work('02', ['都市'], null, '2026-11-08 21:00', board)]);
    await ingest(repository, [work('01', ['都市', '重生'], 777, '2026-11-09 21:00', '其他榜')]);
    // A later empty-metric catalog listing preserves the earlier metric and its true observation time.
    const rediscovered = work('03', ['都市'], null, '2026-11-09 22:00');
    rediscovered.metrics = rediscovered.metrics.map(metric => ({ ...metric, value: null }));
    await ingest(repository, [rediscovered]);
    await ingest(repository, [work('foreign-same', ['都市'], 987654, '2026-11-08 21:00', board, 'douyin')]);
    const novel = work('07', ['都市'], 5000, '2026-11-10 21:00', board, 'fanqie');
    novel.kind = 'novel';
    await ingest(repository, [novel]);
    const demo = { ...work('demo-1', ['都市'], 9000, '2026-11-11 21:00', board), origin: 'demo' as const };
    await database.query('INSERT INTO works(id,payload) VALUES($1,$2::jsonb)', [demo.id, JSON.stringify(demo)]);
    await database.query('INSERT INTO observations(work_id,board,origin,observed_at,payload) VALUES($1,$2,$3,$4,$5::jsonb)',
      [demo.id, demo.board, demo.origin, demo.observedAt, JSON.stringify({ board: demo.board, origin: demo.origin,
        observedAt: demo.observedAt, rank: demo.rank, metrics: demo.metrics })]);
  }, 30_000);
  afterAll(async () => { await database.close(); });

  it('counts the whole catalog once by ID, preserves multi-topic counts, and keeps board coverage separate', async () => {
    const view = await repository.hongguoCatalogThemes(8);
    expect(view).toMatchObject({ platform: 'hongguo', population: 'collected', catalogCount: 6, catalogHeatSampleCount: 3,
      untagged: 1, board, boardUpdatedAt: bj('2026-11-08 21:00'), days: ['2026-11-01', '2026-11-04', '2026-11-08'] });
    expect(view.catalogHeatSources).toEqual([
      { board: null, sampleCount: 2, oldestObservedAt: bj('2026-10-31 12:00'), latestObservedAt: bj('2026-10-31 12:00') },
      { board: '其他榜', sampleCount: 1, oldestObservedAt: bj('2026-11-09 21:00'), latestObservedAt: bj('2026-11-09 21:00') },
    ]);
    const urban = view.themes.find(topic => topic.id === 'urban')!;
    expect(urban.catalogHeatSources.map(source => [source.board, source.sampleCount])).toEqual([[null, 1], ['其他榜', 1]]);
    expect(urban).toMatchObject({ catalogCount: 4, catalogHeatSampleCount: 2, onBoardCount: 2, heatSampleCount: 1,
      heat: 200, change: 1, since: '2026-11-01' });
    expect(urban.series).toEqual([
      { date: '2026-11-01', onBoardCount: 2, heatSampleCount: 1, heat: 100 },
      { date: '2026-11-04', onBoardCount: 2, heatSampleCount: 2, heat: 150 },
      { date: '2026-11-08', onBoardCount: 2, heatSampleCount: 1, heat: 200 },
    ]);
    expect(view.themes.find(topic => topic.id === 'rebirth')?.catalogCount).toBe(1);
    expect(view.themes.find(topic => topic.id === 'time-travel')).toMatchObject({ catalogCount: 1, onBoardCount: 0, heatSampleCount: 0, heat: null });
    expect(urban.series.some(day => day.date === '2026-11-02')).toBe(false);
  });

  it('does not substitute a different calendar baseline or compare changed heat-sample identities', async () => {
    const missing = (await repository.hongguoCatalogThemes(31)).themes.find(topic => topic.id === 'urban')!;
    expect([missing.change, missing.since]).toEqual([null, null]);
    const changed = (await repository.hongguoCatalogThemes(5)).themes.find(topic => topic.id === 'urban')!;
    expect([changed.change, changed.since]).toEqual([null, null]);
    const sameDay = (await repository.hongguoCatalogThemes(1)).themes.find(topic => topic.id === 'urban')!;
    expect(sameDay.change).toBeNull();
  });

  it('pages the same catalog as the summary and attributes each independent metric to its observation', async () => {
    const first = await repository.hongguoCatalogThemeWorks('urban', 1, 2);
    const second = await repository.hongguoCatalogThemeWorks('urban', 2, 2);
    expect(first).toMatchObject({ total: 4, page: 1, limit: 2, boardUpdatedAt: bj('2026-11-08 21:00') });
    expect(first!.items.map(row => row.id)).toEqual(['hongguo:01', 'hongguo:02']);
    expect(first!.items[0]).toMatchObject({ catalogHeat: 777, catalogHeatSourceBoard: '其他榜', inBoard: true, heat: 200,
      catalogHeatObservedAt: bj('2026-11-09 21:00'), heatObservedAt: bj('2026-11-08 21:00') });
    expect(first!.items[1]).toMatchObject({ inBoard: true, heat: null, heatObservedAt: null });
    expect(second!.items.map(row => row.id)).toEqual(['hongguo:03', 'hongguo:04']);
    expect(second!.items[0]).toMatchObject({ catalogHeat: 55, catalogHeatSourceBoard: null, catalogHeatObservedAt: bj('2026-10-31 12:00'), inBoard: false, heat: null });
    expect(second!.items[1]).toMatchObject({ inBoard: false, catalogHeat: null, heat: null });
    const existing = await repository.listWorks({ platform: 'hongguo', origin: 'live', tag: 'urban', page: 1, limit: 100 });
    expect(existing.total).toBe(first!.total);
    const unknown = await repository.hongguoCatalogThemeWorks('unclassified', 1, 50);
    const unclassified = await repository.listWorks({ platform: 'hongguo', origin: 'live', tag: 'unclassified', page: 1, limit: 100 });
    expect(unknown?.total).toBe((await repository.hongguoCatalogThemes(8)).untagged);
    expect(unknown?.total).toBe(unclassified.total);
    expect(unknown?.items.map(item => item.id)).toEqual(['hongguo:06']);
  });

  it('requires the existing identity on both routes and rejects invalid parameters', async () => {
    const { app } = createApp({ repository, identity: async request => request.headers.get('x-test-user')
      ? { id: 'member', name: 'member', role: 'member' } : null });
    const headers = { 'x-test-user': 'member' };
    for (const path of ['/api/catalog/hongguo/themes', '/api/catalog/hongguo/themes/urban/works']) {
      expect((await app.request(host + path)).status).toBe(401);
      expect((await app.request(host + path, { headers })).status).toBe(200);
    }
    const summary = await (await app.request(host + '/api/catalog/hongguo/themes?windowDays=8', { headers })).json() as HongguoCatalogThemes;
    const page = await (await app.request(host + '/api/catalog/hongguo/themes/urban/works?page=1&limit=2', { headers })).json() as HongguoCatalogThemeWorks;
    expect(page.total).toBe(summary.themes.find(topic => topic.id === 'urban')?.catalogCount);
    const novels = await (await app.request(host + '/api/works?platform=fanqie&kind=novel&origin=live&tag=urban&page=1&limit=50', { headers })).json() as { total: number; items: Work[] };
    expect(novels.total).toBe(1);
    expect(novels.items[0]?.id).toBe('fanqie:07');
    for (const path of ['/api/catalog/hongguo/themes?windowDays=0', '/api/catalog/hongguo/themes?origin=demo',
      '/api/catalog/hongguo/themes/urban/works?limit=101', '/api/catalog/hongguo/themes/urban/works?page=0']) {
      expect((await app.request(host + path, { headers })).status).toBe(400);
    }
    expect((await app.request(host + '/api/catalog/hongguo/themes/absent/works', { headers })).status).toBe(404);
    const unknown = await app.request(host + '/api/catalog/hongguo/themes/unclassified/works?page=1&limit=50', { headers });
    expect(unknown.status).toBe(200);
    expect((await unknown.json() as HongguoCatalogThemeWorks).total).toBe(summary.untagged);
    const machine = createApp({ repository, mode: 'server', publicOrigin: 'https://muse.test', surface: 'machine', identity: async () => ({ id: 'member', name: 'member', role: 'member' }) }).app;
    expect((await machine.request(host + '/api/catalog/hongguo/themes')).status).toBe(404);
    const socket = createApp({ repository, mode: 'server', publicOrigin: 'https://muse.test', surface: 'console',
      identity: async request => request.headers.get('x-test-user') ? { id: 'member', name: 'member', role: 'member' } : null }).app;
    expect((await socket.request(host + '/api/catalog/hongguo/themes')).status).toBe(401);
    expect((await socket.request(host + '/api/catalog/hongguo/themes', { headers })).status).toBe(200);
    expect((await socket.request(host + '/api/catalog/hongguo/themes/urban/works', { headers })).status).toBe(200);
  });

  it('does not return other platforms’ observations even when their batch timestamp matches', async () => {
    const catalog = await repository.liveWorks('hongguo');
    const spy = vi.spyOn(database, 'query');
    try {
      await projectHongguoCatalogThemes(database, catalog, 8, Date.now());
      let observations = 0;
      for (const result of spy.mock.results) {
        if (result.type !== 'return') continue;
        const response = await result.value;
        for (const row of response.rows) {
          if (!row || typeof row !== 'object' || !('work_id' in row)) continue;
          observations++;
          expect(typeof row.work_id === 'string' && row.work_id.startsWith('hongguo:')).toBe(true);
        }
      }
      expect(observations).toBeGreaterThan(0);
    } finally { spy.mockRestore(); }
  });

  it('invalidates the catalog summary when an existing catalog changes', async () => {
    expect((await repository.hongguoCatalogThemes(8)).catalogCount).toBe(6);
    await ingest(repository, [work('08', ['都市'], null, '2026-11-10 22:00')]);
    const updated = await repository.hongguoCatalogThemes(8);
    expect(updated.catalogCount).toBe(7);
    expect(updated.themes.find(topic => topic.id === 'urban')?.catalogCount).toBe(5);
  });
});

it('leaves membership unknown when the catalog has never had a board batch', async () => {
  const database = new PGlite();
  try {
    const repository = new DataRepository(database);
    await repository.initialize({ seedDemo: false });
    await ingest(repository, [work('09', ['都市'], 0, '2026-11-01 12:00')]);
    const summary = await repository.hongguoCatalogThemes(8);
    expect(summary).toMatchObject({ catalogCount: 1, catalogHeatSampleCount: 1, boardUpdatedAt: null, days: [] });
    expect(summary.themes[0]).toMatchObject({ onBoardCount: null, heatSampleCount: null, heat: null, series: [] });
    expect((await repository.hongguoCatalogThemeWorks('urban', 1, 50))?.items[0]).toMatchObject({ inBoard: null, rank: null, heat: null });
    expect(await repository.hongguoCatalogThemeWorks('unclassified', 1, 50)).toMatchObject({ total: 0, items: [] });
  } finally { await database.close(); }
});
