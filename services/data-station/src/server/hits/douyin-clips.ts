/**
 * Douyin clips and their hot comments for the candidate and reserve dramas (the owner's call, 12-01): the clips other
 * accounts cut from a drama, found by searching its title, with their numbers kept as a history, and one page of hot
 * comments under the most-liked clips. Readings are only ever appended, so trends stay visible; every reading is also
 * archived to TOS as JSON Lines and kept there for good. No video is downloaded, and nothing names a commenter: comment
 * text keeps no `@` handle and no author field is stored. A clip's author is its public nickname only.
 *
 * A drama is due the day it first appears, every `hotEveryDays` while its Douyin topic is over the gain line or rising,
 * and every `otherEveryDays` otherwise. Collection runs only between `startHour` and `endHour` Beijing time, spaced
 * `intervalMs` apart, after the 06:00 topic reading has had the morning; searches go through the same accounts, pauses
 * and search budget as members' searches, and a refusal that holds for every account stops the round until
 * `retryMs` later.
 */
import { createHash } from 'node:crypto';
import type { PGlite } from '@electric-sql/pglite';
import { z } from 'zod';
import type { DouyinTopicCheck } from '../../shared/hits.ts';
import { DouyinSearchError, douyinPost, titleKey, type DtkReader } from '../douyin-search.ts';
import type { DouyinTopicLatest } from './topic-daily.ts';

const DAY_MS = 86_400_000;
const BEIJING_MS = 8 * 3_600_000;
const PLATFORM = 'douyin';
/** Refusals that hold for every later read of the round. */
const STOPPING = new Set(['SEARCH_PAUSED', 'SEARCH_BUDGET', 'SEARCH_STOPPED', 'SEARCH_IDENTITY_EXPIRED', 'SEARCH_IDENTITY_INVALID']);
/** A title shorter than this, once normalized, matches a clip only through its topic or its series name. */
const TITLE_MATCH_MIN = 4;
const ARCHIVE_KEY = 'douyin_clips_archived_through_v1';

/** How a clip was tied to its drama. */
export type ClipMatch = 'topic' | 'series' | 'title';

/** Deployment settings of the collection. */
export interface DouyinClipOptions {
  /** Beijing hour from which collection may run, and the hour it stops. */
  startHour: number;
  endHour: number;
  /** Spacing between two platform reads, in milliseconds. */
  intervalMs: number;
  /** Search results read per drama. */
  searchCount: number;
  /** Most-liked clips whose hot comments are read, and comments per clip. */
  commentClips: number;
  commentCount: number;
  /** Days between two collections of a hot drama and of any other drama. */
  hotEveryDays: number;
  otherEveryDays: number;
  /** Daily topic gain at or above which a drama is hot. */
  gainLine: number;
  /** Wait after a round a refusal stopped; default 30 minutes. */
  retryMs?: number;
  now?: () => number;
  sleep?: (ms: number, signal: AbortSignal) => Promise<void>;
}

/** Where readings are archived for good; one call stores one object and never replaces one. */
export interface ClipArchive {
  put(key: string, body: string, signal: AbortSignal): Promise<void>;
}

/** One clip with its newest numbers and its recent readings. */
export interface ClipView {
  platform: string;
  clipId: string;
  url: string;
  title: string;
  authorName: string;
  publishedAt: string | null;
  durationMs: number | null;
  coverUrl: string | null;
  matchedBy: ClipMatch;
  firstSeenAt: string;
  latest: ClipReading | null;
  /** Readings newest first, at most the requested number. */
  history: ClipReading[];
}

/** One reading of a clip's numbers. */
export interface ClipReading {
  measuredAt: string;
  likes: number | null;
  comments: number | null;
  shares: number | null;
  saves: number | null;
}

/** One hot comment as last read. */
export interface ClipComment {
  clipId: string;
  text: string;
  likes: number | null;
  replies: number | null;
  postedAt: string | null;
  measuredAt: string;
}

/** A Bot's short summary of what the audience says about one drama. */
export interface AudienceNote {
  text: string;
  writtenBy: string;
  writtenAt: string;
  /** Comments newer than the note exist. */
  stale: boolean;
}

/** One drama's clips, comments and audience note. */
export interface DramaClips {
  workId: string;
  collectedAt: string | null;
  nextDueAt: string | null;
  note: string | null;
  clips: ClipView[];
  comments: ClipComment[];
  audience: AudienceNote | null;
}

/** How the last round went. */
export interface ClipRoundStatus {
  startedAt: string | null;
  finishedAt: string | null;
  collected: number;
  failed: number;
  stoppedBecause: string | null;
}

const EMPTY_ROUND: ClipRoundStatus = { startedAt: null, finishedAt: null, collected: 0, failed: 0, stoppedBecause: null };
const ROUND_KEY = 'douyin_clips_round_v1';
const roundSchema = z.object({ startedAt: z.string().nullable(), finishedAt: z.string().nullable(), collected: z.number().int(),
  failed: z.number().int(), stoppedBecause: z.string().nullable() }).strict();

const record = (value: unknown): Record<string, unknown> => value && typeof value === 'object' ? value as Record<string, unknown> : {};
const count = (value: unknown): number | null => typeof value === 'number' && Number.isFinite(value) && value >= 0 ? Math.round(value) : null;
const iso = (value: Date | string | null | undefined): string | null => value === null || value === undefined ? null : new Date(value).toISOString();

const sleeping = (ms: number, signal: AbortSignal) => new Promise<void>((resolve, reject) => {
  if (signal.aborted) { reject(signal.reason); return; }
  const timer = setTimeout(() => { signal.removeEventListener('abort', stop); resolve(); }, ms);
  const stop = () => { clearTimeout(timer); reject(signal.reason); };
  signal.addEventListener('abort', stop, { once: true });
});

/**
 * Comment text as stored: `@handle` mentions masked, whitespace collapsed, at most 500 characters.
 * @param text - The comment as Douyin returned it.
 * @returns Text naming no user.
 */
export function cleanComment(text: string): string {
  return text.replace(/@[^\s@，。,.!?！？:：]+/gu, '@…').replace(/\s+/gu, ' ').trim().slice(0, 500);
}

/**
 * Whether a search result is a clip of this drama, and by which rule: it carries the drama's Douyin topic, it belongs
 * to a series of the same name, or its title and caption contain the whole title (only for titles of at least four
 * characters, since a short title such as 千金谋 also appears in unrelated captions).
 * @param item - One DTK search item, requested with `include_raw`.
 * @param title - The drama's title.
 * @param hashtagId - The drama's known topic id, if any.
 * @returns The rule that matched, or null.
 */
export function matchClip(item: unknown, title: string, hashtagId: string | null): ClipMatch | null {
  const post = douyinPost(item);
  if (!post) return null;
  const wanted = titleKey(title);
  const extra = record(record(item).raw).text_extra;
  if (hashtagId && Array.isArray(extra) && extra.some(tag => String(record(tag).hashtag_id ?? '') === hashtagId)) return 'topic';
  if (post.mix && wanted !== '' && titleKey(post.mix.name) === wanted) return 'series';
  if (wanted.length >= TITLE_MATCH_MIN && titleKey(`${post.title} ${post.description}`).includes(wanted)) return 'title';
  return null;
}

/** Collects, keeps and answers Douyin clips and comments per drama. */
export class DouyinClipCollector {
  readonly #now: () => number;
  readonly #sleep: (ms: number, signal: AbortSignal) => Promise<void>;
  #timer: ReturnType<typeof setInterval> | null = null;
  #running: Promise<boolean> | null = null;
  readonly #stop = new AbortController();

  /**
   * @param database - The station's PGlite database.
   * @param topics - The topic check of each candidate and reserve drama: the population, its search words and topic id.
   * @param latest - The newest daily topic reading of each drama, for the hot rule.
   * @param reader - The paced DTK reader; searches spend the shared search budget.
   * @param options - Hours, spacing, counts, cadence and test clocks.
   * @param archive - Where readings are archived; absent keeps them in the database only.
   */
  constructor(readonly database: Pick<PGlite, 'query' | 'exec' | 'transaction'>, readonly topics: () => Promise<Map<string, DouyinTopicCheck>>,
    readonly latest: () => Promise<DouyinTopicLatest[]>, readonly reader: Pick<DtkReader, 'read'>, readonly options: DouyinClipOptions,
    readonly archive?: ClipArchive) {
    z.object({ startHour: z.number().int().min(0).max(23), endHour: z.number().int().min(1).max(24), intervalMs: z.number().int().min(0).max(600_000),
      searchCount: z.number().int().min(1).max(50), commentClips: z.number().int().min(0).max(10), commentCount: z.number().int().min(1).max(50),
      hotEveryDays: z.number().int().min(1).max(60), otherEveryDays: z.number().int().min(1).max(90), gainLine: z.number().min(0) })
      .refine(value => value.startHour < value.endHour, 'startHour must be before endHour').parse(options);
    this.#now = options.now ?? Date.now;
    this.#sleep = options.sleep ?? sleeping;
  }

  /** Creates the tables. Readings and comments are append-only. */
  async initialize(): Promise<void> {
    await this.database.exec(`
      CREATE TABLE IF NOT EXISTS clip_posts (platform text NOT NULL, work_id text NOT NULL REFERENCES works(id), clip_id text NOT NULL,
        url text NOT NULL, title text NOT NULL, author_name text NOT NULL, published_at text, duration_ms bigint, cover_url text,
        matched_by text NOT NULL, first_seen_at timestamptz NOT NULL, last_seen_at timestamptz NOT NULL, PRIMARY KEY(platform, work_id, clip_id));
      CREATE TABLE IF NOT EXISTS clip_readings (platform text NOT NULL, work_id text NOT NULL, clip_id text NOT NULL, measured_at timestamptz NOT NULL,
        likes bigint, comments bigint, shares bigint, saves bigint, PRIMARY KEY(platform, work_id, clip_id, measured_at));
      CREATE TABLE IF NOT EXISTS clip_comments (platform text NOT NULL, work_id text NOT NULL, clip_id text NOT NULL, comment_id text NOT NULL,
        text text NOT NULL, likes bigint, replies bigint, posted_at text, measured_at timestamptz NOT NULL,
        PRIMARY KEY(platform, work_id, clip_id, comment_id, measured_at));
      CREATE TABLE IF NOT EXISTS clip_work_state (work_id text PRIMARY KEY REFERENCES works(id), collected_at timestamptz,
        next_due_at timestamptz NOT NULL, note text);
      CREATE TABLE IF NOT EXISTS clip_audience_notes (work_id text NOT NULL REFERENCES works(id), written_at timestamptz NOT NULL,
        written_by text NOT NULL, text text NOT NULL, PRIMARY KEY(work_id, written_at));
      CREATE INDEX IF NOT EXISTS clip_readings_measured ON clip_readings(measured_at);
      CREATE INDEX IF NOT EXISTS clip_comments_measured ON clip_comments(measured_at);`);
  }

  /** How the last round went. */
  async status(): Promise<ClipRoundStatus> {
    const value = (await this.database.query<{ value: unknown }>('SELECT value FROM data_settings WHERE key=$1', [ROUND_KEY])).rows[0]?.value;
    const parsed = roundSchema.safeParse(value);
    return parsed.success ? parsed.data : EMPTY_ROUND;
  }

  async #setting(key: string, value: unknown): Promise<void> {
    await this.database.query('INSERT INTO data_settings(key,value) VALUES($1,$2::jsonb) ON CONFLICT(key) DO UPDATE SET value=EXCLUDED.value',
      [key, JSON.stringify(value)]);
  }

  /** Checks every minute whether a round is due, inside the collection hours. */
  start(): void {
    if (this.#timer || this.#stop.signal.aborted) return;
    const check = () => { void this.due().catch((error: unknown) => {
      console.error('[muse-data-web] douyin clips round failed:', error instanceof Error ? error.message : 'Error');
    }); };
    this.#timer = setInterval(check, 60_000);
    this.#timer.unref();
    check();
  }

  /** Stops the schedule and any round in progress, and waits for it. */
  async dispose(): Promise<void> {
    if (this.#timer) clearInterval(this.#timer);
    this.#stop.abort(new Error('Douyin clips collection stopped'));
    await this.#running?.catch(() => undefined);
  }

  /**
   * Starts a round when it is collection time, no round is running, and the last round was not stopped by a refusal
   * less than `retryMs` ago.
   * @returns Whether a round started.
   */
  async due(): Promise<boolean> {
    if (this.#running || this.#stop.signal.aborted || !this.#withinHours()) return false;
    this.#running = this.#runDue();
    try { return await this.#running; }
    finally { this.#running = null; }
  }

  #withinHours(): boolean {
    const hour = new Date(this.#now() + BEIJING_MS).getUTCHours();
    return hour >= this.options.startHour && hour < this.options.endHour;
  }

  async #runDue(): Promise<boolean> {
    const now = this.#now();
    const last = await this.status();
    if (last.stoppedBecause !== null && now - Date.parse(last.finishedAt ?? '') < (this.options.retryMs ?? 30 * 60_000)) return false;
    const works = await this.dueWorks();
    if (works.length === 0 || this.#stop.signal.aborted || !this.#withinHours()) return false;
    await this.#round(works);
    return true;
  }

  /**
   * Dramas due now, hot ones and never-collected ones first.
   * @returns Work ids with their topic checks.
   */
  async dueWorks(): Promise<[string, DouyinTopicCheck][]> {
    const topics = [...(await this.topics()).entries()].filter(([, check]) => check.keyword.trim() !== '');
    if (topics.length === 0) return [];
    const state = new Map((await this.database.query<{ work_id: string; next_due_at: Date | string }>(
      'SELECT work_id,next_due_at FROM clip_work_state WHERE work_id = ANY($1)', [topics.map(([id]) => id)])).rows
      .map(row => [row.work_id, Date.parse(iso(row.next_due_at) ?? '')]));
    const hot = await this.#hot();
    const now = this.#now();
    return topics.filter(([id]) => !((state.get(id) ?? 0) > now))
      .sort(([a], [b]) => Number(state.has(a)) - Number(state.has(b)) || Number(hot.has(b)) - Number(hot.has(a)) || a.localeCompare(b));
  }

  async #hot(): Promise<Set<string>> {
    return new Set((await this.latest()).filter(item => item.rising || (item.gain ?? -1) >= this.options.gainLine).map(item => item.workId));
  }

  async #round(works: readonly [string, DouyinTopicCheck][]): Promise<void> {
    const status: ClipRoundStatus = { startedAt: new Date(this.#now()).toISOString(), finishedAt: null, collected: 0, failed: 0, stoppedBecause: null };
    await this.#setting(ROUND_KEY, status);
    const hot = await this.#hot();
    for (const [index, [workId, check]] of works.entries()) {
      if (!this.#withinHours()) break;
      if (index) await this.#sleep(this.options.intervalMs, this.#stop.signal);
      if (!this.#withinHours()) break;
      try {
        if (!await this.#collect(workId, check, hot.has(workId))) break;
        status.collected++;
      } catch (error) {
        if (this.#stop.signal.aborted) throw error;
        if (error instanceof DouyinSearchError && error.code !== undefined && STOPPING.has(error.code)) { status.stoppedBecause = error.message; break; }
        status.failed++;
        // A failed drama is tried again in an hour rather than at once, so one bad title cannot hold the round.
        await this.database.query(`INSERT INTO clip_work_state(work_id,collected_at,next_due_at,note) VALUES($1,NULL,$2,$3)
          ON CONFLICT(work_id) DO UPDATE SET next_due_at=EXCLUDED.next_due_at, note=EXCLUDED.note`,
        [workId, new Date(this.#now() + 3_600_000).toISOString(), error instanceof Error ? error.message.slice(0, 200) : '读取失败']);
        console.error(`[muse-data-web] douyin clips failed (${workId}):`, error instanceof Error ? `${error.name}: ${error.message.slice(0, 200)}` : 'Error');
      }
    }
    status.finishedAt = new Date(this.#now()).toISOString();
    await this.#setting(ROUND_KEY, status);
    try { await this.archiveNew(); }
    catch (error) { console.error('[muse-data-web] douyin clips archive failed:', error instanceof Error ? error.message.slice(0, 200) : 'Error'); }
    console.log(`[muse-data-web] douyin clips round: collected ${status.collected}, failed ${status.failed}${status.stoppedBecause ? `, stopped: ${status.stoppedBecause}` : ''}`);
  }

  /**
   * Collects one drama: one search page, the clips it matches with their numbers, and hot comments under the most-liked
   * clips. Commits the new readings, comments and collection time together after the reads succeed.
   * @param workId - The drama.
   * @param check - Its topic check, holding the search words and the topic id.
   * @param hot - Whether the drama is hot, which sets when it is due next.
   * @returns Whether the drama was collected. An ended collection window leaves it due.
   */
  async #collect(workId: string, check: DouyinTopicCheck, hot: boolean): Promise<boolean> {
    const signal = this.#stop.signal;
    signal.throwIfAborted();
    const page = record(await this.reader.read('search/posts', { keyword: check.keyword, count: String(this.options.searchCount), include_raw: 'true' }));
    const items = Array.isArray(page.items) ? page.items : [];
    const at = new Date(this.#now()).toISOString();
    const matched: { post: NonNullable<ReturnType<typeof douyinPost>>; how: ClipMatch }[] = [];
    for (const item of items) {
      const how = matchClip(item, check.keyword, check.hashtagId);
      const post = how ? douyinPost(item) : null;
      if (!how || !post) continue;
      matched.push({ post, how });
    }
    const commentsToSave: (ClipComment & { commentId: string })[] = [];
    const top = matched.toSorted((a, b) => (b.post.stats.likes ?? -1) - (a.post.stats.likes ?? -1)).slice(0, this.options.commentClips);
    for (const { post } of top) {
      await this.#sleep(this.options.intervalMs, signal);
      if (!this.#withinHours()) return false;
      const comments = record(await this.reader.read('video/comments', { aweme_id: post.id, count: String(this.options.commentCount) }));
      for (const comment of Array.isArray(comments.items) ? comments.items : []) {
        const item = record(comment);
        const text = typeof item.text === 'string' ? cleanComment(item.text) : '';
        if (text === '' || item.parent_id) continue;
        // Douyin's comment id identifies the comment, not its writer; it is kept only to follow one comment's likes.
        const commentId = typeof item.comment_id === 'string' && /^\d{1,32}$/.test(item.comment_id) ? item.comment_id
          : createHash('sha256').update(`${post.id}\n${text}`).digest('hex').slice(0, 32);
        commentsToSave.push({ clipId: post.id, commentId, text, likes: count(item.digg_count), replies: count(item.reply_count),
          postedAt: typeof item.created_at === 'string' ? item.created_at : null, measuredAt: at });
      }
    }
    const next = new Date(this.#now() + (hot ? this.options.hotEveryDays : this.options.otherEveryDays) * DAY_MS).toISOString();
    await this.database.transaction(async tx => {
      signal.throwIfAborted();
      for (const { post, how } of matched) {
        await tx.query(`INSERT INTO clip_posts(platform,work_id,clip_id,url,title,author_name,published_at,duration_ms,cover_url,matched_by,first_seen_at,last_seen_at)
          VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$11) ON CONFLICT(platform,work_id,clip_id) DO UPDATE SET url=EXCLUDED.url,title=EXCLUDED.title,
          author_name=EXCLUDED.author_name,published_at=COALESCE(EXCLUDED.published_at,clip_posts.published_at),duration_ms=COALESCE(EXCLUDED.duration_ms,clip_posts.duration_ms),
          cover_url=EXCLUDED.cover_url,last_seen_at=EXCLUDED.last_seen_at`,
        [PLATFORM, workId, post.id, post.url, post.title || post.description.slice(0, 200), post.author.name, post.createdAt, post.durationMs, post.coverUrl, how, at]);
        await tx.query(`INSERT INTO clip_readings(platform,work_id,clip_id,measured_at,likes,comments,shares,saves) VALUES($1,$2,$3,$4,$5,$6,$7,$8)
          ON CONFLICT DO NOTHING`, [PLATFORM, workId, post.id, at, post.stats.likes, post.stats.comments, post.stats.shares, post.stats.saves]);
      }
      for (const comment of commentsToSave) {
        await tx.query(`INSERT INTO clip_comments(platform,work_id,clip_id,comment_id,text,likes,replies,posted_at,measured_at)
          VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9) ON CONFLICT DO NOTHING`,
        [PLATFORM, workId, comment.clipId, comment.commentId, comment.text, comment.likes, comment.replies, comment.postedAt, comment.measuredAt]);
      }
      await tx.query(`INSERT INTO clip_work_state(work_id,collected_at,next_due_at,note) VALUES($1,$2,$3,$4)
        ON CONFLICT(work_id) DO UPDATE SET collected_at=EXCLUDED.collected_at,next_due_at=EXCLUDED.next_due_at,note=EXCLUDED.note`,
      [workId, at, next, matched.length === 0 ? '搜索结果里没有认得出的切片' : null]);
      signal.throwIfAborted();
    });
    return true;
  }

  /**
   * Archives every reading and comment newer than the last archive as one JSON Lines object per Beijing day, then
   * moves the mark forward; a failed upload leaves the mark, so the next round archives the same rows again under a
   * new key.
   */
  async archiveNew(): Promise<void> {
    if (!this.archive) return;
    const mark = (await this.database.query<{ value: unknown }>('SELECT value FROM data_settings WHERE key=$1', [ARCHIVE_KEY])).rows[0]?.value;
    const since = typeof mark === 'string' ? mark : '1970-01-01T00:00:00.000Z';
    const until = new Date(this.#now()).toISOString();
    const readings = (await this.database.query<Record<string, unknown>>(`SELECT r.platform,r.work_id,r.clip_id,r.measured_at,r.likes,r.comments,r.shares,r.saves,
      p.url,p.title,p.author_name,p.published_at,p.duration_ms,p.matched_by FROM clip_readings r JOIN clip_posts p USING(platform,work_id,clip_id)
      WHERE r.measured_at > $1 AND r.measured_at <= $2 ORDER BY r.measured_at`, [since, until])).rows;
    const comments = (await this.database.query<Record<string, unknown>>(`SELECT platform,work_id,clip_id,comment_id,text,likes,replies,posted_at,measured_at
      FROM clip_comments WHERE measured_at > $1 AND measured_at <= $2 ORDER BY measured_at`, [since, until])).rows;
    const lines = new Map<string, string[]>();
    const add = (row: Record<string, unknown>, type: 'clip' | 'comment') => {
      const measured = iso(row.measured_at as Date | string)!;
      const day = new Date(Date.parse(measured) + BEIJING_MS).toISOString().slice(0, 10);
      const numeric = Object.fromEntries(Object.entries(row).map(([key, value]) => [key, typeof value === 'bigint' ? Number(value) : value]));
      lines.set(day, [...lines.get(day) ?? [], JSON.stringify({ type, ...numeric, measured_at: measured })]);
    };
    for (const row of readings) add(row, 'clip');
    for (const row of comments) add(row, 'comment');
    const stamp = until.replace(/[-:]/g, '').replace(/\.\d+Z$/, 'Z');
    for (const [day, list] of lines) {
      const [year, month, date] = day.split('-');
      await this.archive.put(`data-station/douyin-clips/${year}/${month}/${date}/${stamp}.jsonl`, `${list.join('\n')}\n`, this.#stop.signal);
    }
    await this.#setting(ARCHIVE_KEY, until);
  }

  /**
   * One drama's clips, newest readings, hot comments and audience note.
   * @param workId - The drama.
   * @param options - Readings per clip and comments returned, most-liked first.
   * @returns What the station holds; empty lists before the first collection.
   */
  async clips(workId: string, options: { readings: number; comments: number }): Promise<DramaClips> {
    const state = (await this.database.query<{ collected_at: Date | string | null; next_due_at: Date | string; note: string | null }>(
      'SELECT collected_at,next_due_at,note FROM clip_work_state WHERE work_id=$1', [workId])).rows[0];
    const posts = (await this.database.query<{ platform: string; clip_id: string; url: string; title: string; author_name: string; published_at: string | null;
      duration_ms: string | number | null; cover_url: string | null; matched_by: ClipMatch; first_seen_at: Date | string }>(
      'SELECT platform,clip_id,url,title,author_name,published_at,duration_ms,cover_url,matched_by,first_seen_at FROM clip_posts WHERE work_id=$1', [workId])).rows;
    const readings = (await this.database.query<{ platform: string; clip_id: string; measured_at: Date | string; likes: unknown; comments: unknown; shares: unknown; saves: unknown }>(
      `SELECT platform,clip_id,measured_at,likes,comments,shares,saves FROM (SELECT *, row_number() OVER (PARTITION BY platform,clip_id ORDER BY measured_at DESC) AS n
       FROM clip_readings WHERE work_id=$1) ranked WHERE n <= $2 ORDER BY measured_at DESC`, [workId, options.readings])).rows;
    const byClip = new Map<string, ClipReading[]>();
    for (const row of readings) {
      byClip.set(`${row.platform}/${row.clip_id}`, [...byClip.get(`${row.platform}/${row.clip_id}`) ?? [], { measuredAt: iso(row.measured_at)!,
        likes: count(Number(row.likes ?? NaN)), comments: count(Number(row.comments ?? NaN)), shares: count(Number(row.shares ?? NaN)), saves: count(Number(row.saves ?? NaN)) }]);
    }
    const clips: ClipView[] = posts.map((post) => {
      const history = byClip.get(`${post.platform}/${post.clip_id}`) ?? [];
      return { platform: post.platform, clipId: post.clip_id, url: post.url, title: post.title, authorName: post.author_name, publishedAt: post.published_at,
        durationMs: post.duration_ms === null ? null : Number(post.duration_ms), coverUrl: post.cover_url, matchedBy: post.matched_by,
        firstSeenAt: iso(post.first_seen_at)!, latest: history[0] ?? null, history };
    }).sort((a, b) => (b.latest?.likes ?? -1) - (a.latest?.likes ?? -1));
    const comments = (await this.database.query<{ clip_id: string; text: string; likes: unknown; replies: unknown; posted_at: string | null; measured_at: Date | string }>(
      `SELECT clip_id,text,likes,replies,posted_at,measured_at FROM (SELECT *, row_number() OVER (PARTITION BY platform,clip_id,comment_id ORDER BY measured_at DESC) AS n
       FROM clip_comments WHERE work_id=$1) ranked WHERE n = 1 ORDER BY likes DESC NULLS LAST, measured_at DESC LIMIT $2`, [workId, options.comments])).rows
      .map(row => ({ clipId: row.clip_id, text: row.text, likes: count(Number(row.likes ?? NaN)), replies: count(Number(row.replies ?? NaN)),
        postedAt: row.posted_at, measuredAt: iso(row.measured_at)! }));
    const note = (await this.database.query<{ text: string; written_by: string; written_at: Date | string }>(
      'SELECT text,written_by,written_at FROM clip_audience_notes WHERE work_id=$1 ORDER BY written_at DESC LIMIT 1', [workId])).rows[0];
    const hasNewComment = note !== undefined && (await this.database.query<{ found: boolean }>(`SELECT EXISTS (
      SELECT 1 FROM clip_comments WHERE work_id=$1 GROUP BY platform,clip_id,comment_id HAVING min(measured_at) > $2
    ) AS found`, [workId, note.written_at])).rows[0]?.found === true;
    return { workId, collectedAt: iso(state?.collected_at), nextDueAt: iso(state?.next_due_at), note: state?.note ?? null, clips, comments,
      audience: note ? { text: note.text, writtenBy: note.written_by, writtenAt: iso(note.written_at)!,
        stale: hasNewComment } : null };
  }

  /**
   * Keeps a Bot's or person's summary of what the audience says about a drama; earlier summaries stay in the history.
   * @param workId - The drama.
   * @param text - The summary, plain text.
   * @param writtenBy - Display name of the writer.
   * @returns The saved note.
   */
  async saveAudience(workId: string, text: string, writtenBy: string): Promise<AudienceNote> {
    const at = new Date(this.#now()).toISOString();
    await this.database.query('INSERT INTO clip_audience_notes(work_id,written_at,written_by,text) VALUES($1,$2,$3,$4)', [workId, at, writtenBy, text]);
    return { text, writtenBy, writtenAt: at, stale: false };
  }
}
