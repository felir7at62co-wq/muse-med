/**
 * The Jingliu studio as a provider of jobs: it reads a job and a shot, and nothing else.
 *
 * It calls the studio's read workflows `get_job` and `get_shot` through one function the host supplies, so it holds no
 * login and cannot submit or spend. Submitting stays with the `jingliu_run` tool, which quotes, asks and holds the credit.
 *
 * @module
 */
import type { Cost, JobState, JobStatus, Provider, ShotVersion } from './regeneration.ts'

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
 * A provider that reads jobs and shots from the studio.
 * @param read - Runs a read workflow of the signed-in account.
 * @param cost - Reads what a job cost. Without it the cost of a job is unknown; the studio's ledger answer does not name
 *   the job yet, so there is no honest default.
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
