/** What the routes use: the stored login, the connector state and the paced read of a ranking, behind one object. */
import { SHORTDRAMAS_ORIGIN, SHORTDRAMAS_SOURCE, type ShortdramasAdminStatus, type ShortdramasBoard, type ShortdramasItem, type ShortdramasLastRead,
  type ShortdramasMemberStatus, type ShortdramasPeriods, type ShortdramasProbeResult, type ShortdramasRanking, type ShortdramasReason } from '../../shared/shortdramas.ts';
import type { ShortdramasClient, RequestGate } from './client.ts';
import type { ShortdramasCredentials } from './credentials.ts';
import { ShortdramasReadError } from './parse.ts';
import { beijingDay, type ShortdramasSnapshot, type ShortdramasStore, type ShortdramasStoredReading } from './store.ts';

/** A ranking reading with the time it was taken. */
type Reading = ShortdramasSnapshot;

/** Settings the station's wiring may change; the defaults are the conservative ones. */
export interface ShortdramasServiceOptions {
  /** How long a saved ranking is considered fresh. */
  cacheMs?: number; now?: () => number; log?: (line: string) => void;
}

/** Reads saved rankings for members and fetches the source only for administrator actions. */
export class ShortdramasService {
  private readonly inflight = new Map<ShortdramasBoard, Promise<Reading>>();
  private readonly cacheMs: number;
  private readonly now: () => number;
  private readonly log: (line: string) => void;

  constructor(private readonly credentials: ShortdramasCredentials, private readonly store: ShortdramasStore, private readonly client: ShortdramasClient,
    private readonly gate: RequestGate, options: ShortdramasServiceOptions = {}) {
    this.cacheMs = options.cacheMs ?? 30 * 60_000;
    this.now = options.now ?? Date.now;
    this.log = options.log ?? (line => console.log(line));
  }

  /** The administrator's view of the stored login, the pause switch, the latest read and today's allowance. */
  async adminStatus(): Promise<ShortdramasAdminStatus> {
    const [credentials, state] = await Promise.all([this.credentials.status(), this.store.state()]);
    return { ...credentials, paused: state.paused, lastRead: state.lastRead, budget: state.budget };
  }

  /** What a member needs to know before relying on the data. */
  async memberStatus(): Promise<ShortdramasMemberStatus> {
    const [credentials, state] = await Promise.all([this.credentials.status(), this.store.state()]);
    return { configured: credentials.manageable && credentials.saved, paused: state.paused, lastRead: state.lastRead, budget: state.budget };
  }

  /** Stores a pasted Cookie as the company login; see {@link ShortdramasCredentials.save}. */
  async save(cookie: string): Promise<ShortdramasAdminStatus> {
    await this.credentials.save(cookie);
    return this.adminStatus();
  }

  /** Turns reading off or on; while it is off no request leaves the station. */
  async setPaused(paused: boolean): Promise<ShortdramasAdminStatus> {
    await this.store.setPaused(paused);
    return this.adminStatus();
  }

  /** One supervised read of the first ranking: it ignores the cache, keeps nothing in it and counts against the allowance. */
  async probe(): Promise<ShortdramasProbeResult> {
    const finishedAt = (): string => new Date(this.now()).toISOString();
    try {
      const reading = await this.read('hongguo_hot', false);
      return { ok: true, reason: null, finishedAt: finishedAt(), returned: reading.items.length, sample: reading.items.slice(0, 3).map(item => ({ rank: item.rank, title: item.title })) };
    } catch (error) {
      return { ok: false, reason: error instanceof ShortdramasReadError ? error.reason : 'network', finishedAt: finishedAt(), returned: 0, sample: [] };
    }
  }

  /**
   * A page of a saved ranking, without contacting the source: the last one, or the reading of one Beijing day.
   * Each work carries its rank on the latest earlier stored day.
   * @param period - A Beijing day `YYYY-MM-DD`; omitted means the last saved ranking.
   * @returns The page, or null when the board has never been synced or has no reading that day.
   */
  async ranking(board: ShortdramasBoard, offset: number, limit: number, period?: string): Promise<ShortdramasRanking | null> {
    let reading: ShortdramasStoredReading | null;
    if (period === undefined) {
      const latest = await this.store.snapshot(board);
      reading = latest && { ...latest, period: beijingDay(Date.parse(latest.observedAt)) };
    } else reading = await this.store.reading(board, period);
    if (!reading) return null;
    const previous = await this.store.readingBefore(board, reading.period);
    const byId = new Map<string, number>(), byTitle = new Map<string, number>();
    for (const item of previous?.items ?? []) {
      if (item.id !== null && !byId.has(item.id)) byId.set(item.id, item.rank);
      if (!byTitle.has(item.title)) byTitle.set(item.title, item.rank);
    }
    const age = this.now() - Date.parse(reading.observedAt);
    return { source: SHORTDRAMAS_SOURCE, sourceUrl: `${SHORTDRAMAS_ORIGIN}/`, board, period: reading.period, previousPeriod: previous?.period ?? null,
      observedAt: reading.observedAt, cachedAt: reading.observedAt, fromCache: true,
      stale: age < 0 || age >= this.cacheMs, returned: reading.items.length, requested: 100, offset,
      items: reading.items.slice(offset, offset + limit).map(item => ({ ...item,
        previousRank: previous === null ? null : (item.id === null ? byTitle.get(item.title) : byId.get(item.id)) ?? null })) };
  }

  /** The Beijing days with a stored reading of one board, newest first. */
  async periods(board: ShortdramasBoard): Promise<ShortdramasPeriods> {
    return { board, periods: await this.store.periods(board) };
  }

  /** Fetches and stores one ranking for an administrator; a failed or paused read keeps the last success. */
  async sync(board: ShortdramasBoard): Promise<{ ok: true; board: ShortdramasBoard; observedAt: string; returned: number }> {
    const reading = await this.read(board, true);
    return { ok: true, board, observedAt: reading.observedAt, returned: reading.items.length };
  }

  /** A source request; simultaneous syncs of one board share the same request. */
  private read(board: ShortdramasBoard, useCache: boolean): Promise<Reading> {
    if (!useCache) return this.fetchFresh(board, false);
    const pending = this.inflight.get(board);
    if (pending) return pending;
    const started = this.fetchFresh(board, true).finally(() => { this.inflight.delete(board); });
    this.inflight.set(board, started);
    return started;
  }

  private async fetchFresh(board: ShortdramasBoard, keep: boolean): Promise<Reading> {
    return this.gate.run(async () => {
      const state = await this.store.state();
      if (state.paused) throw new ShortdramasReadError('paused');
      await this.checkExpiry();
      let cookie: string | null;
      try { cookie = await this.credentials.header(); } catch { this.log(`shortdramas read: ${board} failed not-configured`); cookie = null; }
      if (cookie === null) throw new ShortdramasReadError('not-configured');
      if (!(await this.store.reserve())) throw new ShortdramasReadError('budget-exhausted');
      let items: ShortdramasItem[];
      try {
        items = await this.client.rank(board, cookie);
        await this.checkExpiry();
      } catch (error) {
        const reason: ShortdramasReason = error instanceof ShortdramasReadError ? error.reason : 'network';
        await this.finish(board, 'failed', reason, 0);
        throw error instanceof ShortdramasReadError ? error : new ShortdramasReadError(reason);
      }
      const reading: Reading = { items, observedAt: new Date(this.now()).toISOString() };
      if (keep) {
        const lastRead: ShortdramasLastRead = { status: 'ok', reason: null, finishedAt: reading.observedAt, board, returned: items.length };
        if (!await this.store.saveSnapshot(board, reading, lastRead)) {
          await this.finish(board, 'failed', 'paused', 0);
          throw new ShortdramasReadError('paused');
        }
        this.log(`shortdramas read: ${board} ok -`);
      } else {
        await this.finish(board, 'ok', null, items.length);
      }
      return reading;
    });
  }

  private async checkExpiry(): Promise<void> {
    const { cookieExpiresAt } = await this.credentials.status();
    if (cookieExpiresAt !== null && Date.parse(cookieExpiresAt) <= this.now()) throw new ShortdramasReadError('login-expired');
  }

  private async finish(board: ShortdramasBoard, status: ShortdramasLastRead['status'], reason: ShortdramasReason | null, returned: number): Promise<void> {
    this.log(`shortdramas read: ${board} ${status} ${reason ?? '-'}`);
    await this.store.record({ status, reason, finishedAt: new Date(this.now()).toISOString(), board, returned });
  }
}
