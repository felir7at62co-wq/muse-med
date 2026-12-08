/** The one-line load report: what it counts, that it reads and resets, and that it stops with its owner. */

import { monitorEventLoopDelay } from 'node:perf_hooks'
import { Context } from '@deepseek-ai/cordis'
import { isJsonValue } from '@deepseek-ai/dsh-util-values'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { mountLoadReport } from '../src/load-report.ts'

vi.mock(import('node:perf_hooks'), async (original) => {
  const hooks = await original()
  return { ...hooks, monitorEventLoopDelay: vi.fn(hooks.monitorEventLoopDelay) }
})

const contexts: Context[] = []

afterEach(async () => {
  vi.useRealTimers()
  vi.restoreAllMocks()
  await Promise.all(contexts.splice(0).map(ctx => ctx.fiber.dispose()))
})

function reportingContext(): { ctx: Context; lines: string[] } {
  const ctx = new Context()
  contexts.push(ctx)
  const lines: string[] = []
  ctx.logger.info = ((message: unknown) => { lines.push(String(message)) }) as typeof ctx.logger.info
  return { ctx, lines }
}

describe('the load report', () => {
  it('logs one line per interval with the controller counts and the JSON walks, and reads each count once', () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] })
    const { ctx, lines } = reportingContext()
    const counts = [{ evictions: 9, listCalls: 9 }, { evictions: 3, listCalls: 5 }, { evictions: 0, listCalls: 0 }]
    const take = vi.fn(() => counts.shift() ?? { evictions: 0, listCalls: 0 })
    mountLoadReport(ctx, 60_000, take)
    // The counts from before the report started are dropped, so the first line covers only its own minute.
    expect(take).toHaveBeenCalledTimes(1)
    isJsonValue({ a: [1, 2, { b: 3 }] })
    isJsonValue([1])

    vi.advanceTimersByTime(60_000)
    expect(lines).toHaveLength(1)
    expect(lines[0]).toMatch(/^session-controller load, last 60 s: event loop delay p99 \d+\.\d ms, max \d+\.\d ms; /u)
    expect(lines[0]).toContain('Agents disposed for idleness 3; session/list calls 5;')
    expect(lines[0]).toMatch(/JSON walks 2 taking \d+\.\d ms$/u)

    vi.advanceTimersByTime(60_000)
    expect(lines).toHaveLength(2)
    expect(lines[1]).toContain('Agents disposed for idleness 0; session/list calls 0; JSON walks 0 taking 0.0 ms')
  })

  it('logs nothing when the interval is 0, and stops when its owner is disposed', async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] })
    const off = reportingContext()
    mountLoadReport(off.ctx, 0, () => ({ evictions: 0, listCalls: 0 }))
    vi.advanceTimersByTime(600_000)
    expect(off.lines).toEqual([])

    const { ctx, lines } = reportingContext()
    mountLoadReport(ctx, 1_000, () => ({ evictions: 0, listCalls: 0 }))
    vi.advanceTimersByTime(1_000)
    expect(lines).toHaveLength(1)
    await ctx.fiber.dispose()
    vi.advanceTimersByTime(5_000)
    expect(lines).toHaveLength(1)
  })

  it('reports zero delay before the monitor provides a finite sample', async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] })
    const { monitorEventLoopDelay: createMonitor } = await vi.importActual<typeof import('node:perf_hooks')>('node:perf_hooks')
    const histogram = createMonitor({ resolution: 20 })
    vi.spyOn(histogram, 'percentile').mockReturnValue(Number.NaN)
    vi.mocked(monitorEventLoopDelay).mockReturnValueOnce(histogram)
    const { ctx, lines } = reportingContext()
    mountLoadReport(ctx, 1_000, () => ({ evictions: 0, listCalls: 0 }))
    vi.advanceTimersByTime(1_000)
    expect(lines[0]).toContain('event loop delay p99 0.0 ms')
  })
})
