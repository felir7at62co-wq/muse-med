/** One line a minute on how loaded the Host's main thread is, for the next time it stalls. */

import perfHooks from 'node:perf_hooks'
import type { Context } from '@deepseek-ai/cordis'
import { takeJsonWalkStats } from '@deepseek-ai/dsh-util-values'

/** What the controller counted since the previous report. */
export interface LoadCounts {
  /** Agents the idle sweeps disposed. */
  readonly evictions: number
  /** `session/list` calls answered. */
  readonly listCalls: number
}

/** What the garbage collector did since the previous report. */
export interface GcStats {
  /** Collections that ran. */
  readonly pauses: number
  /** The longest single collection, in milliseconds. */
  readonly longestMs: number
  /** Milliseconds all major (mark-compact) collections took together. */
  readonly majorMs: number
}

/** Counts garbage collections from the `gc` performance entries; {@link take} reads and resets the tally. */
export class GcTally {
  private pauses = 0
  private longest = 0
  private major = 0

  /**
   * Count one collection.
   * @param entry - a `gc` performance entry: its duration and, in `detail.kind`, the kind of collection.
   */
  add(entry: { readonly duration: number; readonly detail?: unknown }): void {
    this.pauses++
    this.longest = Math.max(this.longest, entry.duration)
    const kind: unknown = typeof entry.detail === 'object' && entry.detail !== null ? Reflect.get(entry.detail, 'kind') : undefined
    if (typeof kind === 'number' && (kind & perfHooks.constants.NODE_PERFORMANCE_GC_MAJOR) !== 0) this.major += entry.duration
  }

  /**
   * Read the tally and start a new one.
   * @returns what was counted since the previous read.
   */
  take(): GcStats {
    const stats = { pauses: this.pauses, longestMs: this.longest, majorMs: this.major }
    this.pauses = 0
    this.longest = 0
    this.major = 0
    return stats
  }
}

/** Milliseconds of a histogram value in nanoseconds, or 0 before it has a sample. */
const milliseconds = (nanoseconds: number): number => Number.isFinite(nanoseconds) ? nanoseconds / 1e6 : 0

/**
 * Log, every `intervalMs`, the event loop delay (99th percentile and maximum), the Agents disposed for idleness, the
 * `session/list` calls, the lossless JSON walks with the time they took, then the garbage collections (count, longest one,
 * milliseconds in major ones), the V8 heap in use with its limit, and the share of the interval the event loop was busy.
 * The heap figures show how close the process runs to its limit. The counters are plain integers, read
 * and reset once per report; the delay histogram samples every 20 ms.
 * @param ctx - controller context; its fiber owns the timer and the histogram.
 * @param intervalMs - milliseconds between reports; `0` reports nothing.
 * @param take - reads and resets the controller's counters.
 */
export function mountLoadReport(ctx: Context, intervalMs: number, take: () => LoadCounts): void {
  if (intervalMs === 0) return
  // The browser worker has a clock but no V8 heap or event loop diagnostics.
  // Resolve the Node-only module when starting a report so the worker image can load.
  const v8 = process.getBuiltinModule('node:v8') as typeof import('node:v8') | undefined
  if (v8 === undefined) return
  const { PerformanceObserver, monitorEventLoopDelay, performance } = perfHooks
  ctx.effect(() => {
    const delay = monitorEventLoopDelay({ resolution: 20 })
    delay.enable()
    takeJsonWalkStats()
    take()
    const gc = new GcTally()
    const collections = new PerformanceObserver((list) => { for (const entry of list.getEntries()) gc.add(entry) })
    collections.observe({ entryTypes: ['gc'] })
    let busyBefore = performance.eventLoopUtilization()
    const timer = setInterval(() => {
      const counts = take()
      const walks = takeJsonWalkStats()
      // Entries the observer has not delivered yet belong to this interval too.
      for (const entry of collections.takeRecords()) gc.add(entry)
      const collected = gc.take()
      const busyNow = performance.eventLoopUtilization()
      const busy = performance.eventLoopUtilization(busyNow, busyBefore).utilization
      busyBefore = busyNow
      const p99 = milliseconds(delay.percentile(99))
      const max = milliseconds(delay.max)
      delay.reset()
      const heap = v8.getHeapStatistics()
      const heapMb = (bytes: number): number => Math.round(bytes / 2 ** 20)
      ctx.logger.info(`session-controller load, last ${Math.round(intervalMs / 1000)} s: event loop delay p99 ${p99.toFixed(1)} ms, `
        + `max ${max.toFixed(1)} ms; Agents disposed for idleness ${counts.evictions}; session/list calls ${counts.listCalls}; `
        + `JSON walks ${walks.calls} taking ${walks.milliseconds.toFixed(1)} ms; GC ${collected.pauses} pauses, longest `
        + `${collected.longestMs.toFixed(1)} ms, major ${collected.majorMs.toFixed(1)} ms; `
        + `heap ${heapMb(heap.used_heap_size)} of ${heapMb(heap.heap_size_limit)} MB; `
        + `event loop busy ${(100 * (Number.isFinite(busy) ? busy : 0)).toFixed(1)}%`)
    }, intervalMs)
    timer.unref()
    return () => {
      clearInterval(timer)
      delay.disable()
      collections.disconnect()
    }
  }, 'session-controller: load report')
}
