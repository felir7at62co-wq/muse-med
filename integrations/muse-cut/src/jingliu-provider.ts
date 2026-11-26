/**
 * The Jingliu studio as a provider of jobs: it reads a job and a shot, and nothing else.
 *
 * It calls the studio's read workflows `get_job` and `get_shot` through one function the host supplies, so it holds no
 * login and cannot submit or spend. Submitting stays with the `jingliu_run` tool, which quotes, asks and holds the credit.
 *
 * @module
 */
import type { Cost, JobState, JobStatus, Provider, ShotVersion } from './regeneration.ts'

/** One row of the studio's credit ledger, as the Muse connection reports it. */
export interface LedgerRow {
  readonly kind: string
  /** Signed: a hold is negative; a settlement is positive when it gives back and negative when it charges more. */
  readonly amountFen: number
  readonly jobId?: string
}

/** Run one studio workflow of the signed-in account and return its JSON answer. */
export type StudioRead = (workflow: 'get_job' | 'get_shot', args: Readonly<Record<string, string>>) => Promise<unknown>

const STATES: Readonly<Record<string, JobState>> = { pending: 'queued', running: 'running', done: 'ready', failed: 'failed', cancelled: 'cancelled' }

type Fields = Readonly<Record<string, unknown>>

function fields(value: unknown, what: string): Fields {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) throw new Error(`the studio gave no ${what}`)
  const record = value as Fields
  if (record.ok !== true) throw new Error(typeof record.error === 'string' ? record.error : `the studio refused ${what}`)
  return record
}

/**
 * What one job cost, from the rows of the ledger. The studio holds the estimate when a job is submitted and, when it ends,
 * writes one settlement row that gives back the difference, charges more, or gives back all of it; that row is the only
 * sign that the job is settled.
 * @param jobId - The studio's id of the job.
 * @param rows - Ledger rows, newest first or in any order.
 * @returns `unknown` when no hold of the job is among the rows (the credit gate was off, or the row is not in the rows
 *   read); `estimated` while only the hold is there; `refunded` when all of it came back; `settled` otherwise.
 */
export function costOfJob(jobId: string, rows: readonly LedgerRow[]): Cost {
  const mine = rows.filter(row => row.jobId === jobId)
  const held = -mine.filter(row => row.kind === 'hold').reduce((sum, row) => sum + row.amountFen, 0)
  if (!(held > 0)) return { state: 'unknown' }
  const settlements = mine.filter(row => row.kind === 'settle' || row.kind === 'refund')
  if (settlements.length === 0) return { state: 'estimated', fen: held }
  const cost = held - settlements.reduce((sum, row) => sum + row.amountFen, 0)
  if (cost < 0) return { state: 'unknown' }
  return cost === 0 ? { state: 'refunded', fen: held } : { state: 'settled', fen: cost }
}

/**
 * The cost of a job read from the signed-in account's ledger. The connection returns only the newest 50 rows, so the
 * cost of an older job is unknown.
 * @param readLedger - Reads the newest rows of the account's ledger.
 * @returns A function for the `cost` argument of {@link jingliuProvider}.
 */
export function ledgerCost(readLedger: () => Promise<readonly LedgerRow[]>): (jobId: string) => Promise<Cost> {
  return async jobId => costOfJob(jobId, await readLedger())
}

/**
 * A provider that reads jobs and shots from the studio.
 * @param read - Runs a read workflow of the signed-in account.
 * @param cost - Reads what a job cost, usually {@link ledgerCost}. Without it the cost of a job is unknown.
 * @returns The provider.
 */
export function jingliuProvider(read: StudioRead, cost: (jobId: string) => Promise<Cost> = () => Promise.resolve({ state: 'unknown' })): Provider {
  return {
    async status(jobId: string): Promise<JobStatus> {
      const job = fields(await read('get_job', { job_id: jobId }), 'job')
      const state = typeof job.status === 'string' ? STATES[job.status] : undefined
      if (state === undefined) throw new Error(`the studio reports a job state that is not known: ${String(job.status)}`)
      if (typeof job.progress !== 'number' || !Number.isFinite(job.progress)) throw new Error('the studio gave no job progress')
      const progress = Math.max(0, Math.min(1, job.progress / 100))
      return typeof job.error === 'string' && job.error !== '' ? { state, progress, error: job.error } : { state, progress }
    },
    async version(shotId: string): Promise<ShotVersion | undefined> {
      const shot = fields(await read('get_shot', { shot_id: shotId }), 'shot')
      // The studio's planned length; a player that has the file should use the file's own length.
      if (typeof shot.video_url !== 'string' || shot.video_url === '' || typeof shot.duration_sec !== 'number' || !(shot.duration_sec > 0)) return undefined
      return { source: shot.video_url, durationMs: Math.round(shot.duration_sec * 1000) }
    },
    cost,
  }
}
