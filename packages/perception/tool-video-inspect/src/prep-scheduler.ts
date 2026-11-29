/** Background preprocessing: one run per content key, a bounded pool, and a waiting caller's key going first. */
import { HarnessError } from '@deepseek-ai/dsh-llm'

/** Queue priority of a key a caller is waiting for; background work uses larger numbers. */
export const PREP_WAITING_PRIORITY = 0

/** How one run ended: every step done, or stopped early because its results cannot be kept now. */
export type PrepRunOutcome = 'complete' | 'paused'

/** One preparation request. */
export interface PrepTask {
  /** Content key of the source; a second request for the same key joins the running or queued run. */
  key: string
  /** Queue order; {@link PREP_WAITING_PRIORITY} marks a key a caller is waiting for. */
  priority: number
  /** Display name used in progress reports. */
  label: string
  /**
   * The work itself. It runs at most once per key until it settles; a settled key runs again only after a new request.
   * @param signal - Aborted when the scheduler is disposed.
   * @returns `paused` when the run stopped early because its results cannot be kept now.
   */
  run(signal: AbortSignal): Promise<PrepRunOutcome>
}

/** One tracked content key. */
export interface PrepState {
  /** Content key of the source. */
  key: string
  /** Display name used in progress reports. */
  label: string
  /** Queue order; lower runs first. */
  priority: number
  /** Lifecycle of the key's preparation; `paused` is a run that stopped early because its results cannot be kept now. */
  status: 'queued' | 'running' | 'ready' | 'paused' | 'failed'
  /** Moment the current or last run started, in milliseconds. */
  startedAt?: number
  /** Failure message of the last run. */
  error?: string
}

/** Deployment bounds of the preprocessing pool. */
export interface PrepSchedulerOptions {
  /** Most simultaneous runs; with two or more, background work leaves one run for a waiting caller. */
  poolSize: number
  /** Estimated seconds per run before three runs have finished. */
  assumedSeconds: number
  /** Operator log line for a failed run. */
  warn(message: string): void
  /** Clock in milliseconds; replaced in tests. */
  now?: () => number
}

interface Entry {
  readonly key: string
  priority: number
  /** Whether a caller waits for this entry; a waiting entry may occupy the run the background work leaves free. */
  waiting: boolean
  readonly run: (signal: AbortSignal) => Promise<PrepRunOutcome>
}

const SAMPLES = 20

/**
 * Runs one preparation per content key in the background. A key never runs twice at once: asking again for a queued or
 * running key joins it, and a waiting caller's request also lifts its priority, while asking again after it settled
 * starts a new run. Waiting callers' keys go before background work, and with a pool of two or more, background work
 * never occupies the last free run. Disposal aborts and awaits runs and wakes every waiting caller.
 */
export class PrepScheduler {
  private readonly states = new Map<string, PrepState>()
  private readonly queue: Entry[] = []
  private readonly running = new Map<string, { abort: AbortController; done: Promise<void>; waiting: boolean }>()
  private readonly durations: number[] = []
  private readonly waiters = new Set<() => void>()
  private disposed = false

  constructor(private readonly options: PrepSchedulerOptions) {}

  private now(): number { return (this.options.now ?? Date.now)() }

  /**
   * Ask for one key to be prepared, joining an existing run or queue entry.
   * @param task - The work, its priority and its display name.
   * @returns The key's state after this request.
   * @throws HarnessError `VIDEO_PREP_UNAVAILABLE` after disposal.
   */
  request(task: PrepTask): PrepState {
    if (this.disposed) throw new HarnessError('Video preprocessing is unavailable: the plugin was disposed', 'VIDEO_PREP_UNAVAILABLE')
    const existing = this.states.get(task.key)
    if (existing?.status === 'queued' || existing?.status === 'running') {
      const queued = this.queue.find(entry => entry.key === task.key)
      if (queued !== undefined && task.priority < queued.priority) {
        // A caller both moves its key forward and leaves the reserve, so the pool may start another queued key.
        queued.priority = task.priority
        queued.waiting = true
        this.states.set(task.key, { ...existing, priority: task.priority })
        this.queue.sort((left, right) => left.priority - right.priority)
        this.dispatch()
      }
      return this.states.get(task.key) as PrepState
    }
    this.states.set(task.key, { key: task.key, label: task.label, priority: task.priority, status: 'queued' })
    this.queue.push({ key: task.key, priority: task.priority, waiting: task.priority === PREP_WAITING_PRIORITY,
      run: signal => task.run(signal) })
    this.queue.sort((left, right) => left.priority - right.priority)
    this.dispatch()
    return this.states.get(task.key) as PrepState
  }

  /**
   * Read one key's state without starting work.
   * @param key - Content key of the source.
   * @returns Its state, or undefined when this scheduler never saw the key.
   */
  state(key: string): PrepState | undefined { return this.states.get(key) }

  /**
   * Count the queued keys that run before one key.
   * @param key - Content key of a queued source.
   * @returns Queued keys ahead of it; zero when it is not queued.
   */
  ahead(key: string): number { return Math.max(0, this.queue.findIndex(entry => entry.key === key)) }

  /**
   * Wait for one key's queued or running work to settle.
   * @param key - Content key of the source.
   * @param signal - Ends the wait; the preparation itself continues.
   * @returns Its state once it settled, when it is untracked, or after disposal.
   */
  async wait(key: string, signal: AbortSignal): Promise<PrepState | undefined> {
    for (;;) {
      signal.throwIfAborted()
      const state = this.states.get(key)
      if (this.disposed || state === undefined || (state.status !== 'queued' && state.status !== 'running')) return state
      await new Promise<void>((resolve) => {
        const wake = () => { this.waiters.delete(wake); signal.removeEventListener('abort', wake); resolve() }
        this.waiters.add(wake)
        signal.addEventListener('abort', wake, { once: true })
      })
    }
  }

  /**
   * Abort every run and drop queued work.
   * @returns Only after every aborted run settled.
   */
  async dispose(): Promise<void> {
    this.disposed = true
    this.queue.length = 0
    const owners = [...this.running.values()]
    for (const owner of owners) owner.abort.abort(new Error('Video preprocessing disposed'))
    this.notify()
    await Promise.all(owners.map(owner => owner.done))
  }

  /**
   * Typical seconds of one run.
   * @returns The median of recent runs, or the assumed value before three have finished.
   */
  typicalSeconds(): number {
    if (this.durations.length < 3) return this.options.assumedSeconds
    const sorted = [...this.durations].sort((left, right) => left - right)
    return sorted[Math.floor(sorted.length / 2)] as number / 1000
  }

  private notify(): void {
    for (const wake of [...this.waiters]) wake()
  }

  private dispatch(): void {
    while (!this.disposed && this.running.size < this.options.poolSize) {
      const background = [...this.running.values()].filter(run => !run.waiting).length
      const reserve = this.options.poolSize > 1 ? 1 : 0
      const index = this.queue.findIndex(entry => entry.waiting || background < this.options.poolSize - reserve)
      if (index < 0) return
      const [entry] = this.queue.splice(index, 1) as [Entry]
      this.start(entry)
    }
  }

  private start(entry: Entry): void {
    const abort = new AbortController(), startedAt = this.now()
    this.states.set(entry.key, { ...this.states.get(entry.key) as PrepState, status: 'running', startedAt })
    const finish = (outcome: { status: 'ready' | 'paused' } | { status: 'failed'; error: string }): void => {
      this.running.delete(entry.key)
      const { error: _previous, ...state } = this.states.get(entry.key) as PrepState
      this.states.set(entry.key, { ...state, ...outcome })
      this.durations.push(this.now() - startedAt)
      if (this.durations.length > SAMPLES) this.durations.shift()
      this.notify()
      this.dispatch()
    }
    const done = Promise.resolve().then(() => entry.run(abort.signal)).then(
      (outcome) => { finish({ status: outcome === 'complete' ? 'ready' : 'paused' }) },
      (error: unknown) => {
        const message = error instanceof Error ? error.message : String(error)
        if (!this.disposed) this.options.warn(`video preprocessing of ${(this.states.get(entry.key) as PrepState).label} failed: ${message}`)
        finish({ status: 'failed', error: message })
      })
    this.running.set(entry.key, { abort, done, waiting: entry.waiting })
  }
}
