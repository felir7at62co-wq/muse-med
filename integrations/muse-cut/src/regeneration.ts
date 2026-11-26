/**
 * Following the jobs that make new versions of shots.
 *
 * The agent submits a job through the studio's own tool, which quotes the price, asks the person and holds the credit on
 * the studio's ledger. This module never submits and never spends: it follows a job the agent names, reads what the
 * provider reports, and turns a finished job into versions the cut can adopt.
 *
 * @module
 */
import type { Span, Take } from './cut.ts'

/**
 * Money, in fen (1 yuan is 100 fen), as far as it is known. A price that is not known is `unknown`, never 0.
 * `estimated` is held and not settled; `settled` is what was finally taken; `refunded` was given back.
 */
export type Cost =
  | { readonly state: 'unknown' }
  | { readonly state: 'estimated' | 'settled' | 'refunded'; readonly fen: number }

/** How far a job has come. `ready`, `failed` and `cancelled` are final. */
export type JobState = 'queued' | 'running' | 'ready' | 'failed' | 'cancelled'

/** What a provider reports about one job. */
export interface JobStatus {
  readonly state: JobState
  /** From 0 to 1. */
  readonly progress: number
  readonly error?: string
}

/** The video a finished job made for one shot. */
export interface ShotVersion {
  readonly source: string
  readonly durationMs: number
}

/** The service that runs the jobs. */
export interface Provider {
  status(jobId: string): Promise<JobStatus>
  /** The current video of a shot, or undefined when the shot has none. */
  version(shotId: string): Promise<ShotVersion | undefined>
  /** What the job cost so far. */
  cost(jobId: string): Promise<Cost>
}

/** A shot of the cut that a job makes a new version for, with the stretch that was asked for. */
export interface JobShot {
  readonly clipId: string
  readonly shotId: string
  /** The stretch of the video at the time of the request. A split or trim afterwards does not change it. */
  readonly span: Span
}

/** A job the agent submitted, as the cut sees it. */
export interface Job {
  readonly jobId: string
  readonly shots: readonly JobShot[]
  readonly state: JobState
  readonly progress: number
  readonly error?: string
  /** The last read failed, and this is why. The job's state is the last one that was read. */
  readonly problem?: string
  readonly cost: Cost
  /** By shot id; present once the job is ready. */
  readonly versions: Readonly<Record<string, ShotVersion>>
}

/** What a set of jobs cost. A total with `complete: false` is "at least". */
export interface Spent {
  readonly settledFen: number
  readonly estimatedFen: number
  readonly refundedFen: number
  readonly unknownJobs: number
  /** Every job is final and every price is settled or refunded. */
  readonly complete: boolean
}

const FINAL: readonly JobState[] = ['ready', 'failed', 'cancelled']
const PAID: readonly Cost['state'][] = ['settled', 'refunded']

/** The jobs of one cut. */
export class Regenerations {
  readonly #provider: Provider
  readonly #jobs = new Map<string, Job>()

  /**
   * @param provider - The service the jobs run on.
   */
  constructor(provider: Provider) {
    this.#provider = provider
  }

  /**
   * Follow a job the agent submitted. Following the same job again changes nothing.
   * @param jobId - The provider's id of the job.
   * @param shots - The shots of the cut the job makes versions for.
   * @returns The job as it stands.
   */
  follow(jobId: string, shots: readonly JobShot[]): Job {
    const known = this.#jobs.get(jobId)
    if (known !== undefined) return known
    const job: Job = { jobId, shots: [...shots], state: 'queued', progress: 0, cost: { state: 'unknown' }, versions: {} }
    this.#jobs.set(jobId, job)
    return job
  }

  /**
   * One job.
   * @param jobId - The provider's id of the job.
   * @returns The job, or undefined when it is not followed.
   */
  job(jobId: string): Job | undefined {
    return this.#jobs.get(jobId)
  }

  /**
   * Every followed job, in the order they were followed.
   * @returns The jobs.
   */
  jobs(): Job[] {
    return [...this.#jobs.values()]
  }

  /**
   * Ask the provider how every job stands. A final job is only asked what it cost, and only until that is settled or
   * refunded, since the studio settles after the job ends. A job whose read fails keeps its state and says why in
   * `problem`; the others still refresh.
   * @returns The jobs.
   */
  async refresh(): Promise<Job[]> {
    await Promise.all(this.jobs().filter(job => !FINAL.includes(job.state) || !PAID.includes(job.cost.state)).map(job => this.#refreshOne(job)))
    return this.jobs()
  }

  async #refreshOne(job: Job): Promise<void> {
    try {
      if (FINAL.includes(job.state)) {
        const { problem, ...rest } = job
        void problem
        this.#jobs.set(job.jobId, { ...rest, cost: await this.#provider.cost(job.jobId) })
        return
      }
      const status = await this.#provider.status(job.jobId)
      let next: Job = {
        jobId: job.jobId, shots: job.shots, state: status.state, progress: status.progress, cost: job.cost, versions: job.versions,
        ...(status.error === undefined ? {} : { error: status.error }),
      }
      if (status.state === 'ready') next = await this.#withVersions(next)
      this.#jobs.set(job.jobId, { ...next, cost: await this.#provider.cost(job.jobId) })
    } catch (error) {
      this.#jobs.set(job.jobId, { ...job, problem: error instanceof Error ? error.message : String(error) })
    }
  }

  async #withVersions(job: Job): Promise<Job> {
    const versions: Record<string, ShotVersion> = {}
    for (const { shotId } of job.shots) {
      const version = await this.#provider.version(shotId)
      if (version !== undefined) versions[shotId] = version
    }
    const missing = job.shots.filter(({ shotId }) => versions[shotId] === undefined).map(({ shotId }) => shotId)
    return { ...job, versions, ...(missing.length === 0 ? {} : { error: `no video for ${missing.join(', ')}` }) }
  }

  /**
   * The versions a finished job made, as takes the cut can adopt. Each take shows the stretch that was asked for.
   * @param jobId - The provider's id of the job.
   * @returns One take per shot that has a video; none while the job is not ready.
   */
  takes(jobId: string): Take[] {
    const job = this.#jobs.get(jobId)
    if (job === undefined || job.state !== 'ready') return []
    return job.shots.flatMap(({ shotId, span }) => {
      const version = job.versions[shotId]
      return version === undefined ? [] : [{ key: jobId, video: span.video, from: span.from, to: span.to, source: version.source, lo: 0, hi: version.durationMs }]
    })
  }

  /**
   * What the followed jobs cost.
   * @returns The totals; `complete` is false while any price is held but not settled, or not known.
   */
  spent(): Spent {
    let settledFen = 0, estimatedFen = 0, refundedFen = 0, unknownJobs = 0
    let allFinal = true
    for (const job of this.#jobs.values()) {
      allFinal &&= FINAL.includes(job.state)
      if (job.cost.state === 'unknown') unknownJobs += 1
      else if (job.cost.state === 'settled') settledFen += job.cost.fen
      else if (job.cost.state === 'estimated') estimatedFen += job.cost.fen
      else refundedFen += job.cost.fen
    }
    return { settledFen, estimatedFen, refundedFen, unknownJobs, complete: allFinal && estimatedFen === 0 && unknownJobs === 0 }
  }
}
