// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { REFUSED_TEXT, type DataReading } from '../src/data-protocol.ts'
import { createDataFeed, FAST_MS, HIDDEN_MS, pageDataFeed, readThroughRoute, STILL_MS, type DataFeedHost } from '../src/client/data-feed.ts'

/** A clock and a service under the test's hand. */
function world() {
  let now = 0
  let hidden = false
  let serial = 0
  const timers = new Map<number, { at: number; run: () => void }>()
  const visibility = new Set<() => void>()
  const reads: string[] = []
  const answers: DataReading[] = []
  const host: DataFeedHost = {
    read: async (watch) => {
      reads.push(`${watch.source}@${now}`)
      return answers.length > 1 ? answers.shift()! : answers[0] ?? { at: now, data: { n: 1 } }
    },
    hidden: () => hidden,
    onVisibility: (listener) => { visibility.add(listener); return () => { visibility.delete(listener) } },
    now: () => now,
    later: (run, ms) => { const id = ++serial; timers.set(id, { at: now + ms, run }); return id },
    cancel: (timer) => { timers.delete(timer as number) },
  }
  return {
    host, reads, answers, timers, visibility,
    hide(value: boolean) { hidden = value; for (const listener of [...visibility]) listener() },
    async go(ms: number) {
      const end = now + ms
      for (;;) {
        const next = [...timers].filter(([, timer]) => timer.at <= end).sort(([, a], [, b]) => a.at - b.at)[0]
        if (next === undefined) break
        timers.delete(next[0])
        now = Math.max(now, next[1].at)
        next[1].run()
        await Promise.resolve(); await Promise.resolve(); await Promise.resolve()
      }
      now = end
    },
  }
}
const board = { source: 'board', params: {}, sessionId: 's', callId: 'call-1' }

describe('the feed', () => {
  it('asks again soon after a change, later when nothing changed, and rarely when nobody looks', async () => {
    const { host, reads, answers, go, hide } = world()
    answers.push({ at: 0, data: { n: 1 } }, { at: 1, data: { n: 2 } }, { at: 2, data: { n: 2 } })
    const feed = createDataFeed(host)
    const seen: DataReading[] = []
    const hold = feed.watch(board, reading => seen.push(reading))
    hold.seen(true)
    await go(0)
    expect(reads).toHaveLength(1)
    await go(FAST_MS)
    expect(reads).toHaveLength(2)
    await go(FAST_MS)
    expect(reads).toHaveLength(3)
    expect(seen).toEqual([{ at: 0, data: { n: 1 } }, { at: 1, data: { n: 2 } }])
    await go(STILL_MS - 1)
    expect(reads).toHaveLength(3)
    await go(1)
    expect(reads).toHaveLength(4)
    hold.seen(false)
    hold.seen(false)
    hide(true)
    await go(HIDDEN_MS)
    expect(reads).toHaveLength(5)
    hide(false)
    hold.seen(true)
    await go(STILL_MS)
    expect(reads).toHaveLength(6)
    feed.dispose()
  })

  it('reads once for every card that asks for the same thing, and tells a late one at once', async () => {
    const { host, reads, go, timers } = world()
    const feed = createDataFeed(host)
    const first = vi.fn(), second = vi.fn(), other = vi.fn()
    const holds = [feed.watch(board, first), feed.watch({ ...board, params: { q: 'x' } }, other)]
    for (const hold of holds) hold.seen(true)
    await go(0)
    expect(reads).toHaveLength(2)
    holds.push(feed.watch(board, second))
    expect(second).toHaveBeenCalledOnce()
    expect(first).toHaveBeenCalledOnce()
    holds[0]!.release()
    expect(timers.size).toBe(2)
    holds[2]!.release()
    holds[1]!.release()
    expect(timers.size).toBe(0)
    await go(HIDDEN_MS)
    expect(reads).toHaveLength(2)
  })

  it('tells a failure once and the recovery after it', async () => {
    const { host, answers, go } = world()
    answers.push({ at: 1, failure: '暂时读不到' }, { at: 2, failure: '暂时读不到' }, { at: 3, data: { n: 1 } })
    const feed = createDataFeed(host)
    const seen: DataReading[] = []
    feed.watch(board, reading => seen.push(reading)).seen(true)
    await go(STILL_MS * 3)
    expect(seen).toEqual([{ at: 1, failure: '暂时读不到' }, { at: 3, data: { n: 1 } }])
  })

  it('stops with its owner', async () => {
    const { host, reads, go, visibility } = world()
    const feed = createDataFeed(host)
    feed.watch(board, () => undefined).seen(true)
    feed.dispose()
    expect(visibility.size).toBe(0)
    await go(HIDDEN_MS)
    expect(reads).toEqual([])
  })
})

describe('the route', () => {
  afterEach(() => { vi.restoreAllMocks(); vi.useRealTimers() })

  it('asks as the page, with the reader\'s zone', async () => {
    const fetchImpl = vi.fn(async () => Response.json({ reading: { at: 5, data: { n: 1 } } })) as unknown as typeof fetch
    expect(await readThroughRoute({ ...board, params: { q: 'x' } }, fetchImpl)).toEqual({ at: 5, data: { n: 1 } })
    const [url, init] = vi.mocked(fetchImpl).mock.calls[0]!
    expect(String(url)).toBe(new URL('api/dsh-visualize/data', document.baseURI).href)
    expect(init).toMatchObject({ method: 'POST', credentials: 'same-origin' })
    expect(JSON.parse(String(init!.body))).toEqual({ source: 'board', params: { q: 'x' }, sessionId: 's', callId: 'call-1', timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone })
  })

  it('takes a forbidden read for a refusal', async () => {
    const forbidden = async () => Response.json({ code: 'no-card' }, { status: 403 })
    expect(await readThroughRoute(board, forbidden as unknown as typeof fetch)).toEqual({ at: expect.any(Number), failure: REFUSED_TEXT, refused: true })
  })

  it('reads an unknown source, a malformed answer and an unreachable host as a failure', async () => {
    for (const answer of [
      async () => new Response('', { status: 404 }), async () => Response.json({}), async () => new Response('x'),
      async () => { throw new TypeError('offline') },
    ]) {
      expect(await readThroughRoute(board, answer as unknown as typeof fetch)).toMatchObject({ failure: '暂时读不到' })
    }
  })

  it('runs on the page\'s own clock and visibility', async () => {
    vi.useFakeTimers()
    const fetchImpl = vi.spyOn(globalThis, 'fetch').mockImplementation(async () => Response.json({ reading: { at: 1, data: { n: 1 } } }))
    const feed = pageDataFeed()
    const seen = vi.fn()
    const hold = feed.watch(board, seen)
    hold.seen(true)
    await vi.advanceTimersByTimeAsync(0)
    expect(fetchImpl).toHaveBeenCalledOnce()
    expect(seen).toHaveBeenCalledWith({ at: 1, data: { n: 1 } })
    document.dispatchEvent(new Event('visibilitychange'))
    hold.release()
    feed.dispose()
  })
})
