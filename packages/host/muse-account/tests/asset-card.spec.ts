/**
 * The asset card: listing assets with their quotes, generating them through the owner's spending rule, following the images in
 * the background into the project, and the card's routes.
 */
import { randomUUID } from 'node:crypto'
import { mkdir, mkdtemp, readFile, realpath, rm, rmdir, stat, symlink, writeFile } from 'node:fs/promises'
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
  assetCardFrom, assetProject, assetStem, gatewayPortraits, mountMuseAssetCard, webCardOf,
  type AssetCard, type AssetPortraitOptions, type AssetPortraitService, type AssetSyncPublished, type AssetSyncService,
} from '../src/asset-card.ts'
import { IMAGE_CHECK, mountMuseGenerationTools, MuseGenerationUploads, type MuseImageGeneration } from '../src/generation-tools.ts'
import { MuseGenerationError, type MuseGenerationClient } from '../src/generation.ts'
import type {
  MuseGenerationJob, MuseGenerationJobId, MuseGenerationRef, MuseGenerationRequestId, MusePortrait, MusePortraitId,
} from '../src/generation-types.ts'


vi.mock('node:fs/promises', async (original) => {
  const fs = await original<typeof import('node:fs/promises')>()
  return { ...fs, mkdir: vi.fn(fs.mkdir), realpath: vi.fn(fs.realpath), readFile: vi.fn(fs.readFile), stat: vi.fn(fs.stat) }
})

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
  portraits?: AssetPortraitOptions, wrapImages?: (images: MuseImageGeneration) => MuseImageGeneration) {
  const cwd = await realpath(await mkdtemp(join(tmpdir(), 'muse-asset-card-'))); roots.push(cwd)
  const project = join(cwd, 'drama')
  await mkdir(project)
  const ctx = new Context(); contexts.push(ctx)
  await mountAgentLoopTestDependencies(ctx)
  await ctx.plugin(SubprocessLocal)
  await ctx.plugin(SandboxPolicy, { mode: 'workspace-write', workspaceRoot: cwd })
  const confirm = vi.fn(async (_request: { readonly fen?: number | undefined }) => (answer === 'yes' ? { go: true as const, asked: false } : { go: false as const, reason: '主人没同意' }))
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
    list: vi.fn<MuseGenerationClient['list']>(), upload: vi.fn<MuseGenerationClient['upload']>(),
    models: vi.fn<MuseGenerationClient['models']>(async () => ({ upscale: null, erase: null, video: { models: [] },
      image: { models: [{ id: 'gemini-3.1-flash-image' }, { id: 'gpt-image-2', price: { unit: 'image' as const, yuan_per_unit: 0.6 } }] } })),
    quota: vi.fn<MuseGenerationClient['quota']>(),
  }
  const fiber = ctx.plugin({ inject: ['tools', 'connection', 'sessionPersistence'], apply: (scope: Context) => {
    const { images } = mountMuseGenerationTools(scope, client, new MuseGenerationUploads(client), { imageFamily: 'gpt-image', imageWaitMs: 0, pollMs: 10, jobWaitMs: 0,
      maxItems: 3, concurrency: 2, directory: 'source/media/generated', maxDownloadBytes: 1_048_576, downloadTimeoutMs: 20_000, ffmpegPath: 'ffmpeg',
      ffprobePath: 'ffprobe', commandTimeoutMs: 50_000, graceMs: 1000, maxOutputBytes: 65_536, videoGeneration: false })
    const assetImages = wrapImages === undefined ? images : wrapImages(images)
    mountMuseAssetCard(scope, assetImages, { pollMs: 10, followMs: 60_000, ...(publish === undefined ? {} : { publish }),
      ...(portraits === undefined ? {} : { portraits }) })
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
  return { ctx, fiber, cwd, project, client, jobs, confirm, routes, raw, call, fetchRoute, card, until, sessionId }
}

const LIST = { project: 'drama', title: '春山回眸见仙君', items: [
  { category: 'character', name: '陈山', prompt: '陈山，白底横版三视图', ratio: '16:9' },
  { category: 'scene', name: '山神庙', prompt: '破旧山神庙，夜' },
  { category: 'poster', name: '竖版主海报', prompt: '竖版海报，片名「春山回眸见仙君」', ratio: '9:16' },
] }

it('lists the assets with a quote each, keeps the list in the project and names the card for the chat', async () => {
  const f = await fixture()
  const result = await f.call('muse_asset_card', LIST)
  expect(result).toMatchObject({ project: f.project, card_file: join('assets', 'asset-card.json'), title: '春山回眸见仙君', left_to_make: 3, left_quote_fen: 180, spent_fen: 0,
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

it('returns an empty asset card for a new workspace and reports an unreadable card', async () => {
  const f = await fixture()
  const initial = await f.fetchRoute('/api/muse-asset/card', { query: { project: '' } })
  expect(await initial.json()).toEqual({ project: f.cwd, card: { version: 1, items: [] } })
  expect((await f.fetchRoute('/api/muse-asset/card', { query: { sessionId: '' } })).status).toBe(400)
  expect((await f.fetchRoute('/api/muse-asset/card', { query: { sessionId: 's'.repeat(257) } })).status).toBe(400)
  expect((await f.fetchRoute('/api/muse-asset/card', { query: { project: '..' } })).status).toBe(403)

  const assets = join(f.project, 'assets')
  const card = join(assets, 'asset-card.json')
  await mkdir(assets)
  await writeFile(card, '{invalid json')
  expect((await f.fetchRoute('/api/muse-asset/card')).status).toBe(400)

  await rm(card)
  await mkdir(card)
  expect((await f.fetchRoute('/api/muse-asset/card')).status).toBe(500)
  await rmdir(card)
  expect((await f.fetchRoute('/api/muse-asset/card')).status).toBe(200)
})

it('requires an image file in the asset folder and returns its own bytes', async () => {
  const f = await fixture()
  const assets = join(f.project, 'assets')
  await mkdir(assets)
  await mkdir(join(assets, 'folder.png'))
  await writeFile(join(assets, 'index.json'), '{}')
  await writeFile(join(assets, 'portrait.PNG'), PNG)

  expect((await f.fetchRoute('/api/muse-asset/image')).status).toBe(400)
  for (const path of ['', 'assets/a\0.png']) {
    expect((await f.fetchRoute('/api/muse-asset/image', { query: { path } })).status).toBe(400)
  }
  for (const path of ['assets/gone.png', 'assets/folder.png', 'assets/index.json']) {
    expect((await f.fetchRoute('/api/muse-asset/image', { query: { path } })).status).toBe(404)
  }
  expect((await f.fetchRoute('/api/muse-asset/image', { query: { sessionId: 'other' } })).status).toBe(404)

  const response = await f.fetchRoute('/api/muse-asset/image', { query: { path: 'assets/portrait.PNG' } })
  expect(response.status).toBe(200)
  expect(response.headers.get('content-type')).toBe('image/png')
  expect(response.headers.get('cache-control')).toBe('private, max-age=3600')
  expect(response.headers.get('x-content-type-options')).toBe('nosniff')
  expect(Buffer.from(await response.arrayBuffer())).toEqual(PNG)
})

it('rejects incomplete version selections without changing the saved card', async () => {
  const f = await fixture()
  const pick = f.routes.get('/api/muse-asset/pick')
  const malformed = await pick?.fetch(new Request('http://host.test/api/muse-asset/pick', { method: 'POST', body: '{' }))
  expect(malformed?.status).toBe(400)

  await f.call('muse_asset_card', LIST)
  const initial = await f.card()
  expect((await f.fetchRoute('/api/muse-asset/pick', { body: { n: 1 } })).status).toBe(400)
  expect((await f.fetchRoute('/api/muse-asset/pick', { body: { id: 'a1', n: '1' } })).status).toBe(400)
  expect((await f.fetchRoute('/api/muse-asset/pick', { body: { id: 'a1', n: 1, sessionId: 'other' } })).status).toBe(404)
  expect((await f.fetchRoute('/api/muse-asset/pick', { body: { id: 'missing', n: 1 } })).status).toBe(400)
  expect(await f.card()).toEqual(initial)
})

it('stores in-project references for a quote and keeps an asset when the quote is unavailable', async () => {
  const f = await fixture()
  const reference = join(f.project, 'portrait.png')
  const item = { category: 'poster', name: '主海报', prompt: '沿用人像' }
  await writeFile(reference, PNG)
  await writeFile(join(f.project, 'notes.txt'), 'notes')
  await writeFile(join(f.cwd, 'outside.png'), PNG)
  f.client.upload.mockResolvedValue(brandString<MuseGenerationRef>('gi_aaaaaaaaaaaaaaaaaaaaaaaa'))

  expect(JSON.stringify(await f.raw('muse_asset_card', { items: [{ ...item, name: ' ' }] }))).toMatch(/名字和提示词/)
  for (const [file, message] of [['gone.png', /找不到参考图/], ['notes.txt', /要是项目里的/], ['../outside.png', /要是项目里的/]] as const) {
    expect(JSON.stringify(await f.raw('muse_asset_card', { project: 'drama', items: [{ ...item, files: [file] }] }))).toMatch(message)
  }
  expect((await f.card()).items).toEqual([])

  f.client.quote.mockRejectedValueOnce(new MuseGenerationError('upstream-unavailable', '报价暂不可用'))
  const saved = await f.call('muse_asset_card', { project: 'drama', items: [{ ...item, files: [reference] }] })
  expect(saved['notes']).toEqual([expect.stringContaining('报价暂不可用')])
  expect((await f.card()).items[0]).toMatchObject({ files: ['portrait.png'], versions: [] })
  expect((await f.card()).items[0]).not.toHaveProperty('quote_fen')
  expect(f.client.upload).toHaveBeenCalledTimes(1)
  expect(f.client.submit).not.toHaveBeenCalled()

  await f.call('muse_asset_card', { project: 'drama', items: [item] })
  expect((await f.card()).items[0]?.quote_fen).toBe(60)
  expect(f.client.upload).toHaveBeenCalledTimes(1)
})

it('preserves version receipts when a generation request is retried', async () => {
  const f = await fixture()
  const input = { project: 'drama', ids: ['a1'], request_id: 'same-key' }
  expect(JSON.stringify(await f.raw('muse_asset_generate', input))).toMatch(/没有资产卡/)
  await f.call('muse_asset_card', { project: 'drama', items: [LIST.items[0]] })
  expect(await f.call('muse_asset_generate', { ...input, ids: [] })).toMatchObject({ state: 'nothing' })
  expect(await f.call('muse_asset_generate', input)).toMatchObject({ state: 'submitted', submitted: 1 })
  const submitted = (await f.card()).items[0]?.versions[0]
  expect(submitted).toMatchObject({ n: 1, job_id: 'job-1', request_id: 'same-key' })
  f.client.submit.mockResolvedValueOnce({ job_id: brandString<MuseGenerationJobId>('job-1'),
    request_id: brandString<MuseGenerationRequestId>('same-key'), state: 'queued' })
  await f.call('muse_asset_generate', input)
  expect((await f.card()).items[0]?.versions).toEqual([submitted])

  f.jobs.set('job-1', job('job-1', 'done'))
  await f.until(async () => (await f.card()).items[0]?.versions[0]?.state === 'done')
  const completed = (await f.card()).items[0]?.versions[0]
  f.client.submit.mockResolvedValueOnce({ job_id: brandString<MuseGenerationJobId>('job-1'),
    request_id: brandString<MuseGenerationRequestId>('same-key'), state: 'queued' })
  await f.call('muse_asset_generate', input)
  expect((await f.card()).items[0]?.versions).toEqual([completed])
})

it('splits a large card into affordable requests and keeps the versions accepted before a refusal', async () => {
  const f = await fixture()
  const items = Array.from({ length: 4 }, (_, index) => ({ category: 'poster', name: `海报 ${index + 1}`, prompt: '海报' }))
  await f.call('muse_asset_card', { project: 'drama', items })
  expect(JSON.stringify(await f.raw('muse_asset_generate', { project: 'drama', request_id: 'all posters' }))).toMatch(/request_id 必须/)
  f.confirm.mockResolvedValueOnce({ go: true, asked: false }).mockResolvedValueOnce({ go: false, reason: '暂不继续' })

  const result = await f.call('muse_asset_generate', { project: 'drama', request_id: 'poster-set' })
  expect(result).toMatchObject({ state: 'partial', submitted: 3, of: 4, reason: '暂不继续' })
  expect(f.client.submit.mock.calls.map(([, key]) => key)).toEqual(['poster-set-p1-1', 'poster-set-p1-2', 'poster-set-p1-3'])
  expect((await f.card()).items.map(item => item.versions.length)).toEqual([1, 1, 1, 0])
})

it('reports a refused generation and a completed image whose bytes cannot be retrieved', async () => {
  const f = await fixture()
  await f.call('muse_asset_card', { project: 'drama', items: LIST.items.slice(0, 2) })
  f.client.submit.mockRejectedValueOnce(new MuseGenerationError('forbidden', '无权生成'))
  const result = await f.call('muse_asset_generate', { project: 'drama', request_id: 'failures' })
  expect(result).toMatchObject({ state: 'submitted', submitted: 1, of: 2 })
  f.client.media.mockResolvedValue([])
  f.jobs.set('job-1', job('job-1', 'done'))
  await f.until(async () => (await f.card()).items.every(item => item.versions[0]?.state === 'failed'))
  const versions = (await f.card()).items.map(item => item.versions[0])
  expect(versions).toMatchObject([{ n: 1, state: 'failed', reason: '无权生成' }, { n: 1, state: 'failed' }])
  expect(versions[1]?.reason).toContain('出好了但没存下来')
})

it('reconciles old, interrupted and canceled image jobs from a saved asset card', async () => {
  const f = await fixture()
  const now = new Date().toISOString()
  const assets = join(f.project, 'assets')
  await mkdir(assets)
  await writeFile(join(assets, 'asset-card.json'), JSON.stringify({ version: 1, items: [
    { id: 'a1', category: 'prop', name: '钟', prompt: '旧钟', versions: [
      { n: 1, state: 'making', at: '2025-01-01T00:00:00.000Z', job_id: 'expired', quote_fen: 60 },
      { n: 2, state: 'making', at: now, job_id: 'cancel', quote_fen: 60 },
      { n: 3, state: 'making', at: now, job_id: 'image', quote_fen: 60 },
    ] },
  ] }))
  const transient = new MuseGenerationError('upstream-unavailable')
  let imageReads = 0
  f.client.job.mockImplementation(async (id) => {
    if (id === 'cancel') return job(id, 'canceled')
    if (++imageReads === 1) throw transient
    return job(id, 'done')
  })

  await f.until(async () => (await f.card()).items[0]?.versions.every(version => version.state !== 'making') === true)
  const item = (await f.card()).items[0]
  expect(item).toMatchObject({ picked: 3, versions: [
    { state: 'failed' },
    { state: 'failed', reason: '任务被取消了' },
    { state: 'done', file: 'assets/道具/钟-v3.png' },
  ] })
  expect(item?.versions[0]?.reason).toContain('任务 expired')
  expect(imageReads).toBe(2)
  expect(f.client.job.mock.calls.map(([id]) => id)).not.toContain('expired')
})

it('makes file names from asset names and reads only well-formed card files', () => {
  expect(assetStem('陈山/少年:版')).toBe('陈山_少年_版')
  expect(assetStem('..')).toBe('_')
  expect(assetStem('   ')).toBe('asset')
  expect(() => assetCardFrom({ version: 1, items: [{ id: 'a1', category: 'monster', name: 'x', prompt: 'p', versions: [] }] })).toThrow(/第 1 个资产/)
  expect(() => assetCardFrom({ version: 2, items: [] })).toThrow(/version: 1/)
})

it('uses the workspace as the default project and distinguishes a missing folder from a regular file', async () => {
  const workspace = await realpath(await mkdtemp(join(tmpdir(), 'muse-asset-project-')))
  roots.push(workspace)
  await writeFile(join(workspace, 'receipt.json'), '{}')
  await expect(assetProject(workspace, undefined)).resolves.toBe(workspace)
  await expect(assetProject(workspace, 'absent')).rejects.toThrow('找不到项目文件夹 absent')
  await expect(assetProject(workspace, 'receipt.json')).rejects.toThrow('项目路径不是文件夹')
})

it('sends bounded asset metadata to the console without local paths, prompts or job identifiers', () => {
  const versions = Array.from({ length: 52 }, (_, index) => ({
    n: index + 1, state: 'done', at: '2026-12-08T00:00:00.000Z', quote_fen: 60, cost_fen: 80,
    ref: 'output-ref', file: 'assets/local-only.png', job_id: 'private-job', reason: '画'.repeat(350),
    jubian: index === 51 ? { state: 'done', asset_id: '42', script_id: 700, material_id: 900, url: 'https://media.example/poster' }
      : { state: 'done', asset_id: null },
  }))
  const card = assetCardFrom({ version: 1, items: [{ id: 'a1', category: 'poster', name: '海'.repeat(110),
    prompt: 'private prompt', ratio: '9:16', picked: 52, versions }] })
  const exposed = webCardOf(join('workspace', '雨夜便利店'), card)
  expect(exposed).toMatchObject({ project: '雨夜便利店', items: [{ id: 'a1', name: '海'.repeat(100), picked: 52, ratio: '9:16' }] })
  const entries = exposed['items'] as { versions: Record<string, unknown>[] }[]
  expect(entries[0]?.versions).toHaveLength(50)
  expect(entries[0]?.versions[0]).toMatchObject({ n: 3, reason: '画'.repeat(300), jubian: { state: 'syncing' } })
  expect(entries[0]?.versions[0]?.['jubian']).not.toHaveProperty('asset_id')
  expect(entries[0]?.versions.at(-1)).toMatchObject({ n: 52, ref: 'output-ref', jubian: { asset_id: '42' } })
  expect(JSON.stringify(exposed)).not.toMatch(/private prompt|private-job|local-only/u)
})

it('selects a poster version locally and summarizes its recorded costs when an open asset has no quote', async () => {
  const f = await fixture()
  const assets = join(f.project, 'assets')
  const at = '2026-12-08T00:00:00.000Z'
  await mkdir(assets)
  await writeFile(join(assets, 'asset-card.json'), JSON.stringify({ version: 1, items: [
    { id: 'a1', category: 'poster', name: '主海报', prompt: '片名', casting_key: 'legacy', picked: 1, versions: [
      { n: 1, state: 'done', at, quote_fen: null }, { n: 2, state: 'done', at, quote_fen: 20, file: 'assets/poster.png' },
    ] },
    { id: 'a2', category: 'scene', name: '前厅', prompt: '旧屋', versions: [] },
  ] }))
  const picked = await f.fetchRoute('/api/muse-asset/pick', { body: { id: 'a1', n: 2 } })
  expect(picked.status).toBe(200)
  const card = await f.card()
  expect(card.items[0]).toMatchObject({ picked: 2 })
  expect(card.items[0]).not.toHaveProperty('casting_key')
  expect(await f.call('muse_asset_card', { project: 'drama' })).toMatchObject({ left_to_make: 1, left_quote_fen: null,
    spent_fen: 20, items: [{ id: 'a1', image: 'assets/poster.png' }, { id: 'a2', state: 'not-made' }] })
})

it('reports missing asset selections and a missing workspace without starting a job', async () => {
  const f = await fixture()
  await f.call('muse_asset_card', LIST)
  const missing = await executeToolFixture(f.ctx, { name: 'muse_asset_card', arguments: {},
    callId: ToolCallId('asset-no-workspace'), signal: new AbortController().signal })
  expect(JSON.stringify(missing)).toContain('有工作目录')
  const wrongId = { id: 'missing', category: 'poster', name: '主海报', prompt: '选定海报' }
  expect(JSON.stringify(await f.raw('muse_asset_card', { project: 'drama', items: [wrongId] }))).toContain('资产卡里没有 missing')
  expect(JSON.stringify(await f.raw('muse_asset_generate', { project: 'drama', ids: ['missing'], request_id: 'asset-test-id' })))
    .toContain('资产卡里没有 missing')
  expect(f.client.submit).not.toHaveBeenCalled()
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

it('keeps a late publication with its original category when the asset is reclassified', async () => {
  const sync = fakeSync()
  const pending = Promise.withResolvers<AssetSyncPublished>()
  sync.publish.mockImplementationOnce(async () => await pending.promise)
  const f = await fixture('yes', sync)
  await f.call('muse_asset_card', { ...LIST, items: [LIST.items[0]] })
  const saved = await f.card()
  const at = new Date().toISOString()
  await writeFile(join(f.project, 'assets', 'asset-card.json'), JSON.stringify({ ...saved, items: saved.items.map(item => ({
    ...item, picked: 1, versions: [{ n: 1, state: 'done', at, quote_fen: 60, file: 'assets/角色/陈山-v1.png' }],
  })) }))
  try {
    await f.card()
    await vi.waitFor(() => { expect(sync.publish).toHaveBeenCalledTimes(1) }, { timeout: 5000 })
    await f.call('muse_asset_card', { project: 'drama', items: [{ id: 'a1', category: 'scene', name: '前厅', prompt: '大厅' }] })
  } finally {
    pending.resolve({ state: 'matchable', scriptId: 2708, assetId: 52, materialId: 900, hsAssetId: 'hs-900' })
  }
  await f.until(async () => (await f.card()).items[0]?.versions[0]?.jubian?.state === 'done')
  expect((await f.card()).items[0]).toMatchObject({ category: 'scene', picked: 1, versions: [
    { jubian: { asset_id: '41', publish_category: 'scene', state: 'done' },
      jubian_history: { character: { asset_id: '52', publish_category: 'character', state: 'done' } } },
  ] })
  expect(sync.publish.mock.calls.map(([request]) => request.kind)).toEqual(['character', 'scene'])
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

it('shows each change on the web console with names, states, costs and result references, never prompts, paths or job IDs', async () => {
  const posts: Array<Record<string, unknown>> = []
  const f = await fixture('yes', undefined, async (card) => { posts.push(card) })
  await f.call('muse_asset_card', LIST)
  await f.until(async () => posts.length > 0)
  expect(posts.at(-1)).toMatchObject({ project: '春山回眸见仙君', items: [{ id: 'a1', category: 'character', name: '陈山', ratio: '16:9', quote_fen: 60, versions: [] }, {}, { ratio: '9:16' }] })
  await f.call('muse_asset_generate', { project: 'drama', request_id: 'asset-k1' })
  f.jobs.set('job-1', job('job-1', 'done', { cost: { fen: 55, state: 'exact' } }))
  await f.until(async () => JSON.stringify(posts.at(-1)).includes('ref-job-1'))
  const last = posts.at(-1)
  expect(last).toMatchObject({ items: [{ picked: 1, versions: [{ n: 1, state: 'done', cost_fen: 55, ref: 'ref-job-1' }] }, {}, {}] })
  const text = JSON.stringify(posts)
  for (const hidden of ['prompt', 'job_id', 'request_id', 'file', 'assets/']) expect(text).not.toContain(hidden)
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

it.each([
  [null, /第 1 个资产不是对象/u],
  [{ ...made('a1', 'Scene', {}), ratio: 'invalid' }, /ratio/u],
  [{ ...made('a1', 'Scene', {}), files: 'asset.png' }, /files/u],
  [{ ...made('a1', 'Scene', {}), files: ['asset.png', 12] }, /files/u],
  [{ ...made('a1', 'Scene', {}), allow_text: 'yes' }, /allow_text/u],
  [made('a1', 'Scene', { quote_fen: -1 }), /第 1 版.*quote_fen/u],
  [made('a1', 'Scene', { quote_fen: 0.5 }), /第 1 版.*quote_fen/u],
  [{ ...made('a1', 'Scene', {}), versions: [null] }, /第 1 版/u],
] as const)('rejects an invalid saved asset and identifies the field', (item, message) => {
  expect(() => assetCardFrom({ version: 1, items: [item] })).toThrow(message)
})

it('reads saved references and keeps unknown quotes distinct from zero', () => {
  const item = { ...made('a1', '山景', { quote_fen: null, cost_fen: 0, jubian_history: { character: { state: 'obsolete' } } }, 'scene'),
    allow_text: false, files: ['assets/ref.png'], quote_fen: null }
  const card = assetCardFrom({ version: 1, items: [item] })
  expect(card.items[0]).toMatchObject({
    allow_text: false, files: ['assets/ref.png'], quote_fen: null, versions: [{ quote_fen: null, cost_fen: 0 }],
  })
  expect(card.items[0]?.versions[0]).not.toHaveProperty('jubian_history')
})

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

it('posts the latest card after a temporary console publication failure', async () => {
  const publish = vi.fn<(card: Record<string, unknown>) => Promise<void>>()
    .mockRejectedValueOnce(new Error('temporary console failure')).mockResolvedValue(undefined)
  const f = await fixture('yes', undefined, publish)
  await f.call('muse_asset_card', LIST)
  await vi.waitFor(() => { expect(publish).toHaveBeenCalledTimes(1) }, { timeout: 5000 })
  await f.call('muse_asset_card', { ...LIST, title: '新的项目名', items: [] })
  await vi.waitFor(() => {
    expect(publish).toHaveBeenLastCalledWith(expect.objectContaining({ project: '新的项目名' }))
  }, { timeout: 5000 })
  expect((await f.card()).items).toHaveLength(3)
})

it('keeps a generated image usable when the asset upload is refused', async () => {
  const sync = fakeSync()
  sync.upload.mockResolvedValueOnce({ state: 'refused', reason: '该项目暂时无法上传' })
  const f = await fixture('yes', sync)
  await f.call('muse_asset_card', { ...LIST, items: [LIST.items[1]] })
  f.client.job.mockResolvedValueOnce(job('job-1', 'done'))
  await f.call('muse_asset_generate', { project: 'drama', request_id: 'refused-upload' })
  await vi.waitFor(async () => {
    expect((await f.card()).items[0]).toMatchObject({
      picked: 1, versions: [{ state: 'done', jubian: { state: 'failed', reason: '该项目暂时无法上传' } }],
    })
  }, { timeout: 5000 })
  expect(sync.publish).not.toHaveBeenCalled()
})

it('submits idle assets and skips assets already making a version', async () => {
  const f = await fixture()
  await f.call('muse_asset_card', LIST)
  await f.call('muse_asset_generate', { project: 'drama', ids: ['a1'], request_id: 'started-job' })
  expect(await f.call('muse_asset_generate', { project: 'drama', ids: ['a1'], request_id: 'another-request' }))
    .toMatchObject({ state: 'nothing', skipped_making: ['a1'] })
  expect(await f.call('muse_asset_generate', { project: 'drama', ids: ['a1', 'a2'], request_id: 'idle-job' }))
    .toMatchObject({ state: 'submitted', submitted: 1, skipped_making: ['a1'] })
  expect((await f.card()).items.map(item => item.versions.length)).toEqual([1, 1, 0])
  expect(f.client.submit).toHaveBeenCalledTimes(2)
})

it('keeps the saved card when adding an asset would exceed the project limit', async () => {
  const f = await fixture()
  const items = Array.from({ length: 200 }, (_, index) => ({
    id: index === 0 ? 'legacy-entry' : `a${index + 1}`, category: 'scene', name: `场景 ${index + 1}`,
    prompt: '只供本地测试', quote_fen: 60, versions: [],
  }))
  await savedCard(f.project, items)
  const rejected = await f.raw('muse_asset_card', { project: 'drama', items: [{ category: 'prop', name: '旧钥匙', prompt: '雨中的钥匙' }] })
  expect(JSON.stringify(rejected)).toContain('一张资产卡最多 200 个资产')
  expect((await f.card()).items).toEqual(items)
  expect(f.client.quote).not.toHaveBeenCalled()
})

it('leaves an interrupted generation on disk for the next card read', async () => {
  const f = await fixture()
  const started = Promise.withResolvers<undefined>()
  f.client.job.mockImplementationOnce(async (_id, signal) => {
    if (signal === undefined) throw new Error('Expected a background job signal')
    signal.throwIfAborted()
    const pending = new Promise<never>((_resolve, reject) => {
      signal.addEventListener('abort', () => { reject(new Error('fixture job stopped')) }, { once: true })
    })
    started.resolve(undefined)
    return await pending
  })
  await f.call('muse_asset_card', { ...LIST, items: [LIST.items[1]] })
  await f.call('muse_asset_generate', { project: 'drama', request_id: 'interrupt' })
  await started.promise
  await f.fiber.dispose()
  const card = assetCardFrom(JSON.parse(await readFile(join(f.project, 'assets', 'asset-card.json'), 'utf8')))
  expect(card.items[0]?.versions[0]).toMatchObject({ state: 'making', job_id: 'job-1' })
  expect(f.client.media).not.toHaveBeenCalled()
})

it('keeps a generated file when reclassifying a version with no publication receipt', async () => {
  const f = await fixture()
  const file = 'assets/场景/山神庙-v1.png'
  await mkdir(join(f.project, 'assets', '场景'), { recursive: true })
  await writeFile(join(f.project, file), PNG)
  await savedCard(f.project, [made('a1', '山神庙', { file }, 'scene')])
  await f.call('muse_asset_card', { project: 'drama', items: [{ id: 'a1', category: 'poster', name: '旧山神庙', prompt: '海报背景' }] })
  const [asset] = (await f.card()).items
  expect(asset).toMatchObject({ category: 'poster', picked: 1, versions: [{ state: 'done', file }] })
  expect(asset?.versions[0]).not.toHaveProperty('jubian_history')
  expect(await readFile(join(f.project, file))).toEqual(PNG)
})

it('requires usable identifiers before reusing a legacy material receipt', () => {
  const receipt = { state: 'done', url: 'https://media.example/portrait.png', script_id: 7, asset_id: '9', material_id: 13 }
  const items = [{ asset_id: 'missing' }, { asset_id: '0' }, { material_id: 0 }, { script_id: 1.5 }].map((patch, index) =>
    made(String(index + 1), '旧角色', { jubian: { ...receipt, ...patch } }))
  const recovered = assetCardFrom({ version: 1, items })
  expect(recovered.items.map(item => item.versions[0]?.jubian?.state)).toEqual(['syncing', 'syncing', 'syncing', 'syncing'])
})

it('waits for a user selection before completing a legacy receipt with no casting key', async () => {
  const sync = fakeSync()
  const f = await fixture('yes', sync)
  const url = 'https://media.example/old-portrait.png'
  await savedCard(f.project, [made('a1', '陈山', {
    jubian: { state: 'syncing', status: 'hosting', url, script_id: 2708, asset_id: '71', material_id: 903 },
  })])
  await vi.waitFor(async () => {
    expect((await f.card()).items[0]?.versions[0]?.jubian?.reason).toBeDefined()
  }, { timeout: 5000 })
  expect(sync.upload).not.toHaveBeenCalled()
  expect(sync.selectVersion).not.toHaveBeenCalled()

  expect((await f.fetchRoute('/api/muse-asset/pick', { body: { id: 'a1', n: 1 } })).status).toBe(200)
  await vi.waitFor(async () => {
    expect((await f.card()).items[0]?.versions[0]?.jubian?.state).toBe('done')
  }, { timeout: 5000 })
  expect(sync.selectVersion).toHaveBeenCalledTimes(1)
  expect(sync.selectVersion.mock.calls[0]?.[0]).toMatchObject({ url, scriptId: 2708, assetId: 71, materialId: 903 })
  expect(sync.publish).not.toHaveBeenCalled()
})

it.each(['matchable', 'hosting'] as const)('confirms a current selection after a %s reply for an older operation', async (state) => {
  const sync = fakeSync()
  const f = await fixture('yes', sync)
  const pending = Promise.withResolvers<AssetSyncPublished>()
  const first = made('a1', '陈山', {})
  const selected = ['assets/角色/陈山-v1.png', 'assets/角色/陈山-v2.png']
  await savedCard(f.project, [{
    ...first, casting_key: 'old-casting-key', versions: [
      { n: 1, state: 'done', at: '2026-12-01', quote_fen: 60, file: selected[0] },
      { n: 2, state: 'done', at: '2026-12-01', quote_fen: 60, file: selected[1] },
    ],
  }])
  sync.publish.mockImplementationOnce(async () => await pending.promise)
  let castingKey: string | undefined
  try {
    await f.card()
    await vi.waitFor(() => { expect(sync.publish).toHaveBeenCalledTimes(1) }, { timeout: 5000 })
    expect((await f.fetchRoute('/api/muse-asset/pick', { body: { id: 'a1', n: 2 } })).status).toBe(200)
    const picked = await f.fetchRoute('/api/muse-asset/pick', { body: { id: 'a1', n: 1 } })
    expect(picked.status).toBe(200)
    const body = await picked.json() as { card: AssetCard }
    castingKey = body.card.items[0]?.casting_key
    expect(castingKey).toBeDefined()
    expect(castingKey).not.toBe('old-casting-key')
  } finally {
    pending.resolve({ state, scriptId: 2708, assetId: 49, materialId: 907, hsAssetId: 'hs-907' })
  }
  await vi.waitFor(async () => {
    expect((await f.card()).items[0]?.versions[0]?.jubian?.state).toBe('done')
  }, { timeout: 5000 })
  expect(sync.publish).toHaveBeenCalledTimes(1)
  expect(sync.selectVersion).toHaveBeenCalledTimes(1)
  expect(sync.selectVersion.mock.calls[0]?.[0]).toMatchObject({ castingKey, assetId: 49, materialId: 907 })
})

it('reports a blocked destination without replacing files in the asset directory', async () => {
  const f = await fixture()
  await f.call('muse_asset_card', { ...LIST, items: [LIST.items[1]] })
  const blocked = join(f.project, 'assets', '场景')
  await writeFile(blocked, 'existing file')
  await f.call('muse_asset_generate', { project: 'drama', request_id: 'blocked-folder' })
  f.jobs.set('job-1', job('job-1', 'done'))
  await vi.waitFor(async () => {
    const receipt = (await f.card()).items[0]?.versions[0]
    expect(receipt?.state).toBe('failed')
    expect(receipt?.reason).toContain('出好了但没存下来')
  }, { timeout: 5000 })
  expect(await readFile(blocked, 'utf8')).toBe('existing file')
})

it('registers and disposes the asset generation tool with the spending approval service', async () => {
  const f = await fixture()
  const released: string[] = []
  const allowMoneyAsks = vi.fn((tool: string) => () => { released.push(tool) })
  f.ctx.provide('approval', { allowMoneyAsks })
  await vi.waitFor(() => { expect(allowMoneyAsks).toHaveBeenCalledWith('muse_asset_generate') })
  await f.fiber.dispose()
  expect(released).toContain('muse_asset_generate')
})

it('keeps the asset identifier when a publication update omits it', async () => {
  const sync = fakeSync()
  const f = await fixture('yes', sync)
  const name = '第一集｜场景｜海边邮局'
  await savedCard(f.project, [made('a1', name, {}, 'scene')])
  sync.publish
    .mockResolvedValueOnce({ state: 'hosting', scriptId: 2708, assetId: null, materialId: null, hsAssetId: null })
    .mockResolvedValueOnce({ state: 'hosting', scriptId: 2708, assetId: 59, materialId: null, hsAssetId: null })
    .mockResolvedValueOnce({ state: 'matchable', scriptId: 2708, assetId: null, materialId: 902, hsAssetId: 'hs-902' })
  await vi.waitFor(async () => {
    expect((await f.card()).items[0]?.versions[0]?.jubian).toMatchObject({ state: 'done', asset_id: '59', material_id: 902 })
  }, { timeout: 5000 })
  expect(sync.publish).toHaveBeenCalledTimes(3)
  expect(sync.publish.mock.calls[0]?.[0].name).toBe(name)
})

it('persists a publication as syncing when the host closes in the middle of a request', async () => {
  const sync = fakeSync()
  const f = await fixture('yes', sync)
  const started = Promise.withResolvers<undefined>()
  sync.publish.mockImplementationOnce(async ({ signal }) => {
    if (signal === undefined) throw new Error('Expected a publication signal')
    signal.throwIfAborted()
    const pending = new Promise<never>((_resolve, reject) => {
      signal.addEventListener('abort', () => { reject(new Error('fixture publication stopped')) }, { once: true })
    })
    started.resolve(undefined)
    return await pending
  })
  await savedCard(f.project, [made('a1', '陈山', {})])
  await f.card()
  await started.promise
  await f.fiber.dispose()
  const card = assetCardFrom(JSON.parse(await readFile(join(f.project, 'assets', 'asset-card.json'), 'utf8')))
  const receipt = card.items[0]?.versions[0]?.jubian
  expect(receipt).toMatchObject({ state: 'syncing' })
  expect(receipt?.publish_key).toMatch(/^muse-asset-publish-/u)
})

it('preserves receipts for other categories when changing an asset again', async () => {
  const f = await fixture()
  const receipt = (asset: number) => ({
    state: 'done', url: 'https://media.example/' + String(asset) + '.png', script_id: 4, asset_id: String(asset), material_id: asset + 10,
  })
  await savedCard(f.project, [made('a1', '陈山', {
    jubian: receipt(1), jubian_history: { scene: receipt(2), prop: receipt(3) },
  })])
  await f.call('muse_asset_card', { project: 'drama', items: [{ id: 'a1', category: 'scene', name: '雨夜车站', prompt: '街角的车站' }] })
  const [item] = (await f.card()).items
  expect(item).toMatchObject({
    category: 'scene',
    versions: [{ jubian: { asset_id: '2' }, jubian_history: { character: { asset_id: '1' }, prop: { asset_id: '3' } } }],
  })
  expect(item?.versions[0]?.jubian_history).not.toHaveProperty('scene')
})

it('does not discard evidence of an incomplete legacy publication', () => {
  const receipts = [{ state: 'failed', asset_id: '42' }, { state: 'failed', url: 'https://media.example/old.png' }, { state: 'failed' }]
  const recovered = assetCardFrom({ version: 1, items: receipts.map((jubian, index) => made(String(index), '旧场景', { jubian }, 'scene')) })
  expect(recovered.items.map(item => item.versions[0]?.jubian?.state)).toEqual(['syncing', 'syncing', 'failed'])
})

it('lets the next reconciliation use the confirmation key saved with an earlier deployment', async () => {
  const sync = fakeSync()
  const f = await fixture('yes', sync)
  const url = 'https://media.example/old.png'
  const key = 'older-stored-publication'
  await savedCard(f.project, [made('a1', '山神庙', {
    jubian: { state: 'syncing', publish_key: key, publish_name: '山神庙', publish_category: 'scene', url, parent_asset_id: null },
  }, 'scene')])
  await vi.waitFor(async () => {
    expect((await f.card()).items[0]?.versions[0]?.jubian?.state).toBe('done')
  }, { timeout: 5000 })
  expect(sync.upload).not.toHaveBeenCalled()
  expect(sync.publish.mock.calls[0]?.[0]).toMatchObject({ key, url, castingKey: key + '-confirm' })
})

it('removes an asset from the card while preserving files and unknown prices', async () => {
  const f = await fixture()
  const path = join(f.project, 'assets', '场景')
  await mkdir(path, { recursive: true })
  const file = join(path, '山神庙-v1.png')
  await writeFile(file, PNG)
  await savedCard(f.project, [made('a1', '山神庙', { file: 'assets/场景/山神庙-v1.png' }, 'scene')])
  f.client.quote.mockRejectedValueOnce(new MuseGenerationError('upstream-unavailable'))
  const response = await f.call('muse_asset_card', { project: 'drama', remove: ['a1'], items: [LIST.items[0]] })
  expect(response.notes).toEqual([expect.stringContaining('暂时报不出价')])
  f.client.quote.mockResolvedValueOnce({ fen: null, basis: 'gpt-image-2', model: 'gpt-image-2' })
  const quoted = await f.call('muse_asset_card', { project: 'drama', items: [LIST.items[0]] })
  expect(quoted).toMatchObject({ left_quote_fen: null })
  expect((await f.card()).items.find(item => item.name === '陈山')?.quote_fen).toBeNull()
  expect(await readFile(file)).toEqual(PNG)
})

it('keeps previous versions when retrying a generation without an upstream reason', async () => {
  const f = await fixture()
  await savedCard(f.project, [made('a1', '陈山', {})])
  f.client.submit.mockRejectedValueOnce(new MuseGenerationError('forbidden'))
  const request = { project: 'drama', ids: ['a1'], request_id: 'retry-a-version' }
  expect(await f.call('muse_asset_generate', request)).toMatchObject({ submitted: 0 })
  expect((await f.card()).items[0]?.versions).toMatchObject([{ n: 1, state: 'done' }, { n: 2, state: 'failed', reason: 'forbidden' }])
  expect(await f.call('muse_asset_generate', request)).toMatchObject({ submitted: 1 })
  expect((await f.card()).items[0]?.versions).toMatchObject([{ n: 1, state: 'done' }, { n: 2, state: 'making' }])
})

it('labels a failed submission without a provider error and gives unrelated output no project', async () => {
  const f = await fixture('yes', undefined, undefined, undefined, images => ({
    ...images, submit: async () => ({
      state: 'submitted', result: {}, items: [{ index: 1, request_id: brandString<MuseGenerationRequestId>('failed-on-submit'), fen: null }],
    }),
  }))
  await f.call('muse_asset_card', { ...LIST, items: [LIST.items[0]] })
  await f.call('muse_asset_generate', { project: 'drama', request_id: 'no-failure-reason' })
  expect((await f.card()).items[0]?.versions[0]).toMatchObject({ state: 'failed', reason: 'unavailable', quote_fen: null })
  expect(f.ctx.tools.get('muse_asset_card')?.output.presentationMeta?.({}, {})).toEqual({ kind: 'muse_asset_card', project: null })
})

it('keeps the generation resumable when closing during image saving', async () => {
  const started = Promise.withResolvers<undefined>()
  const f = await fixture('yes', undefined, undefined, undefined, images => ({
    ...images, saveInto: async (_root, _segments, _job, _stem, signal) => {
      const pending = new Promise<never>((_resolve, reject) => {
        signal.addEventListener('abort', () => { reject(new Error('fixture image saving stopped')) }, { once: true })
      })
      started.resolve(undefined)
      return await pending
    },
  }))
  await f.call('muse_asset_card', { ...LIST, items: [LIST.items[1]] })
  f.client.job.mockResolvedValueOnce(job('job-1', 'done'))
  await f.call('muse_asset_generate', { project: 'drama', request_id: 'close-during-save' })
  await started.promise
  await f.fiber.dispose()
  const saved = assetCardFrom(JSON.parse(await readFile(join(f.project, 'assets', 'asset-card.json'), 'utf8')))
  expect(saved.items[0]?.versions[0]).toMatchObject({ state: 'making', job_id: 'job-1' })
})

it('returns the storage error when an asset directory cannot be created', async () => {
  const f = await fixture()
  await savedCard(f.project, [made('a1', '海边邮局', {}, 'poster')])
  vi.mocked(mkdir).mockRejectedValueOnce('素材目录暂不可写')
  const response = await f.fetchRoute('/api/muse-asset/pick', { body: { id: 'a1', n: 1 } })
  expect(response.status).toBe(500)
  expect(await response.json()).toEqual({ error: '素材目录暂不可写' })
  expect((await f.card()).items[0]?.picked).toBe(1)
})

it('reports when a workspace disappears between checking the root and resolving the default project', async () => {
  const f = await fixture()
  const fs = await vi.importActual<typeof import('node:fs/promises')>('node:fs/promises')
  vi.mocked(realpath).mockImplementationOnce(fs.realpath).mockRejectedValueOnce(new Error('workspace changed'))
  await expect(assetProject(f.project, undefined)).rejects.toThrow('找不到项目文件夹 .')
})

it('keeps the next card request usable when an earlier request fails', async () => {
  const f = await fixture()
  await savedCard(f.project, [made('a1', '海边邮局', {}, 'poster')])
  const entered = Promise.withResolvers<undefined>()
  const resolvePath = Promise.withResolvers<undefined>()
  const release = Promise.withResolvers<undefined>()
  const fs = await vi.importActual<typeof import('node:fs/promises')>('node:fs/promises')
  vi.mocked(readFile).mockImplementationOnce(async () => {
    entered.resolve(undefined)
    await release.promise
    throw new Error('first card read failed')
  })
  const first = f.fetchRoute('/api/muse-asset/card')
  await entered.promise
  vi.mocked(stat).mockImplementationOnce(async (...args) => {
    const info = await fs.stat(...args)
    resolvePath.resolve(undefined)
    return info
  })
  const second = f.fetchRoute('/api/muse-asset/card')
  try {
    await resolvePath.promise
    await new Promise<void>((resolve) => { setImmediate(resolve) })
  } finally {
    release.resolve(undefined)
  }
  expect((await first).status).toBe(500)
  expect((await second).status).toBe(200)
})

it('does not post a card removed before the queued web publication', async () => {
  const publish = vi.fn<(_card: Record<string, unknown>) => Promise<void>>().mockResolvedValue(undefined)
  const f = await fixture('yes', undefined, publish)
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  try {
    await f.call('muse_asset_card', LIST)
    await rm(join(f.project, 'assets', 'asset-card.json'))
    await vi.advanceTimersByTimeAsync(10)
    await f.fiber.dispose()
    expect(publish).not.toHaveBeenCalled()
  } finally {
    vi.useRealTimers()
  }
})

it('does not restore a version removed from a card during image saving', async () => {
  const entered = Promise.withResolvers<undefined>()
  const release = Promise.withResolvers<undefined>()
  const finished = Promise.withResolvers<Awaited<ReturnType<MuseImageGeneration['saveInto']>>>()
  const f = await fixture('yes', undefined, undefined, undefined, images => ({
    ...images, saveInto: async (...params) => {
      entered.resolve(undefined)
      await release.promise
      const result = images.saveInto(...params)
      finished.resolve(result)
      return await result
    },
  }))
  f.client.job.mockResolvedValueOnce(job('job-1', 'done'))
  await f.call('muse_asset_card', { ...LIST, items: [LIST.items[1]] })
  await f.call('muse_asset_generate', { project: 'drama', request_id: 'removed-version' })
  try {
    await entered.promise
    const snapshot = await f.card()
    await savedCard(f.project, snapshot.items.map(item => ({ ...item, versions: [] })))
  } finally {
    release.resolve(undefined)
  }
  const files = await finished.promise
  expect(files.filter(file => 'path' in file)).toHaveLength(1)
  await f.fiber.dispose()
  const card = assetCardFrom(JSON.parse(await readFile(join(f.project, 'assets', 'asset-card.json'), 'utf8')))
  expect(card.items[0]?.versions).toEqual([])
})

it('cancels an unsent web publication when the asset card service unloads', async () => {
  const publish = vi.fn<(_card: Record<string, unknown>) => Promise<void>>().mockResolvedValue(undefined)
  const f = await fixture('yes', undefined, publish)
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  try {
    await f.call('muse_asset_card', LIST)
    const pending = vi.getTimerCount()
    expect(pending).toBeGreaterThan(0)
    await f.fiber.dispose()
    expect(vi.getTimerCount()).toBeLessThan(pending)
    await vi.advanceTimersByTimeAsync(10)
    expect(publish).not.toHaveBeenCalled()
  } finally {
    vi.useRealTimers()
  }
})
