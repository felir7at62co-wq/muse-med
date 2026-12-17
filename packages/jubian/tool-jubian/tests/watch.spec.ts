/** Read-only operation completion and cancellation through the real provider parser. */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { JubianClient } from '@deepseek-ai/dsh-jubian'
import type { JubianRequest, JubianResponse } from '@deepseek-ai/dsh-jubian'
import { observe, observeWatchTask, watchJob, resolveLeaseWait, resolveWatchConfig, watchArgs, withLeaseWait } from '../src/watch.ts'
import type { WatchArgs } from '../src/watch.ts'

const args = { task_id: 42, stage: 'upscale' as const }
const config = { watchPollIntervalMs: 10, watchTimeoutMs: 100 }
const task = (status = 'succeeded', taskType = 20) => ({ id: 42, taskType, taskStatus: status })
const child = (id = 51, status = 'succeeded', stage = 20) => ({
  id, aigcVideoTaskId: 42, taskStatus: status,
  resultList: [{ firstResultId: id + 100, taskType: stage, resultStatus: status,
    lastTaskType: stage, lastResultStatus: status, hdCount: 1,
    tosVideoUrl: 'https://cdn.example/source.mp4', lastTosVideoUrl: `https://cdn.example/${id}.mp4` }],
})
function provider(read: (path: string) => unknown) {
  const calls: { path: string; method: string }[] = []
  const client = new JubianClient({ credential: async () => 'test-token', fetch: async (url, init) => {
    const path = (typeof url === 'string' ? url : url instanceof URL ? url.href : url.url).replace('https://web.jubianai.net/prod-api', '')
    calls.push({ path, method: init!.method! })
    return new Response(JSON.stringify({ code: 200, data: read(path) }))
  } })
  return { client, calls }
}
const href = (url: RequestInfo | URL) => typeof url === 'string' ? url : url instanceof URL ? url.href : url.url
const hooks: ReturnType<typeof watchJob>[] = []
afterEach(async () => {
  for (const hook of hooks.splice(0)) { hook.cancel(); await hook.done }
  vi.useRealTimers()
})
function start(client: JubianClient, input = args) {
  const hook = watchJob(client, input, config)
  hooks.push(hook)
  return hook
}

describe('jubian watcher', () => {
  it.each([false, true])('reads existing task completion without starting a poller: %s', async (ready) => {
    const { client, calls } = provider(path => path.includes('/sub/list')
      ? { total: 1, rows: [child()] } : task(ready ? 'succeeded' : 'processing'))
    const result = await observe(client, args, new AbortController().signal)
    if (ready) expect(result).toMatchObject({ status: 'completed' })
    else expect(result).toBeUndefined()
    expect(calls).toEqual([
      { path: '/admin/aigc/video/task/42', method: 'GET' },
      ...ready ? [{ path: '/admin/aigc/video/task/sub/list?pageNum=1&pageSize=1000', method: 'POST' }] : [],
    ])
  })

  it('hands each verified operation row to local bookkeeping and keeps watching when the bookkeeping fails', async () => {
    const { client } = provider(path => path.includes('/sub/list')
      ? { total: 1, rows: [child()] } : { ...task(), realCost: '0.20' })
    const seen: (string | null)[] = []
    expect(await observe(client, args, new AbortController().signal, async (row) => { seen.push(row.real_cost) }))
      .toMatchObject({ status: 'completed' })
    expect(seen).toEqual(['0.20'])
    expect(await observe(client, args, new AbortController().signal, async () => { throw new Error('ledger busy') }))
      .toMatchObject({ status: 'completed' })
    const other = provider(() => ({ ...task(), id: 43 }))
    const unrelated = vi.fn(async () => {})
    expect(await observe(other.client, args, new AbortController().signal, unrelated)).toBeUndefined()
    expect(unrelated).not.toHaveBeenCalled()
  })

  it('accepts a parsed watch identity and refuses a nonobject child page', async () => {
    expect(watchArgs(args)).toBe(args)
    vi.useFakeTimers()
    const { client } = provider(path => path.includes('/sub/list') ? null : task())
    const hook = start(client)
    await vi.advanceTimersByTimeAsync(100)
    expect((await hook.done).status).toBe('failed')
  })
  it.each([{ task_id: 0, stage: 'generate' }, { task_id: 1.5, stage: 'generate' },
    { task_id: 1, stage: 'other' }, { task_id: 1, stage: null }])
  ('rejects invalid model-authored watch JSON %j', (input) => {
    const decoded = JSON.parse(JSON.stringify(input)) as WatchArgs
    expect(() => watchArgs(decoded)).toThrow('jubian_watch')
  })

  it('does not accept a child-list alias that lacks the inspected raw rows', async () => {
    vi.useFakeTimers()
    const { client } = provider(path => path.includes('/sub/list') ? { total: 1, list: [child()] } : task())
    const hook = start(client)
    await vi.advanceTimersByTimeAsync(100)
    expect((await hook.done).status).toBe('failed')
  })
  it('reports a credential failure without continuing polling', async () => {
    const client = new JubianClient({ credential: async () => { throw new Error('private reason') } })
    await expect(start(client).done).resolves.toEqual({ status: 'failed', detail: 'AUTHENTICATION_REQUIRED' })
  })

  it('contains an unexpected client failure and releases its deadline', async () => {
    vi.useFakeTimers()
    class FailingClient extends JubianClient {
      override async request(_request: JubianRequest): Promise<JubianResponse> { throw new Error('private reason') }
    }
    await expect(start(new FailingClient({ credential: async () => 'token' })).done)
      .resolves.toEqual({ status: 'failed', detail: 'watch read failed' })
    expect(vi.getTimerCount()).toBe(0)
  })
  it('resolves bounded defaults and rejects invalid settings', () => {
    expect(resolveWatchConfig({})).toEqual({ watchPollIntervalMs: 15000, watchTimeoutMs: 1800000 })
    for (const value of [0, -1, 1.5, Infinity, 60001]) {
      expect(() => resolveWatchConfig({ watchPollIntervalMs: value })).toThrow('watchPollIntervalMs')
    }
    expect(() => resolveWatchConfig({ watchTimeoutMs: 86400001 })).toThrow('watchTimeoutMs')
  })

  it('resolves the bounded lease wait and rejects unusable settings', () => {
    expect(resolveLeaseWait({})).toEqual({ leaseWaitMs: 60000, leasePollMs: 2000 })
    expect(resolveLeaseWait({ leaseWaitMs: 0 })).toEqual({ leaseWaitMs: 0, leasePollMs: 2000 })
    for (const value of [-1, 1.5, Infinity, 600001]) {
      expect(() => resolveLeaseWait({ leaseWaitMs: value })).toThrow('leaseWaitMs')
    }
    for (const value of [0, 99, 60001]) {
      expect(() => resolveLeaseWait({ leasePollMs: value })).toThrow('leasePollMs')
    }
  })

  it('retries only a busy workspace, within the bound, and reports how long it waited', async () => {
    vi.useFakeTimers()
    let attempts = 0
    const busy = () => new Error('workspace Session already has an active continuation')
    const attempt = async (): Promise<string> => {
      attempts += 1
      if (attempts < 3) throw busy()
      return 'submitted'
    }
    const pending = withLeaseWait(attempt, { leaseWaitMs: 60000, leasePollMs: 2000 },
      new AbortController().signal, error => (error as Error).message.includes('active continuation'))
    await vi.advanceTimersByTimeAsync(4000)
    await expect(pending).resolves.toEqual({ value: 'submitted', waitedMs: 4000 })
    expect(attempts).toBe(3)

    // Time spent inside an attempt is dispatch time, not time spent waiting on the workspace.
    const immediate = withLeaseWait(async () => {
      await new Promise(resolve => setTimeout(resolve, 1500))
      return 'submitted'
    }, { leaseWaitMs: 60000, leasePollMs: 2000 }, new AbortController().signal, () => false)
    await vi.advanceTimersByTimeAsync(1500)
    await expect(immediate).resolves.toEqual({ value: 'submitted', waitedMs: 0 })

    // Anything that is not a busy workspace fails on the first attempt without waiting.
    let other = 0
    await expect(withLeaseWait(async () => { other += 1; throw new Error('unrelated') },
      { leaseWaitMs: 60000, leasePollMs: 2000 }, new AbortController().signal, () => false))
      .rejects.toThrow('unrelated')
    expect(other).toBe(1)

    // The bound is real: a workspace that never frees stops the wait at the configured limit.
    let held = 0
    const exhausted = withLeaseWait(async () => { held += 1; throw busy() },
      { leaseWaitMs: 5000, leasePollMs: 2000 }, new AbortController().signal,
      error => (error as Error).message.includes('active continuation'))
    const failure = exhausted.catch((error: unknown) => error)
    await vi.advanceTimersByTimeAsync(5000)
    await expect(failure).resolves.toBeInstanceOf(Error)
    expect(held).toBe(3)
    vi.useRealTimers()
  })

  it('stops waiting as soon as the caller cancels', async () => {
    vi.useFakeTimers()
    const controller = new AbortController()
    const waiting = withLeaseWait(async () => { throw new Error('workspace Session already has an active continuation') },
      { leaseWaitMs: 60000, leasePollMs: 2000 }, controller.signal,
      error => (error as Error).message.includes('active continuation'))
    const failure = waiting.catch((error: unknown) => error)
    await vi.advanceTimersByTimeAsync(2000)
    controller.abort(new Error('caller cancelled'))
    await expect(failure).resolves.toBeInstanceOf(Error)
    vi.useRealTimers()
  })

  it('waits for the operation and every matching-stage child, then returns review guidance', async () => {
    vi.useFakeTimers()
    let ready = false
    const { client, calls } = provider(path => path.includes('/sub/list')
      ? { total: 2, rows: [child(), child(52, ready ? 'succeeded' : 'processing')] }
      : task(ready ? 'succeeded' : 'processing'))
    const hook = start(client)
    let settled = false
    void hook.done.then(() => { settled = true })
    await vi.advanceTimersByTimeAsync(10)
    expect(settled).toBe(false)
    ready = true
    await vi.advanceTimersByTimeAsync(10)
    const result = await hook.done
    expect(result.status).toBe('completed')
    const parsed: unknown = JSON.parse(result.result!)
    const reviewGuidance: unknown = expect.stringContaining('Review')
    expect(parsed).toMatchObject({ task_id: 42, stage: 'upscale', status: 'succeeded',
      outputs: [{ subtask_id: 51 }, { subtask_id: 52 }], next: reviewGuidance })
    expect(calls.every(call => call.method === 'GET' || (call.method === 'POST' && call.path.includes('/sub/list')))).toBe(true)
    expect(vi.getTimerCount()).toBe(0)
  })

  it.each([
    ['old source task success', () => task('succeeded', 1), () => child()],
    ['missing task identity', () => ({ taskType: 20, taskStatus: 'succeeded' }), () => child()],
    ['missing task stage', () => ({ id: 42, taskStatus: 'succeeded' }), () => child()],
    ['missing child ownership', () => task(), () => ({ ...child(), aigcVideoTaskId: undefined })],
    ['foreign child ownership', () => task(), () => ({ ...child(), aigcVideoTaskId: 40 })],
    ['old hd flag and URL', () => task(), () => child(51, 'succeeded', 1)],
    ['old stage success with pending current output', () => task(), () => child(51, 'processing')],
    ['missing child identity', () => task(), () => ({ ...child(), id: undefined })],
  ])('does not accept %s', async (_label, parent, row) => {
    vi.useFakeTimers()
    const { client } = provider(path => path.includes('/sub/list') ? { total: 1, rows: [row()] } : parent())
    const hook = start(client)
    await vi.advanceTimersByTimeAsync(100)
    expect(await hook.done).toMatchObject({ status: 'failed', detail: 'timeout: operation completion unverified' })
    expect(vi.getTimerCount()).toBe(0)
  })

  it('reads the complete paginated child list before success', async () => {
    const { client, calls } = provider(path => path.includes('/sub/list')
      ? { total: 2, rows: [child(path.includes('pageNum=2') ? 52 : 51)] } : task())
    const result = await start(client).done
    expect(result.status).toBe('completed')
    expect(calls.filter(call => call.method === 'POST').map(call => call.path)).toEqual([
      '/admin/aigc/video/task/sub/list?pageNum=1&pageSize=1000',
      '/admin/aigc/video/task/sub/list?pageNum=2&pageSize=1000',
    ])
  })

  it.each([
    ['changed total', (page: number) => ({ total: page === 1 ? 2 : 3, rows: [child(page === 1 ? 51 : 52)] })],
    ['repeated child', () => ({ total: 2, rows: [child()] })],
    ['empty incomplete page', () => ({ total: 2, rows: [] })],
    ['too many rows', () => ({ total: 1, rows: [child(), child(52)] })],
    ['missing child status', () => ({ total: 1, rows: [{ ...child(), taskStatus: null }] })],
    ['missing parent status', () => ({ total: 1, rows: [child()] })],
    ['missing current URL', () => ({ total: 1, rows: [{ ...child(), resultList: [] }] })],
    ['nontext current status', () => ({ total: 1, rows: [{ ...child(), resultList: [{
      ...child().resultList[0], lastResultStatus: 2 }] }] })],
    ['failed prior version', () => ({ total: 1, rows: [{ ...child(), resultList: [{
      taskType: 20, resultStatus: 'processing', tosVideoUrl: 'https://cdn.example/source.mp4' }] }] })],
    ['missing prior status', () => ({ total: 1, rows: [{ ...child(), resultList: [{
      taskType: 20, tosVideoUrl: 'https://cdn.example/source.mp4' }] }] })],
    ['material without version evidence', () => ({ total: 1, rows: [{ ...child(), resultList: null,
      videoMaterials: [{ videoUrl: 'https://cdn.example/source.mp4' }] }] })],
  ] as const)('keeps %s unverified until the deadline', async (label, page) => {
    vi.useFakeTimers()
    const { client } = provider(path => path.includes('/sub/list')
      ? page(Number(new URL(`https://example.test${path}`).searchParams.get('pageNum')))
      : label === 'missing parent status' ? { ...task(), taskStatus: null } : task())
    const hook = start(client)
    await vi.advanceTimersByTimeAsync(100)
    expect(await hook.done).toMatchObject({ status: 'failed', detail: 'timeout: operation completion unverified' })
    expect(vi.getTimerCount()).toBe(0)
  })

  it('accepts the requested completed version when no latest-stage fields are recorded', async () => {
    const { client } = provider(path => path.includes('/sub/list') ? { total: 1, rows: [{ ...child(),
      resultList: [{ taskType: 20, resultStatus: 'succeeded', originalVideoUrl: 'https://cdn.example/source.mp4' }] }] }
      : task())
    expect(await start(client).done).toMatchObject({ status: 'completed' })
  })

  it.each([undefined, 2])('does not accept incomplete or unverified total %s', async (total) => {
    vi.useFakeTimers()
    const { client } = provider(path => path.includes('/sub/list') ? { total, rows: [child()] } : task())
    const hook = start(client)
    await vi.advanceTimersByTimeAsync(100)
    expect((await hook.done).status).toBe('failed')
  })

  it.each(['failed', 'no_all_failed', 'cancelled', 'expired'])('reports known provider failure %s without retries', async (status) => {
    const { client, calls } = provider(path => path.includes('/sub/list') ? { total: 0 } : task(status))
    expect(await start(client).done).toMatchObject({ status: 'failed', detail: `provider operation ${status} (provider_failure)` })
    expect(calls.map(call => call.path.split('?')[0])).toEqual(['/admin/aigc/video/task/42', '/admin/aigc/video/task/sub/list'])
  })

  it('classifies a failed operation from its failed child without copying the provider message', async () => {
    const refused = { ...child(52, 'failed'), resultList: [{ resultStatus: 'failed', resultMsg: 'Your request was rejected by the safety system.' }] }
    const { client } = provider(path => path.includes('/sub/list') ? { total: 2, rows: [child(51), refused] } : task('failed'))
    const result = await observeWatchTask(client, args, new AbortController().signal)
    expect(result).toEqual({ status: 'failed', detail: 'provider operation failed (content_refused)', reason: 'content_refused' })
    expect(JSON.stringify(result)).not.toContain('safety system')
  })

  it('uses a failed child of the observed operation when another task appears on the same page', async () => {
    const unrelated = { ...child(51, 'failed'), aigcVideoTaskId: 41,
      resultList: [{ resultStatus: 'failed', resultMsg: 'Insufficient credits' }] }
    const own = { ...child(52, 'failed'), aigcVideoTaskId: '42',
      resultList: [{ resultStatus: 'failed', resultMsg: 'Your request was rejected by the safety system.' }] }
    const { client } = provider(path => path.includes('/sub/list') ? { total: 2, rows: [unrelated, own] } : task('failed'))
    expect(await observeWatchTask(client, args, new AbortController().signal)).toMatchObject({ reason: 'content_refused' })
  })

  it('counts a failed operation whose listed children name no failure as unclassified', async () => {
    const { client } = provider(path => path.includes('/sub/list') ? { total: 3, rows: [null, { id: 53, taskStatus: 3 }, child(54)] }
      : task('failed'))
    expect(await observeWatchTask(client, args, new AbortController().signal))
      .toEqual({ status: 'failed', detail: 'provider operation failed (provider_failure)', reason: 'provider_failure' })
  })

  it('still reports a failed operation when its child page cannot be read', async () => {
    const client = new JubianClient({ credential: async () => 'test-token', fetch: async url => href(url).includes('/sub/list')
      ? new Response('unavailable', { status: 502 }) : new Response(JSON.stringify({ code: 200, data: task('failed') })) })
    expect(await observeWatchTask(client, args, new AbortController().signal))
      .toEqual({ status: 'failed', detail: 'provider operation failed (provider_failure)', reason: 'provider_failure' })
  })

  it('stops reading the failure class when the observation is cancelled', async () => {
    const controller = new AbortController()
    const client = new JubianClient({ credential: async () => 'test-token', fetch: async (url) => {
      if (!href(url).includes('/sub/list')) return new Response(JSON.stringify({ code: 200, data: task('failed') }))
      controller.abort(new Error('cancelled'))
      throw new Error('aborted')
    } })
    await expect(observeWatchTask(client, args, controller.signal)).rejects.toBeDefined()
  })

  it('cannot borrow an old version success for a newest URL with missing current status', async () => {
    vi.useFakeTimers()
    const row = child()
    delete (row.resultList[0] as Partial<typeof row.resultList[0]>).lastResultStatus
    const { client } = provider(path => path.includes('/sub/list') ? { total: 1, rows: [row] } : task())
    const hook = start(client)
    await vi.advanceTimersByTimeAsync(100)
    expect((await hook.done).status).toBe('failed')
  })

  it('reports an owned failed child', async () => {
    const { client } = provider(path => path.includes('/sub/list')
      ? { total: 1, rows: [child(51, 'failed')] } : task())
    expect(await start(client).done).toMatchObject({ status: 'failed', detail: 'provider child 51 failed (provider_failure)' })
  })

  it('cancels the polling timer idempotently without another provider request', async () => {
    vi.useFakeTimers()
    const { client, calls } = provider(() => task('processing'))
    const hook = start(client)
    await vi.advanceTimersByTimeAsync(0)
    hook.cancel(); hook.cancel()
    expect((await hook.done).status).toBe('killed')
    await vi.advanceTimersByTimeAsync(1000)
    expect(calls).toHaveLength(1)
    expect(vi.getTimerCount()).toBe(0)
  })

  it.each(['cancel', 'timeout'])('aborts an in-flight request on %s and settles after cleanup', async (mode) => {
    vi.useFakeTimers()
    let aborted = false
    const client = new JubianClient({ credential: async () => 'test-token', fetch: async (_url, init) =>
      await new Promise<Response>((_resolve, reject) => {
        init!.signal!.addEventListener('abort', () => { aborted = true; reject(new Error('aborted')) }, { once: true })
      }) })
    const hook = start(client)
    await vi.advanceTimersByTimeAsync(0)
    if (mode === 'cancel') hook.cancel()
    else await vi.advanceTimersByTimeAsync(100)
    expect((await hook.done).status).toBe(mode === 'cancel' ? 'killed' : 'failed')
    expect(aborted).toBe(true)
    expect(vi.getTimerCount()).toBe(0)
  })

  it('accepts a succeeded generation operation with its owned base output without downstream markers', async () => {
    const { client } = provider(path => path.includes('/sub/list') ? { total: 1, rows: [{
      id: 51, aigcVideoTaskId: 42, taskStatus: 'succeeded',
      resultList: [{ tosVideoUrl: 'https://cdn.example/source.mp4' }],
    }] } : task('succeeded', 1))
    const hook = watchJob(client, { task_id: 42, stage: 'generate' }, config)
    hooks.push(hook)
    expect((await hook.done).status).toBe('completed')
  })

  it('rejects an unknown latest stage even with a succeeded generation version', async () => {
    vi.useFakeTimers()
    const { client } = provider(path => path.includes('/sub/list') ? { total: 1, rows: [{
      id: 51, aigcVideoTaskId: 42, taskStatus: 'succeeded', resultList: [{ taskType: 1,
        resultStatus: 'succeeded', lastTaskType: 2, tosVideoUrl: 'https://cdn.example/source.mp4',
        lastTosVideoUrl: 'https://cdn.example/other.mp4' }],
    }] } : task('succeeded', 1))
    const hook = watchJob(client, { task_id: 42, stage: 'generate' }, config)
    hooks.push(hook)
    await vi.advanceTimersByTimeAsync(100)
    expect((await hook.done).status).toBe('failed')
  })

  it.each(['generate', 'erase_subtitle'] as const)('accepts exact %s operation output, not visual QA', async (stage) => {
    const type = stage === 'generate' ? 1 : 10
    const { client } = provider(path => path.includes('/sub/list')
      ? { total: 1, rows: [child(51, 'succeeded', type)] } : task('succeeded', type))
    const hook = watchJob(client, { task_id: 42, stage }, config)
    hooks.push(hook)
    const parsed: unknown = JSON.parse((await hook.done).result!)
    const reviewGuidance: unknown = expect.stringContaining('not visual QA')
    expect(parsed).toMatchObject({ stage, next: reviewGuidance })
  })
})
