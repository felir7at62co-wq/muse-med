/** Isolated ADX ranking snapshots and collection outcomes. */
import { createHash } from 'node:crypto';
import type { PGlite } from '@electric-sql/pglite';
import type { AdxRun, AdxSnapshot } from './contract.ts';

/** A previously used run ID was submitted with different data. */
export class AdxRunConflict extends Error {
  constructor() { super('同一采集记录已有不同内容'); this.name = 'AdxRunConflict'; }
}

/** Stores complete ADX snapshots separately from other platforms. */
export class AdxStore {
  constructor(private readonly database: PGlite, private readonly configured: boolean) {}

  /** Create the source-owned table without changing other platform records. */
  async initialize(): Promise<void> {
    await this.database.exec(`CREATE TABLE IF NOT EXISTS adx_runs (
      run_id text PRIMARY KEY, digest text NOT NULL, status text NOT NULL, reason text,
      finished_at timestamptz NOT NULL, board_date date, observed_at timestamptz, snapshot jsonb
    ); CREATE INDEX IF NOT EXISTS adx_runs_latest ON adx_runs(status, board_date DESC, observed_at DESC);`);
  }

  /** Save once; replaying an identical run is safe, while a conflicting replay is refused. */
  async ingest(run: AdxRun): Promise<{ duplicate: boolean }> {
    const digest = createHash('sha256').update(JSON.stringify(run)).digest('hex');
    const snapshot = run.snapshot;
    const inserted = await this.database.query<{ run_id: string }>(`INSERT INTO adx_runs
      (run_id,digest,status,reason,finished_at,board_date,observed_at,snapshot)
      VALUES ($1,$2,$3,$4,$5,$6,$7,$8::jsonb) ON CONFLICT DO NOTHING RETURNING run_id`,
    [run.runId, digest, run.status, run.reason, run.finishedAt, snapshot?.boardDate ?? null,
      snapshot?.observedAt ?? null, snapshot ? JSON.stringify(snapshot) : null]);
    if (inserted.rows.length) return { duplicate: false };
    const existing = (await this.database.query<{ digest: string }>('SELECT digest FROM adx_runs WHERE run_id=$1', [run.runId])).rows[0];
    if (!existing || existing.digest !== digest) throw new AdxRunConflict();
    return { duplicate: true };
  }

  /** Return the newest complete board and the latest attempt independently. */
  async board(): Promise<{ configured: boolean; latest: AdxSnapshot | null; lastAttempt: { status: string; reason: string | null; finishedAt: string } | null }> {
    const latest = (await this.database.query<{ snapshot: AdxSnapshot }>(`SELECT snapshot FROM adx_runs WHERE status='complete'
      ORDER BY board_date DESC, observed_at DESC, run_id DESC LIMIT 1`)).rows[0]?.snapshot ?? null;
    const last = (await this.database.query<{ status: string; reason: string | null; finished_at: Date }>(
      'SELECT status,reason,finished_at FROM adx_runs ORDER BY finished_at DESC,run_id DESC LIMIT 1')).rows[0];
    return { configured: this.configured, latest, lastAttempt: last ? { status: last.status, reason: last.reason, finishedAt: last.finished_at.toISOString() } : null };
  }
}
