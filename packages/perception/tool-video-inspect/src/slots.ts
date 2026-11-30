/** Slots for video inspection: a bounded pool, a fair waiting queue that keeps a caller's place, and recovery of stalled slots. */
import { HarnessError } from '@deepseek-ai/dsh-llm'

/** Deployment-resolved scheduler limits. */
export interface SlotSchedulerOptions {
  /** Most simultaneous holders. */
  limit: number
  /** Longest one call waits for a slot before it is told its place in the queue; zero tells it at once. */
  waitMs: number
  /** Longest a holder may go without activity before its slot is taken back. */
  staleMs: number
  /** How long a caller's place in the queue is kept after its call stopped waiting; zero keeps none. */
  ticketMs: number
  /** Operator log line for a slot that was taken back, and for the start of a memory shortage. */
  warn(message: string): void
  /**
   * Why no new holder may start now, or undefined when one may. While it names a reason, a call is refused at once and
   * waiting callers keep waiting; the periodic recovery hands them slots when it clears.
   */
  shortage?: () => string | undefined
  /** Clock in milliseconds; replaced in tests. */
  now?: () => number
}

/** One held slot. */
export interface SlotLease {
  /** Aborted when the scheduler takes the slot back; the holder stops its work. */
  readonly signal: AbortSignal
  /** Record activity so the slot is not taken back as stalled. */
  readonly beat: () => void
  /** Give the slot up; repeating it, or following a take-back, does nothing. */
  readonly release: () => void
}

/** One call asking for a slot. */
export interface SlotRequest {
  /** Tool name shown to other waiting callers. */
  tool: string
  /** Session whose place in the queue is kept after a timeout; a call without one keeps none. */
  sessionId?: string
  /** Cancels the wait. */
  signal: AbortSignal
  /**
   * Whether this call joins the queue. A call that does not join takes a free slot at once and is told the pool is busy
   * without waiting or keeping a place when none is free.
   */
  queue?: boolean
}

interface Holder {
  readonly tool: string
  readonly sessionId: string | undefined
  readonly startedAt: number
  lastBeat: number
  released: boolean
  readonly controller: AbortController
}

interface Entry {
  readonly seq: number
  readonly arrivedAt: number
  readonly tool: string
  readonly sessionId: string | undefined
  state: 'waiting' | 'parked'
  parkedUntil: number
  done: boolean
  settle?: (lease: SlotLease) => void
  timer?: ReturnType<typeof setTimeout>
}

/** Samples of recent hold times used for the wait estimate. */
const SAMPLES = 20
/** Hold time assumed before three runs have finished. */
const ASSUMED_HOLD_MS = 30_000

function abortReason(signal: AbortSignal): Error {
  return signal.reason instanceof Error ? signal.reason : new Error(String(signal.reason))
}

function duration(ms: number): string {
  const seconds = Math.max(1, Math.round(ms / 1000))
  return seconds < 90 ? `${seconds} seconds` : `${Math.round(seconds / 60)} minutes`
}

/**
 * Hands out the slots of one plugin instance. Callers wait in arrival order; a call that stopped waiting keeps its
 * place for `ticketMs`, so calling again continues the same wait. A slot goes to the earliest waiting caller; a kept
 * place whose caller is away never holds a slot idle. A holder that reports no activity for `staleMs`, or whose
 * Session ended, loses its slot and is aborted.
 */
export class SlotScheduler {
  private readonly holders = new Set<Holder>()
  private readonly queue: Entry[] = []
  private readonly samples: number[] = []
  private seq = 0
  private short: string | undefined
  private sweeper: ReturnType<typeof setInterval> | undefined

  constructor(private readonly options: SlotSchedulerOptions) {}

  private now(): number {
    return (this.options.now ?? Date.now)()
  }

  /** Start the periodic recovery of stalled slots and expired places. */
  start(): void {
    const every = Math.max(1000, Math.min(15_000, Math.floor(this.options.staleMs / 4)))
    this.sweeper = setInterval(() => { this.sweep() }, every)
    this.sweeper.unref()
  }

  /** Stop the periodic recovery. */
  dispose(): void {
    clearInterval(this.sweeper)
    this.sweeper = undefined
  }

  /**
   * Wait for a slot, or with `queue: false`, take a free one without ever waiting.
   * @param request - Calling tool, Session, cancellation and whether to join the queue.
   * @returns The held slot.
   * @throws HarnessError `VIDEO_INSPECT_BUSY` carrying the caller's place and wait estimate when no slot frees within
   * `waitMs`, or at once for a call that does not queue.
   */
  acquire(request: SlotRequest): Promise<SlotLease> {
    if (request.signal.aborted) return Promise.reject(abortReason(request.signal))
    this.purge()
    const shortage = this.shortage()
    if (shortage !== undefined) return Promise.reject(this.lowMemory(shortage))
    if (request.queue === false) {
      // Never ahead of a waiting caller: a free slot with callers still waiting belongs to them.
      if (this.holders.size >= this.options.limit || this.queue.some(entry => entry.state === 'waiting')) {
        return Promise.reject(this.busy(undefined, false))
      }
      return Promise.resolve(this.grant(request.tool, request.sessionId))
    }
    const arrivedAt = this.takeTicket(request.sessionId) ?? this.now()
    if (this.holders.size < this.options.limit && !this.queue.some(entry => entry.state === 'waiting')) {
      return Promise.resolve(this.grant(request.tool, request.sessionId))
    }
    if (this.options.waitMs === 0) return Promise.reject(this.busy(undefined))
    return new Promise<SlotLease>((resolve, reject) => {
      const entry: Entry = { seq: this.seq++, arrivedAt, tool: request.tool, sessionId: request.sessionId,
        state: 'waiting', parkedUntil: 0, done: false }
      const leave = () => {
        clearTimeout(entry.timer)
        request.signal.removeEventListener('abort', onAbort)
      }
      const onAbort = () => {
        if (entry.done) return
        entry.done = true
        leave()
        this.remove(entry)
        reject(abortReason(request.signal))
      }
      entry.settle = (lease) => {
        entry.done = true
        resolve(lease)
        leave()
      }
      entry.timer = setTimeout(() => {
        entry.done = true
        request.signal.removeEventListener('abort', onAbort)
        const error = this.busy(entry)
        this.park(entry)
        reject(error)
      }, this.options.waitMs)
      request.signal.addEventListener('abort', onAbort, { once: true })
      this.insert(entry)
    })
  }

  /**
   * Take back the slots a finished Session still holds and drop its kept place.
   * @param sessionId - The ended Session.
   * @returns How many slots were taken back.
   */
  endSession(sessionId: string): number {
    let taken = 0
    for (const holder of [...this.holders]) {
      if (holder.sessionId !== sessionId) continue
      this.takeBack(holder, 'its Session ended')
      taken += 1
    }
    for (const entry of this.queue.filter(item => item.state === 'parked' && item.sessionId === sessionId)) this.remove(entry)
    return taken
  }

  /**
   * Take back slots without activity for `staleMs`, drop expired places and hand free slots to waiting callers once a
   * memory shortage has cleared.
   * @returns How many slots were taken back.
   */
  sweep(): number {
    this.purge()
    let taken = 0
    for (const holder of [...this.holders]) {
      const idle = this.now() - holder.lastBeat
      if (idle <= this.options.staleMs) continue
      this.takeBack(holder, `it made no progress for ${duration(idle)}`)
      taken += 1
    }
    this.dispatch()
    return taken
  }

  /** The current shortage reason; logs once when a shortage starts. */
  private shortage(): string | undefined {
    const reason = this.options.shortage?.()
    if (reason !== undefined && this.short === undefined) {
      this.options.warn(`video inspection stopped starting new work: ${reason}; ${this.holders.size} inspections are running`)
    }
    this.short = reason
    return reason
  }

  private lowMemory(reason: string): HarnessError {
    return new HarnessError(`Video inspection did not start: ${reason}. No new frames are decoded until memory is freed; `
      + `${this.holders.size} of ${this.options.limit} inspections are running now. Call the tool again after the running `
      + 'inspections finish. Running fewer sub-agents with video work at the same time (3 to 4) avoids this.', 'VIDEO_INSPECT_LOW_MEMORY')
  }

  private grant(tool: string, sessionId: string | undefined): SlotLease {
    const now = this.now()
    const holder: Holder = { tool, sessionId, startedAt: now, lastBeat: now, released: false, controller: new AbortController() }
    this.holders.add(holder)
    return {
      signal: holder.controller.signal,
      beat: () => { holder.lastBeat = this.now() },
      release: () => {
        if (holder.released) return
        holder.released = true
        this.holders.delete(holder)
        this.samples.push(this.now() - holder.startedAt)
        if (this.samples.length > SAMPLES) this.samples.shift()
        this.dispatch()
      },
    }
  }

  private takeBack(holder: Holder, why: string): void {
    holder.released = true
    this.holders.delete(holder)
    this.options.warn(`video inspection slot of ${holder.tool}${holder.sessionId === undefined ? '' : ` (session ${holder.sessionId})`} `
      + `was taken back after ${duration(this.now() - holder.startedAt)}: ${why}`)
    holder.controller.abort(new Error(`Video inspection slot taken back: ${why}`))
    this.dispatch()
  }

  /** Give free slots to the earliest waiting callers. */
  private dispatch(): void {
    while (this.holders.size < this.options.limit) {
      const entry = this.queue.find(item => item.state === 'waiting')
      if (entry === undefined || this.shortage() !== undefined) return
      this.remove(entry)
      entry.settle?.(this.grant(entry.tool, entry.sessionId))
    }
  }

  private insert(entry: Entry): void {
    const index = this.queue.findIndex(item => item.arrivedAt > entry.arrivedAt)
    if (index < 0) this.queue.push(entry)
    else this.queue.splice(index, 0, entry)
  }

  private remove(entry: Entry): void {
    const index = this.queue.indexOf(entry)
    if (index >= 0) this.queue.splice(index, 1)
  }

  /** Keep a timed-out caller's place when it has a Session to come back as. */
  private park(entry: Entry): void {
    if (entry.sessionId === undefined || this.options.ticketMs === 0) {
      this.remove(entry)
      return
    }
    entry.state = 'parked'
    entry.parkedUntil = this.now() + this.options.ticketMs
    delete entry.settle
    delete entry.timer
  }

  /** The place a Session kept, removed from the queue; its caller is back and re-enters at that arrival time. */
  private takeTicket(sessionId: string | undefined): number | undefined {
    const entry = this.queue.find(item => item.state === 'parked' && item.sessionId === sessionId && sessionId !== undefined)
    if (entry === undefined) return undefined
    this.remove(entry)
    return entry.arrivedAt
  }

  private purge(): void {
    const now = this.now()
    for (const entry of this.queue.filter(item => item.state === 'parked' && item.parkedUntil <= now)) this.remove(entry)
  }

  /** Estimated hold time of one run: the median of recent runs, or an assumed value before there are three. */
  private typicalHoldMs(): number {
    if (this.samples.length < 3) return ASSUMED_HOLD_MS
    const sorted = [...this.samples].sort((left, right) => left - right)
    return sorted[Math.floor(sorted.length / 2)] ?? ASSUMED_HOLD_MS
  }

  private busy(entry: Entry | undefined, waited = this.options.waitMs > 0): HarnessError {
    const { limit, waitMs, ticketMs } = this.options
    let text = `Video inspection is busy: all ${limit} inspection slots are in use`
      + (waited ? ` and none was freed within ${waitMs / 1000} seconds` : '')
      + '. Call the tool again; the frames you are currently viewing remain in your context.'
    if (entry !== undefined) {
      const place = 1 + this.queue.filter(item => item.seq !== entry.seq && item.arrivedAt <= entry.arrivedAt).length
      const wait = duration(place * this.typicalHoldMs() / limit)
      const now = this.now()
      const running = [...this.holders].slice(0, 5).map(holder => `${holder.tool} for ${duration(now - holder.startedAt)}`).join(', ')
      text += ` Your place in the queue is ${place} of ${this.queue.length}; the estimated wait is about ${wait}, from recent run times.`
        + (entry.sessionId === undefined || ticketMs === 0 ? ''
          : ` The place is kept for ${ticketMs / 1000} seconds, so calling again continues this wait instead of starting over.`)
        + (running === '' ? '' : ` Running now: ${running}.`)
        + ' Do not replace the tool with raw FFmpeg frames: that skips OCR and lowers the quality of the evidence.'
    }
    if (this.short !== undefined) text += ` Free slots are held back because ${this.short}.`
    return new HarnessError(text, 'VIDEO_INSPECT_BUSY')
  }
}
