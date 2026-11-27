/**
 * Following the jobs that make new versions of shots.
 *
 * The agent submits each job through `video_generate`, which prices the batch, asks the owner once on the money card and
 * charges through the company gateway. This module never submits and never spends: it follows a job id the agent names,
 * reads that job from the gateway, and turns a finished job into versions the cut can adopt.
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

/** The video a finished job made for one shot. */
export interface ShotVersion {
  readonly source: string
  /** Absent when the supplier did not report a length; the take then covers the stretch that was asked for. */
  readonly durationMs?: number
}

/** One output of a gateway job. `ref` is an opaque result id, not a URL. */
export interface GenerationOutput {
  readonly ref: string
  readonly type: 'image' | 'video'
  readonly w?: number
  readonly h?: number
  /** Length in seconds, when the supplier reports it. */
  readonly sec?: number
}

/** A job as the company gateway reports it. */
export interface GenerationJob {
  readonly job_id: string
  /** Identifies the submission; it is what settles whether a job in `uncertain` state was accepted. */
  readonly request_id: string
  readonly kind: 'image' | 'video' | 'upscale' | 'erase'
  readonly state: 'queued' | 'running' | 'done' | 'failed' | 'canceled' | 'uncertain'
  /** From 0 to 1; present only when the supplier reports it. */
  readonly progress?: number
  readonly error?: { readonly kind: string; readonly text: string }
  readonly outputs: readonly GenerationOutput[]
  readonly cost: { readonly fen: number | null; readonly state: 'exact' | 'estimated' | 'unpriced' }
}

/** The gateway the jobs run on. */
export interface Provider {
  /** Read one job: its state, progress, outputs and price. */
  read(jobId: string): Promise<GenerationJob>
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

const STATES = { queued: 'queued', running: 'running', done: 'ready', failed: 'failed', canceled: 'cancelled' } as const

/** `unpriced` and a missing amount are `unknown`, never 0. An exact 0 on a failed or cancelled job stays `settled` 0. */
function costOf(cost: GenerationJob['cost']): Cost {
  if (cost.state === 'unpriced' || cost.fen === null) return { state: 'unknown' }
  return { state: cost.state === 'exact' ? 'settled' : 'estimated', fen: cost.fen }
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
   * Read every job from the gateway. A final job is only read for its price, and only until that is settled or
   * refunded, since the gateway settles after the job ends. A job whose read fails keeps its state and says why in
   * `problem`; the others still refresh.
   * @returns The jobs.
   */
  async refresh(): Promise<Job[]> {
    await Promise.all(this.jobs().filter(job => !FINAL.includes(job.state) || !PAID.includes(job.cost.state)).map(job => this.#refreshOne(job)))
    return this.jobs()
  }

  async #refreshOne(job: Job): Promise<void> {
    try {
      const read = await this.#provider.read(job.jobId)
      const cost = costOf(read.cost)
      const { problem, ...rest } = job
      void problem
      if (FINAL.includes(job.state)) {
        this.#jobs.set(job.jobId, { ...rest, cost })
        return
      }
      if (read.state === 'uncertain') {
        this.#jobs.set(job.jobId, { ...rest, cost, problem: `The outcome of the submission is unknown; check it by request id ${read.request_id}.` })
        return
      }
      const state = STATES[read.state]
      const next: Job = {
        ...rest, state, cost, progress: read.progress ?? (state === 'ready' ? 1 : 0),
        ...(read.error === undefined ? {} : { error: read.error.text }),
      }
      this.#jobs.set(job.jobId, state === 'ready' ? withVersions(next, read.outputs) : next)
    } catch (error) {
      this.#jobs.set(job.jobId, { ...job, problem: error instanceof Error ? error.message : String(error) })
    }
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
      return version === undefined ? [] : [{ key: jobId, video: span.video, from: span.from, to: span.to, source: version.source, lo: 0, hi: version.durationMs ?? span.to - span.from }]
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

/** The first video output is the version of the first shot, the second of the second, and so on. */
function withVersions(job: Job, outputs: readonly GenerationOutput[]): Job {
  const videos = outputs.filter(output => output.type === 'video')
  const versions: Record<string, ShotVersion> = {}
  job.shots.forEach(({ shotId }, index) => {
    const output = videos[index]
    if (output !== undefined) versions[shotId] = { source: output.ref, ...(output.sec === undefined ? {} : { durationMs: Math.round(output.sec * 1000) }) }
  })
  const missing = job.shots.filter(({ shotId }) => versions[shotId] === undefined).map(({ shotId }) => shotId)
  return { ...job, versions, ...(missing.length === 0 ? {} : { error: `no video for ${missing.join(', ')}` }) }
}
