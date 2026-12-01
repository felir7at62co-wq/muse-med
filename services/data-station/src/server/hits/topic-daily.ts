/**
 * The daily Douyin topic reading: once a Beijing day, from `hour`, each drama whose Douyin topic is known has its topic's
 * play count read and kept as that day's row. A day the station could not read a drama (every account paused, the
 * budget used up, the stop switch on, or the read failed) has no row for it: the curve shows the gap and nothing stands
 * in for it. Finding a drama's topic stays with hit selection's topic check, which searches; this run only reads topic
 * pages it already knows.
 */
import type { PGlite } from '@electric-sql/pglite';
import { z } from 'zod';
import type { DouyinTopicCheck } from '../../shared/hits.ts';
import { DouyinSearchError, type DtkReader } from '../douyin-search.ts';
import { readHashtag } from './douyin-topic.ts';

const SETTINGS_KEY = 'douyin_topic_daily_v1';
const DAY_MS = 86_400_000;
/** Beijing is UTC+8 all year. */
const BEIJING_MS = 8 * 3_600_000;
/** Refusals that hold for every later read of the run, so the run stops instead of asking again for each drama. */
const STOPPING = new Set(['SEARCH_PAUSED', 'SEARCH_BUDGET', 'SEARCH_STOPPED', 'SEARCH_IDENTITY_EXPIRED', 'SEARCH_IDENTITY_INVALID']);

/** One day's reading of one drama's topic. */
export interface DouyinTopicPoint {
  /** Beijing date, `YYYY-MM-DD`. */
  day: string;
  viewCount: number | null;
  postCount: number | null;
  /** When the station read it, ISO time. */
  measuredAt: string;
  /** Views gained since the reading of the day before, or null when that day has no reading. */
  gain: number | null;
}

/** One drama's daily curve, oldest day first. */
export interface DouyinTopicCurve {
  workId: string;
  hashtagId: string | null;
  topicName: string | null;
  points: DouyinTopicPoint[];
}

/** The newest reading of one drama, for lists that rank dramas by their Douyin growth. */
export interface DouyinTopicLatest {
  workId: string;
  hashtagId: string;
  day: string;
  viewCount: number | null;
  /** Views gained since the day before, or null when that day has no reading. */
  gain: number | null;
  /** The last `risingDays` days each have a reading and each gained more than nothing. */
  rising: boolean;
}

/** How the last daily run went. */
export interface DouyinTopicDailyStatus {
  /** Beijing date of the last run, or null before any. */
  day: string | null;
  startedAt: string | null;
  finishedAt: string | null;
  /** Dramas with a known topic when the run started. */
  watched: number;
  read: number;
  failed: number;
  /** The refusal that ended the run early, such as every account paused; null when it read every drama it could. */
  stoppedBecause: string | null;
}

const statusSchema = z.object({ day: z.string().nullable(), startedAt: z.string().nullable(), finishedAt: z.string().nullable(),
  watched: z.number().int(), read: z.number().int(), failed: z.number().int(), stoppedBecause: z.string().nullable() }).strict();
const EMPTY: DouyinTopicDailyStatus = { day: null, startedAt: null, finishedAt: null, watched: 0, read: 0, failed: 0, stoppedBecause: null };

/** Deployment settings of the daily reading. */
export interface DouyinTopicDailyOptions {
  /** Beijing hour from which the day's run may start, 0–23. */
  hour: number;
  /** Spacing between two topic reads, in milliseconds. */
  intervalMs: number;
  /** Consecutive days with growth that make a drama `rising`. */
  risingDays: number;
  /** Wait after a run a refusal stopped (all accounts paused, budget used up) before the same day is tried again; default 30 minutes. */
  retryMs?: number;
  now?: () => number;
  sleep?: (ms: number, signal: AbortSignal) => Promise<void>;
}

/**
 * The Beijing date of a time.
 * @param ms - Time in milliseconds.
 * @returns `YYYY-MM-DD`.
 */
export function beijingDay(ms: number): string {
  return new Date(ms + BEIJING_MS).toISOString().slice(0, 10);
}

function previousDay(day: string): string {
  return new Date(Date.parse(`${day}T00:00:00Z`) - DAY_MS).toISOString().slice(0, 10);
}

const heatOf = (metrics: unknown): number => {
  if (!Array.isArray(metrics)) return -1;
  const heat = metrics.find(metric => metric && typeof metric === 'object' && (metric as { key?: unknown }).key === 'heat') as { value?: unknown } | undefined;
  return typeof heat?.value === 'number' ? heat.value : -1;
};

const sleeping = (ms: number, signal: AbortSignal) => new Promise<void>((resolve, reject) => {
  if (signal.aborted) { reject(signal.reason); return; }
  const timer = setTimeout(() => { signal.removeEventListener('abort', stop); resolve(); }, ms);
  const stop = () => { clearTimeout(timer); reject(signal.reason); };
  signal.addEventListener('abort', stop, { once: true });
});

/**
 * Reads every known Douyin topic once a Beijing day and answers the daily curves. Dramas whose topic grew on each of the
 * last `risingDays` days are read first, then the rest by Hongguo heat, so a short budget keeps the curves that matter
 * continuous.
 */
export class DouyinTopicDaily {
  readonly #now: () => number;
  readonly #sleep: (ms: number, signal: AbortSignal) => Promise<void>;
  #timer: ReturnType<typeof setInterval> | null = null;
  #running: Promise<boolean> | null = null;
  readonly #stop = new AbortController();

  /**
   * @param database - The station's PGlite database.
   * @param topics - The last topic check of each drama, which holds its topic id.
   * @param reader - The paced DTK reader: account rotation, pauses and the per-account topic budget.
   * @param options - Start hour, spacing, the rising rule and test clocks.
   */
  constructor(readonly database: Pick<PGlite, 'query' | 'exec'>, readonly topics: () => Promise<Map<string, DouyinTopicCheck>>,
    readonly reader: Pick<DtkReader, 'read'>, readonly options: DouyinTopicDailyOptions) {
    z.object({ hour: z.number().int().min(0).max(23), intervalMs: z.number().int().min(0).max(600_000), risingDays: z.number().int().min(1).max(30) })
      .parse({ hour: options.hour, intervalMs: options.intervalMs, risingDays: options.risingDays });
    this.#now = options.now ?? Date.now;
    this.#sleep = options.sleep ?? sleeping;
  }

  /** Creates the table of daily readings. */
  async initialize(): Promise<void> {
    await this.database.exec(`CREATE TABLE IF NOT EXISTS douyin_topic_daily (work_id text NOT NULL REFERENCES works(id), day text NOT NULL,
      hashtag_id text NOT NULL, view_count bigint, post_count bigint, measured_at timestamptz NOT NULL, PRIMARY KEY(work_id, day))`);
  }

  /** How the last run went. */
  async status(): Promise<DouyinTopicDailyStatus> {
    const value = (await this.database.query<{ value: unknown }>('SELECT value FROM data_settings WHERE key=$1', [SETTINGS_KEY])).rows[0]?.value;
    const parsed = statusSchema.safeParse(value);
    return parsed.success ? parsed.data : EMPTY;
  }

  async #save(status: DouyinTopicDailyStatus): Promise<void> {
    await this.database.query('INSERT INTO data_settings(key,value) VALUES($1,$2::jsonb) ON CONFLICT(key) DO UPDATE SET value=EXCLUDED.value',
      [SETTINGS_KEY, JSON.stringify(status)]);
  }

  /**
   * Checks every minute whether today's run is due: once from `hour`, also after a restart later that day, and again
   * `retryMs` after a run a refusal stopped, reading only the dramas still unread that day.
   */
  start(): void {
    if (this.#timer || this.#stop.signal.aborted) return;
    const check = () => { void this.due().catch((error: unknown) => {
      console.error('[muse-data-web] douyin topic daily run failed:', error instanceof Error ? error.message : 'Error');
    }); };
    this.#timer = setInterval(check, 60_000);
    this.#timer.unref();
    check();
  }

  /** Stops the schedule and any run in progress, and waits for it. */
  async dispose(): Promise<void> {
    if (this.#timer) clearInterval(this.#timer);
    this.#stop.abort(new Error('Douyin topic daily reading stopped'));
    await this.#running?.catch(() => undefined);
  }

  /**
   * Starts today's run when it is due, resumes an unfinished run after an interruption, or retries a refused run
   * after `retryMs`.
   * @returns Whether a run started.
   */
  async due(): Promise<boolean> {
    if (this.#running || this.#stop.signal.aborted) return false;
    const now = this.#now();
    const hour = new Date(now + BEIJING_MS).getUTCHours();
    if (hour < this.options.hour) return false;
    this.#running = this.#runDue(beijingDay(now), now);
    try { return await this.#running; }
    finally { this.#running = null; }
  }

  async #runDue(today: string, now: number): Promise<boolean> {
    const last = await this.status();
    if (this.#stop.signal.aborted) return false;
    if (last.day === today && last.finishedAt !== null) {
      if (last.stoppedBecause === null || !(now - Date.parse(last.finishedAt) >= (this.options.retryMs ?? 30 * 60_000))) return false;
    }
    await this.run(today);
    return true;
  }

  /**
   * Reads every known topic once for one Beijing day; a drama already read that day is skipped.
   * @param day - The Beijing date the readings belong to.
   */
  async run(day: string): Promise<void> {
    const signal = this.#stop.signal;
    const startedAt = new Date(this.#now()).toISOString();
    const watched = [...(await this.topics()).entries()]
      .filter((entry): entry is [string, DouyinTopicCheck & { hashtagId: string }] => typeof entry[1].hashtagId === 'string' && entry[1].hashtagId !== '');
    signal.throwIfAborted();
    const status: DouyinTopicDailyStatus = { day, startedAt, finishedAt: null, watched: watched.length, read: 0, failed: 0, stoppedBecause: null };
    await this.#save(status);
    const done = new Set((await this.database.query<{ work_id: string }>('SELECT work_id FROM douyin_topic_daily WHERE day=$1', [day])).rows.map(row => row.work_id));
    const ids = watched.map(([workId]) => workId);
    const heat = new Map((await this.database.query<{ id: string; metrics: unknown }>("SELECT id,payload->'metrics' AS metrics FROM works WHERE id = ANY($1)", [ids])).rows
      .map(row => [row.id, heatOf(row.metrics)]));
    const rising = new Set((await this.latest()).filter(item => item.rising).map(item => item.workId));
    const order = watched.filter(([workId]) => !done.has(workId))
      .sort(([a], [b]) => Number(rising.has(b)) - Number(rising.has(a)) || (heat.get(b) ?? -1) - (heat.get(a) ?? -1) || a.localeCompare(b));
    for (const [index, [workId, check]] of order.entries()) {
      if (index) await this.#sleep(this.options.intervalMs, signal);
      try {
        signal.throwIfAborted();
        const reading = await readHashtag(this.reader, check.hashtagId);
        signal.throwIfAborted();
        await this.database.query(`INSERT INTO douyin_topic_daily(work_id,day,hashtag_id,view_count,post_count,measured_at) VALUES($1,$2,$3,$4,$5,$6)
          ON CONFLICT(work_id,day) DO UPDATE SET hashtag_id=EXCLUDED.hashtag_id,view_count=EXCLUDED.view_count,post_count=EXCLUDED.post_count,measured_at=EXCLUDED.measured_at`,
        [workId, day, check.hashtagId, reading.viewCount, reading.postCount, new Date(this.#now()).toISOString()]);
        status.read++;
      } catch (error) {
        if (signal.aborted) throw error;
        if (error instanceof DouyinSearchError && error.code !== undefined && STOPPING.has(error.code)) { status.stoppedBecause = error.message; break; }
        status.failed++;
        console.error(`[muse-data-web] douyin topic daily reading failed (${workId}):`, error instanceof Error ? `${error.name}: ${error.message.slice(0, 200)}` : 'Error');
      }
    }
    status.finishedAt = new Date(this.#now()).toISOString();
    await this.#save(status);
    console.log(`[muse-data-web] douyin topic daily ${day}: watched ${status.watched}, read ${status.read}, failed ${status.failed}`
      + `${done.size ? `, already read ${done.size}` : ''}${status.stoppedBecause ? `, stopped: ${status.stoppedBecause}` : ''}`);
  }

  /**
   * Daily readings of the drama's current topic, oldest first. A day without a reading of that topic has no point.
   * @param workId - The drama.
   * @param days - How many days back from today, 1–365.
   * @returns The curve, with its topic from the last topic check.
   */
  async curve(workId: string, days: number): Promise<DouyinTopicCurve> {
    const check = (await this.topics()).get(workId);
    const topic = { workId, hashtagId: check?.hashtagId ?? null, topicName: check?.topicName ?? null };
    if (topic.hashtagId === null) return { ...topic, points: [] };
    const since = beijingDay(this.#now() - (days - 1) * DAY_MS);
    const rows = (await this.database.query<{ day: string; view_count: string | number | null; post_count: string | number | null; measured_at: Date | string }>(
      'SELECT day,view_count,post_count,measured_at FROM douyin_topic_daily WHERE work_id=$1 AND day>=$2 AND hashtag_id=$3 ORDER BY day',
      [workId, previousDay(since), topic.hashtagId])).rows;
    const byDay = new Map(rows.map(row => [row.day, row.view_count === null ? null : Number(row.view_count)]));
    return { ...topic, points: rows.filter(row => row.day >= since).map(row => {
      const views = row.view_count === null ? null : Number(row.view_count);
      const previous = byDay.get(previousDay(row.day));
      return { day: row.day, viewCount: views, postCount: row.post_count === null ? null : Number(row.post_count),
        measuredAt: new Date(row.measured_at).toISOString(), gain: views !== null && previous !== undefined && previous !== null ? views - previous : null };
    }) };
  }

  /**
   * The newest reading of each drama's current topic, with its gain and whether it is rising. The window reaches
   * `risingDays + 1` days before today to cover a day whose run has yet to start.
   * @returns One entry per drama with a reading of its current topic in the window.
   */
  async latest(): Promise<DouyinTopicLatest[]> {
    const since = beijingDay(this.#now() - (this.options.risingDays + 1) * DAY_MS);
    const topics = await this.topics();
    const rows = (await this.database.query<{ work_id: string; day: string; hashtag_id: string; view_count: string | number | null }>(
      'SELECT work_id,day,hashtag_id,view_count FROM douyin_topic_daily WHERE day>=$1 ORDER BY work_id,day', [since])).rows;
    const grouped = new Map<string, typeof rows>();
    for (const row of rows) {
      if (topics.get(row.work_id)?.hashtagId === row.hashtag_id) grouped.set(row.work_id, [...grouped.get(row.work_id) ?? [], row]);
    }
    return [...grouped.entries()].map(([workId, list]) => {
      const views = new Map(list.map(row => [row.day, row.view_count === null ? null : Number(row.view_count)]));
      const last = list.at(-1)!;
      const gainOf = (day: string): number | null => {
        const today = views.get(day), before = views.get(previousDay(day));
        return today !== undefined && today !== null && before !== undefined && before !== null ? today - before : null;
      };
      let day = last.day, rising = true;
      for (let step = 0; step < this.options.risingDays; step++, day = previousDay(day)) {
        const gain = gainOf(day);
        if (gain === null || gain <= 0) { rising = false; break; }
      }
      return { workId, hashtagId: last.hashtag_id, day: last.day, viewCount: views.get(last.day) ?? null, gain: gainOf(last.day), rising };
    });
  }
}
