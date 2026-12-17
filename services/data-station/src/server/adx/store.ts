/** Isolated ADX ranking snapshots and collection outcomes. */
import { createHash } from 'node:crypto';
import type { PGlite } from '@electric-sql/pglite';
import type { AdxBoardResponse } from '../../shared/adx.ts';
import { adxSnapshotSchema, type AdxRun, type AdxSnapshot } from './contract.ts';

/** A previously used run ID was submitted with different data. */
export class AdxRunConflict extends Error {
  constructor() { super('同一采集记录已有不同内容'); this.name = 'AdxRunConflict'; }
}

/** The selected ADX snapshots exceed the bounded size for one topic request. */
export class AdxWindowTooLarge extends Error {
  constructor() { super('ADX 题材窗口过大，请缩短时间范围'); this.name = 'AdxWindowTooLarge'; }
}

/** Maximum serialized bytes loaded from snapshots for one topic request. */
const MAX_WINDOW_BYTES = 32 * 1024 * 1024;

/** A board with fewer entries than this share of the last complete board is not trusted as complete. */
export const SHRINK_FLOOR = 0.5;
/** Two later boards of nearly the same size, on different days, show that ADX's board really got shorter. */
const SAME_SIZE_TOLERANCE = 0.1;

/** How one upload was stored: a trusted complete board, a failed read, or a complete-looking board with far fewer entries. */
export type AdxStored = 'complete' | 'suspect' | 'failed';
/** Entry counts behind a `suspect` or a confirmed shrink. */
export interface AdxRunDetail { total: number; previousTotal: number; confirmedBy?: string }

/** Stores complete ADX snapshots separately from other platforms. */
export class AdxStore {
  constructor(private readonly database: PGlite, private readonly configured: boolean) {}

  /** Create the source-owned table without changing other platform records. */
  async initialize(): Promise<void> {
    await this.database.exec(`CREATE TABLE IF NOT EXISTS adx_runs (
      run_id text PRIMARY KEY, digest text NOT NULL, status text NOT NULL, reason text,
      finished_at timestamptz NOT NULL, board_date date, observed_at timestamptz, snapshot jsonb, detail jsonb
    ); ALTER TABLE adx_runs ADD COLUMN IF NOT EXISTS detail jsonb;
    CREATE INDEX IF NOT EXISTS adx_runs_latest ON adx_runs(status, board_date DESC, observed_at DESC);`);
  }

  /**
   * Decide whether a complete-looking board is trusted. A board that is not even half as long as the last complete board is kept
   * as `suspect` and never shown; a second board of about the same short length from a later day is accepted as the new normal.
   */
  private async judge(snapshot: AdxSnapshot): Promise<{ status: 'complete' | 'suspect'; detail: AdxRunDetail | null }> {
    const total = snapshot.coverage.total;
    const previous = (await this.database.query<{ total: number; finished_at: Date }>(`SELECT (snapshot->'coverage'->>'total')::int AS total, finished_at
      FROM adx_runs WHERE status='complete' ORDER BY board_date DESC, observed_at DESC, run_id DESC LIMIT 1`)).rows[0];
    if (!previous || total >= Math.ceil(previous.total * SHRINK_FLOOR)) return { status: 'complete', detail: null };
    const detail: AdxRunDetail = { total, previousTotal: previous.total };
    const earlier = (await this.database.query<{ total: number; board_date: string }>(`SELECT (snapshot->'coverage'->>'total')::int AS total, board_date::text AS board_date
      FROM adx_runs WHERE status='suspect' AND finished_at > $1 ORDER BY finished_at DESC, run_id DESC LIMIT 1`, [previous.finished_at])).rows[0];
    if (earlier && earlier.board_date < snapshot.boardDate && Math.abs(earlier.total - total) <= Math.max(2, Math.ceil(earlier.total * SAME_SIZE_TOLERANCE))) {
      return { status: 'complete', detail: { ...detail, confirmedBy: earlier.board_date } };
    }
    return { status: 'suspect', detail };
  }

  /** Save once; replaying an identical run is safe, while a conflicting replay is refused. */
  async ingest(run: AdxRun): Promise<{ duplicate: boolean; stored: AdxStored }> {
    const digest = createHash('sha256').update(JSON.stringify(run)).digest('hex');
    const snapshot = run.snapshot;
    const verdict = run.status === 'complete' ? await this.judge(run.snapshot) : { status: 'failed' as const, detail: null };
    const status = verdict.status, reason = status === 'suspect' ? 'shrunk' : run.reason;
    const inserted = await this.database.query<{ run_id: string }>(`INSERT INTO adx_runs
      (run_id,digest,status,reason,finished_at,board_date,observed_at,snapshot,detail)
      VALUES ($1,$2,$3,$4,$5,$6,$7,$8::jsonb,$9::jsonb) ON CONFLICT DO NOTHING RETURNING run_id`,
    [run.runId, digest, status, reason, run.finishedAt, snapshot?.boardDate ?? null,
      snapshot?.observedAt ?? null, snapshot ? JSON.stringify(snapshot) : null, verdict.detail ? JSON.stringify(verdict.detail) : null]);
    if (inserted.rows.length) return { duplicate: false, stored: status };
    const existing = (await this.database.query<{ digest: string; status: AdxStored }>('SELECT digest,status FROM adx_runs WHERE run_id=$1', [run.runId])).rows[0];
    if (!existing || existing.digest !== digest) throw new AdxRunConflict();
    return { duplicate: true, stored: existing.status };
  }

  /** Read at most one trusted snapshot per day, without materializing an oversized window in the application. */
  async themeWindow(start: string, end: string): Promise<{ configured: boolean; snapshots: AdxSnapshot[]; suspectDates: string[];
    latestBoardDate: string | null; latestObservedAt: string | null }> {
    const selected = await this.database.query<{ snapshot: AdxSnapshot | null; bytes: number | string }>(`
      WITH picked AS (
        SELECT DISTINCT ON (board_date) board_date, snapshot FROM adx_runs
        WHERE status='complete' AND board_date BETWEEN $1::date AND $2::date
        ORDER BY board_date, observed_at DESC, run_id DESC
      ), sized AS (
        SELECT *, octet_length(snapshot::text) AS size FROM picked
      ), total AS (
        SELECT COALESCE(sum(size), 0) AS bytes FROM sized
      )
      SELECT CASE WHEN total.bytes <= $3 THEN sized.snapshot ELSE NULL END AS snapshot, total.bytes
      FROM sized CROSS JOIN total ORDER BY sized.board_date`, [start, end, MAX_WINDOW_BYTES]);
    if (Number(selected.rows[0]?.bytes ?? 0) > MAX_WINDOW_BYTES) throw new AdxWindowTooLarge();
    const snapshots = selected.rows.map(row => {
      const parsed = adxSnapshotSchema.safeParse(row.snapshot);
      if (!parsed.success) throw new Error('Stored ADX snapshot failed validation');
      return parsed.data;
    });
    const suspects = await this.database.query<{ date: string }>(`SELECT DISTINCT board_date::text AS date FROM adx_runs
      WHERE status='suspect' AND board_date BETWEEN $1::date AND $2::date ORDER BY date`, [start, end]);
    const latest = (await this.database.query<{ date: string; observed: string }>(`SELECT board_date::text AS date, snapshot->>'observedAt' AS observed
      FROM adx_runs WHERE status='complete' ORDER BY board_date DESC, observed_at DESC, run_id DESC LIMIT 1`)).rows[0];
    return { configured: this.configured, snapshots, suspectDates: suspects.rows.map(row => row.date),
      latestBoardDate: latest?.date ?? null, latestObservedAt: latest?.observed ?? null };
  }

  /**
   * @param date Optional Beijing board date, matched exactly even when only suspect runs exist.
   * @returns One complete snapshot, its earlier available date, and the latest attempt across all dates.
   */
  async board(date?: string): Promise<AdxBoardResponse> {
    const row = (await this.database.query<{ snapshot: AdxSnapshot | null; previous_date: string | null }>(`
      WITH target AS (SELECT COALESCE($1::date, (SELECT max(board_date) FROM adx_runs WHERE status='complete')) AS day)
      SELECT (SELECT snapshot FROM adx_runs WHERE status='complete' AND board_date=target.day
        ORDER BY observed_at DESC, run_id DESC LIMIT 1) AS snapshot,
        (SELECT max(board_date)::text FROM adx_runs WHERE status='complete' AND board_date<target.day) AS previous_date
      FROM target`, [date ?? null])).rows[0]!;
    const last = (await this.database.query<{ status: string; reason: string | null; finished_at: Date; detail: AdxRunDetail | null }>(
      'SELECT status,reason,finished_at,detail FROM adx_runs ORDER BY finished_at DESC,run_id DESC LIMIT 1')).rows[0];
    return { configured: this.configured, latest: row.snapshot, previousDate: row.previous_date, ...(date ? { requestedDate: date } : {}),
      lastAttempt: last ? { status: last.status, reason: last.reason, finishedAt: last.finished_at.toISOString(), detail: last.detail } : null };
  }
}
