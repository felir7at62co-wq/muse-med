/** What the routes use: the stored login, the connector state and the paced read of a ranking, behind one object. */
import { SHORTDRAMAS_ORIGIN, SHORTDRAMAS_SOURCE, type ShortdramasAdminStatus, type ShortdramasBoard, type ShortdramasItem, type ShortdramasLastRead,
  type ShortdramasMemberStatus, type ShortdramasProbeResult, type ShortdramasRanking, type ShortdramasReason } from '../../shared/shortdramas.ts';
import type { ShortdramasClient, RequestGate } from './client.ts';
import type { ShortdramasCredentials } from './credentials.ts';
import { ShortdramasReadError } from './parse.ts';
import type { ShortdramasStore } from './store.ts';

/** A ranking reading with the time it was taken. */
interface Reading { items: ShortdramasItem[]; observedAt: string }

/** Settings the station's wiring may change; the defaults are the conservative ones. */
export interface ShortdramasServiceOptions {
  /** How long a ranking is reused before the source is asked again. */
  cacheMs?: number; now?: () => number; log?: (line: string) => void;
}

/** Reads rankings for members and for the administrator's supervised probe, and keeps the connector's visible state. */
export class ShortdramasService {
  private readonly cache = new Map<ShortdramasBoard, Reading>();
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
   * A page of one ranking, from the cache while it is fresh and otherwise from the source.
   * @throws ShortdramasReadError With the fixed reason the read failed for.
   */
  async ranking(board: ShortdramasBoard, offset: number, limit: number): Promise<ShortdramasRanking> {
    const cached = this.fresh(board);
    const reading = cached ?? await this.read(board, true);
    return { source: SHORTDRAMAS_SOURCE, sourceUrl: `${SHORTDRAMAS_ORIGIN}/`, board, observedAt: reading.observedAt, cachedAt: reading.observedAt, fromCache: cached !== undefined,
      returned: reading.items.length, requested: 100, offset, items: reading.items.slice(offset, offset + limit) };
  }

  private fresh(board: ShortdramasBoard): Reading | undefined {
    const reading = this.cache.get(board);
    return reading && this.now() - Date.parse(reading.observedAt) < this.cacheMs ? reading : undefined;
  }

  /** A read that reaches the source; a failure never replaces a good cached ranking. */
  private read(board: ShortdramasBoard, useCache: boolean): Promise<Reading> {
    if (!useCache) return this.fetchFresh(board, false);
    const pending = this.inflight.get(board);
    if (pending) return pending;
    const started = this.fetchFresh(board, true).finally(() => { this.inflight.delete(board); });
    this.inflight.set(board, started);
    return started;
  }

  private async fetchFresh(board: ShortdramasBoard, keep: boolean): Promise<Reading> {
    const state = await this.store.state();
    if (state.paused) throw new ShortdramasReadError('paused');
    let cookie: string | null;
    try { cookie = await this.credentials.header(); } catch { this.log(`shortdramas read: ${board} failed not-configured`); cookie = null; }
    if (cookie === null) throw new ShortdramasReadError('not-configured');
    if (!(await this.store.reserve())) throw new ShortdramasReadError('budget-exhausted');
    try {
      const items = await this.gate.run(() => this.client.rank(board, cookie));
      const reading: Reading = { items, observedAt: new Date(this.now()).toISOString() };
      if (keep) this.cache.set(board, reading);
      await this.finish(board, 'ok', null, items.length);
      return reading;
    } catch (error) {
      const reason: ShortdramasReason = error instanceof ShortdramasReadError ? error.reason : 'network';
      await this.finish(board, 'failed', reason, 0);
      throw error instanceof ShortdramasReadError ? error : new ShortdramasReadError(reason);
    }
  }

  private async finish(board: ShortdramasBoard, status: ShortdramasLastRead['status'], reason: ShortdramasReason | null, returned: number): Promise<void> {
    this.log(`shortdramas read: ${board} ${status} ${reason ?? '-'}`);
    await this.store.record({ status, reason, finishedAt: new Date(this.now()).toISOString(), board, returned });
  }
}
