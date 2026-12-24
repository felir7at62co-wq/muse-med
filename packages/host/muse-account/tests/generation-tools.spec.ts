/**
 * Image, upscale and erase tools and the job query: deferred registration, the owner's spending rule, per-item keys, fixed
 * failure guidance and saving results.
 */
import { execFile } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { chmod, mkdir, mkdtemp, readFile, readdir, realpath, rm, symlink, writeFile } from 'node:fs/promises'
import { createServer, type Server, type ServerResponse } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { Context } from '@deepseek-ai/cordis'
import { mountAgentLoopTestDependencies, mountAgentLoopTestHarness } from '@deepseek-ai/dsh-agent-loop-testkit'
import { executeToolFixture } from '@deepseek-ai/dsh-tool-testkit'
import { ToolCallId } from '@deepseek-ai/dsh-llm'
import { SessionId } from '@deepseek-ai/dsh-session'
import { brandString } from '@deepseek-ai/dsh-brand'
import SubprocessLocal from '@deepseek-ai/dsh-subprocess-local'
import SandboxPolicy from '@deepseek-ai/dsh-sandbox-policy'
import { afterAll, afterEach, beforeAll, expect, it, vi } from 'vitest'
import { GENERATION_RATIOS, IMAGE_CHECK, mountMuseGenerationTools, MuseGenerationUploads } from '../src/generation-tools.ts'
import { MuseGenerationError, type MuseGenerationClient } from '../src/generation.ts'
import type {
  MuseGenerationJob, MuseGenerationJobId, MuseGenerationModels, MuseGenerationRef, MuseGenerationRequestId,
} from '../src/generation-types.ts'

const execute = promisify(execFile)
const contexts: Context[] = [], roots: string[] = [], servers: Server[] = []
let media: string, silent: Buffer, voiced: Buffer
beforeAll(async () => {
  media = await mkdtemp(join(tmpdir(), 'muse-generation-media-'))
  const picture = ['-f', 'lavfi', '-i', 'color=c=blue:s=64x36:r=5']
  await execute('ffmpeg', ['-v', 'error', '-nostdin', ...picture, '-t', '0.6', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', join(media, 'silent.mp4')])
  await execute('ffmpeg', ['-v', 'error', '-nostdin', ...picture, '-f', 'lavfi', '-i', 'sine=frequency=440:sample_rate=8000', '-t', '0.6',
    '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac', join(media, 'voiced.mp4')])
  silent = await readFile(join(media, 'silent.mp4'))
  voiced = await readFile(join(media, 'voiced.mp4'))
}, 60_000)
afterAll(async () => { await rm(media, { recursive: true, force: true }) })
afterEach(async () => {
  for (const server of servers.splice(0)) { server.closeAllConnections(); server.close() }
  await Promise.all(contexts.splice(0).map(ctx => ctx.fiber.dispose()))
  await Promise.all(roots.splice(0).map(root => rm(root, { recursive: true, force: true })))
})

interface Setup {
  /** When supplied, mount the native approval test double before registering paid tools. */
  readonly approval?: Pick<Context['approval'], 'requestMoney' | 'allowMoneyAsks'>
  readonly imageWaitMs?: number
  readonly mode?: 'danger-full-access' | 'read-only' | 'workspace-write'
  readonly maxDownloadBytes?: number
  /** Leave this Host's own video tools off, as Muse Desktop does now. */
  readonly noVideo?: boolean
  readonly ffprobePath?: string
  readonly commandTimeoutMs?: number
  /** Leave the subprocess provider out. */
  readonly noSubprocess?: boolean
}

/** The gateway's model list: two gpt-image channels and one other image model, in channel order. */
const MODELS: MuseGenerationModels = { upscale: null, erase: null, video: { models: [] },
  image: { logical: { id: 'muse-image', chain: ['gpt-image-2.6-sunburst', 'gpt-image-2.5-sunburst', 'gemini-3.1-flash-image'] },
    models: [{ id: 'gpt-image-2.6-sunburst', ratios: [...GENERATION_RATIOS], counts: [1, 2, 3, 4], price: { unit: 'image', yuan_per_unit: 0.6 } },
      { id: 'gpt-image-2.5-sunburst', ratios: [...GENERATION_RATIOS], counts: [1, 2], price: { unit: 'image', yuan_per_unit: 0.4 } },
      { id: 'gemini-3.1-flash-image', ratios: ['1:1', '9:16'], counts: [1], price: { unit: 'image', yuan_per_unit: 0.3 } }] } }
/** The model-list note while no gpt-image model can be used. */
/** How the model-list note ends: no switch by itself, and who decides on another model. */
const NO_SWITCH = '它出错时不会自动换；换不换别的模型由你判断：比原来的贵就先问对方，对方同意再换；换了就在回复里说清这次用的是哪个模型、多少钱'
const NO_DEFAULT = `不点名模型的出图用 gpt-image 里第一个能用的模型，现在没有能用的 gpt-image 模型，${NO_SWITCH}`

async function fixture(gate?: { confirm: ReturnType<typeof vi.fn>; preview?: ReturnType<typeof vi.fn> }, setup: Setup = {}) {
  const cwd = await realpath(await mkdtemp(join(tmpdir(), 'muse-generation-save-'))); roots.push(cwd)
  const ctx = new Context(); contexts.push(ctx)
  await mountAgentLoopTestDependencies(ctx)
  if (setup.noSubprocess !== true) await ctx.plugin(SubprocessLocal)
  await ctx.plugin(SandboxPolicy, { mode: setup.mode ?? 'danger-full-access', workspaceRoot: cwd })
  if (gate !== undefined) ctx.provide('museSpend', gate)
  if (setup.approval !== undefined) ctx.provide('approval', setup.approval)
  const client = { quote: vi.fn<MuseGenerationClient['quote']>(), submit: vi.fn<MuseGenerationClient['submit']>(),
    job: vi.fn<MuseGenerationClient['job']>(), list: vi.fn<MuseGenerationClient['list']>(), upload: vi.fn<MuseGenerationClient['upload']>(),
    mediaCapacity: vi.fn<MuseGenerationClient['mediaCapacity']>(),
    media: vi.fn<MuseGenerationClient['media']>(), models: vi.fn<MuseGenerationClient['models']>(async () => MODELS),
    quota: vi.fn<MuseGenerationClient['quota']>() }
  const fiber = ctx.plugin({ inject: ['tools'], apply: (scope: Context) => {
    mountMuseGenerationTools(scope, client, new MuseGenerationUploads(client), { imageFamily: 'gpt-image', imageWaitMs: setup.imageWaitMs ?? 0, pollMs: 10, jobWaitMs: 1_000, maxItems: 3, concurrency: 2, directory: 'source/media/generated',
      maxDownloadBytes: setup.maxDownloadBytes ?? 1_048_576, downloadTimeoutMs: 20_000, ffmpegPath: 'ffmpeg', ffprobePath: setup.ffprobePath ?? 'ffprobe',
      commandTimeoutMs: setup.commandTimeoutMs ?? 50_000, graceMs: 1000, maxOutputBytes: 65_536, videoGeneration: setup.noVideo !== true })
  } })
  await fiber.await()
  const driver = await mountAgentLoopTestHarness(ctx)
  const agent = await driver.create(SessionId(`generation-${randomUUID()}`), {}, { cwd })
  let next = 0
  const run = async (name: string, args: object, withAgent: boolean) => {
    const result = await executeToolFixture(ctx, { name, arguments: args, callId: ToolCallId(`gen-${++next}`), signal: new AbortController().signal,
      ...(withAgent ? { agent } : {}) })
    return JSON.parse(JSON.stringify((result as { value: unknown }).value)) as Record<string, unknown>
  }
  return { ctx, client, fiber, cwd,
    raw: async (name: string, args: object, signal: AbortSignal, withAgent = false) =>
      await executeToolFixture(ctx, { name, arguments: args, callId: ToolCallId(`gen-${++next}`), signal, ...(withAgent ? { agent } : {}) }),
    call: async (name: string, args: object) => await run(name, args, false),
    callAs: async (name: string, args: object) => await run(name, args, true),
    save: async (args: object) => await run('generation_job', { action: 'save', ...args }, true) }
}

/** A local storage host; each path answers with its handler, and every request path is recorded. */
async function storage(routes: Record<string, (response: ServerResponse) => void>) {
  const seen: string[] = []
  const server = createServer((request, response) => {
    const path = new URL(request.url ?? '/', 'http://storage.test').pathname
    seen.push(path)
    const route = routes[path]
    if (route === undefined) { response.writeHead(404).end(); return }
    route(response)
  })
  servers.push(server)
  await new Promise<void>((done) => { server.listen(0, '127.0.0.1', done) })
  const origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
  return { seen, link: (path: string) => `${origin}${path}?sig=secret-signature` }
}

const bytes = (body: Buffer) => (response: ServerResponse) => { response.writeHead(200, { 'content-length': String(body.length) }).end(body) }
const ref = (value: string) => brandString<MuseGenerationRef>(value)
const job = (state: MuseGenerationJob['state'], outputs: MuseGenerationJob['outputs']): MuseGenerationJob =>
  ({ job_id: brandString<MuseGenerationJobId>('job-1'), kind: 'video', state, outputs })
const receipt = (job: string, request: string) => ({ job_id: brandString<MuseGenerationJobId>(job), request_id: brandString<MuseGenerationRequestId>(request), state: 'queued' as const })
const folder = 'source/media/generated/job-1'

it('defers four generation tools and removes every registration on unload', async () => {
  const f = await fixture(), names = f.ctx.tools.schemas().map(row => row.name)
  expect(names).toEqual(['image_generate', 'video_upscale', 'subtitle_erase', 'generation_job'])
  expect(f.ctx.tools.schemas().every(row => row.deferLoading === true)).toBe(true)
  await f.fiber.dispose()
  expect(f.ctx.tools.schemas()).toEqual([])
})

it('registers all five paid tools and submits only the call with native one-time payment approval', async () => {
  const registered = new Set<string>()
  const requestMoney = vi.fn<Context['approval']['requestMoney']>()
    .mockResolvedValueOnce('unavailable').mockResolvedValueOnce('rejected')
    .mockResolvedValueOnce('cancelled').mockResolvedValueOnce('allowed-once')
  const f = await fixture(undefined, { approval: { requestMoney, allowMoneyAsks: (name) => {
    registered.add(name)
    return () => { registered.delete(name) }
  } } })
  expect([...registered].sort()).toEqual(['image_generate', 'subtitle_erase', 'video_batch', 'video_generate', 'video_upscale'])
  f.client.quote.mockResolvedValue({ fen: 60, basis: 'mock' })
  const image = { request_id: 'poster', items: [{ prompt: '雨夜海报' }] }
  expect(await f.call('image_generate', image)).toMatchObject({ state: 'not-confirmed' })
  expect(requestMoney).not.toHaveBeenCalled()
  expect(await f.callAs('image_generate', image)).toMatchObject({ state: 'not-confirmed' })
  expect(await f.callAs('video_upscale', { request_id: 'u', source: 'out-1' })).toMatchObject({ state: 'not-confirmed' })
  expect(await f.callAs('subtitle_erase', { request_id: 'e', source: 'out-1' })).toMatchObject({ state: 'not-confirmed' })
  expect(f.client.submit).not.toHaveBeenCalled()
  f.client.submit.mockResolvedValueOnce(receipt('job-1', 'poster-1'))
  expect(await f.callAs('image_generate', image)).toMatchObject({ state: 'submitted' })
  expect(requestMoney.mock.calls.map(([req]) => [req.toolName, req.callId])).toEqual([
    ['image_generate', 'gen-2'], ['video_upscale', 'gen-3'], ['subtitle_erase', 'gen-4'], ['image_generate', 'gen-5'],
  ])
  expect(requestMoney.mock.calls[3]![0].reason).toContain('0.60')
  expect(f.client.submit).toHaveBeenCalledTimes(1)
  expect(f.client.submit.mock.calls[0]![3]).toBe(true)
  await f.fiber.dispose()
  expect(registered.size).toBe(0)
})

it('asks the spending rule once with the whole batch price and submits each item under its own key, asking for no brands or unasked text', async () => {
  const gate = { confirm: vi.fn().mockResolvedValue({ go: true, asked: true }) }
  const f = await fixture(gate)
  f.client.quote.mockResolvedValueOnce({ fen: 40, basis: 'gpt-image-2' }).mockResolvedValueOnce({ fen: 60, basis: 'gpt-image-2' })
  f.client.submit.mockResolvedValueOnce(receipt('job-1', 'props-1')).mockResolvedValueOnce(receipt('job-2', 'props-2'))
  const result = await f.call('image_generate', { request_id: 'props', items: [{ prompt: '旧收音机，白底' }, { prompt: '火车票，白底', ratio: '3:4', count: 2, allow_text: true }] })
  expect(gate.confirm).toHaveBeenCalledTimes(1)
  expect(gate.confirm.mock.calls[0]![0]).toMatchObject({ kind: 'spend', fen: 100, nothing: '没有提交' })
  expect(f.client.submit.mock.calls.map(call => [call[0], call[1], call[3]])).toEqual([['image', 'props-1', true], ['image', 'props-2', true]])
  expect(f.client.submit.mock.calls.map(call => (call[2] as { prompt: string }).prompt)).toEqual([
    '旧收音机，白底\n\n画面要求：不要出现真实品牌、商标或 logo，也不要出现任何可读文字，招牌、工牌、挂绳、衣服、包装、屏幕和背景上都不要。',
    '火车票，白底\n\n画面要求：不要出现真实品牌、商标或 logo；画面里的文字只写提示词里给出的原文。'])
  expect(f.client.submit.mock.calls[1]![2]).toMatchObject({ ratio: '3:4', count: 2 })
  expect(f.client.submit.mock.calls.map(call => (call[2] as { model?: string }).model)).toEqual(['gpt-image-2.6-sunburst', 'gpt-image-2.6-sunburst'])
  expect(f.client.submit.mock.calls.every(call => !('expected_quote_fen' in call[2]))).toBe(true)
  expect(result).toMatchObject({ state: 'submitted', fen: 100, carded: true, jobs: [{ index: 1, job_id: 'job-1' }, { index: 2, job_id: 'job-2' }] })
  expect(result.summary).toBe('共 2 条；受理 2 条，报价 ¥1.00；2 条还在出')
  expect(String(result.guidance)).toContain(IMAGE_CHECK)
})

it('treats an unknown price as unknown, stops when the owner does not confirm, and prices without spending on quote', async () => {
  const gate = { confirm: vi.fn().mockResolvedValue({ go: false, reason: '没有得到确认，没有提交。' }) }
  const f = await fixture(gate)
  f.client.quote.mockResolvedValue({ fen: null, basis: 'unpriced' })
  expect(await f.call('image_generate', { request_id: 'poster', model: 'gpt-image-2', items: [{ prompt: '雨夜海报' }] }))
    .toEqual({ state: 'not-confirmed', reason: '没有得到确认，没有提交。',
      guidance: 'Nothing was submitted or charged. The same call can be sent again unchanged once the person agrees.' })
  expect(gate.confirm.mock.calls[0]![0]).toMatchObject({ fen: undefined })
  expect(f.client.submit).not.toHaveBeenCalled()
  gate.confirm.mockClear()
  expect(await f.call('image_generate', { quote: true, items: [{ prompt: '雨夜海报' }] })).toMatchObject({ state: 'quote', fen: null })
  expect(gate.confirm).not.toHaveBeenCalled()
})

it('keeps an uncertain item apart from accepted ones and never reports links', async () => {
  const f = await fixture({ confirm: vi.fn().mockResolvedValue({ go: true, asked: false }) })
  f.client.quote.mockResolvedValue({ fen: 10, basis: 'x' })
  f.client.submit.mockResolvedValueOnce(receipt('job-1', 'b-1')).mockRejectedValueOnce(new MuseGenerationError('uncertain'))
  const result = await f.call('image_generate', { request_id: 'b', items: [{ prompt: 'a' }, { prompt: 'b' }] })
  expect(result).toMatchObject({ state: 'partial', carded: false, accepted: 1, of: 2, fen: 20, accepted_fen: 10, uncertain: [2],
    jobs: [{ job_id: 'job-1' }, { request_id: 'b-2', state: 'failed', code: 'uncertain' }] })
  expect(result).not.toHaveProperty('not_submitted')
  expect(String(result.guidance)).toContain('never resend them under a new request_id')
  expect(JSON.stringify(result)).not.toMatch(/https?:/u)
})

it('says which items were refused before submission, what the accepted ones cost, and each failure once', async () => {
  const f = await fixture({ confirm: vi.fn().mockResolvedValue({ go: true, asked: false }) })
  f.client.quote.mockResolvedValue({ fen: 10, basis: 'x' })
  const quota = new MuseGenerationError('quota-exhausted', '本月额度已用完')
  f.client.submit.mockResolvedValueOnce(receipt('job-1', 'b-1')).mockRejectedValueOnce(quota).mockRejectedValueOnce(quota)
  const partial = await f.call('image_generate', { request_id: 'b', items: [{ prompt: 'a' }, { prompt: 'b' }, { prompt: 'c' }] })
  expect(partial).toMatchObject({ state: 'partial', accepted: 1, of: 3, fen: 30, accepted_fen: 10, not_submitted: [2, 3],
    failures: { 'quota-exhausted': expect.stringContaining('money for paid work is used up') as string },
    jobs: [{ job_id: 'job-1' }, { index: 2, code: 'quota-exhausted', reason: '本月额度已用完' }, { index: 3, code: 'quota-exhausted' }] })
  expect((partial.jobs as object[]).some(item => 'guidance' in item)).toBe(false)
  expect(String(partial.guidance)).toContain('without charging them again')
  expect(partial.summary).toBe('共 3 条；受理 1 条，报价 ¥0.10；2 条这次没受理，这次没扣钱；1 条还在出')
  f.client.submit.mockReset().mockRejectedValue(new MuseGenerationError('upstream-unavailable', '供应商暂时不可用', undefined, 'muse-image'))
  const failed = await f.call('video_upscale', { request_id: 'u', source: 'out-1' })
  expect(failed).toMatchObject({ state: 'failed', accepted: 0, of: 1, accepted_fen: 0, not_submitted: [1],
    jobs: [{ code: 'upstream-unavailable', reason: '供应商暂时不可用' }],
    failures: { 'upstream-unavailable': expect.stringContaining('not the person') as string } })
  // An older gateway's hint toward its logical model is not passed on.
  expect(JSON.stringify(failed)).not.toContain('muse-image')
  expect(String(failed.guidance)).toMatch(/^No item was accepted in this call, and this call charged nothing\./u)
  expect(String(failed.guidance)).toContain('may still hold that earlier submission')
  expect(failed.summary).toBe('共 1 条；1 条这次没受理，这次没扣钱')
  expect(String(failed.guidance)).not.toContain('A finished item')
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

it('lists the ratios and counts of each image channel the call could use when the gateway refuses its options', async () => {
  const f = await fixture({ confirm: vi.fn().mockResolvedValue({ go: true }) })
  const sentence = '没有出图渠道支持这组比例、张数和参考图'
  f.client.quote.mockRejectedValue(new MuseGenerationError('invalid-input', sentence))
  f.client.models.mockResolvedValue({ upscale: null, erase: null, video: { models: [] },
    image: { logical: { id: 'muse-image', chain: ['gpt-image-2.6', 'retired', 'gemini-3.1-flash-image', 'sunburst', 'bare'] },
      models: [{ id: 'gpt-image-2.6', ratios: ['1:1', '2:3'], counts: [1, 2, 3, 4] },
        { id: 'gemini-3.1-flash-image', ratios: ['1:1', '3:4', '9:16'], counts: [1] },
        { id: 'sunburst', unavailable: { reason: '供应商停用' }, ratios: ['1:1'], counts: [1] }, { id: 'bare', ratios: ['1:1'] }] } })
  const gemini = { model: 'gemini-3.1-flash-image', ratios: ['1:1', '3:4', '9:16'], counts: [1] }
  const logical = await f.call('image_generate', { quote: true, model: 'muse-image', items: [{ prompt: '竖版海报', ratio: '9:16', count: 2 },
    { prompt: '竖版剧照', ratio: '9:16', count: 2 }] })
  expect(logical).toMatchObject({ state: 'failed', code: 'invalid-input', reason: sentence,
    channels: [{ model: 'gpt-image-2.6', ratios: ['1:1', '2:3'], counts: [1, 2, 3, 4] }, gemini] })
  expect(String(logical.guidance)).toContain('several items of count 1')
  expect(f.client.models).toHaveBeenCalledTimes(1)
  expect(await f.call('image_generate', { quote: true, model: 'gemini-3.1-flash-image', items: [{ prompt: '竖版', ratio: '9:16', count: 2 }] }))
    .toMatchObject({ code: 'invalid-input', channels: [gemini] })
  // A model the list does not have, or an unreadable list, leaves the gateway's refusal as it is.
  const unlisted = await f.call('image_generate', { quote: true, model: 'gpt-image-9', items: [{ prompt: '竖版', ratio: '9:16' }] })
  f.client.models.mockRejectedValueOnce(new MuseGenerationError('unavailable'))
  const unread = await f.call('image_generate', { quote: true, model: 'gpt-image-2.6', items: [{ prompt: '竖版', ratio: '9:16', count: 2 }] })
  for (const result of [unlisted, unread]) {
    expect(result).toMatchObject({ code: 'invalid-input', reason: sentence })
    expect(result).not.toHaveProperty('channels')
    expect(String(result.guidance)).not.toContain('channels lists')
  }
  f.client.models.mockClear()
  expect(await f.call('video_upscale', { quote: true, source: 'out-1' })).toMatchObject({ code: 'invalid-input' })
  expect(f.client.models).not.toHaveBeenCalled()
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

it('saves every output of a done job from its signed link into the working folder without reporting the link', async () => {
  const f = await fixture(), png = Buffer.from('png bytes'), webp = Buffer.from('webp bytes!')
  const host = await storage({ '/out/1': bytes(png), '/out/2': bytes(webp) })
  f.client.job.mockResolvedValue(job('done', [{ ref: ref('out-1'), type: 'image' }, { ref: ref('out-2'), type: 'image' }]))
  f.client.media.mockResolvedValue([
    { ref: ref('out-1'), url: host.link('/out/1'), expires_at: 1, kind: 'image', mime: 'image/png', bytes: png.length },
    { ref: ref('out-2'), url: host.link('/out/2'), expires_at: 1, kind: 'image', mime: 'image/webp; charset=binary' }])
  const result = await f.save({ job_id: 'job-1' })
  expect(result).toMatchObject({ state: 'saved', job_id: 'job-1', files: [
    { index: 1, ref: 'out-1', path: `${folder}/1.png`, bytes: png.length }, { index: 2, ref: 'out-2', path: `${folder}/2.webp`, bytes: webp.length }] })
  expect(String(result.guidance)).toContain('present')
  expect(JSON.stringify(result)).not.toMatch(/https?:|secret-signature/u)
  expect(f.client.media).toHaveBeenCalledWith(['out-1', 'out-2'], expect.any(AbortSignal))
  expect(await readFile(join(f.cwd, folder, '1.png'))).toEqual(png)
  expect(await readFile(join(f.cwd, folder, '2.webp'))).toEqual(webp)
  expect((await readdir(join(f.cwd, folder))).sort()).toEqual(['1.png', '2.webp'])
  expect(await f.save({ job_id: 'job-1', dir: 'shots' })).toMatchObject({ state: 'saved', files: [{ path: 'shots/job-1/1.png' }, { path: 'shots/job-1/2.webp' }] })
})

it('refuses a job that is not done and folders or sound sources outside the working folder before downloading', async () => {
  const f = await fixture()
  f.client.job.mockResolvedValue(job('running', []))
  expect(await f.save({ job_id: 'job-1' })).toMatchObject({ state: 'failed', code: 'not-ready' })
  for (const args of [{ dir: '../outside' }, { dir: tmpdir() }, { audio_from: '../clip.mp4' }, { audio_from: join(tmpdir(), 'clip.mp4') }, { audio_from: '.' }]) {
    expect(await f.save({ job_id: 'job-1', ...args })).toMatchObject({ state: 'failed', code: 'invalid-input' })
  }
  expect(await f.save({ job_id: 'job-1', audio_from: 'missing.mp4' })).toMatchObject({ state: 'failed', code: 'invalid-input' })
  expect(await f.save({})).toMatchObject({ state: 'failed', code: 'invalid-input' })
  expect(f.client.job).toHaveBeenCalledTimes(1)
  expect(f.client.media).not.toHaveBeenCalled()
})

it('never replaces a file and reports gone, failed and oversized items one by one', async () => {
  const f = await fixture(undefined, { maxDownloadBytes: 16 })
  await mkdir(join(f.cwd, folder), { recursive: true })
  await writeFile(join(f.cwd, folder, '1.png'), 'mine')
  const host = await storage({ '/out/1': bytes(Buffer.from('theirs')), '/out/5': bytes(Buffer.from('fits')),
    '/out/4': (response) => { response.writeHead(200); response.write('x'.repeat(12)); response.end('y'.repeat(12)) } })
  f.client.job.mockResolvedValue(job('done', ['out-1', 'out-2', 'out-3', 'out-4', 'out-5'].map(value => ({ ref: ref(value), type: 'image' as const }))))
  f.client.media.mockResolvedValue([
    { ref: ref('out-1'), url: host.link('/out/1'), expires_at: 1, kind: 'image', mime: 'image/png' },
    { ref: ref('out-2'), code: 'gone' },
    { ref: ref('out-3'), url: host.link('/out/3'), expires_at: 1, kind: 'image' },
    { ref: ref('out-4'), url: host.link('/out/4'), expires_at: 1, kind: 'image' },
    { ref: ref('out-5'), url: host.link('/out/5'), expires_at: 1, kind: 'image' }])
  const result = await f.save({ job_id: 'job-1' })
  expect(result).toMatchObject({ state: 'partial', files: [{ index: 1, code: 'exists' }, { index: 2, code: 'gone' },
    { index: 3, code: 'download-failed' }, { index: 4, code: 'file-too-large' }, { index: 5, path: `${folder}/5.png`, bytes: 4 }] })
  expect(host.seen).not.toContain('/out/1')
  expect(await readFile(join(f.cwd, folder, '1.png'), 'utf8')).toBe('mine')
  expect((await readdir(join(f.cwd, folder))).sort()).toEqual(['1.png', '5.png'])
  f.client.media.mockResolvedValue([{ ref: ref('out-1'), code: 'forbidden' }, { ref: ref('out-2'), code: 'gone' },
    { ref: ref('out-3'), code: 'unknown_code' }, { ref: ref('out-4'), code: 'gone' }, { ref: ref('out-5'), code: 'gone' }])
  expect(await f.save({ job_id: 'job-1' })).toMatchObject({ state: 'failed', files: [{ code: 'forbidden' }, { code: 'gone' }, { code: 'unavailable' },
    { code: 'gone' }, { code: 'gone' }] })
})

it('refuses to save under a read-only file policy, and to restore sound without a sandbox under workspace-write', async () => {
  const readOnly = await fixture(undefined, { mode: 'read-only' })
  expect(await readOnly.save({ job_id: 'job-1' })).toMatchObject({ state: 'failed', code: 'read-only' })
  expect(readOnly.client.job).not.toHaveBeenCalled()
  const unconfined = await fixture(undefined, { mode: 'workspace-write' })
  await writeFile(join(unconfined.cwd, 'clip.mp4'), voiced)
  expect(await unconfined.save({ job_id: 'job-1', audio_from: 'clip.mp4' })).toMatchObject({ state: 'failed', code: 'sandbox-unavailable' })
  expect(unconfined.client.job).not.toHaveBeenCalled()
})

it('puts the source sound back into a saved silent video, or keeps it silent when the source has none', { timeout: 60_000 }, async () => {
  const f = await fixture()
  const host = await storage({ '/out/1': bytes(silent) })
  await writeFile(join(f.cwd, 'clip.mp4'), voiced)
  await writeFile(join(f.cwd, 'mute.mp4'), silent)
  f.client.job.mockResolvedValue(job('done', [{ ref: ref('out-1'), type: 'video' }]))
  f.client.media.mockResolvedValue([{ ref: ref('out-1'), url: host.link('/out/1'), expires_at: 1, kind: 'video', mime: 'video/mp4' }])
  const restored = await f.save({ job_id: 'job-1', audio_from: 'clip.mp4' })
  expect(restored).toMatchObject({ state: 'saved', files: [{ path: `${folder}/1.mp4`, audio: 'restored' }] })
  const streams = await execute('ffprobe', ['-v', 'error', '-show_entries', 'stream=codec_type', '-of', 'csv=p=0', join(f.cwd, folder, '1.mp4')])
  expect(streams.stdout.trim().split('\n').sort()).toEqual(['audio', 'video'])
  expect(await readdir(join(f.cwd, folder))).toEqual(['1.mp4'])
  const kept = await f.save({ job_id: 'job-1', audio_from: 'mute.mp4', dir: 'quiet' })
  expect(kept).toMatchObject({ state: 'saved', files: [{ path: 'quiet/job-1/1.mp4', bytes: silent.length, audio: 'source-has-no-audio' }] })
  expect(await readFile(join(f.cwd, 'quiet/job-1/1.mp4'))).toEqual(silent)
  f.client.job.mockResolvedValue(job('done', [{ ref: ref('out-1'), type: 'video' }, { ref: ref('out-2'), type: 'video' }]))
  expect(await f.save({ job_id: 'job-1', audio_from: 'clip.mp4', dir: 'pair' })).toMatchObject({ state: 'failed', code: 'invalid-input' })
})

it('aborts an active download on unload and leaves no partial file', async () => {
  const f = await fixture()
  const started = Promise.withResolvers<undefined>()
  const host = await storage({ '/out/1': (response) => { response.writeHead(200); response.write('partial'); started.resolve(undefined) } })
  f.client.job.mockResolvedValue(job('done', [{ ref: ref('out-1'), type: 'image' }]))
  f.client.media.mockResolvedValue([{ ref: ref('out-1'), url: host.link('/out/1'), expires_at: 1, kind: 'image' }])
  const pending = f.save({ job_id: 'job-1' })
  await started.promise
  await f.fiber.dispose()
  expect(await pending).toMatchObject({ state: 'failed', files: [{ index: 1, code: 'unavailable' }] })
  expect(await readdir(join(f.cwd, folder))).toEqual([])
})

it('names the image default model and reports the quoted model, and lists the models of every operation', async () => {
  const gate = { confirm: vi.fn().mockResolvedValue({ go: true, asked: false }) }
  const f = await fixture(gate)
  f.client.models.mockResolvedValue({ image: MODELS.image, upscale: {}, erase: {},
    video: { models: [{ id: 'seedance-2.0', price: { unit: 'second', yuan_per_unit: 1, basis: '按秒' }, status: 'available' }] } })
  f.client.quote.mockResolvedValue({ fen: 45, yuan: '0.45', basis: '按张', model: 'gpt-image-2.6' })
  f.client.submit.mockResolvedValue(receipt('job-9', 'cover'))
  expect(await f.call('image_generate', { request_id: 'cover', items: [{ prompt: '海报底图' }] }))
    .toMatchObject({ state: 'submitted', jobs: [{ job_id: 'job-9', quoted: { yuan: '0.45', model: 'gpt-image-2.6', basis: '按张' } }] })
  expect(f.client.submit.mock.calls[0]![2]).toMatchObject({ model: 'gpt-image-2.6-sunburst' })
  expect(gate.confirm.mock.calls[0]![0]).toMatchObject({ reason: expect.stringContaining('gpt-image-2.6') as string })
  const listed = await f.call('generation_job', { action: 'models' })
  expect(listed).toMatchObject({ state: 'ok', image: { models: [{ id: 'gpt-image-2.6-sunburst' }, {}, {}] }, video: { models: [{ id: 'seedance-2.0' }] } })
  // The gateway's logical image model changes channels without asking, so it is not shown.
  expect(listed).not.toHaveProperty('image.logical')
})

it('sends an item\'s resolution with its ratio, and shows each image model\'s specs and the catalogue reading', async () => {
  const f = await fixture({ confirm: vi.fn().mockResolvedValue({ go: true, asked: false }) })
  const specs = [{ ratio: '9:16', resolution: '2K', size: '1152x2048', status: 'available' }]
  f.client.models.mockResolvedValue({ upscale: null, erase: null, video: { models: [] },
    image: { catalog: { read_at: '2026-12-08T09:00:00Z' }, models: [{ id: 'gpt-image-2.6-sunburst', ratios: ['9:16'], counts: [1], specs }] } })
  f.client.quote.mockResolvedValue({ fen: 20, basis: '按张', model: 'gpt-image-2.6-sunburst' })
  f.client.submit.mockResolvedValue(receipt('job-2k', 'tall'))
  expect(await f.call('image_generate', { request_id: 'tall', items: [{ prompt: '竖版海报', ratio: '9:16', resolution: '2K' }] }))
    .toMatchObject({ state: 'submitted', jobs: [{ job_id: 'job-2k' }] })
  expect(f.client.quote.mock.calls[0]![1]).toMatchObject({ ratio: '9:16', resolution: '2K', model: 'gpt-image-2.6-sunburst' })
  expect(f.client.submit.mock.calls[0]![2]).toMatchObject({ ratio: '9:16', resolution: '2K', model: 'gpt-image-2.6-sunburst' })
  expect(await f.call('generation_job', { action: 'models' })).toMatchObject({ state: 'ok',
    image: { catalog: { read_at: '2026-12-08T09:00:00Z' }, models: [{ id: 'gpt-image-2.6-sunburst', specs }] } })
})

it('reuses the upload of identical bytes when a call is repeated after an uncertain result', async () => {
  const f = await fixture({ confirm: vi.fn().mockResolvedValue({ go: true, asked: false }) })
  await writeFile(join(f.cwd, 'face.png'), 'png-bytes')
  f.client.upload.mockResolvedValue(ref('gi_aaaaaaaaaaaaaaaaaaaaaaaa'))
  f.client.quote.mockResolvedValue({ fen: 10, basis: '按张' })
  f.client.submit.mockRejectedValueOnce(new MuseGenerationError('uncertain')).mockResolvedValueOnce(receipt('job-5', 'hero'))
  const args = { request_id: 'hero', items: [{ prompt: '主角', files: ['face.png'] }] }
  expect(await f.callAs('image_generate', args)).toMatchObject({ state: 'uncertain', accepted: 0, uncertain: [1], jobs: [{ code: 'uncertain' }] })
  expect(await f.callAs('image_generate', args)).toMatchObject({ state: 'submitted', jobs: [{ job_id: 'job-5' }] })
  expect(f.client.upload).toHaveBeenCalledTimes(1)
  expect(f.client.submit.mock.calls[1]![2]).toEqual(f.client.submit.mock.calls[0]![2])
})

it('refuses request keys and file links the gateway would not accept, before any upload', async () => {
  const f = await fixture({ confirm: vi.fn().mockResolvedValue({ go: true, asked: false }) })
  for (const requestId of ['ep1.shot3', 'x'.repeat(61)]) {
    expect(await f.callAs('image_generate', { request_id: requestId, items: [{ prompt: 'a' }] })).toMatchObject({ code: 'invalid-input' })
  }
  const outside = await mkdtemp(join(tmpdir(), 'muse-generation-outside-')); roots.push(outside)
  await writeFile(join(outside, 'secret.png'), 'outside')
  await symlink(join(outside, 'secret.png'), join(f.cwd, 'linked.png'))
  expect(await f.callAs('image_generate', { request_id: 'linked', items: [{ prompt: 'a', files: ['linked.png'] }] }))
    .toMatchObject({ code: 'invalid-input' })
  for (const name of ['video_upscale', 'subtitle_erase']) {
    expect(JSON.stringify(f.ctx.tools.schemas().find(row => row.name === name))).not.toContain('"model"')
  }
  expect(f.client.upload).not.toHaveBeenCalled()
})

it('names one gpt-image model per item for its quote, the money card and its submission, and leaves another model to the agent', async () => {
  const gate = { confirm: vi.fn().mockResolvedValue({ go: true, asked: true }) }
  const f = await fixture(gate)
  f.client.quote.mockImplementation(async (_operation, body) => ({ fen: 60, basis: '按张', model: (body as { model?: string }).model }))
  f.client.submit.mockImplementation(async (_operation, key) => receipt(`job-${key}`, key))
  // The first channel failed in its latest call and is used anyway: a failure is reported, never passed to the next model.
  const [first, second] = MODELS.image.models
  const gemini = { id: 'gemini-3.1-flash-image', ratios: ['1:1'], counts: [1] }
  f.client.models.mockResolvedValue({ ...MODELS, image: { ...MODELS.image, models: [{ ...first!, status: 'failing' }, second!, gemini] } })
  const rule = '平时就用 gpt-image。没点名模型：每一项用网关出图通道顺序里第一个能用、支持这一项比例和张数的 gpt-image 模型（就是各项的 model）；它出错时不会自动换。'
    + '换不换别的模型由你判断：比原来的贵就先问对方，对方同意再换；换了就在回复里说清这次用的是哪个模型、多少钱。'
  expect(await f.call('image_generate', { quote: true, items: [{ prompt: 'a', ratio: '3:4', count: 2 }] }))
    .toMatchObject({ state: 'quote', items: [{ model: 'gpt-image-2.6-sunburst' }], model_rule: rule })
  f.client.quote.mockClear()
  expect(await f.call('image_generate', { request_id: 'pick', items: [{ prompt: 'a', ratio: '3:4', count: 2 }] }))
    .toMatchObject({ state: 'submitted', model_rule: rule })
  expect(f.client.quote.mock.calls[0]![1]).toMatchObject({ model: 'gpt-image-2.6-sunburst' })
  expect(f.client.submit.mock.calls[0]![2]).toMatchObject({ model: 'gpt-image-2.6-sunburst' })
  expect(gate.confirm.mock.calls[0]![0]).toMatchObject({ reason: '生图（gpt-image-2.6-sunburst），共 1 条，报价 ¥0.60。计价：按张。' })
  // Four images fit no gpt-image channel now: nothing is quoted or submitted, and the usable models come with their prices.
  f.client.models.mockResolvedValue({ ...MODELS, image: { ...MODELS.image, models: [{ ...first!, status: 'failing', counts: [1, 2] }, second!, gemini] } })
  f.client.quote.mockClear(); f.client.submit.mockClear(); gate.confirm.mockClear()
  const refused = await f.call('image_generate', { request_id: 'none', items: [{ prompt: 'b', count: 4 }] })
  expect(refused).toMatchObject({ state: 'failed', code: 'upstream-unavailable',
    reason: expect.stringContaining('现在没有能出这张图的 gpt-image 模型') as string,
    alternatives: [{ id: 'gpt-image-2.6-sunburst', price: { yuan_per_unit: 0.6 }, status: 'failing' },
      { id: 'gpt-image-2.5-sunburst', price: { unit: 'image', yuan_per_unit: 0.4 } }, { id: 'gemini-3.1-flash-image' }] })
  // A model without a price or a status is offered with what is known, with the ratios and counts it makes.
  expect((refused.alternatives as object[]).slice(1)).toEqual([{ id: 'gpt-image-2.5-sunburst', price: { unit: 'image', yuan_per_unit: 0.4 },
    ratios: [...GENERATION_RATIOS], counts: [1, 2] }, { id: 'gemini-3.1-flash-image', ratios: ['1:1'], counts: [1] }])
  expect(String(refused.guidance)).toContain('Whether to call again with one of them in model is your call: when it costs more than the model that failed, ask the person first')
  expect(String(refused.guidance)).toContain('tell the person in your reply which model you used and what it cost')
  expect(f.client.quote).not.toHaveBeenCalled()
  expect(f.client.submit).not.toHaveBeenCalled()
  expect(gate.confirm).not.toHaveBeenCalled()
  // With every image model out of service there is nothing to offer.
  f.client.models.mockResolvedValue({ ...MODELS, image: { models: MODELS.image.models.map(model => ({ ...model, unavailable: { reason: '供应商停用' } })) } })
  const bare = await f.call('image_generate', { quote: true, items: [{ prompt: 'c' }] })
  expect(bare).toMatchObject({ state: 'failed', code: 'upstream-unavailable' })
  expect(bare).not.toHaveProperty('alternatives')
  // A named model is sent as named, without reading the model list.
  f.client.models.mockClear()
  expect(await f.call('image_generate', { quote: true, model: 'gemini-3.1-flash-image', items: [{ prompt: 'd' }] }))
    .not.toHaveProperty('model_rule')
  expect(f.client.quote.mock.calls[0]![1]).toMatchObject({ model: 'gemini-3.1-flash-image' })
  expect(f.client.models).not.toHaveBeenCalled()
})

it('says in one line when the gateway changed image channels, what that means for the next images, and what the job cost', async () => {
  const f = await fixture({ confirm: vi.fn().mockResolvedValue({ go: true, asked: false }) }, { imageWaitMs: 2_000 })
  const switched: MuseGenerationJob = { job_id: brandString<MuseGenerationJobId>('job-7'), kind: 'image', state: 'done', model: 'gpt-image-2.5-sunburst',
    outputs: [{ ref: ref('go_aaaaaaaaaaaaaaaaaaaaaaaa_0'), type: 'image' }], cost: { fen: 40, yuan: '0.40', state: 'exact', basis: '按张' },
    attempts: [{ model: 'gpt-image-2.6-sunburst', error_kind: 'upstream_quota' }] }
  f.client.quote.mockResolvedValue({ fen: 45, basis: '按张', model: 'gpt-image-2.6-sunburst' })
  f.client.submit.mockResolvedValue(receipt('job-7', 'cover'))
  f.client.job.mockResolvedValueOnce({ ...switched, state: 'running', outputs: [] }).mockResolvedValue(switched)
  const made = await f.call('image_generate', { request_id: 'cover', items: [{ prompt: '海报底图' }] })
  expect(made).toMatchObject({ jobs: [{ job_id: 'job-7', result: { state: 'done', model: 'gpt-image-2.5-sunburst', notes: [
    '实际用 gpt-image-2.5-sunburst（原 gpt-image-2.6-sunburst 余额不足，harness 自动更换）',
    expect.stringContaining('generation_job models') as string, '本次花费 ¥0.40（按张），比报价 ¥0.45 少 ¥0.05'] } }] })
  expect(made.summary).toBe('共 1 条；受理 1 条，报价 ¥0.45；出完 1 条，花费 ¥0.40（这几条报价 ¥0.45）')
  expect((await f.call('generation_job', { action: 'get', job_id: 'job-7' })).notes).toHaveLength(3)
  f.client.job.mockResolvedValue({ ...switched, attempts: [{ model: 'gpt-image-2.6-sunburst', error_kind: 'timeout', possible_double_charge: true }] })
  expect((await f.call('generation_job', { action: 'get', job_id: 'job-7' })).notes)
    .toContain('实际用 gpt-image-2.5-sunburst（原 gpt-image-2.6-sunburst 超时，harness 自动更换，可能重复扣费）')
  const { attempts: _attempts, ...plain } = switched
  f.client.job.mockResolvedValue(plain)
  expect((await f.call('generation_job', { action: 'get', job_id: 'job-7' })).notes).toEqual(['本次花费 ¥0.40（按张）'])
  f.client.list.mockResolvedValue({ items: [switched, plain], next: null })
  const page = await f.call('generation_job', { action: 'list' })
  expect(page).toMatchObject({ items: [{ notes: expect.arrayContaining([expect.stringContaining('harness 自动更换') as string]) as string[] }, {}],
    shared_notes: [{ note: '本次花费 ¥0.40（按张）', rows: [1, 2] }] })
  expect((page.items as object[])[1]).not.toHaveProperty('notes')
  // A job that ends with an older gateway's hint toward its logical model is returned without it.
  const hinted: MuseGenerationJob = { ...plain, state: 'failed', outputs: [],
    error: { kind: 'upstream_unavailable', text: '这个模型的供应商暂时不可用', hint: 'muse-image' } }
  f.client.submit.mockResolvedValue(receipt('job-7', 'hinted'))
  f.client.job.mockResolvedValue(hinted)
  const failed = await f.call('image_generate', { request_id: 'hinted', items: [{ prompt: '海报底图' }] })
  expect(failed).toMatchObject({ jobs: [{ result: { state: 'failed', error: { kind: 'upstream_unavailable', text: '这个模型的供应商暂时不可用' } } }] })
  expect(JSON.stringify((failed.jobs as Array<{ result: { error: object } }>)[0]!.result.error)).not.toContain('"hint"')
})

it('saves the images done within the wait into dir in the same call, and reports a save that wrote nothing on its item', async () => {
  const f = await fixture({ confirm: vi.fn().mockResolvedValue({ go: true, asked: false }) }, { imageWaitMs: 2_000 })
  const png = Buffer.from('png bytes'), host = await storage({ '/out/1': bytes(png) })
  const done: MuseGenerationJob = { job_id: brandString<MuseGenerationJobId>('job-1'), kind: 'image', state: 'done',
    model: 'gemini-3.1-flash-image', outputs: [{ ref: ref('out-1'), type: 'image' }] }
  const failed: MuseGenerationJob = { job_id: brandString<MuseGenerationJobId>('job-2'), kind: 'image', state: 'failed', outputs: [],
    error: { kind: 'upstream_unavailable', text: '出图渠道都不可用' } }
  f.client.quote.mockResolvedValue({ fen: 9, basis: '按张' })
  f.client.submit.mockImplementation(async (_kind, key) => receipt(key.endsWith('-2') ? 'job-2' : 'job-1', key))
  f.client.job.mockImplementation(async id => (id === 'job-2' ? failed : done))
  f.client.media.mockResolvedValue([{ ref: ref('out-1'), url: host.link('/out/1'), expires_at: 1, kind: 'image', mime: 'image/png' }])
  const made = await f.callAs('image_generate', { request_id: 'poster', dir: 'posters', items: [{ prompt: '竖版海报', ratio: '9:16' }, { prompt: '横版海报' }] })
  expect(made).toMatchObject({ jobs: [{ job_id: 'job-1', result: { state: 'done', saved: [{ index: 1, ref: 'out-1', path: 'posters/job-1/1.png' }] } },
    { job_id: 'job-2', result: { state: 'failed' } }] })
  expect((made.jobs as Array<{ result: object }>)[1]!.result).not.toHaveProperty('saved')
  expect(String(made.guidance)).toContain('result.saved')
  expect(await readFile(join(f.cwd, 'posters/job-1/1.png'))).toEqual(png)
  const outside = await f.callAs('image_generate', { request_id: 'outside', dir: '../elsewhere', items: [{ prompt: '竖版海报' }] })
  expect(outside).toMatchObject({ state: 'submitted', jobs: [{ job_id: 'job-1', result: { state: 'done',
    save_failed: { code: 'invalid-input', reason: '只能保存到当前工作目录里。' } } }] })
  expect(await f.callAs('image_generate', { request_id: 'plain', items: [{ prompt: '竖版海报' }] })).not.toHaveProperty('jobs.0.result.saved')
  f.client.job.mockResolvedValueOnce(done).mockRejectedValueOnce(new MuseGenerationError('unavailable'))
  const unread = await f.callAs('image_generate', { request_id: 'unread', dir: 'posters', items: [{ prompt: '竖版海报' }] })
  expect(unread).toMatchObject({ jobs: [{ result: { state: 'done', save_failed: { code: 'unavailable' } } }] })
  expect(unread).not.toHaveProperty('jobs.0.result.save_failed.reason')
  // A stop while saving keeps the receipts and reports nothing about the save.
  f.client.media.mockImplementation(async (_refs, signal) => await new Promise<never>((_resolve, reject) => {
    signal?.addEventListener('abort', () => { reject(new Error('stopped')) })
  }))
  const stop = new AbortController(), calls = f.client.media.mock.calls.length
  const pending = f.raw('image_generate', { request_id: 'stopped', dir: 'later', items: [{ prompt: '竖版海报' }] }, stop.signal, true)
  await vi.waitFor(() => { expect(f.client.media.mock.calls.length).toBeGreaterThan(calls) })
  stop.abort()
  const stopped = await pending as { isError: boolean; content: Array<{ text: string }> }
  expect(stopped.isError).toBe(true)
  expect(stopped.content[0]!.text).toContain('job-1')
  expect(stopped.content[0]!.text).not.toContain('"saved"')
})

it('says which items have nothing in dir yet when they had not finished within the wait', async () => {
  const f = await fixture({ confirm: vi.fn().mockResolvedValue({ go: true, asked: false }) }, { imageWaitMs: 50 })
  const running: MuseGenerationJob = { job_id: brandString<MuseGenerationJobId>('job-1'), kind: 'image', state: 'running', outputs: [] }
  f.client.quote.mockResolvedValue({ fen: 9, basis: '按张' })
  f.client.submit.mockImplementation(async (_kind, key) => receipt(key.endsWith('-2') ? 'job-2' : 'job-1', key))
  f.client.job.mockResolvedValue(running)
  const made = await f.callAs('image_generate', { request_id: 'wash', dir: '洗图', items: [{ prompt: '高清修复 1' }, { prompt: '高清修复 2' }] })
  expect(made).toMatchObject({ state: 'submitted', unsaved: [1, 2], jobs: [{ job_id: 'job-1' }, { job_id: 'job-2' }] })
  expect(String(made.guidance)).toContain('Items in unsaved had not finished within the wait, so nothing of them is in dir yet')
  expect(String(made.guidance)).toContain('Items that had not finished are saved later with generation_job save.')
  // Without dir nothing is promised in a folder, so nothing is listed as unsaved.
  expect(await f.callAs('image_generate', { request_id: 'plain', items: [{ prompt: '高清修复 1' }] })).not.toHaveProperty('unsaved')
})

it('says which channels a job that made nothing tried, keeps network breaks apart from timeouts, and how to redo it', async () => {
  const f = await fixture()
  const failed: MuseGenerationJob = { job_id: brandString<MuseGenerationJobId>('job-8'), kind: 'image', state: 'failed', model: 'gpt-image-2.5-sunburst',
    outputs: [], error: { kind: 'upstream_unavailable', text: '出图渠道都不可用' }, cost: { fen: 0, state: 'exact', basis: '没有出结果，没有扣费' },
    attempts: [{ model: 'gpt-image-2.6-sunburst', error_kind: 'upstream_quota' }, { model: 'gpt-image-2.5-sunburst', error_kind: 'network' }] }
  f.client.job.mockResolvedValueOnce(failed)
  expect((await f.call('generation_job', { action: 'get', job_id: 'job-8' })).notes).toEqual([
    '没有出图：试过 gpt-image-2.6-sunburst 余额不足、gpt-image-2.5-sunburst 网络中断，都没有出结果',
    '这个模型的渠道暂时不可用，没有自动换模型。对方点名要这个模型的话，换之前先问。不点名模型再出会用第一个能用的 gpt-image 模型，'
      + '卡片上写明模型和价钱；也可以在 model 里点名 generation_job models 列出的别的模型。'
      + '换不换别的模型由你判断：比原来的贵就先问对方，对方同意再换；换了就在回复里说清这次用的是哪个模型、多少钱',
    '同一个 request_id 原样再发只会读回这条记录，不会重出；要重出，换一个新的 request_id', '本次花费 ¥0.00（没有出结果，没有扣费）'])
  // An older gateway names its logical model in hint; that model changes channels without asking, so it is ruled out.
  const hinted: MuseGenerationJob = { ...failed, error: { kind: 'upstream_unavailable', text: '这个模型的供应商暂时不可用', hint: 'muse-image' } }
  f.client.job.mockResolvedValueOnce(hinted)
  const read = await f.call('generation_job', { action: 'get', job_id: 'job-8' })
  expect(read.notes).toContainEqual(expect.stringMatching(/；不要改用 muse-image，它会不问就换渠道$/u))
  // The job keeps its error's kind and text but not the hint, whether read, listed in full or listed as a short row.
  expect(read.job).toMatchObject({ error: { kind: 'upstream_unavailable', text: '这个模型的供应商暂时不可用' } })
  expect(JSON.stringify(read.job)).not.toContain('"hint"')
  for (const full of [true, false]) {
    f.client.list.mockResolvedValueOnce({ items: [hinted], next: null })
    const listed = await f.call('generation_job', { action: 'list', full })
    expect(listed.items).toMatchObject([{ error: { kind: 'upstream_unavailable', text: '这个模型的供应商暂时不可用' } }])
    expect(JSON.stringify(listed.items)).not.toContain('"hint"')
  }
  // Another failure kind, or a video whose channel was unavailable, gets no such note.
  for (const other of [{ ...failed, error: { kind: 'content', text: '内容没有通过审核' } }, { ...failed, kind: 'video' as const }]) {
    f.client.job.mockResolvedValueOnce(other)
    expect(JSON.stringify((await f.call('generation_job', { action: 'get', job_id: 'job-8' })).notes)).not.toContain('渠道暂时不可用')
  }
  f.client.job.mockResolvedValueOnce({ ...failed, attempts: [{ model: 'gpt-image-2.6-sunburst', error_kind: 'timeout', possible_double_charge: true }] })
  expect((await f.call('generation_job', { action: 'get', job_id: 'job-8' })).notes).toContain(
    '没有出图：试过 gpt-image-2.6-sunburst 超时，harness 自动换到 gpt-image-2.5-sunburst 后也没有出结果；其中 1 次超时的尝试可能已扣费')
  const { error: _error, cost: _cost, ...open } = failed
  f.client.job.mockResolvedValueOnce({ ...open, state: 'running', attempts: [{ model: 'gpt-image-2.6-sunburst', error_kind: 'upstream_quota' }] })
  expect((await f.call('generation_job', { action: 'get', job_id: 'job-8' })).notes)
    .toEqual(['正在用 gpt-image-2.5-sunburst（原 gpt-image-2.6-sunburst 余额不足，harness 自动更换）'])
})

it('names the model an image call without one uses now, the family order and the failing models when models are listed', async () => {
  const f = await fixture()
  f.client.models.mockResolvedValue({ upscale: null, erase: null,
    image: { logical: { id: 'muse-image', chain: ['gpt-image-2.6-sunburst', 'gpt-image-2.5-sunburst'], current: 'gpt-image-2.5-sunburst' },
      models: [{ id: 'gpt-image-2.6-sunburst', status: 'failing', last_error_kind: 'upstream_quota' }, { id: 'gpt-image-2.5-sunburst', status: 'available' }] },
    video: { models: [] } })
  const listed = await f.call('generation_job', { action: 'models' })
  expect(listed.notes).toEqual([
    '不点名模型的出图用 gpt-image 里第一个能用的模型，现在是 gpt-image-2.6-sunburst，顺序 gpt-image-2.6-sunburst → gpt-image-2.5-sunburst，'
      + '它出错时不会自动换；换不换别的模型由你判断：比原来的贵就先问对方，对方同意再换；换了就在回复里说清这次用的是哪个模型、多少钱',
    'gpt-image-2.6-sunburst 最近出错（余额不足）'])
  expect(listed).not.toHaveProperty('image.logical')
})

it('records the drama title written one way and never a folder name in its place', async () => {
  const f = await fixture({ confirm: vi.fn().mockResolvedValue({ go: true, asked: false }) })
  f.client.quote.mockResolvedValue({ fen: 10, basis: '按张' })
  f.client.submit.mockResolvedValue(receipt('job-8', 'title'))
  await f.callAs('image_generate', { request_id: 'title', project: ' 《盛夏　芬德拉》  ＥＰ ', items: [{ prompt: 'a' }] })
  expect(f.client.submit.mock.calls[0]![2]).toMatchObject({ project: '盛夏 芬德拉 EP' })
  await f.callAs('image_generate', { request_id: 'untitled', items: [{ prompt: 'a' }] })
  expect(f.client.submit.mock.calls[1]![2]).not.toHaveProperty('project')
  await f.callAs('image_generate', { request_id: 'marks', project: '《》', items: [{ prompt: 'a' }] })
  expect(f.client.submit.mock.calls[2]![2]).not.toHaveProperty('project')
  f.client.list.mockResolvedValue({ items: [], next: null })
  await f.call('generation_job', { action: 'list', project: '《盛夏芬德拉》' })
  expect(f.client.list.mock.calls[0]![0]).toEqual({ project: '盛夏芬德拉' })
})

it('records what an image is for and its episode, and refuses an episode outside 1–10000', async () => {
  const f = await fixture({ confirm: vi.fn().mockResolvedValue({ go: true, asked: false }) })
  f.client.quote.mockResolvedValue({ fen: 10, basis: '按张' })
  f.client.submit.mockResolvedValue(receipt('job-9', 'tags'))
  await f.call('image_generate', { request_id: 'tags', items: [{ prompt: '旧收音机', purpose: 'asset', episode: 3 }] })
  expect(f.client.submit.mock.calls[0]![2]).toMatchObject({ purpose: 'asset', episode: 3 })
  expect(await f.call('image_generate', { request_id: 'bad', items: [{ prompt: 'a', episode: 0 }] })).toMatchObject({ code: 'invalid-input' })
  expect(f.client.submit).toHaveBeenCalledTimes(1)
})

it('says with a quote whether submitting would ask on the money card and why', async () => {
  const preview = vi.fn(() => ({ card: true, why: '价格没有算出来，按大额处理，会在花钱卡上问主人。' }))
  const f = await fixture({ confirm: vi.fn(), preview })
  f.client.quote.mockResolvedValue({ fen: null, basis: '未定价' })
  expect(await f.call('subtitle_erase', { quote: true, source: 'out-1' })).toMatchObject({ state: 'quote', submitted: false, fen: null, will_ask_card: true,
    card_reason: '如果提交：价格没有算出来，按大额处理，会在花钱卡上问主人。' })
  expect(preview.mock.calls[0]).toEqual([expect.objectContaining({ fen: undefined })])
  const bare = await fixture()
  bare.client.quote.mockResolvedValue({ fen: 40, basis: '按张' })
  expect(await bare.call('image_generate', { quote: true, items: [{ prompt: 'a' }] })).toMatchObject({ will_ask_card: true,
    card_reason: '如果提交：这里没有主人的花钱规则，每次付费都要确认。' })
})

it('reads and saves several jobs at once, and lists short rows with notes shared by several rows given once', async () => {
  const f = await fixture()
  const made = (id: string, state: MuseGenerationJob['state']): MuseGenerationJob => ({ job_id: brandString<MuseGenerationJobId>(id), kind: 'image', state,
    model: 'gpt-image-2.5-sunburst', prompt: '雨夜里的旧火车站，远处有一盏昏黄的灯，站台上积着水，一个穿风衣的人背对镜头站着，手里提着一只旧皮箱，雨一直下',
    outputs: state === 'done' ? [{ ref: ref(`out-${id}`), type: 'image' }] : [], cost: { fen: 40, state: 'exact', basis: '按张' },
    attempts: [{ model: 'gpt-image-2.6-sunburst', error_kind: 'upstream_quota' }] })
  f.client.job.mockImplementation(async id => id === 'job-3' ? made(id, 'running') : made(id, 'done'))
  const read = await f.call('generation_job', { action: 'get', job_ids: ['job-1', 'job-2', 'job-3'] })
  expect(read).toMatchObject({ state: 'ok', summary: '3 个任务：完成 2，还在出 1', jobs: [
    { job_id: 'job-1', state: 'done', model: 'gpt-image-2.5-sunburst', refs: ['out-job-1'], cost_fen: 40, prompt: expect.stringMatching(/^雨夜里的旧火车站/u) as string },
    { job_id: 'job-2', refs: ['out-job-2'] }, { job_id: 'job-3', state: 'running', notes: ['正在用 gpt-image-2.5-sunburst（原 gpt-image-2.6-sunburst 余额不足，harness 自动更换）'] }] })
  expect(read.shared_notes).toEqual(expect.arrayContaining([
    { note: '实际用 gpt-image-2.5-sunburst（原 gpt-image-2.6-sunburst 余额不足，harness 自动更换）', rows: [1, 2] },
    { note: '本次花费 ¥0.40（按张）', rows: [1, 2, 3] }]))
  expect(Array.from(String((read.jobs as Array<{ prompt: string }>)[0]?.prompt))).toHaveLength(40)
  expect(JSON.stringify(read)).not.toContain('attempts')
  expect(await f.call('generation_job', { action: 'get', job_ids: ['job-1', 'job-2', 'job-3', 'job-4'] })).toMatchObject({ code: 'invalid-input' })
  const host = await storage({ '/out/1': bytes(Buffer.from('png bytes')) })
  f.client.media.mockResolvedValue([{ ref: ref('out-job-1'), url: host.link('/out/1'), expires_at: 1, kind: 'image', mime: 'image/png' }])
  const saved = await f.save({ job_ids: ['job-1', 'job-3'] })
  expect(saved).toMatchObject({ state: 'partial', summary: '2 个任务：1 个全部存好，共 1 个文件；1 个没存全', jobs: [
    { job_id: 'job-1', state: 'saved', files: [{ path: 'source/media/generated/job-1/1.png' }] }, { job_id: 'job-3', state: 'failed', code: 'not-ready' }] })
  expect(await f.save({ job_ids: ['job-1'], job_id: 'job-1' })).toMatchObject({ code: 'invalid-input' })
})

it('names this month\'s quota with the models, what a quote would leave of it, and what is left when it runs out', async () => {
  const f = await fixture()
  const quota = { month: '2026-11', limit_fen: 50_000, used_fen: 38_000, left_fen: 12_000, unpriced: 2, enforced: true, blocked: false,
    as_of: '2026-11-27T12:00:00.000Z', stale: false }
  f.client.quota.mockResolvedValue(quota)
  f.client.models.mockResolvedValue({ upscale: null, erase: null, image: { models: [] }, video: { models: [] } })
  const models = await f.call('generation_job', { action: 'models' })
  expect(models).toMatchObject({ quota: { left_fen: 12_000 },
    notes: [NO_DEFAULT, '本月生成额度还剩约 ¥120.00（共 ¥500.00，已用约 ¥380.00，最近一两分钟的花费可能还没算进去）；另有 2 次未定价'] })
  f.client.quote.mockResolvedValue({ fen: 13_000, basis: '按秒' })
  expect(await f.call('video_upscale', { quote: true, source: 'out-1' })).toMatchObject({ quota: { left_fen: 12_000, after_fen: -1000,
    note: '报价超过本月剩余额度（约 ¥120.00），提交会被拒' } })
  f.client.quota.mockResolvedValue({ ...quota, enforced: false })
  expect(await f.call('video_upscale', { quote: true, source: 'out-1' })).not.toHaveProperty('quota')
  // Before quotas are enforced, and for a person without a quota, there is no quota information to show.
  const silences = [{ ...quota, enforced: false }, { ...quota, enforced: null },
    { ...quota, limit_fen: null, used_fen: null, left_fen: null, enforced: false }]
  for (const silent of silences) {
    f.client.quota.mockResolvedValue(silent)
    const listed = await f.call('generation_job', { action: 'models' })
    expect(listed).not.toHaveProperty('quota')
    expect(listed.notes).toEqual([NO_DEFAULT])
  }
  f.client.quota.mockResolvedValue({ ...quota, blocked: true, reason: '组长已停用' })
  expect((await f.call('generation_job', { action: 'models' })).notes).toEqual([NO_DEFAULT,
    '本月生成额度还剩约 ¥120.00（共 ¥500.00，已用约 ¥380.00，最近一两分钟的花费可能还没算进去）；另有 2 次未定价；现在已停用：组长已停用'])
  f.client.quota.mockRejectedValue(new MuseGenerationError('unavailable'))
  expect(await f.call('generation_job', { action: 'models' })).not.toHaveProperty('quota')
  const gate = { confirm: vi.fn().mockResolvedValue({ go: true }) }
  const spender = await fixture(gate)
  spender.client.quote.mockResolvedValue({ fen: 40, basis: '按张' })
  spender.client.submit.mockRejectedValue(new MuseGenerationError('quota-exhausted', '本月额度已用完', undefined, undefined, undefined, { limit_fen: 50_000, left_fen: 0 }))
  expect(await spender.call('image_generate', { request_id: 'q', items: [{ prompt: 'a' }] })).toMatchObject({ state: 'failed',
    jobs: [{ code: 'quota-exhausted', quota_limit_fen: 50_000, quota_left_fen: 0 }] })
  // The money ledger names what is left and what the call needed, without a monthly limit.
  spender.client.submit.mockRejectedValue(new MuseGenerationError('quota-exhausted', '这一单要 ¥0.40，你只剩 ¥0.10；找组长 王五 加', undefined, undefined, undefined, { left_fen: 10, need_fen: 40 }))
  const ledger = await spender.call('image_generate', { request_id: 'r', items: [{ prompt: 'a' }] })
  expect(ledger).toMatchObject({ state: 'failed', jobs: [{ code: 'quota-exhausted', reason: '这一单要 ¥0.40，你只剩 ¥0.10；找组长 王五 加', quota_left_fen: 10, quota_need_fen: 40 }] })
  expect(JSON.stringify(ledger)).not.toContain('quota_limit_fen')
})

it('names the 剧变 connector for video and leaves the video models out while this Host makes no video', async () => {
  const f = await fixture(undefined, { noVideo: true })
  f.client.models.mockResolvedValue({ upscale: { resolutions: ['1080p'] }, erase: null,
    image: { models: [{ id: 'gpt-image-2.5-sunburst', status: 'available' }] },
    video: { models: [{ id: 'seedance-2.0', status: 'failing', last_error_kind: 'upstream_quota' }] } })
  const models = await f.call('generation_job', { action: 'models' })
  expect(models).not.toHaveProperty('video')
  expect(models).toMatchObject({ image: { models: [{ id: 'gpt-image-2.5-sunburst' }] }, upscale: { resolutions: ['1080p'] } })
  // Without a channel order the listed order counts, and a model listing no ratios or counts takes any.
  expect(models.notes).toEqual([
    `不点名模型的出图用 gpt-image 里第一个能用的模型，现在是 gpt-image-2.5-sunburst，顺序 gpt-image-2.5-sunburst，${NO_SWITCH}`,
    expect.stringMatching(/^这里不出视频；出视频用剧变连接器的视频工具（jubian_video/u) as string])
  expect(JSON.stringify(f.ctx.tools.schemas().find(tool => tool.name === 'image_generate'))).toContain('jubian_video')
  const withVideo = await fixture()
  withVideo.client.models.mockResolvedValue({ upscale: null, erase: null, image: { models: [] },
    video: { models: [{ id: 'seedance-2.0', status: 'failing', last_error_kind: 'upstream_quota' }] } })
  expect(await withVideo.call('generation_job', { action: 'models' })).toMatchObject({ video: { models: [{ id: 'seedance-2.0' }] },
    notes: [NO_DEFAULT, 'seedance-2.0 最近出错（余额不足）'] })
  expect(JSON.stringify(withVideo.ctx.tools.schemas().find(tool => tool.name === 'image_generate'))).not.toContain('jubian_video')
})

it('says plainly that a price is not known yet, asks as for a large amount, and names models the gateway does not run', async () => {
  const gate = { confirm: vi.fn().mockResolvedValue({ go: true, asked: true }) }
  const f = await fixture(gate)
  f.client.quote.mockResolvedValue({ fen: null, basis: 'MediaKit 字幕擦除，字幕擦除还没有定价（火山价格未核对）' })
  const quoted = await f.call('subtitle_erase', { quote: true, source: 'out-1' })
  expect(quoted).toMatchObject({ state: 'quote', fen: null,
    price_note: '这一笔的价格还没定（网关没有给出报价），不是免费：按大额处理，要主人在花钱卡上确认才会提交；完成后任务里的花费也可能仍写未定价' })
  f.client.submit.mockResolvedValue(receipt('job-9', 'erase-1'))
  const submitted = await f.call('subtitle_erase', { request_id: 'erase-1', source: 'out-1' })
  expect(gate.confirm.mock.calls[0]![0]).toMatchObject({ fen: undefined })
  expect(submitted).toMatchObject({ state: 'submitted', fen: null, summary: '共 1 条；受理 1 条，报价 未定价',
    price_note: expect.stringContaining('提交前已经请主人确认') as string })
  f.client.quote.mockResolvedValue({ fen: 7, basis: '按源视频每秒 1.25 分' })
  expect(await f.call('video_upscale', { quote: true, source: 'out-1' })).not.toHaveProperty('price_note')
  f.client.models.mockResolvedValue({ upscale: null, erase: null, video: { models: [] },
    image: { models: [{ id: 'gpt-image-2.6-sunburst', unavailable: { reason: '供应商停用这个模型' } }, { id: 'gpt-image-2.5-sunburst', status: 'available' }] } })
  expect((await f.call('generation_job', { action: 'models' })).notes).toEqual([
    `不点名模型的出图用 gpt-image 里第一个能用的模型，现在是 gpt-image-2.5-sunburst，顺序 gpt-image-2.5-sunburst，${NO_SWITCH}`,
    'gpt-image-2.6-sunburst 暂不可用：供应商停用这个模型'])
})

it('puts the price and how it is worked out on the money card, or the most it can cost when the gateway could not measure the source', async () => {
  const gate = { confirm: vi.fn().mockResolvedValue({ go: true, asked: true }) }
  const f = await fixture(gate)
  f.client.submit.mockResolvedValue(receipt('job-9', 'up-1'))
  f.client.quote.mockResolvedValue({ fen: 13, yuan: '0.13', cap_fen: 13, cap_yuan: '0.13', source_seconds: 10, model: 'mediakit-upscale',
    basis: 'MediaKit 画质提升，标准版 10 秒 × 每分钟 ¥0.75 × 系数 1（720p）' })
  expect(await f.call('video_upscale', { request_id: 'up-1', source: 'out-1' })).toMatchObject({ state: 'submitted', fen: 13 })
  expect(gate.confirm.mock.calls[0]![0]).toMatchObject({ fen: 13,
    reason: '画质提升（mediakit-upscale），共 1 条，按 10 秒计，报价 ¥0.13。计价：MediaKit 画质提升，标准版 10 秒 × 每分钟 ¥0.75 × 系数 1（720p）。' })
  const measured = await f.call('video_upscale', { quote: true, source: 'out-1' })
  expect(measured).toMatchObject({ fen: 13, items: [{ fen: 13, cap_fen: 13, source_seconds: 10 }] })
  expect(measured).not.toHaveProperty('cap_fen')

  const unmeasured = { fen: null, yuan: null, cap_fen: 38, cap_yuan: '0.38', model: 'mediakit-upscale',
    basis: 'MediaKit 画质提升，标准版每分钟 ¥0.75 × 系数 1；源视频时长没量出来，按最长 30 秒算上限，出片后按火山回报的时长结算' }
  f.client.quote.mockResolvedValue(unmeasured)
  const quoted = await f.call('video_upscale', { quote: true, source: 'out-1' })
  expect(quoted).toMatchObject({ state: 'quote', fen: null, cap_fen: 38, items: [{ fen: null, cap_fen: 38 }],
    price_note: '这一笔的价格要出完按实际用量算，不是免费；网关给了上限，最多 ¥0.38，花钱卡和确认门槛都按这个上限算' })
  expect(JSON.stringify(quoted['items'])).not.toContain('source_seconds')
  gate.confirm.mockClear()
  expect(await f.call('video_upscale', { request_id: 'up-2', source: 'out-1' })).toMatchObject({ state: 'submitted', fen: null,
    price_note: '这一笔的价格要出完按实际用量算，不是免费；网关给了上限，最多 ¥0.38，提交前已按这个上限过了花钱规则' })
  expect(gate.confirm.mock.calls[0]![0]).toMatchObject({ fen: 38,
    reason: `画质提升（mediakit-upscale），共 1 条，报价未定，最多 ¥0.38。计价：${unmeasured.basis}。` })

  // Items worked out on different bases leave the basis to each item, and an item with neither price nor cap leaves the call unpriced.
  f.client.quote.mockResolvedValueOnce({ fen: 40, basis: '按张' }).mockResolvedValueOnce({ fen: null, basis: '这个模型还没有估价用量' })
  gate.confirm.mockClear()
  await f.call('image_generate', { request_id: 'mixed', items: [{ prompt: 'a' }, { prompt: 'b' }] })
  expect(gate.confirm.mock.calls[0]![0]).toMatchObject({ fen: undefined, reason: '生图，共 2 条，报价 未定价。' })
})

it('reads a working-folder source\'s length, and for an upscale its frame rate, and sends them with the quote and the submission', { timeout: 60_000 }, async () => {
  const gate = { confirm: vi.fn().mockResolvedValue({ go: true, asked: true }) }
  const f = await fixture(gate)
  await writeFile(join(f.cwd, 'clip.mp4'), silent)
  f.client.upload.mockResolvedValue(ref('gu_clip'))
  f.client.quote.mockResolvedValue({ fen: 1, yuan: '0.01', source_seconds: 0.6, model: 'mediakit-upscale', basis: '按秒' })
  f.client.submit.mockResolvedValue(receipt('job-u', 'up-file'))
  expect(await f.callAs('video_upscale', { quote: true, file: 'clip.mp4' })).toMatchObject({ state: 'quote', items: [{ source_seconds: 0.6 }] })
  expect(f.client.quote.mock.calls[0]![1]).toEqual({ source: 'gu_clip', source_seconds: 0.6, source_fps: 5 })
  expect(await f.callAs('video_upscale', { request_id: 'up-file', file: 'clip.mp4', resolution: '1080p' })).toMatchObject({ state: 'submitted' })
  expect(f.client.submit.mock.calls[0]![2]).toEqual({ source: 'gu_clip', resolution: '1080p', source_seconds: 0.6, source_fps: 5 })
  expect(gate.confirm.mock.calls[0]![0]).toMatchObject({ reason: '画质提升（mediakit-upscale），共 1 条，按 0.6 秒计，报价 ¥0.01。计价：按秒。' })
  // An erase is priced by length alone, and the gateway measures a result ref itself.
  const region = { x: 0, y: 0.8, w: 1, h: 0.2 }
  await f.callAs('subtitle_erase', { quote: true, file: 'clip.mp4', region })
  expect(f.client.quote.mock.calls[2]![1]).toEqual({ source: 'gu_clip', region, source_seconds: 0.6 })
  await f.callAs('video_upscale', { quote: true, source: 'out-1' })
  expect(f.client.quote.mock.calls[3]![1]).toEqual({ source: 'out-1' })
})

it('leaves the length to the gateway when FFprobe cannot read the file, and passes on the refusal when neither side can', { timeout: 60_000 }, async () => {
  const gate = { confirm: vi.fn().mockResolvedValue({ go: true, asked: true }) }
  const f = await fixture(gate)
  await writeFile(join(f.cwd, 'broken.mp4'), 'not a video')
  f.client.upload.mockResolvedValue(ref('gu_broken'))
  f.client.quote.mockResolvedValue({ fen: 1, basis: '按秒' })
  await f.callAs('video_upscale', { quote: true, file: 'broken.mp4' })
  expect(f.client.quote.mock.calls[0]![1]).toEqual({ source: 'gu_broken' })
  f.client.quote.mockRejectedValue(new MuseGenerationError('source-length-unknown', '量不出这段视频的时长，换个文件试试'))
  const refused = await f.callAs('subtitle_erase', { request_id: 'erase-broken', file: 'broken.mp4' })
  expect(refused).toMatchObject({ state: 'failed', code: 'source-length-unknown', reason: '量不出这段视频的时长，换个文件试试' })
  expect(refused['guidance']).toContain('do not retry')
  expect(gate.confirm).not.toHaveBeenCalled()
  expect(f.client.submit).not.toHaveBeenCalled()
})

it('sends no length when FFprobe is missing or cannot be confined, or the Host runs no subprocesses', { timeout: 60_000 }, async () => {
  for (const setup of [{ ffprobePath: 'muse-no-such-ffprobe' }, { mode: 'workspace-write' as const }, { noSubprocess: true }]) {
    const f = await fixture({ confirm: vi.fn() }, setup)
    await writeFile(join(f.cwd, 'clip.mp4'), silent)
    f.client.upload.mockResolvedValue(ref('gu_clip'))
    f.client.quote.mockResolvedValue({ fen: 1, basis: '按秒' })
    expect(await f.callAs('video_upscale', { quote: true, file: 'clip.mp4' })).toMatchObject({ state: 'quote' })
    expect(f.client.quote.mock.calls[0]![1]).toEqual({ source: 'gu_clip' })
  }
})

it.skipIf(process.platform === 'win32')('takes each value FFprobe reports, the base frame rate when the average is 0/0, and nothing from a slow or unreadable report', { timeout: 60_000 }, async () => {
  const script = async (name: string, body: string) => {
    const path = join(media, name)
    await writeFile(path, `#!/bin/sh\n${body}\n`)
    await chmod(path, 0o755)
    return path
  }
  const reports: Array<[string, object]> = [
    ['{"format":{"duration":"N/A"},"streams":[{"avg_frame_rate":"0/0","r_frame_rate":"30000/1001"}]}', { source_fps: 29.97 }],
    ['{"streams":[{"r_frame_rate":"25/1"}]}', { source_fps: 25 }],
    ['{"format":{"duration":"0.0004"}}', {}]]
  const cases: Array<[Setup, object]> = [
    ...await Promise.all(reports.map(async ([report, fields], index): Promise<[Setup, object]> =>
      [{ ffprobePath: await script(`report-${index}.sh`, `echo '${report}'`) }, fields])),
    [{ ffprobePath: await script('text.sh', 'echo not-json') }, {}],
    [{ ffprobePath: await script('slow.sh', 'exec sleep 30'), commandTimeoutMs: 300 }, {}]]
  for (const [setup, fields] of cases) {
    const f = await fixture({ confirm: vi.fn() }, setup)
    await writeFile(join(f.cwd, 'clip.mp4'), silent)
    f.client.upload.mockResolvedValue(ref('gu_clip'))
    f.client.quote.mockResolvedValue({ fen: 1, basis: '按秒' })
    await f.callAs('video_upscale', { quote: true, file: 'clip.mp4' })
    expect(f.client.quote.mock.calls[0]![1]).toEqual({ source: 'gu_clip', ...fields })
  }
})

it('keeps reading jobs every poll interval when get is given wait_seconds, returning when they end or the longest wait runs out', async () => {
  const f = await fixture()
  const upscaled = { ...job('done', [{ ref: ref('out-9'), type: 'video' }]), kind: 'upscale' as const }
  f.client.job.mockResolvedValueOnce({ ...upscaled, state: 'queued', outputs: [] }).mockResolvedValueOnce({ ...upscaled, state: 'running', outputs: [] })
    .mockResolvedValue(upscaled)
  expect(await f.call('generation_job', { action: 'get', job_id: 'job-1', wait_seconds: 30 })).toMatchObject({ state: 'ok', job: { state: 'done' } })
  expect(f.client.job).toHaveBeenCalledTimes(3)

  // Several jobs are read until none is open; a job that cannot be read does not hold the wait.
  f.client.job.mockReset()
  let reads = 0
  f.client.job.mockImplementation(async (id) => {
    if (id === 'job-3') throw new MuseGenerationError('not-found')
    reads += 1
    return { ...upscaled, job_id: id, state: id === 'job-2' && reads < 4 ? 'running' : 'done' }
  })
  const several = await f.call('generation_job', { action: 'get', job_ids: ['job-1', 'job-2', 'job-3'], wait_seconds: 30 })
  expect(several['jobs']).toMatchObject([{ job_id: 'job-1', state: 'done' }, { job_id: 'job-2', state: 'done' }, { job_id: 'job-3', code: 'not-found' }])

  // The wait stops at jobWaitMs (1 s here) with the job still running, and without wait_seconds get reads once.
  f.client.job.mockReset()
  f.client.job.mockResolvedValue({ ...upscaled, state: 'running', outputs: [] })
  const started = Date.now()
  expect(await f.call('generation_job', { action: 'get', job_id: 'job-1', wait_seconds: 600 })).toMatchObject({ job: { state: 'running' } })
  expect(Date.now() - started).toBeLessThan(3_000)
  expect(f.client.job.mock.calls.length).toBeGreaterThan(2)
  f.client.job.mockClear()
  await f.call('generation_job', { action: 'get', job_id: 'job-1' })
  expect(f.client.job).toHaveBeenCalledTimes(1)
  expect(await f.call('generation_job', { action: 'get', job_id: 'job-1', wait_seconds: -1 }))
    .toMatchObject({ state: 'failed', code: 'invalid-input', reason: 'wait_seconds 要是 0 或更大的秒数。' })
})

it('keeps the receipts when the call is stopped while it waits for the images, and says a retry may meet an earlier charge', async () => {
  const f = await fixture({ confirm: vi.fn().mockResolvedValue({ go: true, asked: false }) }, { imageWaitMs: 5_000 })
  f.client.quote.mockResolvedValue({ fen: 40, basis: '按张' })
  f.client.submit.mockResolvedValue(receipt('job-1', 'pic'))
  f.client.job.mockResolvedValue({ ...job('running', []), kind: 'image' })
  const stop = new AbortController()
  const pending = f.raw('image_generate', { request_id: 'pic', items: [{ prompt: '雨夜' }] }, stop.signal)
  await vi.waitFor(() => { expect(f.client.job).toHaveBeenCalled() })
  stop.abort()
  const stopped = await pending as { isError: boolean; content: Array<{ text: string }> }
  expect(stopped.isError).toBe(true)
  expect(stopped.content[0]?.text).toContain('调用在提交或等待出图时被停止')
  expect(stopped.content[0]?.text).toContain('"job_id":"job-1"')
  expect(stopped.content[0]?.text).toContain('"request_id":"pic"')
  // A retry that meets the gateway's rate limit is refused in this call, which says nothing about an earlier charge.
  const limited = await fixture({ confirm: vi.fn().mockResolvedValue({ go: true, asked: false }) })
  limited.client.quote.mockResolvedValue({ fen: 40, basis: '按张' })
  limited.client.submit.mockRejectedValue(new MuseGenerationError('rate-limited', undefined, 60))
  const refused = await limited.call('image_generate', { request_id: 'pic', items: [{ prompt: '雨夜' }] })
  expect(refused).toMatchObject({ state: 'failed', not_submitted: [1], summary: '共 1 条；1 条这次没受理，这次没扣钱' })
  expect(String(refused.guidance)).toContain('never submit the same work under a new request_id')
})

it('marks an estimated cost as an estimate in short rows and in the call summary, held while the job is open and settled once it ends', async () => {
  const f = await fixture({ confirm: vi.fn().mockResolvedValue({ go: true, asked: false }) }, { imageWaitMs: 2_000 })
  const estimated: MuseGenerationJob = { job_id: brandString<MuseGenerationJobId>('job-3'), kind: 'image', state: 'done',
    outputs: [{ ref: ref('out-3'), type: 'image' }], cost: { fen: 40, state: 'estimated', basis: '按报价估算' } }
  f.client.list.mockResolvedValue({ items: [estimated], next: null })
  expect((await f.call('generation_job', { action: 'list' })).items).toEqual([expect.objectContaining({ cost_fen: 40, cost_state: 'estimated' })])
  f.client.quote.mockResolvedValue({ fen: 40, basis: '按张' })
  f.client.submit.mockResolvedValue(receipt('job-3', 'est'))
  f.client.job.mockResolvedValue(estimated)
  expect((await f.call('image_generate', { request_id: 'est', items: [{ prompt: 'a' }] })).summary)
    .toBe('共 1 条；受理 1 条，报价 ¥0.40；出完 1 条，花费 ¥0.40（这几条报价 ¥0.40）')
  expect((await f.call('generation_job', { action: 'get', job_id: 'job-3' })).notes).toEqual(['本次按估算结算 ¥0.40（按报价估算）'])
  f.client.job.mockResolvedValue({ ...estimated, state: 'running', outputs: [] })
  expect((await f.call('generation_job', { action: 'get', job_id: 'job-3' })).notes).toEqual(['本次冻结中 ¥0.40，还没结算（按报价估算）'])
})

it('returns checked native target IDs in short and full lists and single-job reads without submitting work', async () => {
  const f = await fixture()
  const target = { project_id: brandString<import('../src/generation-types.ts').MuseVideoProjectId>('pj_0000000000000001'),
    episode_id: brandString<import('../src/generation-types.ts').MuseVideoEpisodeId>('ep_0000000000000001'),
    shot_ids: [brandString<import('../src/generation-types.ts').MuseVideoShotId>('sh_0000000000000001')] }
  const job: MuseGenerationJob = { job_id: brandString<MuseGenerationJobId>('job-63'), kind: 'video', state: 'failed',
    outputs: [], project: '演示同名项目', episode: 1, clip_target: target, cost: { fen: 0, state: 'exact' } }
  f.client.job.mockResolvedValue(job)
  expect((await f.call('generation_job', { action: 'get', job_id: 'job-63' })).job).toMatchObject({ clip_target: target })
  for (const full of [false, true]) {
    f.client.list.mockResolvedValue({ items: [job], next: null })
    const listed = await f.call('generation_job', { action: 'list', full })
    expect(listed.items).toEqual([expect.objectContaining({ clip_target: target })])
  }
  const { clip_target: _target, ...legacy } = job
  f.client.list.mockResolvedValue({ items: [legacy], next: null })
  expect((await f.call('generation_job', { action: 'list' })).items).toEqual([expect.not.objectContaining({ clip_target: target })])
  expect(f.client.submit).not.toHaveBeenCalled()
  expect(f.client.quote).not.toHaveBeenCalled()
  expect(f.client.upload).not.toHaveBeenCalled()
})

it('M04 keeps video submission stages in compact tool rows', async () => {
  const f = await fixture()
  f.client.job.mockImplementation(async id => ({ job_id: id, kind: 'video', state: 'running',
    submission: 'tracking', outputs: [] }))
  const result = await f.call('generation_job', { action: 'get', job_ids: ['job-1', 'job-2'] })
  expect(result).toMatchObject({ jobs: [{ job_id: 'job-1', state: 'running', submission: 'tracking' },
    { job_id: 'job-2', state: 'running', submission: 'tracking' }] })
  expect(JSON.stringify(result)).not.toContain('supplier_task')
})

it('keeps provider receipt, progress and recording times in single, batch and listed jobs', async () => {
  const f = await fixture()
  const provider_observation = { phase: 'queued' as const, phase_recorded_at: 1_797_163_200_020, progress_recorded_at: 1_797_163_200_000 }
  const observed: MuseGenerationJob = { job_id: brandString<MuseGenerationJobId>('job-observed'), kind: 'video', state: 'running',
    submission: 'tracking', progress: 0.45, provider_observation, outputs: [] }
  f.client.job.mockResolvedValue(observed)
  f.client.list.mockResolvedValue({ items: [observed], next: null })
  const single = await f.call('generation_job', { action: 'get', job_id: 'job-observed' })
  expect(single.job).toEqual(observed)
  expect(single.notes).toEqual(['原单处理中 · 服务方排队（最近记录，非实时） · 阶段记录 2026-12-13 12:00:00.020Z · 上次进度 45%（12:00:00Z）'])
  const result = await f.call('generation_job', { action: 'get', job_ids: ['job-observed'] })
  const compact = { job_id: 'job-observed', kind: 'video', state: 'running', submission: 'tracking',
    progress: 0.45, provider_observation, notes: single.notes }
  expect(result.jobs).toEqual([compact])
  expect((await f.call('generation_job', { action: 'list' })).items).toEqual([compact])
  expect((await f.call('generation_job', { action: 'list', full: true })).items).toEqual([{ ...observed, notes: single.notes }])
  expect(f.client.quote).not.toHaveBeenCalled()
  expect(f.client.submit).not.toHaveBeenCalled()
})

it('separates a receipt, legacy progress, and historical facts on a finished job', async () => {
  const f = await fixture()
  const open: MuseGenerationJob = { job_id: brandString<MuseGenerationJobId>('job-progress'), kind: 'video', state: 'running', outputs: [] }
  const get = (fields: Partial<MuseGenerationJob>) => {
    f.client.job.mockResolvedValueOnce({ ...open, ...fields })
    return f.call('generation_job', { action: 'get', job_id: open.job_id })
  }
  expect((await get({ submission: 'submitting' })).notes).toEqual(['原单提交中，等待服务方回执 · 服务方阶段未核实 · 进度未核实'])
  expect((await get({ submission: 'tracking' })).notes).toEqual(['原单处理中 · 已取号 · 服务方阶段未核实 · 进度未核实'])
  expect((await get({ progress: 0 })).notes).toEqual(['原单处理中 · 服务方阶段未核实 · 上次进度 0%（时间未知）'])
  const history = { phase: 'running' as const, phase_recorded_at: 133 }
  const finished = await get({ state: 'done', progress: 0.2, provider_observation: history })
  expect(finished.job).toEqual({ ...open, state: 'done', progress: 0.2, provider_observation: history })
  expect(finished.notes).toEqual(['原单已完成 · 服务方阶段和进度仅为历史记录'])
  expect(f.client.job).toHaveBeenCalledTimes(4)
  expect(f.client.quote).not.toHaveBeenCalled()
  expect(f.client.submit).not.toHaveBeenCalled()
})

it('attributes video progress to a running phase only from its recorded millisecond onward', async () => {
  const f = await fixture()
  const at = Date.UTC(2026, 11, 13, 10, 22, 33, 20)
  const job_id = brandString<MuseGenerationJobId>('job-timed')
  const read = async (phase: 'queued' | 'running', time: number | undefined, progress: number | undefined, line: string) => {
    const provider_observation = { phase, phase_recorded_at: at, ...(time === undefined ? {} : { progress_recorded_at: time }) }
    const job: MuseGenerationJob = { job_id, kind: 'video', state: 'running', outputs: [], provider_observation,
      ...(progress === undefined ? {} : { progress }) }
    f.client.job.mockResolvedValueOnce(job)
    expect(await f.call('generation_job', { action: 'get', job_id })).toEqual({ state: 'ok', job, notes: [
      `原单处理中 · 服务方${phase === 'queued' ? '排队' : '运行'}（最近记录，非实时） · 阶段记录 2026-12-13 10:22:33.020Z · ${line}`,
    ] })
  }
  await read('queued', at, 0.451, '上次进度 45.1%（10:22:33.020Z）')
  await read('queued', at + 1, 0.451, '上次进度 45.1%（10:22:33.021Z）')
  await read('running', at - 1, 0.451, '上次进度 45.1%（10:22:33.019Z）')
  await read('running', at, 0, '进度 0%（10:22:33.020Z）')
  await read('running', at + 1, 0.451023, '进度 45.1%（10:22:33.021Z）')
  await read('running', at + 86_400_000, 1, '进度 100%（2026-12-14 10:22:33.020Z）')
  await read('running', undefined, 0.451, '上次进度 45.1%（时间未知）')
  await read('running', undefined, undefined, '进度未核实')
  expect(f.client.job).toHaveBeenCalledTimes(8)
})

it('shares equal video notes by visible row and leaves refused and unavailable jobs without readings', async () => {
  const f = await fixture()
  const row = (id: string): MuseGenerationJob => ({ job_id: brandString<MuseGenerationJobId>(id), kind: 'video',
    state: 'running', outputs: [], progress: 0.451, provider_observation: { phase: 'queued', phase_recorded_at: 0 } })
  const first = row('job-a'), last = row('job-c')
  const note = '原单处理中 · 服务方排队（最近记录，非实时） · 阶段记录 1970-01-01 00:00:00Z · 上次进度 45.1%（时间未知）'
  f.client.job.mockResolvedValueOnce(first).mockRejectedValueOnce(new MuseGenerationError('forbidden')).mockResolvedValueOnce(last)
  const batch = await f.call('generation_job', { action: 'get', job_ids: [first.job_id, 'job-b', last.job_id] })
  const compact = (job: MuseGenerationJob) => ({ job_id: job.job_id, kind: job.kind, state: job.state,
    progress: job.progress, provider_observation: job.provider_observation })
  expect(batch.jobs).toEqual([compact(first), { job_id: 'job-b', code: 'forbidden' }, compact(last)])
  expect(batch.shared_notes).toEqual([{ note, rows: [1, 3] }])
  f.client.list.mockResolvedValue({ items: [first, last], next: null })
  for (const full of [false, true]) {
    const page = await f.call('generation_job', { action: 'list', full })
    expect(page.items).toEqual(full ? [first, last] : [compact(first), compact(last)])
    expect(page.shared_notes).toEqual([{ note, rows: [1, 2] }])
  }
  for (const code of ['forbidden', 'unavailable'] as const) {
    f.client.job.mockRejectedValueOnce(new MuseGenerationError(code))
    const failure = await f.call('generation_job', { action: 'get', job_id: first.job_id })
    expect(failure).toEqual({ state: 'failed', code,
      guidance: 'The operation did not complete. Report this code without inventing a result.' })
  }
  expect(f.client.job).toHaveBeenCalledTimes(5)
  expect(f.client.list).toHaveBeenCalledTimes(2)
  expect(f.client.quote).not.toHaveBeenCalled()
  expect(f.client.submit).not.toHaveBeenCalled()
})

it('distinguishes a successful lookup from the video outcome and preserves image notes', async () => {
  const f = await fixture()
  const job_id = brandString<MuseGenerationJobId>('job-prior')
  const prior = { job_id, progress: 0.451, provider_observation: { phase: 'running' as const, phase_recorded_at: 100 }, outputs: [] }
  for (const [state, label] of [['queued', '本机待发'], ['failed', '原单已失败'], ['canceled', '原单已取消'], ['uncertain', '原单受理未确认']] as const) {
    const job: MuseGenerationJob = { ...prior, kind: 'video', state }
    f.client.job.mockResolvedValueOnce(job)
    const reply = await f.call('generation_job', { action: 'get', job_id })
    expect(reply).toMatchObject({ state: 'ok', job })
    expect(reply.notes).toContain(`${label} · 服务方阶段和进度仅为历史记录`)
    expect(JSON.stringify(reply.notes)).not.toContain('%')
  }
  f.client.job.mockResolvedValueOnce({ ...prior, kind: 'video', state: 'running', submission: 'submitting' })
  expect((await f.call('generation_job', { action: 'get', job_id })).notes)
    .toEqual(['原单提交中，等待服务方回执 · 服务方阶段和进度仅为历史记录'])
  f.client.job.mockResolvedValueOnce({ job_id, kind: 'video', state: 'queued', outputs: [] })
  expect((await f.call('generation_job', { action: 'get', job_id })).notes).toEqual(['本机待发 · 服务方阶段未核实 · 进度未核实'])
  f.client.job.mockResolvedValueOnce({ job_id, kind: 'video', state: 'done', outputs: [] })
  expect(await f.call('generation_job', { action: 'get', job_id })).not.toHaveProperty('notes')
  f.client.job.mockResolvedValueOnce({ ...prior, kind: 'image', state: 'running' })
  expect((await f.call('generation_job', { action: 'get', job_id })).notes).toEqual([expect.stringContaining('不保证实时')])
})

it('asks before changing media providers and keeps the existing spending confirmation when a person chooses Muse', async () => {
  const confirm = vi.fn(async () => ({ go: true, asked: true }))
  const { call, client } = await fixture({ confirm })
  client.quote.mockResolvedValue({ fen: 14, basis: 'MediaKit' })
  client.submit.mockRejectedValueOnce(new MuseGenerationError('mediakit-shared-capacity', '共享名额已满'))
    .mockResolvedValueOnce({ job_id: brandString<MuseGenerationJobId>('muse-job'), request_id: brandString<MuseGenerationRequestId>('media-1'), state: 'queued' })
  const args = { request_id: 'media-1', source: 'source-1' }
  const choice = await call('subtitle_erase', args)
  expect(JSON.stringify(choice)).toMatch(/mediakit-shared-capacity.*matching authorized source task/)
  expect(client.submit.mock.calls[0]?.[5]?.offerJubian).toBe(true)
  const queued = await call('subtitle_erase', { ...args, wait_for_muse: true })
  expect(queued.state).toBe('submitted')
  expect(client.submit.mock.calls[1]?.[5]?.offerJubian).toBeUndefined()
  expect(client.submit.mock.calls.map(entry => entry[1])).toEqual(['media-1', 'media-1'])
  expect(confirm).toHaveBeenCalledTimes(2)
})

it('reports media capacity without quoting, asking for payment or submitting', async () => {
  const confirm = vi.fn()
  const { call, client } = await fixture({ confirm })
  const capacity = { limit: 20, occupied: 20, confirmed: 20, available: 0, waiting: 3, own_waiting: 1,
    state: 'full' as const, sampled_at: '2026-12-02T00:00:00.000Z' }
  client.mediaCapacity.mockResolvedValue(capacity)
  expect(await call('generation_job', { action: 'capacity' })).toMatchObject({ state: 'ok', media_capacity: capacity })
  expect(client.submit).not.toHaveBeenCalled()
  expect(confirm).not.toHaveBeenCalled()
})
