/** One line a minute on how loaded the Host's main thread is, for the next time it stalls. */

import { monitorEventLoopDelay } from 'node:perf_hooks'
import type { Context } from '@deepseek-ai/cordis'
import { takeJsonWalkStats } from '@deepseek-ai/dsh-util-values'

/** What the controller counted since the previous report. */
export interface LoadCounts {
  /** Agents the idle sweeps disposed. */
  readonly evictions: number
  /** `session/list` calls answered. */
  readonly listCalls: number
}

/** Milliseconds of a histogram value in nanoseconds, or 0 before it has a sample. */
const milliseconds = (nanoseconds: number): number => Number.isFinite(nanoseconds) ? nanoseconds / 1e6 : 0

/**
 * Log, every `intervalMs`, the event loop delay (99th percentile and maximum), the Agents disposed for idleness, the
 * `session/list` calls and the lossless JSON walks with the time they took. The counters are plain integers, read and reset
 * once per report; the delay histogram samples every 20 ms.
 * @param ctx - controller context; its fiber owns the timer and the histogram.
 * @param intervalMs - milliseconds between reports; `0` reports nothing.
 * @param take - reads and resets the controller's counters.
 */
export function mountLoadReport(ctx: Context, intervalMs: number, take: () => LoadCounts): void {
  if (intervalMs === 0 || typeof monitorEventLoopDelay !== 'function') return
  ctx.effect(() => {
    const delay = monitorEventLoopDelay({ resolution: 20 })
    delay.enable()
    takeJsonWalkStats()
    take()
    const timer = setInterval(() => {
      const counts = take()
      const walks = takeJsonWalkStats()
      const p99 = milliseconds(delay.percentile(99))
      const max = milliseconds(delay.max)
      delay.reset()
      ctx.logger.info(`session-controller load, last ${Math.round(intervalMs / 1000)} s: event loop delay p99 ${p99.toFixed(1)} ms, `
        + `max ${max.toFixed(1)} ms; Agents disposed for idleness ${counts.evictions}; session/list calls ${counts.listCalls}; `
        + `JSON walks ${walks.calls} taking ${walks.milliseconds.toFixed(1)} ms`)
    }, intervalMs)
    timer.unref()
    return () => {
      clearInterval(timer)
      delay.disable()
    }
  }, 'session-controller: load report')
}
