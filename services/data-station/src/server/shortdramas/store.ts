/** State of the 短剧创作者中心 connector that is not a secret: the pause switch, the latest read and today's request count. */
import type { PGlite } from '@electric-sql/pglite';
import { z } from 'zod';
import { SHORTDRAMAS_SOURCE, type ShortdramasBoard, type ShortdramasBudget, type ShortdramasItem, type ShortdramasLastRead } from '../../shared/shortdramas.ts';

const person = z.object({ name: z.string(), role: z.string().nullable() }).strict();
const items = z.array(z.object({
  id: z.string().nullable(), rank: z.number().int().positive(), title: z.string(), genreType: z.number().int().nullable(),
  metricType: z.string().nullable(), metricValue: z.number().finite(), changeType: z.number().int().nullable(), changeAmount: z.string().nullable(),
  directors: z.array(person), writers: z.array(person), actors: z.array(person),
  heatTrend: z.array(z.object({ date: z.string(), value: z.number().finite() }).strict()), companies: z.array(z.string()), description: z.string().nullable(),
}).strict()).max(100);
const snapshotRow = z.object({ observed_at: z.string().datetime({ offset: true }), items });

/** A successfully validated source reading. */
export interface ShortdramasSnapshot { observedAt: string; items: ShortdramasItem[] }

/** The stored ranking cannot be read or written safely. */
export class ShortdramasSnapshotError extends Error {
  constructor() { super('snapshot-unavailable'); this.name = 'ShortdramasSnapshotError'; }
}

/** The Beijing calendar day of a time as `YYYY-MM-DD`; the daily allowance restarts with it. */
export function beijingDay(time: number): string {
  return new Date(time + 8 * 3_600_000).toISOString().slice(0, 10);
}

/** Secret-free connector state kept in one database row so a restart neither forgets the pause nor refunds today's requests. */
export class ShortdramasStore {
  constructor(private readonly database: PGlite, private readonly limit: number, private readonly now: () => number = Date.now) {}

  /** Creates the settings table and its single row. */
  async initialize(): Promise<void> {
    await this.database.exec(`CREATE TABLE IF NOT EXISTS shortdramas_settings (
      id integer PRIMARY KEY CHECK (id=1), paused boolean NOT NULL DEFAULT false, last_read jsonb,
      budget_day text NOT NULL DEFAULT '', budget_used integer NOT NULL DEFAULT 0
    ); INSERT INTO shortdramas_settings (id) VALUES (1) ON CONFLICT (id) DO NOTHING;
    CREATE TABLE IF NOT EXISTS shortdramas_snapshots (
      source text NOT NULL, board text NOT NULL, observed_at text NOT NULL, items jsonb NOT NULL,
      PRIMARY KEY (source, board)
    );`);
  }

  /** Returns the last valid success for one source and board, or null when none has been saved. */
  async snapshot(board: ShortdramasBoard): Promise<ShortdramasSnapshot | null> {
    try {
      const row = (await this.database.query('SELECT observed_at,items FROM shortdramas_snapshots WHERE source=$1 AND board=$2', [SHORTDRAMAS_SOURCE, board])).rows[0];
      if (!row) return null;
      const result = snapshotRow.safeParse(row);
      if (!result.success) throw new ShortdramasSnapshotError();
      return { observedAt: result.data.observed_at, items: result.data.items };
    } catch { throw new ShortdramasSnapshotError(); }
  }

  /** Atomically saves a success and its status unless the administrator has paused the connector. */
  async saveSnapshot(board: ShortdramasBoard, snapshot: ShortdramasSnapshot, lastRead: ShortdramasLastRead): Promise<boolean> {
    try {
      return await this.database.transaction(async transaction => {
        const state = (await transaction.query<{ paused: boolean }>('SELECT paused FROM shortdramas_settings WHERE id=1 FOR UPDATE')).rows[0];
        if (!state) throw new ShortdramasSnapshotError();
        if (state.paused) return false;
        await transaction.query(`INSERT INTO shortdramas_snapshots (source,board,observed_at,items) VALUES ($1,$2,$3,$4::jsonb)
          ON CONFLICT (source,board) DO UPDATE SET observed_at=excluded.observed_at,items=excluded.items`,
        [SHORTDRAMAS_SOURCE, board, snapshot.observedAt, JSON.stringify(snapshot.items)]);
        await transaction.query('UPDATE shortdramas_settings SET last_read=$1::jsonb WHERE id=1', [JSON.stringify(lastRead)]);
        return true;
      });
    } catch { throw new ShortdramasSnapshotError(); }
  }

  /** The pause switch, the latest read and today's allowance. */
  async state(): Promise<{ paused: boolean; lastRead: ShortdramasLastRead | null; budget: ShortdramasBudget }> {
    const row = (await this.database.query<{ paused: boolean; last_read: ShortdramasLastRead | null; budget_day: string; budget_used: number }>(
      'SELECT paused,last_read,budget_day,budget_used FROM shortdramas_settings WHERE id=1')).rows[0]!;
    return { paused: row.paused, lastRead: row.last_read, budget: { usedToday: row.budget_day === beijingDay(this.now()) ? row.budget_used : 0, limit: this.limit } };
  }

  /** Sets the administrator's pause switch; while it is on no request leaves the station. */
  async setPaused(paused: boolean): Promise<void> {
    await this.database.query('UPDATE shortdramas_settings SET paused=$1 WHERE id=1', [paused]);
  }

  /** Remembers the latest attempt, whether it worked or not. */
  async record(lastRead: ShortdramasLastRead): Promise<void> {
    await this.database.query('UPDATE shortdramas_settings SET last_read=$1::jsonb WHERE id=1', [JSON.stringify(lastRead)]);
  }

  /**
   * Counts one request against today's allowance before it is sent.
   * @returns False when the allowance is used up; nothing is counted then.
   */
  async reserve(): Promise<boolean> {
    return this.database.transaction(async transaction => {
      const today = beijingDay(this.now());
      const row = (await transaction.query<{ budget_day: string; budget_used: number }>('SELECT budget_day,budget_used FROM shortdramas_settings WHERE id=1 FOR UPDATE')).rows[0]!;
      const used = row.budget_day === today ? row.budget_used : 0;
      if (used >= this.limit) return false;
      await transaction.query('UPDATE shortdramas_settings SET budget_day=$1,budget_used=$2 WHERE id=1', [today, used + 1]);
      return true;
    });
  }
}
