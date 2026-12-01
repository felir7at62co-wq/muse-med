import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { PGlite } from '@electric-sql/pglite';
import { DataRepository } from '../src/server/repository.ts';
import { createApp } from '../src/server/app.ts';
import { DouyinSearchError } from '../src/server/douyin-search.ts';
import { DouyinClipCollector, cleanComment, matchClip, type ClipArchive } from '../src/server/hits/douyin-clips.ts';
import type { DouyinTopicLatest } from '../src/server/hits/topic-daily.ts';
import type { DouyinTopicCheck } from '../src/shared/hits.ts';
import type { Work } from '../src/shared/types.ts';

const HOUR = 3_600_000, DAY = 24 * HOUR;
// 2026-12-01 10:00 Beijing.
const start = Date.parse('2026-12-01T02:00:00.000Z');

function work(id: string): Work {
  return { id: `hongguo:${id}`, sourceId: id, platform: 'hongguo', kind: 'drama', title: `剧${id}`, author: null, description: '', coverUrl: null,
    sourceUrl: `https://hongguoduanju.com/detail?series_id=${id}`, tags: [], category: '', episodeCount: null, wordCount: null, serialStatus: null,
    publishedAt: null, metrics: [], rank: null, rankChange: null, board: '', origin: 'live', observedAt: '2026-11-30T00:00:00.000Z', sourceUpdatedAt: null };
}
const check = (keyword: string, hashtagId: string | null): DouyinTopicCheck => ({ state: hashtagId ? 'pass' : 'not_found', keyword, topicName: null,
  hashtagId, viewCount: null, postCount: null, checkedAt: '2026-11-30T00:00:00.000Z', manual: false, error: null });
/** One DTK search item as `include_raw` returns it. */
const post = (id: string, title: string, likes: number, raw: Record<string, unknown> = {}) => ({ content_id: id, title, description: '',
  web_url: `https://www.douyin.com/video/${id}`, author: { nickname: `作者${id}`, sec_uid: `secret-${id}` }, created_at: '2026-11-28T10:00:00Z',
  duration_ms: 60_000, stats: { digg_count: likes, comment_count: 5, share_count: 2, collect_count: 1 }, raw });

describe('Douyin clips and hot comments', () => {
  let database: PGlite, clock: number, reads: { path: string; query: Record<string, string> }[], refuse: DouyinSearchError | null;
  let refuseAt: string | null, commentId: string;
  let latest: DouyinTopicLatest[], archived: { key: string; body: string }[];
  const topics = new Map<string, DouyinTopicCheck>();
  const results = new Map<string, unknown[]>();
  const reader = { read: async (path: string, query: Record<string, string>) => {
    reads.push({ path, query });
    if (refuse && (refuseAt === null || refuseAt === path)) throw refuse;
    if (path === 'search/posts') return { items: results.get(query.keyword!) ?? [] };
    return { items: [
      { comment_id: commentId, text: `@某某 女主这一巴掌太爽了 ${query.aweme_id}`, digg_count: 80, reply_count: 3, created_at: '2026-11-29T01:00:00Z', author: { nickname: '评论人' } },
      { comment_id: '9002', parent_id: commentId, text: '回复不收', digg_count: 1 },
    ] };
  } };
  const archive: ClipArchive = { put: async (key, body) => { archived.push({ key, body }); } };
  const collector = (extra: Partial<ConstructorParameters<typeof DouyinClipCollector>[4]> = {}) => new DouyinClipCollector(database, async () => topics,
    async () => latest, reader, { startHour: 9, endHour: 22, intervalMs: 0, searchCount: 20, commentClips: 2, commentCount: 20, hotEveryDays: 2,
      otherEveryDays: 7, gainLine: 1_000_000, now: () => clock, sleep: async () => {}, ...extra }, archive);

  beforeEach(async () => {
    database = new PGlite();
    const repository = new DataRepository(database);
    await repository.initialize({ seedDemo: false });
    for (const id of ['1', '2', '3']) await repository.ingestBatch({ platform: 'hongguo', observedAt: '2026-11-30T00:00:00.000Z', coverage: '测试', works: [work(id)] });
    topics.clear(); results.clear();
    topics.set('hongguo:1', check('豪门千金归来记', '701'));
    topics.set('hongguo:2', check('千金谋', null));
    topics.set('hongguo:3', check('退婚以后', null));
    results.set('豪门千金归来记', [
      post('11', '她当场撕了婚书', 1200, { text_extra: [{ hashtag_id: '701' }] }),
      post('12', '豪门千金归来记 第3集', 300),
      post('13', '别的剧', 999, { mix_info: { mix_id: '55', mix_name: '豪门千金归来记' } }),
      post('14', '完全无关的视频', 5000),
    ]);
    results.set('千金谋', [post('21', '千金谋 精彩片段', 100), post('22', '千金谋', 50, { mix_info: { mix_id: '66', mix_name: '千金谋' } })]);
    clock = start; reads = []; refuse = null; refuseAt = null; commentId = '9001'; latest = []; archived = [];
  });
  afterEach(async () => { await database.close(); });

  it('ties a clip to a drama by topic, series or full title, and never by a short title alone', () => {
    expect(matchClip(post('1', 'x', 1, { text_extra: [{ hashtag_id: '701' }] }), '豪门千金归来记', '701')).toBe('topic');
    expect(matchClip(post('1', 'x', 1, { mix_info: { mix_id: '5', mix_name: '千金谋' } }), '千金谋', null)).toBe('series');
    expect(matchClip(post('1', '豪门千金归来记 第3集', 1), '豪门千金归来记', null)).toBe('title');
    expect(matchClip(post('1', '千金谋 精彩片段', 1), '千金谋', null)).toBeNull();
    expect(matchClip(post('1', '完全无关', 1), '豪门千金归来记', '701')).toBeNull();
    expect(cleanComment('  @小王 @李四：笑死\n我了 ')).toBe('@… @…：笑死 我了');
  });

  it('collects due dramas inside the hours, keeps clips, numbers and comments without commenter names, and archives them', async () => {
    const job = collector(); await job.initialize();
    clock = start - 2 * HOUR; // 08:00 Beijing
    expect(await job.due()).toBe(false);
    clock = start;
    vi.spyOn(console, 'log').mockImplementation(() => {});
    expect(await job.due()).toBe(true);
    const first = await job.clips('hongguo:1', { readings: 8, comments: 30 });
    expect(first.clips.map(clip => [clip.clipId, clip.matchedBy, clip.authorName, clip.latest?.likes])).toEqual([
      ['11', 'topic', '作者11', 1200], ['13', 'series', '作者13', 999], ['12', 'title', '作者12', 300]]);
    // Hot comments of the two most-liked clips; the reply and the commenter are not kept.
    expect(first.comments.map(comment => [comment.clipId, comment.text, comment.likes])).toEqual([
      ['11', '@… 女主这一巴掌太爽了 11', 80], ['13', '@… 女主这一巴掌太爽了 13', 80]]);
    expect(JSON.stringify(first)).not.toContain('评论人');
    expect(JSON.stringify(first)).not.toContain('secret-');
    expect((await job.clips('hongguo:2', { readings: 8, comments: 30 })).clips.map(clip => clip.clipId)).toEqual(['22']);
    expect(await job.clips('hongguo:3', { readings: 8, comments: 30 })).toMatchObject({ clips: [], note: '搜索结果里没有认得出的切片' });
    expect(await job.status()).toMatchObject({ collected: 3, failed: 0, stoppedBecause: null });
    expect(archived).toHaveLength(1);
    expect(archived[0]!.key).toMatch(/^data-station\/douyin-clips\/2026\/12\/01\/20261201T020000Z\.jsonl$/);
    const lines = archived[0]!.body.trim().split('\n').map(line => JSON.parse(line) as { type: string; work_id: string; likes: number });
    expect(lines.filter(line => line.type === 'clip')).toHaveLength(4);
    expect(lines.filter(line => line.type === 'comment')).toHaveLength(3);
    expect(archived[0]!.body).not.toContain('评论人');
    // Nothing is due again the same day; a week later every drama is, and readings are appended, not replaced.
    expect(await job.due()).toBe(false);
    clock = start + 7 * DAY;
    results.set('豪门千金归来记', [post('11', '她当场撕了婚书', 1800, { text_extra: [{ hashtag_id: '701' }] })]);
    expect(await job.due()).toBe(true);
    const later = await job.clips('hongguo:1', { readings: 8, comments: 30 });
    expect(later.clips.find(clip => clip.clipId === '11')?.history.map(reading => reading.likes)).toEqual([1800, 1200]);
    expect(later.clips.map(clip => clip.clipId)).toEqual(['11', '13', '12']);
    expect(archived).toHaveLength(2);
  });

  it('collects a hot drama every two days and stops the round at a refusal that holds for every account', async () => {
    const job = collector(); await job.initialize();
    vi.spyOn(console, 'log').mockImplementation(() => {});
    latest = [{ workId: 'hongguo:1', hashtagId: '701', day: '2026-12-01', viewCount: 5, gain: 2_000_000, rising: false }];
    await job.due();
    clock = start + 2 * DAY;
    reads = [];
    expect(await job.due()).toBe(true);
    expect(reads.filter(read => read.path === 'search/posts').map(read => read.query.keyword)).toEqual(['豪门千金归来记']);
    clock = start + 7 * DAY;
    refuse = new DouyinSearchError('抖音要求验证，搜索暂停到 12/8 16:00', 503, 'SEARCH_PAUSED');
    reads = [];
    expect(await job.due()).toBe(true);
    expect(reads).toHaveLength(1);
    expect(await job.status()).toMatchObject({ collected: 0, stoppedBecause: '抖音要求验证，搜索暂停到 12/8 16:00' });
    // The next try waits for the retry, then reads the dramas still due.
    refuse = null;
    expect(await job.due()).toBe(false);
    clock += 31 * 60_000;
    expect(await job.due()).toBe(true);
    expect(await job.status()).toMatchObject({ collected: 3, stoppedBecause: null });
  });

  it('starts only one round when two checks are due together', async () => {
    const job = collector();
    await job.initialize();
    const results = await Promise.all([job.due(), job.due()]);
    expect(results).toEqual([true, false]);
    expect(reads.filter(read => read.path === 'search/posts')).toHaveLength(3);
  });

  it('keeps the last complete observations when the next comments request is refused', async () => {
    const job = collector();
    await job.initialize();
    await job.due();
    const query = { readings: 2, comments: 20 };
    const previous = await job.clips('hongguo:1', query);
    clock = start + 7 * DAY;
    results.set('豪门千金归来记', [post('11', '她当场撕了婚书', 1800, { text_extra: [{ hashtag_id: '701' }] })]);
    refuse = new DouyinSearchError('搜索已暂停', 503, 'SEARCH_PAUSED');
    refuseAt = 'video/comments';
    await job.due();
    expect(await job.clips('hongguo:1', query)).toEqual(previous);
    expect(archived).toHaveLength(1);
  });

  it('defers the next drama when the spacing wait crosses the end of the collection window', async () => {
    clock = Date.parse('2026-12-01T13:59:50.000Z');
    const job = collector({ intervalMs: 20_000, commentClips: 0, sleep: async (ms) => { clock += ms; } });
    await job.initialize();
    await job.due();
    expect(reads.filter(read => read.path === 'search/posts')).toHaveLength(1);
  });

  it('leaves the current drama due when the window closes before its comments read', async () => {
    clock = Date.parse('2026-12-01T13:59:50.000Z');
    const job = collector({ intervalMs: 20_000, sleep: async (ms) => { clock += ms; } });
    await job.initialize();
    await job.due();
    expect(reads.map(read => read.path)).toEqual(['search/posts']);
    expect(await job.clips('hongguo:1', { readings: 1, comments: 1 })).toMatchObject({ collectedAt: null, clips: [] });
  });

  it('answers the clips and keeps audience notes over the routes, and marks a note older than the comments', async () => {
    const job = collector(); await job.initialize();
    vi.spyOn(console, 'log').mockImplementation(() => {});
    await job.due();
    const repository = new DataRepository(database);
    const member = { id: 'u1', name: '主编Bot', role: 'member' as const };
    const { app } = createApp({ repository, identity: async () => member, douyinClips: job });
    const url = (path: string) => `http://127.0.0.1:4317${path}`;
    const post = (body: unknown) => app.request(url('/api/works/hongguo:1/douyin-audience'), { method: 'POST',
      headers: { 'content-type': 'application/json', origin: 'http://127.0.0.1:4317' }, body: JSON.stringify(body) });
    const read = await app.request(url('/api/works/hongguo:1/douyin-clips?readings=2&comments=1'));
    expect(read.status).toBe(200);
    expect(((await read.json()) as { comments: unknown[] }).comments).toHaveLength(1);
    expect((await app.request(url('/api/works/hongguo:9/douyin-clips'))).status).toBe(404);
    const saved = await post({ text: '爽点在打脸；吐槽男主太蠢。' });
    expect(await saved.json()).toMatchObject({ text: '爽点在打脸；吐槽男主太蠢。', writtenBy: '主编Bot', stale: false });
    expect((await post({ text: '' })).status).toBe(400);
    const { app: off } = createApp({ repository, identity: async () => member });
    expect((await off.request(url('/api/works/hongguo:1/douyin-clips'))).status).toBe(503);
    clock = start + 7 * DAY;
    await job.due();
    expect((await job.clips('hongguo:1', { readings: 1, comments: 1 })).audience).toMatchObject({ stale: false });
    commentId = '9003';
    clock += 7 * DAY;
    await job.due();
    expect((await job.clips('hongguo:1', { readings: 1, comments: 1 })).audience).toMatchObject({ stale: true });
  });
});
