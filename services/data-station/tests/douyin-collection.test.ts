import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { PGlite } from '@electric-sql/pglite';
import { DataRepository } from '../src/server/repository.ts';
import { createApp } from '../src/server/app.ts';
import { DouyinCollection } from '../src/server/douyin-collection.ts';
import { DouyinSearchCache, DouyinSearchService } from '../src/server/douyin-search.ts';
import { DouyinTopicDaily } from '../src/server/hits/topic-daily.ts';
import type { DouyinPost } from '../src/shared/douyin-search.ts';
import type { DouyinTopicCheck } from '../src/shared/hits.ts';
import type { DouyinCollectionPage, DouyinDrama, DouyinGainBoard } from '../src/shared/rank.ts';
import type { Work } from '../src/shared/types.ts';

// 2026-12-05 12:00 Beijing.
const NOW = Date.parse('2026-12-05T04:00:00.000Z');
/** Converts a Beijing wall-clock time to the stored UTC instant. */
const bj = (local: string) => new Date(`${local.replace(' ', 'T')}:00.000+08:00`).toISOString();

function work(id: string, tags: string[]): Work {
  return { id: `hongguo:${id}`, sourceId: id, platform: 'hongguo', kind: 'drama', title: `剧名${id}`, author: null, description: '', coverUrl: null,
    sourceUrl: `https://hongguoduanju.com/detail?series_id=${id}`, tags, category: '', episodeCount: 80, wordCount: null, serialStatus: null,
    publishedAt: null, metrics: [{ key: 'heat', label: '热度', value: 1 }], rank: null, rankChange: null, board: '', origin: 'live',
    observedAt: '2026-11-20T00:00:00.000Z', sourceUpdatedAt: null };
}

function post(id: string, options: { hongguo?: string; mix?: { id: string; name: string; episodes?: number }; likes?: number | null; author?: string } = {}): DouyinPost {
  return { id, title: `帖子${id}`, description: '', url: `https://www.douyin.com/video/${id}`, coverUrl: null, durationMs: null, createdAt: null,
    author: { name: options.author ?? '作者', secUid: null, handle: null },
    stats: { likes: options.likes === undefined ? 10 : options.likes, comments: null, shares: null, saves: null },
    mix: options.mix ? { id: options.mix.id, name: options.mix.name, episode: 1, episodes: options.mix.episodes ?? null } : null,
    hongguo: options.hongguo ? { workId: `hongguo:${options.hongguo}`, title: `剧名${options.hongguo}`, episodeCount: 80, serialStatus: null } : null };
}

const check = (hashtagId: string, name: string): DouyinTopicCheck => ({ state: 'pass', keyword: name, topicName: name, hashtagId, viewCount: null,
  postCount: null, checkedAt: '2026-11-20T00:00:00.000Z', manual: false, error: null });

describe('抖音全部收录 and 抖音日增榜', () => {
  let database: PGlite, repository: DataRepository, collection: DouyinCollection;
  const topics = new Map<string, DouyinTopicCheck>();
  const reading = (workId: string, day: string, views: number | null, hashtagId = `t${workId.split(':')[1]}`) => database.query(
    'INSERT INTO douyin_topic_daily(work_id,day,hashtag_id,view_count,post_count,measured_at) VALUES($1,$2,$3,$4,1,$5)', [workId, day, hashtagId, views, bj(`${day} 06:30`)]);

  beforeEach(async () => {
    database = new PGlite();
    repository = new DataRepository(database);
    await repository.initialize({ seedDemo: false });
    await repository.ingestBatch({ platform: 'hongguo', observedAt: '2026-11-20T00:00:00.000Z', coverage: '测试',
      works: [work('1', ['真人剧']), work('2', ['漫剧']), work('3', ['AI剧']), work('4', ['真人剧'])] });
    const daily = new DouyinTopicDaily(database, async () => topics, { read: async () => ({}) }, { hour: 6, intervalMs: 0, risingDays: 2, now: () => NOW });
    await daily.initialize();
    topics.clear();
    topics.set('hongguo:1', check('t1', '剧1话题')); topics.set('hongguo:2', check('t2', '剧2话题')); topics.set('hongguo:3', check('t3new', '剧3新话题'));
    collection = new DouyinCollection(database, { topics: async () => topics, latest: () => daily.latest(), works: ids => repository.worksByIds(ids), now: () => NOW });
    await collection.initialize();
    // 剧1 grows 100 a day; 剧2 grows 300 then 50; 剧3 switched topic on 12-04, so its 12-04 has no gain.
    for (const [day, views] of [['2026-12-01', 1000], ['2026-12-02', 1100], ['2026-12-03', 1200], ['2026-12-04', 1300], ['2026-12-05', 1400]] as const) await reading('hongguo:1', day, views);
    for (const [day, views] of [['2026-12-02', 5000], ['2026-12-03', 5300], ['2026-12-04', 5350], ['2026-12-05', 5400]] as const) await reading('hongguo:2', day, views);
    await reading('hongguo:3', '2026-12-03', 9000, 't3old'); await reading('hongguo:3', '2026-12-04', 100, 't3new'); await reading('hongguo:3', '2026-12-05', 900, 't3new');
  });
  afterEach(async () => { await database.close(); });

  it('does not mark every work new when the previous day has readings but no comparable rank', async () => {
    await database.query("DELETE FROM douyin_topic_daily WHERE day='2026-12-03'");
    const prior = await collection.gainBoard({ from: '2026-12-04', to: '2026-12-04' });
    expect(prior).toMatchObject({ days: ['2026-12-04'], items: [] });
    const current = await collection.gainBoard();
    expect(current!.items).toHaveLength(3);
    expect(current!.previous).toBeNull();
    expect(current!.items.every(item => item.rankChange === null)).toBe(true);
  });

  it('excludes unsafe historic readings from daily gains without hiding other works', async () => {
    await database.query("UPDATE douyin_topic_daily SET view_count='9007199254740993' WHERE work_id='hongguo:1' AND day='2026-12-04'");
    expect((await collection.gainBoard())!.items.map(item => item.work.id)).toEqual(['hongguo:3', 'hongguo:2']);
  });

  it('ranks dramas by summed daily gains, sharing positions, without filling a missing or switched day', async () => {
    const range = await collection.gainBoard({ from: '2026-12-02', to: '2026-12-04' });
    expect(range).toMatchObject({ from: '2026-12-02', to: '2026-12-04', days: ['2026-12-02', '2026-12-03', '2026-12-04'], previous: null, category: null });
    expect(range!.items.map(item => [item.work.id, item.position, item.gain, item.gainDays, item.views, item.viewsDay, item.topic.name])).toEqual([
      ['hongguo:2', 1, 350, 2, 5350, '2026-12-04', '剧2话题'],
      ['hongguo:1', 2, 300, 3, 1300, '2026-12-04', '剧1话题'],
    ]);
    const latest = await collection.gainBoard();
    expect(latest).toMatchObject({ from: '2026-12-05', to: '2026-12-05', previous: '2026-12-04' });
    expect(latest!.items.map(item => [item.work.id, item.position, item.gain, item.rankChange, item.rising])).toEqual([
      ['hongguo:3', 1, 800, null, false], ['hongguo:1', 2, 100, -1, true], ['hongguo:2', 3, 50, -1, true]]);
    expect(latest!.items[0]!.topic).toEqual({ hashtagId: 't3new', name: '剧3新话题' });
    expect((await collection.gainBoard({ from: '2026-12-05', to: '2026-12-05', category: 'real' }))!.items.map(item => item.work.id)).toEqual(['hongguo:1']);
    await reading('hongguo:4', '2026-12-04', 10); await reading('hongguo:4', '2026-12-05', 110);
    expect((await collection.gainBoard({ from: '2026-12-05', to: '2026-12-05' }))!.items.map(item => [item.work.id, item.position])).toEqual([
      ['hongguo:3', 1], ['hongguo:1', 2], ['hongguo:4', 2], ['hongguo:2', 4]]);
    await database.query('DELETE FROM douyin_topic_daily');
    expect(await collection.gainBoard()).toBeNull();
    expect((await collection.list()).latestReadingDay).toBeNull();
  });

  it('records search pages under the matched Hongguo drama or the unmatched series, and folds a series into its drama once matched', async () => {
    expect(await collection.record([post('p0')], bj('2026-12-03 09:00'))).toBe(0);
    await collection.record([post('p1', { mix: { id: '77', name: '无名合集', episodes: 30 }, likes: 5 }), post('p2', { mix: { id: '77', name: '无名合集', episodes: 32 }, likes: 7 })], bj('2026-12-03 09:00'));
    await collection.record([post('p3', { hongguo: '4', likes: 1 })], bj('2026-12-04 09:00'));
    const before = await collection.list({ sort: 'recent' });
    expect(before.items.map(drama => [drama.id, drama.title, drama.category, drama.sources])).toEqual([
      ['hongguo:4', '剧名4', 'real', ['search']], ['douyin-mix:77', '无名合集', null, ['search']],
      ['hongguo:3', '剧名3', 'ai', ['topic']], ['hongguo:2', '剧名2', 'manju', ['topic']], ['hongguo:1', '剧名1', 'real', ['topic']]]);
    expect(before.items[1]).toMatchObject({ firstCollectedAt: bj('2026-12-03 09:00'), mixes: [{ id: '77', name: '无名合集', episodes: 32, author: '作者' }],
      search: { day: '2026-12-03', posts: 2, likes: 12 } });
    // A later page matches the series to 剧4: the series' record and days move to 剧4 and the series row is gone.
    await collection.record([post('p1', { hongguo: '4', mix: { id: '77', name: '无名合集', episodes: 33 }, likes: 9 })], bj('2026-12-05 08:00'));
    const after = await collection.list({ sort: 'recent' });
    expect(after.items.map(drama => drama.id)).not.toContain('douyin-mix:77');
    expect(after.items.find(drama => drama.id === 'hongguo:4')).toMatchObject({ firstCollectedAt: bj('2026-12-03 09:00'), lastSeenDate: '2026-12-05',
      mixes: [{ id: '77', episodes: 33 }], search: { day: '2026-12-05', posts: 1, likes: 9 } });
    expect(await collection.days('hongguo:4', 30)).toEqual([
      { day: '2026-12-03', views: null, gain: null, posts: 2, likes: 12, episodes: 32 },
      { day: '2026-12-04', views: null, gain: null, posts: 1, likes: 1, episodes: null },
      { day: '2026-12-05', views: null, gain: null, posts: 1, likes: 9, episodes: 33 }]);
    expect(await collection.days('douyin-mix:77', 30)).toBeNull();
  });

  it('combines both sources per drama and filters, searches and orders the collection', async () => {
    await collection.record([post('p1', { hongguo: '1', likes: null }), post('p2', { hongguo: '1', likes: null })], bj('2026-11-28 10:00'));
    const all = await collection.list();
    expect(all.items.map(drama => drama.id)).toEqual(['hongguo:2', 'hongguo:1', 'hongguo:3']);
    const one = all.items.find(drama => drama.id === 'hongguo:1') as DouyinDrama;
    expect(one).toMatchObject({ firstCollectedAt: bj('2026-11-28 10:00'), lastSeenDate: '2026-12-05', sources: ['topic', 'search'],
      topic: { hashtagId: 't1', name: '剧1话题', views: 1400, day: '2026-12-05', gain: 100, rising: true }, search: { day: '2026-11-28', posts: 2, likes: null },
      work: { id: 'hongguo:1', title: '剧名1' } });
    expect((await collection.list({ sort: 'gain' })).items.map(drama => drama.id)).toEqual(['hongguo:3', 'hongguo:1', 'hongguo:2']);
    expect((await collection.list({ category: 'manju' })).items.map(drama => drama.id)).toEqual(['hongguo:2']);
    expect((await collection.list({ from: '2026-12-02' })).items.map(drama => drama.id)).toEqual(['hongguo:2', 'hongguo:3']);
    expect((await collection.list({ to: '2026-11-30' })).items.map(drama => drama.id)).toEqual(['hongguo:1']);
    expect((await collection.list({ q: '新话题' })).items.map(drama => drama.id)).toEqual(['hongguo:3']);
    expect(await collection.list({ page: 2, limit: 2 })).toMatchObject({ total: 3, page: 2, limit: 2, items: [{ id: 'hongguo:3' }], latestReadingDay: '2026-12-05' });
    expect(await collection.days('hongguo:1', 2)).toEqual([
      { day: '2026-12-04', views: 1300, gain: 100, posts: null, likes: null, episodes: null },
      { day: '2026-12-05', views: 1400, gain: 100, posts: null, likes: null, episodes: null }]);
    expect((await collection.days('hongguo:3', 3))?.map(day => [day.day, day.gain])).toEqual([['2026-12-03', null], ['2026-12-04', null], ['2026-12-05', 800]]);
  });

  it('records only pages Douyin answered, keeps the page when recording fails, and replays the search cache', async () => {
    const page = { items: [{ content_id: '501', title: '剧名1 第1集', raw: { mix_info: { mix_id: '88', mix_name: '剧名1', statis: { updated_to_episode: 12 } } }, stats: { digg_count: 3 } }],
      has_more: false };
    const cache = new DouyinSearchCache(database, { ttlMs: 86_400_000, now: () => NOW });
    const read = vi.fn(async () => page);
    const record = vi.spyOn(collection, 'record');
    const service = new DouyinSearchService({ read }, (keys, key) => repository.worksByTitle('hongguo', keys, key), { cache, now: () => NOW,
      collect: (posts, observedAt) => collection.record(posts, observedAt) });
    expect((await service.searchPosts('m', '剧1')).items[0]?.hongguo?.workId).toBe('hongguo:1');
    expect((await service.searchPosts('m', '剧1')).cached).toBe(true);
    expect(read).toHaveBeenCalledTimes(1);
    expect(record).toHaveBeenCalledTimes(1);
    expect((await collection.list()).items.find(drama => drama.id === 'hongguo:1')).toMatchObject({ sources: ['topic', 'search'], mixes: [{ id: '88', episodes: 12 }] });
    record.mockRejectedValueOnce(new Error('disk full'));
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    expect((await service.searchPosts('m', '剧2')).items).toHaveLength(1);
    expect(error).toHaveBeenCalledWith('[muse-data-web] douyin collection missed a search page:', 'disk full');
    error.mockRestore();
    await database.query('DELETE FROM douyin_seen'); await database.query('DELETE FROM douyin_seen_days');
    expect(await service.collectCached()).toBe(2);
    expect(read).toHaveBeenCalledTimes(2);
    expect((await collection.list()).items.find(drama => drama.id === 'hongguo:1')?.search).toEqual({ day: '2026-12-05', posts: 1, likes: 3 });
  });

  it('serves the board, the collection and a drama’s days over HTTP and to desktop Muse', async () => {
    const member = { id: 'm', name: '成员', role: 'member' as const };
    const { app } = createApp({ repository, douyinCollection: collection, identity: async () => member,
      accountIdentity: async request => request.headers.get('X-Muse-Account-Token') === 'a'.repeat(32) ? member : { denied: 'login' } });
    const get = (path: string, headers: Record<string, string> = {}) => app.request(`http://127.0.0.1:4317${path}`, { headers });
    const board = await (await get('/api/douyin-topic/board?from=2026-12-02&to=2026-12-04&category=manju')).json() as DouyinGainBoard;
    expect(board.items.map(item => item.work.id)).toEqual(['hongguo:2']);
    const page = await (await get('/api/douyin-collection?sort=recent&limit=1')).json() as DouyinCollectionPage;
    expect(page).toMatchObject({ total: 3, limit: 1, items: [{ id: 'hongguo:3' }], latestReadingDay: '2026-12-05' });
    expect(await (await get('/api/douyin-collection/hongguo:2/days?days=1')).json()).toEqual({ id: 'hongguo:2',
      days: [{ day: '2026-12-05', views: 5400, gain: 50, posts: null, likes: null, episodes: null }] });
    for (const path of ['/api/douyin-topic/board?from=2026-12-02', '/api/douyin-topic/board?from=2026-01-01&to=2026-12-04', '/api/douyin-topic/board?category=x',
      '/api/douyin-collection?from=2026-12-04&to=2026-12-01', '/api/douyin-collection?sort=rank', '/api/douyin-collection/hongguo:2/days?days=0']) {
      expect((await get(path)).status).toBe(400);
    }
    expect((await get('/api/douyin-collection/hongguo:404/days')).status).toBe(404);
    const desktop = { 'X-Muse-Account-Token': 'a'.repeat(32) };
    for (const path of ['douyin-topic/board', 'douyin-collection', 'douyin-collection/hongguo:1/days', 'rank/options']) {
      expect((await get(`/api/muse-client/data/${path}`, desktop)).status).toBe(200);
    }
    const { app: off } = createApp({ repository, identity: async () => member });
    for (const path of ['/api/douyin-topic/board', '/api/douyin-collection', '/api/douyin-collection/hongguo:1/days']) {
      expect((await off.request(`http://127.0.0.1:4317${path}`)).status).toBe(503);
    }
  });
});
