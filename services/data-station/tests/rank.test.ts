import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { mkdtemp, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PGlite } from '@electric-sql/pglite';
import { DataRepository } from '../src/server/repository.ts';
import { createApp } from '../src/server/app.ts';
import { DEFAULT_RANK_SETTINGS, dramaCategory, loadRankSettings, rankOptions, resolveRankSettings } from '../src/server/rank-settings.ts';
import { resolveConfig } from '../src/server/config.ts';
import type { RankOptions } from '../src/shared/rank.ts';
import type { BoardPeriodView, CatalogResponse, Platform, Work } from '../src/shared/types.ts';

/** Converts a Beijing wall-clock time to the stored UTC instant. */
const bj = (local: string) => new Date(`${local.replace(' ', 'T')}:00.000+08:00`).toISOString();

function work(platform: Platform, sourceId: string, board: string, rank: number | null, observedAt: string, extra: Partial<Work> = {}): Work {
  return {
    id: `${platform}:${sourceId}`, sourceId, platform, kind: platform === 'fanqie' ? 'novel' : 'drama', title: `作品${sourceId}`, author: null,
    description: '数据榜测试', coverUrl: null, sourceUrl: 'https://example.com/work', tags: [], category: '都市', episodeCount: null, wordCount: null,
    serialStatus: null, publishedAt: null, metrics: [{ key: platform === 'fanqie' ? 'currentReaders' : 'heat', label: '热度', value: 1000 - (rank ?? 500) }],
    rank, rankChange: null, board, origin: 'live', observedAt, sourceUpdatedAt: null, ...extra,
  };
}

describe('数据榜 settings', () => {
  it('validates overrides at load and names the failing fields', async () => {
    expect(resolveRankSettings()).toEqual(DEFAULT_RANK_SETTINGS);
    expect(resolveRankSettings({ maxRangeDays: 31 }).maxRangeDays).toBe(31);
    expect(() => resolveRankSettings({ maxRangeDays: 0 })).toThrow();
    expect(() => resolveRankSettings({ unknown: 1 })).toThrow();
    expect(() => resolveRankSettings([])).toThrow();
    expect(() => resolveRankSettings({ defaults: { platform: 'hongguo', list: '综合必看榜' } })).toThrow();
    expect(() => resolveRankSettings({ platforms: [{ id: 'douyin', label: '抖音', lists: ['all', '公开短剧作品监测'], defaultList: 'all' }], defaults: { platform: 'douyin', list: 'all' } })).toThrow();
    expect(() => resolveRankSettings({ platforms: [{ id: 'fanqie', label: '番茄', lists: ['all', 'douyin-gain'], defaultList: 'all' }], defaults: { platform: 'fanqie', list: 'all' } })).toThrow();
    expect(() => resolveRankSettings({ categories: DEFAULT_RANK_SETTINGS.categories.slice(0, 2) })).toThrow();
    // The settings reader refuses paths through links, and the system temporary folder can be one.
    const directory = await realpath(await mkdtemp(join(tmpdir(), 'rank-settings-')));
    try {
      const file = join(directory, 'rank.json');
      await writeFile(file, JSON.stringify({ maxRangeDays: 31 }));
      expect((await loadRankSettings(file)).maxRangeDays).toBe(31);
      expect(await loadRankSettings()).toEqual(DEFAULT_RANK_SETTINGS);
      await writeFile(file, JSON.stringify({ maxRangeDays: 1000 }));
      await expect(loadRankSettings(file)).rejects.toThrow(/maxRangeDays/);
      await writeFile(file, '{');
      await expect(loadRankSettings(file)).rejects.toThrow(/JSON/);
      await symlink(file, join(directory, 'link.json'));
      await expect(loadRankSettings(join(directory, 'link.json'))).rejects.toThrow(/symbolic/);
      await expect(loadRankSettings('rank.json')).rejects.toThrow(/absolute/);
    } finally { await rm(directory, { recursive: true, force: true }); }
    expect(() => resolveConfig({ MUSE_DATA_RANK_FILE: 'rank.json' })).toThrow(/absolute/);
    expect(resolveConfig({ MUSE_DATA_RANK_FILE: '/etc/muse/rank.json' }).rankFile).toBe('/etc/muse/rank.json');
    expect(resolveConfig({}).rankFile).toBeUndefined();
  });

  it('reads a Hongguo drama’s 大类 from its format tag, its format hot board, or the category page it was found on', () => {
    const base = { platform: 'hongguo' as const, tags: [] as string[], board: '' };
    expect(dramaCategory({ ...base, tags: ['逆袭', '漫剧'] })).toBe('manju');
    expect(dramaCategory({ ...base, tags: ['AI剧'] })).toBe('ai');
    expect(dramaCategory({ ...base, tags: ['真人剧'], board: '漫剧热播榜' })).toBe('real');
    expect(dramaCategory({ ...base, board: 'AI 热播榜' })).toBe('ai');
    expect(dramaCategory({ ...base, metadataNote: '官方分类来源：https://www.hongguoduanju.com/category/comic-drama/xuanhuan?page=2；漫剧 / 玄幻；不是榜单观察。' })).toBe('manju');
    expect(dramaCategory({ ...base, metadataNote: '官方分类来源：https://www.hongguoduanju.com/category/real-drama；真人剧 / 真人剧' })).toBe('real');
    expect(dramaCategory({ ...base, board: '综合热播榜', tags: ['都市'] })).toBeNull();
    expect(dramaCategory({ platform: 'fanqie', tags: ['漫剧'], board: '漫剧热播榜' })).toBeNull();
  });

  it('lists named boards once collected, the other collected boards for `*`, and each format hot board’s 大类', () => {
    const options = rankOptions(DEFAULT_RANK_SETTINGS, {
      hongguo: ['综合热播榜', '真人热播榜', '漫剧热播榜', '综合新剧榜', '综合必看榜', '综合收藏榜'],
      lvpaopao: ['绿泡泡 · 口碑榜', '绿泡泡 · 热播榜'], fanqie: ['男频 · 阅读榜 · 都市脑洞'],
    });
    expect(options.platforms.map(platform => [platform.id, platform.label, platform.categories])).toEqual([
      ['hongguo', '红果', true], ['douyin', '抖音', true], ['lvpaopao', '绿泡泡', false], ['fanqie', '番茄', false], ['qimao', '七猫', false]]);
    expect(options.platforms[0]!.lists.map(list => [list.id, list.label, list.kind, list.category])).toEqual([
      ['all', '全部收录', 'collected', null], ['漫剧热播榜', '漫剧热播', 'board', 'manju'], ['真人热播榜', '真人热播', 'board', 'real'],
      ['综合新剧榜', '综合新剧', 'board', null], ['综合收藏榜', '综合收藏', 'board', null]]);
    expect(options.platforms[1]!.lists.map(list => [list.id, list.label, list.kind])).toEqual([['all', '全部收录', 'douyin-collected'], ['douyin-gain', '抖音日增榜', 'douyin-gain']]);
    expect(options.platforms[2]!.lists.map(list => list.label)).toEqual(['全部收录', '口碑榜', '热播榜']);
    expect(options.platforms[4]!.lists.map(list => list.id)).toEqual(['all']);
    expect(options).toMatchObject({ defaults: { platform: 'hongguo', list: 'all' }, maxRangeDays: 92,
      categories: [{ id: 'manju', label: '漫剧', hint: '3D 漫剧' }, { id: 'ai', label: 'AI 剧', hint: 'AI 真人短剧' }, { id: 'real', label: '真人剧', hint: null }] });
  });
});

describe('数据榜 boards and collections over HTTP', () => {
  let database: PGlite;
  let repository: DataRepository;
  let get: (path: string, query?: Record<string, string>) => Promise<Response>;
  const real = (id: string) => ({ tags: ['都市', '真人剧'], title: `真人${id}` });
  const comic = (id: string) => ({ tags: ['玄幻', '漫剧'], title: `漫剧${id}` });
  beforeAll(async () => {
    database = new PGlite();
    repository = new DataRepository(database);
    await repository.initialize({ seedDemo: false });
    const ingest = (observedAt: string, board: string, rows: Array<[string, number, Partial<Work>]>, platform: Platform = 'hongguo') =>
      repository.ingestBatch({ platform, observedAt, coverage: '数据榜测试', works: rows.map(([id, rank, extra]) => work(platform, id, board, rank, observedAt, extra)) });
    await ingest(bj('2026-11-01 10:00'), '综合新剧榜', [['1', 1, real('1')], ['2', 2, comic('2')], ['3', 3, real('3')]]);
    await ingest(bj('2026-11-02 10:00'), '综合新剧榜', [['2', 1, comic('2')], ['1', 2, real('1')], ['3', 3, real('3')]]);
    await ingest(bj('2026-11-03 10:00'), '综合新剧榜', [['3', 1, real('3')], ['4', 2, comic('4')], ['1', 3, real('1')]]);
    await ingest(bj('2026-11-03 10:00'), '漫剧热播榜', [['2', 1, { title: '漫剧2' }]]);
    await ingest(bj('2026-11-02 12:00'), '番茄阅读榜', [['9', 1, {}]], 'fanqie');
    const app = createApp({ repository, rank: resolveRankSettings({ maxRangeDays: 31 }) }).app;
    get = async (path, query = {}) => app.request(`http://127.0.0.1:4317${path}?${new URLSearchParams(query)}`);
  }, 30_000);
  afterAll(async () => { await database.close(); });

  const rows = async (query: Record<string, string>) => {
    const response = await get('/api/boards/period', { platform: 'hongguo', board: '综合新剧榜', ...query });
    expect(response.status).toBe(200);
    const view = await response.json() as BoardPeriodView;
    return { view, items: view.items.map(item => [item.work.sourceId, item.position, item.daysOnBoard]) };
  };

  it('serves the options from the settings and the collected boards', async () => {
    const options = await (await get('/api/rank/options')).json() as RankOptions;
    expect(options.maxRangeDays).toBe(31);
    expect(options.platforms[0]!.lists.map(list => list.id)).toEqual(['all', '漫剧热播榜', '综合新剧榜']);
    expect(options.platforms.find(platform => platform.id === 'fanqie')!.lists.map(list => list.id)).toEqual(['all', '番茄阅读榜']);
  });

  it('aggregates an inclusive range, shows a one-day range as that day, and filters by 大类', async () => {
    const range = await rows({ from: '2026-11-01', to: '2026-11-03' });
    expect(range.view).toMatchObject({ period: 'range', date: '2026-11-03', start: '2026-11-01', end: '2026-11-03', daysInPeriod: 3, previous: null, category: null });
    expect(range.view.days.map(day => day.date)).toEqual(['2026-11-01', '2026-11-02', '2026-11-03']);
    expect(range.items).toEqual([['1', 1, 3], ['3', 2, 3], ['2', 3, 2], ['4', 4, 1]]);
    // Positions of a filtered range count only the kept rows.
    expect((await rows({ from: '2026-11-01', to: '2026-11-03', category: 'manju' })).items).toEqual([['2', 1, 2], ['4', 2, 1]]);
    const day = await rows({ from: '2026-11-03', to: '2026-11-03', category: 'real' });
    expect(day.view).toMatchObject({ period: 'day', date: '2026-11-03', category: 'real', previous: { date: '2026-11-02' } });
    // A day keeps the official ranks, gaps included, and its rank changes.
    expect(day.view.items.map(item => [item.work.sourceId, item.position, item.work.rankChange])).toEqual([['3', 1, 2], ['1', 3, -1]]);
    expect((await rows({ period: 'week', date: '2026-11-03' })).view).toMatchObject({ period: 'week', category: null });
    expect((await rows({})).view).toMatchObject({ period: 'day', date: '2026-11-03' });
  });

  it('rejects a half range, a reversed or too long range, a range with a period, and a 大类 where none applies', async () => {
    const invalid: Record<string, string>[] = [{ from: '2026-11-01' }, { to: '2026-11-03' }, { from: '2026-11-03', to: '2026-11-01' }, { from: '2026-10-01', to: '2026-11-03' },
      { from: '2026-11-01', to: '2026-11-03', date: '2026-11-02' }, { from: '2026-11-01', to: '2026-11-03', period: 'week' }, { category: 'comic' }];
    for (const query of invalid) {
      expect((await get('/api/boards/period', { platform: 'hongguo', board: '综合新剧榜', ...query })).status).toBe(400);
    }
    expect((await get('/api/boards/period', { platform: 'fanqie', board: '番茄阅读榜', category: 'real' })).status).toBe(400);
    expect((await get('/api/boards/period', { platform: 'fanqie', board: '番茄阅读榜', from: '2026-11-01', to: '2026-11-31' })).status).toBe(400);
  });

  it('lists 全部收录 by 大类, first-collection date and heat, with each work’s first collection', async () => {
    const list = async (query: Record<string, string>) => {
      const response = await get('/api/works', { platform: 'hongguo', ...query });
      expect(response.status).toBe(200);
      return (await response.json() as CatalogResponse).items.map(item => [item.sourceId, item.firstCollectedAt]);
    };
    // Heat comes from each current record; equal heat falls back to the id.
    expect(await list({ sort: 'heat' })).toEqual([['2', bj('2026-11-01 10:00')], ['3', bj('2026-11-01 10:00')], ['4', bj('2026-11-03 10:00')], ['1', bj('2026-11-01 10:00')]]);
    expect(await list({ from: '2026-11-02', sort: 'heat' })).toEqual([['4', bj('2026-11-03 10:00')]]);
    expect(await list({ to: '2026-11-02', category: 'manju', sort: 'heat' })).toEqual([['2', bj('2026-11-01 10:00')]]);
    expect(await list({ from: '2026-11-03', to: '2026-11-03', category: 'real' })).toEqual([]);
    const invalid: Record<string, string>[] = [{ category: 'real', platform: 'fanqie' }, { from: '2026-11-03', to: '2026-11-01' }, { category: '都市' }, { from: '2026-11-31' }];
    for (const query of invalid) {
      expect((await get('/api/works', { platform: 'hongguo', ...query })).status).toBe(400);
    }
    expect((await get('/api/works', { sort: 'heat' })).status).toBe(400);
  });

  it('keeps the first collection through later batches and fills it for works stored without one', async () => {
    await repository.ingestBatch({ platform: 'hongguo', observedAt: bj('2026-11-04 10:00'), coverage: '数据榜测试',
      works: [work('hongguo', '1', '综合新剧榜', 1, bj('2026-11-04 10:00'), real('1'))] });
    expect((await repository.getWork('hongguo:1'))?.work.firstCollectedAt).toBe(bj('2026-11-01 10:00'));
    await database.query("DELETE FROM work_first_seen WHERE work_id='hongguo:3'");
    const reopened = new DataRepository(database);
    await reopened.initialize({ seedDemo: false });
    expect((await reopened.worksByIds(['hongguo:3', 'hongguo:404'])).get('hongguo:3')?.firstCollectedAt).toBe(bj('2026-11-01 10:00'));
    expect((await reopened.worksByIds(['hongguo:404'])).size).toBe(0);
  });
});
