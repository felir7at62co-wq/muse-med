/** Real Loader, session model and native free-write paths with an offline Jubian server. */
import { executeModelToolFixture } from '@deepseek-ai/dsh-tool-testkit'
import { copyFile, mkdir, readFile, stat, symlink, unlink, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import { defineTool } from '@deepseek-ai/dsh-tools'
import * as Publication from '@deepseek-ai/dsh-tool-jubian'
import { credentialRef } from '@deepseek-ai/dsh-credentials'
import { frozenStoryboardSelection, registerProductionTool } from '../src/production.ts'
import { sessionDurationBudget } from '../src/session-video.ts'
import { SessionId } from '@deepseek-ai/dsh-session'
import { createUserMessage, ToolCallId } from '@deepseek-ai/dsh-llm'
import { encodeVoiceSlot, stableSha256 } from '@deepseek-ai/dsh-jubian-api'
import type { ProductionConfig } from '../src/production.ts'
import type { ProductionPlan } from '../src/production-types.ts'
import { MemoryCredentials } from '../../../credentials/credentials/tests/memory.ts'
import { sessionVideoShot } from './fixtures/session-video.ts'
import { actionShot, speakingShot, tempDir, cleanup } from './harness.ts'
import type { Config } from '../src/index.ts'
import { productionHash } from '../src/production-plan.ts'
import * as AtomicWrite from '@deepseek-ai/dsh-atomic-write'

const disposers: Array<() => Promise<unknown>> = []
afterEach(async () => {
  for (const dispose of disposers.splice(0).reverse()) await dispose()
  vi.restoreAllMocks()
  vi.unstubAllEnvs()
})

async function fixture(options: ProductionConfig = {}, useDefault = true, register = true,
  planPolicy: Pick<Config, 'emptyShotMaxSeconds' | 'repetitiveShotThreshold'> = {}) {
  const root = await tempDir(); disposers.push(() => cleanup(root))
  const catalogue = JSON.parse(await readFile(new URL('../../../jubian/jubian-api/tests/fixtures/catalogue-20261016.json',
    import.meta.url), 'utf8')) as Record<string, unknown>
  const assets = [
    { id: 101, scriptId: 4908, assetType: 1, assetName: '苏晚（红婚服）', assetUrl: 'https://cdn.example.test/red.png', delFlag: '0' },
    { id: 102, scriptId: 4908, assetType: 1, assetName: '苏晚（白中衣）', assetUrl: 'https://cdn.example.test/white.png', delFlag: '0' },
    { id: 201, scriptId: 4908, assetType: 2, assetName: '后厨', assetUrl: 'https://cdn.example.test/kitchen.png', delFlag: '0' },
  ]
  const materials = assets.map(row => ({ id: row.id + 1000, scriptId: 4908, assetId: row.id,
    hsAssetId: `asset-${row.id}`, assetName: row.assetName, assetUrl: row.assetUrl, isUsed: 1, hsAssetStatus: 'Active' }))
  const cards = new Map<number, Record<string, unknown>>()
  const calls: { method: string; path: string; body: Record<string, unknown> | undefined }[] = []
  let unknownCreate = false, stringInventory = false
  let transform: ((path: string, data: unknown) => unknown) | undefined
  const transport = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
    const address = new URL(input instanceof Request ? input.url : String(input))
    if (address.hostname !== 'production.invalid') throw new Error('Unexpected provider host')
    const method = init?.method ?? 'GET'
    const body = typeof init?.body === 'string' ? JSON.parse(init.body) as Record<string, unknown> : undefined
    calls.push({ method, path: address.pathname, body })
    let data: unknown
    if (address.pathname === '/model/charge/getSelectList') data = catalogue['1']
    else if (address.pathname === '/aigc/script/4908') data = { id: 4908, scriptName: 'Production fixture' }
    else if (address.pathname === '/aigc/episode/list') data = { total: 1, rows: [{ id: 102505, scriptId: 4908, episodeCount: 1 }] }
    else if (address.pathname === '/aigc/asset/list') data = { total: assets.length, rows: assets }
    else if (address.pathname === '/aigc/material/list') data = { total: materials.length, rows: materials }
    else if (/^\/aigc\/asset\/\d+$/u.test(address.pathname)) data = assets.find(row => row.id === Number(address.pathname.split('/').at(-1)))
    else if (address.pathname === '/aigc/storyboard/list') data = { total: cards.size, rows: [...cards.values()] }
    else if (/^\/aigc\/storyboard\/\d+$/u.test(address.pathname)) data = cards.get(Number(address.pathname.split('/').at(-1)))
    else if (address.pathname.includes('/video/task')) data = { total: 0, rows: [] }
    else if (address.pathname === '/aigc/storyboard' && body && method === 'POST') {
      const id = 10000 + cards.size
      const model = JSON.parse(String(body.modelConfig)) as Record<string, unknown>
      cards.set(id, { ...body, id, storyboardMaterialList: [], modelConfig: JSON.stringify({ ...model, materialList: [] }) })
      if (unknownCreate) throw new Error('Connection lost after creation')
      data = { id }
    } else if (address.pathname === '/aigc/storyboard' && body && method === 'PUT') {
      if (body.isGenerate !== 0) throw new Error('A free production write tried to generate a video')
      cards.set(Number(body.id), structuredClone(body)); data = body.id
    } else throw new Error(`Unexpected ${method} ${address.pathname}`)
    if (stringInventory && data && typeof data === 'object' && 'rows' in data && Array.isArray(data.rows)) {
      data = { ...data, rows: data.rows.map((row: Record<string, unknown>) => ({ ...row,
        ...Object.fromEntries(['id', 'scriptId', 'assetId', 'episodeId', 'episodeCount', 'assetType', 'isUsed']
          .filter(key => row[key] !== undefined).map(key => [key, String(row[key])])) })) }
    }
    if (transform) data = await transform(address.pathname, data)
    return new Response(JSON.stringify({ code: 200, data }))
  })
  disposers.push(async () => { transport.mockRestore() })
  await writeFile(join(root, 'project_config.json'), JSON.stringify({ jubian_script_id: 4908 }))
  const source = [1, 2].map(number => speakingShot(number, '苏晚：我会好~好~享~用~的~', [
    '出镜人物：苏晚', '核心场景：后厨', '发声类型：dialogue', '时长：8秒',
  ])).join('\n\n')
  const script = join(root, 'shots.txt'); await writeFile(script, source)
  const f = await sessionVideoShot(root, { reviewMode: 'advisory', sessionVideoSelection: true, ...planPolicy,
    productionPackaging: register, production: { baseUrl: 'https://production.invalid', workspaceSecrets: false,
      ledgerRoot: join(root, 'ledger'), ...options } }, useDefault)
  disposers.push(f.dispose)
  await f.ctx.plugin(MemoryCredentials, { JUBIANAI_ADMIN_TOKEN: 'offline-test-token' })
  const agent = await f.create('session-production')
  let count = 0
  const call = async (args: Record<string, unknown>, agentless = false, currentAgent = agent) => {
    const result = await executeModelToolFixture(f.ctx, { ...(agentless ? {} : { agent: currentAgent }), name: 'muse_production', arguments: args,
      callId: ToolCallId(`production-${++count}`), signal: new AbortController().signal })
    if (result.isError) throw new Error(JSON.stringify(result.content))
    const block = result.content[0]
    if (block?.type !== 'text') throw new Error('Missing production report')
    return JSON.parse(block.text) as Record<string, unknown>
  }
  const preview = (args: Record<string, unknown> = {}) => call({ method: 'preview', project_dir: root, script, episode: 1, ratio: '16:9', gen_type: 3,
    requirements: [{ shot: 1, kind: 'character', name: '苏晚', state: '红婚服' },
      { shot: 2, kind: 'character', name: '苏晚', state: '白中衣' }], ...args })
  return { ...f, agent, root, script, source, assets, materials, cards, calls, call, preview,
    unknownCreate: () => { unknownCreate = true }, stringInventory: () => { stringInventory = true },
    respond: (fn: typeof transform) => { transform = fn } }
}

it('previews appearances under Loader and publishes a batch once with actual image readback and no generation', async () => {
  const f = await fixture(), report = await f.preview()
  expect(report).toMatchObject({ mode: 'advisory', paid_requests: 0, summary: { packages: 1, unresolved: 2 } })
  expect(f.calls.every(call => call.method === 'GET')).toBe(true)
  const path = String(report.plan_path)
  const stored = JSON.parse(await readFile(path, 'utf8')) as { packages: { images: { asset_id: number }[] }[] }
  expect(stored.packages[0]?.images.map(row => row.asset_id)).toEqual([101, 201, 102])
  const applied = await f.call({ method: 'apply', plan_path: path })
  const manifestPath = join(f.root, 'episode_packages', '01', 'package.json')
  expect(applied, JSON.stringify(applied)).toMatchObject({ paid_requests: 0, saved: 1,
    source_manifest: { status: 'published', path: manifestPath } })
  const manifestBytes = await readFile(manifestPath, 'utf8')
  const manifest: unknown = JSON.parse(manifestBytes)
  expect(applied.source_manifest).toMatchObject({ sha256: productionHash(manifestBytes) })
  expect(manifest).toMatchObject({ operation: 'muse_production', mode: 'advisory', episode: '01',
    media_acceptance: false, plan_path: path, source_sha256: productionHash(f.source),
    video_tasks: [{ index: 1, shots: [1, 2], storyboard_id: 10000,
      material_bindings: [expect.objectContaining({ materialAssetId: 101 }),
        expect.objectContaining({ materialAssetId: 201 }), expect.objectContaining({ materialAssetId: 102 })] }] })
  expect(manifest).not.toHaveProperty('content_review')
  await expect(readFile(join(f.root, 'reviews', 'ep01-p01.json'))).rejects.toThrow()
  expect(f.cards.size).toBe(1)
  const writes = f.calls.filter(call => ['POST', 'PUT'].includes(call.method) && call.path === '/aigc/storyboard')
  expect(writes.length).toBeGreaterThan(0)
  expect(writes.every(call => call.body?.isGenerate === 0)).toBe(true)
  expect(await f.call({ method: 'apply', plan_path: path })).toMatchObject({ saved: 1,
    source_manifest: { status: 'unchanged', sha256: productionHash(manifestBytes) } })
  expect(await readFile(manifestPath, 'utf8')).toBe(manifestBytes)
  expect(f.calls.filter(call => ['POST', 'PUT'].includes(call.method) && call.path === '/aigc/storyboard')).toHaveLength(writes.length)
  expect(await readFile(f.script, 'utf8')).toBe(f.source)
  const registry = f.ctx.tools
  await f.ctx.fiber.dispose()
  expect(registry.get('muse_production')).toBeUndefined()
})

it('recovers the same frozen episode model for both registered tools without selecting a default for the new worker', async () => {
  const f = await fixture(), before = await f.preview(), path = String(before.plan_path)
  f.ctx.provide('sessionCoordinator', { mode: { unattended: true } } as never)
  const worker = await f.create('worker-frozen-model')
  const initialize = vi.spyOn(f.service, 'initialize')
  const shot = await f.run(worker, { method: 'validate', project: f.root, script: f.script, episode: 1 })
  expect(shot.duration_budget?.selection?.model_id).toBe((before.model as ProductionPlan['model']).modelId)
  expect(shot.warnings.map(warning => warning.code)).toContain('session_video_frozen_preview')
  const updated = await f.call({ method: 'update', plan_path: path }, false, worker)
  expect(updated.model).toEqual(before.model)
  const applied = await f.call({ method: 'apply', plan_path: path }, false, worker)
  expect(applied).toMatchObject({ saved: 1, paid_requests: 0, warnings: [expect.stringContaining('冻结')] })
  expect(f.service.current(worker)).toBeNull()
  expect(initialize).not.toHaveBeenCalled()
})

it('keeps free script checks running and declines a configured default when an unattended episode has no frozen evidence', async () => {
  const f = await fixture()
  f.ctx.provide('sessionCoordinator', { mode: { unattended: true } } as never)
  const initialize = vi.spyOn(f.service, 'initialize')
  const shot = await f.run(f.agent, { method: 'validate', project: f.root, script: f.script, episode: 1 })
  expect(shot.duration_budget).toMatchObject({ selection: null })
  expect(await sessionDurationBudget(f.ctx, f.agent, undefined, [])).toMatchObject({ selection: null })
  await expect(f.preview()).rejects.toThrow('冻结预览')
  expect(f.calls.some(call => call.method !== 'GET')).toBe(false)
  expect(initialize).not.toHaveBeenCalled()
})

it('recovers a preview written through a project directory alias while rejecting different or unavailable source paths', async () => {
  const f = await fixture()
  const scratch = await tempDir(); disposers.push(() => cleanup(scratch))
  const alias = join(scratch, 'project')
  await symlink(f.root, alias, 'junction')
  const before = await f.preview({ project_dir: alias, script: join(alias, 'shots.txt') })
  const saved = JSON.parse(await readFile(String(before.plan_path), 'utf8')) as ProductionPlan
  const select = (plan: ProductionPlan) => frozenStoryboardSelection(f.script, f.root, 1, () => f.service.catalogue(), plan)
  await writeFile(join(scratch, 'other.txt'), f.source)
  expect(await select({ ...saved, source_path: join(scratch, 'other.txt') })).toBeNull()
  expect(await select({ ...saved, source_path: join(scratch, 'missing.txt') })).toBeNull()
  expect(await select({ ...saved, project_dir: scratch })).toBeNull()
  expect(await frozenStoryboardSelection(join(scratch, 'other.txt'), f.root, 1, () => f.service.catalogue(),
    { ...saved, source_path: join(scratch, 'other.txt') })).toBeNull()

  f.ctx.provide('sessionCoordinator', { mode: { unattended: true } } as never)
  const worker = await f.create('worker-frozen-alias')
  const initialize = vi.spyOn(f.service, 'initialize')
  const shot = await f.run(worker, { method: 'validate', project: f.root, script: f.script, episode: 1 })
  expect(shot.duration_budget?.selection?.model_id).toBe(saved.model.modelId)
  const updated = await f.call({ method: 'update', plan_path: before.plan_path }, false, worker)
  expect(updated.model).toEqual(before.model)
  expect(initialize).not.toHaveBeenCalled()
  expect(f.calls.every(call => call.method === 'GET')).toBe(true)
})

it('isolates different episodes, changed scripts and incompatible catalogue rows on cold resume', async () => {
  const f = await fixture(), before = await f.preview(), path = String(before.plan_path)
  f.ctx.provide('sessionCoordinator', { mode: { unattended: true } } as never)
  const worker = await f.create('worker-wrong-frozen-spec')
  const args = { method: 'validate', project: f.root, script: f.script, episode: 2 }
  expect((await f.run(worker, args)).duration_budget?.selection).toBeNull()
  await writeFile(f.script, f.source + '\n')
  expect((await f.run(worker, { ...args, episode: 1 })).duration_budget?.selection).toBeNull()
  expect(await f.call({ method: 'apply', plan_path: path }, false, worker)).toMatchObject({ status: 'source_changed' })
  await writeFile(f.script, f.source)
  const live = await f.service.catalogue()
  const catalogue = vi.spyOn(f.service, 'catalogue')
  catalogue.mockResolvedValue(live.map(option => ({ ...option, standardId: option.standardId + 1 })))
  expect((await f.run(worker, { ...args, episode: 1 })).duration_budget?.selection).toBeNull()
  expect(await f.call({ method: 'apply', plan_path: path }, false, worker)).toMatchObject({ status: 'model_selection_changed' })
  expect(f.cards.size).toBe(0)
  catalogue.mockResolvedValue(live.map(option => ({ ...option, maxDurationSeconds: 4 })))
  expect(await f.call({ method: 'apply', plan_path: path }, false, worker)).toMatchObject({ saved: 0,
    results: [{ status: 'model_duration_conflict', paid_requests: 0 }] })
})

it('reads only uniquely verifiable stored model choices, even with competing, damaged or unsupported previews', async () => {
  const f = await fixture(), readCatalogue = () => f.service.catalogue()
  expect(await frozenStoryboardSelection(f.script, f.root, undefined, readCatalogue)).toBeNull()
  expect(await frozenStoryboardSelection(f.script, join(f.root, 'other-project'), 1, readCatalogue)).toBeNull()
  const report = await f.preview()
  const stored = JSON.parse(await readFile(String(report.plan_path), 'utf8')) as ProductionPlan
  const directory = join(f.root, '.muse', 'production')
  await writeFile(join(directory, 'a'.repeat(64) + '.json'), 'incomplete')
  const select = (options: ReturnType<typeof readCatalogue>) => frozenStoryboardSelection(f.script, f.root, 1, () => options)
  expect((await select(readCatalogue()))?.modelId).toBe(stored.model.modelId)
  const same = (await readCatalogue()).filter(x => x.modelId === stored.model.modelId && x.platformId === stored.model.platformId
    && x.resolution === stored.model.resolution && x.standardId === stored.model.standardId)
  expect(await select(Promise.resolve([...same, ...same]))).toBeNull()
  expect(await select(Promise.resolve(same.map(x => ({ ...x, maxDurationSeconds: null }))))).toBeNull()
  const { fingerprint: _old, ...body } = stored
  body.model = { ...body.model, standardId: 9999 }
  const fingerprint = stableSha256(body)
  await writeFile(join(directory, fingerprint + '.json'), JSON.stringify({ ...body, fingerprint }))
  expect(await select(readCatalogue())).toBeNull()
})

it('surfaces unreadable preview storage and rechecks the live specification before each restored free card save', async () => {
  const f = await fixture()
  const directory = join(f.root, '.muse', 'production')
  await mkdir(join(f.root, '.muse'), { recursive: true })
  await writeFile(directory, 'not a directory')
  await expect(frozenStoryboardSelection(f.script, f.root, 1, () => f.service.catalogue())).rejects.toBeDefined()
  await unlink(directory)
  const before = await f.preview(), path = String(before.plan_path)
  f.ctx.provide('sessionCoordinator', { mode: { unattended: true } } as never)
  const worker = await f.create('worker-catalogue-drift')
  const changeId = (data: unknown, root: boolean) => (data as { id: number; videoStandards: { id: number }[] }[]).map(model =>
    ({ ...model, id: model.id + Number(root), videoStandards: model.videoStandards.map(row => ({ ...row, id: row.id + 1 })) }))
  f.respond((url, data) => url === '/model/charge/getSelectList' ? changeId(data, true) : data)
  await expect(f.call({ method: 'update', plan_path: path }, false, worker)).rejects.toThrow('规格已变化')
  f.respond((url, data) => url === '/model/charge/getSelectList' ? changeId(data, false) : data)
  await expect(f.call({ method: 'update', plan_path: path }, false, worker)).rejects.toThrow('计费规格不同')
  const result = await f.call({ method: 'apply', plan_path: path }, false, worker)
  expect(result).toMatchObject({ paid_requests: 0, saved: 0, results: [{ status: 'reconcile_required' }] })
  expect(JSON.stringify(result.results)).toContain('计费规格')
  expect(f.cards.size).toBe(0)
})

it('freezes the live reference mode for Huan Chang production with images and requires a refresh for old plans', async () => {
  const f = await fixture()
  const selection = (await f.service.initialize(f.agent))!
  const catalogue: unknown = JSON.parse(await readFile(new URL(
    '../../../jubian/jubian-api/tests/fixtures/catalogue-huanchang-20261114.json', import.meta.url), 'utf8'))
  vi.spyOn(f.service, 'current').mockReturnValue({ ...selection, key: '93:480p', modelId: 'doubao-seedance-2.5',
    platformId: 'FZ_HUAN_CHANG', standardId: 93, resolution: '480p', genTypes: [3, 4] })
  f.respond((path, data) => path === '/model/charge/getSelectList' ? catalogue : data)

  const report = await f.preview({ gen_type: 4 })
  const referenceMode = { genType: 3, modelGenerationTypeId: 114 }
  const promptMode = { genType: 4, modelGenerationTypeId: 113 }
  expect(report.model).toMatchObject(referenceMode)
  const plan = JSON.parse(await readFile(String(report.plan_path), 'utf8')) as ProductionPlan
  expect(plan.packages.some(pack => pack.images.length > 0)).toBe(true)

  const { fingerprint: _fingerprint, ...body } = plan
  const oldBody = { ...body, model: { ...body.model, ...promptMode } }
  const oldFingerprint = stableSha256(oldBody)
  const oldPlanPath = join(f.root, '.muse', 'production', `${oldFingerprint}.json`)
  const oldBytes = JSON.stringify({ ...oldBody, fingerprint: oldFingerprint })
  await writeFile(oldPlanPath, oldBytes)
  expect(await f.call({ method: 'apply', plan_path: oldPlanPath })).toMatchObject({
    status: 'reference_video_mode_needs_update', paid_requests: 0,
  })
  expect(f.calls.every(call => call.method === 'GET')).toBe(true)
  const updated = await f.call({ method: 'update', plan_path: oldPlanPath })
  expect(updated.model).toMatchObject(referenceMode)
  expect(await readFile(oldPlanPath, 'utf8')).toBe(oldBytes)
  expect(await f.call({ method: 'apply', plan_path: updated.plan_path })).toMatchObject({ saved: 1, paid_requests: 0 })
  const writes = f.calls.filter(call => ['POST', 'PUT'].includes(call.method) && call.path === '/aigc/storyboard')
  expect(writes.length).toBeGreaterThan(0)
  for (const { body: saved } of writes) {
    expect(saved?.isGenerate).toBe(0)
    expect(JSON.parse(String(saved?.modelConfig))).toMatchObject(referenceMode)
  }

  f.assets.length = 0
  f.materials.length = 0
  expect((await f.preview({ gen_type: 4 })).model).toMatchObject(promptMode)
})

it('keeps the previous manifest when one package has an uncertain free-write outcome', async () => {
  const f = await fixture(), report = await f.preview()
  const path = join(f.root, 'episode_packages', '01', 'package.json')
  await mkdir(join(f.root, 'episode_packages', '01'), { recursive: true })
  const before = '{"previous":"retained"}\n'; await writeFile(path, before)
  f.unknownCreate()
  expect(await f.call({ method: 'apply', plan_path: report.plan_path })).toMatchObject({ saved: 0,
    source_manifest: { status: 'not_published', reason: 'package_results_incomplete' } })
  expect(await readFile(path, 'utf8')).toBe(before)
})

it('requires a refreshed plan for a saved offscreen prop reference and continues the independent package', async () => {
  const f = await fixture()
  const prop = { id: 301, scriptId: 4908, assetType: 3, assetName: '三足铜蟾',
    assetUrl: 'https://cdn.example.test/toad.png', delFlag: '0' }
  f.assets.push(prop)
  f.materials.push({ id: 1301, scriptId: 4908, assetId: 301, hsAssetId: 'asset-301',
    assetName: prop.assetName, assetUrl: prop.assetUrl, isUsed: 1, hsAssetStatus: 'Active' })
  await f.service.initialize(f.agent)
  const short = (await f.service.catalogue()).find(item => item.maxDurationSeconds === 15)!
  await f.service.select(f.agent, short.key, f.service.current(f.agent)!.revision)
  const initial = await f.preview()
  expect(await f.call({ method: 'apply', plan_path: initial.plan_path })).toMatchObject({ saved: 2 })
  const originalFirstCard = structuredClone(f.cards.get(10000))
  const manifestPath = join(f.root, 'episode_packages', '01', 'package.json')
  const originalManifest = await readFile(manifestPath, 'utf8')

  const dialogue = '铜蟾：你仔细听。'
  const visible = '画面：苏晚低头端详三足铜蟾。'
  const offscreen = '画面：苏晚低头，器物不在画面内、不开口。'
  const secondDialogue = '苏晚：这回我听明白了。'
  const source = [speakingShot(1, dialogue, ['出镜人物：苏晚', '核心场景：后厨', '关键道具：三足铜蟾',
    visible, '发声类型：心声', '时长：8秒']), speakingShot(2, secondDialogue,
    ['出镜人物：苏晚', '核心场景：后厨', '发声类型：dialogue', '时长：8秒'])].join('\n\n')
  await writeFile(f.script, source)
  const preview = await f.preview()
  const { fingerprint: _previewFingerprint, ...legacy } = JSON.parse(await readFile(String(preview.plan_path), 'utf8')) as ProductionPlan
  const firstPack = legacy.packages[0]!
  expect(legacy.matches).toContainEqual(expect.objectContaining({ shot: 1, kind: 'prop', selected_asset_id: 301 }))
  expect(firstPack.prompt).toContain('@[三足铜蟾](asset_301)')
  expect(firstPack.prompt).toContain(visible)
  // Preserve the old compiler's binding while bringing the signed fixture and source onto the same raw revision.
  legacy.source = source.replace(visible, offscreen)
  legacy.source_sha256 = productionHash(legacy.source)
  firstPack.prompt = firstPack.prompt.replace(visible, offscreen)
  const fingerprint = stableSha256(legacy)
  const planPath = join(f.root, '.muse', 'production', `${fingerprint}.json`)
  await writeFile(f.script, legacy.source)
  await writeFile(planPath, JSON.stringify({ ...legacy, fingerprint }))

  const beforeApply = f.calls.length
  const partial = await f.call({ method: 'apply', plan_path: planPath })
  expect(partial).toMatchObject({ paid_requests: 0, processed: 2, saved: 1,
    results: [{ index: 1, status: 'offscreen_prop_plan_needs_update' }, { index: 2, status: 'saved', storyboard_id: 10001 }],
    source_manifest: { status: 'not_published' } })
  const writes = f.calls.slice(beforeApply).filter(call => call.method !== 'GET' && call.path === '/aigc/storyboard')
  expect(new Set(writes.map(call => `${call.method}:${String(call.body?.id)}`))).toEqual(new Set(['PUT:10001']))
  expect(f.cards.get(10000)).toEqual(originalFirstCard)
  expect(String(f.cards.get(10001)?.modelConfig)).toContain(secondDialogue)
  expect(await readFile(manifestPath, 'utf8')).toBe(originalManifest)

  const refreshed = await f.call({ method: 'update', plan_path: planPath })
  expect(await f.call({ method: 'apply', plan_path: refreshed.plan_path })).toMatchObject({ paid_requests: 0, saved: 2,
    results: [{ index: 1, storyboard_id: 10000 }, { index: 2, storyboard_id: 10001 }], source_manifest: { status: 'published' } })
  const prompt = String(f.cards.get(10000)?.modelConfig)
  expect(prompt).toContain(dialogue)
  expect(prompt).toContain(offscreen)
  expect(prompt).not.toContain('(asset_301)')
  expect(f.cards.size).toBe(2)
  expect(await readFile(f.script, 'utf8')).toBe(legacy.source)
})

it('retains saved card receipts when the manifest cannot be written', async () => {
  const f = await fixture(), report = await f.preview(), path = String(report.plan_path)
  const manifestPath = join(f.root, 'episode_packages', '01', 'package.json')
  await mkdir(manifestPath, { recursive: true })
  const result = await f.call({ method: 'apply', plan_path: path })
  expect(result).toMatchObject({ saved: 1, source_manifest: { status: 'failed', path: manifestPath } })
  expect((await stat(manifestPath)).isDirectory()).toBe(true)
  expect(JSON.parse(await readFile(path.replace(/\.json$/u, '.receipts.json'), 'utf8')))
    .toMatchObject({ '1': { storyboard_id: 10000 } })
  const writes = f.calls.filter(call => call.method === 'POST').length
  expect(await f.call({ method: 'apply', plan_path: path })).toMatchObject({ saved: 1,
    source_manifest: { status: 'failed' }, results: [{ status: 'already_saved' }] })
  expect(f.calls.filter(call => call.method === 'POST')).toHaveLength(writes)
})

it('preserves the previous manifest and saved receipt when final provider readback throws a non-Error', async () => {
  vi.spyOn(Publication, 'productionCard').mockRejectedValueOnce('provider readback unavailable')
  const f = await fixture(), report = await f.preview(), planPath = String(report.plan_path)
  const path = join(f.root, 'episode_packages', '01', 'package.json')
  await mkdir(join(f.root, 'episode_packages', '01'), { recursive: true })
  const before = '{"previous":"retained"}\n'; await writeFile(path, before)
  const result = await f.call({ method: 'apply', plan_path: planPath })
  expect(result).toMatchObject({ saved: 1,
    results: [{ status: 'saved', storyboard_id: 10000 }],
    source_manifest: { status: 'failed', path, reason: 'Source manifest publication failed' } })
  expect(result.next).toEqual(expect.stringContaining('不要正式合成'))
  expect(await readFile(path, 'utf8')).toBe(before)
  expect(JSON.parse(await readFile(planPath.replace(/\.json$/u, '.receipts.json'), 'utf8')))
    .toMatchObject({ '1': { storyboard_id: 10000 } })
  expect(f.cards.size).toBe(1)
})

it.each(['source', 'model', 'project', 'card'] as const)('refuses publication when %s changes after free card saving', async (change) => {
  const readCard = Publication.productionCard
  let mutate: (() => Promise<void>) | undefined
  vi.spyOn(Publication, 'productionCard').mockImplementation(async (...args) => {
    if (mutate) { const operation = mutate; mutate = undefined; await operation() }
    return readCard(...args)
  })
  const f = await fixture(), report = await f.preview()
  const path = join(f.root, 'episode_packages', '01', 'package.json')
  await mkdir(join(f.root, 'episode_packages', '01'), { recursive: true })
  const before = '{"previous":"retained"}\n'; await writeFile(path, before)
  mutate = async () => {
    if (change === 'source') await writeFile(f.script, f.source + '\n新原稿\n')
    if (change === 'project') await writeFile(join(f.root, 'project_config.json'), JSON.stringify({ jubian_script_id: 9999 }))
    if (change === 'card') f.cards.get(10000)!.storyboardName = '协作者新名称'
    if (change === 'model') {
      const short = (await f.service.catalogue()).find(item => item.maxDurationSeconds === 15)!
      await f.service.select(f.agent, short.key, f.service.current(f.agent)!.revision)
    }
  }
  const result = await f.call({ method: 'apply', plan_path: report.plan_path })
  expect(result).toMatchObject({ saved: 1, source_manifest: { status: 'not_published', reason:
    change === 'source' ? 'source_changed' : change === 'model' ? 'model_selection_changed'
      : change === 'project' ? 'project_binding_changed' : 'current_card_changed' } })
  expect(await readFile(path, 'utf8')).toBe(before)
})

it('serializes different saved plans for the same episode before either can mix card versions', async () => {
  const f = await fixture({ timeoutMs: 10_000 })
  await f.service.initialize(f.agent)
  const short = (await f.service.catalogue()).find(item => item.maxDurationSeconds === 15)!
  await f.service.select(f.agent, short.key, f.service.current(f.agent)!.revision)
  const initial = await f.preview()
  await f.call({ method: 'apply', plan_path: initial.plan_path })
  const first = await f.preview(), second = await f.call({ method: 'update', plan_path: first.plan_path,
    choices: [{ shot: 1, kind: 'character', name: '苏晚', asset_id: 102 }] })
  const other = await f.create('production-concurrent')
  await f.service.initialize(other)
  await f.service.select(other, short.key, f.service.current(other)!.revision)
  const lock = AtomicWrite.withFileLock
  let enterSecond!: () => void
  const enteredSecond = new Promise<void>((resolve) => { enterSecond = resolve })
  let lockCalls = 0
  vi.spyOn(AtomicWrite, 'withFileLock').mockImplementation(async (filename, operation, options) => {
    if (filename.endsWith('episode-1.apply') && ++lockCalls === 2) enterSecond()
    return lock(filename, operation, options)
  })
  let releaseFirst!: () => void, reachedFirst!: () => void
  const holdFirst = new Promise<void>((resolve) => { releaseFirst = resolve })
  const firstRead = new Promise<void>((resolve) => { reachedFirst = resolve })
  let hold = true
  f.respond(async (path, data) => {
    if (hold && path === '/aigc/storyboard/10000') {
      hold = false; reachedFirst(); await holdFirst
    }
    return data
  })
  const applyingFirst = f.call({ method: 'apply', plan_path: first.plan_path })
  await firstRead
  const applyingSecond = f.call({ method: 'apply', plan_path: second.plan_path }, false, other)
  try { await enteredSecond } finally { releaseFirst() }
  const [one, two] = await Promise.all([applyingFirst, applyingSecond])
  expect(one).toMatchObject({ saved: 2, source_manifest: { status: 'published' } })
  expect(two).toMatchObject({ saved: 2, source_manifest: { status: 'published' } })
  const manifest: unknown = JSON.parse(await readFile(join(f.root, 'episode_packages', '01', 'package.json'), 'utf8'))
  expect(manifest).toMatchObject({ plan_fingerprint: String(second.plan_path).split(/[\\/]/u).at(-1)?.replace('.json', ''),
    video_tasks: [{ storyboard_id: 10000 }, { storyboard_id: 10001 }] })
  expect(f.calls.filter(call => call.method === 'POST' && call.path === '/aigc/storyboard')).toHaveLength(2)
})

it.each(['source', 'model', 'project'] as const)('rechecks %s after waiting for the episode writer before any remote mutation', async (change) => {
  const f = await fixture({ timeoutMs: 10_000 }), report = await f.preview()
  const lockPath = join(f.root, '.muse', 'production', 'episode-1.apply')
  const lock = AtomicWrite.withFileLock
  let release!: () => void, held!: () => void, pending!: () => void
  const releasePromise = new Promise<void>((resolve) => { release = resolve })
  const heldPromise = new Promise<void>((resolve) => { held = resolve })
  const pendingPromise = new Promise<void>((resolve) => { pending = resolve })
  const holding = lock(lockPath, async () => { held(); await releasePromise })
  await heldPromise
  vi.spyOn(AtomicWrite, 'withFileLock').mockImplementation((filename, operation, options) => {
    if (filename === lockPath) pending()
    return lock(filename, operation, options)
  })
  const applying = f.call({ method: 'apply', plan_path: report.plan_path })
  try {
    await pendingPromise
    if (change === 'source') await writeFile(f.script, f.source + '\n等待期间的原稿修改\n')
    if (change === 'project') await writeFile(join(f.root, 'project_config.json'), JSON.stringify({ jubian_script_id: 9999 }))
    if (change === 'model') {
      const short = (await f.service.catalogue()).find(item => item.maxDurationSeconds === 15)!
      await f.service.select(f.agent, short.key, f.service.current(f.agent)!.revision)
    }
  } finally { release() }
  const result = await applying; await holding
  const reason = change === 'source' ? 'source_changed' : change === 'project' ? 'project_binding_changed' : 'model_selection_changed'
  expect(result).toMatchObject({ status: reason, processed: 0, saved: 0,
    source_manifest: { status: 'not_published', reason } })
  expect(f.calls.every(call => call.method === 'GET')).toBe(true)
  expect(f.cards.size).toBe(0)
})

it('reviews the actual native prepared prompt when cards are authored without compiler validation', async () => {
  const f = await fixture()
  await writeFile(f.script, f.source.replaceAll('发声类型：dialogue', '发声类型：dialogue\n动作复杂度：复杂'))
  const plan = await f.preview()
  await f.call({ method: 'apply', plan_path: plan.plan_path })
  const card = f.cards.get(10000)
  if (card === undefined) throw new Error('Missing authored card')
  const config = JSON.parse(String(card.modelConfig)) as Record<string, unknown>
  card.modelConfig = JSON.stringify({ ...config, prompt: String(config.prompt)
    + '\n动作预算：30秒\n发声预算：3秒\n反应预算：1秒\n表演顺序：先动作后台词' })
  await f.ctx.plugin(Publication, { baseUrl: 'https://production.invalid', workspaceSecrets: false,
    ledgerRoot: join(f.root, 'ledger') })
  const result = await executeModelToolFixture(f.ctx, { name: 'jubian_storyboard', agent: f.agent,
    arguments: { method: 'prepare_video', storyboard_id: 10000, project_dir: f.root },
    callId: ToolCallId('native-first-pass-review'), signal: new AbortController().signal })
  expect(result.isError, JSON.stringify(result.content)).toBe(false)
  const block = result.content[0]
  if (block?.type !== 'text') throw new Error('Missing native preparation result')
  const actual = JSON.parse(block.text) as {
    preview_path: string
    idempotencyKey: string
    first_pass_review: { status: string; findings: { code: string }[] }
  }
  expect(actual.first_pass_review).toMatchObject({ status: 'needs_review' })
  expect(actual.first_pass_review.findings).toContainEqual(expect.objectContaining({ code: 'action_stages_missing' }))
  expect(actual.first_pass_review.findings).toContainEqual(expect.objectContaining({ code: 'prepared_budget_exceeds_duration' }))
  const stored = JSON.parse(await readFile(actual.preview_path, 'utf8')) as Record<string, unknown>
  expect(stored.idempotencyKey).toBe(actual.idempotencyKey)
  expect(stored).not.toHaveProperty('first_pass_review')
  expect(f.calls.filter(call => call.method === 'PUT' && call.body?.isGenerate === 1)).toEqual([])
})

it('returns a nonblocking continuity reminder for a saved legacy shot sequence', async () => {
  const f = await fixture(), plan = await f.preview()
  await f.call({ method: 'apply', plan_path: plan.plan_path })
  const card = f.cards.get(10000)
  if (card === undefined) throw new Error('Missing authored card')
  const config = JSON.parse(String(card.modelConfig)) as Record<string, unknown>
  const references = String(config.prompt).match(/@\[[^\]\n]+\]\([^)]+\)/gu)?.join(' ') ?? ''
  const prompt = `写实风格 ${references}\r\n镜头五：桌上摆着两枚锁，女孩把手上那一枚放到桌上。\r\n镜头六：女孩对比桌上两枚锁。`
  card.modelConfig = JSON.stringify({ ...config, prompt })
  await f.ctx.plugin(Publication, { baseUrl: 'https://production.invalid', workspaceSecrets: false,
    ledgerRoot: join(f.root, 'ledger') })
  const result = await executeModelToolFixture(f.ctx, { name: 'jubian_storyboard', agent: f.agent,
    arguments: { method: 'prepare_video', storyboard_id: 10000, project_dir: f.root },
    callId: ToolCallId('native-legacy-preflight'), signal: new AbortController().signal })
  expect(result.isError, JSON.stringify(result.content)).toBe(false)
  expect(result.value).toMatchObject({ first_pass_review: { status: 'needs_review', media_acceptance: false,
    evidence_kind: 'legacy_headings_only', findings: [{ code: 'legacy_shot_layout_unchecked', line: 2 }] } })
  const actual = result.value as { payload: { modelConfig: string }; preview_path: string; idempotencyKey: string }
  expect(JSON.parse(actual.payload.modelConfig)).toHaveProperty('prompt', prompt)
  const recorded: unknown = JSON.parse(await readFile(actual.preview_path, 'utf8'))
  expect(recorded).toHaveProperty('idempotencyKey', actual.idempotencyKey)
  expect(recorded).not.toHaveProperty('first_pass_review')
  expect(f.calls.filter(call => call.method === 'PUT' && call.body?.isGenerate === 1)).toEqual([])
})

it('reports estimated performance overruns and speech errors before the first paid generation', async () => {
  const f = await fixture(), plan = await f.preview()
  await f.call({ method: 'apply', plan_path: plan.plan_path })
  const card = f.cards.get(10000)
  if (card === undefined) throw new Error('Missing authored card')
  const config = JSON.parse(String(card.modelConfig)) as Record<string, unknown>
  card.modelConfig = JSON.stringify({ ...config, duration: 4,
    prompt: String(config.prompt).replace(/台词：[^\n]*/u, '台词：苏晚：' + '这是保留原剧本的长台词。'.repeat(20))
      + '\n台词：另一个发声行。' })
  await f.ctx.plugin(Publication, { baseUrl: 'https://production.invalid', workspaceSecrets: false,
    ledgerRoot: join(f.root, 'ledger') })
  const result = await executeModelToolFixture(f.ctx, { name: 'jubian_storyboard', agent: f.agent,
    arguments: { method: 'prepare_video', storyboard_id: 10000, project_dir: f.root },
    callId: ToolCallId('native-first-pass-estimates'), signal: new AbortController().signal })
  expect(result.isError, JSON.stringify(result.content)).toBe(false)
  expect(result.value).toMatchObject({ first_pass_review: { status: 'needs_review', media_acceptance: false } })
  const text = JSON.stringify(result.value)
  expect(text).toContain('prepared_budget_exceeds_duration')
  expect(text).toContain('multiple_speech_lines')
  expect(f.calls.filter(call => call.method === 'PUT' && call.body?.isGenerate === 1)).toEqual([])
})

it('returns a bounded text-check result without claiming media approval when preparation has no findings', async () => {
  const f = await fixture(), plan = await f.preview()
  await f.call({ method: 'apply', plan_path: plan.plan_path })
  const card = f.cards.get(10000)
  if (card === undefined) throw new Error('Missing authored card')
  const config = JSON.parse(String(card.modelConfig)) as Record<string, unknown>
  card.modelConfig = JSON.stringify({ ...config,
    prompt: String(config.prompt).replace('【镜头1】', '【镜头1】\n场景时段：清晨') })
  await f.ctx.plugin(Publication, { baseUrl: 'https://production.invalid', workspaceSecrets: false,
    ledgerRoot: join(f.root, 'ledger') })
  const result = await executeModelToolFixture(f.ctx, { name: 'jubian_storyboard', agent: f.agent,
    arguments: { method: 'prepare_video', storyboard_id: 10000, project_dir: f.root },
    callId: ToolCallId('native-first-pass-text-only'), signal: new AbortController().signal })
  expect(result.isError, JSON.stringify(result.content)).toBe(false)
  expect(result.value).toMatchObject({ first_pass_review: { status: 'text_checks_passed', media_acceptance: false,
    scope: 'actual_prepared_prompt', findings: [] } })
})

it.each([true, false])('reviews declared plans from actual native preparation with configured limits (warn: %s)', async (warn) => {
  const f = await fixture({}, true, true, warn ? {} : { emptyShotMaxSeconds: 4, repetitiveShotThreshold: 4 })
  const plan = await f.preview()
  await f.call({ method: 'apply', plan_path: plan.plan_path })
  const card = f.cards.get(10000)
  if (card === undefined) throw Error('Missing authored card')
  const config = JSON.parse(String(card.modelConfig)) as Record<string, unknown>
  const references = [...new Set([...String(config.prompt).matchAll(/@\[[^\]]+\]\([^)]+\)/gu)].map(match => match[0]))].join(' ')
  const prompt = `${references}\n` + [1, 2, 3].map(number => actionShot(number, ['核心场景：后厨', '场景时段：清晨',
    '镜头类型：纯环境空镜', '景别：特写', '主运镜：固定机位', '空镜用途：交代场景',
    '时长：3秒', '视线目标：未知', '情绪触发：未知', ...(number === 3 ? ['眼部表现：瞳孔自发光'] : []),
  ]).replace('景别：全景\n', '')).join('\n\n')
  card.modelConfig = JSON.stringify({ ...config, prompt })
  await f.ctx.plugin(Publication, { baseUrl: 'https://production.invalid', workspaceSecrets: false,
    ledgerRoot: join(f.root, 'ledger') })
  const result = await executeModelToolFixture(f.ctx, { name: 'jubian_storyboard', agent: f.agent,
    arguments: { method: 'prepare_video', storyboard_id: 10000, project_dir: f.root },
    callId: ToolCallId('native-declared-plan-review'), signal: new AbortController().signal })
  expect(result.isError, JSON.stringify(result.content)).toBe(false)
  const actual = result.value as {
    preview_path: string
    idempotencyKey: string
    first_pass_review: {
      evidence_kind: string
      media_acceptance: boolean
      declared_shots: unknown[]
      findings: { code: string; line: number }[]
    }
  }
  expect(actual.first_pass_review).toMatchObject({ evidence_kind: 'plan_text_only', media_acceptance: false })
  expect(actual.first_pass_review.declared_shots).toHaveLength(3)
  const codes = actual.first_pass_review.findings.map(issue => issue.code)
  expect(codes.includes('prepared_empty_shot_over_budget')).toBe(warn)
  expect(codes.includes('prepared_repetitive_framing')).toBe(warn)
  expect(codes.includes('prepared_repetitive_camera')).toBe(warn)
  expect(codes).toContain('prepared_eye_light_directive')
  expect(actual.first_pass_review.findings.every(issue => issue.line > 0)).toBe(true)
  const stored = JSON.parse(await readFile(actual.preview_path, 'utf8')) as { idempotencyKey: string; payload: { modelConfig: string } }
  expect(stored.idempotencyKey).toBe(actual.idempotencyKey)
  expect(JSON.parse(stored.payload.modelConfig)).toMatchObject({ prompt })
  expect(stored).not.toHaveProperty('first_pass_review')
  expect(f.calls.filter(call => call.method === 'PUT' && call.body?.isGenerate === 1)).toEqual([])
})

it('flags missing scene time in a later native package without renumbering its original shots', async () => {
  const f = await fixture(), plan = await f.preview()
  await f.call({ method: 'apply', plan_path: plan.plan_path })
  const card = f.cards.get(10000)
  if (card === undefined) throw new Error('Missing authored card')
  const config = JSON.parse(String(card.modelConfig)) as Record<string, unknown>
  card.modelConfig = JSON.stringify({ ...config, prompt: String(config.prompt)
    .replace(/【镜头(\d+)】/gu, (_whole, number: string) => `【镜头${Number(number) + 14}】`) })
  await f.ctx.plugin(Publication, { baseUrl: 'https://production.invalid', workspaceSecrets: false,
    ledgerRoot: join(f.root, 'ledger') })
  const result = await executeModelToolFixture(f.ctx, { name: 'jubian_storyboard', agent: f.agent,
    arguments: { method: 'prepare_video', storyboard_id: 10000, project_dir: f.root },
    callId: ToolCallId('native-first-pass-scene-time'), signal: new AbortController().signal })
  expect(result.isError, JSON.stringify(result.content)).toBe(false)
  const actual = result.value as { first_pass_review: { status: string; findings: { code: string }[] } }
  expect(actual.first_pass_review.status).toBe('needs_review')
  expect(actual.first_pass_review.findings).toContainEqual(expect.objectContaining({ code: 'scene_time_missing' }))
  expect(JSON.stringify(result.value)).not.toContain('shot_numbering')
  expect(f.calls.filter(call => call.method === 'PUT' && call.body?.isGenerate === 1)).toEqual([])
})

it('reviews ordered physical steps in actual native preparation even without a complexity label', async () => {
  const f = await fixture(), plan = await f.preview()
  await f.call({ method: 'apply', plan_path: plan.plan_path })
  const card = f.cards.get(10000)
  if (card === undefined) throw new Error('Missing authored card')
  const config = JSON.parse(String(card.modelConfig)) as Record<string, unknown>
  card.modelConfig = JSON.stringify({ ...config, prompt: String(config.prompt).replace('【镜头1】',
    '【镜头1】\n场景时段：夜\n动作状态：【先比水位，再从下方灶膛抽柴，最后放到一边】；\n手部状态：【右手指锅、左手比水位】，【无】；') })
  await f.ctx.plugin(Publication, { baseUrl: 'https://production.invalid', workspaceSecrets: false,
    ledgerRoot: join(f.root, 'ledger') })
  const result = await executeModelToolFixture(f.ctx, { name: 'jubian_storyboard', agent: f.agent,
    arguments: { method: 'prepare_video', storyboard_id: 10000, project_dir: f.root },
    callId: ToolCallId('native-first-pass-ordered-action'), signal: new AbortController().signal })
  expect(result.isError, JSON.stringify(result.content)).toBe(false)
  const actual = result.value as { first_pass_review: { status: string; findings: { code: string }[] } }
  expect(actual.first_pass_review.status).toBe('needs_review')
  expect(actual.first_pass_review.findings).toContainEqual(expect.objectContaining({ code: 'action_stages_missing' }))
  expect(actual.first_pass_review.findings).toContainEqual(expect.objectContaining({ code: 'performance_budget_missing' }))
  expect(f.calls.filter(call => call.method === 'PUT' && call.body?.isGenerate === 1)).toEqual([])
})

it.each([
  null, [], {}, { preview_path: 'preview.json', payload: null },
  { preview_path: 'preview.json', payload: [] },
  { preview_path: 'preview.json', payload: { modelConfig: 1 } },
  { preview_path: 'preview.json', payload: { modelConfig: '{' } },
  ...[null, [], {}, { prompt: 1 }, { prompt: 'ordinary prompt' }].map(config => ({
    preview_path: 'preview.json', payload: { modelConfig: JSON.stringify(config) },
  })),
].map(value => ({ value })))('leaves native results without a parseable shot prompt unchanged: $value', async ({ value }) => {
  const f = await fixture()
  f.ctx.effect(() => f.ctx.tools.register(defineTool({
    name: 'jubian_storyboard', description: 'Offline native preparation result',
    parameters: { method: { type: 'string', required: true } },
    output: { schema: { type: 'json' }, render: (_args, result) => [{ type: 'text', text: JSON.stringify(result) }] },
    async execute() { return value },
  })))
  const result = await executeModelToolFixture(f.ctx, { name: 'jubian_storyboard', agent: f.agent,
    arguments: { method: 'prepare_video' }, callId: ToolCallId('native-unreviewable-result'),
    signal: new AbortController().signal })
  expect(result.isError).toBe(false)
  expect(result.value).toEqual(value)
})

it('reports a declared overrun while preserving extra contexts supplied after preparation', async () => {
  const f = await fixture()
  const context = createUserMessage({ content: [{ type: 'text', text: 'Keep the original preview.' }], source: { kind: 'user' } })
  const value = { preview_path: 'preview.json', payload: { modelConfig: JSON.stringify({ duration: 3,
    prompt: speakingShot(1, '苏晚：等一下。', ['核心场景：后厨', '场景时段：清晨', '发声类型：dialogue', '时长：8秒']),
  }) } }
  f.ctx.effect(() => f.ctx.tools.register(defineTool({
    name: 'jubian_storyboard', description: 'Offline native preparation result',
    parameters: { method: { type: 'string', required: true } },
    output: { schema: { type: 'json' }, render: (_args, result) => [{ type: 'text', text: JSON.stringify(result) }] },
    async execute() { return value },
  })))
  f.ctx.on('tools/post-execute', async (_exec, _result, next) => {
    await next()
    return { kind: 'accept', value, additionalContexts: [context] }
  })
  const result = await executeModelToolFixture(f.ctx, { name: 'jubian_storyboard', agent: f.agent,
    arguments: { method: 'prepare_video' }, callId: ToolCallId('native-declared-overrun'),
    signal: new AbortController().signal })
  expect(result.isError).toBe(false)
  const actual = result.value as {
    first_pass_review: { timing_includes_estimates: boolean; findings: { code: string; message: string }[] }
  }
  expect(actual.first_pass_review.timing_includes_estimates).toBe(false)
  expect(actual.first_pass_review.findings.find(issue => issue.code === 'prepared_budget_exceeds_duration')?.message)
    .toContain('（已声明）')
  expect(result.additionalContexts).toEqual([context])
})

it('retains a disputed costume choice as a warning and paginates complete candidate evidence', async () => {
  const f = await fixture(), first = await f.preview()
  const updated = await f.call({ method: 'update', plan_path: first.plan_path,
    choices: [{ shot: 2, kind: 'character', name: '苏晚', asset_id: 101 }], section: 'warnings', limit: 1 })
  expect(updated).toMatchObject({ mode: 'advisory', next_offset: 1 })
  const detail = await f.call({ method: 'read', plan_path: updated.plan_path, section: 'matches', limit: 100 })
  expect(detail).toMatchObject({ next_offset: null })
  expect(detail.rows).toContainEqual(expect.objectContaining({ shot: 2, kind: 'character', selected_asset_id: 101, selection_basis: 'explicit' }))
  const refreshed = await f.call({ method: 'update', plan_path: updated.plan_path, section: 'matches', limit: 100 })
  expect(refreshed.rows).toContainEqual(expect.objectContaining({ shot: 2, kind: 'character', selected_asset_id: 101 }))
  expect(f.calls.every(call => call.method === 'GET')).toBe(true)
  expect(await f.call({ method: 'apply', plan_path: updated.plan_path })).toMatchObject({ saved: 1 })
})

it('preserves user source edits and live card changes instead of restoring an old preview', async () => {
  const f = await fixture(), report = await f.preview()
  await writeFile(f.script, f.source + '\n用户新改稿\n')
  expect(await f.call({ method: 'apply', plan_path: report.plan_path })).toMatchObject({ status: 'source_changed' })
  expect(f.cards.size).toBe(0)
  await writeFile(f.script, f.source)
  expect(await f.call({ method: 'apply', plan_path: report.plan_path })).toMatchObject({ saved: 1 })
  const card = f.cards.values().next().value!
  card.storyboardName = '用户手工改名'
  const before = f.calls.length
  const result = await f.call({ method: 'apply', plan_path: report.plan_path })
  expect(result.results).toContainEqual(expect.objectContaining({ status: 'current_card_changed' }))
  expect(f.calls.slice(before).every(call => call.method === 'GET')).toBe(true)
  expect(card.storyboardName).toBe('用户手工改名')
})

it('does not repeat an uncertain create and leaves the original key available for reconciliation', async () => {
  const f = await fixture(), report = await f.preview(); f.unknownCreate()
  const first = await f.call({ method: 'apply', plan_path: report.plan_path })
  expect(first).toMatchObject({ saved: 0 })
  expect(f.cards.size).toBe(1)
  expect(await f.call({ method: 'apply', plan_path: report.plan_path })).toMatchObject({ saved: 1 })
  expect(f.calls.filter(call => call.method === 'POST' && call.path === '/aigc/storyboard')).toHaveLength(1)
})

it('reuses the adopted shared voice for both appearances and binds real audio without regenerating it', async () => {
  const f = await fixture()
  f.assets.push({ id: 401, scriptId: 4908, assetType: 4, assetName: `苏晚 ${encodeVoiceSlot(4908, 'su-wan', 'adult')}`,
    assetUrl: 'https://cdn.example.test/voice.wav', delFlag: '0' })
  await writeFile(join(f.root, 'project_config.json'), JSON.stringify({ jubian_script_id: 4908,
    project_bible: { characters: [{ character_id: 'su-wan', name: '苏晚', voice_profiles: [{ voice_period_id: 'adult',
      reference_audio_asset_id: 401, reference_audio: 'https://cdn.example.test/voice.wav',
      reference_audio_sha256: 'a'.repeat(64), reference_audio_duration_seconds: 2 }] }] } }))
  const report = await f.preview()
  const matches = await f.call({ method: 'read', plan_path: report.plan_path, section: 'matches', limit: 100 })
  expect((matches.rows as { kind: string; selected_asset_id: number | null }[]).filter(row => row.kind === 'voice')
    .map(row => row.selected_asset_id)).toEqual([401, 401])
  const applied = await f.call({ method: 'apply', plan_path: report.plan_path })
  expect(applied, JSON.stringify(applied)).toMatchObject({ saved: 1, paid_requests: 0 })
  const raw = f.cards.values().next().value!
  expect(raw.storyboardMaterialList).toContainEqual(expect.objectContaining({ materialType: 'audio',
    materialKey: 'voice_401', materialUrl: 'https://cdn.example.test/voice.wav', audioDuration: 2 }))
  const beforeReplay = f.calls.length
  expect(await f.call({ method: 'apply', plan_path: report.plan_path })).toMatchObject({
    saved: 1, results: [{ status: 'already_saved' }],
  })
  expect(f.calls.slice(beforeReplay).every(call => call.method === 'GET')).toBe(true)
  const existingAudio = (raw.storyboardMaterialList as Record<string, unknown>[]).filter(row => row.materialType === 'audio')
  const refresh = await f.call({ method: 'update', plan_path: report.plan_path, choices: [1, 2].map(shot => ({
    shot, kind: 'voice', name: '苏晚', asset_id: null,
  })) })
  const before = f.calls.length
  const reapplied = await f.call({ method: 'apply', plan_path: refresh.plan_path })
  expect(reapplied, JSON.stringify(reapplied)).toMatchObject({ saved: 1, paid_requests: 0 })
  const current = f.cards.get(10000)!
  const config = JSON.parse(String(current.modelConfig)) as { prompt: string; materialList: Record<string, unknown>[] }
  expect(config.prompt).toContain('(voice_401)')
  expect(config.materialList.filter(row => row.materialType === 'audio')).toEqual(existingAudio)
  expect((current.storyboardMaterialList as Record<string, unknown>[]).filter(row => row.materialType === 'audio')).toEqual(existingAudio)
  const writes = f.calls.slice(before).filter(call => call.method === 'PUT')
  expect(writes).toHaveLength(1)
  for (const write of writes) {
    const sent = JSON.parse(String(write.body?.modelConfig)) as { materialList: Record<string, unknown>[] }
    expect(sent.materialList.filter(row => row.materialType === 'audio')).toEqual(existingAudio)
    expect((write.body?.storyboardMaterialList as Record<string, unknown>[]).filter(row => row.materialType === 'audio')).toEqual(existingAudio)
  }
  expect(f.calls.some(call => call.method === 'POST' && /asset|video/u.test(call.path))).toBe(false)
})

it('binds an adopted untagged voice by exact native detail when the mixed inventory omits its media URL', async () => {
  const f = await fixture()
  const adultUrl = 'https://cdn.example.test/adult.wav'
  const alternateUrl = 'https://cdn.example.test/older-sample.wav'
  f.assets.push({ id: 401, scriptId: 4908, assetType: 4, assetName: 'previously-uploaded-2.66s',
    assetUrl: adultUrl, delFlag: '0' },
  { id: 402, scriptId: 4908, assetType: 4, assetName: '全剧｜音频｜苏晚',
    assetUrl: alternateUrl, delFlag: '0' })
  f.respond((path, data) => path === '/aigc/asset/list' ? { total: f.assets.length,
    rows: f.assets.map(({ assetUrl, ...row }) => row.assetType === 4 ? row : { ...row, assetUrl }) } : data)
  await writeFile(join(f.root, 'project_config.json'), JSON.stringify({ jubian_script_id: 4908,
    project_bible: { characters: [{ character_id: 'su-wan', name: '苏晚', voice_profiles: [
      { voice_period_id: 'adult', reference_audio_asset_id: 401, reference_audio: adultUrl,
        reference_audio_sha256: 'a'.repeat(64), reference_audio_duration_seconds: 2.66 },
      { voice_period_id: 'adult_v2', reference_audio_asset_id: 402, reference_audio: alternateUrl,
        reference_audio_sha256: 'b'.repeat(64), reference_audio_duration_seconds: 1.8 },
    ] }] } }))
  const matchesOf = async (plan: Record<string, unknown>) => {
    const result = await f.call({ method: 'read', plan_path: plan.plan_path, section: 'matches', limit: 100 })
    return (result.rows as { kind: string; selected_asset_id: number | null }[]).filter(row => row.kind === 'voice')
  }
  const implicit = await f.preview()
  expect((await matchesOf(implicit)).map(row => row.selected_asset_id)).toEqual([null, null])
  const preview = await f.call({ method: 'update', plan_path: implicit.plan_path, requirements: [1, 2].map(shot => ({
    shot, kind: 'voice', name: '苏晚', character_id: 'su-wan', voice_period_id: 'adult',
  })) })
  expect((await matchesOf(preview)).map(row => row.selected_asset_id)).toEqual([401, 401])
  expect(await f.call({ method: 'apply', plan_path: preview.plan_path })).toMatchObject({ saved: 1, paid_requests: 0 })
  const audio = (f.cards.values().next().value!.storyboardMaterialList as Record<string, unknown>[])
    .filter(row => row.materialType === 'audio')
  expect(audio).toEqual([expect.objectContaining({ materialKey: 'voice_401', materialUrl: adultUrl, audioDuration: 2.66 })])
  expect(f.calls.some(call => call.method === 'POST' && /asset|video/u.test(call.path))).toBe(false)
})

it('rechecks under a newly selected model and keeps source and per-shot choices', async () => {
  const f = await fixture(), report = await f.preview(), agent = f.agent
  const short = (await f.service.catalogue()).find(option => option.maxDurationSeconds === 15)!
  await f.service.select(agent, short.key, f.service.current(agent)!.revision)
  expect(await f.call({ method: 'apply', plan_path: report.plan_path })).toMatchObject({ status: 'model_selection_changed' })
  const updated = await f.call({ method: 'update', plan_path: report.plan_path })
  expect(updated).toMatchObject({ model: { maxDurationSeconds: 15 }, summary: { packages: 2 } })
  expect(f.cards.size).toBe(0)
  expect(await readFile(f.script, 'utf8')).toBe(f.source)
})

it('restores a production review from a metadata-free PTC result and logs refresh advice after a model switch', async () => {
  const f = await fixture(), report = await f.preview()
  const rootCallId = ToolCallId('production-review-root')
  f.agent.session.append('tool/ptc-dispatch', { rootCallId, parentCallId: rootCallId,
    subCallId: ToolCallId('production-review-child'), name: 'muse_production', arguments: { method: 'preview' },
    isError: false, content: [{ type: 'text', text: JSON.stringify(report) }] })
  expect(f.ctx.sessionProjections.checkpoint(f.agent.session)['dramaShotReview']?.val).toMatchObject({ latest: report.production_review })
  const short = (await f.service.catalogue()).find(option => option.maxDurationSeconds === 15)!
  await f.service.select(f.agent, short.key, f.service.current(f.agent)!.revision)
  const event = f.agent.session.snapshotEvents().findLast(event => event.type === 'agent/inbox/spliced'
    && event.data.inserted.some(message => message.source?.kind === 'jubian-video-selection'))
  if (event?.type !== 'agent/inbox/spliced') throw new Error('Missing logged model-switch advice')
  const text = event.data.inserted.flatMap(message => message.content)
    .flatMap(block => block.type === 'text' ? [block.text] : []).join('\n')
  expect(text).toContain('超过当前 15 秒上限')
  expect(text).toContain('muse_production update刷新当前模型分包和素材候选')
  expect(f.calls.every(call => call.method === 'GET')).toBe(true)
  expect(f.cards.size).toBe(0)
  expect(await readFile(f.script, 'utf8')).toBe(f.source)
})

it('updates an existing card with a visible asset comparison and keeps later user edits', async () => {
  const f = await fixture(), first = await f.preview()
  expect(await f.call({ method: 'apply', plan_path: first.plan_path })).toMatchObject({ saved: 1 })
  const fresh = await f.preview()
  const packages = fresh.package_index as { storyboard_id: number; current_assets: unknown[] }[]
  expect(packages[0]?.storyboard_id).toBe(10000)
  expect(packages[0]?.current_assets).toContainEqual(expect.objectContaining({ asset_id: 102 }))
  const changed = await f.call({ method: 'update', plan_path: fresh.plan_path,
    choices: [{ shot: 2, kind: 'character', name: '苏晚', asset_id: 101 }] })
  expect(await f.call({ method: 'apply', plan_path: changed.plan_path })).toMatchObject({ saved: 1 })
  expect(f.cards.size).toBe(1)
  const card = f.cards.get(10000)!
  const current = JSON.parse(String(card.modelConfig)) as Record<string, unknown>
  card.modelConfig = JSON.stringify({ ...current, prompt: '用户刚刚修改的台词' })
  const before = f.calls.length
  expect((await f.call({ method: 'apply', plan_path: changed.plan_path })).results)
    .toContainEqual(expect.objectContaining({ status: 'current_card_changed' }))
  expect(f.calls.slice(before).every(call => call.method === 'GET')).toBe(true)
})

it('recognizes numeric-string inventory and active flags without losing usable references', async () => {
  const f = await fixture(); f.stringInventory()
  const report = await f.preview()
  const detail = await f.call({ method: 'read', plan_path: report.plan_path, section: 'matches', limit: 100 })
  expect(detail.rows).toContainEqual(expect.objectContaining({ kind: 'character', shot: 2, selected_asset_id: 102 }))
  expect(await f.call({ method: 'apply', plan_path: report.plan_path })).toMatchObject({ saved: 1 })
  const fresh = await f.preview()
  expect(fresh.package_index).toContainEqual(expect.objectContaining({ storyboard_id: 10000 }))
})

it('keeps same-name cards separate until Muse chooses an exact existing target', async () => {
  const f = await fixture(), initial = await f.preview()
  expect(await f.call({ method: 'apply', plan_path: initial.plan_path })).toMatchObject({ saved: 1 })
  const original = f.cards.get(10000)
  if (!original) throw new Error('Missing published fixture card')
  f.cards.set(10001, { ...structuredClone(original), id: 10001 })
  const report = await f.preview(), before = f.calls.length
  expect((await f.call({ method: 'apply', plan_path: report.plan_path })).results)
    .toContainEqual(expect.objectContaining({ status: 'target_ambiguous' }))
  expect(f.calls.slice(before).every(call => call.method === 'GET')).toBe(true)
  const chosen = await f.call({ method: 'update', plan_path: report.plan_path,
    targets: [{ index: 1, storyboard_id: 10000 }] })
  expect(await f.call({ method: 'apply', plan_path: chosen.plan_path })).toMatchObject({ saved: 1 })
  expect(f.cards.size).toBe(2)
  expect(f.cards.get(10001)).toEqual({ ...original, id: 10001 })
})

it.each([{ offset: -1 }, { limit: 0 }, { limit: 101 }])('rejects an invalid pagination request %j', async (args) => {
  const f = await fixture()
  await expect(f.call({ method: 'preview', ...args })).rejects.toThrow('分页')
})

it('requires the original saved plan and a session only for model-dependent operations', async () => {
  const f = await fixture()
  await expect(f.call({ method: 'read' })).rejects.toThrow('plan_path')
  await expect(f.call({ method: 'preview' })).rejects.toThrow('preview需要')
  await expect(f.call({ method: 'preview', project_dir: f.root, script: f.script, episode: 1, gen_type: 3 })).rejects.toThrow('ratio')
  await expect(f.call({ method: 'preview', project_dir: f.root, script: f.script, episode: 1, ratio: '16:9' })).rejects.toThrow('ratio')
  await expect(f.call({ method: 'preview' }, true)).rejects.toThrow('当前会话')
  const report = await f.preview()
  expect(await f.call({ method: 'read', plan_path: report.plan_path, section: 'assets' }, true)).toMatchObject({ total: 3 })
  await expect(f.call({ method: 'apply', plan_path: report.plan_path }, true)).rejects.toThrow('当前会话')
  const tool = f.ctx.tools.get('muse_production')!
  expect(tool.presentCall?.({ method: 'apply' })).toMatchObject({ kind: 'edit' })
  expect(tool.presentCall?.({ method: 'read' })).toMatchObject({ kind: 'read' })
  expect(tool.isConcurrencySafe?.({ method: 'read' })).toBe(true)
  expect(tool.isConcurrencySafe?.({ method: 'apply' })).toBe(false)
})

it.each([{ maxSourceBytes: 4 }, { maxShots: 1 }])('enforces bounded complete source acquisition %j', async (config) => {
  const f = await fixture(config)
  await expect(f.preview()).rejects.toThrow('超过')
  expect(f.cards.size).toBe(0)
})

it('requires a known selected model and a unique actual remote episode', async () => {
  const noSelection = await fixture({}, false)
  await expect(noSelection.preview()).rejects.toThrow('视频模型')
  const f = await fixture({ timeoutMs: 10_000 })
  f.respond((path, data) => path === '/aigc/episode/list' ? { total: 0, rows: [] } : data)
  await expect(f.preview()).rejects.toThrow('episode_id')
})

it('preserves a tampered plan or invalid receipt instead of silently rebuilding or replaying it', async () => {
  const f = await fixture(), report = await f.preview(), path = String(report.plan_path)
  const original = await readFile(path, 'utf8')
  const modified = JSON.parse(original) as Record<string, unknown>
  modified.source = '外部替换'
  await writeFile(path, JSON.stringify(modified))
  await expect(f.call({ method: 'read', plan_path: path })).rejects.toThrow('外部修改')
  await writeFile(path, original)
  const other = join(f.root, 'copied.json'); await copyFile(path, other)
  await expect(f.call({ method: 'read', plan_path: other })).rejects.toThrow('路径')
  await writeFile(path.replace(/\.json$/u, '.receipts.json'), 'broken')
  await expect(f.call({ method: 'apply', plan_path: path })).rejects.toThrow()
  expect(f.cards.size).toBe(0)
})

it('reads local registration changes but refuses malformed metadata and rebound projects', async () => {
  const f = await fixture()
  await writeFile(join(f.root, 'assets_manifest.json'), '{')
  await expect(f.preview()).rejects.toThrow()
  await writeFile(join(f.root, 'assets_manifest.json'), JSON.stringify({ items: [{ jubian_asset_id: 101,
    url: f.assets[0]!.assetUrl, aliases: ['阿晚'] }] }))
  const first = await f.preview()
  await writeFile(f.script, f.source + '\n用户已修改\n')
  const updated = await f.call({ method: 'update', plan_path: first.plan_path, section: 'warnings' })
  expect(updated.rows).toContainEqual(expect.objectContaining({ code: 'source_changed' }))
  await writeFile(join(f.root, 'project_config.json'), JSON.stringify({ jubian_script_id: 999 }))
  await expect(f.call({ method: 'apply', plan_path: updated.plan_path })).rejects.toThrow('绑定已变化')
})

it('refreshes per-shot requirements and detects a model change occurring during acquisition', async () => {
  const f = await fixture(), first = await f.preview()
  const short = (await f.service.catalogue()).find(option => option.maxDurationSeconds === 15)!
  let switched = false
  f.respond(async (path, data) => {
    if (!switched && path === '/aigc/script/4908') {
      switched = true
      await f.service.select(f.agent, short.key, f.service.current(f.agent)!.revision)
    }
    return data
  })
  const changed = await f.call({ method: 'update', plan_path: first.plan_path,
    requirements: [{ shot: 1, kind: 'character', name: '苏晚', state: '白中衣' }], section: 'warnings' })
  expect(changed.rows).toContainEqual(expect.objectContaining({ code: 'model_changed_during_preview' }))
  expect(changed.model).toMatchObject({ maxDurationSeconds: 30 })
})

it('enforces package limits after reflow and refuses foreign or duplicate existing targets', async () => {
  const limited = await fixture({ maxPackages: 1 })
  const short = (await limited.service.catalogue()).find(option => option.maxDurationSeconds === 15)!
  await limited.service.initialize(limited.agent)
  await limited.service.select(limited.agent, short.key, limited.service.current(limited.agent)!.revision)
  await expect(limited.preview()).rejects.toThrow('视频包上限')
  const f = await fixture(), first = await f.preview()
  expect(await f.call({ method: 'apply', plan_path: first.plan_path })).toMatchObject({ saved: 1 })
  await expect(f.preview({ targets: [{ index: 1, storyboard_id: 99 }] })).rejects.toThrow('库存')
  const card = f.cards.get(10000)!
  card.episodeId = 999
  await expect(f.preview({ targets: [{ index: 1, storyboard_id: 10000 }] })).rejects.toThrow('另一集')
  card.episodeId = 102505
  await f.service.select(f.agent, short.key, f.service.current(f.agent)!.revision)
  await expect(f.preview({ targets: [{ index: 1, storyboard_id: 10000 }, { index: 2, storyboard_id: 10000 }] })).rejects.toThrow('同一原卡')
  const omitted = await f.preview({ targets: [{ index: 1, storyboard_id: null }] })
  expect(omitted.package_index).toContainEqual(expect.objectContaining({ index: 1, storyboard_id: null }))
})

it('stops the remaining batch when a selection save unexpectedly creates a task', async () => {
  const f = await fixture()
  await f.service.initialize(f.agent)
  const short = (await f.service.catalogue()).find(option => option.maxDurationSeconds === 15)!
  await f.service.select(f.agent, short.key, f.service.current(f.agent)!.revision)
  const first = await f.preview()
  let reads = 0
  f.respond((path, data) => {
    if (path.includes('/video/task')) {
      reads++
      return reads > 1 ? { total: 1, rows: [{ id: 44, scriptId: 4908, storyboardId: 10000, taskStatus: 'submit' }] } : data
    }
    return data
  })
  const result = await f.call({ method: 'apply', plan_path: first.plan_path })
  expect(result).toMatchObject({ processed: 1, unattempted: 1, saved: 0 })
  expect(result.results).toContainEqual(expect.objectContaining({ status: 'billing_safety_violation' }))
  expect(f.cards.size).toBe(1)
})

it('fails registration without its required services and resolves deployment defaults without network access', async () => {
  const ctx = new Context()
  try { await expect(registerProductionTool(ctx, {}, 2)).rejects.toThrow('凭证') } finally { await ctx.fiber.dispose() }
  const f = await fixture({}, true, false)
  vi.stubEnv('DSH_HOME', undefined)
  await registerProductionTool(f.ctx, {}, 2)
  expect(f.ctx.tools.get('muse_production')).toBeDefined()
  expect(f.calls).toHaveLength(0)
})

it.each([false, true])('loads the production tool with omitted settings through programmatic=%s composition without contacting Jubian', async (programmatic) => {
  const root = await tempDir(); disposers.push(() => cleanup(root))
  vi.stubEnv('DSH_HOME', root)
  const f = await sessionVideoShot(root, { reviewMode: 'advisory', sessionVideoSelection: true, productionPackaging: true }, true, programmatic)
  disposers.push(f.dispose)
  await f.ctx.plugin(MemoryCredentials, {})
  const agent = await f.create('production-default-config')
  expect(f.ctx.tools.get('muse_production', agent)).toBeDefined()
  expect(f.requests).toEqual([])
})

it('uses a configured home and fails a missing credential before any provider request', async () => {
  const f = await fixture({}, true, false)
  vi.stubEnv('DSH_HOME', f.root)
  await registerProductionTool(f.ctx, { baseUrl: 'https://production.invalid', workspaceSecrets: false }, 2)
  await f.ctx.credentials.unset(credentialRef('JUBIANAI_ADMIN_TOKEN'))
  await expect(f.preview()).rejects.toThrow()
  expect(f.calls).toHaveLength(0)
})

it('supports an absolute project from a session without cwd or a named remote project', async () => {
  const f = await fixture()
  f.respond((path, data) => path === '/aigc/script/4908' ? { id: 4908 } : data)
  const agent = (await f.ctx.agents.create({ sessionId: SessionId('without-cwd'), agentOptions: { provider: 'mock', model: 'mock' }, meta: {} })).agent
  const report = await f.call({ method: 'preview', project_dir: f.root, script: f.script, episode: 1,
    ratio: '16:9', gen_type: 3 }, false, agent)
  expect(report).toMatchObject({ script_id: 4908 })
})

it('keeps readable legacy current-material fields in the preview even when their metadata is incomplete', async () => {
  const f = await fixture(), first = await f.preview()
  expect(await f.call({ method: 'apply', plan_path: first.plan_path })).toMatchObject({ saved: 1 })
  const card = f.cards.get(10000)!
  card.storyboardMaterialList = [
    { materialKey: 'legacy_a', materialType: 'audio', assetName: '旧名字' },
    { materialKey: 'legacy_b', materialType: 'audio' },
  ]
  const report = await f.preview()
  expect(report.package_index).toContainEqual(expect.objectContaining({ current_assets: [
    expect.objectContaining({ name: '旧名字', asset_id: null, url: null }),
    expect.objectContaining({ name: '', asset_id: null, url: null }),
  ] }))
})

it('retains a non-Error publication failure for reconciliation and continues other independent packages', async () => {
  vi.spyOn(Publication, 'publishProductionCard').mockRejectedValueOnce('uncertain provider failure')
  const f = await fixture(), first = await f.preview()
  const result = await f.call({ method: 'apply', plan_path: first.plan_path })
  expect(result.results).toContainEqual(expect.objectContaining({ status: 'reconcile_required', error: 'Publication failed' }))
  expect(f.cards.size).toBe(0)
})

it('keeps an incomplete creation receipt unsaved and retains the original reconciliation response', async () => {
  vi.spyOn(Publication, 'publishProductionCard').mockResolvedValueOnce({ status: 'reconcile_required', original_key: 'original-create' })
  const f = await fixture(), report = await f.preview()
  expect(await f.call({ method: 'apply', plan_path: report.plan_path })).toMatchObject({ saved: 0,
    results: [expect.objectContaining({ status: 'reconcile_required', original_key: 'original-create' })] })
  expect(f.cards.size).toBe(0)
})
