/** The preprocessing pool runs each content key once at a time, waiting callers first, within its bound. */
import { expect, it, vi } from 'vitest'
import { PREP_WAITING_PRIORITY, PrepScheduler, type PrepRunOutcome } from '../src/prep-scheduler.ts'

/** A preparation whose every run waits for one `open()`, given before or after it starts, and records its abort signal. */
function job(key: string, priority: number, outcome: () => Promise<PrepRunOutcome> = async () => 'complete') {
  const runs: AbortSignal[] = [], waiting: (() => void)[] = []
  let permits = 0
  return {
    runs,
    open() {
      const next = waiting.shift()
      if (next === undefined) permits += 1
      else next()
    },
    task: { key, priority, label: `${key}.mp4`, run: async (signal: AbortSignal) => {
      runs.push(signal)
      if (permits > 0) permits -= 1
      else await new Promise<void>((resolve) => { waiting.push(resolve) })
      return await outcome()
    } },
  }
}

const settle = () => new Promise<void>((resolve) => { setImmediate(resolve) })

it('keeps one of two runs free for a waiting caller and starts queued keys in priority order', async () => {
  const scheduler = new PrepScheduler({ poolSize: 2, assumedSeconds: 60, warn: vi.fn() })
  const first = job('a', 1), later = job('b', 3), sooner = job('c', 2), waiting = job('w', PREP_WAITING_PRIORITY)
  expect(scheduler.request(first.task)).toMatchObject({ key: 'a', label: 'a.mp4', status: 'running', priority: 1 })
  expect(scheduler.request(later.task)).toMatchObject({ status: 'queued' })
  expect(scheduler.request(sooner.task)).toMatchObject({ status: 'queued' })
  expect([scheduler.ahead('c'), scheduler.ahead('b'), scheduler.ahead('a')]).toEqual([0, 1, 0])
  expect(scheduler.request(waiting.task)).toMatchObject({ status: 'running' })
  first.open()
  await settle()
  expect(scheduler.state('a')).toMatchObject({ status: 'ready' })
  expect(scheduler.state('c')).toMatchObject({ status: 'running' })
  expect(scheduler.state('b')).toMatchObject({ status: 'queued' })
  const last = job('d', 2)
  scheduler.request(last.task)
  expect(scheduler.ahead('b')).toBe(1)
  expect(scheduler.request({ ...later.task, priority: PREP_WAITING_PRIORITY })).toMatchObject({ status: 'queued', priority: 0 })
  expect(scheduler.ahead('b')).toBe(0)
  expect(scheduler.request({ ...later.task, priority: 5 })).toMatchObject({ status: 'queued', priority: 0 })
  waiting.open()
  await settle()
  expect(scheduler.state('b')).toMatchObject({ status: 'running' })
  expect(scheduler.state('d')).toMatchObject({ status: 'queued' })
  for (const run of [sooner, later, last]) run.open()
  await settle()
  await settle()
  expect([first, later, sooner, waiting, last].map(run => run.runs.length)).toEqual([1, 1, 1, 1, 1])
})

it('joins a running key, and runs a key again only when asked after it settled', async () => {
  const warn = vi.fn()
  let fail: unknown
  const scheduler = new PrepScheduler({ poolSize: 1, assumedSeconds: 60, warn })
  const episode = job('e', 4, async () => {
    if (fail !== undefined) throw fail
    return 'complete'
  })
  scheduler.request(episode.task)
  expect(scheduler.request({ ...episode.task, priority: PREP_WAITING_PRIORITY })).toMatchObject({ status: 'running', priority: 4 })
  episode.open()
  await settle()
  expect(episode.runs).toHaveLength(1)
  expect(scheduler.state('e')).toMatchObject({ status: 'ready' })
  fail = new Error('decoder stopped')
  expect(scheduler.request(episode.task)).toMatchObject({ status: 'running' })
  episode.open()
  await settle()
  expect(scheduler.state('e')).toMatchObject({ status: 'failed', error: 'decoder stopped' })
  expect(warn).toHaveBeenLastCalledWith('video preprocessing of e.mp4 failed: decoder stopped')
  fail = 'bridge closed'
  expect(scheduler.request(episode.task)).not.toHaveProperty('error')
  episode.open()
  await settle()
  expect(scheduler.state('e')).toMatchObject({ status: 'failed', error: 'bridge closed' })
  fail = undefined
  scheduler.request(episode.task)
  episode.open()
  await settle()
  expect(scheduler.state('e')).toMatchObject({ key: 'e', label: 'e.mp4', priority: 4, status: 'ready' })
  expect(typeof scheduler.state('e')?.startedAt).toBe('number')
  expect(episode.runs).toHaveLength(4)
})

it('marks a run that stopped early as paused, wakes its waiters, and runs it again only when asked', async () => {
  const warn = vi.fn()
  const scheduler = new PrepScheduler({ poolSize: 1, assumedSeconds: 60, warn })
  let outcome: PrepRunOutcome = 'paused'
  const episode = job('p', 1, async () => outcome)
  scheduler.request(episode.task)
  const waiter = scheduler.wait('p', new AbortController().signal)
  episode.open()
  await expect(waiter).resolves.toMatchObject({ status: 'paused' })
  expect(warn).not.toHaveBeenCalled()
  outcome = 'complete'
  expect(scheduler.request(episode.task)).toMatchObject({ status: 'running' })
  episode.open()
  await settle()
  expect(scheduler.state('p')).toMatchObject({ status: 'ready' })
  expect(episode.runs).toHaveLength(2)
})

it('estimates one run from the assumed value until three runs finished, then from their median', async () => {
  let now = 0
  const scheduler = new PrepScheduler({ poolSize: 1, assumedSeconds: 90, warn: vi.fn(), now: () => now })
  for (const [index, seconds] of [10, 40, 20].entries()) {
    expect(scheduler.typicalSeconds()).toBe(90)
    const run = job(`k${index}`, 1)
    scheduler.request(run.task)
    now += seconds * 1000
    run.open()
    await settle()
  }
  expect(scheduler.typicalSeconds()).toBe(20)
  for (let index = 3; index < 25; index += 1) {
    const run = job(`k${index}`, 1)
    scheduler.request(run.task)
    now += 1000
    run.open()
    await settle()
  }
  expect(scheduler.typicalSeconds()).toBe(1)
})

it('wakes a waiting caller when its key settles, and stops waiting when the caller leaves', async () => {
  const scheduler = new PrepScheduler({ poolSize: 1, assumedSeconds: 60, warn: vi.fn() })
  await expect(scheduler.wait('unknown', new AbortController().signal)).resolves.toBeUndefined()
  const run = job('k', 1)
  scheduler.request(run.task)
  const settled = scheduler.wait('k', new AbortController().signal)
  const leaving = new AbortController()
  const left = scheduler.wait('k', leaving.signal)
  leaving.abort(new Error('caller left'))
  await expect(left).rejects.toThrow('caller left')
  run.open()
  await expect(settled).resolves.toMatchObject({ status: 'ready' })
})

it('aborts and awaits running work on disposal, drops queued work and refuses new requests', async () => {
  const warn = vi.fn()
  const scheduler = new PrepScheduler({ poolSize: 1, assumedSeconds: 60, warn })
  let stopped = false
  scheduler.request({ key: 'running', priority: 1, label: 'running.mp4', run: signal => new Promise<PrepRunOutcome>((_resolve, reject) => {
    signal.addEventListener('abort', () => {
      setImmediate(() => {
        stopped = true
        reject(signal.reason instanceof Error ? signal.reason : new Error(String(signal.reason)))
      })
    }, { once: true })
  }) })
  const queued = job('queued', 2)
  scheduler.request(queued.task)
  const waiter = scheduler.wait('queued', new AbortController().signal)
  await settle()
  await scheduler.dispose()
  expect(stopped).toBe(true)
  expect(warn).not.toHaveBeenCalled()
  expect(scheduler.state('running')).toMatchObject({ status: 'failed', error: 'Video preprocessing disposed' })
  await expect(waiter).resolves.toMatchObject({ status: 'queued' })
  expect(queued.runs).toHaveLength(0)
  expect(() => scheduler.request(queued.task)).toThrow(expect.objectContaining({ code: 'VIDEO_PREP_UNAVAILABLE' }))
})
