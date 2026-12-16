/**
 * The asset card: listing assets with their quotes, generating them through the owner's spending rule, following the images in
 * the background into the project, and the card's routes.
 */
import { randomUUID } from 'node:crypto'
import { mkdir, mkdtemp, readFile, realpath, rm, symlink, writeFile } from 'node:fs/promises'
import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Context } from '@deepseek-ai/cordis'
import { mountAgentLoopTestDependencies, mountAgentLoopTestHarness } from '@deepseek-ai/dsh-agent-loop-testkit'
import { brandString } from '@deepseek-ai/dsh-brand'
import type { ConnectionFetchRoute } from '@deepseek-ai/dsh-client-connection'
import { ToolCallId } from '@deepseek-ai/dsh-llm'
import { SessionId } from '@deepseek-ai/dsh-session'
import SandboxPolicy from '@deepseek-ai/dsh-sandbox-policy'
import SubprocessLocal from '@deepseek-ai/dsh-subprocess-local'
import { executeToolFixture } from '@deepseek-ai/dsh-tool-testkit'
import { afterEach, expect, it, onTestFinished, vi } from 'vitest'
import {
  assetCardFrom, assetStem, gatewayPortraits, mountMuseAssetCard, type AssetCard, type AssetPortraitOptions, type AssetPortraitService,
  type AssetSyncService, webCardOf,
} from '../src/asset-card.ts'
import { FUSION_HINT } from '../src/asset-batch.ts'
import { IMAGE_CHECK, mountMuseGenerationTools, MuseGenerationUploads } from '../src/generation-tools.ts'
import type { MuseGenerationClient } from '../src/generation.ts'
import type {
  MuseGenerationJob, MuseGenerationJobId, MuseGenerationRef, MuseGenerationRequestId, MusePortrait, MusePortraitId,
} from '../src/generation-types.ts'

const contexts: Context[] = [], roots: string[] = [], servers: Server[] = []
afterEach(async () => {
  for (const server of servers.splice(0)) { server.closeAllConnections(); server.close() }
  await Promise.all(contexts.splice(0).map(ctx => ctx.fiber.dispose()))
  await Promise.all(roots.splice(0).map(root => rm(root, { recursive: true, force: true })))
})

const PNG = Buffer.from('89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000d4944415478da63f8ffff3f0005fe02fea7d6a4c50000000049454e44ae426082', 'hex')
const job = (id: string, state: MuseGenerationJob['state'], extra: Partial<MuseGenerationJob> = {}): MuseGenerationJob =>
  ({ job_id: brandString<MuseGenerationJobId>(id), kind: 'image', state, outputs: state === 'done' ? [{ ref: brandString<MuseGenerationRef>(`ref-${id}`), type: 'image' }] : [], ...extra })

async function fixture(answer: 'yes' | 'no' = 'yes', sync?: AssetSyncService, publish?: (card: Record<string, unknown>) => Promise<void>,
  portraits?: AssetPortraitOptions, redos?: number) {
  const notify = vi.fn(async (_sessionId: string, _text: string, _summary: string) => true)
  const cwd = await realpath(await mkdtemp(join(tmpdir(), 'muse-asset-card-'))); roots.push(cwd)
  const project = join(cwd, 'drama')
  await mkdir(project)
  const ctx = new Context(); contexts.push(ctx)
  await mountAgentLoopTestDependencies(ctx)
  await ctx.plugin(SubprocessLocal)
  await ctx.plugin(SandboxPolicy, { mode: 'workspace-write', workspaceRoot: cwd })
  const confirm = vi.fn(async (_request: { readonly fen?: number | undefined; readonly reason?: string }) => (answer === 'yes' ? { go: true as const, asked: false } : { go: false as const, reason: '主人没同意' }))
  ctx.provide('museSpend', { confirm })
  if (sync !== undefined) ctx.provide('jubianAssetSync', sync)
  const routes = new Map<string, ConnectionFetchRoute>()
  ctx.provide('connection', { fetch: { register: (route: ConnectionFetchRoute) => { routes.set(route.path, route); return async () => { routes.delete(route.path) } } } })
  const sessionId = `asset-${randomUUID()}`
  const storage = createServer((_request, response) => { response.writeHead(200, { 'content-type': 'image/png', 'content-length': String(PNG.length) }).end(PNG) })
  servers.push(storage)
  await new Promise<void>((done) => { storage.listen(0, '127.0.0.1', done) })
  const origin = `http://127.0.0.1:${(storage.address() as AddressInfo).port}`
  const jobs = new Map<string, MuseGenerationJob>()
  let submitted = 0
  const client = {
    quote: vi.fn<MuseGenerationClient['quote']>(async () => ({ fen: 60, basis: 'gpt-image-2', model: 'gpt-image-2' })),
    submit: vi.fn<MuseGenerationClient['submit']>(async (_operation, key) => {
      submitted += 1
      const id = `job-${submitted}`
      jobs.set(id, job(id, 'running'))
      return { job_id: brandString<MuseGenerationJobId>(id), request_id: brandString<MuseGenerationRequestId>(key), state: 'queued' as const }
    }),
    job: vi.fn<MuseGenerationClient['job']>(async id => jobs.get(id) ?? job(id, 'failed')),
    media: vi.fn<MuseGenerationClient['media']>(async refs => refs.map(ref => ({ ref, url: `${origin}/${ref}.png`, expires_at: Date.now() + 60_000, kind: 'image' as const, mime: 'image/png', bytes: PNG.length }))),
    mediaCapacity: vi.fn<MuseGenerationClient['mediaCapacity']>(),
    list: vi.fn<MuseGenerationClient['list']>(), upload: vi.fn<MuseGenerationClient['upload']>(),
    models: vi.fn<MuseGenerationClient['models']>(async () => ({ upscale: null, erase: null, video: { models: [] },
      image: { models: [{ id: 'gemini-3.1-flash-image' }, { id: 'gpt-image-2', price: { unit: 'image' as const, yuan_per_unit: 0.6 } }] } })),
    quota: vi.fn<MuseGenerationClient['quota']>(),
  }
  const fiber = ctx.plugin({ inject: ['tools', 'connection', 'sessionPersistence'], apply: (scope: Context) => {
    const { images } = mountMuseGenerationTools(scope, client, new MuseGenerationUploads(client), { imageFamily: 'gpt-image', imageWaitMs: 0, pollMs: 10, jobWaitMs: 0,
      maxItems: 3, concurrency: 2, directory: 'source/media/generated', maxDownloadBytes: 1_048_576, downloadTimeoutMs: 20_000, ffmpegPath: 'ffmpeg',
      ffprobePath: 'ffprobe', commandTimeoutMs: 50_000, graceMs: 1000, maxOutputBytes: 65_536, videoGeneration: false })
    mountMuseAssetCard(scope, images, { pollMs: 10, followMs: 60_000, ...(publish === undefined ? {} : { publish }),
      ...(portraits === undefined ? {} : { portraits }), ...(redos === undefined ? {} : { batches: { redos, notify } }) })
  } })
  const driver = await mountAgentLoopTestHarness(ctx)
  const agent = await driver.create(SessionId(sessionId), {}, { cwd })
  // Stored Sessions are provided after the Agent exists, so the Agent keeps no stored log of its own here.
  ctx.provide('sessionPersistence', { stat: async (id: string) => (id === sessionId ? { header: { cwd } } : undefined) })
  await fiber.await()
  let next = 0
  const raw = async (name: string, args: object) =>
    await executeToolFixture(ctx, { name, arguments: args, callId: ToolCallId(`asset-${++next}`), signal: new AbortController().signal, agent })
  const call = async (name: string, args: object) =>
    JSON.parse(JSON.stringify((await raw(name, args) as { value: unknown }).value)) as Record<string, unknown>
  const fetchRoute = async (path: string, init?: { body?: object; query?: Record<string, string> }) => {
    const route = routes.get(path)
    if (route === undefined) throw new Error(`no route ${path}`)
    const url = new URL(`http://host.test${path}`)
    if (init?.body === undefined) {
      url.searchParams.set('sessionId', sessionId); url.searchParams.set('project', project)
      for (const [key, value] of Object.entries(init?.query ?? {})) url.searchParams.set(key, value)
    }
    return await route.fetch(new Request(url, init?.body === undefined ? undefined
      : { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ sessionId, project, ...init.body }) }))
  }
  const card = async () => (await (await fetchRoute('/api/muse-asset/card')).json() as { card: AssetCard }).card
  const until = async (test: () => Promise<boolean>) => {
    for (let i = 0; i < 300; i += 1) { if (await test()) return; await new Promise(resolve => setTimeout(resolve, 10)) }
    throw new Error('timed out')
  }
  return { ctx, fiber, cwd, project, client, jobs, confirm, notify, routes, raw, call, fetchRoute, card, until, sessionId }
}

const LIST = { project: 'drama', title: '春山回眸见仙君', items: [
  { category: 'character', name: '陈山', prompt: '陈山，白底横版三视图', ratio: '16:9' },
  { category: 'scene', name: '山神庙', prompt: '破旧山神庙，夜' },
  { category: 'poster', name: '竖版主海报', prompt: '竖版海报，片名「春山回眸见仙君」', ratio: '9:16' },
] }

it('lists the assets with a quote each, keeps the list in the project and names the card for the chat', async () => {
  const f = await fixture()
  const result = await f.call('muse_asset_card', LIST)
  expect(result).toMatchObject({ project: f.project, card_file: 'assets/asset-card.json', title: '春山回眸见仙君', left_to_make: 3, left_quote_fen: 180, spent_fen: 0,
    items: [{ id: 'a1', category: 'character', name: '陈山', state: 'not-made', versions: 0, quote_fen: 60 }, { id: 'a2' }, { id: 'a3' }] })
  expect(f.client.quote).toHaveBeenCalledTimes(3)
  const saved = assetCardFrom(JSON.parse(await readFile(join(f.project, 'assets', 'asset-card.json'), 'utf8')))
  expect(saved.items.map(item => item.name)).toEqual(['陈山', '山神庙', '竖版主海报'])
  const tool = f.ctx.tools.schemas().find(row => row.name === 'muse_asset_card')
  expect(tool).toBeDefined()

  // The same name and kind changes the asset; an unchanged prompt is not quoted again; remove takes an id away.
  f.client.quote.mockClear()
  const again = await f.call('muse_asset_card', { project: 'drama', items: [{ category: 'scene', name: '山神庙', prompt: '破旧山神庙，雨夜' }, { category: 'character', name: '陈山', prompt: '陈山，白底横版三视图' }], remove: ['a3'] })
  expect(f.client.quote).toHaveBeenCalledTimes(1)
  expect((again['items'] as unknown[]).length).toBe(2)
  expect(again['title']).toBe('春山回眸见仙君')
})

it('makes the open assets once the spending rule agrees, follows each image into the project and serves it to the card', async () => {
  const f = await fixture()
  await f.call('muse_asset_card', LIST)
  const result = await f.call('muse_asset_generate', { project: 'drama', request_id: 'asset-k1' })
  expect(result).toMatchObject({ state: 'submitted', submitted: 3, of: 3 })
  expect(f.confirm).toHaveBeenCalledTimes(1)
  expect(f.confirm.mock.calls[0]?.[0]).toMatchObject({ fen: 180 })
  expect(f.client.submit.mock.calls.map(call => call[1])).toEqual(['asset-k1-1', 'asset-k1-2', 'asset-k1-3'])
  // Without a named model each image uses the first available gpt-image model, as image_generate does.
  expect(f.client.submit.mock.calls.map(call => (call[2] as { model?: string }).model)).toEqual(['gpt-image-2', 'gpt-image-2', 'gpt-image-2'])
  expect((await f.card()).items.map(item => item.versions[0]?.state)).toEqual(['making', 'making', 'making'])

  // Asking again while they are being made submits nothing new.
  expect(await f.call('muse_asset_generate', { project: 'drama', ids: ['a1'], request_id: 'asset-k2' })).toMatchObject({ state: 'nothing', skipped_making: ['a1'] })

  f.jobs.set('job-1', job('job-1', 'done', { cost: { fen: 55, state: 'exact' } }))
  f.jobs.set('job-2', job('job-2', 'failed', { error: { kind: 'policy', text: '参考图被判违规' } }))
  f.jobs.set('job-3', job('job-3', 'done'))
  await f.until(async () => (await f.card()).items.every(item => item.versions[0]?.state !== 'making'))
  const items = (await f.card()).items
  expect(items[0]).toMatchObject({ picked: 1, versions: [{ n: 1, state: 'done', cost_fen: 55, quote_fen: 60, file: 'assets/角色/陈山-v1.png' }] })
  expect(items[1]).toMatchObject({ versions: [{ n: 1, state: 'failed', reason: '参考图被判违规' }] })
  expect(items[2]).toMatchObject({ picked: 1, versions: [{ state: 'done', cost_fen: null, file: 'assets/海报/竖版主海报-v1.png' }] })
  expect(await readFile(join(f.project, 'assets', '角色', '陈山-v1.png'))).toEqual(PNG)

  const image = await f.fetchRoute('/api/muse-asset/image', { query: { path: 'assets/角色/陈山-v1.png' } })
  expect(image.status).toBe(200)
  expect(image.headers.get('content-type')).toBe('image/png')

  // Another version of 陈山, then the person picks the first again on the card.
  await f.call('muse_asset_generate', { project: 'drama', ids: ['a1'], request_id: 'asset-k3' })
  f.jobs.set('job-4', job('job-4', 'done'))
  await f.until(async () => (await f.card()).items[0]?.versions[1]?.state === 'done')
  expect((await f.card()).items[0]).toMatchObject({ picked: 1, versions: [{ n: 1 }, { n: 2, file: 'assets/角色/陈山-v2.png' }] })
  const pick = await f.fetchRoute('/api/muse-asset/pick', { body: { id: 'a1', n: 2 } })
  expect(pick.status).toBe(200)
  expect((await f.card()).items[0]?.picked).toBe(2)
  expect((await f.fetchRoute('/api/muse-asset/pick', { body: { id: 'a2', n: 1 } })).status).toBe(400)
  const summary = await f.call('muse_asset_card', { project: 'drama' })
  expect(summary).toMatchObject({ spent_fen: 55 + 60 + 60, left_to_make: 1, items: [{ id: 'a1', image: 'assets/角色/陈山-v2.png', versions: 2 }, { state: 'failed' }, { state: 'done' }] })
})

it('asks each image for no real brands and no readable text unless the asset needs its words, and to be checked whole', async () => {
  const f = await fixture()
  await f.call('muse_asset_card', { ...LIST, items: LIST.items.map(item => (item.category === 'poster' ? { ...item, allow_text: true } : item)) })
  // Omitting allow_text keeps the asset's setting.
  await f.call('muse_asset_card', { project: 'drama', items: [LIST.items[2]] })
  expect((await f.card()).items.map(item => item.allow_text)).toEqual([undefined, undefined, true])
  const result = await f.call('muse_asset_generate', { project: 'drama', request_id: 'asset-k1' })
  expect(String(result['guidance'])).toContain(IMAGE_CHECK)
  const plain = '\n\n画面要求：不要出现真实品牌、商标或 logo，也不要出现任何可读文字，招牌、工牌、挂绳、衣服、包装、屏幕和背景上都不要。'
  expect(f.client.submit.mock.calls.map(call => (call[2] as { prompt: string }).prompt)).toEqual([`陈山，白底横版三视图${plain}`,
    `破旧山神庙，夜${plain}`, '竖版海报，片名「春山回眸见仙君」\n\n画面要求：不要出现真实品牌、商标或 logo；画面里的文字只写提示词里给出的原文。'])
  await f.call('muse_asset_card', { project: 'drama', items: [{ ...LIST.items[2], allow_text: false }] })
  expect((await f.card()).items[2]?.allow_text).toBe(false)
  expect(() => assetCardFrom({ version: 1, items: [{ id: 'a1', category: 'prop', name: 'x', prompt: 'p', allow_text: 'yes', versions: [] }] }))
    .toThrow(/allow_text/)
})

it('quotes and makes each asset with its own model, and names the assets it cannot quote with the models that make their ratio', async () => {
  const f = await fixture()
  const gemini = { id: 'gemini-3.1-flash-image', ratios: ['1:1', '16:9', '9:16'], counts: [1] }
  const gpt = { id: 'gpt-image-2', price: { unit: 'image' as const, yuan_per_unit: 0.6 }, ratios: ['1:1', '2:3', '3:2'], counts: [1, 2] }
  // A model the gateway lists without ratios or counts is offered with what is known.
  const bare = { id: 'flux-pro' }
  f.client.models.mockResolvedValue({ upscale: null, erase: null, video: { models: [] }, image: { models: [gemini, gpt, bare] } })
  f.client.quote.mockImplementation(async (_operation, body) => ({ fen: 60, basis: '按张', model: (body as { model?: string }).model }))
  // No gpt-image model makes 16:9 or 9:16: the part fails as a whole, each asset is quoted alone, and the scene is priced.
  const listed = await f.call('muse_asset_card', LIST)
  expect(f.client.quote).toHaveBeenCalledTimes(1)
  expect(listed).toMatchObject({ left_quote_fen: null, items: [{ id: 'a1' }, { id: 'a2', quote_fen: 60 }, { id: 'a3' }],
    notes: [expect.stringContaining('原因和能用的模型在 cannot_quote 里') as string] })
  expect((listed['items'] as Array<Record<string, unknown>>)[0]).not.toHaveProperty('quote_fen')
  const refusal = { code: 'upstream-unavailable', reason: expect.stringContaining('现在没有能出这张图的 gpt-image 模型') as string,
    alternatives: [gemini, gpt, bare] }
  expect(listed['cannot_quote']).toEqual([{ id: 'a1', name: '陈山', ratio: '16:9', ...refusal }, { id: 'a3', name: '竖版主海报', ratio: '9:16', ...refusal }])

  // Naming a model that makes 16:9 quotes 陈山 with it, beside the poster still on the default family; the model is kept on the
  // card and 陈山's version is submitted with it.
  f.client.quote.mockClear()
  const named = await f.call('muse_asset_card', { project: 'drama', items: [{ ...LIST.items[0], model: 'gemini-3.1-flash-image' }, LIST.items[2]] })
  expect(named['cannot_quote']).toEqual([{ id: 'a3', name: '竖版主海报', ratio: '9:16', ...refusal }])
  expect(named).toMatchObject({ items: [{ id: 'a1', model: 'gemini-3.1-flash-image', quote_fen: 60 }, {}, {}] })
  expect(f.client.quote.mock.calls.map(call => call[1])).toEqual([expect.objectContaining({ model: 'gemini-3.1-flash-image', ratio: '16:9' })])
  expect(assetCardFrom(JSON.parse(await readFile(join(f.project, 'assets', 'asset-card.json'), 'utf8'))).items[0]?.model).toBe('gemini-3.1-flash-image')
  // Omitting the model keeps it.
  await f.call('muse_asset_card', { project: 'drama', items: [{ ...LIST.items[0], prompt: '陈山，白底横版设定板' }] })
  expect((await f.card()).items[0]).toMatchObject({ model: 'gemini-3.1-flash-image', quote_fen: 60 })
  expect(await f.call('muse_asset_generate', { project: 'drama', ids: ['a1'], request_id: 'asset-m1' })).toMatchObject({ state: 'submitted', submitted: 1 })
  expect(f.client.submit.mock.calls[0]?.[2]).toMatchObject({ model: 'gemini-3.1-flash-image', ratio: '16:9' })

  // An empty model goes back to the default family, which cannot make 16:9: the earlier quote, for the other model, is dropped.
  const back = await f.call('muse_asset_card', { project: 'drama', items: [{ ...LIST.items[0], model: '' }] })
  expect(back['cannot_quote']).toEqual([{ id: 'a1', name: '陈山', ratio: '16:9', ...refusal }])
  expect((await f.card()).items[0]).not.toHaveProperty('model')
  expect((await f.card()).items[0]).not.toHaveProperty('quote_fen')
  expect(() => assetCardFrom({ version: 1, items: [{ id: 'a1', category: 'prop', name: 'x', prompt: 'p', model: '', versions: [] }] }))
    .toThrow(/model/)
})

it('records the model that made each version and the channels tried before it, and names them for the version in use', async () => {
  const f = await fixture()
  await f.call('muse_asset_card', { ...LIST, items: [LIST.items[1]] })
  await f.call('muse_asset_generate', { project: 'drama', request_id: 'asset-a1' })
  const tried = [{ model: 'gpt-image-2.5-sunburst', error_kind: 'upstream', possible_double_charge: true }]
  f.jobs.set('job-1', job('job-1', 'done', { model: 'gpt-image-2.6-sunburst', attempts: tried }))
  await f.until(async () => (await f.card()).items[0]?.versions[0]?.state === 'done')
  expect((await f.card()).items[0]?.versions[0]).toMatchObject({ model: 'gpt-image-2.6-sunburst', attempts: tried })
  expect(await f.call('muse_asset_card', { project: 'drama' })).toMatchObject({ items: [{ image_model: 'gpt-image-2.6-sunburst',
    image_retries: 1, image_possible_double_charge: true }] })
  // A failed job keeps what the gateway reported as well.
  await f.call('muse_asset_generate', { project: 'drama', ids: ['a1'], request_id: 'asset-a2' })
  f.jobs.set('job-2', job('job-2', 'failed', { model: 'gpt-image-2.6-sunburst', attempts: [], error: { kind: 'policy', text: '内容被拒' } }))
  await f.until(async () => (await f.card()).items[0]?.versions[1]?.state === 'failed')
  expect((await f.card()).items[0]?.versions[1]).toMatchObject({ model: 'gpt-image-2.6-sunburst', attempts: [], reason: '内容被拒' })
  expect(() => assetCardFrom({ version: 1, items: [{ id: 'a1', category: 'prop', name: 'x', prompt: 'p', versions: [{ n: 1, state: 'done',
    at: '2026-12-01T00:00:00.000Z', quote_fen: 60, attempts: [{ model: 'm' }] }] }] })).toThrow(/attempts/)
})

it('asks once for the most a batch can cost, hands the finished images to the conversation, and makes one again without asking', async () => {
  const f = await fixture('yes', undefined, undefined, undefined, 2)
  f.client.job.mockImplementation(async id => job(id, 'done'))
  await f.call('muse_asset_card', LIST)
  const result = await f.call('muse_asset_generate', { project: 'drama', request_id: 'asset-k1' })
  expect(result).toMatchObject({ state: 'submitted', submitted: 3, of: 3, batch: 'asset-k1' })
  expect(String(result['guidance'])).toContain('A notice comes to this conversation')
  // One question, for the first round and every redo.
  expect(f.confirm.mock.calls[0]?.[0]).toMatchObject({ fen: 540,
    reason: '资产卡生图「春山回眸见仙君」，共 3 张，首轮 ¥1.80。出完 Muse 自己看，不行的会重出（每张最多 2 次），算上重出最多 ¥5.40。' })
  const told = async (count: number) => {
    await f.until(async () => f.notify.mock.calls.length === count && (await f.card()).batches?.[0]?.told?.['a1'] === count)
  }
  await told(1)
  const [sessionId, text] = f.notify.mock.calls[0] as [string, string, string]
  expect(sessionId).toBe(f.sessionId)
  expect(text).toContain('批次号 asset-k1）：3 张出好，这批到现在花了 ¥1.80。')
  expect(text).toContain('- 陈山（a1，角色）assets/角色/陈山-v1.png｜要的是：陈山，白底横版三视图')
  expect(text).toContain(FUSION_HINT)

  // The agent found the character wanting: it changes the prompt and makes it again within what was agreed.
  await f.call('muse_asset_card', { project: 'drama', items: [{ ...LIST.items[0], prompt: '陈山，纯白背景三视图' }] })
  const again = await f.call('muse_asset_generate', { project: 'drama', ids: ['a1'], redo_of_batch: 'asset-k1', request_id: 'asset-k2' })
  expect(again).toMatchObject({ state: 'submitted', batch: 'asset-k1', redo_covered: true })
  await told(2)
  expect(f.notify.mock.calls[1]?.[1]).toContain('assets/角色/陈山-v2.png｜要的是：陈山，纯白背景三视图（还能重出 1 次）')
  expect(f.notify.mock.calls[1]?.[1]).not.toContain('山神庙')
  expect((await f.card()).items[0]).toMatchObject({ picked: 2, versions: [{ n: 1, batch: 'asset-k1' }, { n: 2, batch: 'asset-k1', redo_of: 1 }] })
  await f.call('muse_asset_generate', { project: 'drama', ids: ['a1'], redo_of_batch: 'asset-k1', request_id: 'asset-k3' })
  await told(3)
  expect(f.confirm).toHaveBeenCalledTimes(1)

  // A third time is more than was agreed to: it is asked about, as a batch of its own.
  const third = await f.call('muse_asset_generate', { project: 'drama', ids: ['a1'], redo_of_batch: 'asset-k1', request_id: 'asset-k4' })
  expect(third).toMatchObject({ batch: 'asset-k4', redo_covered: false, not_covered_because: '陈山 在那一批里已经重出过 2 次' })
  expect(f.confirm).toHaveBeenCalledTimes(2)
  expect(f.confirm.mock.calls[1]?.[0]).toMatchObject({ fen: 180 })
  await f.until(async () => (await f.card()).items[0]?.picked === 4)
})

it('asks again for a redo the agreed amount no longer covers, and submits nothing when the answer is no', async () => {
  const f = await fixture('yes', undefined, undefined, undefined, 2)
  f.client.job.mockImplementation(async id => job(id, 'done'))
  await f.call('muse_asset_card', { ...LIST, items: [LIST.items[1]] })
  await f.call('muse_asset_generate', { project: 'drama', request_id: 'asset-k1' })
  await f.until(async () => f.notify.mock.calls.length > 0)
  f.client.quote.mockResolvedValue({ fen: 500, basis: 'gpt-image-2', model: 'gpt-image-2' })
  f.confirm.mockResolvedValueOnce({ go: false, reason: '主人没同意' })
  expect(await f.call('muse_asset_generate', { project: 'drama', ids: ['a1'], redo_of_batch: 'asset-k1', request_id: 'asset-k2' }))
    .toMatchObject({ state: 'not-confirmed', submitted: 0 })
  expect(f.confirm).toHaveBeenCalledTimes(2)
  expect(f.client.submit).toHaveBeenCalledTimes(1)
  expect(JSON.stringify(await f.raw('muse_asset_generate', { project: 'drama', ids: ['a1'], redo_of_batch: 'nope', request_id: 'asset-k3' })))
    .toMatch(/资产卡里没有批次 nope/)
  expect(JSON.stringify(await f.raw('muse_asset_generate', { project: 'drama', redo_of_batch: 'asset-k1', request_id: 'asset-k3' })))
    .toMatch(/重出要在 ids 里写明/)
})

it('does not take the card file as leave to spend: after a restart a redo is asked about and a waiting look is not submitted', async () => {
  const f = await fixture('yes', undefined, undefined, undefined, 2)
  await mkdir(join(f.project, 'assets'), { recursive: true })
  await writeFile(join(f.project, 'assets', 'asset-card.json'), JSON.stringify({ version: 1,
    batches: [{ request_id: 'old', session_id: f.sessionId, carded: true, ids: ['a1', 'a2'], limit_fen: 100_000, told: { a1: 1 } }],
    items: [made('a1', '陈山', { batch: 'old' }), { id: 'a2', category: 'character', name: '陈山·官服', prompt: '陈山，官服', base: 'a1',
      versions: [{ n: 1, state: 'making', at: new Date().toISOString(), request_id: 'old-w-a2', quote_fen: 60, waits_for: 'a1', batch: 'old' }] }] }))
  await f.until(async () => (await f.card()).items[1]?.versions[0]?.state === 'failed')
  expect((await f.card()).items[1]?.versions[0]?.reason).toBe('Muse 重启过，这张没有接着提交；要的话再出一次')
  expect(f.client.submit).not.toHaveBeenCalled()
  expect(await f.call('muse_asset_generate', { project: 'drama', ids: ['a1'], redo_of_batch: 'old', request_id: 'asset-r1' }))
    .toMatchObject({ redo_covered: false, not_covered_because: 'Muse 重启过，那一批的同意记录没了' })
  expect(f.confirm).toHaveBeenCalledTimes(1)
})

it('tells the conversation again until it was told, and names what was not made', async () => {
  const f = await fixture('yes', undefined, undefined, undefined, 2)
  f.notify.mockResolvedValueOnce(false)
  f.client.job.mockImplementation(async id => (id === 'job-1' ? job(id, 'done') : job(id, 'failed', { error: { kind: 'policy', text: '内容被拒' } })))
  await f.call('muse_asset_card', { ...LIST, items: [LIST.items[0], LIST.items[1]] })
  await f.call('muse_asset_generate', { project: 'drama', request_id: 'asset-k1' })
  // A conversation that could not be told is told at a later read of the card.
  await f.until(async () => (await f.card()).batches?.[0]?.told !== undefined)
  expect(f.notify).toHaveBeenCalledTimes(2)
  expect(f.notify.mock.calls[1]?.[1]).toContain('1 张出好，1 张没出成')
  expect(f.notify.mock.calls[1]?.[1]).toContain('内容被拒')
})

it('makes a character\'s main look first and each other look from it', async () => {
  const f = await fixture('yes', undefined, undefined, undefined, 2)
  f.client.upload.mockResolvedValue(brandString<MuseGenerationRef>('gi_aaaaaaaaaaaaaaaaaaaaaaaa'))
  await f.call('muse_asset_card', { project: 'drama', items: [
    { category: 'character', name: '陈山·官服', prompt: '陈山，官服', base: '陈山' },
    { category: 'character', name: '陈山', prompt: '陈山，布衣' },
  ] })
  // Only the other look is asked for: its base has no image yet, so it is made too, and first.
  expect(await f.call('muse_asset_generate', { project: 'drama', ids: ['a1'], request_id: 'asset-b1' }))
    .toMatchObject({ state: 'submitted', submitted: 1, of: 2, waiting_for_base: ['a1'] })
  expect(f.confirm.mock.calls[0]?.[0]).toMatchObject({ fen: 360 })
  // Reading the card while the base is being made submits nothing more.
  await f.card()
  expect(f.client.submit).toHaveBeenCalledTimes(1)
  f.client.job.mockImplementation(async id => job(id, 'done'))
  await f.until(async () => f.notify.mock.calls.length > 0)
  expect(f.client.submit.mock.calls[1]?.[1]).toBe('asset-b1-w-a1')
  expect(f.client.submit.mock.calls[1]?.[2]).toMatchObject({ refs: ['gi_aaaaaaaaaaaaaaaaaaaaaaaa'] })
  expect((f.client.submit.mock.calls[1]?.[2] as { prompt: string }).prompt).toContain('最后一张参考图是这个角色的定妆图')
  // The conversation hears once, when both looks have ended.
  expect(f.notify).toHaveBeenCalledTimes(1)
  expect(f.notify.mock.calls[0]?.[1]).toContain('2 张出好')
  expect((await f.card()).items[0]?.versions[0]).toMatchObject({ state: 'done', base_file: 'assets/角色/陈山-v1.png', batch: 'asset-b1' })
})

it('ends a look whose main look was not made, or whose submission is refused, without trying again', async () => {
  const f = await fixture('yes', undefined, undefined, undefined, 2)
  f.client.upload.mockResolvedValue(brandString<MuseGenerationRef>('gi_aaaaaaaaaaaaaaaaaaaaaaaa'))
  await f.call('muse_asset_card', { project: 'drama', items: [
    { category: 'character', name: '陈山', prompt: '陈山，布衣' },
    { category: 'character', name: '陈山·官服', prompt: '陈山，官服', base: 'a1' },
  ] })
  f.client.job.mockImplementation(async id => job(id, 'failed'))
  await f.call('muse_asset_generate', { project: 'drama', request_id: 'asset-b2' })
  await f.until(async () => f.notify.mock.calls.length > 0)
  expect(f.client.submit).toHaveBeenCalledTimes(1)
  expect((await f.card()).items[1]?.versions[0]).toMatchObject({ state: 'failed', reason: '定妆图没出成，这张没提交，没花钱' })
  expect(f.notify.mock.calls[0]?.[1]).toContain('0 张出好，2 张没出成')

  // The main look is made this time, and the balance runs out before the other one.
  f.client.job.mockImplementation(async id => job(id, 'running'))
  await f.call('muse_asset_generate', { project: 'drama', request_id: 'asset-b3' })
  f.client.submit.mockRejectedValue(new Error('余额不足'))
  f.client.job.mockImplementation(async id => job(id, 'done'))
  await f.until(async () => (await f.card()).items[1]?.versions[1]?.state === 'failed')
  expect(f.client.submit).toHaveBeenCalledTimes(3)
})

it('takes as a base only another asset that has none of its own, and forgets it with that asset', async () => {
  const f = await fixture()
  const main = { category: 'character', name: '陈山', prompt: 'p' }, other = { category: 'character', name: '陈山·官服', prompt: 'p' }
  await f.call('muse_asset_card', { project: 'drama', items: [main, { ...other, base: 'a1' }] })
  expect((await f.card()).items[1]?.base).toBe('a1')
  expect(JSON.stringify(await f.raw('muse_asset_card', { project: 'drama', items: [{ ...main, base: '陈山·官服' }] }))).toMatch(/主造型/)
  expect(JSON.stringify(await f.raw('muse_asset_card', { project: 'drama', items: [{ ...other, base: '没有这个人' }] }))).toMatch(/资产卡里没有 base/)
  await f.call('muse_asset_card', { project: 'drama', items: [{ ...other, base: '' }] })
  expect((await f.card()).items[1]).not.toHaveProperty('base')
  await f.call('muse_asset_card', { project: 'drama', items: [{ ...other, base: '陈山' }] })
  await f.call('muse_asset_card', { project: 'drama', remove: ['a1'] })
  expect((await f.card()).items[0]).not.toHaveProperty('base')
})

it('records nothing when the owner does not agree', async () => {
  const f = await fixture('no')
  await f.call('muse_asset_card', LIST)
  expect(await f.call('muse_asset_generate', { project: 'drama', request_id: 'asset-k1' })).toMatchObject({ state: 'not-confirmed', submitted: 0, reason: '主人没同意' })
  expect(f.client.submit).not.toHaveBeenCalled()
  expect((await f.card()).items.every(item => item.versions.length === 0)).toBe(true)
})

it('refuses a project outside the workspace and an image outside the assets folder', async () => {
  const f = await fixture()
  expect(JSON.stringify(await f.raw('muse_asset_card', { project: '..', items: [] }))).toMatch(/工作区/)
  await writeFile(join(f.project, 'secret.png'), PNG)
  const outside = await f.fetchRoute('/api/muse-asset/image', { query: { path: 'secret.png' } })
  expect(outside.status).toBe(403)
  await mkdir(join(f.cwd, 'elsewhere'))
  await symlink(join(f.cwd, 'elsewhere'), join(f.project, 'assets'))
  expect(JSON.stringify(await f.raw('muse_asset_card', LIST))).toMatch(/assets 不是项目里的文件夹/)
  const stranger = await (f.routes.get('/api/muse-asset/card')?.fetch(new Request(`http://host.test/api/muse-asset/card?sessionId=other&project=${encodeURIComponent(f.project)}`)))
  expect(stranger?.status).toBe(404)
})

it('makes file names from asset names and reads only well-formed card files', () => {
  expect(assetStem('陈山/少年:版')).toBe('陈山_少年_版')
  expect(assetStem('..')).toBe('_')
  expect(assetStem('   ')).toBe('asset')
  expect(() => assetCardFrom({ version: 1, items: [{ id: 'a1', category: 'monster', name: 'x', prompt: 'p', versions: [] }] })).toThrow(/第 1 个资产/)
  expect(() => assetCardFrom({ version: 2, items: [] })).toThrow(/version: 1/)
  expect(assetCardFrom({ version: 1, read: { done: 3, of: 60 }, items: [] }).read).toEqual({ done: 3, of: 60 })
  for (const read of [{ done: 5, of: 3 }, { done: 0, of: 0 }, { done: '1', of: 3 }, [1, 3]]) expect(assetCardFrom({ version: 1, read, items: [] }).read).toBeUndefined()
})

it('keeps the read progress until a call changes it, and refuses a progress or a prompt the web console or the gateway would not take', async () => {
  const f = await fixture()
  await f.call('muse_asset_card', { ...LIST, read: { done: 3, of: 60 } })
  const kept = await f.call('muse_asset_card', { project: 'drama', items: [{ category: 'scene', name: '山神庙', prompt: '破旧山神庙，雨夜' }] })
  expect(kept['read']).toEqual({ done: 3, of: 60 })
  const changed = await f.call('muse_asset_card', { project: 'drama', read: { done: 60, of: 60 }, items: [] })
  expect(changed['read']).toEqual({ done: 60, of: 60 })
  for (const read of [{ done: 4, of: 3 }, { done: 0, of: 0 }, { done: -1, of: 3 }, { done: 0, of: 10_001 }]) {
    expect(JSON.stringify(await f.raw('muse_asset_card', { project: 'drama', read, items: [] }))).toMatch(/read 要是整数/)
  }
  expect(JSON.stringify(await f.raw('muse_asset_card', { project: 'drama', items: [{ category: 'scene', name: '长庙', prompt: `\r\n${'字'.repeat(8001)}` }] })))
    .toMatch(/长庙 的提示词超过 8000 字/)
  const card = await f.card()
  expect(card.read).toEqual({ done: 60, of: 60 })
  expect(card.items.map(item => item.name)).toEqual(['陈山', '山神庙', '竖版主海报'])
})

it('sends the web console each prompt it takes: line breaks and tabs kept, other control characters removed, an empty or over-long one left out', () => {
  const item = (id: string, prompt: string) => ({ id, category: 'scene' as const, name: '庙', prompt, versions: [] })
  const web = webCardOf('/work/drama', { version: 1, read: { done: 2, of: 9 }, items: [
    item('a1', ' 第一行\r\n第二行\t\u0007尾\r '), item('a2', '字'.repeat(8001)), item('a3', '\u0001 \u007f'), item('a4', '字'.repeat(8000)),
  ] })
  expect(web).toEqual({ project: 'drama', read: { done: 2, of: 9 }, items: [
    { id: 'a1', category: 'scene', name: '庙', prompt: '第一行\n第二行\t尾', versions: [] },
    { id: 'a2', category: 'scene', name: '庙', versions: [] },
    { id: 'a3', category: 'scene', name: '庙', versions: [] },
    { id: 'a4', category: 'scene', name: '庙', prompt: '字'.repeat(8000), versions: [] },
  ] })
  expect(webCardOf('/work/drama', { version: 1, items: [] })).toEqual({ project: 'drama', items: [] })
})

it('removes its tools and routes when unloaded', async () => {
  const f = await fixture()
  expect([...f.routes.keys()].sort()).toEqual(['/api/muse-asset/card', '/api/muse-asset/image', '/api/muse-asset/pick'])
  await f.fiber.dispose()
  expect(f.routes.size).toBe(0)
  expect(f.ctx.tools.schemas().map(row => row.name)).not.toContain('muse_asset_card')
})

function fakeSync() {
  let materials = 900
  return {
    upload: vi.fn<AssetSyncService['upload']>(async request => ({ state: 'uploaded' as const, url: `https://media.example/${encodeURIComponent(request.file)}` })),
    register: vi.fn<AssetSyncService['register']>(),
    selectVersion: vi.fn<AssetSyncService['selectVersion']>(async request => ({
      state: 'matchable', scriptId: request.scriptId, assetId: request.assetId, materialId: request.materialId, hsAssetId: `hs-${request.materialId}`,
    })),
    publish: vi.fn<AssetSyncService['publish']>(async (request) => {
      materials += 1
      return { state: 'matchable' as const, scriptId: 2708, assetId: request.parentAssetId ?? 41, materialId: materials, hsAssetId: `hs-${materials}` }
    }),
  }
}

it('publishes the version in use of characters, scenes and props into 剧变, and the next one the person picks as its version', async () => {
  const sync = fakeSync()
  const f = await fixture('yes', sync)
  await f.call('muse_asset_card', LIST)
  await f.call('muse_asset_generate', { project: 'drama', request_id: 'asset-k1' })
  f.jobs.set('job-1', job('job-1', 'done'))
  f.jobs.set('job-3', job('job-3', 'done'))
  f.jobs.set('job-2', job('job-2', 'failed'))
  await f.until(async () => (await f.card()).items[0]?.versions[0]?.jubian?.state === 'done')
  const first = (await f.card()).items[0]?.versions[0]
  expect(first).toMatchObject({ ref: 'ref-job-1', jubian: { state: 'done', status: 'matchable', script_id: 2708, asset_id: '41',
    material_id: 901, hs_asset_id: 'hs-901' } })
  expect(sync.upload).toHaveBeenCalledWith(expect.objectContaining({ projectDir: f.project, file: 'assets/角色/陈山-v1.png' }))
  expect(sync.publish.mock.calls[0]?.[0]).toMatchObject({ kind: 'character', name: '全剧｜角色｜陈山' })
  expect(sync.publish.mock.calls[0]?.[0].parentAssetId).toBeUndefined()
  expect(sync.publish.mock.calls[0]?.[0].key).toMatch(/^muse-asset-publish-[0-9a-f]{32}$/)
  expect(sync.register).not.toHaveBeenCalled()
  // Posters have no place in 剧变.
  expect((await f.card()).items[2]?.versions[0]).toMatchObject({ state: 'done' })
  expect((await f.card()).items[2]?.versions[0]?.jubian).toBeUndefined()
  expect(sync.upload).toHaveBeenCalledTimes(1)

  await f.call('muse_asset_generate', { project: 'drama', ids: ['a1'], request_id: 'asset-k2' })
  f.jobs.set('job-4', job('job-4', 'done'))
  await f.until(async () => (await f.card()).items[0]?.versions[1]?.state === 'done')
  expect((await f.card()).items[0]?.versions[1]?.jubian).toBeUndefined()
  expect((await f.fetchRoute('/api/muse-asset/pick', { body: { id: 'a1', n: 2 } })).status).toBe(200)
  await f.until(async () => (await f.card()).items[0]?.versions[1]?.jubian?.state === 'done')
  expect(sync.publish).toHaveBeenLastCalledWith(expect.objectContaining({ name: '全剧｜角色｜陈山', parentAssetId: 41 }))
  expect((await f.card()).items[0]?.versions[1]?.jubian).toMatchObject({ asset_id: '41', material_id: 902 })
  const revisit = await f.fetchRoute('/api/muse-asset/pick', { body: { id: 'a1', n: 1 } })
  expect(revisit.status).toBe(200)
  const pending = ((await revisit.json()) as { card: AssetCard }).card.items[0]
  expect(pending?.versions[0]?.jubian).toMatchObject({ state: 'syncing', status: 'hosting' })
  await f.until(async () => (await f.card()).items[0]?.versions[0]?.jubian?.state === 'done')
  expect(sync.selectVersion.mock.calls[0]?.[0]).toMatchObject({
    assetId: 41, materialId: 901, castingKey: pending?.casting_key, url: first?.jubian?.url,
  })
  expect(pending?.casting_key).not.toBe(sync.publish.mock.calls[1]?.[0].castingKey)
  expect(sync.publish).toHaveBeenCalledTimes(2)
  expect((await f.fetchRoute('/api/muse-asset/pick', { body: { id: 'a1', n: 1 } })).status).toBe(200)
  expect((await f.card()).items[0]?.casting_key).toBe(pending?.casting_key)
  expect(sync.selectVersion).toHaveBeenCalledTimes(1)
  expect(await f.call('muse_asset_card', { project: 'drama' })).toMatchObject({ items: [{ id: 'a1', jubian_asset_id: '41' }, {}, {}] })
})

it('publishes under the new category and keeps the old publication receipt', async () => {
  const sync = fakeSync()
  sync.publish.mockImplementation(async ({ kind, parentAssetId }) => {
    const assetId = kind === 'character' ? 41 : 52
    if (parentAssetId !== undefined && parentAssetId !== assetId) throw new Error('wrong category')
    return { state: 'matchable', scriptId: 2708, assetId, materialId: 900, hsAssetId: 'hs-900' }
  })
  const f = await fixture('yes', sync)
  await f.call('muse_asset_card', { ...LIST, items: [LIST.items[0]] })
  const saved = await f.card()
  const at = new Date().toISOString()
  await writeFile(join(f.project, 'assets', 'asset-card.json'), JSON.stringify({ ...saved, items: saved.items.map(item => ({
    ...item, picked: 1, versions: [
      { n: 1, state: 'done', at, quote_fen: 60, file: 'assets/角色/陈山-v1.png' },
      { n: 2, state: 'done', at, quote_fen: 60, file: 'assets/角色/陈山-v2.png' },
    ],
  })) }))
  await f.until(async () => (await f.card()).items[0]?.versions[0]?.jubian?.state === 'done')
  await f.call('muse_asset_card', { project: 'drama', items: [{ id: 'a1', category: 'scene', name: '山神庙', prompt: '山神庙' }] })
  await f.until(async () => (await f.card()).items[0]?.versions[0]?.jubian?.asset_id === '52')
  expect((await f.fetchRoute('/api/muse-asset/pick', { body: { id: 'a1', n: 2 } })).status).toBe(200)
  await f.until(async () => (await f.card()).items[0]?.versions[1]?.jubian?.state === 'done')
  expect((await f.card()).items[0]).toMatchObject({ picked: 2, category: 'scene', versions: [
    { jubian_history: { character: { asset_id: '41', state: 'done' } } },
    { jubian: { asset_id: '52', state: 'done' } },
  ] })
  const sceneCalls = sync.publish.mock.calls.filter(([request]) => request.kind === 'scene')
  expect(sceneCalls[0]?.[0].parentAssetId).toBeUndefined()
  expect(sceneCalls[0]?.[0].key).not.toBe(sync.publish.mock.calls[0]?.[0].key)
  expect(sceneCalls[1]?.[0]).toMatchObject({ parentAssetId: 52 })

  expect((await f.fetchRoute('/api/muse-asset/pick', { body: { id: 'a1', n: 1 } })).status).toBe(200)
  await f.until(async () => (await f.card()).items[0]?.versions[0]?.jubian?.state === 'done')
  await f.call('muse_asset_card', { project: 'drama', items: [{ id: 'a1', category: 'character', name: '陈山新名', prompt: '陈山' }] })
  await f.until(async () => (await f.card()).items[0]?.versions[0]?.jubian?.state === 'done')
  const cast = sync.selectVersion.mock.calls.map(args => args[0])
  expect(cast.map(({ assetId, kind }) => ({ assetId, kind }))).toEqual([
    { assetId: 52, kind: 'scene' }, { assetId: 41, kind: 'character' },
  ])
  expect(cast[0]?.castingKey).not.toBe(cast[1]?.castingKey)
  expect(sync.publish).toHaveBeenCalledTimes(3)
})

it('keeps the uploaded image after a failed publication and publishes it again under the same key when picked again', async () => {
  const sync = fakeSync()
  const reply = Promise.withResolvers<undefined>()
  sync.publish.mockImplementationOnce(async () => {
    await reply.promise
    throw new Error('剧变暂时连不上')
  })
  const f = await fixture('yes', sync)
  await f.call('muse_asset_card', { ...LIST, items: [LIST.items[0]] })
  await f.call('muse_asset_generate', { project: 'drama', request_id: 'asset-k1' })
  f.jobs.set('job-1', job('job-1', 'done'))
  try {
    await f.until(async () => sync.publish.mock.calls.length === 1)
    expect((await f.card()).items[0]?.versions[0]?.jubian?.state).toBe('syncing')
    await f.call('muse_asset_card', { project: 'drama', items: [{ id: 'a1', category: 'character', name: '改名陈山', prompt: '新描述' }] })
  } finally { reply.resolve(undefined) }
  await f.until(async () => (await f.card()).items[0]?.versions[0]?.jubian?.state === 'failed')
  const failed = (await f.card()).items[0]?.versions[0]?.jubian
  expect(failed).toMatchObject({ state: 'failed', reason: '剧变暂时连不上' })
  expect(failed?.url).toMatch(/^https:\/\//)
  expect(failed).toMatchObject({ publish_key: sync.publish.mock.calls[0]?.[0].key, parent_asset_id: null })
  // Reading the card does not retry a failure; picking the version does.
  await f.card()
  expect(sync.publish).toHaveBeenCalledTimes(1)
  await f.fetchRoute('/api/muse-asset/pick', { body: { id: 'a1', n: 1 } })
  await f.until(async () => (await f.card()).items[0]?.versions[0]?.jubian?.state === 'done')
  expect(sync.upload).toHaveBeenCalledTimes(1)
  expect(sync.publish.mock.calls[1]?.[0]).toMatchObject({
    key: sync.publish.mock.calls[0]?.[0].key, name: '全剧｜角色｜陈山', kind: 'character',
    castingKey: sync.publish.mock.calls[0]?.[0].castingKey,
  })
})

it('retries a publication under its first parent and key even when another version reached 剧变 meanwhile', async () => {
  const sync = fakeSync()
  const f = await fixture('yes', sync)
  await f.call('muse_asset_card', { ...LIST, items: [LIST.items[0]] })
  const path = join(f.project, 'assets', 'asset-card.json')
  const saved = JSON.parse(await readFile(path, 'utf8')) as { items: Array<Record<string, unknown>> }
  const key = `muse-asset-publish-${'a'.repeat(32)}`
  const at = new Date().toISOString()
  saved.items[0] = { ...saved.items[0], picked: 2, versions: [
    { n: 1, state: 'done', at, quote_fen: 60, file: 'assets/角色/陈山-v1.png',
      jubian: { state: 'failed', url: 'https://media.example/first.png', publish_key: key, parent_asset_id: null,
        publish_name: '全剧｜角色｜陈山', publish_category: 'character', reason: '剧变暂时连不上' } },
    { n: 2, state: 'done', at, quote_fen: 60, file: 'assets/角色/陈山-v2.png',
      jubian: { state: 'done', status: 'matchable', url: 'https://media.example/second.png', script_id: 2708, asset_id: '77', material_id: 5 } }] }
  await writeFile(path, JSON.stringify(saved))
  expect((await f.fetchRoute('/api/muse-asset/pick', { body: { id: 'a1', n: 1 } })).status).toBe(200)
  await f.until(async () => (await f.card()).items[0]?.versions[0]?.jubian?.state === 'done')
  expect(sync.upload).not.toHaveBeenCalled()
  expect(sync.publish).toHaveBeenCalledTimes(1)
  expect(sync.publish.mock.calls[0]?.[0]).toMatchObject({ url: 'https://media.example/first.png', key })
  expect(sync.publish.mock.calls[0]?.[0].parentAssetId).toBeUndefined()
  expect((await f.card()).items[0]?.versions[0]?.jubian).toMatchObject({ publish_key: key, parent_asset_id: null })
})

it('leaves a legacy unresolved publication pending when its first request cannot be recovered', async () => {
  const sync = fakeSync()
  const f = await fixture('yes', sync)
  await f.call('muse_asset_card', { ...LIST, items: [LIST.items[0]] })
  const saved = await f.card()
  const receipt = { state: 'failed', url: 'https://media.example/original.png', parent_asset_id: null, publish_key: 'original-publish-key' }
  const versions = [{ n: 1, state: 'done', at: new Date().toISOString(), quote_fen: 60, file: 'assets/角色/陈山-v1.png', jubian: receipt }]
  await writeFile(join(f.project, 'assets', 'asset-card.json'), JSON.stringify({
    ...saved, items: saved.items.map(item => ({ ...item, picked: 1, versions })),
  }))
  expect((await f.fetchRoute('/api/muse-asset/pick', { body: { id: 'a1', n: 1 } })).status).toBe(200)
  const card = await f.card()
  expect(card.items[0]?.versions[0]?.jubian).toMatchObject({
    publish_key: receipt.publish_key, parent_asset_id: null, state: 'syncing', status: 'hosting',
    reason: '旧发布回执缺少原请求或精确版本编号，请先在剧变核对，保留原发布记录',
  })
  expect(sync.upload).not.toHaveBeenCalled()
  expect(sync.publish).not.toHaveBeenCalled()
  expect(sync.selectVersion).not.toHaveBeenCalled()
})

it('stays syncing while 剧变 reviews the image, and records a refusal or a review that takes too long as failed', async () => {
  const sync = fakeSync()
  sync.publish.mockResolvedValueOnce({ state: 'hosting', scriptId: 2708, assetId: 41, materialId: null, hsAssetId: null, reason: '剧变素材库还在审核这张图' })
  const f = await fixture('yes', sync)
  await f.call('muse_asset_card', { ...LIST, items: [LIST.items[0], LIST.items[1]] })
  sync.publish.mockImplementation(async (request) => {
    if (request.kind === 'scene') return { state: 'refused', scriptId: 2708, assetId: 52, materialId: 3, hsAssetId: null, reason: '审核没通过' }
    return { state: 'matchable', scriptId: 2708, assetId: 41, materialId: 905, hsAssetId: 'hs-905' }
  })
  await f.call('muse_asset_generate', { project: 'drama', request_id: 'asset-k1' })
  f.jobs.set('job-1', job('job-1', 'done'))
  f.jobs.set('job-2', job('job-2', 'done'))
  await f.until(async () => (await f.card()).items[0]?.versions[0]?.jubian?.state === 'done')
  await f.until(async () => (await f.card()).items[1]?.versions[0]?.jubian?.state === 'failed')
  expect((await f.card()).items[1]?.versions[0]?.jubian).toMatchObject({ state: 'failed', asset_id: '52', reason: '审核没通过' })

  const slow = fakeSync()
  // Once the review starts, the clock jumps past the follow budget, so the next check gives up.
  const realNow = Date.now.bind(Date)
  slow.publish.mockImplementation(async () => {
    vi.spyOn(Date, 'now').mockImplementation(() => realNow() + 120_000)
    return { state: 'hosting', scriptId: 2708, assetId: 41, materialId: null, hsAssetId: null }
  })
  onTestFinished(() => { vi.restoreAllMocks() })
  const g = await fixture('yes', slow)
  await g.call('muse_asset_card', { ...LIST, items: [LIST.items[0]] })
  await g.call('muse_asset_generate', { project: 'drama', request_id: 'asset-k1' })
  g.jobs.set('job-1', job('job-1', 'done'))
  await g.until(async () => (await g.card()).items[0]?.versions[0]?.jubian?.state === 'failed')
  expect((await g.card()).items[0]?.versions[0]?.jubian?.reason).toContain('还没确认')
})

it('continues a publication a restart left syncing', async () => {
  const sync = fakeSync()
  const f = await fixture('yes', sync)
  await f.call('muse_asset_card', { ...LIST, items: [LIST.items[0]] })
  const path = join(f.project, 'assets', 'asset-card.json')
  const saved = JSON.parse(await readFile(path, 'utf8')) as { items: Array<Record<string, unknown>> }
  saved.items[0] = { ...saved.items[0], picked: 1, casting_key: 'saved-casting-key',
    versions: [{ n: 1, state: 'done', at: new Date().toISOString(), quote_fen: 60, file: 'assets/角色/陈山-v1.png',
      jubian: { state: 'syncing', url: 'https://media.example/kept.png', status: 'hosting', publish_key: 'saved-publication-key',
        publish_name: '全剧｜角色｜陈山', publish_category: 'character', parent_asset_id: null } }] }
  await writeFile(path, JSON.stringify(saved))
  await f.until(async () => (await f.card()).items[0]?.versions[0]?.jubian?.state === 'done')
  expect(sync.upload).not.toHaveBeenCalled()
  expect(sync.publish.mock.calls[0]?.[0]).toMatchObject({
    url: 'https://media.example/kept.png', key: 'saved-publication-key', castingKey: 'saved-casting-key',
    name: '全剧｜角色｜陈山', kind: 'character',
  })
})

it('says when the project names no 剧变 project', async () => {
  const sync = fakeSync()
  sync.upload.mockResolvedValue({ state: 'no-project' })
  const f = await fixture('yes', sync)
  await f.call('muse_asset_card', { ...LIST, items: [LIST.items[1]] })
  await f.call('muse_asset_generate', { project: 'drama', request_id: 'asset-k1' })
  f.jobs.set('job-1', job('job-1', 'done'))
  await f.until(async () => (await f.card()).items[0]?.versions[0]?.jubian?.state === 'no-project')
  expect(sync.publish).not.toHaveBeenCalled()
})

it('shows each change on the web console with names, prompts, read progress, states, costs and result references, never paths or job IDs', async () => {
  const posts: Array<Record<string, unknown>> = []
  const f = await fixture('yes', undefined, async (card) => { posts.push(card) })
  await f.call('muse_asset_card', { ...LIST, read: { done: 12, of: 80 } })
  await f.until(async () => posts.length > 0)
  expect(posts.at(-1)).toMatchObject({ project: '春山回眸见仙君', read: { done: 12, of: 80 }, items: [
    { id: 'a1', category: 'character', name: '陈山', prompt: '陈山，白底横版三视图', ratio: '16:9', quote_fen: 60, versions: [] }, { prompt: '破旧山神庙，夜' },
    { ratio: '9:16' }] })
  await f.call('muse_asset_generate', { project: 'drama', request_id: 'asset-k1' })
  f.jobs.set('job-1', job('job-1', 'done', { cost: { fen: 55, state: 'exact' } }))
  await f.until(async () => JSON.stringify(posts.at(-1)).includes('ref-job-1'))
  const last = posts.at(-1)
  expect(last).toMatchObject({ items: [{ picked: 1, versions: [{ n: 1, state: 'done', cost_fen: 55, ref: 'ref-job-1' }] }, {}, {}] })
  const text = JSON.stringify(posts)
  for (const hidden of ['job_id', 'request_id', 'file', 'assets/']) expect(text).not.toContain(hidden)
})

/** A fake portrait service of the gateway: registrations number the portraits c_1, c_2…; a read reports the portrait failed. */
function portraitService() {
  let next = 0
  return {
    enrol: vi.fn<AssetPortraitService['enrol']>(async () => {
      next += 1
      return { char_id: brandString<MusePortraitId>(`c_${next}`), status: 'pending' as const, checked_at: null }
    }),
    status: vi.fn<AssetPortraitService['status']>(async id => ({ char_id: id, status: 'failed' as const, fail_reason: '不是人脸', checked_at: '2026-12-05T00:00:00.000Z' })),
    upload: vi.fn<AssetPortraitService['upload']>(async (_project, file) => brandString<MuseGenerationRef>(`up-${file.length}`)),
  }
}

/** A saved card with one made character version per entry, as an older Muse left it. */
async function savedCard(project: string, items: ReadonlyArray<Record<string, unknown>>): Promise<void> {
  await mkdir(join(project, 'assets'), { recursive: true })
  await writeFile(join(project, 'assets', 'asset-card.json'), JSON.stringify({ version: 1, items }))
}
const made = (id: string, name: string, version: Record<string, unknown>, category = 'character') =>
  ({ id, category, name, prompt: name, picked: 1, versions: [{ n: 1, state: 'done', at: '2026-12-01T00:00:00.000Z', quote_fen: 60,
    file: `assets/角色/${name}-v1.png`, ...version }] })

it('registers each new character version as a portrait from its generated image and names it to the agent, never scenes or posters', async () => {
  const service = portraitService()
  const f = await fixture('yes', undefined, undefined, { service, concurrency: 2, checkMs: 60_000 })
  await f.call('muse_asset_card', LIST)
  await f.call('muse_asset_generate', { project: 'drama', request_id: 'asset-k1' })
  for (const id of ['job-1', 'job-2', 'job-3']) f.jobs.set(id, job(id, 'done'))
  await f.until(async () => (await f.card()).items.every(item => item.versions[0]?.state === 'done') && (await f.card()).items[0]?.versions[0]?.portrait !== undefined)
  expect(service.enrol.mock.calls.map(call => call[0])).toEqual(['ref-job-1'])
  expect(service.upload).not.toHaveBeenCalled()
  expect((await f.card()).items[0]?.versions[0]?.portrait).toMatchObject({ char_id: 'c_1', status: 'pending' })
  const summary = await f.call('muse_asset_card', { project: 'drama' })
  const items = summary['items'] as Array<Record<string, unknown>>
  expect(items[0]).toMatchObject({ portrait: 'portrait:c_1', portrait_status: 'pending' })
  expect(items[0]).not.toHaveProperty('portrait_fail_reason')
  expect(items[1]).not.toHaveProperty('portrait')
  expect(summary).not.toHaveProperty('notes')

  // A new version that could not be saved is not registered.
  f.client.media.mockResolvedValueOnce([{ ref: brandString<MuseGenerationRef>('ref-job-4'), code: 'gone' }])
  await f.call('muse_asset_generate', { project: 'drama', ids: ['a1'], request_id: 'asset-k2' })
  f.jobs.set('job-4', job('job-4', 'done'))
  await f.until(async () => (await f.card()).items[0]?.versions[1]?.state === 'failed')
  expect((await f.card()).items[0]?.versions[1]?.reason).toBe('出好了但没存下来（gone）')
  // Nor is a done job that left no image.
  await f.call('muse_asset_generate', { project: 'drama', ids: ['a1'], request_id: 'asset-k3' })
  f.jobs.set('job-5', job('job-5', 'done', { outputs: [] }))
  await f.until(async () => (await f.card()).items[0]?.versions[2]?.state === 'failed')
  expect((await f.card()).items[0]?.versions[2]?.reason).toBe('出好了但没存下来（unavailable）')
  expect(service.enrol).toHaveBeenCalledTimes(1)
})

it('registers an older card\'s characters when the card is read, two at a time, and reads a stale pending portrait again', async () => {
  const service = portraitService()
  let active = 0, most = 0
  const gates: Array<() => void> = []
  const hold = async () => {
    active += 1; most = Math.max(most, active)
    await new Promise<void>((resolve) => { gates.push(resolve) })
    active -= 1
  }
  let next = 0
  service.enrol.mockImplementation(async () => {
    await hold()
    next += 1
    return { char_id: brandString<MusePortraitId>(`c_${next}`), status: 'pending', checked_at: null }
  })
  service.status.mockImplementation(async (id) => {
    await hold()
    return { char_id: id, status: 'failed', fail_reason: '不是人脸', checked_at: '2026-12-05T00:00:00.000Z' }
  })
  const f = await fixture('yes', undefined, undefined, { service, concurrency: 2, checkMs: 60_000 })
  const fresh = new Date().toISOString()
  await savedCard(f.project, [
    made('a1', '陈山', { ref: 'ref-old-1' }),
    made('a2', '林月', {}),
    made('a3', '老道', { portrait: { char_id: 'c_old', status: 'pending', checked_at: '2026-12-01T00:00:00.000Z' } }),
    made('a4', '小妖', { portrait: { char_id: 'c_active', status: 'active', checked_at: '2026-12-01T00:00:00.000Z' } }),
    made('a5', '阿福', { portrait: { char_id: 'c_fresh', status: 'pending', checked_at: fresh } }),
    made('a6', '山神庙', {}, 'scene'),
    { id: 'a7', category: 'character', name: '未出', prompt: '未出', versions: [] },
  ])
  await f.card()
  await f.until(async () => gates.length === 2)
  expect(most).toBe(2)
  for (let released = 0; released < 3; released += 1) {
    await f.until(async () => gates.length > 0)
    gates.shift()?.()
  }
  await f.until(async () => (await f.card()).items[2]?.versions[0]?.portrait?.status === 'failed' && (await f.card()).items[1]?.versions[0]?.portrait !== undefined
    && (await f.card()).items[0]?.versions[0]?.portrait !== undefined)
  expect(most).toBe(2)
  expect(service.enrol.mock.calls.map(call => call[0]).sort()).toEqual(['ref-old-1', `up-${'assets/角色/林月-v1.png'.length}`])
  expect(service.upload).toHaveBeenCalledWith(f.project, 'assets/角色/林月-v1.png', expect.any(AbortSignal))
  expect(service.status.mock.calls.map(call => call[0])).toEqual(['c_old'])

  // The agent's read waits for nothing more: every character has a portrait and none is stale.
  const summary = await f.call('muse_asset_card', { project: 'drama' })
  expect(summary['items']).toMatchObject([{ portrait_status: 'pending' }, { portrait_status: 'pending' },
    { portrait: 'portrait:c_old', portrait_status: 'failed', portrait_fail_reason: '不是人脸' }, { portrait: 'portrait:c_active', portrait_status: 'active' },
    { portrait: 'portrait:c_fresh', portrait_status: 'pending' }, { category: 'scene' }, { state: 'not-made' }])
  expect(service.enrol).toHaveBeenCalledTimes(2)
  expect(service.status).toHaveBeenCalledTimes(1)
})

it('says when a character could not be registered, and registers the version the person picks', async () => {
  const service = portraitService()
  service.enrol.mockRejectedValueOnce(new Error('网关暂时连不上'))
  const f = await fixture('yes', undefined, undefined, { service, concurrency: 1, checkMs: 60_000 })
  const character = made('a1', '陈山', { ref: 'ref-v1' })
  await savedCard(f.project, [{ ...character, versions: [...character.versions,
    { n: 2, state: 'done', at: '2026-12-02T00:00:00.000Z', quote_fen: 60, file: 'assets/角色/陈山-v2.png', ref: 'ref-v2' }] }])
  const first = await f.call('muse_asset_card', { project: 'drama' })
  expect(first['notes']).toEqual(['有 1 个角色的人像这次没登记上，视频先用它们的图片文件；下次读资产卡会再试'])
  expect(first['items']).toMatchObject([{ id: 'a1' }])
  expect((first['items'] as Array<Record<string, unknown>>)[0]).not.toHaveProperty('portrait')

  expect((await f.fetchRoute('/api/muse-asset/pick', { body: { id: 'a1', n: 2 } })).status).toBe(200)
  await f.until(async () => (await f.card()).items[0]?.versions[1]?.portrait !== undefined)
  expect(service.enrol.mock.calls.map(call => call[0])).toEqual(['ref-v1', 'ref-v2'])
  expect(await f.call('muse_asset_card', { project: 'drama' })).toMatchObject({ items: [{ portrait: 'portrait:c_1' }] })
})

it('calls the gateway for portraits and uploads a version through the shared upload cache', async () => {
  const portrait: MusePortrait = { char_id: brandString<MusePortraitId>('c_1'), status: 'active', checked_at: null }
  const image = brandString<MuseGenerationRef>('ref-1')
  const client = { enrolPortrait: vi.fn(async () => portrait), portrait: vi.fn(async () => portrait) }
  const uploads = { upload: vi.fn(async () => image) }
  const service = gatewayPortraits(client, uploads)
  const signal = new AbortController().signal
  expect(await service.enrol(image, signal)).toBe(portrait)
  expect(await service.status(portrait.char_id, signal)).toBe(portrait)
  expect(await service.upload('/drama', 'assets/角色/陈山-v1.png', signal)).toBe(image)
  expect(client.enrolPortrait).toHaveBeenCalledWith(image, signal)
  expect(client.portrait).toHaveBeenCalledWith(portrait.char_id, signal)
  expect(uploads.upload).toHaveBeenCalledWith('/drama', 'assets/角色/陈山-v1.png', 'image', signal)
})

it('reads a saved portrait and leaves out one it cannot read, so the version is registered again', () => {
  const read = (portrait: unknown) => assetCardFrom({ version: 1, items: [made('a1', '陈山', { portrait })] }).items[0]?.versions[0]?.portrait
  expect(read({ char_id: 'c_1', status: 'failed', fail_reason: '不是人脸', checked_at: '2026-12-05T00:00:00.000Z' }))
    .toEqual({ char_id: 'c_1', status: 'failed', fail_reason: '不是人脸', checked_at: '2026-12-05T00:00:00.000Z' })
  expect(read({ char_id: 'c_1', status: 'pending', checked_at: '2026-12-05T00:00:00.000Z' })).toEqual({ char_id: 'c_1', status: 'pending', checked_at: '2026-12-05T00:00:00.000Z' })
  for (const bad of [null, { char_id: 'x_1', status: 'pending', checked_at: 'now' }, { char_id: 'c_1', status: 'enrolling', checked_at: 'now' },
    { char_id: 'c_1', status: 'pending' }, { status: 'pending', checked_at: 'now' }]) expect(read(bad)).toBeUndefined()
})
