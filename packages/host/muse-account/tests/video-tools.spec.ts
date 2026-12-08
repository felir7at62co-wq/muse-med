/** Video tools: each Bot's saved parameters, one money-card confirmation per batch, awaiting batches, resume and the end notice. */
import { randomUUID } from 'node:crypto'
import { mkdtemp, realpath, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Context } from '@deepseek-ai/cordis'
import { mountAgentLoopTestDependencies, mountAgentLoopTestHarness } from '@deepseek-ai/dsh-agent-loop-testkit'
import type { ApiSessionAgentResult } from '@deepseek-ai/dsh-api-session-controller'
import { brandString } from '@deepseek-ai/dsh-brand'
import { ToolCallId } from '@deepseek-ai/dsh-llm'
import { SessionId } from '@deepseek-ai/dsh-session'
import { executeToolFixture } from '@deepseek-ai/dsh-tool-testkit'
import { RemoteError } from '@deepseek-ai/dsh-typert-protocol'
import { afterEach, expect, it, vi } from 'vitest'
import { MuseGenerationClient, MuseGenerationError } from '../src/generation.ts'
import type { MuseGenerationSaver } from '../src/generation-tools.ts'
import type { MuseGenerationJobId, MuseGenerationRef, MusePortraitId } from '../src/generation-types.ts'
import { MuseVideoBatches, videoBatchId } from '../src/video-batch.ts'
import { writeMuseSession } from '../src/session.ts'
import { mountMuseVideoTools, tellInterruptedVideoBatches, videoBatchNotifier, videoSettingsToSave } from '../src/video-tools.ts'
import { videoGateway } from './video-gateway-fixture.ts'

const contexts: Context[] = [], roots: string[] = [], open: MuseVideoBatches[] = []
afterEach(async () => {
  await Promise.all(open.splice(0).map(async (batches) => { await batches.dispose() }))
  await Promise.all(contexts.splice(0).map(ctx => ctx.fiber.dispose()))
  await Promise.all(roots.splice(0).map(root => rm(root, { recursive: true, force: true })))
})

interface Setup {
  /** Leave DS Bot's spending service out; ordinary approval is then the only way to ask. */
  readonly noSpend?: boolean
  /** Leave DS Bot's Bot settings service out. */
  readonly noSettings?: boolean
  readonly saved?: object
  readonly decide?: Parameters<typeof videoGateway>[0]
  /** The generation tools' save, for saving whole batches. */
  readonly save?: MuseGenerationSaver
  /** Most episodes and shots of one batch; 3 and 8 when omitted. */
  readonly limits?: { readonly maxEpisodes: number; readonly maxShots: number }
}

async function fixture(setup: Setup = {}) {
  const cwd = await realpath(await mkdtemp(join(tmpdir(), 'muse-video-tools-'))); roots.push(cwd)
  const folder = join(cwd, '.batches')
  const ctx = new Context(); contexts.push(ctx)
  await mountAgentLoopTestDependencies(ctx)
  const spend = { ask: vi.fn().mockResolvedValue({ go: true }), confirm: vi.fn() }
  if (setup.noSpend !== true) ctx.provide('museSpend', spend)
  let stored: unknown = setup.saved
  const settings = { get: vi.fn(async () => stored),
    set: vi.fn(async (_session: string, _name: string, value: unknown) => { stored = value; return value }) }
  if (setup.noSettings !== true) ctx.provide('museBotSettings', settings)
  const gateway = videoGateway(setup.decide)
  const limits = setup.limits ?? { maxEpisodes: 3, maxShots: 8 }
  const batches = new MuseVideoBatches({ client: gateway.client, folder, ...limits, concurrency: 2, pollMs: 2,
    capFallbackPercent: 6, stoppedShownMs: 60_000, upload: vi.fn(), notify: videoBatchNotifier(ctx),
    detach: async (operation) => { await operation() }, warn: vi.fn() })
  open.push(batches)
  await batches.load()
  const fiber = ctx.plugin({ inject: ['tools'], apply: (scope: Context) => { mountMuseVideoTools(scope, batches, limits, setup.save) } })
  await fiber.await()
  const driver = await mountAgentLoopTestHarness(ctx)
  const agent = await driver.create(SessionId(`video-${randomUUID()}`), {}, { cwd })
  let next = 0
  const call = async (name: string, args: object, withAgent = true) => {
    const result = await executeToolFixture(ctx, { name, arguments: args, callId: ToolCallId(`video-${++next}`), signal: new AbortController().signal,
      ...(withAgent ? { agent } : {}) })
    return JSON.parse(JSON.stringify((result as { value: unknown }).value)) as Record<string, unknown> & { view?: Record<string, unknown> }
  }
  return { ctx, fiber, agent, driver, cwd, folder, batches, gateway, spend, settings, call, stored: () => stored }
}

const shots = (label: string, count: number, seconds?: number) => ({ episode: label,
  shots: Array.from({ length: count }, (_, index) => ({ shot: `${index + 1}`, prompt: `第${label}集第${index + 1}镜`,
    ...(seconds === undefined ? {} : { duration_sec: seconds }) })) })
const saved = { model: 'seedance-2.0', resolution: '720p', ratio: '9:16', seconds: 'script', saved_at: '2026-11-27T10:00:00.000Z' }
type Agent = Awaited<ReturnType<typeof fixture>>['agent']
/**
 * Batch notices a conversation received, in order, from its log. `turned` says a turn started after the notice arrived,
 * which a notice does in an idle conversation; this fixture has no model, so that turn ends in an error at once.
 */
const notices = (agent: Agent) => {
  const events = agent.session.ownEvents()
  return events.flatMap((event, index) => event.type !== 'agent/inbox/spliced' ? []
    : event.data.inserted.filter(message => message.source.kind === 'muse-video-batch').map(message => ({
      source: message.source, text: JSON.stringify(message.content),
      turned: events.slice(index + 1).some(later => later.type === 'turn/start') })))
}
const done = async (f: Awaited<ReturnType<typeof fixture>>, id: unknown) => {
  await vi.waitFor(async () => { expect((await f.call('video_batch', { action: 'get', batch_id: id })).view?.state).toMatch(/^(done|stopped)$/u) },
    { timeout: 5000, interval: 2 })
  return (await f.call('video_batch', { action: 'get', batch_id: id })).view
}

it('defers the three video tools and removes them on unload', async () => {
  const f = await fixture()
  expect(f.ctx.tools.schemas().map(row => [row.name, row.deferLoading])).toEqual([['video_settings', true], ['video_generate', true], ['video_batch', true]])
  await f.fiber.dispose()
  expect(f.ctx.tools.schemas()).toEqual([])
})

it('stops before a Bot\'s first batch without a model, with the models, their quality notes and prices, and spends nothing', async () => {
  const f = await fixture()
  const result = await f.call('video_generate', { episodes: [shots('1', 1, 5)] })
  expect(result).toMatchObject({ state: 'needs-model', models: [{ id: 'seedance-2.0', price: { yuan_per_unit: 1 }, status: 'available' }, { id: 'seedance-2.5' }] })
  expect(String(result.guidance)).toContain('Choose the model and resolution yourself from models by each one\'s quality note, measured stats, price per second and status, and resolution_note')
  expect(String(result.guidance)).toContain('save it as this Bot\'s default with video_settings set')
  expect(f.gateway.client.videoEstimate).not.toHaveBeenCalled()
  expect(f.spend.ask).not.toHaveBeenCalled()
  expect(f.gateway.client.submit).not.toHaveBeenCalled()
})

it('reads and saves this Bot\'s video settings against the model list, keeping fields left out, and takes no sound', async () => {
  const f = await fixture()
  expect(await f.call('video_settings', { action: 'get' })).toMatchObject({ state: 'ok', settings: null, models: [{ id: 'seedance-2.0' }, { id: 'seedance-2.5' }] })
  const first = await f.call('video_settings', { action: 'set', model: 'seedance-2.0', resolution: '720p', ratio: '9:16' })
  expect(first).toMatchObject({ state: 'saved', settings: { model: 'seedance-2.0', resolution: '720p', ratio: '9:16', seconds: 'script' } })
  expect(f.settings.set.mock.calls[0]!.slice(0, 2)).toEqual([f.agent.session.id, 'video'])
  expect(await f.call('video_settings', { action: 'set', model: 'seedance-2.0', seconds: 6 })).toMatchObject({ state: 'saved',
    settings: { model: 'seedance-2.0', resolution: '720p', ratio: '9:16', seconds: 6 } })
  expect(await f.call('video_settings', { action: 'get' })).toMatchObject({ settings: { seconds: 6, resolution: '720p' } })
  for (const args of [{ model: 'kling-9' }, { model: 'seedance-2.0', resolution: '4k' }, { model: 'seedance-2.0', seconds: 20 }, { resolution: '480p' }]) {
    expect(await f.call('video_settings', { action: 'set', ...args })).toMatchObject({ state: 'failed', code: 'invalid-input' })
  }
  expect(f.settings.set).toHaveBeenCalledTimes(2)
  for (const row of f.ctx.tools.schemas()) expect(JSON.stringify(row)).not.toContain('"audio":{')
})

it('refuses to save settings where no Bot speaks, and says the model and resolution can be passed on each call instead', async () => {
  const absent = await fixture({ noSettings: true })
  const refused = await absent.call('video_settings', { action: 'set', model: 'seedance-2.0' })
  expect(refused).toMatchObject({ state: 'failed', code: 'not-a-bot' })
  expect(String(refused.guidance)).toContain('on each video_generate call')
  expect(await absent.call('video_settings', { action: 'get' })).toMatchObject({ state: 'ok', settings: null })
  expect(await absent.call('video_generate', { quote: true, model: 'seedance-2.0', episodes: [shots('1', 1, 5)] }))
    .toMatchObject({ state: 'quoted', view: { params: { model: 'seedance-2.0', resolution: null } } })
  const plain = await fixture()
  plain.settings.set.mockRejectedValueOnce(Object.assign(new Error('not a Bot'), { code: 'bot/not-a-bot' }))
  expect(await plain.call('video_settings', { action: 'set', model: 'seedance-2.0' })).toMatchObject({ state: 'failed', code: 'not-a-bot' })
})

/**
 * A real generation client that reads `body` as the gateway's model list.
 * @param body - The gateway's `/api/muse/gen/models` answer.
 * @returns The client, signed in.
 */
async function listedBy(body: object) {
  const dir = await realpath(await mkdtemp(join(tmpdir(), 'muse-video-models-'))); roots.push(dir)
  const baseUrl = 'https://muse.test', sessionFile = join(dir, 'session.json')
  await writeMuseSession(sessionFile, { baseUrl, cookie: '__Host-muse=secret-session', username: 'alice' })
  return new MuseGenerationClient({ baseUrl, sessionFile, requestTimeoutMs: 2000, uploadTimeoutMs: 2000, portraitSubmitTimeoutMs: 2000,
    maxReplyBytes: 65_536, maxImageBytes: 16, maxVideoBytes: 1024, fetcher: async () => Response.json(body) })
}

// The gateway's list while every video model is closed: each one carries `status: "unavailable"` and the same reason.
const CLOSED_REASON = '视频生成暂不提供，请用剧变连接器'
const closedVideo = (open: readonly string[] = []) => ({ image: { models: [] }, upscale: null, erase: null, video: { models: [
  { id: 'seedance-2.0', resolutions: ['480p', '720p'], ratios: ['9:16', '16:9'], durations: [4, 15], audio: true },
  { id: 'seedance-2.5', resolutions: ['720p'], ratios: ['9:16'], durations: [4, 15], audio: true },
].map(entry => ({ ...entry, price: { unit: 'second', yuan_per_unit: 1, basis: '按秒' },
  ...(open.includes(entry.id) ? { status: 'available' } : { status: 'unavailable', reason: CLOSED_REASON }) })) } })

it('gives the gateway\'s reason when it runs no video model, and stops on a closed model before any estimate or charge', async () => {
  const f = await fixture({ saved })
  const client = await listedBy(closedVideo())
  f.gateway.client.models.mockImplementation(async signal => await client.models(signal))
  const read = await f.call('video_settings', { action: 'get' })
  expect(read).toMatchObject({ state: 'ok', video_unavailable: `网关现在没有能用的视频模型：${CLOSED_REASON}。`,
    models: [{ id: 'seedance-2.0', unavailable: { reason: CLOSED_REASON } }, { id: 'seedance-2.5', unavailable: { reason: CLOSED_REASON } }] })
  expect(String(read.guidance)).toContain('Tell the person that reason as written')
  expect(await f.call('video_settings', { action: 'set', model: 'seedance-2.0' })).toMatchObject({ state: 'failed', code: 'invalid-input',
    reason: `seedance-2.0 暂不可用：${CLOSED_REASON}。能用的：没有。` })
  const stopped = { state: 'model-unusable', reason: `seedance-2.0 暂不可用：${CLOSED_REASON}。能用的：没有。`, model: 'seedance-2.0',
    video_unavailable: `网关现在没有能用的视频模型：${CLOSED_REASON}。` }
  for (const args of [{ quote: true, episodes: [shots('1', 1, 5)] }, { episodes: [shots('1', 1, 5)] }]) {
    const result = await f.call('video_generate', args)
    expect(result).toMatchObject(stopped)
    expect(String(result.guidance)).toContain('Tell the person that reason as written')
  }
  const fresh = await fixture()
  fresh.gateway.client.models.mockImplementation(async signal => await client.models(signal))
  const asked = await fresh.call('video_generate', { episodes: [shots('1', 1, 5)] })
  expect(asked).toMatchObject({ state: 'needs-model', video_unavailable: `网关现在没有能用的视频模型：${CLOSED_REASON}。` })
  expect(String(asked.guidance)).toContain('do not choose or save a model until one can be used')
  for (const each of [f, fresh]) {
    expect(each.gateway.client.videoEstimate).not.toHaveBeenCalled()
    expect(each.gateway.client.submit).not.toHaveBeenCalled()
    expect(each.spend.ask).not.toHaveBeenCalled()
  }
  expect(f.settings.set).not.toHaveBeenCalled()
})

it('passes the gateway\'s quality note, remark and measurements on each video model, and its resolution remark, to the agent', async () => {
  const f = await fixture()
  const listed = closedVideo(['seedance-2.0', 'seedance-2.5'])
  const few = { window_days: 30, jobs: 3, done: 3, failed: 0, enough: false }
  const client = await listedBy({ ...listed, video: { resolution_note: '480p 便宜，是常用的', models: listed.video.models.map(entry => (entry.id === 'seedance-2.5'
    ? { ...entry, note: '审核较严，涉及真人形象容易被拒', quality: '现在效果最好', stats: few } : { ...entry, quality: '  效果不如 2.5  ' })) } })
  f.gateway.client.models.mockImplementation(async signal => await client.models(signal))
  expect(await f.call('video_settings', { action: 'get' })).toMatchObject({ state: 'ok', resolution_note: '480p 便宜，是常用的',
    models: [{ id: 'seedance-2.0', quality: '效果不如 2.5' }, { id: 'seedance-2.5', note: '审核较严，涉及真人形象容易被拒', quality: '现在效果最好', stats: few }] })
  // A call without a model stops with the same list and remark.
  expect(await f.call('video_generate', { quote: true, episodes: [shots('1', 1, 5)] })).toMatchObject({ state: 'needs-model',
    resolution_note: '480p 便宜，是常用的', models: [{ id: 'seedance-2.0' }, { id: 'seedance-2.5', stats: few }] })
  const description = f.ctx.tools.schemas().find(row => row.name === 'video_settings')?.description
  expect(description).toContain('quality note (how its results compare with the other models\')')
  expect(description).toContain('with enough false there are too few jobs to go by')
  expect(description).toContain('the gateway\'s note, such as stricter review of real faces')
  expect(f.ctx.tools.schemas().find(row => row.name === 'video_generate')?.description)
    .toContain('say in your reply in one sentence which one and why')
})

it('stops on a saved model that closed, never switches by itself, and goes on with the open model the agent names', async () => {
  const f = await fixture({ saved })
  const client = await listedBy(closedVideo(['seedance-2.5']))
  f.gateway.client.models.mockImplementation(async signal => await client.models(signal))
  const read = await f.call('video_settings', { action: 'get' })
  expect(read).toMatchObject({ state: 'ok', models: [{ id: 'seedance-2.0', unavailable: { reason: CLOSED_REASON } }, { id: 'seedance-2.5', status: 'available' }] })
  expect(read).not.toHaveProperty('video_unavailable')
  expect(read).not.toHaveProperty('guidance')
  const stopped = await f.call('video_generate', { episodes: [shots('1', 1, 5)] })
  expect(stopped).toMatchObject({ state: 'model-unusable', reason: `seedance-2.0 暂不可用：${CLOSED_REASON}。能用的：seedance-2.5。`,
    model: 'seedance-2.0', resolution: '720p', models: [{ id: 'seedance-2.0' }, { id: 'seedance-2.5', price: { unit: 'second', yuan_per_unit: 1 } }] })
  expect(stopped).not.toHaveProperty('video_unavailable')
  expect(String(stopped.guidance)).toContain('nothing was tried in its place')
  expect(String(stopped.guidance)).toContain('Call again with another one')
  expect(f.gateway.client.videoEstimate).not.toHaveBeenCalled()
  const quoted = await f.call('video_generate', { quote: true, model: 'seedance-2.5', episodes: [shots('1', 1, 5)] })
  expect(quoted).toMatchObject({ state: 'quoted', view: { params: { model: 'seedance-2.5', resolution: '720p', ratio: '9:16' } } })
  expect(await f.call('video_settings', { action: 'set', model: 'seedance-2.0' })).toMatchObject({ state: 'failed', code: 'invalid-input',
    reason: `seedance-2.0 暂不可用：${CLOSED_REASON}。能用的：seedance-2.5。` })
  expect(await f.call('video_settings', { action: 'set', model: 'seedance-2.5' })).toMatchObject({ state: 'saved' })
})

it('stops on a resolution the model does not offer, and refuses a model a quoted batch cannot start on', async () => {
  const f = await fixture({ saved: { ...saved, resolution: '1080p' } })
  expect(await f.call('video_generate', { episodes: [shots('1', 1, 5)] })).toMatchObject({ state: 'model-unusable',
    reason: 'seedance-2.0 没有 1080p，可选 480p、720p。' })
  expect(await f.call('video_generate', { quote: true, resolution: '480p', episodes: [shots('1', 1, 5)] }))
    .toMatchObject({ state: 'quoted', view: { params: { model: 'seedance-2.0', resolution: '480p' } } })
  const quoted = await f.call('video_generate', { quote: true, resolution: '720p', episodes: [shots('1', 1, 5)] })
  expect(await f.call('video_generate', { batch_id: quoted.batch_id, model: 'kling-9' })).toMatchObject({ state: 'failed', code: 'invalid-input',
    reason: '网关现在没有视频模型 kling-9。能用的：seedance-2.0、seedance-2.5。' })
  expect(f.spend.ask).not.toHaveBeenCalled()
  expect(f.gateway.client.submit).not.toHaveBeenCalled()
})

it('saves the person\'s pick with each saved choice the model also takes, and refuses what the model does not offer', () => {
  const models = [{ id: 'narrow', resolutions: ['480p'], ratios: ['9:16'], durations: [4, 8] },
    { id: 'open', status: 'available' as const }, { id: 'closed', unavailable: { reason: '维护中' } }]
  const before = { model: 'open', resolution: '720p', ratio: '16:9', seconds: 10, saved_at: 'x' }
  const time = expect.any(String) as string
  expect(videoSettingsToSave(models, before, { model: 'narrow' })).toEqual({ model: 'narrow', seconds: 'script', saved_at: time })
  expect(videoSettingsToSave(models, { ...before, resolution: '480p', ratio: '9:16', seconds: 6 }, { model: 'narrow' }))
    .toEqual({ model: 'narrow', resolution: '480p', ratio: '9:16', seconds: 6, saved_at: time })
  expect(videoSettingsToSave(models, { ...before, seconds: 'script' }, { model: 'open' }))
    .toEqual({ model: 'open', resolution: '720p', ratio: '16:9', seconds: 'script', saved_at: time })
  expect(videoSettingsToSave(models, before, { model: 'open' })).toMatchObject({ seconds: 10 })
  // What the person picks wins over what was saved.
  expect(videoSettingsToSave(models, before, { model: 'narrow', resolution: '480p', ratio: '9:16', seconds: 8 }))
    .toEqual({ model: 'narrow', resolution: '480p', ratio: '9:16', seconds: 8, saved_at: time })
  expect(videoSettingsToSave(models, before, { model: 'open', seconds: 'script' })).toMatchObject({ seconds: 'script' })
  // A value that is not saved video settings keeps nothing.
  expect(videoSettingsToSave(models, { model: 'open' }, { model: 'open' })).toEqual({ model: 'open', seconds: 'script', saved_at: time })
  expect(() => videoSettingsToSave(models, before, { model: 'closed' })).toThrow(expect.objectContaining({ code: 'invalid-input',
    reason: 'closed 暂不可用：维护中。能用的：narrow、open。' }))
  for (const [choice, reason] of [[{ model: 'kling-9' }, '网关现在没有视频模型 kling-9。能用的：narrow、open。'],
    [{ model: 'narrow', resolution: '1080p' }, 'narrow 没有 1080p，可选 480p。'], [{ model: 'narrow', ratio: '16:9' }, 'narrow 没有 16:9 画幅，可选 9:16。'],
    [{ model: 'open', ratio: '5:4' }, '画幅只能是 1:1、2:3、3:2、3:4、4:3、9:16、16:9、21:9。'],
    [{ model: 'narrow', seconds: 12 }, 'narrow 每镜 4–8 秒。'], [{ model: 'open', seconds: 0 }, '每镜秒数要在 0–60 秒之间，或按镜头脚本。'],
    [{ model: 'open', seconds: 61 }, '每镜秒数要在 0–60 秒之间，或按镜头脚本。']] as const) {
    expect(() => videoSettingsToSave(models, before, choice)).toThrow(expect.objectContaining({ code: 'invalid-input', reason }))
  }
})

it('tells the agent in plain words when the gateway\'s answer cannot be read', async () => {
  const f = await fixture()
  f.gateway.client.models.mockRejectedValue(new MuseGenerationError('invalid-response'))
  const read = await f.call('video_settings', { action: 'get' })
  expect(read).toMatchObject({ state: 'failed', code: 'invalid-response' })
  expect(String(read.guidance)).toContain('Muse may need an update')
})

it('asks once on the money card for every batch, a free one included, and never through the limit rule', async () => {
  const f = await fixture({ saved, decide: () => ({ state: 'done', cost: { fen: 0, state: 'exact' } }) })
  f.gateway.client.videoEstimate.mockImplementation(async items => ({ fen: 0, basis: '免费', items: items.map(() => ({ fen: 0, basis: '免费' })) }))
  const result = await f.call('video_generate', { project: '雨夜', episodes: [shots('1', 2, 5), shots('2', 1, 8)] })
  expect(result).toMatchObject({ state: 'started', view: { state: 'running', params: { model: 'seedance-2.0', resolution: '720p', ratio: '9:16' },
    estimate: { fen: 0, yuan: '0.00', state: 'estimated' }, totals: { episodes: 2, shots: 3, seconds: 18 } } })
  expect(String(result.guidance)).toContain('video_batch get')
  expect(f.spend.ask).toHaveBeenCalledTimes(1)
  expect(f.spend.confirm).not.toHaveBeenCalled()
  const request = f.spend.ask.mock.calls[0]![0] as { tool: string; reason: string; nothing: string }
  expect([request.tool, request.nothing]).toEqual(['video_generate', '没有提交'])
  expect(request.reason.split('\n')).toEqual(['出片确认 · 雨夜', '第 1–2 集（2 集）· 镜头 3 个 · 总时长 18 秒',
    '参数 seedance-2.0 · 720p · 9:16', '报价 ¥0.00 · 花费上限 ¥0.00', '第 1 集 2 镜 10 秒 ¥0.00', '第 2 集 1 镜 8 秒 ¥0.00'])
  expect((await done(f, result.batch_id))?.state).toBe('done')
  expect(f.gateway.client.submit.mock.calls.every(call => call[3])).toBe(true)
  // Sound is the model's: no request carries it.
  expect(f.gateway.client.submit.mock.calls.some(call => 'audio' in call[2])).toBe(false)
})

it.each([500, 0, null])('pins the video quote %s while the actual tool waits for approval', async (confirmedFen) => {
  const f = await fixture({ saved })
  const entered = Promise.withResolvers<undefined>(), approval = Promise.withResolvers<{ go: boolean }>()
  let currentFen: number | null = confirmedFen
  f.gateway.client.videoEstimate.mockImplementation(async items => ({ fen: currentFen, basis: 'fixture price',
    items: items.map(() => ({ fen: currentFen, basis: 'fixture price' })) }))
  f.spend.ask.mockImplementation(async () => { entered.resolve(undefined); return await approval.promise })
  const accept = f.gateway.client.submit.getMockImplementation()
  if (accept === undefined) throw new Error('fixture has no submit implementation')
  f.gateway.client.submit.mockImplementation(async (...args) => {
    const body = args[2]
    const confirmed = 'expected_quote_fen' in body ? body.expected_quote_fen : undefined
    if (confirmed !== undefined && confirmed !== currentFen) throw new MuseGenerationError('request-conflict', '价格变了，请看一眼新的报价再确认')
    return await accept(...args)
  })
  const making = f.call('video_generate', { episodes: [shots('1', 1, 5)] })
  try {
    await entered.promise
    expect(f.gateway.client.submit).not.toHaveBeenCalled()
    currentFen = 700
    approval.resolve({ go: true })
    const result = await making
    const view = await done(f, result.batch_id)
    expect(view).toMatchObject({ state: 'stopped', stop: { reason: 'failed', text: '价格变了，请看一眼新的报价再确认' } })
    expect({ state: view?.state, stop: view?.stop }).toMatchInlineSnapshot(`
      {
        "state": "stopped",
        "stop": {
          "episode": "1",
          "reason": "failed",
          "shot": "1",
          "text": "价格变了，请看一眼新的报价再确认",
        },
      }
    `)
    expect(f.gateway.client.submit.mock.calls[0]![2]).toHaveProperty('expected_quote_fen', confirmedFen)
    expect(f.gateway.submitted).toHaveLength(0)
    expect(f.gateway.client.videoEstimate.mock.calls[0]![0][0]).not.toHaveProperty('expected_quote_fen')
  } finally { approval.resolve({ go: false }); await making }
})

it('sends a shot\'s video project place with its job and keeps it in the batch record', async () => {
  const f = await fixture({ saved, decide: () => ({ state: 'done', cost: { fen: 500, state: 'exact' } }) })
  const clip = { project_id: 'pj_0123456789abcdef', episode_id: 'ep_0123456789abcdef',
    shot_ids: ['sh_0123456789abcdea', 'sh_0123456789abcdeb'], replaces: 'cl_0123456789abcdef', ask: '第 3 集 · 镜头 5–6 · 慢一点' }
  const result = await f.call('video_generate', { project: '新婚夜替嫁', episodes: [{ episode: '3', shots: [{ shot: '5–6', prompt: '她侧身躲开', duration_sec: 7, clip }] }] })
  expect(result.state).toBe('started')
  expect((await done(f, result.batch_id))?.state).toBe('done')
  expect(f.gateway.client.submit.mock.calls[0]![2]).toMatchObject({ prompt: '她侧身躲开', duration_sec: 7, episode: 3, clip })
  const bad = await f.call('video_generate', { episodes: [{ episode: '3', shots: [{ shot: '7', prompt: '酒杯落地', duration_sec: 5, clip: { ...clip, shot_ids: ['7'] } }] }] })
  expect(bad).toMatchObject({ state: 'failed', code: 'invalid-input' })
  expect(String(bad.reason)).toContain('clip')
})

it('submits nothing and keeps no batch when the person does not confirm, and falls back to ordinary approval without DS Bot', async () => {
  const f = await fixture({ saved })
  f.spend.ask.mockResolvedValueOnce({ go: false, state: 'not-confirmed', reason: '没有得到确认，没有提交。' })
  expect(await f.call('video_generate', { episodes: [shots('1', 1, 5)] })).toEqual({ state: 'not-confirmed', reason: '没有得到确认，没有提交。',
    guidance: 'Nothing was submitted or charged, and no batch was kept. Call again with the same arguments once the person agrees.' })
  expect(f.gateway.client.submit).not.toHaveBeenCalled()
  expect(await f.call('video_batch', { action: 'list' })).toEqual({ state: 'ok', batches: [] })
  const bare = await fixture({ saved, noSpend: true })
  expect(await bare.call('video_generate', { episodes: [shots('1', 1, 5)] })).toMatchObject({ state: 'not-confirmed', reason: '这一批没有得到确认，没有提交。' })
  expect(bare.gateway.client.submit).not.toHaveBeenCalled()
})

it('takes shot lengths from the shot script, or the saved fixed seconds, and names a shot without one', async () => {
  const script = await fixture({ saved })
  const missing = await script.call('video_generate', { quote: true, episodes: [shots('1', 2)] })
  expect(missing).toMatchObject({ state: 'failed', code: 'invalid-input', reason: expect.stringContaining('「1」的「1」没有时长') as string })
  const fixed = await fixture({ saved: { ...saved, seconds: 6 } })
  expect(await fixed.call('video_generate', { quote: true, episodes: [shots('1', 2)] })).toMatchObject({ state: 'quoted', view: { totals: { seconds: 12 } } })
})

it('quotes an awaiting batch for the card, starts it once with the changes asked for, and refuses a second start', async () => {
  const f = await fixture({ saved })
  const quoted = await f.call('video_generate', { quote: true, batch_key: 'ep1-3', project: '雨夜', episodes: [shots('1', 1, 5), shots('2', 2, 5), shots('3', 1, 5)] })
  expect(quoted).toMatchObject({ state: 'quoted', view: { state: 'awaiting', estimate: { fen: 2000 }, totals: { episodes: 3, shots: 4 } } })
  expect(f.spend.ask).not.toHaveBeenCalled()
  expect(f.gateway.client.submit).not.toHaveBeenCalled()
  // The same key in this conversation names the same awaiting batch.
  expect((await f.call('video_generate', { quote: true, batch_key: 'ep1-3', episodes: [shots('1', 1, 5)] })).batch_id).toBe(quoted.batch_id)
  await f.call('video_generate', { quote: true, batch_key: 'ep1-3', project: '雨夜', episodes: [shots('1', 1, 5), shots('2', 2, 5), shots('3', 1, 5)] })
  expect((await f.call('video_batch', { action: 'list' })).batches).toMatchObject([{ batch_id: quoted.batch_id, state: 'awaiting' }])
  expect(String(quoted.guidance)).toContain('adding model, resolution, ratio, from_episode or to_episode only for what changed')
  const started = await f.call('video_generate', { batch_id: quoted.batch_id, from_episode: '2', model: 'seedance-2.5', resolution: '1080p', ratio: '16:9' })
  expect(started).toMatchObject({ state: 'started', view: { params: { model: 'seedance-2.5', resolution: '1080p', ratio: '16:9' }, totals: { episodes: 2, shots: 3 } } })
  expect((f.spend.ask.mock.calls[0]![0] as { reason: string }).reason.split('\n').slice(0, 3))
    .toEqual(['出片确认 · 雨夜', '第 2–3 集（2 集）· 镜头 3 个 · 总时长 15 秒', '参数 seedance-2.5 · 1080p · 16:9'])
  expect(await f.call('video_generate', { batch_id: quoted.batch_id })).toMatchObject({ state: 'failed', code: 'invalid-input' })
  expect(await f.call('video_generate', { quote: true, batch_key: 'ep1-3', episodes: [shots('1', 1, 5)] }))
    .toMatchObject({ state: 'failed', code: 'invalid-input' })
  for (const args of [{ batch_id: 'nope' }, { batch_id: quoted.batch_id, episodes: [shots('1', 1, 5)] }, {}, { episodes: [shots('1', 1, 5)], to_episode: '1' },
    { episodes: [shots('1', 1, 5)], batch_key: 'bad key' }]) {
    expect(await f.call('video_generate', args)).toMatchObject({ state: 'failed', code: 'invalid-input' })
  }
  expect(f.spend.ask).toHaveBeenCalledTimes(1)
})

it('reads, lists, stops and resumes batches, asking again only for a resume, and tells the conversation when a batch ends', async () => {
  let failOnce = true
  const f = await fixture({ saved, decide: (key) => {
    if (key.endsWith('-2') && failOnce) {
      failOnce = false
      return { state: 'failed', error: { kind: 'upstream', text: '额度不足', alternatives: [{ id: 'seedance-2.5', status: 'available' }] } }
    }
    return { state: 'done' }
  } })
  // A gateway with spending caps: each item may cost its estimate plus 10%.
  f.gateway.client.videoEstimate.mockImplementation(async (items) => {
    const priced = items.map(item => ({ fen: item.duration_sec * 100 * item.shots, cap_fen: item.duration_sec * 110 * item.shots, basis: '按秒' }))
    return { fen: priced.reduce((sum, item) => sum + item.fen, 0), basis: '按秒', items: priced }
  })
  const started = await f.call('video_generate', { project: '雨夜', episodes: [shots('1', 3, 5)] })
  expect((f.spend.ask.mock.calls[0]![0] as { reason: string }).reason.split('\n')).toContain('报价 ¥15.00 · 花费上限 ¥16.50')
  const stopped = await done(f, started.batch_id)
  expect(stopped).toMatchObject({ state: 'stopped', stop: { reason: 'failed', episode: '1', shot: '2', text: '额度不足', alternatives: [{ id: 'seedance-2.5' }] } })
  expect(await f.call('video_batch', { action: 'list' })).toMatchObject({ batches: [
    { batch_id: started.batch_id, stop: { alternatives: ['seedance-2.5'] } },
  ] })
  expect(await f.call('video_batch', { action: 'stop', batch_id: started.batch_id })).toMatchObject({
    state: 'ok', view: { state: 'stopped', stop: { reason: 'failed' } },
  })
  expect((await f.call('video_batch', { action: 'get', batch_id: started.batch_id, episode: '1' })).view).toMatchObject({ shots: [
    { shot: '1', state: 'done', outputs: [{ ref: `out-${String(started.batch_id)}-1` }] }, { shot: '2', state: 'failed' }, { shot: '3', state: 'queued' }] })
  // The idle conversation starts a turn with the notice instead of waiting for the person's next message.
  await vi.waitFor(() => { expect(notices(f.agent)).toMatchObject([{ turned: true }]) })
  const [notice] = notices(f.agent)
  expect(notice?.source).toMatchObject({ kind: 'muse-video-batch', form: 'notice' })
  expect(notice?.text).toContain(`视频批次 ${String(started.batch_id)}（雨夜）停了：出完 1/3 镜。原因：有镜头失败，第 1 集「2」：额度不足。`)
  const resumed = await f.call('video_batch', { action: 'resume', batch_id: started.batch_id, model: 'seedance-2.5' })
  expect(resumed).toMatchObject({ state: 'resumed', view: { state: 'running', params: { model: 'seedance-2.5', resolution: '720p' } } })
  expect((f.spend.ask.mock.calls[1]![0] as { reason: string }).reason.split('\n').slice(0, 4)).toEqual(['续出确认 · 雨夜',
    `批次 ${String(started.batch_id)} 接着出，其中 1 个镜头是重出失败的（这次重出 ¥5.00）`, '第 1 集（1 集）· 镜头 2 个 · 总时长 10 秒', '改动 模型 seedance-2.0 → seedance-2.5'])
  // The resume card shows the cap of what it sends again, like the start card.
  expect((f.spend.ask.mock.calls[1]![0] as { reason: string }).reason.split('\n')).toContain('报价 ¥10.00 · 花费上限 ¥11.00')
  expect((await done(f, started.batch_id))?.state).toBe('done')
  expect(f.gateway.client.submit.mock.calls.map(call => call[1].slice(String(started.batch_id).length))).toEqual(['-1', '-2', '-2-r1', '-3'])
  await vi.waitFor(() => { expect(notices(f.agent)).toMatchObject([{ turned: true }, { turned: true }]) })
  expect(await f.call('video_batch', { action: 'resume', batch_id: started.batch_id })).toMatchObject({ state: 'failed', code: 'invalid-input' })
  expect((await f.call('video_batch', { action: 'list' })).batches).toMatchObject([{ batch_id: started.batch_id, state: 'done', totals: { done: 3 } }])
  const quoted = await f.call('video_generate', { quote: true, episodes: [shots('1', 1, 5)] })
  expect(await f.call('video_batch', { action: 'stop', batch_id: quoted.batch_id })).toEqual({ state: 'dropped', batch_id: quoted.batch_id })
  expect(await f.call('video_batch', { action: 'get', batch_id: quoted.batch_id })).toMatchObject({ state: 'failed', code: 'not-found' })
  expect(await f.call('video_batch', { action: 'get' })).toMatchObject({ state: 'failed', code: 'invalid-input' })
  expect(f.spend.ask).toHaveBeenCalledTimes(2)
})

it('tells the idle conversation at once, in a turn of its own, when a shot fails while another is still being made', async () => {
  const alternatives = [{ id: 'seedance-2.5', price: { yuan_per_unit: 0.8 }, status: 'available' as const, quality: '现在效果最好',
    stats: { window_days: 30, jobs: 24, done: 21, failed: 3, enough: true, fail_rate: 0.125, content_rejected: 2, avg_cost_yuan: 3.6 } },
  { id: 'kling-3', price: { unit: 'second' as const, yuan_per_unit: null }, status: 'failing' as const,
    stats: { window_days: 30, jobs: 2, done: 1, failed: 1, enough: false } }]
  let release = false
  const f = await fixture({ saved, decide: key => key.endsWith('-1')
    ? { state: 'failed', error: { kind: 'upstream_unavailable', text: '供应商拒绝了这次请求', alternatives } }
    : release ? { state: 'done' } : undefined })
  const started = await f.call('video_generate', { project: '雨夜', episodes: [shots('1', 2, 5)] })
  expect(String(started.guidance)).toContain('starts a turn here if none is running: tell the person then, without waiting for their next message')
  await vi.waitFor(() => { expect(notices(f.agent)).toMatchObject([{ turned: true }]) })
  // Shot 2 is still being made: the person hears the reason and the other models now, not when the batch ends.
  expect((await f.call('video_batch', { action: 'get', batch_id: started.batch_id })).view?.state).toBe('running')
  expect(notices(f.agent)[0]?.text).toContain('停止提交新镜头：出完 0/2 镜，还有 1 镜已提交、在出，出完会再发一条通知。原因：有镜头失败，第 1 集「1」：供应商拒绝了这次请求。')
  expect(notices(f.agent)[0]?.text).toContain('网关提到的其他模型有 seedance-2.5（¥0.8；效果：现在效果最好；实测：近 30 天 24 单，失败 12.5%，审核拒 2 单）、'
    + 'kling-3（价格未知，也在出错；实测：近 30 天只有 2 单，太少，别当真）。'
    + '换不换由你按效果说明、实测数、价钱和状态判断，不会自动换：换就把选中的 model 给 video_batch resume，并在回复里一句话说清用了哪个、为什么')
  release = true
  await done(f, started.batch_id)
  await vi.waitFor(() => { expect(notices(f.agent)).toMatchObject([{ turned: true }, { turned: true }]) })
  expect(notices(f.agent)[1]?.text).toContain(`视频批次 ${String(started.batch_id)}（雨夜）停了：出完 1/2 镜。`)
})

it('says plainly that an uncertain shot may already have been charged and is read back on resume, never resubmitted', async () => {
  const f = await fixture({ saved })
  f.gateway.client.submit.mockRejectedValueOnce(new MuseGenerationError('uncertain'))
  const started = await f.call('video_generate', { episodes: [shots('1', 2, 5)] })
  expect(await done(f, started.batch_id)).toMatchObject({ state: 'stopped', totals: { uncertain: 1, possibly_charged: 1 } })
  const read = await f.call('video_batch', { action: 'get', batch_id: started.batch_id, episode: '1' })
  expect(read.view).toMatchObject({ shots: [{ shot: '1', state: 'uncertain', possibly_charged: true }, { shot: '2', state: 'queued' }] })
  expect(String(read.guidance)).toMatch(/^1 uncertain shot\(s\) may already have been charged.*only read back, never resubmitted/u)
  await vi.waitFor(() => { expect(notices(f.agent)).toHaveLength(1) })
  expect(notices(f.agent)[0]?.text).toContain('1 镜结果不确定，可能已扣费；它们只会用原编号原样再发去找回，不会重出。')
  expect(await f.call('video_batch', { action: 'resume', batch_id: started.batch_id })).toMatchObject({ state: 'resumed' })
  // The resume's money card names the shot read back and what it costs if the first request never arrived.
  expect(f.spend.ask).toHaveBeenLastCalledWith(expect.objectContaining({ reason: expect.stringContaining('另有 1 镜上次结果不确定') as string }))
  expect(await done(f, started.batch_id)).toMatchObject({ state: 'done', totals: { done: 2, possibly_charged: 0 } })
  expect((await f.call('video_batch', { action: 'get', batch_id: started.batch_id }))).not.toHaveProperty('guidance')
  expect(f.gateway.client.submit.mock.calls.map(call => call[1].slice(String(started.batch_id).length))).toEqual(['-1', '-1', '-2'])
})

it('confirms a readback-only resume even when there are no new shots to submit', async () => {
  const f = await fixture({ saved })
  f.gateway.client.submit.mockRejectedValueOnce(new MuseGenerationError('uncertain'))
  const started = await f.call('video_generate', { episodes: [shots('1', 1, 5)] })
  expect(await done(f, started.batch_id)).toMatchObject({ state: 'stopped', totals: { uncertain: 1 } })
  expect(await f.call('video_batch', { action: 'resume', batch_id: started.batch_id })).toMatchObject({ state: 'resumed' })
  const card = f.spend.ask.mock.calls.at(-1)?.[0] as { reason: string } | undefined
  expect(card?.reason).toContain('另有 1 镜上次结果不确定')
  expect(await done(f, started.batch_id)).toMatchObject({ state: 'done', totals: { done: 1 } })
  expect(f.gateway.client.submit.mock.calls.map(call => call[1])).toEqual([
    `${String(started.batch_id)}-1`, `${String(started.batch_id)}-1`,
  ])
})

it('shows the previous charge when seeking consent to retry a failed shot', async () => {
  const f = await fixture({ saved, decide: () => ({
    state: 'failed', error: { kind: 'upstream', text: 'Fixture job failed' }, cost: { fen: 250, state: 'exact' },
  }) })
  const started = await f.call('video_generate', { episodes: [shots('1', 1, 5)] })
  expect(await done(f, started.batch_id)).toMatchObject({ state: 'stopped', totals: { failed: 1 } })
  f.spend.ask.mockResolvedValueOnce({ go: false, reason: 'Retry declined' })
  expect(await f.call('video_batch', { action: 'resume', batch_id: started.batch_id })).toMatchObject({
    state: 'not-confirmed', reason: 'Retry declined',
  })
  const card = f.spend.ask.mock.calls.at(-1)?.[0] as { reason: string } | undefined
  expect(card?.reason).toContain('上次已扣 ¥2.50，这次重出再扣 ¥5.00')
  expect(f.gateway.client.submit).toHaveBeenCalledTimes(1)
})

it('never switches a refused model by itself, and leaves another one to the agent\'s choice by quality and price', async () => {
  const f = await fixture({ saved })
  f.gateway.client.videoEstimate.mockRejectedValueOnce(new MuseGenerationError('upstream-unavailable', '供应商拒绝了这个模型', undefined, undefined,
    [{ id: 'seedance-2.5', price: { unit: 'second', yuan_per_unit: 1.2 }, quality: '现在效果最好' }]))
  const refused = await f.call('video_generate', { episodes: [shots('1', 1, 5)] })
  expect(refused).toMatchObject({ state: 'failed', code: 'upstream-unavailable', alternatives: [{ id: 'seedance-2.5', quality: '现在效果最好' }] })
  expect(String(refused.guidance)).toContain('Whether to call again with one of alternatives in model is your call: choose by its quality note, its stats (with enough false, too few jobs to go by), price per second and status')
  expect(f.gateway.client.submit).not.toHaveBeenCalled()
})

it('never puts a link in any result', async () => {
  const f = await fixture({ saved, decide: () => ({ state: 'failed', error: { kind: 'upstream', text: '见 https://supplier.example/status?sig=secret' } }) })
  const started = await f.call('video_generate', { episodes: [shots('1', 2, 5)] })
  const results = [started, await f.call('video_batch', { action: 'get', batch_id: started.batch_id }),
    (await f.call('video_batch', { action: 'get', batch_id: started.batch_id, episode: '1' })), await f.call('video_batch', { action: 'list' })]
  await done(f, started.batch_id)
  results.push(await f.call('video_batch', { action: 'get', batch_id: started.batch_id, episode: '1' }))
  expect(JSON.stringify(results)).not.toMatch(/https?:|sig=secret/u)
})

it('tells a conversation about its batch that a restart interrupted, when it is open and when it is opened later', async () => {
  const f = await fixture({ saved, decide: () => undefined })
  const started = await f.call('video_generate', { project: '雨夜', episodes: [shots('1', 2, 5)] })
  const elsewhere = `video-${randomUUID()}`
  const draft = await f.batches.plan({ batchId: videoBatchId(undefined), project: '雨夜',
    params: { model: 'seedance-2.0', resolution: '720p', ratio: '9:16' }, seconds: 'script', episodes: [shots('1', 1, 5)] })
  const other = await f.batches.start(draft, { sessionId: elsewhere, cwd: f.cwd })
  await vi.waitFor(() => { expect(f.gateway.client.submit).toHaveBeenCalledTimes(3) })
  await f.batches.dispose()
  const later = new MuseVideoBatches({ client: f.gateway.client, folder: f.folder, maxEpisodes: 3, maxShots: 8, concurrency: 2, pollMs: 2,
    capFallbackPercent: 6, stoppedShownMs: 60_000, upload: vi.fn(), notify: videoBatchNotifier(f.ctx),
    detach: async (operation) => { await operation() }, warn: vi.fn() })
  open.push(later)
  await later.load()
  await tellInterruptedVideoBatches(f.ctx, later)
  expect(notices(f.agent)).toHaveLength(1)
  expect(notices(f.agent)[0]?.text).toContain(`视频批次 ${String(started.batch_id)}（雨夜）中断了：出完 0/2 镜。`)
  const unrelated = await f.driver.create(SessionId(`video-${randomUUID()}`), {}, { cwd: f.cwd })
  expect(notices(unrelated)).toEqual([])
  const opened = await f.driver.create(SessionId(elsewhere), {}, { cwd: f.cwd })
  // The conversation opened later is told too, and starts a turn with it like an open one.
  await vi.waitFor(() => { expect(notices(opened)).toMatchObject([{ turned: true }]) })
  expect(notices(opened)[0]?.text).toContain(`视频批次 ${String(other.batch_id)}（雨夜）中断了`)
  await vi.waitFor(() => { expect(notices(f.agent)).toMatchObject([{ turned: true }]) })
  await f.fiber.dispose()
  await f.ctx.plugin({ inject: ['tools'], apply: (scope: Context) => {
    mountMuseVideoTools(scope, later, { maxEpisodes: 3, maxShots: 8 })
  } }).await()
  const confirmations = f.spend.ask.mock.calls.length
  expect(await f.call('video_batch', { action: 'resume', batch_id: other.batch_id })).toMatchObject({ state: 'resumed' })
  expect(f.spend.ask).toHaveBeenCalledTimes(confirmations)
  expect(f.gateway.client.submit).toHaveBeenCalledTimes(3)
})

it('delivers a notice only when the controller can open its Session', async () => {
  const f = await fixture()
  const cold = new Context()
  contexts.push(cold)
  const notify = videoBatchNotifier(cold)
  const id = f.agent.session.id
  expect(await notify(id, 'first fixture notice', 'Update')).toBe(false)
  const resolveAgent = vi.fn<(sessionId: SessionId) => Promise<ApiSessionAgentResult>>()
    .mockResolvedValueOnce({ error: new RemoteError('session/not-found', 'Fixture Session was closed') })
    .mockResolvedValueOnce({ agent: f.agent })
  cold.provide('sessionController', { resolveAgent } as never)
  expect(await notify(id, 'failed fixture notice', 'Update')).toBe(false)
  expect(await notify(id, 'delivered fixture notice', 'Update')).toBe(true)
  expect(resolveAgent.mock.calls).toEqual([[id], [id]])
  await vi.waitFor(() => { expect(notices(f.agent).map(notice => notice.text)).toEqual([expect.stringContaining('delivered fixture notice')]) })
})

it('says on the card and in the result that a batch without a price has no spending stop', async () => {
  const f = await fixture({ saved })
  f.gateway.client.videoEstimate.mockResolvedValueOnce({ fen: null, basis: '缺价', items: [{ fen: null, basis: '缺价' }] })
  const started = await f.call('video_generate', { project: '雨夜', episodes: [shots('1', 1, 5)] })
  expect(started).toMatchObject({ state: 'started', view: { estimate: { fen: null, stop_at_fen: null, guard: 'off-unpriced' } } })
  expect(String(started.guidance)).toContain('spending never stops it')
  expect((f.spend.ask.mock.calls[0]![0] as { reason: string }).reason).toContain('未定价：这一批没有超支保护线，只在镜头出错或叫停时停')
})

it('saves every done shot of a batch as project, episode and shot, and keeps results short', async () => {
  const save = vi.fn<MuseGenerationSaver>(async (_exec, request) => ({ state: 'saved', job_id: brandString<MuseGenerationJobId>(request.job_id),
    files: [{ index: 1, ref: brandString<MuseGenerationRef>(`out-${request.job_id}`), path: `source/media/generated/${(request.folder ?? []).join('/')}/${request.stem ?? '1'}.mp4`, bytes: 10 }] }))
  const f = await fixture({ saved, save, decide: key => key.endsWith('-3') ? undefined : { state: 'done' } })
  const started = await f.call('video_generate', { project: '《雨夜》/第一部', episodes: [shots('1', 2, 5), shots('番外', 1, 5)] })
  await vi.waitFor(async () => {
    const { view } = await f.call('video_batch', { action: 'get', batch_id: started.batch_id })
    expect(view).toMatchObject({ totals: { done: 2 }, done_episodes: ['1'], episodes: [{ episode: '番外', running: 1 }] })
  }, { timeout: 5000, interval: 2 })
  expect((await f.call('video_batch', { action: 'get', batch_id: started.batch_id, all_episodes: true })).view?.episodes).toHaveLength(2)
  const result = await f.call('video_batch', { action: 'save', batch_id: started.batch_id })
  expect(result).toMatchObject({ state: 'saved', summary: '存好 2 个文件；1 镜还没出完，没存',
    episodes: [{ episode: '1', folder: 'source/media/generated/雨夜_第一部/第1集' }, { episode: '番外' }] })
  expect(save.mock.calls.map(call => [call[1].folder, call[1].stem])).toEqual([[['雨夜_第一部', '第1集'], '001'], [['雨夜_第一部', '第1集'], '002']])
  expect(await f.call('video_batch', { action: 'save', batch_id: started.batch_id, episode: '第9集' })).toMatchObject({ code: 'invalid-input' })
})

it('names each failed portrait on the money card with the shots that use it, in place of episode lines', async () => {
  const f = await fixture({ saved, limits: { maxEpisodes: 30, maxShots: 40 } })
  const fallback = Array.from({ length: 6 }, (_, index) => ({ char_id: brandString<MusePortraitId>(`c_${index + 1}`), text: `这个人像入库没通过 ${index + 1}` }))
  f.gateway.client.videoEstimate.mockImplementationOnce(async items => ({ fen: 10_800, basis: '按秒',
    items: items.map(item => ({ fen: item.shots * item.duration_sec * 100, basis: '按秒' })), portrait_fallback: fallback }))
  const episodes = Array.from({ length: 26 }, (_, index) => ({ episode: `${index + 1}`, shots: Array.from({ length: index === 0 ? 2 : 1 }, (_shot, place) => ({
    shot: `${place + 1}`, prompt: `第${index + 1}集`, duration_sec: 4, ...(index < 6 ? { refs: [`portrait:c_${index + 1}`] } : {}) })) }))
  const result = await f.call('video_generate', { project: '雨夜', episodes })
  expect(result).toMatchObject({ state: 'started' })
  const lines = (f.spend.ask.mock.calls[0]![0] as { reason: string }).reason.split('\n')
  expect(lines.slice(4, 10)).toEqual(['人像 c_1（第 1 集「1」等 2 镜用到）：这个人像入库没通过 1', '人像 c_2（第 2 集「1」用到）：这个人像入库没通过 2',
    '人像 c_3（第 3 集「1」用到）：这个人像入库没通过 3', '人像 c_4（第 4 集「1」用到）：这个人像入库没通过 4', '人像 c_5（第 5 集「1」用到）：这个人像入库没通过 5',
    '…（还有 1 个人像入库没通过，同样改用原图）'])
  expect([lines.length, lines[10], lines.at(-2), lines.at(-1)]).toEqual([35, '第 1 集 2 镜 8 秒 ¥8.00', '第 24 集 1 镜 4 秒 ¥4.00', '…（还有 2 集）'])
  expect((await done(f, result.batch_id))?.state).toBe('done')
})

it('describes each video operation on its tool card with the parameters provided', async () => {
  const f = await fixture()
  for (const [name, args, title, kind] of [
    ['video_settings', { action: 'get' }, 'Video settings', 'read'],
    ['video_settings', { action: 'set', model: 'seedance-2.0' }, 'Video settings: seedance-2.0', 'edit'],
    ['video_settings', { action: 'set' }, 'Video settings: ', 'edit'],
    ['video_generate', { episodes: [], quote: true }, '0 episode(s) (quote)', 'execute'],
    ['video_generate', {}, '0 episode(s)', 'execute'],
    ['video_generate', { batch_id: 'draft' }, 'draft', 'execute'],
    ['video_batch', { action: 'list' }, 'video batches', 'read'],
    ['video_batch', { action: 'get', batch_id: 'draft' }, 'draft', 'read'],
    ['video_batch', { action: 'stop', batch_id: 'draft' }, 'draft', 'execute'],
    ['video_batch', { action: 'resume', batch_id: 'draft' }, 'draft', 'execute'],
    ['video_batch', { action: 'save', batch_id: 'draft' }, 'draft', 'edit'],
  ] as const) {
    const tool = f.ctx.tools.get(name)
    expect(tool?.presentCall?.(args)).toEqual({ card: 'generic', title, kind })
    expect(tool?.output.render(args, { state: 'ok' })).toEqual([{ type: 'text', text: '{"state":"ok"}' }])
  }
})

it('preserves partial saved settings and explains a model or Bot settings failure', async () => {
  const f = await fixture({ saved: { model: saved.model, seconds: saved.seconds, saved_at: saved.saved_at } })
  const state = await f.call('video_settings', { action: 'get' })
  expect(state.settings).toMatchObject({ model: saved.model })
  expect(state.settings).not.toHaveProperty('resolution')
  expect(state.settings).not.toHaveProperty('ratio')
  const model = await f.call('video_generate', { model: 'retired-model', episodes: [shots('1', 1, 4)] })
  expect(model).toMatchObject({ state: 'model-unusable', model: 'retired-model' })
  expect(model).not.toHaveProperty('resolution')
  f.settings.set.mockRejectedValueOnce(Object.assign(new Error('No Bot in this Session'), { code: 'bot/not-a-bot' }))
  expect(await f.call('video_settings', { action: 'set', model: saved.model })).toMatchObject({ state: 'failed', code: 'not-a-bot' })
  f.settings.set.mockRejectedValueOnce(new Error('Fixture settings transport failed'))
  expect(await f.call('video_settings', { action: 'set', model: saved.model })).toMatchObject({ state: 'failed' })
  expect(f.gateway.client.submit).not.toHaveBeenCalled()
})

it('uses ordinary approval when available and sends nothing when the command has no Session', async () => {
  const f = await fixture({ saved, noSpend: true })
  const request = vi.fn<(decision: { agent: Agent; toolName: string }) => Promise<'allowed-once'>>().mockResolvedValue('allowed-once')
  f.ctx.provide('approval', { request } as never)
  const args = { model: saved.model, episodes: [shots('1', 1, 4)] }
  expect(await f.call('video_generate', args, false)).toMatchObject({ state: 'not-confirmed' })
  expect(request).not.toHaveBeenCalled()
  expect(f.gateway.client.submit).not.toHaveBeenCalled()
  const started = await f.call('video_generate', args)
  expect(started).toMatchObject({ state: 'started' })
  expect(request).toHaveBeenCalledTimes(1)
  const decision = request.mock.calls[0]?.[0]
  expect(decision?.agent.session.id).toBe(f.agent.session.id)
  expect(decision?.toolName).toBe('video_generate')
  await done(f, started.batch_id)
})

it('keeps an unconfirmed narrower batch awaiting and drops it on request', async () => {
  const f = await fixture({ saved })
  const plan = await f.call('video_generate', { quote: true, episodes: [shots('1', 1, 5), shots('2', 1, 5)] })
  expect(plan).toMatchObject({ state: 'quoted' })
  f.spend.ask.mockResolvedValueOnce({ go: false, reason: 'Fixture declined' })
  const rejected = await f.call('video_generate', { batch_id: plan.batch_id, to_episode: '1' })
  expect(rejected).toMatchObject({ state: 'not-confirmed', reason: 'Fixture declined' })
  expect((await f.call('video_batch', { action: 'get', batch_id: plan.batch_id })).view?.state).toBe('awaiting')
  expect(await f.call('video_batch', { action: 'save', batch_id: plan.batch_id })).toMatchObject({ code: 'unavailable' })
  expect(await f.call('video_batch', { action: 'stop', batch_id: plan.batch_id })).toMatchObject({ state: 'dropped' })
  expect(f.gateway.client.submit).not.toHaveBeenCalled()
})

it('requires a workspace before confirming a batch that uses local image files', async () => {
  const f = await fixture({ saved })
  const args = { model: saved.model, episodes: [{ episode: '1', shots: [
    { shot: '1', prompt: 'Fixture', duration_sec: 5, files: ['character.png'] },
  ] }] }
  expect(await f.call('video_generate', args, false)).toMatchObject({ state: 'failed', code: 'invalid-input' })
  expect(f.spend.ask).not.toHaveBeenCalled()
  f.spend.ask.mockResolvedValueOnce({ go: false, reason: 'Fixture declined' })
  expect(await f.call('video_generate', args)).toMatchObject({ state: 'not-confirmed' })
  expect(f.spend.ask).toHaveBeenCalledTimes(1)
  expect(f.gateway.client.submit).not.toHaveBeenCalled()
})

it('reports saved, existing and failed shots and refuses a batch blocked by the workspace policy', async () => {
  const result = (jobId: string) => ({
    job_id: brandString<MuseGenerationJobId>(jobId), ref: brandString<MuseGenerationRef>(`fixture-${jobId}`),
  })
  const save = vi.fn<MuseGenerationSaver>()
  const f = await fixture({ saved, save })
  const started = await f.call('video_generate', { episodes: [{ episode: '..', shots: [
    { shot: '第一镜', prompt: 'Opening', duration_sec: 5 }, { shot: '第二镜', prompt: 'End', duration_sec: 5 },
  ] }] })
  expect((await done(f, started.batch_id))?.state).toBe('done')
  save.mockImplementationOnce(async (_exec, request) => {
    const { job_id, ref } = result(request.job_id)
    return { state: 'partial', job_id, files: [{ index: 1, ref, path: 'chosen/first.mp4', bytes: 10 },
      { index: 2, ref, path: 'chosen/second.mp4', bytes: 10 }, { index: 3, ref, code: 'exists' }, { index: 4, ref, code: 'gone' }] }
  }).mockRejectedValueOnce(new MuseGenerationError('unavailable'))
  const args = { action: 'save', batch_id: started.batch_id, episode: '..', dir: 'chosen' }
  expect(await f.call('video_batch', args)).toMatchObject({ state: 'partial',
    summary: '存好 2 个文件；1 个之前已存过；2 个没存成', episodes: [{ episode: '..', folder: 'chosen',
      failed: [{ shot: '第一镜', code: 'gone' }, { shot: '第二镜', code: 'unavailable' }] }] })
  expect(save).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ dir: 'chosen', stem: '第一镜',
    folder: [started.batch_id, '_'] }))
  save.mockImplementation(async (_exec, request) => {
    const { job_id, ref } = result(request.job_id)
    return { state: 'failed', job_id, files: [{ index: 1, ref, code: 'gone' }] }
  })
  expect(await f.call('video_batch', args)).toMatchObject({ state: 'failed', summary: '存好 0 个文件；2 个没存成' })
  save.mockRejectedValueOnce(new MuseGenerationError('read-only'))
  expect(await f.call('video_batch', args)).toMatchObject({ state: 'failed', code: 'read-only' })
})
