/**
 * The 抖音全部收录 and the 抖音日增榜, built only from what the station already reads on Douyin: the daily topic readings
 * (`douyin_topic_daily`) and the pages members' searches fetched from Douyin. Nothing here sends a Douyin request.
 *
 * A search post that matches a Hongguo drama is recorded under that drama; a post in a series (合集) no Hongguo drama
 * matches is recorded under the series. Each drama keeps the first time either source saw it and one row per Beijing day
 * a search showed it; topic readings keep their own row per day in `douyin_topic_daily`. Nothing is overwritten by a
 * later day.
 */
import type { PGlite } from '@electric-sql/pglite';
import { addDays, beijingDate } from '../shared/board-period.ts';
import type { DouyinPost } from '../shared/douyin-search.ts';
import type { DouyinTopicCheck } from '../shared/hits.ts';
import type { DouyinCollectionPage, DouyinDrama, DouyinDramaDay, DouyinGainBoard, DouyinGainItem, DouyinSeenMix, RankCategory } from '../shared/rank.ts';
import type { Work } from '../shared/types.ts';
import type { DouyinTopicLatest } from './hits/topic-daily.ts';
import { dramaCategory } from './rank-settings.ts';

/** Id prefix of a Douyin series no Hongguo drama matches. */
export const DOUYIN_MIX_PREFIX = 'douyin-mix:';
/** Distinct posts kept per drama and day; a later post that day still updates the day's series episodes. */
const MAX_DAY_POSTS = 500;

interface SeenRow { id: string; title: string; first_seen_at: Date | string; last_seen_at: Date | string; mixes: DouyinSeenMix[]; }
interface SeenDayRow { id: string; day: string; posts: Record<string, number | null>; episodes: number | null; }
interface TopicRow { work_id: string; hashtag_id: string; day: string; view_count: string | number | null; }

const iso = (value: Date | string): string => new Date(value).toISOString();
// SQL bigint values can exceed JS integer precision. Treat those days as missing on both sides of a comparison.
function views(value: string | number | null): number | null {
  const n = value === null ? NaN : Number(value);
  return Number.isSafeInteger(n) && n >= 0 ? n : null;
}

/** One drama of a recorded search page. */
interface Sighting { id: string; title: string; mixes: DouyinSeenMix[]; posts: Record<string, number | null>; episodes: number | null; }

function sightings(posts: readonly DouyinPost[]): Sighting[] {
  const byId = new Map<string, Sighting>();
  for (const post of posts) {
    const id = post.hongguo ? post.hongguo.workId : post.mix ? `${DOUYIN_MIX_PREFIX}${post.mix.id}` : null;
    if (id === null) continue;
    const title = post.hongguo ? post.hongguo.title || post.mix?.name || id : post.mix!.name || post.mix!.id;
    const entry = byId.get(id) ?? { id, title, mixes: [], posts: {}, episodes: null };
    entry.posts[post.id] = post.stats.likes;
    if (post.mix) {
      entry.mixes = mergeMixes(entry.mixes, [{ id: post.mix.id, name: post.mix.name, episodes: post.mix.episodes, author: post.author.name || null }]);
      if (post.mix.episodes !== null) entry.episodes = Math.max(entry.episodes ?? 0, post.mix.episodes);
    }
    byId.set(id, entry);
  }
  return [...byId.values()];
}

/** Unions series by id; a later sighting's name, episode count and author replace earlier ones when known. */
function mergeMixes(earlier: readonly DouyinSeenMix[], later: readonly DouyinSeenMix[]): DouyinSeenMix[] {
  const merged = new Map(earlier.map(mix => [mix.id, mix]));
  for (const mix of later) {
    const known = merged.get(mix.id);
    merged.set(mix.id, known ? { id: mix.id, name: mix.name || known.name, episodes: mix.episodes ?? known.episodes, author: mix.author ?? known.author } : mix);
  }
  return [...merged.values()];
}

function mergePosts(earlier: Record<string, number | null>, later: Record<string, number | null>): Record<string, number | null> {
  const merged = { ...earlier };
  for (const [id, likes] of Object.entries(later)) {
    if (id in merged || Object.keys(merged).length < MAX_DAY_POSTS) merged[id] = likes ?? merged[id] ?? null;
  }
  return merged;
}

function dayPosts(posts: Record<string, number | null>): { posts: number; likes: number | null } {
  const likes = Object.values(posts).filter((value): value is number => value !== null);
  return { posts: Object.keys(posts).length, likes: likes.length ? likes.reduce((sum, value) => sum + value, 0) : null };
}

/** Sources of the collection besides its own tables. */
export interface DouyinCollectionSources {
  /** The last topic check of each drama, for topic names. */
  topics: () => Promise<Map<string, DouyinTopicCheck>>;
  /** The newest reading of each drama's current topic, for the rising flag. */
  latest: () => Promise<DouyinTopicLatest[]>;
  /** Current work records by id; missing ids are left out. */
  works: (ids: readonly string[]) => Promise<ReadonlyMap<string, Work>>;
  now?: () => number;
}

/** A query of the 抖音全部收录. */
export interface DouyinCollectionQuery {
  category?: RankCategory;
  /** First and last Beijing date of first collection, inclusive; either may be omitted. */
  from?: string;
  to?: string;
  q?: string;
  sort?: 'heat' | 'recent' | 'gain';
  page?: number;
  limit?: number;
}

/** The 抖音全部收录, its daily records and the 抖音日增榜. */
export class DouyinCollection {
  readonly #now: () => number;

  /**
   * @param database The station database; `douyin_topic_daily` must exist (`DouyinTopicDaily.initialize`).
   * @param sources Topic checks, rising flags and current works.
   */
  constructor(readonly database: Pick<PGlite, 'query' | 'exec' | 'transaction'>, readonly sources: DouyinCollectionSources) {
    this.#now = sources.now ?? Date.now;
  }

  /** Creates the tables of search sightings. */
  async initialize(): Promise<void> {
    await this.database.exec(`
      CREATE TABLE IF NOT EXISTS douyin_seen (id text PRIMARY KEY, title text NOT NULL, first_seen_at timestamptz NOT NULL,
        last_seen_at timestamptz NOT NULL, mixes jsonb NOT NULL);
      CREATE TABLE IF NOT EXISTS douyin_seen_days (id text NOT NULL, day text NOT NULL, posts jsonb NOT NULL, episodes integer,
        PRIMARY KEY(id, day));
    `);
  }

  /**
   * Records the dramas of one search page Douyin answered. A Hongguo drama absorbs the record of any series it is now
   * known to belong to, keeping the earlier first sighting and the series' days.
   * @param posts The page's posts with their Hongguo matches.
   * @param observedAt When Douyin answered the page.
   * @returns How many dramas the page named.
   */
  async record(posts: readonly DouyinPost[], observedAt: string): Promise<number> {
    const found = sightings(posts);
    if (!found.length) return 0;
    const day = beijingDate(observedAt);
    await this.database.transaction(async transaction => {
      for (const sighting of found) {
        const absorbed = sighting.id.startsWith(DOUYIN_MIX_PREFIX) ? [] : sighting.mixes.map(mix => `${DOUYIN_MIX_PREFIX}${mix.id}`);
        const ids = [sighting.id, ...absorbed];
        const rows = (await transaction.query<SeenRow>('SELECT id,title,first_seen_at,last_seen_at,mixes FROM douyin_seen WHERE id = ANY($1::text[])', [ids])).rows;
        const own = rows.find(row => row.id === sighting.id);
        const times = [...rows.flatMap(row => [iso(row.first_seen_at), iso(row.last_seen_at)]), iso(observedAt)].sort();
        const mixes = mergeMixes(rows.reduce<DouyinSeenMix[]>((all, row) => mergeMixes(all, row.mixes), own?.mixes ?? []), sighting.mixes);
        await transaction.query(`INSERT INTO douyin_seen(id,title,first_seen_at,last_seen_at,mixes) VALUES($1,$2,$3,$4,$5::jsonb)
          ON CONFLICT(id) DO UPDATE SET title=EXCLUDED.title,first_seen_at=EXCLUDED.first_seen_at,last_seen_at=EXCLUDED.last_seen_at,mixes=EXCLUDED.mixes`,
        [sighting.id, sighting.title, times[0], times.at(-1), JSON.stringify(mixes)]);
        const days = (await transaction.query<SeenDayRow>('SELECT id,day,posts,episodes FROM douyin_seen_days WHERE id = ANY($1::text[])', [ids])).rows;
        const merged = new Map<string, { posts: Record<string, number | null>; episodes: number | null }>();
        for (const row of [...days, { id: sighting.id, day, posts: sighting.posts, episodes: sighting.episodes }]) {
          const known = merged.get(row.day);
          merged.set(row.day, known ? { posts: mergePosts(known.posts, row.posts),
            episodes: row.episodes === null ? known.episodes : Math.max(known.episodes ?? 0, row.episodes) } : { posts: { ...row.posts }, episodes: row.episodes });
        }
        for (const [date, value] of merged) {
          await transaction.query(`INSERT INTO douyin_seen_days(id,day,posts,episodes) VALUES($1,$2,$3::jsonb,$4)
            ON CONFLICT(id,day) DO UPDATE SET posts=EXCLUDED.posts,episodes=EXCLUDED.episodes`, [sighting.id, date, JSON.stringify(value.posts), value.episodes]);
        }
        const gone = rows.map(row => row.id).filter(id => id !== sighting.id);
        if (gone.length) {
          await transaction.query('DELETE FROM douyin_seen_days WHERE id = ANY($1::text[])', [gone]);
          await transaction.query('DELETE FROM douyin_seen WHERE id = ANY($1::text[])', [gone]);
        }
      }
    });
    return found.length;
  }

  /** Every collected drama, unpaged and unsorted. */
  async #dramas(): Promise<DouyinDrama[]> {
    const seen = (await this.database.query<SeenRow>('SELECT id,title,first_seen_at,last_seen_at,mixes FROM douyin_seen')).rows;
    const lastSearch = new Map((await this.database.query<SeenDayRow>('SELECT DISTINCT ON (id) id,day,posts,episodes FROM douyin_seen_days ORDER BY id, day DESC')).rows
      .map(row => [row.id, row]));
    const firstReadings = new Map((await this.database.query<{ work_id: string; first_at: Date | string; last_day: string }>(
      'SELECT work_id, min(measured_at) AS first_at, max(day) AS last_day FROM douyin_topic_daily GROUP BY work_id')).rows.map(row => [row.work_id, row]));
    const lastReadings = new Map((await this.database.query<TopicRow & { previous: string | number | null }>(`
      SELECT DISTINCT ON (t.work_id) t.work_id, t.hashtag_id, t.day, t.view_count,
        (SELECT p.view_count FROM douyin_topic_daily p WHERE p.work_id=t.work_id AND p.hashtag_id=t.hashtag_id
          AND p.day=to_char(to_date(t.day,'YYYY-MM-DD') - 1,'YYYY-MM-DD')) AS previous
      FROM douyin_topic_daily t ORDER BY t.work_id, t.day DESC`)).rows.map(row => [row.work_id, row]));
    const ids = [...new Set([...seen.map(row => row.id), ...firstReadings.keys()])];
    const [works, topics, latest] = await Promise.all([this.sources.works(ids.filter(id => !id.startsWith(DOUYIN_MIX_PREFIX))), this.sources.topics(), this.sources.latest()]);
    const rising = new Map(latest.map(item => [`${item.workId}\u0000${item.hashtagId}`, item.rising]));
    const seenById = new Map(seen.map(row => [row.id, row]));
    return ids.map((id): DouyinDrama => {
      const row = seenById.get(id), first = firstReadings.get(id), last = lastReadings.get(id), search = lastSearch.get(id);
      const work = works.get(id) ?? null;
      const firsts = [row ? iso(row.first_seen_at) : null, first ? iso(first.first_at) : null].filter((value): value is string => value !== null).sort();
      const lastDays = [row ? beijingDate(iso(row.last_seen_at)) : null, first?.last_day ?? null].filter((value): value is string => value !== null).sort();
      const topicName = last && topics.get(id)?.hashtagId === last.hashtag_id ? topics.get(id)?.topicName ?? null : null;
      const lastViews = last ? views(last.view_count) : null, previous = last ? views(last.previous) : null;
      return {
        id, title: work?.title ?? row?.title ?? id, category: work ? dramaCategory(work) : null,
        firstCollectedAt: firsts[0]!, lastSeenDate: lastDays.at(-1)!,
        sources: [...first ? ['topic' as const] : [], ...row ? ['search' as const] : []],
        work,
        topic: last ? { hashtagId: last.hashtag_id, name: topicName, views: lastViews, day: last.day,
          gain: lastViews !== null && previous !== null ? lastViews - previous : null, rising: rising.get(`${id}\u0000${last.hashtag_id}`) ?? false } : null,
        mixes: row?.mixes ?? [],
        search: search ? { day: search.day, ...dayPosts(search.posts) } : null,
      };
    });
  }

  /**
   * One page of the 抖音全部收录.
   * @param query 大类, first-collection dates, words, order and page.
   * @returns The page; `heat` orders by the latest topic play count, `recent` by first collection, `gain` by the latest daily gain.
   *   Each row's play count is from its own `topic.day`; `latestReadingDay` is the newest day any topic was read.
   */
  async list(query: DouyinCollectionQuery = {}): Promise<DouyinCollectionPage> {
    const words = query.q?.trim().toLocaleLowerCase();
    const items = (await this.#dramas()).filter(drama => {
      const collected = beijingDate(drama.firstCollectedAt);
      return (!query.category || drama.category === query.category) && (!query.from || collected >= query.from) && (!query.to || collected <= query.to)
        && (!words || [drama.title, drama.topic?.name ?? '', ...drama.mixes.map(mix => mix.name)].join(' ').toLocaleLowerCase().includes(words));
    });
    const sort = query.sort ?? 'heat';
    items.sort((a, b) => (sort === 'recent' ? b.firstCollectedAt.localeCompare(a.firstCollectedAt)
      : sort === 'gain' ? (b.topic?.gain ?? -Infinity) - (a.topic?.gain ?? -Infinity)
        : (b.topic?.views ?? -Infinity) - (a.topic?.views ?? -Infinity)) || a.id.localeCompare(b.id));
    const page = query.page ?? 1, limit = query.limit ?? 20;
    const latestReadingDay = (await this.database.query<{ day: string | null }>('SELECT max(day) AS day FROM douyin_topic_daily')).rows[0]?.day ?? null;
    return { items: items.slice((page - 1) * limit, page * limit), total: items.length, page, limit, latestReadingDay };
  }

  /**
   * One collected drama day by day, oldest first; a day neither source saw it has no row.
   * @param id Drama id from the collection.
   * @param days How many days back from today, 1–365.
   * @returns The days, or null when the collection does not hold the drama.
   */
  async days(id: string, days: number): Promise<DouyinDramaDay[] | null> {
    const since = beijingDate(new Date(this.#now() - (days - 1) * 86_400_000).toISOString());
    const known = await this.database.query<{ found: number }>(`SELECT 1 AS found FROM douyin_seen WHERE id=$1
      UNION ALL SELECT 1 FROM douyin_topic_daily WHERE work_id=$1 LIMIT 1`, [id]);
    if (!known.rows.length) return null;
    const topic = (await this.database.query<TopicRow>('SELECT work_id,hashtag_id,day,view_count FROM douyin_topic_daily WHERE work_id=$1 AND day>=$2 ORDER BY day',
      [id, addDays(since, -1)])).rows;
    const byDay = new Map(topic.map(row => [`${row.hashtag_id}\u0000${row.day}`, views(row.view_count)]));
    const rows = new Map<string, DouyinDramaDay>();
    const entry = (day: string) => rows.get(day) ?? { day, views: null, gain: null, posts: null, likes: null, episodes: null };
    for (const row of topic.filter(item => item.day >= since)) {
      const today = views(row.view_count), before = byDay.get(`${row.hashtag_id}\u0000${addDays(row.day, -1)}`);
      rows.set(row.day, { ...entry(row.day), views: today, gain: today !== null && before !== undefined && before !== null ? today - before : null });
    }
    for (const row of (await this.database.query<SeenDayRow>('SELECT id,day,posts,episodes FROM douyin_seen_days WHERE id=$1 AND day>=$2', [id, since])).rows) {
      rows.set(row.day, { ...entry(row.day), ...dayPosts(row.posts), episodes: row.episodes });
    }
    return [...rows.values()].sort((a, b) => a.day.localeCompare(b.day));
  }

  /**
   * The 抖音日增榜 over a day or an inclusive range, optionally one 大类.
   * @param query `from` and `to` (both or neither; neither is the latest day with readings) and the 大类.
   * @returns The board, or null when no topic has ever been read.
   */
  async gainBoard(query: { from?: string; to?: string; category?: RankCategory } = {}): Promise<DouyinGainBoard | null> {
    let { from, to } = query;
    if (from === undefined || to === undefined) {
      const latest = (await this.database.query<{ day: string | null }>('SELECT max(day) AS day FROM douyin_topic_daily')).rows[0]?.day;
      if (!latest) return null;
      from = to = latest;
    }
    const single = from === to;
    const start = single ? addDays(from, -2) : addDays(from, -1);
    const rows = (await this.database.query<TopicRow>('SELECT work_id,hashtag_id,day,view_count FROM douyin_topic_daily WHERE day>=$1 AND day<=$2 ORDER BY work_id, day',
      [start, to])).rows;
    const [works, topics, latest] = await Promise.all([this.sources.works([...new Set(rows.map(row => row.work_id))]), this.sources.topics(), this.sources.latest()]);
    const category = query.category;
    const kept = rows.filter(row => {
      const work = works.get(row.work_id);
      return work !== undefined && (!category || dramaCategory(work) === category);
    });
    const rising = new Map(latest.map(item => [`${item.workId}\u0000${item.hashtagId}`, item.rising]));
    const board = (first: string, last: string): DouyinGainItem[] => {
      const reading = new Map(kept.map(row => [`${row.work_id}\u0000${row.hashtag_id}\u0000${row.day}`, views(row.view_count)]));
      const totals = new Map<string, { gain: number; gainDays: number; last: TopicRow }>();
      for (const row of kept) {
        if (row.day < first || row.day > last) continue;
        const total = totals.get(row.work_id) ?? { gain: 0, gainDays: 0, last: row };
        total.last = row;
        const today = views(row.view_count), before = reading.get(`${row.work_id}\u0000${row.hashtag_id}\u0000${addDays(row.day, -1)}`);
        if (today !== null && before !== undefined && before !== null) { total.gain += today - before; total.gainDays++; }
        totals.set(row.work_id, total);
      }
      const ordered = [...totals.entries()].filter(([, total]) => total.gainDays > 0).sort(([a, x], [b, y]) => y.gain - x.gain || a.localeCompare(b));
      const items: DouyinGainItem[] = [];
      ordered.forEach(([workId, total], index) => {
        const check = topics.get(workId);
        items.push({ position: index > 0 && ordered[index - 1]![1].gain === total.gain ? items[index - 1]!.position : index + 1,
          work: works.get(workId)!, topic: { hashtagId: total.last.hashtag_id, name: check?.hashtagId === total.last.hashtag_id ? check.topicName : null },
          gain: total.gain, gainDays: total.gainDays, views: views(total.last.view_count), viewsDay: total.last.day,
          rising: rising.get(`${workId}\u0000${total.last.hashtag_id}`) ?? false, rankChange: null });
      });
      return items;
    };
    const items = board(from, to);
    const days = [...new Set(rows.filter(row => row.day >= from && row.day <= to).map(row => row.day))].sort();
    const previousDay = addDays(from, -1);
    // A reading alone does not establish a previous ranking (the day before it may be missing).
    const before = new Map((single ? board(previousDay, previousDay) : []).map(item => [item.work.id, item.position]));
    const previous = before.size ? previousDay : null;
    if (previous) {
      for (const item of items) {
        const position = before.get(item.work.id);
        item.rankChange = position === undefined ? null : position - item.position;
      }
    }
    return { from, to, days, previous, category: category ?? null, items };
  }
}
