import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { PGlite } from '@electric-sql/pglite';
import { DataRepository } from '../src/server/repository.ts';
import { createApp } from '../src/server/app.ts';
import { DouyinSearchError } from '../src/server/douyin-search.ts';
import { resolveConfig } from '../src/server/config.ts';
import { DEFAULT_DAILY_KEEP, DouyinTopicDaily, beijingDay } from '../src/server/hits/topic-daily.ts';
import type { DouyinTopicCheck } from '../src/shared/hits.ts';
import type { Work } from '../src/shared/types.ts';

const HOUR = 3_600_000, DAY = 24 * HOUR;
// 2026-12-01 06:30 Beijing.
const start = Date.parse('2026-11-30T22:30:00.000Z');

function work(id: string, heat: number): Work {
  return { id: `hongguo:${id}`, sourceId: id, platform: 'hongguo', kind: 'drama', title: `剧${id}`, author: null, description: '', coverUrl: null,
    sourceUrl: `https://hongguoduanju.com/detail?series_id=${id}`, tags: [], category: '', episodeCount: null, wordCount: null, serialStatus: null,
    publishedAt: null, metrics: [{ key: 'heat', label: '热度', value: heat }], rank: null, rankChange: null, board: '', origin: 'live',
    observedAt: '2026-11-30T00:00:00.000Z', sourceUpdatedAt: null };
}
const check = (hashtagId: string | null): DouyinTopicCheck => ({ state: hashtagId ? 'below' : 'not_found', keyword: '剧', topicName: hashtagId ? '剧' : null,
  hashtagId, viewCount: null, postCount: null, checkedAt: '2026-11-30T00:00:00.000Z', manual: false, error: null } as DouyinTopicCheck);

describe('daily Douyin topic readings', () => {
  let database: PGlite, clock: number, views: Map<string, number>, reads: string[], refuse: DouyinSearchError | null;
  const topics = new Map<string, DouyinTopicCheck>();
  const reader = { read: async (_path: string, query: Record<string, string>) => {
    reads.push(query.hashtag_id!);
    if (refuse) throw refuse;
    return { hashtag_name: '剧', view_count: views.get(query.hashtag_id!) ?? 0, content_count: 9 };
  } };
  const daily = (extra: Partial<ConstructorParameters<typeof DouyinTopicDaily>[3]> = {}) => new DouyinTopicDaily(database, async () => topics, reader,
    { hour: 6, intervalMs: 0, risingDays: 3, now: () => clock, sleep: async () => {}, ...extra });

  beforeEach(async () => {
    database = new PGlite();
    const repository = new DataRepository(database);
    await repository.initialize({ seedDemo: false });
    for (const [id, heat] of [['1', 10], ['2', 300], ['3', 50], ['4', 99]] as const) {
      await repository.ingestBatch({ platform: 'hongguo', observedAt: '2026-11-30T00:00:00.000Z', coverage: '测试', works: [work(id, heat)] });
    }
    topics.clear();
    topics.set('hongguo:1', check('101')); topics.set('hongguo:2', check('102')); topics.set('hongguo:3', check('103')); topics.set('hongguo:4', check(null));
    clock = start; views = new Map([['101', 1000], ['102', 2000], ['103', 3000]]); reads = []; refuse = null;
  });
  afterEach(async () => { await database.close(); });

  it('shows unsafe historic counts as missing without changing stored rows', async () => {
    const job = daily(); await job.initialize();
    await job.run('2026-12-01');
    await database.query("UPDATE douyin_topic_daily SET view_count='9007199254740993' WHERE work_id='hongguo:1'");
    clock += DAY;
    await job.run('2026-12-02');
    expect(await job.curve('hongguo:1', 2)).toMatchObject({ points: [{ viewCount: null }, { gain: null }] });
    expect((await job.latest()).find(row => row.workId === 'hongguo:1')).toMatchObject({ gain: null, rising: false });
  });

  it('skips a renamed automatic topic without corrupting history and can retry that day', async () => {
    const job = daily(); await job.initialize();
    await job.run('2026-12-01');
    clock += DAY;
    const recorded = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      topics.set('hongguo:1', { ...check('101'), keyword: '剧第二季' });
      await job.run('2026-12-02');
      const rows = await database.query('SELECT work_id FROM douyin_topic_daily WHERE day=$1 ORDER BY work_id', ['2026-12-02']);
      expect(rows.rows).toEqual([{ work_id: 'hongguo:2' }, { work_id: 'hongguo:3' }]);
      expect(recorded).toHaveBeenCalledTimes(1);
      topics.set('hongguo:1', check('101'));
      views.set('101', 1600);
      await job.run('2026-12-02');
      expect(await job.curve('hongguo:1', 1)).toMatchObject({ points: [{ gain: 600 }] });
    } finally { recorded.mockRestore(); }
  });

  it('reads every known topic once a Beijing day from the start hour, hottest first, and skips dramas without a topic', async () => {
    const job = daily(); await job.initialize();
    clock = start - HOUR; // 05:30 Beijing
    expect(await job.due()).toBe(false);
    clock = start;
    expect(await job.due()).toBe(true);
    expect(reads).toEqual(['102', '103', '101']);
    expect(await job.status()).toMatchObject({ day: '2026-12-01', watched: 3, read: 3, failed: 0, stoppedBecause: null });
    expect(await job.due()).toBe(false);
    expect(beijingDay(start)).toBe('2026-12-01');
    // The next day reads again, and the curve gains its first difference.
    clock = start + DAY; views.set('101', 1500);
    expect(await job.due()).toBe(true);
    expect((await job.curve('hongguo:1', 30)).points).toEqual([
      { day: '2026-12-01', viewCount: 1000, postCount: 9, measuredAt: new Date(start).toISOString(), gain: null },
      { day: '2026-12-02', viewCount: 1500, postCount: 9, measuredAt: new Date(start + DAY).toISOString(), gain: 500 }]);
    expect(await job.curve('hongguo:1', 1)).toMatchObject({ hashtagId: '101', topicName: '剧', points: [{ day: '2026-12-02', gain: 500 }] });
  });

  it('stops the run at a refusal that holds for every account and leaves the day empty for the dramas not read', async () => {
    const job = daily(); await job.initialize();
    const logs = vi.spyOn(console, 'log').mockImplementation(() => {});
    try {
      refuse = new DouyinSearchError('抖音要求验证，搜索暂停到 12/1 12:30', 503, 'SEARCH_PAUSED');
      expect(await job.due()).toBe(true);
      expect(reads).toEqual(['102']);
      expect(await job.status()).toMatchObject({ read: 0, failed: 0, stoppedBecause: '抖音要求验证，搜索暂停到 12/1 12:30' });
      expect((await job.curve('hongguo:2', 30)).points).toEqual([]);
      expect(await job.latest()).toEqual([]);
      // The same day is tried again once the retry wait has passed, reading only the dramas still unread.
      clock = start + 10 * 60_000;
      expect(await job.due()).toBe(false);
      refuse = null; reads = [];
      clock = start + 31 * 60_000;
      expect(await job.due()).toBe(true);
      expect(reads).toEqual(['102', '103', '101']);
      expect(await job.status()).toMatchObject({ day: '2026-12-01', read: 3, stoppedBecause: null });
      clock = start + 70 * 60_000;
      expect(await job.due()).toBe(false);
      await database.query("DELETE FROM douyin_topic_daily");
      // A failure of one drama is counted and the run goes on; the paused account's single refusal does too.
      reads = [];
      let first = true;
      refuse = null;
      const flaky = new DouyinTopicDaily(database, async () => topics, { read: async (path: string, query: Record<string, string>) => {
        if (first) { first = false; throw new DouyinSearchError('抖音要求这个号验证；已换下一个号，请再试一次', 503, 'SEARCH_IDENTITY_PAUSED'); }
        return reader.read(path, query);
      } }, { hour: 6, intervalMs: 0, risingDays: 3, now: () => clock, sleep: async () => {} });
      const errors = vi.spyOn(console, 'error').mockImplementation(() => {});
      await flaky.run('2026-12-01');
      errors.mockRestore();
      expect(reads).toEqual(['103', '101']);
      expect(await flaky.status()).toMatchObject({ read: 2, failed: 1, stoppedBecause: null });
    } finally { logs.mockRestore(); }
  });

  it('reads the fastest-growing dramas first and says which are rising from the last three days of growth', async () => {
    const job = daily(); await job.initialize();
    const logs = vi.spyOn(console, 'log').mockImplementation(() => {});
    try {
      for (let day = 0; day < 4; day++) {
        clock = start + day * DAY;
        views.set('101', 1000 + day * 100); views.set('102', 2000); views.set('103', 3000 + day);
        await job.due();
      }
      const latest = new Map((await job.latest()).map(item => [item.workId, item]));
      expect(latest.get('hongguo:1')).toMatchObject({ day: '2026-12-04', viewCount: 1300, gain: 100, rising: true });
      expect(latest.get('hongguo:2')).toMatchObject({ gain: 0, rising: false });
      expect(latest.get('hongguo:3')).toMatchObject({ gain: 1, rising: true });
      reads = [];
      clock = start + 4 * DAY;
      await job.due();
      // 剧1 gained 100 a day and 剧3 one, so both are read first, fastest first; 剧2 did not grow and waits its turn.
      expect(reads).toEqual(['101', '103', '102']);
    } finally { logs.mockRestore(); }
  });

  it('reads the keep fastest-growing dramas every day and the rest by turns, never read and longest unread first', async () => {
    const repository = new DataRepository(database);
    for (const [id, heat] of [['5', 5], ['6', 400]] as const) {
      await repository.ingestBatch({ platform: 'hongguo', observedAt: '2026-11-30T00:00:00.000Z', coverage: '测试', works: [work(id, heat)] });
    }
    topics.set('hongguo:5', check('105')); topics.set('hongguo:6', check('106'));
    const setup = daily(); await setup.initialize();
    const reading = (workId: string, hashtagId: string, day: string, count: number) => database.query(
      'INSERT INTO douyin_topic_daily(work_id,day,hashtag_id,view_count,post_count,measured_at) VALUES($1,$2,$3,$4,9,$5)', [workId, day, hashtagId, count, `${day}T00:00:00.000Z`]);
    await reading('hongguo:1', '101', '2026-12-03', 1000); await reading('hongguo:1', '101', '2026-12-04', 1500);   // 500 a day
    await reading('hongguo:2', '102', '2026-12-01', 2000);                                                         // one reading, 12-01
    await reading('hongguo:3', '103', '2026-11-30', 3000); await reading('hongguo:3', '103', '2026-12-02', 3400);   // 200 a day over two days
    await reading('hongguo:6', '106', '2026-12-03', 100); await reading('hongguo:6', '106', '2026-12-04', 100);     // no growth
    await reading('hongguo:4', '999', '2026-12-04', 1);                                                            // no topic now: not watched
    const logs = vi.spyOn(console, 'log').mockImplementation(() => {});
    try {
      const order = async (keep: number) => {
        await database.query("DELETE FROM douyin_topic_daily WHERE day='2026-12-05'");
        reads = [];
        await daily({ keep }).run('2026-12-05');
        return reads;
      };
      // Keep 1: 剧1 every day; then 剧5 (never read), 剧2 (12-01), 剧3 (12-02), 剧6 (12-04).
      expect(await order(1)).toEqual(['101', '105', '102', '103', '106']);
      // Keep 2: 剧3, read two days apart, grows 200 a day and joins the daily ones.
      expect(await order(2)).toEqual(['101', '103', '105', '102', '106']);
      // Keep 0: all by turns; 剧6 and 剧1 were both last read 12-04, the hotter first.
      expect(await order(0)).toEqual(['105', '102', '103', '106', '101']);
      expect(await order(DEFAULT_DAILY_KEEP)).toEqual(['101', '103', '105', '102', '106']);
    } finally { logs.mockRestore(); }
  });

  it('comes round to every drama when the budget covers only part of a day', async () => {
    let left = 0;
    const budget = { read: async (path: string, query: Record<string, string>) => {
      if (left-- <= 0) throw new DouyinSearchError('抖音话题读取已达每个号每天 2 次的上限', 429, 'SEARCH_BUDGET');
      return reader.read(path, query);
    } };
    const job = new DouyinTopicDaily(database, async () => topics, budget, { hour: 6, intervalMs: 0, risingDays: 3, keep: 0, now: () => clock, sleep: async () => {} });
    await job.initialize();
    const logs = vi.spyOn(console, 'log').mockImplementation(() => {});
    try {
      const day = async (offset: number) => { clock = start + offset * DAY; left = 2; reads = []; await job.due(); return reads.slice(0, 2); };
      expect(await day(0)).toEqual(['102', '103']);   // nothing read yet: by heat
      expect(await day(1)).toEqual(['101', '102']);   // 剧1 never read; then 12-01's, the hotter
      expect(await day(2)).toEqual(['103', '102']);   // 剧3 last read 12-01; then 12-02's, the hotter
      expect(await day(3)).toEqual(['101', '102']);   // 剧1 is now the longest unread (12-02); then 12-03's, the hotter
    } finally { logs.mockRestore(); }
  });

  it('reads the daily keep from MUSE_DATA_DOUYIN_TOPIC_DAILY_KEEP', () => {
    expect(resolveConfig({}).douyinTopicDaily.keep).toBe(DEFAULT_DAILY_KEEP);
    expect(resolveConfig({ MUSE_DATA_DOUYIN_TOPIC_DAILY_KEEP: '0' }).douyinTopicDaily.keep).toBe(0);
    expect(() => resolveConfig({ MUSE_DATA_DOUYIN_TOPIC_DAILY_KEEP: '-1' })).toThrow();
  });

  it('resumes an unfinished day once and skips dramas already read', async () => {
    let sleeping!: () => void;
    const slept = new Promise<void>(resolve => { sleeping = resolve; });
    const interrupted = daily({ sleep: async (_ms, signal) => new Promise<void>((_, reject) => {
      signal.addEventListener('abort', () => reject(signal.reason), { once: true });
      sleeping();
    }) });
    await interrupted.initialize();
    const running = interrupted.due();
    const stopped = expect(running).rejects.toThrow('Douyin topic daily reading stopped');
    await slept;
    await interrupted.dispose();
    await stopped;
    expect(reads).toEqual(['102']);
    expect((await interrupted.status()).finishedAt).toBeNull();

    const resumed = daily();
    expect(await Promise.all([resumed.due(), resumed.due()])).toEqual([true, false]);
    expect(reads).toEqual(['102', '103', '101']);
    expect(await resumed.status()).toMatchObject({ watched: 3, read: 2, finishedAt: expect.any(String) });
    expect(await resumed.due()).toBe(false);
  });

  it('uses the current topic for the curve and growth after a topic correction', async () => {
    const job = daily(); await job.initialize();
    await job.due();
    topics.set('hongguo:1', check('901'));
    expect(await job.curve('hongguo:1', 30)).toMatchObject({ hashtagId: '901', points: [] });
    expect((await job.latest()).find(item => item.workId === 'hongguo:1')).toBeUndefined();

    clock = start + DAY;
    views.set('901', 90_000);
    await job.due();
    expect(await job.curve('hongguo:1', 30)).toMatchObject({ hashtagId: '901', points: [{ day: '2026-12-02', gain: null }] });
    expect((await job.latest()).find(item => item.workId === 'hongguo:1')).toMatchObject({ hashtagId: '901', gain: null, rising: false });

    clock = start + 2 * DAY;
    views.set('901', 90_020);
    await job.due();
    expect(await job.curve('hongguo:1', 1)).toMatchObject({ points: [{ day: '2026-12-03', gain: 20 }] });
    expect((await job.latest()).find(item => item.workId === 'hongguo:1')).toMatchObject({ gain: 20, rising: false });
    expect((await database.query('SELECT hashtag_id FROM douyin_topic_daily WHERE work_id=$1 ORDER BY day', ['hongguo:1'])).rows)
      .toEqual([{ hashtag_id: '101' }, { hashtag_id: '901' }, { hashtag_id: '901' }]);
  });

  it('serves the curve and the newest readings to members and desktop Muse', async () => {
    const job = daily(); await job.initialize();
    const logs = vi.spyOn(console, 'log').mockImplementation(() => {});
    try { await job.due(); } finally { logs.mockRestore(); }
    const member = { id: 'm', name: '成员', role: 'member' as const };
    const { app } = createApp({ repository: new DataRepository(database), douyinTopicDaily: job, identity: async () => member,
      accountIdentity: async request => request.headers.get('X-Muse-Account-Token') === 'a'.repeat(32) ? member : { denied: 'login' } });
    const get = (path: string, headers: Record<string, string> = {}) => app.request(`http://127.0.0.1:4317${path}`, { headers });
    expect(await (await get('/api/works/hongguo:2/douyin-topic/daily?days=7')).json()).toMatchObject({ workId: 'hongguo:2', hashtagId: '102',
      points: [{ day: '2026-12-01', viewCount: 2000, gain: null }] });
    expect((await get('/api/works/hongguo:2/douyin-topic/daily?days=0')).status).toBe(400);
    expect((await get('/api/works/hongguo:9/douyin-topic/daily')).status).toBe(404);
    expect(await (await get('/api/douyin-topic/latest')).json()).toMatchObject({ status: { day: '2026-12-01', read: 3 }, items: expect.arrayContaining([
      { workId: 'hongguo:2', hashtagId: '102', day: '2026-12-01', viewCount: 2000, gain: null, rising: false }]) });
    const desktop = { 'X-Muse-Account-Token': 'a'.repeat(32) };
    expect((await get('/api/muse-client/data/works/hongguo:2/douyin-topic/daily', desktop)).status).toBe(200);
    expect((await get('/api/muse-client/data/douyin-topic/latest', desktop)).status).toBe(200);
    const { app: off } = createApp({ repository: new DataRepository(database), identity: async () => member });
    expect((await off.request('http://127.0.0.1:4317/api/douyin-topic/latest')).status).toBe(503);
  });
});
