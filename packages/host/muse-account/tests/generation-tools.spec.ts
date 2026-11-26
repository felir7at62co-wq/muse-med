/** Generation tools: deferred registration, the owner's spending rule, per-item keys and fixed failure guidance. */
import { Context } from '@deepseek-ai/cordis'
import { mountAgentLoopTestDependencies, mountAgentLoopTestHarness } from '@deepseek-ai/dsh-agent-loop-testkit'
import { executeToolFixture } from '@deepseek-ai/dsh-tool-testkit'
import { ToolCallId } from '@deepseek-ai/dsh-llm'
import { brandString } from '@deepseek-ai/dsh-brand'
import { afterEach, expect, it, vi } from 'vitest'
import { mountMuseGenerationTools } from '../src/generation-tools.ts'
import { MuseGenerationError, type MuseGenerationClient } from '../src/generation.ts'
import type { MuseGenerationJobId, MuseGenerationRequestId } from '../src/generation-types.ts'

const contexts: Context[] = []
afterEach(async () => { await Promise.all(contexts.splice(0).map(ctx => ctx.fiber.dispose())) })

async function fixture(gate?: { confirm: ReturnType<typeof vi.fn> }) {
  const ctx = new Context(); contexts.push(ctx)
  await mountAgentLoopTestDependencies(ctx)
  if (gate !== undefined) ctx.provide('museSpend', gate)
  const client = { quote: vi.fn<MuseGenerationClient['quote']>(), submit: vi.fn<MuseGenerationClient['submit']>(),
    job: vi.fn<MuseGenerationClient['job']>(), list: vi.fn<MuseGenerationClient['list']>(), upload: vi.fn<MuseGenerationClient['upload']>() }
  const fiber = ctx.plugin({ inject: ['tools'], apply: (scope: Context) => { mountMuseGenerationTools(scope, client, { maxItems: 3, concurrency: 2 }) } })
  await fiber.await()
  await mountAgentLoopTestHarness(ctx)
  let next = 0
  return { ctx, client, fiber,
    call: async (name: string, args: object) => {
      const result = await executeToolFixture(ctx, { name, arguments: args, callId: ToolCallId(`gen-${++next}`), signal: new AbortController().signal })
      return JSON.parse(JSON.stringify((result as { value: unknown }).value)) as Record<string, unknown>
    } }
}

const receipt = (job: string, request: string) => ({ job_id: brandString<MuseGenerationJobId>(job), request_id: brandString<MuseGenerationRequestId>(request), state: 'queued' as const })

it('defers five generation tools and removes every registration on unload', async () => {
  const f = await fixture(), names = f.ctx.tools.schemas().map(row => row.name)
  expect(names).toEqual(['image_generate', 'video_generate', 'video_upscale', 'subtitle_erase', 'generation_job'])
  expect(f.ctx.tools.schemas().every(row => row.deferLoading === true)).toBe(true)
  await f.fiber.dispose()
  expect(f.ctx.tools.schemas()).toEqual([])
})

it('asks the spending rule once with the whole batch price and submits each item under its own key', async () => {
  const gate = { confirm: vi.fn().mockResolvedValue({ go: true, asked: true }) }
  const f = await fixture(gate)
  f.client.quote.mockResolvedValueOnce({ fen: 40, basis: 'gpt-image-2' }).mockResolvedValueOnce({ fen: 60, basis: 'gpt-image-2' })
  f.client.submit.mockResolvedValueOnce(receipt('job-1', 'props-1')).mockResolvedValueOnce(receipt('job-2', 'props-2'))
  const result = await f.call('image_generate', { request_id: 'props', items: [{ prompt: '旧收音机，白底' }, { prompt: '火车票，白底', ratio: '3:4', count: 2 }] })
  expect(gate.confirm).toHaveBeenCalledTimes(1)
  expect(gate.confirm.mock.calls[0]![0]).toMatchObject({ kind: 'spend', fen: 100, nothing: '没有提交' })
  expect(f.client.submit.mock.calls.map(call => [call[0], call[1], call[3]])).toEqual([['image', 'props-1', true], ['image', 'props-2', true]])
  expect(f.client.submit.mock.calls[1]![2]).toMatchObject({ prompt: '火车票，白底', ratio: '3:4', count: 2 })
  expect(result).toMatchObject({ state: 'submitted', fen: 100, carded: true, jobs: [{ index: 1, job_id: 'job-1' }, { index: 2, job_id: 'job-2' }] })
})

it('treats an unknown price as unknown, stops when the owner does not confirm, and prices without spending on quote', async () => {
  const gate = { confirm: vi.fn().mockResolvedValue({ go: false, reason: '没有得到确认，没有提交。' }) }
  const f = await fixture(gate)
  f.client.quote.mockResolvedValue({ fen: null, basis: 'unpriced' })
  expect(await f.call('video_generate', { request_id: 'clip', items: [{ prompt: '雨夜', duration_sec: 5 }] })).toEqual({ state: 'not-confirmed', reason: '没有得到确认，没有提交。' })
  expect(gate.confirm.mock.calls[0]![0]).toMatchObject({ fen: undefined })
  expect(f.client.submit).not.toHaveBeenCalled()
  gate.confirm.mockClear()
  expect(await f.call('video_generate', { quote: true, items: [{ prompt: '雨夜' }] })).toMatchObject({ state: 'quote', fen: null })
  expect(gate.confirm).not.toHaveBeenCalled()
})

it('keeps an uncertain item apart from accepted ones and never reports links', async () => {
  const f = await fixture({ confirm: vi.fn().mockResolvedValue({ go: true, asked: false }) })
  f.client.quote.mockResolvedValue({ fen: 10, basis: 'x' })
  f.client.submit.mockResolvedValueOnce(receipt('job-1', 'b-1')).mockRejectedValueOnce(new MuseGenerationError('uncertain'))
  const result = await f.call('image_generate', { request_id: 'b', items: [{ prompt: 'a' }, { prompt: 'b' }] })
  expect(result).toMatchObject({ state: 'partial', carded: false, jobs: [{ job_id: 'job-1' }, { request_id: 'b-2', state: 'failed', code: 'uncertain' }] })
  expect(JSON.stringify(result)).not.toMatch(/https?:/u)
})

it('refuses quota and supplier failures with their own guidance, before any submission for invalid input', async () => {
  const f = await fixture({ confirm: vi.fn().mockResolvedValue({ go: true }) })
  f.client.quote.mockRejectedValueOnce(new MuseGenerationError('quota-exhausted', '本月额度已用完'))
  expect(await f.call('image_generate', { request_id: 'q', items: [{ prompt: 'a' }] })).toMatchObject({ state: 'failed', code: 'quota-exhausted', reason: '本月额度已用完' })
  f.client.quote.mockRejectedValueOnce(new MuseGenerationError('upstream-unavailable'))
  const upstream = await f.call('image_generate', { request_id: 'q', items: [{ prompt: 'a' }] })
  expect(upstream).toMatchObject({ code: 'upstream-unavailable' })
  expect(String(upstream.guidance)).toContain('not the person')
  for (const args of [{ request_id: 'q', items: [] }, { request_id: 'q', items: [{ prompt: 'a' }, { prompt: 'b' }, { prompt: 'c' }, { prompt: 'd' }] },
    { request_id: 'bad key', items: [{ prompt: 'a' }] }, { request_id: 'q', items: [{ prompt: 'a', count: 9 }] }]) {
    expect(await f.call('image_generate', args)).toMatchObject({ state: 'failed', code: 'invalid-input' })
  }
  expect(await f.call('subtitle_erase', { request_id: 'e', source: 'out-1', file: 'a.mp4' })).toMatchObject({ code: 'invalid-input' })
  expect(await f.call('subtitle_erase', { request_id: 'e', source: 'out-1', region: { x: 0.5, y: 0.8, w: 0.6, h: 0.1 } })).toMatchObject({ code: 'invalid-input' })
  expect(await f.call('video_upscale', { request_id: 'u', file: 'clip.mp4' })).toMatchObject({ code: 'invalid-input' })
  expect(f.client.submit).not.toHaveBeenCalled()
})

it('reads one job or a filtered page without spending', async () => {
  const gate = { confirm: vi.fn() }
  const f = await fixture(gate)
  f.client.job.mockResolvedValue({ job_id: brandString<MuseGenerationJobId>('job-1'), kind: 'video', state: 'running', outputs: [] })
  expect(await f.call('generation_job', { action: 'get', job_id: 'job-1' })).toMatchObject({ state: 'ok', job: { state: 'running' } })
  f.client.list.mockResolvedValue({ items: [], next: 'c2' })
  expect(await f.call('generation_job', { action: 'list', kind: 'image', q: '白底', limit: 20 })).toEqual({ state: 'ok', items: [], next: 'c2' })
  expect(f.client.list.mock.calls[0]![0]).toEqual({ kind: 'image', q: '白底', limit: 20 })
  expect(await f.call('generation_job', { action: 'list', limit: 51 })).toMatchObject({ code: 'invalid-input' })
  expect(await f.call('generation_job', { action: 'get' })).toMatchObject({ code: 'invalid-input' })
  expect(gate.confirm).not.toHaveBeenCalled()
})
