/** Slot scheduling keeps order, tells waiting callers their place, keeps places after a timeout and takes back stalled slots. */
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { SlotScheduler, type SlotLease, type SlotSchedulerOptions } from '../src/slots.ts'

const never = new AbortController().signal

function scheduler(options: Partial<SlotSchedulerOptions> = {}) {
  const warnings: string[] = []
  const slots = new SlotScheduler({ limit: 1, waitMs: 1000, staleMs: 10_000, ticketMs: 5000,
    warn: (message) => { warnings.push(message) }, ...options })
  return { slots, warnings }
}

const ask = (slots: SlotScheduler, sessionId: string | undefined, signal = never, tool = 'video_inspect') =>
  slots.acquire({ tool, signal, ...sessionId === undefined ? {} : { sessionId } })

beforeEach(() => { vi.useFakeTimers() })
afterEach(() => { vi.useRealTimers() })

it('grants slots up to the limit and hands a freed slot to waiting callers in arrival order', async () => {
  const { slots } = scheduler({ limit: 2 })
  const first = await ask(slots, 'a'), second = await ask(slots, 'b')
  const order: string[] = []
  const third = ask(slots, 'c').then((lease) => { order.push('c'); return lease })
  await vi.advanceTimersByTimeAsync(10)
  const fourth = ask(slots, 'd').then((lease) => { order.push('d'); return lease })
  await vi.advanceTimersByTimeAsync(10)
  expect(order).toEqual([])
  first.release()
  const c = await third
  expect(order).toEqual(['c'])
  second.release()
  const d = await fourth
  expect(order).toEqual(['c', 'd'])
  c.release()
  d.release()
})

it('tells a timed-out caller its place, the wait estimate from recent runs and what is running', async () => {
  const { slots } = scheduler({ waitMs: 2000 })
  for (let run = 0; run < 3; run++) {
    const lease = await ask(slots, 'warm')
    await vi.advanceTimersByTimeAsync(60_000)
    lease.release()
  }
  const holder = await ask(slots, 'holder', never, 'video_ocr')
  await vi.advanceTimersByTimeAsync(20_000)
  const waiting = ask(slots, 'b')
  const failure = waiting.catch((error: unknown) => error)
  await vi.advanceTimersByTimeAsync(2000)
  const error = await failure as Error & { code?: string }
  expect(error.code).toBe('VIDEO_INSPECT_BUSY')
  expect(error.message).toContain('Video inspection is busy: all 1 inspection slots are in use and none was freed within 2 seconds. '
    + 'Call the tool again; the frames you are currently viewing remain in your context.')
  expect(error.message).toContain('Your place in the queue is 1 of 1; the estimated wait is about 60 seconds, from recent run times.')
  expect(error.message).toContain('The place is kept for 5 seconds, so calling again continues this wait instead of starting over.')
  expect(error.message).toContain('Running now: video_ocr for 22 seconds.')
  expect(error.message).toContain('Do not replace the tool with raw FFmpeg frames')
  holder.release()
})

it('fails at once without a queue place when waiting is switched off', async () => {
  const { slots } = scheduler({ waitMs: 0 })
  const holder = await ask(slots, 'a')
  const error = await ask(slots, 'b').catch((failure: unknown) => failure) as Error
  expect(error.message).toBe('Video inspection is busy: all 1 inspection slots are in use. '
    + 'Call the tool again; the frames you are currently viewing remain in your context.')
  holder.release()
})

it('takes a free slot without queueing, and fails at once while every slot is busy however long the wait is', async () => {
  const { slots } = scheduler({ waitMs: 3_600_000, ticketMs: 5000 })
  const holder = await slots.acquire({ tool: 'video_ocr', signal: never, queue: false, sessionId: 'a' })
  expect(holder.signal.aborted).toBe(false)
  const error = await slots.acquire({ tool: 'video_inspect', signal: never, queue: false, sessionId: 'a' })
    .catch((failure: unknown) => failure) as Error
  expect(error.message).toContain('Video inspection is busy: all 1 inspection slots are in use.')
  expect(error.message).not.toContain('none was freed within')
  // No place was kept, so a later queued caller neither waits behind this one nor sees it as waiting.
  holder.release()
  const next = await ask(slots, 'b')
  next.release()
  expect(slots.sweep()).toBe(0)
})

it('leaves a free slot to a caller already waiting rather than giving it to one that does not queue', async () => {
  let short = false
  const { slots } = scheduler({ limit: 1, waitMs: 1000, shortage: () => short ? 'the available memory is below the limit' : undefined })
  const holder = await ask(slots, 'a')
  const waiting = ask(slots, 'b')
  short = true
  holder.release()
  short = false
  const later = ask(slots, 'later')
  const refused = await slots.acquire({ tool: 'video_inspect', signal: never, queue: false, sessionId: 'c' })
    .catch((failure: unknown) => failure) as Error
  expect(refused.message).toContain('Video inspection is busy')
  slots.sweep()
  ;(await waiting).release()
  ;(await later).release()
})

it('uses the most recent completed slot times to estimate waits in minutes', async () => {
  const { slots } = scheduler()
  for (let count = 0; count < 41; count++) {
    const sample = await ask(slots, 'sample')
    await vi.advanceTimersByTimeAsync(count < 21 ? 1000 : 120_000)
    sample.release()
  }
  const holder = await ask(slots, 'holder')
  const waiting = ask(slots, 'waiting').catch((error: unknown) => error)
  await vi.advanceTimersByTimeAsync(1000)
  expect(String(await waiting)).toContain('the estimated wait is about 2 minutes')
  holder.release()
})

it('reclaims an idle slot that has no session in its diagnostic', async () => {
  const { slots, warnings } = scheduler()
  const holder = await ask(slots, undefined)
  await vi.advanceTimersByTimeAsync(100_000)
  expect(slots.sweep()).toBe(1)
  expect(holder.signal.aborted).toBe(true)
  expect(warnings[0]).toMatch(/^video inspection slot of video_inspect was taken back after 2 minutes/u)
})

it('gives a freed slot to a waiting caller rather than leaving it idle for a kept place whose caller is away', async () => {
  const { slots } = scheduler({ waitMs: 1000, ticketMs: 60_000 })
  const holder = await ask(slots, 'holder')
  const away = ask(slots, 'away').catch((error: unknown) => error)
  await vi.advanceTimersByTimeAsync(1000)
  expect(await away).toBeInstanceOf(Error)
  const late = ask(slots, 'late')
  await vi.advanceTimersByTimeAsync(500)
  holder.release()
  const lease = await late
  lease.release()
})

it('puts a returning caller before one that arrived after its first call', async () => {
  const { slots } = scheduler({ waitMs: 1000, ticketMs: 60_000 })
  const holder = await ask(slots, 'holder')
  const first = ask(slots, 'first').catch((error: unknown) => error)
  await vi.advanceTimersByTimeAsync(1000)
  await first
  await vi.advanceTimersByTimeAsync(100)
  const order: string[] = []
  const other = ask(slots, 'other').then((lease) => { order.push('other'); return lease })
  await vi.advanceTimersByTimeAsync(10)
  const again = ask(slots, 'first').then((lease) => { order.push('first'); return lease })
  await vi.advanceTimersByTimeAsync(10)
  holder.release()
  const firstLease = await again
  expect(order).toEqual(['first'])
  firstLease.release()
  const otherLease = await other
  otherLease.release()
  expect(order).toEqual(['first', 'other'])
})

it('drops a kept place after the ticket time, and keeps none without a Session or a ticket time', async () => {
  const { slots } = scheduler({ waitMs: 1000, ticketMs: 3000 })
  const holder = await ask(slots, 'holder')
  const first = ask(slots, 'first').catch((error: unknown) => error)
  await vi.advanceTimersByTimeAsync(1000)
  await first
  await vi.advanceTimersByTimeAsync(3000)
  const order: string[] = []
  const other = ask(slots, 'other').then((lease) => { order.push('other'); return lease })
  await vi.advanceTimersByTimeAsync(10)
  const again = ask(slots, 'first').then((lease) => { order.push('first'); return lease })
  await vi.advanceTimersByTimeAsync(10)
  holder.release()
  const otherLease = await other
  expect(order).toEqual(['other'])
  otherLease.release()
  ;(await again).release()
  expect(order).toEqual(['other', 'first'])

  for (const [sessionId, ticketMs] of [[undefined, 5000], ['x', 0]] as const) {
    const { slots: unkept } = scheduler({ waitMs: 1000, ticketMs })
    const held = await ask(unkept, 'holder')
    const timedOut = ask(unkept, sessionId).catch((error: unknown) => error)
    await vi.advanceTimersByTimeAsync(1000)
    expect((await timedOut as Error).message).not.toContain('The place is kept')
    held.release()
  }
})

it('stops waiting on cancellation and leaves the queue', async () => {
  const { slots } = scheduler({ waitMs: 60_000 })
  const holder = await ask(slots, 'holder')
  const controller = new AbortController()
  const waiting = ask(slots, 'b', controller.signal).catch((error: unknown) => error)
  controller.abort(new Error('Stop waiting'))
  expect((await waiting as Error).message).toBe('Stop waiting')
  const after = ask(slots, 'c')
  holder.release()
  ;(await after).release()
  const done = new AbortController()
  done.abort('plain reason')
  expect((await ask(slots, 'd', done.signal).catch((error: unknown) => error) as Error).message).toBe('plain reason')
})

it('takes back a slot that reports no activity, logs it, aborts its holder and serves the next caller', async () => {
  const { slots, warnings } = scheduler({ staleMs: 10_000, waitMs: 60_000 })
  const stalled = await ask(slots, 'a', never, 'video_ocr')
  const alive = ask(slots, 'b')
  await vi.advanceTimersByTimeAsync(9000)
  expect(slots.sweep()).toBe(0)
  await vi.advanceTimersByTimeAsync(2000)
  expect(slots.sweep()).toBe(1)
  expect(stalled.signal.aborted).toBe(true)
  expect((stalled.signal.reason as Error).message).toContain('Video inspection slot taken back: it made no progress for 11 seconds')
  expect(warnings).toEqual(['video inspection slot of video_ocr (session a) was taken back after 11 seconds: it made no progress for 11 seconds'])
  const lease = await alive
  stalled.release()
  expect(slots.sweep()).toBe(0)
  lease.release()
})

it('counts activity so a slow slot is kept, and the periodic sweep takes back a stalled one', async () => {
  const { slots, warnings } = scheduler({ staleMs: 8000 })
  slots.start()
  const busy = await ask(slots, 'a')
  for (let step = 0; step < 4; step++) {
    await vi.advanceTimersByTimeAsync(5000)
    busy.beat()
  }
  expect(busy.signal.aborted).toBe(false)
  await vi.advanceTimersByTimeAsync(20_000)
  expect(busy.signal.aborted).toBe(true)
  expect(warnings).toHaveLength(1)
  slots.dispose()
  slots.dispose()
})

it('takes back the slots of an ended Session and drops its kept place', async () => {
  const { slots, warnings } = scheduler({ limit: 2, waitMs: 1000, ticketMs: 60_000 })
  const mine = await ask(slots, 'ended')
  const other = await ask(slots, 'other')
  const parked = ask(slots, 'ended').catch((error: unknown) => error)
  await vi.advanceTimersByTimeAsync(1000)
  expect(await parked).toBeInstanceOf(Error)
  expect(slots.endSession('ended')).toBe(1)
  expect(mine.signal.aborted).toBe(true)
  expect(other.signal.aborted).toBe(false)
  expect(warnings).toHaveLength(1)
  expect(warnings[0]).toContain('its Session ended')
  expect(slots.endSession('ended')).toBe(0)
  mine.release()
  other.release()
})

it('frees a slot once however often it is released', async () => {
  const { slots } = scheduler({ limit: 1 })
  const lease: SlotLease = await ask(slots, 'a')
  const waiting = ask(slots, 'b')
  lease.release()
  lease.release()
  const next = await waiting
  const third = ask(slots, 'c').catch((error: unknown) => error)
  await vi.advanceTimersByTimeAsync(1000)
  expect(await third).toBeInstanceOf(Error)
  next.release()
})

it('reports distinct queue positions for calls arriving in the same clock tick', async () => {
  const { slots } = scheduler()
  const holder = await ask(slots, 'holder')
  const first = ask(slots, 'first').catch((error: unknown) => error)
  const second = ask(slots, 'second').catch((error: unknown) => error)
  await vi.advanceTimersByTimeAsync(1000)
  expect(String(await first)).toContain('Your place in the queue is 1 of 2')
  expect(String(await second)).toContain('Your place in the queue is 2 of 2')
  holder.release()
  slots.dispose()
})

it('refuses a call at once with the memory numbers while memory is short, and logs the start of the shortage once', async () => {
  let reason: string | undefined = 'Muse is using 7.5 GB of this computer\'s 8.0 GB memory (start limit 70%)'
  const { slots, warnings } = scheduler({ limit: 2, shortage: () => reason })
  const refused = await ask(slots, 'a').catch((error: unknown) => error)
  expect(refused).toMatchObject({ code: 'VIDEO_INSPECT_LOW_MEMORY' })
  expect(String(refused)).toContain('Video inspection did not start: Muse is using 7.5 GB of this computer\'s 8.0 GB memory (start limit 70%). '
    + 'No new frames are decoded until memory is freed; 0 of 2 inspections are running now.')
  expect(String(refused)).toContain('(3 to 4)')
  await expect(slots.acquire({ tool: 'video_ocr', signal: never, queue: false })).rejects.toMatchObject({ code: 'VIDEO_INSPECT_LOW_MEMORY' })
  expect(warnings).toEqual([expect.stringContaining('video inspection stopped starting new work: Muse is using 7.5 GB')])
  reason = undefined
  const lease = await ask(slots, 'a')
  lease.release()
})

it('holds waiting callers while memory is short and serves them once the periodic recovery finds it freed', async () => {
  let reason: string | undefined
  const { slots } = scheduler({ limit: 1, waitMs: 60_000, shortage: () => reason })
  slots.start()
  const first = await ask(slots, 'a')
  const waiting = ask(slots, 'b')
  reason = 'Muse\'s JavaScript memory is at 3.5 GB of the 4.0 GB it may use (start limit 80%)'
  first.release()
  let served = false
  void waiting.then(() => { served = true })
  await vi.advanceTimersByTimeAsync(5000)
  expect(served).toBe(false)
  reason = undefined
  await vi.advanceTimersByTimeAsync(15_000)
  expect(served).toBe(true)
  ;(await waiting).release()
  slots.dispose()
})

it('tells a caller why the queue expired when memory blocks a free slot', async () => {
  let memoryAvailable = true
  const { slots } = scheduler({ shortage: () => memoryAvailable ? undefined : 'the available memory is below the limit' })
  const held = await ask(slots, 'holder')
  const waiting = ask(slots, 'waiting').catch((error: unknown) => error)
  memoryAvailable = false
  held.release()
  await vi.advanceTimersByTimeAsync(1000)
  const message = String(await waiting)
  expect(message).toContain('Free slots are held back because the available memory is below the limit')
  expect(message).not.toContain('Running now:')
})
