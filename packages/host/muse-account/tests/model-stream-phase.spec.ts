import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Context } from '@deepseek-ai/cordis'
import LlmRuntime, { type StreamChunk } from '@deepseek-ai/dsh-llm'
import { afterEach, expect, it, onTestFinished, vi } from 'vitest'
import { MuseModels } from '../src/models.ts'
import { writeMuseSession } from '../src/session.ts'

const idleMs = 120_000

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

async function start(response: () => Promise<Response>, controller = new AbortController()) {
  const root = await mkdtemp(join(tmpdir(), 'muse-stream-'))
  const ctx = new Context()
  const baseUrl = 'https://fixture.invalid'
  const sessionFile = join(root, 'session.json')
  const catalog = { providers: [{ id: 'studio', name: 'Studio', models: [{ id: 'writer', name: 'Writer',
    contextWindow: 128000, maxTokens: 8192, input: ['text'], reasoningEfforts: false }] }] }
  await writeMuseSession(sessionFile, { baseUrl, username: 'fixture', cookie: '__Host-muse=fixture' })
  await ctx.plugin(LlmRuntime)
  const receipts: unknown[] = []
  vi.spyOn(ctx.logger, 'info').mockImplementation((message) => {
    if (typeof message === 'string' && message.startsWith('{')) {
      const record = JSON.parse(message) as { phase?: string; stream_phase?: string; wait_ms?: number }
      if (record.phase === 'finish') receipts.push([record.stream_phase, record.wait_ms])
    }
  })
  vi.spyOn(ctx.logger, 'warn').mockImplementation(() => {})
  const models = new MuseModels(ctx, { baseUrl, sessionFile, requestTimeoutMs: 1000,
    modelStreamIdleTimeoutMs: idleMs, fetcher: async () => Response.json(catalog) })
  onTestFinished(async () => {
    await models.dispose()
    await ctx.fiber.dispose()
    await rm(root, { recursive: true, force: true })
  })
  await models.refresh()
  const sent = Promise.withResolvers<undefined>()
  const transport = vi.fn(() => {
    sent.resolve(undefined)
    return response()
  })
  vi.stubGlobal('fetch', transport)
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] })
  const chunks: StreamChunk['type'][] = []
  const result = (async () => {
    for await (const chunk of ctx.llm.stream({
      provider: 'muse-cloud-studio', model: 'writer', messages: [], signal: controller.signal,
    })) {
      chunks.push(chunk.type)
      if (chunk.type === 'finish') return chunk.reason
    }
    throw new Error('missing finish')
  })()
  await sent.promise
  await vi.advanceTimersByTimeAsync(0)
  return { receipts, chunks, result, transport, controller }
}

function stalled(partial: boolean): Response {
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      if (!partial) return
      const tool = { id: 'test', index: 0, type: 'function', function: { name: 'test', arguments: '{' } }
      const data = JSON.stringify({ choices: [{ index: 0, delta: { tool_calls: [tool] }, finish_reason: null }] })
      controller.enqueue(new TextEncoder().encode(`data: ${data}\n\n`))
    },
  })
  return new Response(body, { headers: { 'content-type': 'text/event-stream' } })
}

it.each(['response_wait', 'first_chunk_idle', 'stream_idle'] as const)(
  'attributes a local idle deadline to %s without another dispatch', async (phase) => {
    const run = await start(async () => phase === 'response_wait'
      ? new Promise<Response>(() => {}) : stalled(phase === 'stream_idle'))
    await vi.advanceTimersByTimeAsync(idleMs - 1)
    expect(run.chunks.includes('finish')).toBe(false)
    expect(run.chunks.includes('tool-call-delta')).toBe(phase === 'stream_idle')
    await vi.advanceTimersByTimeAsync(1)
    expect(await run.result).toMatchObject({ kind: 'error', failure: { code: 'TIMEOUT' } })
    expect(run.transport).toHaveBeenCalledTimes(1)
    expect(run.receipts).toEqual([[phase, idleMs]])
  },
)

it.each(['fetch', 'body'] as const)('settles caller cancellation during %s before the idle deadline', async (stage) => {
  const run = await start(async () => stage === 'fetch' ? new Promise<Response>(() => {}) : stalled(true))
  expect(run.chunks.includes('tool-call-delta')).toBe(stage === 'body')
  await vi.advanceTimersByTimeAsync(5000)
  run.controller.abort()
  await vi.advanceTimersByTimeAsync(0)
  const cancelled = run.chunks.includes('finish')
  const remaining = vi.getTimerCount()
  await vi.advanceTimersByTimeAsync(idleMs - 5001)
  const beforeDeadline = run.chunks.includes('finish')
  await vi.advanceTimersByTimeAsync(1)
  expect(await run.result).toMatchObject({ kind: 'aborted', failure: { code: 'ABORTED' } })
  expect(run.transport).toHaveBeenCalledTimes(1)
  expect([cancelled, beforeDeadline]).toEqual([true, true])
  expect(remaining).toBe(0)
  expect(run.receipts).toEqual([['caller_cancelled', 5000]])
})

it('retains a socket reset as a transport failure without attributing a connect timeout', async () => {
  const run = await start(async () => {
    const cause = Object.assign(new Error('socket reset'), { code: 'ECONNRESET' })
    throw new TypeError('fetch failed', { cause })
  })
  expect(await run.result).toMatchObject({ kind: 'error', failure: { code: 'TRANSPORT' } })
  expect(run.transport).toHaveBeenCalledTimes(1)
  expect(run.receipts).toEqual([[undefined, undefined]])
})

it('distinguishes a transport connect timeout from a local idle deadline', async () => {
  const run = await start(async () => {
    const cause = Object.assign(new Error('fixture'), { code: 'UND_ERR_CONNECT_TIMEOUT' })
    throw new TypeError('fetch failed', { cause })
  })
  expect(await run.result).toMatchObject({ kind: 'error', failure: { code: 'TRANSPORT' } })
  expect(run.transport).toHaveBeenCalledTimes(1)
  expect(run.receipts).toEqual([['connect_timeout', 0]])
})

it('discards a late response when cancellation raced fetch dispatch', async () => {
  const controller = new AbortController()
  const delayed = Promise.withResolvers<Response>()
  const run = await start(() => {
    controller.abort()
    return delayed.promise
  }, controller)
  const cancelled = run.chunks.includes('finish')
  const discard = vi.fn()
  delayed.resolve(new Response(new ReadableStream({ cancel: discard })))
  await vi.advanceTimersByTimeAsync(idleMs)
  expect(await run.result).toMatchObject({ kind: 'aborted', failure: { code: 'ABORTED' } })
  expect(cancelled).toBe(true)
  expect(discard).toHaveBeenCalledTimes(1)
  expect(run.transport).toHaveBeenCalledTimes(1)
  expect(run.receipts).toEqual([['caller_cancelled', 0]])
  expect(vi.getTimerCount()).toBe(0)
})

it('resets the wait on the first mapped block but not an SDK start marker', async () => {
  const late = Promise.withResolvers<Response>()
  const run = await start(() => late.promise)
  await vi.advanceTimersByTimeAsync(idleMs - 1)
  late.resolve(stalled(true))
  await vi.advanceTimersByTimeAsync(idleMs - 1)
  expect(run.chunks).toContain('tool-call-delta')
  expect(run.chunks).not.toContain('finish')
  await vi.advanceTimersByTimeAsync(1)
  expect(await run.result).toMatchObject({ kind: 'error', failure: { code: 'TIMEOUT' } })
  expect(run.transport).toHaveBeenCalledTimes(1)
  expect(run.receipts).toEqual([['stream_idle', idleMs]])
})

it.each([[429, 'RATE_LIMIT'], [503, 'SERVER']] as const)('retains HTTP %i without inventing a stall', async (status, code) => {
  const run = await start(async () => Response.json({ error: { message: 'UND_ERR_CONNECT_TIMEOUT' } }, { status }))
  expect(await run.result).toMatchObject({ kind: 'error', failure: { code, status } })
  expect(run.transport).toHaveBeenCalledTimes(1)
  expect(run.receipts).toEqual([[undefined, undefined]])
})

it('lets cancellation win over an unfinished refusal body', async () => {
  const run = await start(async () => new Response(new ReadableStream(), { status: 503 }))
  await vi.advanceTimersByTimeAsync(5000)
  run.controller.abort()
  await vi.advanceTimersByTimeAsync(0)
  const cancelled = run.chunks.includes('finish')
  await vi.advanceTimersByTimeAsync(idleMs)
  expect(await run.result).toMatchObject({ kind: 'aborted', failure: { code: 'ABORTED' } })
  expect(run.transport).toHaveBeenCalledTimes(1)
  expect(cancelled).toBe(true)
  expect(run.receipts).toEqual([['caller_cancelled', 5000]])
})
