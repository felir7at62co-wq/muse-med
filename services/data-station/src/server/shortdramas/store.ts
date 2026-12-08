/** State of the 短剧创作者中心 connector that is not a secret: the pause switch, the latest read and today's request count. */
import type { PGlite } from '@electric-sql/pglite';
import type { ShortdramasBudget, ShortdramasLastRead } from '../../shared/shortdramas.ts';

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
    ); INSERT INTO shortdramas_settings (id) VALUES (1) ON CONFLICT (id) DO NOTHING;`);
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
