import type { PGlite } from '@electric-sql/pglite';
import type { Work } from '../shared/types.ts';
import type {
  DouyinAccount, DouyinAccountUsage, DouyinMix, DouyinPage, DouyinPost, DouyinSearchSettings, DouyinSearchState, HongguoMatch,
} from '../shared/douyin-search.ts';

/** A refused or failed Douyin search, carrying the HTTP status and the member-facing reason. */
export class DouyinSearchError extends Error {
  /**
   * @param code Station or DTK code a caller can act on, such as `SEARCH_PAUSED` or `UPSTREAM_RISK_CONTROL`.
   * @param resumeAt When a paused search can run again, ISO time.
   */
  constructor(message: string, readonly status: 400 | 429 | 502 | 503 | 504, readonly code?: string, readonly resumeAt?: string) {
    super(message);
    this.name = 'DouyinSearchError';
  }
}

/** DTK error codes a member can act on, and what to tell them. */
const DTK_FAILURES: Readonly<Record<string, { status: 429 | 502 | 503 | 504; message: string }>> = {
  IDENTITY_LOGIN_REQUIRED: { status: 503, message: '抖音搜索账号暂不可用，可能登录已过期，请联系数据站管理员' },
  IDENTITY_POOL_EXHAUSTED: { status: 503, message: '抖音搜索账号正忙或不可用，请稍后再试' },
  RATE_LIMITED: { status: 429, message: '抖音搜索太频繁，请稍等一会儿再试' },
  UPSTREAM_RISK_CONTROL: { status: 503, message: '抖音要求验证，暂时无法搜索，请过几分钟再试' },
  CIRCUIT_OPEN: { status: 503, message: '抖音搜索暂时暂停，请过几分钟再试' },
  NOT_FOUND: { status: 502, message: '抖音没有返回这个内容' },
};

/**
 * Validates the private DTK origin: plain HTTP on a loopback host with an explicit port and nothing else.
 * @param value Configured origin such as `http://127.0.0.1:19580`.
 * @returns The normalized origin without a trailing slash.
 */
export function dtkOrigin(value: string): string {
  const url = new URL(value);
  if (url.protocol !== 'http:' || !['127.0.0.1', 'localhost'].includes(url.hostname) || !url.port
    || url.username || url.password || url.pathname !== '/' || url.search || url.hash) throw new Error('MUSE_DATA_DTK_ORIGIN must be http://127.0.0.1:<port>');
  return url.origin;
}

/**
 * Validates a DTK API key read from its private file.
 * @param value File contents.
 * @returns The key without surrounding whitespace.
 */
export function dtkKey(value: string): string {
  const key = value.trim();
  if (!/^[A-Za-z0-9_-]{16,4096}$/.test(key)) throw new Error('MUSE_DATA_DTK_KEY_FILE does not hold a DTK API key');
  return key;
}

/**
 * Pace consecutive clip and topic reads without retaining an abort listener after the interval.
 * @param ms Time between reads in milliseconds.
 * @param signal Cancels the wait with the caller's original reason.
 * @returns A promise that resolves when the interval elapses or rejects on cancellation.
 */
export const waitForDouyinRead = (ms: number, signal: AbortSignal) => new Promise<void>((resolve, reject) => {
  if (signal.aborted) { reject(signal.reason); return; }
  const timer = setTimeout(() => { signal.removeEventListener('abort', stop); resolve(); }, ms);
  const stop = () => { clearTimeout(timer); reject(signal.reason); };
  signal.addEventListener('abort', stop, { once: true });
});

type Fetch = (input: string, init: RequestInit) => Promise<Response>;

/** Reads DTK REST list endpoints with a read-only key, following a queued task until it settles. */
export class DtkReader {
  readonly #fetch: Fetch;
  readonly #waitSeconds: number;
  readonly #pollMs: number;
  readonly #maxWaitMs: number;
  readonly #sleep: (ms: number) => Promise<void>;
  readonly #now: () => number;

  constructor(readonly origin: string, readonly key: string, options: {
    fetch?: Fetch; waitSeconds?: number; pollMs?: number; maxWaitMs?: number; sleep?: (ms: number) => Promise<void>; now?: () => number;
  } = {}) {
    this.#fetch = options.fetch ?? ((input, init) => fetch(input, init));
    this.#waitSeconds = options.waitSeconds ?? 20;
    this.#pollMs = options.pollMs ?? 2_000;
    this.#maxWaitMs = options.maxWaitMs ?? 60_000;
    this.#sleep = options.sleep ?? (ms => new Promise(resolve => setTimeout(resolve, ms)));
    this.#now = options.now ?? Date.now;
  }

  async #get(path: string): Promise<{ status: number; body: Record<string, unknown> }> {
    let response: Response;
    try {
      response = await this.#fetch(`${this.origin}${path}`, {
        headers: { authorization: `Bearer ${this.key}`, accept: 'application/json' },
        redirect: 'error', signal: AbortSignal.timeout((this.#waitSeconds + 15) * 1000),
      });
    } catch {
      throw new DouyinSearchError('抖音搜索服务暂时连不上，请稍后再试', 503);
    }
    let body: unknown;
    try { body = await response.json(); } catch { throw new DouyinSearchError('抖音搜索服务返回了无法识别的内容', 502); }
    if (!body || typeof body !== 'object' || Array.isArray(body)) throw new DouyinSearchError('抖音搜索服务返回了无法识别的内容', 502);
    return { status: response.status, body: body as Record<string, unknown> };
  }

  static #failure(error: unknown): DouyinSearchError {
    const code = error && typeof error === 'object' && 'code' in error ? String((error as { code: unknown }).code) : '';
    const known = DTK_FAILURES[code];
    return known ? new DouyinSearchError(known.message, known.status, code) : new DouyinSearchError('抖音搜索暂时不可用，请稍后再试', 502, code || undefined);
  }

  async #settle(task: unknown): Promise<unknown> {
    if (typeof task !== 'string' || !/^[0-9a-f-]{36}$/.test(task)) throw new DouyinSearchError('抖音搜索服务返回了无法识别的内容', 502);
    const deadline = this.#now() + this.#maxWaitMs;
    while (this.#now() < deadline) {
      await this.#sleep(this.#pollMs);
      const polled = await this.#get(`/api/v1/tasks/${task}`);
      if (polled.body.success !== true) throw DtkReader.#failure(polled.body.error);
      const view = polled.body.data as { state?: unknown; data?: unknown; error?: unknown } | undefined;
      if (view?.state === 'done') return view.data;
      if (view?.state === 'failed') throw DtkReader.#failure(view.error);
    }
    throw new DouyinSearchError('抖音搜索还在排队，请稍后再试', 504);
  }

  /**
   * Reads one Douyin list endpoint.
   * @param path Path under `/api/v1/douyin/`, for example `search/posts`.
   * @param query Query parameters for that endpoint.
   * @returns The endpoint's `data` value.
   */
  async read(path: string, query: Record<string, string>): Promise<unknown> {
    const search = new URLSearchParams({ ...query, wait: String(this.#waitSeconds) });
    const { status, body } = await this.#get(`/api/v1/douyin/${path}?${search}`);
    if (body.success !== true) throw DtkReader.#failure(body.error);
    if (status === 200) return body.data;
    return this.#settle(status === 202 && body.data && typeof body.data === 'object' ? (body.data as { task_id?: unknown }).task_id : undefined);
  }

}

const HOUR = 3_600_000;

/** Per-account limits of the station's Douyin reads. */
export interface DouyinSearchBudgetOptions {
  /** Searches one account may start in any rolling hour. */
  perHour: number;
  /** Searches one account may start in any rolling 24 hours. */
  perDay: number;
  /** Topic play-count reads one account may make in any rolling 24 hours; default 150. */
  topicPerDay?: number;
  now?: () => number;
  /** Receives the settings after every change, so they survive a restart. */
  save?: (settings: DouyinSearchSettings) => Promise<void>;
}

/** The DTK path of one topic's counts; read once a day per candidate, apart from searches. */
export const TOPIC_PATH = 'hashtag';
const DEFAULT_TOPIC_PER_DAY = 150;
/** The account a read names in its `identity` query parameter, or DTK's own pool. */
export const ROTATION = 'rotation';

/**
 * Whether a DTK path is one the station paces: searches and topic reads. Downloads and series reads are not.
 * @param path Path under `/api/v1/douyin/`.
 * @returns The kind of read, or null for a path this budget passes through.
 */
export function pacedRead(path: string): 'search' | 'topic' | null {
  return path.startsWith('search/') ? 'search' : path === TOPIC_PATH ? 'topic' : null;
}

/**
 * Wraps a DTK reader so searches (`search/*`) and topic reads (`hashtag`), from members, hit selection and the daily
 * topic read alike, stay within each account's limits: searches per hour and per day, topic reads per day. The account is
 * the read's `identity` query parameter, or DTK's own pool when the read names none. A page answered from the station's
 * cache never reaches this budget; other reads pass through unchanged. The administrator can change the limits and stop
 * every paced read; those settings are passed to `save`. The counts live in memory and start over when the station restarts.
 */
export class DouyinSearchBudget {
  #reads = new Map<string, { at: number; kind: 'search' | 'topic' }[]>();
  #stopped = false;
  #perHour: number;
  #perDay: number;
  #topicPerDay: number;
  readonly #now: () => number;

  constructor(readonly reader: Pick<DtkReader, 'read'>, readonly options: DouyinSearchBudgetOptions) {
    const topicPerDay = options.topicPerDay ?? DEFAULT_TOPIC_PER_DAY;
    DouyinSearchBudget.#check(options.perHour, options.perDay, topicPerDay);
    this.#perHour = options.perHour;
    this.#perDay = options.perDay;
    this.#topicPerDay = topicPerDay;
    this.#now = options.now ?? Date.now;
  }

  static #check(perHour: number, perDay: number, topicPerDay: number): void {
    if (!Number.isInteger(perHour) || perHour < 1 || perHour > 600 || !Number.isInteger(perDay) || perDay < perHour || perDay > 10_000
      || !Number.isInteger(topicPerDay) || topicPerDay < 1 || topicPerDay > 10_000) throw new Error('Invalid Douyin search budget');
  }

  /** Restores settings saved before a restart; settings saved before topic reads were paced keep the default topic limit. */
  restore(saved: Omit<DouyinSearchSettings, 'topicPerDay'> & { topicPerDay?: number }): void {
    const topicPerDay = saved.topicPerDay ?? this.#topicPerDay;
    DouyinSearchBudget.#check(saved.perHour, saved.perDay, topicPerDay);
    this.#perHour = saved.perHour;
    this.#perDay = saved.perDay;
    this.#topicPerDay = topicPerDay;
    this.#stopped = saved.stopped;
  }

  #settings(): DouyinSearchSettings {
    return { perHour: this.#perHour, perDay: this.#perDay, topicPerDay: this.#topicPerDay, stopped: this.#stopped };
  }

  #usage(account: string, now = this.#now()): DouyinAccountUsage {
    const reads = (this.#reads.get(account) ?? []).filter(read => now - read.at < 24 * HOUR);
    if (reads.length) this.#reads.set(account, reads); else this.#reads.delete(account);
    const searches = reads.filter(read => read.kind === 'search');
    return { account, lastHour: searches.filter(read => now - read.at < HOUR).length, lastDay: searches.length,
      topicLastDay: reads.length - searches.length };
  }

  /** Current limits, the stop switch, and the searches and topic reads of the last hour and day, in total and per account. */
  state(): DouyinSearchState {
    const now = this.#now();
    const accounts = [...this.#reads.keys()].map(account => this.#usage(account, now)).filter(usage => usage.lastDay + usage.topicLastDay > 0)
      .sort((a, b) => a.account.localeCompare(b.account));
    const sum = (key: 'lastHour' | 'lastDay' | 'topicLastDay') => accounts.reduce((total, usage) => total + usage[key], 0);
    return { ...this.#settings(), lastHour: sum('lastHour'), lastDay: sum('lastDay'), topicLastDay: sum('topicLastDay'), accounts };
  }

  /**
   * Applies an administrator's change and saves the settings.
   * @param change New limits or the stop switch.
   * @throws When the limits are out of range; nothing changes then.
   */
  async configure(change: { perHour?: number; perDay?: number; topicPerDay?: number; stopped?: boolean }): Promise<DouyinSearchState> {
    const perHour = change.perHour ?? this.#perHour, perDay = change.perDay ?? this.#perDay, topicPerDay = change.topicPerDay ?? this.#topicPerDay;
    DouyinSearchBudget.#check(perHour, perDay, topicPerDay);
    this.#perHour = perHour;
    this.#perDay = perDay;
    this.#topicPerDay = topicPerDay;
    if (change.stopped !== undefined) this.#stopped = change.stopped;
    await this.options.save?.(this.#settings());
    return this.state();
  }

  /**
   * The stop switch as a refusal, for a path that answers without calling DTK, such as a cached page.
   * @returns The stop refusal, or null while searches may run.
   */
  stopRefusal(): DouyinSearchError | null {
    return this.#stopped ? new DouyinSearchError('管理员已暂停抖音搜索', 503, 'SEARCH_STOPPED') : null;
  }

  /**
   * Why one account may not make one more read of this kind now, or null when it may.
   * @param account The account's DTK identity id, or `rotation`.
   * @param kind A search or a topic read.
   * @returns The refusal: the stop switch, or the account's hourly or daily limit.
   */
  refusal(account: string, kind: 'search' | 'topic'): DouyinSearchError | null {
    const stopped = this.stopRefusal();
    if (stopped !== null) return stopped;
    const { lastHour, lastDay, topicLastDay } = this.#usage(account);
    if (kind === 'topic') {
      return topicLastDay >= this.#topicPerDay ? new DouyinSearchError(`抖音话题读取已达每个号每天 ${this.#topicPerDay} 次的上限，请明天再试`, 429, 'SEARCH_BUDGET') : null;
    }
    if (lastHour >= this.#perHour) return new DouyinSearchError(`抖音搜索已达每个号每小时 ${this.#perHour} 次的上限，请稍后再试`, 429, 'SEARCH_BUDGET');
    if (lastDay >= this.#perDay) return new DouyinSearchError(`抖音搜索已达每个号每天 ${this.#perDay} 次的上限，请明天再试`, 429, 'SEARCH_BUDGET');
    return null;
  }

  /**
   * Reads one DTK endpoint; a search or topic read is refused before it reaches DTK while its account is over a limit or
   * every read is stopped.
   * @param path Path under `/api/v1/douyin/`.
   * @param query Query parameters for that endpoint; `identity` names the account the read is counted against.
   */
  async read(path: string, query: Record<string, string>): Promise<unknown> {
    const kind = pacedRead(path);
    if (kind === null) return this.reader.read(path, query);
    const account = query.identity ?? ROTATION;
    const refused = this.refusal(account, kind);
    if (refused !== null) throw refused;
    this.#reads.set(account, [...this.#reads.get(account) ?? [], { at: this.#now(), kind }]);
    return this.reader.read(path, query);
  }
}

/**
 * Successful search pages kept in the station's database for a fixed time, so a drama title several people search costs
 * Douyin one read.
 */
export class DouyinSearchCache {
  readonly #ttlMs: number;
  readonly #now: () => number;
  #initialized: Promise<void> | undefined;

  /**
   * @param database - The station's PGlite database.
   * @param options - How long a page stays usable and the clock.
   */
  constructor(readonly database: Pick<PGlite, 'query'>, readonly options: { ttlMs: number; now?: () => number }) {
    if (!Number.isInteger(options.ttlMs) || options.ttlMs < 60_000) throw new Error('Invalid Douyin search cache lifetime');
    this.#ttlMs = options.ttlMs;
    this.#now = options.now ?? Date.now;
  }

  /** Creates the cache table once. */
  initialize(): Promise<void> {
    this.#initialized ??= this.database.query(`
      CREATE TABLE IF NOT EXISTS douyin_search_cache (key text PRIMARY KEY, payload jsonb NOT NULL, observed_at timestamptz NOT NULL)
    `).then(() => undefined);
    return this.#initialized;
  }

  /**
   * Reads one cached page.
   * @param key - Read kind, normalized words and cursor.
   * @returns The stored page and when Douyin answered it, or null when absent or older than the cache lifetime.
   */
  async get(key: string): Promise<{ data: unknown; observedAt: string } | null> {
    await this.initialize();
    const result = await this.database.query<{ payload: unknown; observed_at: string }>('SELECT payload, observed_at FROM douyin_search_cache WHERE key=$1', [key]);
    const row = result.rows[0];
    if (row === undefined) return null;
    const observedAt = new Date(row.observed_at).toISOString();
    if (this.#now() - Date.parse(observedAt) >= this.#ttlMs) return null;
    return { data: row.payload, observedAt };
  }

  /**
   * Stores one successful page and drops pages older than the cache lifetime.
   * @param key - Search kind, normalized words and cursor.
   * @param data - The page DTK answered.
   * @returns When the page was observed.
   */
  async put(key: string, data: unknown): Promise<string> {
    await this.initialize();
    const observedAt = new Date(this.#now()).toISOString();
    await this.database.query(`INSERT INTO douyin_search_cache(key,payload,observed_at) VALUES($1,$2::jsonb,$3::timestamptz)
      ON CONFLICT(key) DO UPDATE SET payload=EXCLUDED.payload, observed_at=EXCLUDED.observed_at`, [key, JSON.stringify(data), observedAt]);
    await this.database.query('DELETE FROM douyin_search_cache WHERE observed_at <= $1::timestamptz', [new Date(this.#now() - this.#ttlMs).toISOString()]);
    return observedAt;
  }

  /**
   * Every page still within the cache lifetime whose key starts with one of the read kinds.
   * @param paths Read kinds, such as `search/posts`.
   * @returns The pages, oldest first, with when Douyin answered each.
   */
  async pages(paths: readonly string[]): Promise<{ data: unknown; observedAt: string }[]> {
    await this.initialize();
    const rows = (await this.database.query<{ key: string; payload: unknown; observed_at: string }>(
      'SELECT key,payload,observed_at FROM douyin_search_cache WHERE observed_at > $1::timestamptz ORDER BY observed_at',
      [new Date(this.#now() - this.#ttlMs).toISOString()])).rows;
    return rows.filter(row => paths.some(path => row.key.startsWith(`${path}\n`))).map(row => ({ data: row.payload, observedAt: new Date(row.observed_at).toISOString() }));
  }
}

const text = (value: unknown, limit = 2_000): string => typeof value === 'string' ? value.slice(0, limit) : '';
const optionalText = (value: unknown, limit = 2_000): string | null => typeof value === 'string' && value ? value.slice(0, limit) : null;
const count = (value: unknown): number | null => typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : null;
const positive = (value: unknown): number | null => typeof value === 'number' && Number.isSafeInteger(value) && value > 0 ? value : null;
const record = (value: unknown): Record<string, unknown> => value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {};
const httpsUrl = (value: unknown): string | null => typeof value === 'string' && value.startsWith('https://') && value.length <= 4_096 ? value : null;
const DOUYIN_PAGE = /^https:\/\/www\.douyin\.com\//;

function mixOf(raw: Record<string, unknown>): DouyinMix | null {
  const mix = record(raw.mix_info);
  const id = typeof mix.mix_id === 'string' && /^\d{1,32}$/.test(mix.mix_id) ? mix.mix_id : null;
  if (!id) return null;
  const statis = record(mix.statis);
  return { id, name: text(mix.mix_name, 200), episode: positive(statis.current_episode), episodes: positive(statis.updated_to_episode) };
}

/**
 * Projects one DTK Douyin `Content` (requested with `include_raw`) into the station's post fields.
 * @param value One item of a DTK page.
 * @returns The post without a Hongguo match, or null when it carries no post id.
 */
export function douyinPost(value: unknown): (DouyinPost & { tags: string[] }) | null {
  const item = record(value);
  const id = typeof item.content_id === 'string' && /^\d{1,32}$/.test(item.content_id) ? item.content_id : null;
  if (!id) return null;
  const author = record(item.author);
  const stats = record(item.stats);
  const covers = Array.isArray(record(item.media).covers) ? record(item.media).covers as unknown[] : [];
  const webUrl = typeof item.web_url === 'string' && DOUYIN_PAGE.test(item.web_url) ? item.web_url : `https://www.douyin.com/video/${id}`;
  return {
    id, title: text(item.title), description: text(item.description), url: webUrl.split('?')[0]!,
    coverUrl: httpsUrl(record(covers[0]).url), durationMs: positive(item.duration_ms), createdAt: optionalText(item.created_at, 64),
    author: { name: text(author.nickname, 200), secUid: optionalText(author.sec_uid, 256), handle: optionalText(author.unique_id, 200) },
    stats: { likes: count(stats.digg_count), comments: count(stats.comment_count), shares: count(stats.share_count), saves: count(stats.collect_count) },
    mix: mixOf(record(item.raw)), hongguo: null,
    tags: Array.isArray(item.tags) ? item.tags.filter((tag): tag is string => typeof tag === 'string').slice(0, 30) : [],
  };
}

/**
 * Projects one DTK Douyin `Author` into the station's account fields.
 * @param value One item of a DTK account page.
 * @returns The account, or null when it carries no stable id.
 */
export function douyinAccount(value: unknown): DouyinAccount | null {
  const item = record(value);
  const secUid = optionalText(item.sec_uid, 256) ?? optionalText(item.uid, 256);
  if (!secUid || !/^[A-Za-z0-9_.-]+$/.test(secUid)) return null;
  const stats = record(item.stats);
  return {
    secUid, name: text(item.nickname, 200), handle: optionalText(item.unique_id, 200), signature: optionalText(item.signature, 500),
    avatarUrl: httpsUrl(record(item.avatar).url), followers: count(stats.follower_count), posts: count(stats.content_count),
    url: `https://www.douyin.com/user/${secUid}`,
  };
}

/**
 * Normalizes a drama title for matching: width-folded, lower-case, without spaces, punctuation or symbols.
 * @param title Any title or candidate.
 * @returns The comparison key.
 */
export function titleKey(title: string): string {
  return title.normalize('NFKC').toLocaleLowerCase().replace(/[\s\p{P}\p{S}]/gu, '');
}

const PROMOTION_SUFFIX = /(完整版|超长版|后续|全集|看全集|一口气看完|大结局|合集|短剧|漫剧|动漫|动画|第[0-9一二三四五六七八九十百]+集|[0-9]+集)$/u;

function stripPromotion(key: string): string {
  let previous = '';
  while (previous !== key) { previous = key; key = key.replace(PROMOTION_SUFFIX, ''); }
  return key;
}

/**
 * Drama-name candidates a Douyin post states: its series name, 《》 titles, its leading phrase and its hashtags.
 * @param post The post's text fields.
 * @returns Distinct comparison keys in that priority order.
 */
export function hongguoCandidates(post: { title: string; description: string; tags: string[]; mix: DouyinMix | null }): string[] {
  const keys: string[] = [];
  const add = (value: string | undefined) => {
    const key = stripPromotion(titleKey(value ?? ''));
    if (key.length >= 3 && key.length <= 30 && !keys.includes(key)) keys.push(key);
  };
  if (post.mix) add(post.mix.name);
  for (const match of `${post.title} ${post.description}`.matchAll(/《([^》]{2,40})》/g)) add(match[1]);
  add(post.title.replace(/《[^》]*》/g, ' ').trim().split(/[\s#，,。！!？?|｜]/u)[0]);
  for (const tag of post.tags) add(tag);
  return keys;
}

function match(work: Work): HongguoMatch {
  return { workId: work.id, title: work.title ?? '', episodeCount: work.episodeCount, serialStatus: work.serialStatus };
}

/** Douyin search for members: rate-limited per member, projected, and matched against this station's Hongguo works. */
export class DouyinSearchService {
  readonly #recent = new Map<string, number[]>();
  #inFlight = 0;
  readonly #perMinute: number;
  readonly #maxInFlight: number;
  readonly #now: () => number;

  readonly #cache: DouyinSearchCache | undefined;
  readonly #refuseSearch: (() => Promise<DouyinSearchError | null>) | undefined;
  readonly #collect: ((posts: DouyinPost[], observedAt: string) => Promise<unknown>) | undefined;

  /**
   * @param reader - Budgeted DTK reads behind the account pause.
   * @param findHongguo - Looks up this station's Hongguo works by title key.
   * @param options - Per-member and station-wide limits, the clock, the search-page cache, the pause and stop
   * refusal checked before any cached page is answered, and `collect`, which receives each post page Douyin answered
   * (never a page served from the cache) for the 抖音全部收录.
   */
  constructor(readonly reader: Pick<DtkReader, 'read'>, readonly findHongguo: (keys: readonly string[], key: (title: string) => string) => Promise<ReadonlyMap<string, Work>>, options: {
    perMinute?: number; maxInFlight?: number; now?: () => number; cache?: DouyinSearchCache;
    refuseSearch?: () => Promise<DouyinSearchError | null>;
    collect?: (posts: DouyinPost[], observedAt: string) => Promise<unknown>;
  } = {}) {
    this.#perMinute = options.perMinute ?? 20;
    this.#maxInFlight = options.maxInFlight ?? 4;
    this.#now = options.now ?? Date.now;
    this.#cache = options.cache;
    this.#refuseSearch = options.refuseSearch;
    this.#collect = options.collect;
  }

  /**
   * Hands a page Douyin answered to `collect`. A failure is logged and the member still gets the page: the page is valid
   * and only the 抖音全部收录 misses it.
   */
  async #collected(page: DouyinPage<DouyinPost>): Promise<DouyinPage<DouyinPost>> {
    if (this.#collect && !page.cached) {
      try { await this.#collect(page.items, page.observedAt); }
      catch (error) { console.error('[muse-data-web] douyin collection missed a search page:', error instanceof Error ? error.message.slice(0, 200) : 'Error'); }
    }
    return page;
  }

  /**
   * Hands every post page still in the search cache to `collect`, so pages Douyin answered before the collection
   * existed are recorded at their own time. Sends no Douyin request.
   * @returns How many pages were handed over.
   */
  async collectCached(): Promise<number> {
    if (!this.#collect || !this.#cache) return 0;
    const pages = await this.#cache.pages(['search/posts', 'mix/posts']);
    for (const page of pages) {
      const projected = await this.#posts(page.data, page.observedAt, false);
      await this.#collect(projected.items, projected.observedAt);
    }
    return pages.length;
  }

  async #admit<T>(member: string, work: () => Promise<T>): Promise<T> {
    const now = this.#now();
    const recent = (this.#recent.get(member) ?? []).filter(at => now - at < 60_000);
    if (recent.length >= this.#perMinute) throw new DouyinSearchError('一分钟内搜索太多次了，请稍等一会儿再试', 429);
    if (this.#inFlight >= this.#maxInFlight) throw new DouyinSearchError('抖音搜索正忙，请稍后再试', 429);
    recent.push(now);
    this.#recent.set(member, recent);
    this.#inFlight++;
    try { return await work(); } finally { this.#inFlight--; }
  }

  static #keyword(value: string): string {
    const keyword = value.trim();
    if (!keyword || keyword.length > 100 || /[\u0000-\u001f\u007f]/.test(keyword)) throw new DouyinSearchError('请输入 1–100 个字的搜索词', 400);
    return keyword;
  }

  /** Words a cache key compares on: width-folded, lower-case, with runs of spaces collapsed. */
  static #normalized(keyword: string): string {
    return keyword.normalize('NFKC').toLocaleLowerCase().replace(/\s+/g, ' ').trim();
  }

  static #cursor(value: string | undefined): Record<string, string> {
    if (value === undefined || value === '') return {};
    if (value.length > 512 || !/^[\x21-\x7e]+$/.test(value)) throw new DouyinSearchError('翻页位置无效，请重新搜索', 400);
    return { cursor: value };
  }

  static #page(data: unknown): { items: unknown[]; cursor: string | null; hasMore: boolean } {
    const page = record(data);
    const items = Array.isArray(page.items) ? page.items : null;
    if (!items) throw new DouyinSearchError('抖音搜索服务返回了无法识别的内容', 502);
    const hasMore = page.has_more === true;
    const cursor = hasMore && typeof page.cursor === 'string' && page.cursor.length <= 512 ? page.cursor : null;
    return { items, cursor, hasMore: hasMore && cursor !== null };
  }

  /**
   * Reads one search page through the cache, so a page Douyin already answered costs no new read.
   * @param path - DTK search path.
   * @param query - Query parameters, without the cursor.
   * @param cursor - Cursor of the requested page, when it is not the first.
   * @returns The page and when it was observed.
   * @throws DouyinSearchError when the account is paused or the administrator stopped searches, before the cache is
   * read, so a page the cache still holds is not shown first.
   */
  async #cached(path: string, query: Record<string, string>, cursor: string | undefined): Promise<{ data: unknown; observedAt: string; cached: boolean }> {
    const refusal = await this.#refuseSearch?.();
    if (refusal) throw refusal;
    const words = DouyinSearchService.#normalized(query.keyword ?? query.mix_id ?? '');
    // A cursor is opaque and case-sensitive, so it is kept exactly rather than folded like search words.
    const key = [path, words, cursor ?? ''].join('\n');
    const hit = await this.#cache?.get(key);
    if (hit) return { data: hit.data, observedAt: hit.observedAt, cached: true };
    const data = await this.reader.read(path, query);
    // Only a page this service can read is kept: a bad answer must not be served from the cache for a day.
    DouyinSearchService.#page(data);
    const observedAt = await this.#cache?.put(key, data) ?? new Date(this.#now()).toISOString();
    return { data, observedAt, cached: false };
  }

  async #posts(data: unknown, observedAt: string, cached: boolean): Promise<DouyinPage<DouyinPost>> {
    const page = DouyinSearchService.#page(data);
    const posts = page.items.map(douyinPost).filter(post => post !== null);
    const candidates = posts.map(hongguoCandidates);
    const found = await this.findHongguo([...new Set(candidates.flat())], titleKey);
    return {
      items: posts.map(({ tags: _tags, ...post }, index) => {
        const key = candidates[index]!.find(candidate => found.has(candidate));
        return { ...post, hongguo: key ? match(found.get(key)!) : null };
      }),
      cursor: page.cursor, hasMore: page.hasMore, cached, observedAt,
    };
  }

  /**
   * One page of posts a keyword finds, each with its series and any matching Hongguo work.
   * @param member Signed-in member id that the rate limit counts against.
   * @param keyword Search words.
   * @param cursor Cursor from the previous page.
   */
  searchPosts(member: string, keyword: string, cursor?: string): Promise<DouyinPage<DouyinPost>> {
    const words = DouyinSearchService.#keyword(keyword);
    const query = { keyword: words, count: '10', include_raw: 'true', ...DouyinSearchService.#cursor(cursor) };
    return this.#admit(member, async () => {
      const page = await this.#cached('search/posts', query, cursor);
      return this.#collected(await this.#posts(page.data, page.observedAt, page.cached));
    });
  }

  /**
   * One page of accounts a keyword finds.
   * @param member Signed-in member id that the rate limit counts against.
   * @param keyword Search words.
   * @param cursor Cursor from the previous page.
   */
  searchAccounts(member: string, keyword: string, cursor?: string): Promise<DouyinPage<DouyinAccount>> {
    const words = DouyinSearchService.#keyword(keyword);
    const query = { keyword: words, count: '10', ...DouyinSearchService.#cursor(cursor) };
    return this.#admit(member, async () => {
      const page = await this.#cached('search/users', query, cursor);
      const view = DouyinSearchService.#page(page.data);
      return { items: view.items.map(douyinAccount).filter(account => account !== null), cursor: view.cursor, hasMore: view.hasMore,
        cached: page.cached, observedAt: page.observedAt };
    });
  }

  /**
   * One page of a series' posts in the author's order.
   * @param member Signed-in member id that the rate limit counts against.
   * @param mixId Douyin series id.
   * @param cursor Cursor from the previous page.
   */
  mixPosts(member: string, mixId: string, cursor?: string): Promise<DouyinPage<DouyinPost>> {
    if (!/^\d{1,32}$/.test(mixId)) throw new DouyinSearchError('合集编号无效', 400);
    const query = { mix_id: mixId, count: '20', include_raw: 'true', ...DouyinSearchService.#cursor(cursor) };
    return this.#admit(member, async () => {
      const page = await this.#cached('mix/posts', query, cursor);
      return this.#collected(await this.#posts(page.data, page.observedAt, page.cached));
    });
  }
}
