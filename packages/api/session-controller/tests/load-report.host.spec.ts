/** The one-line load report: what it counts, that it reads and resets, and that it stops with its owner. */

import { Context } from '@deepseek-ai/cordis'
import { isJsonValue } from '@deepseek-ai/dsh-util-values'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { constants } from 'node:perf_hooks'
import { GcTally, mountLoadReport } from '../src/load-report.ts'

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
  it('leaves counters and timers alone on a worker without Node heap diagnostics', () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] })
    const { ctx, lines } = reportingContext()
    const take = vi.fn(() => ({ evictions: 0, listCalls: 0 }))
    const timers = vi.getTimerCount()
    const lookup = vi.spyOn(process, 'getBuiltinModule').mockReturnValueOnce(undefined)
    mountLoadReport(ctx, 1_000, take)
    expect(lookup).toHaveBeenCalledWith('node:v8')
    expect(vi.getTimerCount()).toBe(timers)
    vi.advanceTimersByTime(1_000)
    expect(take).not.toHaveBeenCalled()
    expect(lines).toEqual([])
  })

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
    expect(lines[0]).toMatch(
      /JSON walks 2 taking \d+\.\d ms; GC \d+ pauses, longest \d+\.\d ms, major \d+\.\d ms; heap \d+ of \d+ MB; event loop busy \d+\.\d%$/u,
    )

    vi.advanceTimersByTime(60_000)
    expect(lines).toHaveLength(2)
    expect(lines[1]).toContain('Agents disposed for idleness 0; session/list calls 0; JSON walks 0 taking 0.0 ms; GC ')
  })

  it('reports the event loop busy share as a percentage between 0 and 100', () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] })
    const { ctx, lines } = reportingContext()
    mountLoadReport(ctx, 1_000, () => ({ evictions: 0, listCalls: 0 }))
    vi.advanceTimersByTime(1_000)
    const busy = Number(/event loop busy (\d+\.\d)%$/u.exec(lines[0] ?? '')?.[1])
    expect(busy).toBeGreaterThanOrEqual(0)
    expect(busy).toBeLessThanOrEqual(100)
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
})

describe('the garbage collection tally', () => {
  const major = { kind: constants.NODE_PERFORMANCE_GC_MAJOR }
  const minor = { kind: constants.NODE_PERFORMANCE_GC_MINOR }

  it('counts collections, keeps the longest, and adds up only the major ones', () => {
    const tally = new GcTally()
    tally.add({ duration: 3, detail: minor })
    tally.add({ duration: 410.5, detail: major })
    tally.add({ duration: 20, detail: major })
    tally.add({ duration: 1.5, detail: { kind: constants.NODE_PERFORMANCE_GC_INCREMENTAL } })
    expect(tally.take()).toEqual({ pauses: 4, longestMs: 410.5, majorMs: 430.5 })
  })

  it('reads and resets in one step, and answers zeros before any collection', () => {
    const tally = new GcTally()
    expect(tally.take()).toEqual({ pauses: 0, longestMs: 0, majorMs: 0 })
    tally.add({ duration: 7, detail: major })
    tally.take()
    expect(tally.take()).toEqual({ pauses: 0, longestMs: 0, majorMs: 0 })
  })

  it('counts an entry without a kind as a collection that is not major', () => {
    const tally = new GcTally()
    tally.add({ duration: 5 })
    tally.add({ duration: 6, detail: { kind: 'unknown' } })
    expect(tally.take()).toEqual({ pauses: 2, longestMs: 6, majorMs: 0 })
  })
})
