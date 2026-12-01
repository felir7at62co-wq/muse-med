import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { PGlite } from '@electric-sql/pglite';
import { DataRepository } from '../src/server/repository.ts';
import { createApp } from '../src/server/app.ts';
import { classifyTopics } from '../src/server/taxonomy.ts';
import { heatMetricOf } from '../src/shared/themes.ts';
import type { Platform, Work } from '../src/shared/types.ts';
import type { ThemeBoard } from '../src/shared/themes.ts';

const board = '热播榜';
const host = 'http://127.0.0.1:4317';
const bj = (local: string) => new Date(`${local.replace(' ', 'T')}:00.000+08:00`).toISOString();

function work(platform: Platform, sourceId: string, title: string, tags: string[], rank: number | null, heat: number | null, observedAt: string): Work {
  return {
    id: `${platform}:${sourceId}`, sourceId, platform, kind: 'drama', title, author: null, description: `${title}的简介`,
    coverUrl: null, sourceUrl: 'https://example.com/work', tags, category: '都市', episodeCount: 80, wordCount: null,
    serialStatus: null, publishedAt: null, metrics: [{ key: 'heat', label: '热度', value: heat }],
    rank, rankChange: null, board, origin: 'live', observedAt, sourceUpdatedAt: null,
  };
}

/** One ingestion of a board at a Beijing wall-clock time. */
async function ingest(repository: DataRepository, observedAt: string, rows: Array<[string, string, string[], number | null, number | null]>): Promise<void> {
  await repository.ingestBatch({ platform: 'hongguo', observedAt: bj(observedAt), coverage: '题材测试',
    works: rows.map(([id, title, tags, rank, heat]) => work('hongguo', id, title, tags, rank, heat, bj(observedAt))) });
}

const theme = (view: ThemeBoard | null, id: string) => view?.themes.find(item => item.id === id);

describe('题材: each topic\'s heat summed over the works carrying it', () => {
  let database: PGlite, repository: DataRepository;
  beforeAll(async () => {
    database = new PGlite();
    repository = new DataRepository(database);
    await repository.initialize({ seedDemo: false });
    await ingest(repository, '2026-11-01 09:00', [['01', '重生八零小娇娘', ['都市'], 1, 100], ['02', '穿越小厨娘', [], 2, 60], ['03', '没有题材的剧', [], 3, null]]);
    // A second collection the same day: only the last one counts.
    await ingest(repository, '2026-11-01 21:00', [['01', '重生八零小娇娘', ['都市'], 1, 100], ['02', '穿越小厨娘', [], 2, 60], ['03', '没有题材的剧', [], 3, null]]);
    await ingest(repository, '2026-11-02 21:00', [['01', '重生八零小娇娘', ['都市'], 2, 120], ['02', '穿越小厨娘', [], 1, 90], ['04', '重生之豪门千金', [], 3, 30], ['05', '没有题材的剧', [], 4, null]]);
  }, 30_000);
  afterAll(async () => { await database.close(); });

  it('adds heat per topic, counts the works carrying it, and compares with the topic\'s first day with heat', async () => {
    const view = await repository.themes({ platform: 'hongguo', board, origin: 'live', windowDays: 30 });
    expect(view?.metric).toEqual({ key: 'heat', label: '热度' });
    expect(view?.days).toEqual(['2026-11-01', '2026-11-02']);
    expect(view?.works).toBe(4);
    const rebirth = theme(view, 'rebirth');
    expect(rebirth?.label).toBe('重生');
    expect(rebirth?.series).toEqual([{ date: '2026-11-01', count: 1, heat: 100 }, { date: '2026-11-02', count: 2, heat: 150 }]);
    expect(rebirth?.count).toBe(2);
    expect(rebirth?.heat).toBe(150);
    expect(rebirth?.change).toBeCloseTo(0.5);
    expect(rebirth?.since).toBe('2026-11-01');
    expect(rebirth?.works.map(item => [item.id, item.rank])).toEqual([['hongguo:01', 2], ['hongguo:04', 3]]);
    const travel = theme(view, 'time-travel');
    expect(travel?.series).toEqual([{ date: '2026-11-01', count: 1, heat: 60 }, { date: '2026-11-02', count: 1, heat: 90 }]);
    expect(travel?.change).toBeCloseTo(0.5);
    expect(travel?.works).toEqual([{ id: 'hongguo:02', title: '穿越小厨娘', rank: 1 }]);
    expect(view?.untagged).toBe(1),'a work without topics is counted apart, never as one shared topic';
    expect(view?.themes.map(item => item.heat ?? -1)).toEqual([...view!.themes.map(item => item.heat ?? -1)].sort((a, b) => b - a));
  });

  it('gives a topic that only appears on the latest day no change, and one whose heat is unknown no heat', async () => {
    const view = await repository.themes({ platform: 'hongguo', board, origin: 'live', windowDays: 30 });
    // 豪门 is a plot rule shared by the third work only.
    const onlyLate = view?.themes.filter(item => item.series.length === 1) ?? [];
    expect(onlyLate.length).toBeGreaterThan(0);
    for (const item of onlyLate) { expect(item.change).toBeNull(); expect(item.since).toBeNull(); expect(item.series[0]!.date).toBe('2026-11-02'); }
    const untaggedWork = classifyTopics(work('hongguo', '99', '没有题材的剧', [], 1, null, bj('2026-11-02 21:00')));
    expect(untaggedWork).toEqual([]);
  });

  it('keeps the window to its calendar days, uses the latest collected day as its end, and drops other origins', async () => {
    const short = await repository.themes({ platform: 'hongguo', board, origin: 'live', windowDays: 1 });
    expect(short?.days).toEqual(['2026-11-02']);
    expect(short?.themes.every(item => item.series.length === 1 && item.series[0]!.date === '2026-11-02')).toBe(true);
    expect(await repository.themes({ platform: 'hongguo', board, origin: 'demo', windowDays: 30 })).toBeNull();
    expect(await repository.themes({ platform: 'fanqie', board, origin: 'live', windowDays: 30 })).toBeNull();
    expect(await repository.themes({ platform: 'hongguo', board: '新剧榜', origin: 'live', windowDays: 30 })).toBeNull();
  });

  it('answers /api/boards/themes with the platform\'s default board, and refuses bad windows', async () => {
    const { app } = createApp({ repository });
    const answer = await app.request(`${host}/api/boards/themes?platform=hongguo&windowDays=30`);
    expect(answer.status).toBe(200);
    const body = await answer.json() as ThemeBoard;
    expect(body.board).toBe(board);
    expect(body.themes.some(item => item.id === 'rebirth')).toBe(true);
    expect((await app.request(`${host}/api/boards/themes?platform=qimao`)).status).toBe(404);
    expect((await app.request(`${host}/api/boards/themes?platform=hongguo&windowDays=0`)).status).toBe(400);
    expect((await app.request(`${host}/api/boards/themes?platform=nope`)).status).toBe(400);
  });

  it('picks the metric a platform actually collects', () => {
    expect(heatMetricOf('hongguo', [{ key: 'collection', label: '收藏' }, { key: 'heat', label: '热度' }])).toEqual({ key: 'heat', label: '热度' });
    expect(heatMetricOf('fanqie', [{ key: 'currentReaders', label: '在读人数' }])).toEqual({ key: 'currentReaders', label: '在读人数' });
    expect(heatMetricOf('fanqie', [{ key: 'heat', label: '热度' }, { key: 'currentReaders', label: '在读人数' }])).toEqual({ key: 'currentReaders', label: '在读人数' });
    expect(heatMetricOf('douyin', [])).toBeNull();
  });
});
