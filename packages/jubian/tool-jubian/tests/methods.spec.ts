import { createHash } from 'node:crypto'
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest'
import { JubianClient, JubianError, JubianLedger } from '@deepseek-ai/dsh-jubian'
import { assetMethod, catalogMethod, mediaMethod, resolveImageBatchOptions, resolveStoryboardBatchOptions, STORED_GENERATION_FLAG_NOTE, storyboardMethod, videoMethod } from '../src/methods.ts'
import type { MethodArgs, MethodDeps } from '../src/methods.ts'
import type { ExcludedImageRow } from '../src/image.ts'
import * as Native from '../src/native.ts'
import { bodyHash, requireArguments } from '../src/write.ts'
import { buildImageRequest, validateVideoDuration } from '@deepseek-ai/dsh-jubian-api'

const IMAGE_CATALOGUE = [{ id: 42, standardId: 42, modelId: 'gpt-image-2', platformId: 'YU_DIAN', unitPrice: 0.5,
  unit: '张', genTypes: [{ id: 7, type: 3 }],
  videoStandards: [{ id: 91, ratio: '16:9', resolution: '1K', width: 1280, height: 720, genNum: 1 }] }]

// The live account catalogue lists gpt-image-2 twice: two platforms, two prices.
const MULTI_IMAGE_CATALOGUE = [
  { id: 66, modelId: 'gpt-image-2', platformId: 'KU_AI', unitPrice: 0.12, unit: '张',
    genTypes: [{ id: 7, type: 3 }],
    videoStandards: [{ id: 91, ratio: '16:9', resolution: '1K', width: 1280, height: 720, genNum: 1 }] },
  { id: 76, modelId: 'gpt-image-2', platformId: 'DUO_YUAN_TAN_SUO', unitPrice: 1.05, unit: '条',
    genTypes: [{ id: 8, type: 3 }],
    videoStandards: [{ id: 92, ratio: '16:9', resolution: '1K', width: 1280, height: 720, genNum: 1 }] },
]

const PORTRAIT_IMAGE_CATALOGUE = [{ id: 66, modelId: 'gpt-image-2', platformId: 'KU_AI',
  unitPrice: 0.12, unit: '张', genTypes: [{ id: 7, type: 3 }], videoStandards: [
    { id: 91, ratio: '16:9', resolution: '1K', width: 1280, height: 720, genNum: 1 },
    { id: 93, ratio: '9:16', resolution: '1K', width: 720, height: 1280, genNum: 1 },
  ] }]

/** The generated image row the endpoint really answers with: a list, `assetUrl` and `id`. */
const GENERATED_IMAGE = [{ id: 900, assetId: 83749, assetUrl: 'https://x/gen.png', hsAssetStatus: 'Active', isUsed: 0 }]

// What the provider stores on every storyboard it holds, generated or not.
const STORYBOARD = { id: 916953, scriptId: 2708, isGenerate: 1, storyboardName: '第1集-分镜1',
  modelConfig: JSON.stringify({ platformId: 'YU_DIAN', modelId: 'doubao-seedance-2-0-260128', standardId: 11, genType: 3,
    modelGenerationTypeId: 7, videoStandardId: 91, duration: 8, ratio: '9:16', resolution: '720p', genNum: 1,
    materialList: [], backupModelList: [] }),
  storyboardMaterialList: [] }

/** A client stub that records every request and answers from a path-keyed table. */
function stubClient(handler: (request: { method: string; path: string; body?: Record<string, unknown> }) => unknown) {
  const calls: { method: string; path: string; body?: Record<string, unknown> }[] = []
  const client = new JubianClient({ credential: async () => 'token',
    fetch: async (url: string | URL | Request, init?: RequestInit) => {
      const request = { method: String(init?.method), path: (url as URL).toString(),
        ...(typeof init?.body === 'string' ? { body: JSON.parse(init.body) as Record<string, unknown> } : {}) }
      calls.push(request)
      const data = await handler(request)
      return data instanceof Response ? data : new Response(JSON.stringify({ code: 200, data }), { status: 200 })
    } })
  return { calls, client }
}

let root: string
let ledger: JubianLedger
beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'jubian-tools-'))
  ledger = new JubianLedger({ root })
  await writeFile(join(root, 'authorization.json'), JSON.stringify({ version: 1, projects: {
    '2708': { limit: '1000', unit: 'CNY', estimates: {
      image_generate: '1', storyboard_generate: '1', erase_subtitle: '1', video_upscale: '1',
    } },
  } }))
})
afterEach(async () => { await rm(root, { recursive: true, force: true }) })

it('rejects an absent material inventory instead of inferring an empty page', async () => {
  const { client } = stubClient(() => null)
  await expect(assetMethod(client, ledger, { method: 'materials', script_id: 2708 }))
    .rejects.toMatchObject({ code: 'CONTRACT_CHANGED' })
})

/** Use a legacy project setting when a fixture exercises image generation without testing inheritance. */
function stubImageClient(handler: Parameters<typeof stubClient>[0], readProject = (id: number): unknown => ({ id })) {
  return stubClient((request) => {
    const projectId = /\/aigc\/script\/([0-9]+)$/u.exec(request.path)?.[1]
    return request.method === 'GET' && projectId !== undefined ? readProject(Number(projectId)) : handler(request)
  })
}

/** A provider stub for the paid image path, with a scripted sequence of asset statuses. */
function imageProvider(catalogue: unknown = IMAGE_CATALOGUE, statuses: (string | null)[] = ['Active'],
  project?: unknown) {
  let reads = 0
  return stubImageClient((request) => {
    if (request.path.includes('getSelectList')) return catalogue
    if (request.path.includes('/aigc/asset/list?')) return { total: 2, rows: [77, 83749].map(id =>
      ({ id, scriptId: 2708, assetName: '陆沉舟', assetType: 1, delFlag: '0' })) }
    if (request.path.includes('/aigc/material/list?')) return { total: 0, rows: [] }
    if (request.path.includes('getGeneratedImageByAssetId')) return GENERATED_IMAGE
    if (request.method === 'GET' && request.path.includes('/aigc/asset/')) {
      const status = statuses[Math.min(reads, statuses.length - 1)]
      reads += 1
      return { id: 83749, name: '陆沉舟', assetType: 1, hsLocal: 0, hsAssetStatus: status }
    }
    return 83749
  }, project === undefined ? undefined : () => project)
}

/** Readback seams that advance instantly, so a poll loop costs no wall clock. */
function imageDeps(
  image: { selection?: { platformId?: string; standardId?: number }; timeoutMs?: number; pollMs?: number } = {},
) {
  const clock = { value: 0 }
  return { image: {
    ...(image.selection === undefined ? {} : { selection: image.selection }),
    activeTimeoutMs: image.timeoutMs ?? 180_000,
    pollIntervalMs: image.pollMs ?? 100,
    now: (): number => clock.value,
    sleep: async (ms: number): Promise<void> => { clock.value += ms },
  } }
}

describe('image request pricing', () => {
  const tokenRate = { ...IMAGE_CATALOGUE[0]!, unitPrice: 135, unit: '元/百万 tokens' }
  const image = { asset_name: 'lead', asset_type: 1, prompt: 'ready', idempotency_key: 'image-budget' }
  const project = { id: 2708, scriptStyle: 3 }

  it('refuses a catalogue token rate without a per-request estimate for an inherited 3D style', async () => {
    const { client, calls } = imageProvider([tokenRate], undefined, project)
    await writeFile(join(root, 'authorization.json'), JSON.stringify({ version: 1, projects: {
      '2708': { limit: '200', unit: 'CNY' },
    } }))
    const request = videoMethod(client, ledger, { method: 'image_generate', script_id: 2708, ...image }, imageDeps())
    await expect(request).rejects.toMatchObject({ code: 'BUDGET_EXCEEDED' })
    await expect(request).rejects.toThrow('按张人民币价格')
    expect(calls.map(call => [call.method, new URL(call.path).pathname])).toEqual([
      ['GET', '/prod-api/aigc/script/2708'], ['GET', '/prod-api/model/charge/getSelectList'],
    ])
    expect(await ledger.records()).toEqual([])
  })

  it('inherits the 3D style, uses an authorized estimate and replays the same paid request', async () => {
    const { client, calls } = imageProvider([tokenRate], undefined, project)
    const args = { method: 'image_generate' as const, script_id: 2708, ...image }
    await videoMethod(client, ledger, args, imageDeps())
    const writes = calls.filter(call => call.method === 'POST')
    expect(writes).toHaveLength(1)
    expect(JSON.parse(String(writes[0]?.body?.modelConfig))).toMatchObject({ standardId: 42, style: 3 })
    expect(await ledger.find(image.idempotency_key)).toMatchObject({ quoted_amount: '1.00', quote_unit: 'CNY' })
    const beforeReplay = await ledger.records()
    await expect(videoMethod(client, ledger, args, imageDeps())).resolves.toMatchObject({ replayed: true, outcome: 'accepted' })
    expect(calls.filter(call => call.method === 'POST')).toHaveLength(1)
    expect(await ledger.records()).toEqual(beforeReplay)
  })

  it('ignores a caller estimate when the selected row states a per-image price', async () => {
    const { client } = imageProvider([IMAGE_CATALOGUE[0]], undefined, project)
    const result = await videoMethod(client, ledger, { method: 'image_generate', script_id: 2708, ...image,
      estimated_cost_cny: '9.99', estimate_basis: 'Caller rate that must not override the catalogue' }, imageDeps())
    expect(await ledger.find(image.idempotency_key)).toMatchObject({ quoted_amount: '0.5', quote_unit: 'CNY' })
    expect(result.budget).toMatchObject({ this_submission: {
      reservation: { status: 'recorded', amount: '0.5', unit: 'CNY' } } })
    expect(result.budget).not.toHaveProperty('this_submission.estimated')
    expect(result.budget).not.toHaveProperty('this_submission.estimate_basis')
  })

  it('reserves the caller estimate and marks its basis when the row has no per-image price', async () => {
    const { client } = imageProvider([tokenRate], undefined, project)
    await writeFile(join(root, 'authorization.json'), JSON.stringify({ version: 1, projects: {
      '2708': { limit: '200', unit: 'CNY' },
    } }))
    const basis = '目录 135 元/百万 tokens，按本次提示词预计 15k tokens 换算'
    const result = await videoMethod(client, ledger, { method: 'image_generate', script_id: 2708, ...image,
      estimated_cost_cny: '2.00', estimate_basis: basis }, imageDeps())
    expect(await ledger.find(image.idempotency_key)).toMatchObject({ quoted_amount: '2.00', quote_unit: 'CNY' })
    expect(result.budget).toMatchObject({ this_submission: {
      estimated: true, estimate_basis: basis,
      reservation: { status: 'recorded', amount: '2.00', unit: 'CNY' } } })
  })

  it.each(['image_generate', 'image_generate_batch'] as const)
  ('refuses an incomplete caller estimate in %s before any provider request', async (method) => {
    const { client, calls } = imageProvider([tokenRate], undefined, project)
    const item = { ...image, idempotency_key: `incomplete-${method}` }
    await expect(videoMethod(client, ledger, method === 'image_generate'
      ? { method, script_id: 2708, ...item, estimated_cost_cny: '2.00' }
      : { method, script_id: 2708, items: [item], estimated_cost_cny: '2.00' }, imageDeps()))
      .rejects.toMatchObject({ code: 'INVALID_ARGUMENT' })
    expect(calls).toEqual([])
    expect(await ledger.records()).toEqual([])
  })

  it('submits only the item with an admissible price in a mixed image batch', async () => {
    const flat = { ...IMAGE_CATALOGUE[0]!, id: 76, standardId: 76, platformId: 'DUO_YUAN_TAN_SUO', unit: ' 元/张 ' }
    const { client, calls } = imageProvider([tokenRate, flat], undefined, project)
    await writeFile(join(root, 'authorization.json'), JSON.stringify({ version: 1, projects: {
      '2708': { limit: '200', unit: 'CNY' },
    } }))
    const result = await videoMethod(client, ledger, { method: 'image_generate_batch', script_id: 2708,
      items: [
        { ...image, image_platform_id: tokenRate.platformId },
        { ...image, idempotency_key: 'flat-image', asset_name: 'other', image_platform_id: flat.platformId },
      ] }, imageDeps())
    expect(result.results).toMatchObject([
      { idempotency_key: image.idempotency_key, outcome: 'not_sent', generation_status: 'not_submitted' },
      { idempotency_key: 'flat-image', outcome: 'accepted' },
    ])
    const writes = calls.filter(call => call.method === 'POST')
    expect(writes.map(call => call.body?.assetName)).toEqual(['other'])
    expect(JSON.parse(String(writes[0]?.body?.modelConfig))).toMatchObject({ standardId: 76, style: 3 })
    expect(await ledger.find(image.idempotency_key)).toBeUndefined()
    expect(await ledger.find('flat-image')).toMatchObject({ quoted_amount: '0.5', quote_unit: 'CNY' })
  })

  it('quotes the admitted row selected from a filtered catalogue', async () => {
    const flat = { ...IMAGE_CATALOGUE[0]!, id: 76, standardId: 76, platformId: 'DUO_YUAN_TAN_SUO', unit: '元/条' }
    const { client, calls } = imageProvider([tokenRate, flat])
    const deps: MethodDeps = imageDeps()
    deps.image = { ...deps.image, allowedStandardIds: [76] }
    await videoMethod(client, ledger, { method: 'image_generate', script_id: 2708, ...image }, deps)
    const sent = calls.filter(call => call.method === 'POST')
    expect(sent).toHaveLength(1)
    expect(JSON.parse(String(sent[0]?.body?.modelConfig))).toMatchObject({ standardId: 76 })
    expect(await ledger.find(image.idempotency_key)).toMatchObject({ quoted_amount: '0.5', quote_unit: 'CNY' })
  })

  it('replays an accepted legacy token-priced image without changing its reservation', async () => {
    const { client, calls } = imageProvider([tokenRate])
    const payload = buildImageRequest({ scriptId: 2708, assetName: image.asset_name, assetType: image.asset_type,
      prompt: image.prompt, references: [] }, [tokenRate])
    await ledger.begin({ idempotencyKey: image.idempotency_key, method: 'image_generate', scriptId: 2708,
      requestSha256: bodyHash(payload), quotedAmount: '135', quoteUnit: 'CNY' })
    await ledger.settle(image.idempotency_key, { outcome: 'accepted', httpStatus: 200, applicationCode: 200,
      responseSha256: bodyHash({ code: 200, data: 83749 }) })
    const before = await ledger.records()
    await expect(videoMethod(client, ledger, { method: 'image_generate', script_id: 2708, ...image }, imageDeps()))
      .resolves.toMatchObject({ replayed: true, outcome: 'accepted',
        budget: { this_submission: { reservation: { amount: '135', unit: 'CNY' } } } })
    expect(calls.map(call => call.method)).toEqual(['GET', 'GET'])
    expect(await ledger.records()).toEqual(before)
  })
})

describe('image batch pre-submission quote', () => {
  const priced = IMAGE_CATALOGUE[0]!
  const unpriced = { ...priced, id: 76, standardId: 76, platformId: 'DUO_YUAN_TAN_SUO',
    unitPrice: undefined, unit: undefined }
  const project = { id: 2708, scriptStyle: 3 }
  const items = [
    { asset_name: 'lead', asset_type: 1, prompt: 'ready', idempotency_key: 'priced-image',
      image_platform_id: priced.platformId },
    { asset_name: 'other', asset_type: 1, prompt: 'ready', idempotency_key: 'unpriced-image',
      image_platform_id: unpriced.platformId },
  ]

  it('returns each catalogue price, the planned quantity, the total and the project ceiling before paying', async () => {
    const { client, calls } = imageProvider([priced, unpriced], undefined, project)
    await writeFile(join(root, 'authorization.json'), JSON.stringify({ version: 1, projects: {
      '2708': { limit: '20', unit: 'CNY' },
    } }))
    const result = await videoMethod(client, ledger, { method: 'image_generate_batch', script_id: 2708, items }, imageDeps())
    expect(result.quote).toMatchObject({
      scope: 'before_submission', currency: 'CNY', planned_quantity: 2, total: null, pricing_complete: false,
      items: [
        { index: 0, idempotency_key: 'priced-image', asset_name: 'lead', planned_quantity: 1,
          unit_price: 0.5, unit: '张', amount: '0.50', pricing_basis: 'catalogue_price' },
        { index: 1, idempotency_key: 'unpriced-image', asset_name: 'other', planned_quantity: 1,
          unit_price: null, unit: null, amount: null, pricing_basis: 'unknown' },
      ],
      project: { script_id: 2708, limit_cents: 2000, unit: 'CNY', source: 'project',
        settled_cents: 0, reserved_cents: 0, remaining_cents: 2000, accounting_complete: true },
    })
    // The unquoted item is refused before dispatch; only the priced item is sent.
    expect(result.results).toMatchObject([
      { idempotency_key: 'priced-image', status: 'returned' },
      { idempotency_key: 'unpriced-image', status: 'error', outcome: 'not_sent' },
    ])
    expect(calls.filter(call => call.method === 'POST').map(call => call.body?.assetName)).toEqual(['lead'])
  })

  it('sums a fully priced batch and reports complete pricing', async () => {
    const second = { ...priced, id: 76, standardId: 76, platformId: 'DUO_YUAN_TAN_SUO' }
    const { client } = imageProvider([priced, second], undefined, project)
    const result = await videoMethod(client, ledger, { method: 'image_generate_batch', script_id: 2708,
      items: [items[0]!, { ...items[1]!, image_platform_id: second.platformId }] }, imageDeps())
    expect(result.quote).toMatchObject({ total: '1.00', pricing_complete: true,
      items: [{ amount: '0.50' }, { amount: '0.50' }],
      project: { limit_cents: 100000, remaining_cents: 100000 } })
  })

  it('uses one caller estimate for unpriced items and marks the reservation basis', async () => {
    const { client } = imageProvider([priced, unpriced], undefined, project)
    await writeFile(join(root, 'authorization.json'), JSON.stringify({ version: 1, projects: {
      '2708': { limit: '200', unit: 'CNY' },
    } }))
    const basis = '目录 135 元/百万 tokens，按每张预计 8k tokens 换算'
    const result = await videoMethod(client, ledger, { method: 'image_generate_batch', script_id: 2708, items,
      estimated_cost_cny: '1.50', estimate_basis: basis }, imageDeps())
    expect(result.quote).toMatchObject({ total: '2.00', pricing_complete: true, items: [
      { amount: '0.50', pricing_basis: 'catalogue_price' },
      { amount: '1.50', pricing_basis: 'caller_estimate', unit_price: null, unit: null },
    ] })
    expect(result.results).toMatchObject([
      { idempotency_key: 'priced-image', budget: { this_submission: {
        reservation: { amount: '0.5' } } } },
      { idempotency_key: 'unpriced-image', budget: { this_submission: {
        estimated: true, estimate_basis: basis, reservation: { amount: '1.50' } } } },
    ])
    expect(await ledger.find('priced-image')).toMatchObject({ quoted_amount: '0.5' })
    expect(await ledger.find('unpriced-image')).toMatchObject({ quoted_amount: '1.50', quote_unit: 'CNY' })
  })

  it('quotes and reads the ceiling without a paid write when every item is refused', async () => {
    const { client, calls } = imageProvider([priced], undefined, project)
    await writeFile(join(root, 'authorization.json'), JSON.stringify({ version: 1, projects: {
      '2708': { limit: '0.20', unit: 'CNY' },
    } }))
    const result = await videoMethod(client, ledger, { method: 'image_generate_batch', script_id: 2708,
      items: [items[0]!] }, imageDeps())
    expect(result.results).toMatchObject([{ status: 'error', outcome: 'not_sent' }])
    expect(result.quote).toMatchObject({ total: '0.50', pricing_complete: true,
      project: { limit_cents: 20, settled_cents: 0, reserved_cents: 0, remaining_cents: 20 } })
    expect(calls.filter(call => call.method === 'POST')).toEqual([])
    expect(await ledger.records()).toEqual([])
  })
})

describe('explicit image catalogue selection', () => {
  const catalogue = [...IMAGE_CATALOGUE, { ...IMAGE_CATALOGUE[0]!, id: 71,
    modelId: 'doubao-seedream-5-0-260128', platformId: 'FANG_ZHOU', videoStandards: [
      { id: 101, ratio: '16:9', resolution: '2K', width: 0, height: 0, genNum: 1 },
      { id: 102, ratio: '16:9', resolution: '2K', width: 0, height: 0, genNum: 1 },
    ] }]
  const selection = { image_model_id: 'doubao-seedream-5-0-260128', image_platform_id: 'FANG_ZHOU',
    image_resolution: '2K', image_spec_id: 102 }

  it.each(['image_generate', 'image_generate_batch'])('passes explicit model and specification through %s', async (method) => {
    const { client, calls } = imageProvider(catalogue)
    const item = { asset_name: 'lead', asset_type: 1, prompt: 'ready', idempotency_key: method, ...selection }
    await videoMethod(client, ledger, method === 'image_generate'
      ? { method, script_id: 2708, ...item }
      : { method, script_id: 2708, items: [item] },
    imageDeps({ selection: { platformId: 'YU_DIAN', standardId: 42 } }))
    const writes = calls.filter(call => call.method === 'POST')
    expect(writes).toHaveLength(1)
    expect(JSON.parse(String(writes[0]!.body!.modelConfig))).toMatchObject({ modelId: selection.image_model_id,
      platformId: selection.image_platform_id, resolution: '2K', standardId: 71, videoStandardId: 102 })
  })

  it('generates with the permitted Sunburst row without inheriting a different model pin', async () => {
    const rows = [{ ...IMAGE_CATALOGUE[0]!, id: 86, standardId: 86, modelId: 'gpt-image-2.5-sunburst-c', platformId: 'KU_AI' }]
    const { client, calls } = imageProvider(rows)
    const deps: MethodDeps = imageDeps({ selection: { platformId: 'YU_DIAN', standardId: 42 } })
    deps.image = { ...deps.image, allowedStandardIds: [76, 66, 86] }
    await videoMethod(client, ledger, { method: 'image_generate', script_id: 2708, asset_name: 'lead', asset_type: 1,
      prompt: 'ready', idempotency_key: 'sunburst', image_model_id: 'gpt-image-2.5-sunburst-c' }, deps)
    const writes = calls.filter(call => call.method === 'POST')
    expect(writes).toHaveLength(1)
    expect(JSON.parse(String(writes[0]!.body!.modelConfig))).toMatchObject({ modelId: 'gpt-image-2.5-sunburst-c',
      platformId: 'KU_AI', standardId: 86 })
  })

  it.each(['image_generate', 'image_generate_batch'])('refuses excluded image channels before any charge in %s', async (method) => {
    const { client, calls } = imageProvider(catalogue)
    const item = { asset_name: 'lead', asset_type: 1, prompt: 'ready', idempotency_key: method, ...selection }
    const deps: MethodDeps = imageDeps()
    deps.image = { ...deps.image, allowedStandardIds: [76, 66, 86] }
    await expect(videoMethod(client, ledger, method === 'image_generate'
      ? { method, script_id: 2708, ...item } : { method, script_id: 2708, items: [item] }, deps)).rejects.toThrow()
    expect(calls.filter(call => call.method !== 'GET')).toEqual([])
  })

  it('rejects an absent batch model before any paid write', async () => {
    const { client, calls } = imageProvider(catalogue)
    await expect(videoMethod(client, ledger, { method: 'image_generate_batch', script_id: 2708, items: [
      { asset_name: 'valid', asset_type: 1, prompt: 'ready', idempotency_key: 'valid', ...selection },
      { asset_name: 'missing', asset_type: 1, prompt: 'ready', idempotency_key: 'missing', image_model_id: 'absent' },
    ] }, imageDeps())).rejects.toThrow()
    expect(calls.filter(call => call.method !== 'GET')).toEqual([])
  })
})

describe('live image channel allowances', () => {
  const sunburst = 'gpt-image-2.5-sunburst-c'
  const duo = 'DUO_YUAN_TAN_SUO'
  const imageSpecs = (id: number, resolution: '1K' | '1.5K' = '1K') => {
    const width = resolution === '1.5K' ? 1920 : 1280
    const height = resolution === '1.5K' ? 1080 : 720
    return [
      { id, ratio: '16:9', resolution, width, height, genNum: 1 },
      { id: id + 1000, ratio: '9:16', resolution, width: height, height: width, genNum: 1 },
    ]
  }
  const legacyRow = { ...MULTI_IMAGE_CATALOGUE[0]!, id: 86, modelId: sunburst, unitPrice: 0.405 }
  const duoRow = { ...legacyRow, id: 1721, platformId: duo, unitPrice: 0.4, unit: ' 元/条 ',
    genTypes: [{ id: 117, type: 3 }], videoStandards: imageSpecs(2941) }
  const additionalRows = [
    { ...duoRow, id: 1722, modelId: 'seedream-5-5', platformId: 'FANG_ZHOU', unitPrice: 0.18, unit: '元/张',
      videoStandards: imageSpecs(2942, '1.5K') },
    { ...duoRow, id: 1724, modelId: 'midjourney-v8.2', unitPrice: 0.6, videoStandards: imageSpecs(2944) },
    { ...duoRow, id: 1725, modelId: 'qwen-image-3.0', platformId: 'HH', unitPrice: 0.18, unit: '元/张',
      videoStandards: imageSpecs(2945) },
    { ...duoRow, id: 1726, modelId: 'qwen-image-3.0-pro', platformId: 'HH', unitPrice: 0.5, unit: '元/张',
      videoStandards: imageSpecs(2946) },
  ]
  const blockedRow = { ...duoRow, id: 1723, modelId: 'midjourney-v7', unitPrice: 0.6, videoStandards: imageSpecs(2943) }
  const allowedStandardIds = [66, 76, 86]
  const allowedRoutes = [duoRow, ...additionalRows].map(({ modelId, platformId }) => ({ modelId, platformId }))
  const image = { asset_name: 'lead', asset_type: 1, prompt: 'ready', idempotency_key: 'sunburst-duo' }
  const selection = { image_model_id: sunburst, image_platform_id: duo }
  const legacyItem = { ...image, asset_name: 'legacy lead', idempotency_key: 'sunburst-ku', image_model_id: sunburst }
  const platformOverrides = [
    { entry: 'single image', request: { method: 'image_generate', script_id: 2708, ...image, image_platform_id: duo } },
    { entry: 'top-level batch', request: { method: 'image_generate_batch', script_id: 2708, image_platform_id: duo, items: [image] } },
    { entry: 'batch item', request: { method: 'image_generate_batch', script_id: 2708, items: [{ ...image, image_platform_id: duo }] } },
  ] satisfies { entry: string; request: MethodArgs }[]

  it('lists the exact permitted pair from the live image catalogue alongside the legacy row', async () => {
    const stringId = { ...duoRow, id: String(duoRow.id) }
    const tokenRate = { ...duoRow, id: 1730, unit: '元/百万 tokens' }
    const missingPrice = { ...duoRow, id: 1731, unitPrice: undefined }
    const missingId = { ...duoRow, id: undefined }
    const invalidId = { ...duoRow, id: 'invalid' }
    const sameModel = { ...duoRow, id: 1732, platformId: 'OTHER' }
    const samePlatform = { ...duoRow, id: 1733, modelId: 'another-model' }
    const zeroPrice = { ...duoRow, id: 1734, unitPrice: 0 }
    const subCentPrice = { ...duoRow, id: 1735, unitPrice: 0.004 }
    const noSpec = { ...duoRow, id: 1736, videoStandards: [] }
    const { client, calls } = imageProvider([legacyRow, stringId, ...additionalRows, blockedRow,
      tokenRate, missingPrice, missingId, invalidId, sameModel, samePlatform, zeroPrice, subCentPrice, noSpec, null, 'invalid row'])
    const read = await catalogMethod(client, { method: 'models', task_type: 2 }, allowedStandardIds, allowedRoutes)
    expect(read.models).toEqual([legacyRow, stringId, ...additionalRows])
    const both = ['imageAllowedStandardIds', 'imageAllowedRoutes']
    const unlisted = 'neither the row id nor the model and platform pair is listed'
    const noPrice = 'listed in imageAllowedRoutes, but the row states no per-image price of at least 0.01 CNY'
    const noId = 'listed in imageAllowedRoutes, but the row has no positive integer id'
    expect((read.excluded_models as ExcludedImageRow[]).map(row => [row.standard_id, row.excluded_by, row.reason])).toEqual([
      [1723, both, unlisted],
      [1730, ['imageAllowedRoutes'], noPrice],
      [1731, ['imageAllowedRoutes'], noPrice],
      [null, ['imageAllowedRoutes'], noId],
      ['invalid', ['imageAllowedRoutes'], noId],
      [1732, both, unlisted],
      [1733, both, unlisted],
      [1734, ['imageAllowedRoutes'], noPrice],
      [1735, ['imageAllowedRoutes'], noPrice],
      [1736, ['imageAllowedRoutes'], 'listed in imageAllowedRoutes, but the row has no supported 16:9 or 9:16 image specification'],
      [null, both, 'the catalogue entry is not a readable row'],
      [null, both, 'the catalogue entry is not a readable row'],
    ])
    expect(read.excluded_models).toContainEqual({ standard_id: 1723, model_id: 'midjourney-v7', platform_id: duo,
      excluded_by: both, reason: unlisted })
    expect(read.excluded_note).toBe('12 catalogue rows are left out by this Muse\'s deployment config. '
      + 'imageAllowedStandardIds and imageAllowedRoutes are read when Muse starts; restart Muse after changing them.')
    expect(calls.map(call => call.method)).toEqual(['GET'])
  })

  it('names the config field alone when only imageAllowedStandardIds restricts the catalogue', async () => {
    const { client } = imageProvider([legacyRow, duoRow])
    const read = await catalogMethod(client, { method: 'models', task_type: 2 }, allowedStandardIds)
    expect(read.models).toEqual([legacyRow])
    expect(read.excluded_models).toEqual([{ standard_id: duoRow.id, model_id: duoRow.modelId, platform_id: duo,
      excluded_by: ['imageAllowedStandardIds'], reason: 'the row id is not listed in imageAllowedStandardIds' }])
  })

  it('adds nothing to an unrestricted or fully permitted catalogue read', async () => {
    const { client } = imageProvider([legacyRow, duoRow])
    await expect(catalogMethod(client, { method: 'models', task_type: 2 })).resolves.toEqual({ models: [legacyRow, duoRow] })
    await expect(catalogMethod(client, { method: 'models', task_type: 2 }, [86, 1721]))
      .resolves.toEqual({ models: [legacyRow, duoRow] })
  })

  it.each(['image_generate', 'image_generate_batch'])('uses the live channel selectors and price in %s', async (method) => {
    const { client, calls } = imageProvider([legacyRow, duoRow, ...additionalRows])
    const deps: MethodDeps = imageDeps({ selection: { standardId: 86 } })
    deps.image = { ...deps.image, allowedStandardIds, allowedRoutes }
    const item = { ...image, ...selection }
    const otherItems = additionalRows.map(row => ({ ...image, idempotency_key: row.modelId, asset_name: row.modelId,
      image_model_id: row.modelId, image_platform_id: row.platformId, image_aspect_ratio: '9:16' as const }))
    await videoMethod(client, ledger, method === 'image_generate'
      ? { method, script_id: 2708, ...item }
      : { method, script_id: 2708, items: [item, legacyItem, ...otherItems] }, deps)
    const writes = calls.filter(call => call.method === 'POST')
    expect(writes).toHaveLength(method === 'image_generate' ? 1 : 6)
    expect(JSON.parse(String(writes.find(call => call.body?.assetName === image.asset_name)?.body?.modelConfig)))
      .toMatchObject({ modelId: sunburst, platformId: duo, standardId: duoRow.id,
        modelGenerationTypeId: 117, videoStandardId: 2941 })
    expect(await ledger.find(image.idempotency_key)).toMatchObject({ quoted_amount: '0.4', quote_unit: 'CNY' })
    if (method === 'image_generate_batch') {
      const legacyWrite = writes.find(call => call.body?.assetName === legacyItem.asset_name)
      expect(JSON.parse(String(legacyWrite?.body?.modelConfig)))
        .toMatchObject({ modelId: sunburst, platformId: 'KU_AI', standardId: legacyRow.id })
      expect(await ledger.find(legacyItem.idempotency_key)).toMatchObject({ quoted_amount: '0.405', quote_unit: 'CNY' })
      for (const row of additionalRows) {
        const request = writes.find(call => call.body?.assetName === row.modelId)
        expect(JSON.parse(String(request?.body?.modelConfig)))
          .toMatchObject({ modelId: row.modelId, platformId: row.platformId, standardId: row.id,
            ratio: '9:16', resolution: row.videoStandards[1]!.resolution, videoStandardId: row.videoStandards[1]!.id })
        expect(await ledger.find(row.modelId)).toMatchObject({ quoted_amount: String(row.unitPrice), quote_unit: 'CNY' })
      }
    }
  })

  it.each(['image_generate', 'image_generate_batch'])('uses a saved channel row in %s with no explicit override', async (method) => {
    const { client, calls } = imageProvider([legacyRow, duoRow])
    const deps: MethodDeps = imageDeps({ selection: { standardId: duoRow.id } })
    deps.image = { ...deps.image, allowedStandardIds, allowedRoutes }
    await videoMethod(client, ledger, method === 'image_generate'
      ? { method, script_id: 2708, ...image }
      : { method, script_id: 2708, items: [image] }, deps)
    const writes = calls.filter(call => call.method === 'POST')
    expect(writes).toHaveLength(1)
    expect(JSON.parse(String(writes[0]?.body?.modelConfig)))
      .toMatchObject({ standardId: duoRow.id, platformId: duo })
    expect(await ledger.find(image.idempotency_key)).toMatchObject({ quoted_amount: '0.4', quote_unit: 'CNY' })
  })

  it.each(platformOverrides)('keeps the saved model when a $entry only changes its channel', async ({ request }) => {
    const { client, calls } = imageProvider([MULTI_IMAGE_CATALOGUE[1]!, legacyRow, duoRow])
    const deps: MethodDeps = imageDeps({ selection: { standardId: legacyRow.id } })
    deps.image = { ...deps.image, allowedStandardIds, allowedRoutes }
    await videoMethod(client, ledger, request, deps)
    const writes = calls.filter(call => call.method === 'POST')
    expect(writes).toHaveLength(1)
    expect(JSON.parse(String(writes[0]?.body?.modelConfig)))
      .toMatchObject({ modelId: sunburst, standardId: duoRow.id, platformId: duo })
    expect(await ledger.find(image.idempotency_key)).toMatchObject({ quoted_amount: '0.4', quote_unit: 'CNY' })
  })

  it('recognizes a configured model when its legacy catalogue row only provides standardId', async () => {
    const saved = { ...legacyRow, id: undefined, standardId: legacyRow.id }
    const { client, calls } = imageProvider([saved, duoRow, MULTI_IMAGE_CATALOGUE[1]!])
    const deps: MethodDeps = imageDeps()
    deps.image = { ...deps.image, selection: { modelId: sunburst, standardId: legacyRow.id } }
    await videoMethod(client, ledger, { method: 'image_generate', script_id: 2708, ...image, image_platform_id: duo }, deps)
    const writes = calls.filter(call => call.method === 'POST')
    expect(writes).toHaveLength(1)
    expect(JSON.parse(String(writes[0]?.body?.modelConfig)))
      .toMatchObject({ modelId: sunburst, standardId: duoRow.id, platformId: duo })
  })

  it.each([
    { missing: 'saved model row', rows: [MULTI_IMAGE_CATALOGUE[1]!, duoRow] },
    { missing: 'requested channel for the saved model', rows: [MULTI_IMAGE_CATALOGUE[1]!, legacyRow] },
  ])('refuses platform-only overrides when the $missing is missing', async ({ rows }) => {
    const { client, calls } = imageProvider(rows)
    const deps: MethodDeps = imageDeps({ selection: { standardId: legacyRow.id } })
    deps.image = { ...deps.image, allowedStandardIds, allowedRoutes }
    for (const { request } of platformOverrides) {
      await expect(videoMethod(client, ledger, request, deps)).rejects.toMatchObject({ code: 'CONTRACT_CHANGED' })
    }
    expect(calls.every(call => call.method === 'GET')).toBe(true)
    expect(await ledger.records()).toEqual([])
  })

  it.each(['image_generate', 'image_generate_batch'])('refuses a left-out row in %s naming the config field and the restart', async (method) => {
    const { client, calls } = imageProvider([legacyRow, duoRow, blockedRow])
    const deps: MethodDeps = imageDeps()
    deps.image = { ...deps.image, allowedStandardIds, allowedRoutes }
    const item = { ...image, image_model_id: blockedRow.modelId, image_platform_id: blockedRow.platformId }
    const refusal = videoMethod(client, ledger, method === 'image_generate'
      ? { method, script_id: 2708, ...item } : { method, script_id: 2708, items: [item] }, deps)
    await expect(refusal).rejects.toMatchObject({ code: 'CONTRACT_CHANGED' })
    await expect(refusal).rejects.toThrow(new RegExp('standardId=1723 modelId=midjourney-v7 platformId=' + duo
      + ' \\(imageAllowedStandardIds, imageAllowedRoutes: neither the row id nor the model and platform pair is listed\\)'))
    await expect(refusal).rejects.toThrow(/restart Muse after changing them/)
    expect(calls.every(call => call.method === 'GET')).toBe(true)
    expect(await ledger.records()).toEqual([])
  })

  it('refuses a saved row id the config leaves out before any paid request', async () => {
    const { client, calls } = imageProvider([legacyRow, duoRow, blockedRow])
    const deps: MethodDeps = imageDeps({ selection: { standardId: blockedRow.id } })
    deps.image = { ...deps.image, allowedStandardIds, allowedRoutes }
    await expect(videoMethod(client, ledger, { method: 'image_generate', script_id: 2708, ...image }, deps)).rejects.toThrow(
      `The selected image catalogue row is left out by this Muse's deployment config: standardId=1723 modelId=midjourney-v7 platformId=${duo}`)
    expect(calls.every(call => call.method === 'GET')).toBe(true)
    expect(await ledger.records()).toEqual([])
  })

  it('submits when the selection matches a permitted row beside a left-out one', async () => {
    const tokenRate = { ...duoRow, id: 1730, unit: '元/百万 tokens' }
    const { client, calls } = imageProvider([legacyRow, duoRow, tokenRate])
    const deps: MethodDeps = imageDeps()
    deps.image = { ...deps.image, allowedStandardIds, allowedRoutes }
    await videoMethod(client, ledger, { method: 'image_generate', script_id: 2708, ...image, ...selection }, deps)
    const writes = calls.filter(call => call.method === 'POST')
    expect(JSON.parse(String(writes[0]?.body?.modelConfig))).toMatchObject({ standardId: duoRow.id, platformId: duo })
  })

  it('refuses a model-only call for a route that needs a channel choice', async () => {
    const { client } = imageProvider([legacyRow, duoRow, ...additionalRows])
    const deps: MethodDeps = imageDeps()
    deps.image = { ...deps.image, allowedStandardIds, allowedRoutes }
    await expect(videoMethod(client, ledger, { method: 'image_generate', script_id: 2708, ...image,
      image_model_id: 'qwen-image-3.0' }, deps)).rejects.toThrow(
      'qwen-image-3.0 is permitted only through imageAllowedRoutes; name image_platform_id or pin one catalogue row')
    expect(await ledger.records()).toEqual([])
  })

  it('blocks Midjourney v7 even with an otherwise valid live row', async () => {
    const { client, calls } = imageProvider([legacyRow, duoRow, blockedRow])
    const deps: MethodDeps = imageDeps()
    deps.image = { ...deps.image, allowedStandardIds, allowedRoutes }
    const item = { ...image, image_model_id: blockedRow.modelId, image_platform_id: blockedRow.platformId }
    await expect(videoMethod(client, ledger, { method: 'image_generate', script_id: 2708, ...item }, deps))
      .rejects.toMatchObject({ code: 'CONTRACT_CHANGED' })
    await expect(videoMethod(client, ledger, { method: 'image_generate_batch', script_id: 2708,
      items: [legacyItem, item] }, deps)).rejects.toMatchObject({ code: 'CONTRACT_CHANGED' })
    expect(calls.every(call => call.method === 'GET')).toBe(true)
    expect(await ledger.records()).toEqual([])
  })

  it.each([
    ['wrong platform', { platformId: 'OTHER' }],
    ['no quote', { unitPrice: undefined }],
    ['zero quote', { unitPrice: 0 }],
    ['sub-cent quote', { unitPrice: 0.004 }],
    ['token pricing', { unit: '元/百万 tokens' }],
    ['missing specifications', { videoStandards: [] }],
    ['only an ambiguous specification', { videoStandards: [duoRow.videoStandards[0]!, { ...duoRow.videoStandards[0]!, id: 4999 }] }],
    ['missing generation type', { genTypes: [] }],
  ])('refuses %s before writing a single image or any item in a batch', async (_name, override) => {
    const { client, calls } = imageProvider([legacyRow, { ...duoRow, ...override }])
    const deps: MethodDeps = imageDeps()
    deps.image = { ...deps.image, allowedStandardIds, allowedRoutes }
    const item = { ...image, ...selection }
    await expect(videoMethod(client, ledger, { method: 'image_generate', script_id: 2708, ...item }, deps))
      .rejects.toMatchObject({ code: 'CONTRACT_CHANGED' })
    await expect(videoMethod(client, ledger, { method: 'image_generate_batch', script_id: 2708,
      items: [legacyItem, item] }, deps))
      .rejects.toMatchObject({ code: 'CONTRACT_CHANGED' })
    expect(calls.every(call => call.method === 'GET')).toBe(true)
    expect(await ledger.records()).toEqual([])
  })

  it.each(['16:9', '9:16'] as const)('admits a route with a %s specification and refuses its missing ratio', async (ratio) => {
    const videoStandards = duoRow.videoStandards.filter(spec => spec.ratio === ratio)
    const row = { ...duoRow, videoStandards }
    const { client, calls } = imageProvider([row])
    const deps: MethodDeps = imageDeps()
    deps.image = { ...deps.image, allowedStandardIds, allowedRoutes }
    await expect(catalogMethod(client, { method: 'models', task_type: 2 }, allowedStandardIds, allowedRoutes))
      .resolves.toEqual({ models: [row] })
    const missingRatio = ratio === '16:9' ? '9:16' : '16:9'
    await expect(videoMethod(client, ledger, { method: 'image_generate', script_id: 2708, ...image, ...selection,
      image_aspect_ratio: missingRatio }, deps)).rejects.toMatchObject({ code: 'CONTRACT_CHANGED' })
    expect(calls.every(call => call.method === 'GET')).toBe(true)
    expect(await ledger.records()).toEqual([])
    await videoMethod(client, ledger, { method: 'image_generate', script_id: 2708, ...image, ...selection,
      image_aspect_ratio: ratio }, deps)
    const payload = calls.find(call => call.method === 'POST')?.body?.modelConfig
    expect(JSON.parse(String(payload))).toMatchObject({ ratio, videoStandardId: videoStandards[0]!.id })
  })

  it('keeps the original channel for a model-only single image', async () => {
    const { client, calls } = imageProvider([legacyRow, duoRow])
    const deps: MethodDeps = imageDeps()
    deps.image = { ...deps.image, allowedStandardIds, allowedRoutes }
    await videoMethod(client, ledger, { method: 'image_generate', script_id: 2708, ...legacyItem }, deps)
    const writes = calls.filter(call => call.method === 'POST')
    expect(writes).toHaveLength(1)
    expect(JSON.parse(String(writes[0]?.body?.modelConfig)))
      .toMatchObject({ modelId: sunburst, standardId: legacyRow.id, platformId: 'KU_AI' })
    expect(await ledger.find(legacyItem.idempotency_key)).toMatchObject({ quoted_amount: '0.405', quote_unit: 'CNY' })
  })

  it.each([{ legacyIds: undefined }, { legacyIds: [86] }])
  ('keeps model-only calls from switching to the new channel with legacy IDs $legacyIds', async ({ legacyIds }) => {
    const { client, calls } = imageProvider([duoRow])
    const deps: MethodDeps = imageDeps()
    deps.image = { ...deps.image, allowedRoutes, ...(legacyIds === undefined ? {} : { allowedStandardIds: legacyIds }) }
    await expect(videoMethod(client, ledger, { method: 'image_generate', script_id: 2708, ...legacyItem }, deps))
      .rejects.toMatchObject({ code: 'CONTRACT_CHANGED' })
    await expect(videoMethod(client, ledger, { method: 'image_generate_batch', script_id: 2708,
      items: [legacyItem] }, deps)).rejects.toMatchObject({ code: 'CONTRACT_CHANGED' })
    expect(calls.every(call => call.method === 'GET')).toBe(true)
    expect(await ledger.records()).toEqual([])
  })
})

describe('image batch selection defaults', () => {
  const standards = [
    { id: 91, ratio: '16:9', resolution: '1K', width: 1280, height: 720, genNum: 1 },
    { id: 92, ratio: '16:9', resolution: '2K', width: 2560, height: 1440, genNum: 1 },
    { id: 93, ratio: '9:16', resolution: '1K', width: 720, height: 1280, genNum: 1 },
    { id: 94, ratio: '9:16', resolution: '2K', width: 1440, height: 2560, genNum: 1 },
  ]
  const catalogue = [
    { ...PORTRAIT_IMAGE_CATALOGUE[0]!, videoStandards: standards },
    { ...PORTRAIT_IMAGE_CATALOGUE[0]!, id: 76, platformId: 'OTHER',
      videoStandards: standards.map(row => ({ ...row, id: row.id + 100 })) },
    { ...IMAGE_CATALOGUE[0]!, id: 71, modelId: 'doubao-seedream-5-0-260128', platformId: 'FANG_ZHOU',
      videoStandards: [{ id: 102, ratio: '9:16', resolution: '2K', width: 0, height: 0, genNum: 1 }] },
  ]
  const item = (key: string) => ({ idempotency_key: key, asset_name: key, asset_type: 2, prompt: '公司大厅', references: [] })

  it('uses top-level model, platform, specification and portrait resolution for every paid request', async () => {
    const { client, calls } = imageProvider(catalogue)
    await videoMethod(client, ledger, { method: 'image_generate_batch', script_id: 2708,
      image_model_id: 'gpt-image-2', image_platform_id: 'KU_AI', image_spec_id: 94,
      image_aspect_ratio: '9:16', image_resolution: '2K', items: [item('portrait-a'), item('portrait-b')] },
    imageDeps({ selection: { platformId: 'YU_DIAN', standardId: 42 } }))
    const writes = calls.filter(call => call.method === 'POST')
    expect(writes).toHaveLength(2)
    for (const write of writes) expect(JSON.parse(String(write.body!.modelConfig))).toMatchObject({
      modelId: 'gpt-image-2', platformId: 'KU_AI', standardId: 66,
      videoStandardId: 94, ratio: '9:16', resolution: '2K',
    })
    expect((await ledger.records()).filter(record => record.outcome === 'accepted')).toHaveLength(2)
  })

  it('lets one item override batch dimensions without changing another item', async () => {
    const { client, calls } = imageProvider(catalogue)
    await videoMethod(client, ledger, { method: 'image_generate_batch', script_id: 2708,
      image_platform_id: 'KU_AI', image_aspect_ratio: '9:16', image_resolution: '2K', items: [
        item('inherited-portrait'), { ...item('landscape-override'), image_aspect_ratio: '16:9', image_resolution: '1K' },
      ] }, imageDeps())
    const configs = calls.filter(call => call.method === 'POST')
      .map(call => JSON.parse(String(call.body!.modelConfig)) as Record<string, unknown>)
    expect(configs).toEqual(expect.arrayContaining([
      expect.objectContaining({ ratio: '9:16', resolution: '2K', videoStandardId: 94 }),
      expect.objectContaining({ ratio: '16:9', resolution: '1K', videoStandardId: 91 }),
    ]))
    expect(configs).toHaveLength(2)
  })

  it.each([
    { image_platform_id: 'KU_AI' }, { image_model_id: 'gpt-image-2' },
    { image_model_id: 'gpt-image-2', image_platform_id: 'KU_AI' },
  ])('keeps a batch specification when an item repeats its selectors: %j', async (selectors) => {
    const { client, calls } = imageProvider(catalogue)
    await videoMethod(client, ledger, { method: 'image_generate_batch', script_id: 2708,
      image_model_id: 'gpt-image-2', image_platform_id: 'KU_AI', image_spec_id: 94, image_aspect_ratio: '9:16',
      items: [{ ...item('same-selection'), ...selectors }] }, imageDeps())
    const writes = calls.filter(call => call.method === 'POST')
    expect(writes).toHaveLength(1)
    expect(JSON.parse(String(writes[0]!.body!.modelConfig))).toMatchObject({
      modelId: 'gpt-image-2', platformId: 'KU_AI', standardId: 66,
      videoStandardId: 94, ratio: '9:16', resolution: '2K',
    })
  })

  it('clears an inherited specification when an item selects another platform and keeps the requested dimensions', async () => {
    const { client, calls } = imageProvider(catalogue)
    await videoMethod(client, ledger, { method: 'image_generate_batch', script_id: 2708,
      image_model_id: 'gpt-image-2', image_platform_id: 'KU_AI', image_spec_id: 94,
      image_aspect_ratio: '9:16', image_resolution: '2K',
      items: [{ ...item('other-platform'), image_platform_id: 'OTHER' }] }, imageDeps())
    const writes = calls.filter(call => call.method === 'POST')
    expect(writes).toHaveLength(1)
    expect(JSON.parse(String(writes[0]!.body!.modelConfig))).toMatchObject({
      platformId: 'OTHER', standardId: 76, videoStandardId: 194, ratio: '9:16', resolution: '2K',
    })
  })

  it('clears another model\'s platform and specification when an item overrides the batch model', async () => {
    const { client, calls } = imageProvider(catalogue)
    await videoMethod(client, ledger, { method: 'image_generate_batch', script_id: 2708,
      image_model_id: 'gpt-image-2', image_platform_id: 'KU_AI', image_spec_id: 94,
      image_aspect_ratio: '9:16', image_resolution: '2K',
      items: [{ ...item('other-model'), image_model_id: 'doubao-seedream-5-0-260128' }] }, imageDeps())
    const writes = calls.filter(call => call.method === 'POST')
    expect(writes).toHaveLength(1)
    expect(JSON.parse(String(writes[0]!.body!.modelConfig))).toMatchObject({
      modelId: 'doubao-seedream-5-0-260128', platformId: 'FANG_ZHOU', standardId: 71,
      videoStandardId: 102, ratio: '9:16', resolution: '2K',
    })
  })

  it('checks an item\'s portrait specification before submitting any item', async () => {
    const { client, calls } = imageProvider([catalogue[0]])
    await expect(videoMethod(client, ledger, { method: 'image_generate_batch', script_id: 2708, items: [
      item('valid-landscape'), { ...item('unavailable-portrait'), image_aspect_ratio: '9:16', image_resolution: '4K' },
    ] }, imageDeps())).rejects.toThrow('9:16')
    expect(calls.filter(call => call.method !== 'GET')).toEqual([])
    expect(await ledger.records()).toEqual([])
  })

  it('uses an item-only portrait specification during preflight and submission', async () => {
    const { client, calls } = imageProvider([catalogue[0]])
    await videoMethod(client, ledger, { method: 'image_generate_batch', script_id: 2708,
      items: [{ ...item('item-portrait'), image_aspect_ratio: '9:16', image_resolution: '2K', image_spec_id: 94 }] }, imageDeps())
    const writes = calls.filter(call => call.method === 'POST')
    expect(writes).toHaveLength(1)
    expect(JSON.parse(String(writes[0]!.body!.modelConfig))).toMatchObject({
      videoStandardId: 94, ratio: '9:16', resolution: '2K',
    })
  })

  it('rejects unsupported batch dimensions before reserving or charging any item', async () => {
    const { client, calls } = imageProvider([catalogue[0]])
    await expect(videoMethod(client, ledger, { method: 'image_generate_batch', script_id: 2708,
      image_aspect_ratio: '9:16', image_resolution: '4K',
      items: [item('unsupported-batch'), { ...item('valid-override'), image_resolution: '2K' }] }, imageDeps()))
      .rejects.toThrow('9:16')
    expect(calls.filter(call => call.method !== 'GET')).toEqual([])
    expect(await ledger.records()).toEqual([])
  })

  it('keeps the lowest supported landscape resolution when batch dimensions are omitted', async () => {
    const { client, calls } = imageProvider([catalogue[0]])
    await videoMethod(client, ledger, { method: 'image_generate_batch', script_id: 2708,
      items: [item('legacy-landscape')] }, imageDeps())
    expect(JSON.parse(String(calls.find(call => call.method === 'POST')!.body!.modelConfig))).toMatchObject({
      videoStandardId: 91, ratio: '16:9', resolution: '1K',
    })
  })
})

describe('jubian_video resolution guidance', () => {
  it.each([
    { status: 'succeeded', parent: 42, url: 'https://media.example/result.mp4', ready: 1 },
    { status: ' Completed ', parent: 42, url: 'https://media.example/result.mp4', ready: 1 },
    { status: 'running', parent: 42, url: 'https://media.example/stale.mp4', ready: 0 },
    { status: 'failed', parent: 42, url: 'https://media.example/stale.mp4', ready: 0 },
    { status: 'succeeded', parent: 43, url: 'https://media.example/other.mp4', ready: 0 },
    { status: 'succeeded', parent: 42, url: null, ready: 0 },
    { status: null, parent: 42, url: 'https://media.example/unknown.mp4', ready: 0 },
  ])('counts only this page\'s identified successful videos in guidance: %j', async ({ status, parent, url, ready }) => {
    const { client, calls } = stubClient(() => ({ total: 8, rows: [{ id: 901, aigcVideoTaskId: parent,
      taskStatus: status, resultList: [{ tosVideoUrl: url }] }] }))
    const result = await videoMethod(client, ledger, { method: 'subtasks', task_id: 42 })
    expect(result.subtasks).toMatchObject({ total: 8, rows: [{ parent_task_id: parent, status, video_url: url }] })
    expect(result.guidance).toContain(`本页有 ${ready} 项属于本任务、已成功且带 video_url 的结果`)
    expect(result.guidance).toContain('子结果数组位于 subtasks.rows')
    expect(result.guidance).toContain('运行中继续读原任务，失败停止等待并报告')
    expect(calls).toHaveLength(1)
    expect(calls[0]?.body).toEqual({ aigcVideoTaskId: 42 })
    expect(await ledger.records()).toEqual([])
  })

  it.each([undefined, '1080p'])('keeps %s resolution hints separate from paid authorization', async (target) => {
    const { client, calls } = stubClient(() => ({ total: 3, rows: [
      { id: 1, resolution: '720p' }, { id: 2, resolution: '1080p' }, { id: 3 },
    ] }))
    try {
      const result = await videoMethod(client, ledger, { method: 'subtasks', task_id: 42,
        ...(target === undefined ? {} : { delivery_resolution: target }) })
      expect((result.subtasks as { rows: { needs_upscale: boolean | null }[] }).rows.map(row => row.needs_upscale))
        .toEqual(target === undefined ? [null, null, null] : [true, false, null])
      expect(result.guidance).toContain('仅提示实际分辨率低于交付尺寸，不是内容不可用判定，也不构成付费义务')
      expect(result.guidance).toContain('needs_upscale 只是提示，不会自动提交或付费')
      expect(result.guidance).not.toContain('仿真人剧默认使用原片')
      expect(result.guidance).toContain('要不要转高清、要不要先问用户，由你按成片用途和价钱判断')
      expect(result.guidance).toContain('普通导出尺寸与真实源分辨率须分别如实报告')
      expect(result.guidance).toContain('1080p 是高清目标档位，不承诺精确 1080×1920')
      expect(result.guidance).toContain('实际宽高以输出文件探测为准')
      expect(result.guidance).not.toContain('必须先转高清才能使用')
      expect(calls).toHaveLength(1)
      expect(calls[0]?.path).toContain('/admin/aigc/video/task/sub/list')
    } finally { await rm(root, { recursive: true, force: true }) }
  })

  it('judges recorded upscale passes only from the model and label each row carries', async () => {
    const source = (lastModelId: string) => ({ modelId: 'doubao-seedance-2-0-260128', resolution: '720p',
      resultList: [{ taskType: 1, hdCount: 1, lastTaskType: 20, lastModelId,
        tosVideoUrl: 'https://media.example/base.mp4', lastTosVideoUrl: 'https://media.example/hd.mp4' }] })
    const pass = (resolution: string) => ({ modelId: 'AI MediaKit', resolution,
      resultList: [{ taskType: 20, hdCount: 1, lastTaskType: 20, tosVideoUrl: 'https://media.example/hd.mp4' }] })
    const { client } = stubClient(() => ({ total: 4, rows: [
      { id: 1, ...source('2074071626416742401') }, { id: 2, ...source('AI MediaKit') },
      { id: 3, ...pass('1080p') }, { id: 4, ...pass('720p') },
    ] }))
    const result = await videoMethod(client, ledger, { method: 'subtasks', task_id: 42, delivery_resolution: '1080p' })
    expect((result.subtasks as { rows: { upscale_model_id: string | null; needs_upscale: boolean | null }[] }).rows
      .map(row => [row.upscale_model_id, row.needs_upscale])).toEqual([
      ['2074071626416742401', false], ['AI MediaKit', null], ['AI MediaKit', false], ['AI MediaKit', true]])
  })
})

const UPSCALE_CATALOGUE = [
  { id: 55, modelId: '2074071626416742401', platformId: 'RUNNING_HUB',
    unitPrice: 1, unit: '元/条', videoStandards: [{ id: 303, resolution: '1080p' }] },
  { id: 27, modelId: 'AI MediaKit', platformId: 'AI_MEDIA_KIT', unitPrice: 0.375, unit: '元/分钟(1系数)',
    videoStandards: [{ id: 165, resolution: '1080p', height: 4, width: 0 }, { id: 166, resolution: '720p', height: 2, width: 0 }] },
]

describe('jubian_video upscale', () => {
  it('resolves an explicitly named SeedVR2 model and output standard before the paid write', async () => {
    const { client, calls } = stubClient((request) => {
      if (request.path.includes('getSelectList?taskType=20')) return UPSCALE_CATALOGUE
      if (request.method === 'GET') return { id: 42, scriptId: 2708, episodeId: 46744, episodeCount: 1 }
      if (request.path.includes('/sub/list')) return { total: 1, rows: [{ id: 990,
        aigcVideoTaskId: 42, duration: 8, firstResultId: 3, parentResultId: 4,
        resultList: [{ tosVideoUrl: 'https://example.test/source.mp4' }] }] }
      return 429001
    })
    await videoMethod(client, ledger, { method: 'upscale', task_id: 42, idempotency_key: 'seedvr2',
      model_id: '2074071626416742401', platform_id: 'RUNNING_HUB', resolution: '1080p' })
    expect(calls.filter(call => call.path.endsWith('/hdConversion'))).toMatchObject([{ body: {
      taskType: 20, modelId: '2074071626416742401', platformId: 'RUNNING_HUB', standardId: 55, videoStandardId: 303,
    } }])
  })

  it('posts the default MediaKit HD conversion body once under the same ledger key', async () => {
    const { client, calls } = stubClient((request) => {
      if (request.path.includes('getSelectList?taskType=20')) return UPSCALE_CATALOGUE
      if (request.method === 'GET') return { id: 42, scriptId: 2708, episodeId: 46744, episodeCount: 1 }
      if (request.path.includes('/sub/list')) return { total: 1, rows: [{ id: 990,
        aigcVideoTaskId: 42, duration: 13.5, firstResultId: 1007193, parentResultId: 1007193,
        resultList: [{ tosVideoUrl: 'https://example.test/source.mp4' }] }] }
      return 429001
    })
    try {
      const args = { method: 'upscale', task_id: 42, task_name: 'EP11-P1-HD', idempotency_key: 'hd-once' }
      expect(await videoMethod(client, ledger, args)).toMatchObject({ outcome: 'accepted', accepted_task_id: '429001' })
      expect(calls.at(-1)).toEqual({ method: 'POST',
        path: 'https://web.jubianai.net/prod-api/aigc/storyboard/hdConversion',
        body: { scriptId: 2708, episodeId: 46744, episodeCount: 1,
          firstResultId: 1007193, parentResultId: 1007193, duration: 13.5,
          taskName: 'EP11-P1-HD', taskType: 20, modelId: 'AI MediaKit',
          platformId: 'AI_MEDIA_KIT', standardId: 27, videoStandardId: 165,
          videoUrl: 'https://example.test/source.mp4' } })
      expect(await videoMethod(client, new JubianLedger({ root }), args)).toMatchObject({ replayed: true })
      expect(calls).toHaveLength(4)
    } finally { await rm(root, { recursive: true, force: true }) }
  })

  it('upscales the newest completed child current URL instead of its original or an older result', async () => {
    const { client, calls } = stubClient((request) => {
      if (request.path.includes('getSelectList?taskType=20')) return UPSCALE_CATALOGUE
      if (request.method === 'GET') return { id: 42, scriptId: 2708, episodeId: 46744 }
      if (request.path.includes('/sub/list')) {
        expect(request.path).toContain('?orderByColumn=createTime&orderBy=desc')
        return { total: 4, rows: [
          { id: 994, taskStatus: 'failed', duration: 3,
            resultList: [{ tosVideoUrl: 'https://example.test/failed.mp4' }] },
          { id: 993, taskStatus: 'running', duration: 4,
            resultList: [{ tosVideoUrl: 'https://example.test/pending.mp4' }] },
          { id: 992, taskStatus: 'succeeded', duration: 12, firstResultId: 123, parentResultId: 456,
            resultList: [{ tosVideoUrl: 'https://example.test/original.mp4',
              lastTosVideoUrl: 'https://example.test/latest-clean.mp4', lastTaskType: 10 }] },
          { id: 991, taskStatus: 'completed', duration: 8,
            resultList: [{ tosVideoUrl: 'https://example.test/old.mp4' }] },
        ] }
      }
      return 429002
    })
    expect(await videoMethod(client, ledger, {
      method: 'upscale', task_id: 42, idempotency_key: 'latest-current',
    })).toMatchObject({ outcome: 'accepted', accepted_task_id: '429002' })
    expect(calls.at(-1)?.body).toMatchObject({
      videoUrl: 'https://example.test/latest-clean.mp4', duration: 12,
      firstResultId: 123, parentResultId: 456,
    })
  })

  it('does not buy an upscale when every URL-bearing result is unfinished or failed', async () => {
    const { client, calls } = stubClient(request => request.method === 'GET'
      ? { id: 42, scriptId: 2708, episodeId: 46744 }
      : { rows: ['running', 'failed'].map((taskStatus, i) => ({
        id: 992 - i, taskStatus, duration: 8,
        resultList: [{ tosVideoUrl: 'https://example.test/unusable.mp4' }],
      })) })
    await expect(videoMethod(client, ledger, {
      method: 'upscale', task_id: 42, idempotency_key: 'no-finished-source',
    })).rejects.toMatchObject({ code: 'CONTRACT_CHANGED' })
    expect(calls.filter(call => call.path.includes('hdConversion'))).toEqual([])
  })

  it('does not resend an unknown upscale recorded before the route repair', async () => {
    const { client, calls } = stubClient(() => { throw new Error('must not send') })
    try {
      await ledger.begin({ idempotencyKey: 'old-route', method: 'video_upscale', requestSha256: 'sha256:old' })
      await ledger.settle('old-route', { httpStatus: null, applicationCode: null,
        responseSha256: null, outcome: 'unknown' })
      expect(await videoMethod(client, new JubianLedger({ root }), {
        method: 'upscale', task_id: 42, idempotency_key: 'old-route',
      })).toMatchObject({ replayed: true, outcome: 'unknown', accepted_task_id: null })
      expect(calls).toHaveLength(0)
    } finally { await rm(root, { recursive: true, force: true }) }
  })
})

describe('jubian_catalog reads', () => {
  it('shows client ranges per exact video ID and keeps planning guidance separate from validation', async () => {
    const known = ['doubao-seedance-2.0', 'doubao-seedance-2-0-260128', 'doubao-seedance-2-5-260628'].map(modelId => ({ modelId }))
    const planned25 = ['Seedance_2.5', 'dreamina-seedance-2.5'].map(modelId => ({ modelId }))
    const planned26 = ['Seedance_2.6', 'dreamina-seedance-2.6', 'doubao-seedance-2.6'].map(modelId => ({ modelId }))
    const unknown = ['Seedance_2.5_flash', 'dreamina-seedance-2.5-flash', 'doubao-seedance-2.5-flash', 'Seedance_2.5_test',
      'Seedance_2.6_flash', 'doubao-seedance-2.6-flash', 'Seedance_2.6_test', 'happywan-preview'].map(modelId => ({ modelId }))
    const { client, calls } = stubClient(() => [
      ...known, ...planned25, ...planned26, ...unknown, { modelId: 'unknown', duration_seconds: { source: 'client_validation', maximum: 60 } }, {},
    ])
    const planning = { minimum: null, maximum: null, source: 'planning_only' }
    const limited = { minimum: 4, maximum: 15, source: 'client_validation' }
    await expect(catalogMethod(client, { method: 'models', task_type: 1 })).resolves.toEqual({ models: [
      { ...known[0], duration_seconds: limited }, { ...known[1], duration_seconds: limited },
      { ...known[2], duration_seconds: { ...limited, maximum: 30 } },
      ...planned25.map(model => ({ ...model, duration_seconds: { ...planning, planning_maximum: 30 } })),
      ...planned26.map(model => ({ ...model, duration_seconds: { ...planning, planning_maximum: 45 } })),
      ...unknown, { modelId: 'unknown' }, {},
    ] })
    expect(calls.map(call => call.method)).toEqual(['GET'])
    expect(calls[0]?.path).toMatch(/\/model\/charge\/getSelectList\?taskType=1$/u)
    for (const { modelId } of [...planned25, ...planned26, ...unknown]) {
      expect(validateVideoDuration(modelId, 1)).toBe(1)
      expect(validateVideoDuration(modelId, 31)).toBe(31)
      expect(validateVideoDuration(modelId, 46)).toBe(46)
    }
  })

  it.each([2, 10, 20])('leaves duration fields on a non-video catalogue untouched (task_type=%i)', async (task_type) => {
    const models = [{ modelId: 'happywan' }, { modelId: 'Seedance_2.6', duration_seconds: 7 }]
    const { client } = stubClient(() => models)
    await expect(catalogMethod(client, { method: 'models', task_type })).resolves.toEqual({ models })
  })

  it.each([{ page_num: 0 }, { page_num: 1.5 }, { page_size: 0 }, { page_size: 1001 }])
  ('rejects invalid pagination before a provider read %j', async (pagination) => {
    const { client, calls } = stubClient(() => ({ rows: [] }))
    await expect(catalogMethod(client, { method: 'episodes', script_id: 2708, ...pagination })).rejects.toThrow('page_num')
    expect(calls).toEqual([])
  })

  it('uses the default episode page and rejects unrelated methods', async () => {
    const { client, calls } = stubClient(() => ({ rows: [] }))
    await catalogMethod(client, { method: 'episodes', script_id: 2708 })
    expect(calls[0]?.path).toContain('pageNum=1&pageSize=20')
    await expect(catalogMethod(client, { method: 'get' })).rejects.toThrow()
    expect(calls).toHaveLength(1)
  })
  it.each([
    { args: {}, page: 1, size: 20 },
    { args: { page_num: 2, page_size: 10 }, page: 2, size: 10 },
  ])('reports an empty episode page $page within the provider total', async ({ args, page, size }) => {
    const { client, calls } = stubClient(() => ({ total: 13, rows: [] }))
    const result = catalogMethod(client, { method: 'episodes', script_id: 2708, ...args })
    await expect(result).rejects.toHaveProperty('code', 'CONTRACT_CHANGED')
    await expect(result).rejects.toThrow(`第 ${page} 页为空（page_size=${size}，total=13）`)
    expect(calls).toHaveLength(1)
    expect(calls[0]?.method).toBe('GET')
    expect(calls[0]?.path).toBe(`https://web.jubianai.net/prod-api/aigc/episode/list?scriptId=2708&pageNum=${page}&pageSize=${size}`)
  })

  it.each([
    { page: 1, total: 0 },
    { page: 3, total: 10 },
    { page: 4, total: 13 },
  ])('keeps a valid empty episode page $page out of $total records', async ({ page, total }) => {
    const { client } = stubClient(() => ({ total, rows: [] }))
    await expect(catalogMethod(client, { method: 'episodes', script_id: 2708, page_num: page, page_size: 5 }))
      .resolves.toEqual({ episodes: { total, rows: [] } })
  })

  it('keeps episode IDs from a nonempty partial page', async () => {
    const { client } = stubClient(() => ({ total: 13, rows: [{ id: 215, episodeCount: 11, episodeName: '第11集' }] }))
    await expect(catalogMethod(client, { method: 'episodes', script_id: 2708, page_num: 2, page_size: 10 }))
      .resolves.toEqual({ episodes: { total: 13, rows: [{ episode_id: 215, episode_count: 11, name: '第11集' }] } })
  })

  it('addresses each catalogue endpoint exactly once', async () => {
    const cases: [MethodArgs, string, string, unknown][] = [
      [{ method: 'models', task_type: 2 }, 'GET', '/model/charge/getSelectList?taskType=2', []],
      [{ method: 'models', task_type: 20 }, 'GET', '/model/charge/getSelectList?taskType=20', []],
      [{ method: 'rate', standard_id: 42 }, 'GET', '/model/charge/42', { unitPrice: 0.5 }],
      [{ method: 'script', script_id: 2708 }, 'GET', '/aigc/script/2708', { id: 2708, name: 'x', productionType: 2 }],
      [{ method: 'episodes', script_id: 2708, page_num: 1, page_size: 20 }, 'GET',
        '/aigc/episode/list?scriptId=2708&pageNum=1&pageSize=20', { total: 0, rows: [] }],
    ]
    for (const [args, method, suffix, data] of cases) {
      const { client, calls } = stubClient(() => data)
      await catalogMethod(client, args)
      expect(calls.length).toBe(1)
      expect(calls[0]!.method).toBe(method)
      expect(calls[0]!.path.endsWith(suffix)).toBe(true)
    }
  })

  it('reads the provider scriptName through the public catalogue tool without extra requests', async () => {
    const { client, calls } = stubClient(() => ({ id: 2708, scriptName: '山海自有相逢处',
      privateToken: 'must-not-leak' }))
    const result = await catalogMethod(client, { method: 'script', script_id: 2708 })
    expect(result).toEqual({ script: { script_id: 2708, name: '山海自有相逢处', production_type: null, project_settings: {} } })
    expect(JSON.stringify(result)).not.toContain('must-not-leak')
    expect(calls).toHaveLength(1)
    expect(calls[0]!.method).toBe('GET')
  })

  it('refuses an unsupported model task type instead of guessing one', async () => {
    const { client, calls } = stubClient(() => [])
    await expect(catalogMethod(client, { method: 'models', task_type: 9 })).rejects.toThrow()
    expect(calls.length).toBe(0)
  })
})

describe('jubian_asset reads and the side-effecting GET', () => {
  it('reads an audio asset through the category-specific dispatch without mutating the provider', async () => {
    const { client, calls } = stubClient(() => ({ id: 77, scriptId: 2708, assetType: 4,
      assetName: 'voice', assetUrl: 'https://media.example/voice.wav', isLocal: 1 }))
    expect(await assetMethod(client, ledger, { method: 'audio_get', script_id: 2708, asset_id: 77 }))
      .toMatchObject({ asset: { asset_id: 77, asset_type: 4 } })
    expect(calls.map(call => call.method)).toEqual(['GET'])
  })

  it.each([undefined, 'voice'])('lists audio with the optional name filter %s', async (asset_name) => {
    const { client, calls } = stubClient(() => ({ rows: [], total: 0 }))
    expect(await assetMethod(client, ledger, { method: 'audio_list', script_id: 2708,
      ...(asset_name === undefined ? {} : { asset_name }) })).toMatchObject({ assets: [], complete: true })
    expect(calls[0]?.path.includes('assetName=voice')).toBe(asset_name !== undefined)
  })

  it('rejects an empty audio upload path before any transport call', async () => {
    const { client, calls } = stubClient(() => null)
    await expect(assetMethod(client, ledger, { method: 'upload_audio', audio_path: ' ' }))
      .rejects.toThrow('audio_path')
    expect(calls).toEqual([])
  })

  it('dispatches reference-image upload refusal before any account or object request', async () => {
    const { client, calls } = stubClient(() => null)
    const transport = vi.fn<typeof fetch>()
    await expect(assetMethod(client, ledger, { method: 'upload_reference', image_path: join(root, 'missing.png') },
      { reference: { fetch: transport } })).rejects.toMatchObject({ code: 'INVALID_ARGUMENT',
      detail: 'image_path points to a missing local file; verify the previous step created the image at that path; no upload was attempted' })
    expect(calls).toEqual([])
    expect(transport).not.toHaveBeenCalled()
  })

  it.each(['audio_delete_preview', 'register'])('uses the default complete-reference bounds for audio %s', async (method) => {
    await writeFile(join(root, 'project_config.json'), JSON.stringify({ jubian_script_id: 2708 }))
    const { client, calls } = stubClient(request => request.path.includes('/asset/77')
      ? { id: 77, scriptId: 2708, assetType: 4, assetName: 'voice', assetUrl: 'https://media.example/voice.wav', isLocal: 1 }
      : request.path.includes('selectNoPage') ? [] : { rows: [], total: 0 })
    if (method === 'register') {
      await expect(assetMethod(client, ledger, { method, script_id: 2708, asset_name: ' ', asset_type: 4,
        asset_url: 'https://media.example/voice.wav', idempotency_key: 'register-default-bounds' })).rejects.toThrow('asset_name')
    } else {
      expect(await assetMethod(client, ledger, { method, project_dir: root, script_id: 2708, asset_id: 77,
        delete_reason: 'User approved unused voice cleanup', authorization_basis: 'User approved removing audio asset 77' }))
        .toMatchObject({ status: 'inspection_required', references: { characters: [], storyboards: [], complete: true } })
    }
    expect(calls.some(call => call.method !== 'GET')).toBe(false)
  })
  it.each([{ id: 113077, scriptId: 2708, assetType: 1 }, { id: 113076, scriptId: 2709, assetType: 1 },
    { id: 113076, scriptId: 2708, assetType: null }, { id: 113076, scriptId: 2708, assetType: 4 }])
  ('refuses removal when live project, identity or category disagrees %j', async (asset) => {
    const { client, calls } = stubClient(() => asset)
    await expect(assetMethod(client, ledger, { method: 'remove', idempotency_key: 'remove-mismatch',
      asset_id: 113076, script_id: 2708 })).rejects.toThrow()
    expect(calls.map(call => call.method)).toEqual(['GET'])
    expect(await ledger.records()).toEqual([])
  })

  it('replays a recorded removal without reading or deleting the asset again', async () => {
    const { client, calls } = stubClient(() => ({ id: 113076, scriptId: 2708, assetType: 1 }))
    const args = { method: 'remove', idempotency_key: 'remove-once', asset_id: 113076, script_id: 2708 }
    await assetMethod(client, ledger, args)
    await expect(assetMethod(client, ledger, args)).resolves.toMatchObject({ replayed: true })
    expect(calls.map(call => call.method)).toEqual(['GET', 'DELETE'])
  })

  it('requires an explicit supported asset registration category', async () => {
    const { client, calls } = stubClient(() => null)
    await expect(assetMethod(client, ledger, { method: 'register', idempotency_key: 'bad-register',
      script_id: 2708, asset_name: 'lead', asset_url: 'https://media.example/lead.jpg', asset_type: 5 }))
      .rejects.toThrow('asset_type')
    await expect(assetMethod(client, ledger, { method: 'models' })).rejects.toThrow()
    expect(calls).toEqual([])
  })

  it.each([1, 2])('identifies %i new matching registered assets without selecting ambiguous rows', async (count) => {
    let registered = false
    const existing = { id: 10, scriptId: 2708, assetType: 1, assetName: 'existing', assetUrl: 'https://media.example/existing.jpg' }
    const created = Array.from({ length: count }, (_, index) => ({ id: 11 + index, scriptId: 2708,
      assetType: 1, assetName: 'lead', assetUrl: 'https://media.example/lead.jpg' }))
    const unrelated = { id: 20, scriptId: 2708, assetType: 2, assetName: 'room', assetUrl: 'https://media.example/room.jpg' }
    const { client, calls } = stubClient((request) => {
      if (request.method === 'POST') { registered = true; return null }
      const rows = registered ? [existing, ...created, unrelated] : [existing]
      if (request.path.includes('/aigc/asset/list?')) return { total: rows.length, rows }
      return rows.find(asset => request.path.endsWith(`/aigc/asset/${asset.id}`)) ?? null
    })
    const args = { method: 'register', idempotency_key: 'register-once', script_id: 2708,
      asset_name: 'lead', asset_url: 'https://media.example/lead.jpg', asset_type: 1 }
    const result = await assetMethod(client, ledger, args)
    expect(result).toMatchObject({ outcome: 'accepted', status: count === 1 ? 'verified' : 'ambiguous',
      created_asset_id: count === 1 ? 11 : null, verified_readback: count === 1,
      new_asset_ids: count === 1 ? [11] : [] })
    expect(result.matching_assets).toHaveLength(count)
    expect(calls.find(call => call.method === 'POST')?.body)
      .toEqual({ scriptId: 2708, assetName: 'lead', assetType: 1, isLocal: 1, url: 'https://media.example/lead.jpg' })
    await expect(assetMethod(client, ledger, args)).resolves.toMatchObject({ replayed: true,
      created_asset_id: count === 1 ? 11 : null, new_asset_ids: [], verified_readback: count === 1 })
    expect(calls.filter(call => call.method === 'POST')).toHaveLength(1)
  })
  it('reports whether an asset list page is the whole project', async () => {
    const { client } = stubClient(() => ({ total: 3, rows: [
      { id: 1, scriptId: 2708, assetName: 'EP05｜角色｜陆沉舟', assetType: 1 },
      { id: 2, scriptId: 2708, assetName: 'EP05｜场景｜酒店大堂', assetType: 2 }] }))
    const first = await assetMethod(client, ledger, { method: 'list', script_id: 2708, page_num: 1, page_size: 2 })
    expect(first.assets).toMatchObject({ total: 3, total_verified: true, complete: false, has_more: true,
      next_page: 2, page_num: 1, page_size: 2 })
    expect(String(first.guidance)).toContain('不能把本页没有的资产当作不存在')

    // A provider page without a reported total cannot establish completeness from one page.
    const { client: untotalled } = stubClient(() => ({ rows: [{ id: 1, assetName: 'x', assetType: 1 }] }))
    const unreported = await assetMethod(untotalled, ledger, { method: 'list', script_id: 2708 })
    expect(unreported.assets).toMatchObject({ total_verified: false, complete: false, has_more: null, next_page: 2 })
  })

  it('lists each asset with its preview and status and groups same-name versions', async () => {
    const { client } = stubClient(() => ({ total: 6, rows: [
      { id: 7, assetName: '陆沉舟', assetType: 1, assetUrl: 'https://media.example/7.png', hsAssetStatus: 'Active', isLocal: 0 },
      { id: 9, assetName: '陆沉舟', assetType: 1, assetUrl: null, failReason: 'remote text kept out' },
      { id: 8, assetName: '陆沉舟', assetType: 1, assetUrl: 'https://media.example/8.png', hsAssetId: 'hs-8', isLocal: 1 },
      { id: 10, assetName: '酒店大堂', assetType: 2 }, { id: 11, assetType: 3 }, { id: 12, assetType: 3 }] }))
    const listed = await assetMethod(client, ledger, { method: 'list', script_id: 2708 })
    expect(listed.assets).toMatchObject({ rows: [
      { asset_id: 7, preview_url: 'https://media.example/7.png', status: 'Active', failed: false, is_local: false },
      { asset_id: 9, preview_url: null, status: 'Failed', failed: true, is_local: false },
      { asset_id: 8, preview_url: 'https://media.example/8.png', status: 'Processing', failed: false, is_local: true },
      { asset_id: 10, preview_url: null, status: null, failed: false, is_local: false },
      { asset_id: 11, name: null }, { asset_id: 12, name: null },
    ], same_name: [{ name: '陆沉舟', asset_ids: [9, 8, 7] }] })
    expect(JSON.stringify(listed)).not.toContain('remote text kept out')
    expect(String(listed.guidance)).toContain('失败的版本不要选用')
  })

  it('addresses asset and material endpoints, including the POST-shaped read', async () => {
    const cases: [MethodArgs, string, unknown][] = [
      [{ method: 'get', asset_id: 83749 }, '/aigc/asset/83749', { id: 83749, name: 'x', assetType: 1 }],
      [{ method: 'list', script_id: 2708, page_num: 1, page_size: 200 },
        '/aigc/asset/list?scriptId=2708&pageNum=1&pageSize=200', { total: 0, rows: [] }],
      [{ method: 'materials', script_id: 2708 },
        '/aigc/material/list?scriptId=2708&isUsed=1&pageNum=1&pageSize=1000', { total: 0, rows: [] }],
      [{ method: 'generated_image', asset_id: 83749 },
        '/aigc/material/getGeneratedImageByAssetId?assetId=83749',
        [{ id: 1, assetUrl: 'https://x/y.png', hsAssetStatus: 'Active' }]],
    ]
    for (const [args, suffix, data] of cases) {
      const { client, calls } = stubClient(() => data)
      await assetMethod(client, ledger, args)
      expect(calls.length).toBe(1)
      expect(calls[0]!.path.endsWith(suffix)).toBe(true)
    }
  })

  it.each(['failed', 'running', 'succeeded', 'future-state'])('reads %s image task facts without charging or hiding them as URL errors', async (resultStatus) => {
    const { client, calls } = stubClient(() => [{ assetId: 83749, taskId: 545217, resultId: 1104411,
      resultStatus, resultMsg: '酷爱AI平台创建生图任务失败: 最多输入5张图',
      id: resultStatus === 'succeeded' ? 900 : null,
      assetUrl: resultStatus === 'succeeded' ? 'https://media.example/staging.png' : null }])
    const result = await assetMethod(client, ledger, { method: 'generated_image', asset_id: 83749 })
    expect(result).toMatchObject({ generation: { task_id: 545217, result_id: 1104411,
      status: resultStatus === 'running' ? 'pending' : resultStatus === 'future-state' ? 'unknown' : resultStatus } })
    expect(result.image).toEqual(resultStatus === 'succeeded' ? { url: 'https://media.example/staging.png', material_id: 900 } : null)
    expect(calls).toHaveLength(1)
    expect(calls[0]?.method).toBe('GET')
    expect(await ledger.records()).toEqual([])
  })

  it('reports the requested failed regeneration rather than the older active material', async () => {
    const { client, calls } = stubClient(() => [
      { assetId: 156575, id: 160260, assetUrl: 'https://old.example/image.png', isUsed: 1,
        taskId: 527855, resultStatus: 'succeeded' },
      { assetId: 156575, id: null, assetUrl: null, taskId: 619422, resultId: 1180188,
        resultStatus: 'failed', resultMsg: '用户额度不足, 剩余额度: ＄-7.811628' },
    ])
    const result = await assetMethod(client, ledger, { method: 'generated_image', asset_id: 156575, task_id: 619422 })
    expect(result).toMatchObject({ image: null, generation: { status: 'failed',
      task_id: 619422, error_code: 'insufficient_credits' } })
    expect(result.guidance).toContain('不要自动新建付费任务')
    expect(calls).toHaveLength(1)
    expect(await ledger.records()).toEqual([])
  })

  it.each(['tied-task', 'missing-task'])('shows %s images for review without selecting a latest attempt', async (kind) => {
    const { client, calls } = stubClient(() => [
      { assetId: 156575, id: 160260, assetUrl: 'https://old.example/image.png',
        taskId: 527855, resultStatus: 'succeeded' },
      { assetId: 156575, id: 160261, assetUrl: 'https://new.example/image.png',
        ...(kind === 'tied-task' ? { taskId: 527855 } : {}), resultStatus: 'succeeded' },
    ])
    const result = await assetMethod(client, ledger, { method: 'generated_image', asset_id: 156575 })
    expect(result).toMatchObject({ image: null, requires_review: true, rows_observed: 2,
      unverified_candidates: [{ material_id: 160260, url: 'https://old.example/image.png' },
        { material_id: 160261, url: 'https://new.example/image.png' }] })
    expect(result.guidance).toContain('不能自动绑定或确认出演')
    expect(calls).toHaveLength(1)
    expect(await ledger.records()).toEqual([])
  })

  it.each([
    { taskId: '', resultId: 42 }, { taskId: 0, resultId: 42 }, { taskId: false, resultId: 42 },
    { taskId: 17, resultId: 'invalid' }, { taskId: 17, resultId: 0 }, { taskId: 17, resultId: 2 ** 53 },
  ])('keeps a malformed image identity for manual review without reordering: %j', async (identity) => {
    const { client, calls } = stubClient(() => [{ assetId: 156575, id: 12, resultStatus: 'succeeded',
      assetUrl: 'https://media.example/image.png', resultMsg: 'private provider detail', ...identity }])
    const result = await assetMethod(client, ledger, { method: 'generated_image', asset_id: 156575,
      ...(identity.taskId === 17 ? { task_id: 17 } : {}) })
    expect(result).toMatchObject({ image: null, requires_review: true, rows_observed: 1,
      unverified_candidates: [{ material_id: 12, task_id: identity.taskId === 17 ? 17 : null }] })
    expect(result).not.toHaveProperty('generation')
    expect(JSON.stringify(result)).not.toContain('private provider detail')
    expect(calls).toHaveLength(1)
    expect(await ledger.records()).toEqual([])
  })

  it('keeps incomplete and unknown generated-image candidates unverified', async () => {
    const { client, calls } = stubClient(() => [
      { id: 11, taskId: null, resultStatus: 'provider-new-state', hsAssetStatus: 'Retired',
        assetUrl: 'https://media.example/older.png' },
      { assetId: 156575, id: 12, taskId: null, assetUrl: 'https://media.example/other.png' },
    ])
    const result = await assetMethod(client, ledger, { method: 'generated_image', asset_id: 156575 })
    expect(result).toMatchObject({ image: null, requires_review: true, unverified_candidates: [
      { asset_id: null, material_id: 11, result_status: 'unknown', asset_status: 'unverified' },
      { asset_id: 156575, material_id: 12, result_status: null, asset_status: null },
    ] })
    expect(calls).toHaveLength(1)
    expect(await ledger.records()).toEqual([])
  })

  it('rejects a generated-image row attributed to a different asset', async () => {
    const { client } = stubClient(() => [{ assetId: 156576, id: 999,
      resultStatus: 'succeeded', assetUrl: 'https://other.example/image.png' }])
    await expect(assetMethod(client, ledger, { method: 'generated_image', asset_id: 156575 }))
      .rejects.toMatchObject({ code: 'CONTRACT_CHANGED' })
  })

  it('shows a regenerated asset whose first row has no image without treating the older picture as new', async () => {
    const { client, calls } = stubClient(() => [
      { assetId: 212497, id: null, assetUrl: null, taskId: null, resultStatus: 'pending',
        hsAssetStatus: null, isUsed: false },
      { assetId: 212497, id: 9001, assetUrl: 'https://media.example/older.png',
        taskId: null, resultStatus: 'succeeded', hsAssetStatus: 'Active', isUsed: true },
    ])
    const result = await assetMethod(client, ledger, { method: 'generated_image', asset_id: 212497 })
    expect(result).toMatchObject({ image: null, requires_review: true, rows_observed: 2,
      unverified_candidates: [
        { material_id: null, url: null, task_id: null, result_status: 'pending', is_used: false },
        { material_id: 9001, url: 'https://media.example/older.png', task_id: null,
          result_status: 'succeeded', asset_status: 'active', is_used: true },
      ] })
    expect(result.guidance).toContain('不能把旧图当作本次新图')
    expect(calls).toHaveLength(1)
    expect(await ledger.records()).toEqual([])
  })

  it('reads the explicitly requested successful task even when another row has no image', async () => {
    const { client } = stubClient(() => [
      { assetId: 212497, id: null, assetUrl: null, taskId: 101, resultStatus: 'failed' },
      { assetId: 212497, id: 9002, assetUrl: 'https://media.example/current.png',
        taskId: 102, resultStatus: 'succeeded', hsAssetStatus: 'Active', isUsed: 0 },
    ])
    expect(await assetMethod(client, ledger, { method: 'generated_image', asset_id: 212497, task_id: 102 }))
      .toMatchObject({ image: { material_id: 9002, url: 'https://media.example/current.png' },
        generation: { task_id: 102, status: 'succeeded' } })
  })

  it('does not infer the newest task from different numeric IDs or provider row order', async () => {
    const rows = [
      { assetId: 212497, id: 9001, assetUrl: 'https://media.example/old.png', taskId: 900, resultStatus: 'succeeded' },
      { assetId: 212497, id: 9002, assetUrl: 'https://media.example/new.png', taskId: 100, resultStatus: 'succeeded' },
    ]
    for (const ordered of [rows, [...rows].reverse()]) {
      const { client } = stubClient(() => ordered)
      const review = await assetMethod(client, ledger, { method: 'generated_image', asset_id: 212497 })
      expect(review).toMatchObject({ image: null, requires_review: true, rows_observed: 2 })
      expect(review.guidance).toContain('任务 ID 大小不能确定新旧')
      expect(await assetMethod(client, ledger, { method: 'generated_image', asset_id: 212497, task_id: 100 }))
        .toMatchObject({ image: { material_id: 9002 }, generation: { task_id: 100, status: 'succeeded' } })
    }
  })

  it.each(['missing', 'duplicate'])('keeps an %s requested task unverified without selecting an image', async (caseName) => {
    const rows = [
      { assetId: 212497, id: 9001, assetUrl: 'https://media.example/a.png', taskId: 100, resultStatus: 'succeeded' },
      { assetId: 212497, id: 9002, assetUrl: 'https://media.example/b.png', taskId: caseName === 'duplicate' ? 100 : 200,
        resultStatus: 'succeeded' },
    ]
    const { client } = stubClient(() => rows)
    expect(await assetMethod(client, ledger, { method: 'generated_image', asset_id: 212497,
      task_id: caseName === 'missing' ? 300 : 100 }))
      .toMatchObject({ image: null, requires_review: true, rows_observed: 2 })
  })

  it('does not associate a single legacy image with an unverified requested task', async () => {
    const { client } = stubClient(() => [{ assetId: 212497, id: 9001, assetUrl: 'https://media.example/a.png' }])
    expect(await assetMethod(client, ledger, { method: 'generated_image', asset_id: 212497, task_id: 100 }))
      .toMatchObject({ image: null, requires_review: true, rows_observed: 1 })
  })

  it('does not coerce boolean provider task IDs into the requested integer', async () => {
    const { client } = stubClient(() => [{ assetId: 212497, id: 9001,
      assetUrl: 'https://media.example/a.png', taskId: true }])
    expect(await assetMethod(client, ledger, { method: 'generated_image', asset_id: 212497, task_id: 1 }))
      .toMatchObject({ image: null, requires_review: true, unverified_candidates: [{ task_id: null }] })
  })

  it('rejects an invalid requested task before making a read', async () => {
    const { client, calls } = stubClient(() => [])
    await expect(assetMethod(client, ledger, { method: 'generated_image', asset_id: 212497, task_id: 0 })).rejects.toThrow()
    expect(calls).toHaveLength(0)
  })

  it('records casting confirmation under the ledger even though the verb is GET', async () => {
    const { client, calls } = stubClient(() => null)
    const result = await assetMethod(client, ledger, { method: 'confirm_casting', idempotency_key: 'k-9',
      material_id: 900 })
    expect(calls[0]!.method).toBe('GET')
    expect(calls[0]!.path.endsWith('/aigc/material/confirm/900')).toBe(true)
    expect(result.outcome).toBe('accepted')
    expect((await ledger.find('k-9'))?.method).toBe('confirm_casting')
  })

  it('removes a parent asset with the query parameters the workbench sends', async () => {
    // Captured from the workbench: a DELETE with no body, and `scriptId` plus
    // `isParent=1` in the query. The archived contract names neither parameter,
    // so a request built from the contract alone would be refused.
    const { client, calls } = stubClient(() => ({ id: 113076, scriptId: 2708, assetType: 1 }))
    const result = await assetMethod(client, ledger, { method: 'remove', idempotency_key: 'k-rm',
      asset_id: 113076, script_id: 2708 })
    expect(calls.length).toBe(2)
    expect(calls[0]!.method).toBe('GET')
    expect(calls[1]!.method).toBe('DELETE')
    expect(calls[1]!.path.endsWith('/aigc/asset/removeAsset/113076?scriptId=2708&isParent=1')).toBe(true)
    expect(calls[1]!.body).toBeUndefined()
    expect(result.outcome).toBe('accepted')
    expect((await ledger.find('k-rm'))?.method).toBe('asset_remove')
    expect(String(result.next)).toContain('不可恢复')
  })

  it('refuses a removal with no idempotency key, and sends nothing', async () => {
    const { client, calls } = stubClient(() => null)
    await expect(assetMethod(client, ledger, { method: 'remove', asset_id: 1, script_id: 2708 })).rejects.toThrow()
    expect(calls.length).toBe(0)
  })
})

describe('jubian_video', () => {
  it('reads a single legacy generated image without inventing a task ID', async () => {
    const { client } = stubClient(() => [
      { id: 1, assetId: 2708, taskId: 0, assetUrl: 'https://fixture.invalid/legacy.png' },
    ])
    expect(await assetMethod(client, ledger, { method: 'generated_image', asset_id: 2708 }))
      .toMatchObject({ image: { material_id: 1, url: 'https://fixture.invalid/legacy.png' } })
  })
  it('shows multiple unversioned images without identifying either as the latest task', async () => {
    const { client } = stubClient(() => [
      { id: 1, assetId: 2708, taskId: 0, assetUrl: 'https://fixture.invalid/legacy.png' },
      { id: 2, assetId: 2708, taskId: 'invalid', assetUrl: 'https://fixture.invalid/other.png' },
    ])
    expect(await assetMethod(client, ledger, { method: 'generated_image', asset_id: 2708 }))
      .toMatchObject({ image: null, rows_observed: 2,
        unverified_candidates: [{ material_id: 1 }, { material_id: 2 }] })
  })
  it('marks a batch item as not submitted when authorization refuses it before the ledger intent', async () => {
    const { client, calls } = imageProvider()
    await writeFile(join(root, 'authorization.json'), JSON.stringify({ version: 1, projects: {
      '2708': { limit: '0', unit: 'CNY', estimates: { image_generate: '1' } },
    } }))
    const result = await videoMethod(client, ledger, { method: 'image_generate_batch', script_id: 2708,
      items: [{ idempotency_key: 'unsent-item', asset_name: 'lead', asset_type: 1, prompt: 'ready' }] }, imageDeps())
    expect(result.results).toMatchObject([{ idempotency_key: 'unsent-item', outcome: 'not_sent',
      generation_status: 'not_submitted' }])
    expect(calls.filter(call => call.method === 'POST' || call.method === 'PUT')).toEqual([])
  })
  it('rejects a missing batch project before catalogue access or ledger writes', async () => {
    const { client, calls } = imageProvider()
    await expect(videoMethod(client, ledger, { method: 'image_generate_batch',
      items: [{ idempotency_key: 'missing-project', asset_name: 'lead', asset_type: 1, prompt: 'ready' }] }))
      .rejects.toThrow('positive script_id')
    expect(calls).toEqual([])
    expect(await ledger.records()).toEqual([])
  })
  it('refuses an unreadable batch ledger before any paid request and retains the storage error', async () => {
    const { client, calls } = imageProvider()
    const find = vi.spyOn(ledger, 'find').mockRejectedValue('storage service disconnected')
    onTestFinished(() => { find.mockRestore() })
    await expect(videoMethod(client, ledger, { method: 'image_generate_batch', script_id: 2708,
      items: [{ idempotency_key: 'serialized-storage-error', asset_name: 'lead', asset_type: 1, prompt: 'ready' }] }, imageDeps()))
      .rejects.toBe('storage service disconnected')
    expect(calls.filter(call => call.method === 'POST')).toEqual([])
    expect(await ledger.records()).toEqual([])
  })

  it('updates an existing image parent in a default-bound batch and uses the saved estimate when catalogue prices are unavailable', async () => {
    const { unitPrice: _price, ...row } = IMAGE_CATALOGUE[0]!
    const { client, calls } = imageProvider([row])
    expect(await videoMethod(client, ledger, { method: 'image_generate_batch', script_id: 2708,
      items: [{ idempotency_key: 'update-parent', parent_asset_id: 77, asset_name: 'lead', asset_type: 1, prompt: 'ready' }] }))
      .toMatchObject({ returned: 1, errors: 0, results: [{ asset_status: 'unverified',
        requested_parent_asset_id: 77, material_id: null }] })
    expect(calls.filter(call => call.method === 'PUT')).toHaveLength(1)
    expect(calls.some(call => call.path.includes('getGeneratedImageByAssetId'))).toBe(false)
    expect((await ledger.find('update-parent'))?.quoted_amount).toBe('1.00')
    const task = stubClient(() => ({ rows: [], total: 0 }))
    await videoMethod(task.client, ledger, { method: 'tasks', script_id: 2708 })
    expect(task.calls[0]?.path).toContain('pageNum=1')
  })

  it('finds the exact original video result on a later upscale task page', async () => {
    const task = { id: 43, scriptId: 2708, episodeId: 201, taskType: 20, taskStatus: 'succeeded', parentResultId: 71 }
    const { client, calls } = stubClient(({ path }) => ({ total: 2, rows: new URL(path).searchParams.get('pageNum') === '1'
      ? [{ ...task, id: 42, parentResultId: 70 }]
      : [task] }))
    const result = await videoMethod(client, ledger, { method: 'tasks', script_id: 2708, task_type: 20,
      parent_result_id: 71, page_size: 1 })
    expect(result).toMatchObject({ tasks: { scope: { script_id: 2708, task_type: 20, parent_result_id: 71 },
      pages_read: 2, total: 1, returned: 1, complete: true, total_verified: true, project_complete: false,
      rows: [{ task_id: 43, episode_id: 201, parent_result_id: 71 }] } })
    expect(calls).toEqual([1, 2].map(page => ({ method: 'GET',
      path: `https://web.jubianai.net/prod-api/admin/aigc/video/task/list?scriptId=2708&taskType=20&pageNum=${page}&pageSize=1` })))
    expect(await ledger.records()).toEqual([])
  })

  it.each([
    { problem: 'a repeated task', total: 2, id: 42, parent: 71, script: 2708 },
    { problem: 'a changed total', total: 3, id: 43, parent: 71, script: 2708 },
    { problem: 'missing parent identity', total: 2, id: 43, parent: null, script: 2708 },
    { problem: 'another project', total: 2, id: 43, parent: 71, script: 2709 },
  ])('keeps the exact parent search incomplete with $problem', async ({ total, id, parent, script }) => {
    const row = { id: 42, scriptId: 2708, episodeId: 201, taskType: 20, parentResultId: 70 }
    const { client, calls } = stubClient(({ path }) => new URL(path).searchParams.get('pageNum') === '1'
      ? { total: 2, rows: [row] }
      : { total, rows: [{ ...row, id, scriptId: script, parentResultId: parent }] })
    const result = await videoMethod(client, ledger, { method: 'tasks', script_id: 2708, task_type: 20,
      parent_result_id: 71, page_size: 1 })
    expect(result).toMatchObject({ tasks: { pages_read: 2, rows: [], total: 0, complete: false,
      total_verified: false, project_complete: false } })
    expect(calls.map(call => call.method)).toEqual(['GET', 'GET'])
  })

  it('requires the first page and a processing type for an exact parent lookup', async () => {
    const { client, calls } = stubClient(() => ({ total: 0, rows: [] }))
    const args = { method: 'tasks', script_id: 2708, parent_result_id: 71 }
    await expect(videoMethod(client, ledger, { ...args, task_type: 1 })).rejects.toThrow('task_type 10 or 20')
    await expect(videoMethod(client, ledger, { ...args, task_type: 20, page_num: 2 })).rejects.toThrow('page 1')
    expect(calls).toEqual([])
  })

  it.each([
    { reason: 'an unreported total', reported: undefined, secondPage: false },
    { reason: 'an early empty page', reported: 3, secondPage: true },
    { reason: 'the configured result cap', reported: 3, secondPage: true, nextMatch: true },
  ])('retains proven matches and stops an exact parent scan at $reason', async ({ reported, secondPage, nextMatch }) => {
    const first = { id: 42, scriptId: 2708, episodeId: 201, taskType: 20, parentResultId: 71 }
    const { client, calls } = stubClient(({ path }) => {
      const page = new URL(path).searchParams.get('pageNum')
      return { total: reported, rows: page === '1' ? [first] : nextMatch ? [{ ...first, id: 43 }] : [] }
    })
    const result = await videoMethod(client, ledger, { method: 'tasks', script_id: 2708, task_type: 20,
      parent_result_id: 71, page_size: 1 }, { videoSources: { pageLimit: 5, resultLimit: 1,
      pageSize: 1, taskLimit: 1, maxResultChars: 2048 } })
    expect(result).toMatchObject({ tasks: { rows: [{ task_id: 42, parent_result_id: 71 }], returned: 1, total: 1,
      total_verified: false, complete: false, project_complete: false, pages_read: secondPage ? 2 : 1 } })
    expect(calls.map(call => call.method)).toEqual(secondPage ? ['GET', 'GET'] : ['GET'])
    expect(await ledger.records()).toEqual([])
  })

  it('rejects a missing episode identity and unknown retry statuses before a remote write', async () => {
    const { client, calls } = stubClient(request => request.path.includes('sub/list')
      ? { rows: [{ id: 99, duration: 8, resultList: [{ tosVideoUrl: 'https://media.example/source.mp4' }] }] }
      : { id: 42, scriptId: 2708 })
    await expect(videoMethod(client, ledger, { method: 'upscale', task_id: 42, idempotency_key: 'missing-episode' }))
      .rejects.toThrow()
    await expect(videoMethod(client, ledger, { method: 'retry', task_id: 42, idempotency_key: 'unknown-status' })).rejects.toThrow()
    expect(calls.filter(call => call.path.includes('hdConversion') || call.path.includes('/retry/'))).toEqual([])
  })

  it('retries a parent-terminal failure whose legacy child omits status and has no file or charge', async () => {
    const { client, calls } = stubClient(request => request.path.includes('sub/list')
      ? { rows: [{ id: 99 }] } : { id: 42, taskStatus: 'failed', realCost: '0' })
    expect(await videoMethod(client, ledger, { method: 'retry', task_id: 42, idempotency_key: 'legacy-failure' }))
      .toMatchObject({ outcome: 'accepted' })
    expect(calls.at(-1)?.path).toContain('/retry/42')
  })
  it.each([new Error('ledger storage unavailable'), 'ledger storage unavailable'])
  ('reports a batch item as uncertain when its ledger rejects with %s', async (failure) => {
    const { client, calls } = imageProvider()
    const find = vi.spyOn(ledger, 'find').mockResolvedValueOnce(undefined)
      .mockRejectedValue(failure)
    onTestFinished(() => { find.mockRestore() })
    const result = await videoMethod(client, ledger, { method: 'image_generate_batch', script_id: 2708,
      items: [{ idempotency_key: 'unreadable-key', asset_name: 'lead', asset_type: 1, prompt: 'ready' }] }, imageDeps())
    expect(result.results).toMatchObject([{ status: 'error', outcome: 'unknown',
      ledger_error: 'ledger storage unavailable', record_id: null }])
    expect(calls.filter(call => call.method === 'POST')).toEqual([])
  })

  it('returns the original unsettled reservation when image-batch submission and settlement both lose their connection', async () => {
    const { client, calls } = stubImageClient(request => request.path.includes('getSelectList') ? IMAGE_CATALOGUE
      : new Response(JSON.stringify({ code: 400, msg: 'provider refused' }), { status: 400 }))
    const settle = vi.spyOn(ledger, 'settle').mockRejectedValue(new Error('settlement storage unavailable'))
    onTestFinished(() => { settle.mockRestore() })
    const result = await videoMethod(client, ledger, { method: 'image_generate_batch', script_id: 2708,
      items: [{ idempotency_key: 'unsettled-item', asset_name: 'lead', asset_type: 1, prompt: 'ready' }] }, imageDeps())
    expect(result.results).toMatchObject([{ status: 'error', outcome: 'unknown', record_script_id: 2708 }])
    expect(calls.filter(call => call.method === 'POST')).toHaveLength(1)
    expect((await ledger.find('unsettled-item'))?.outcome).toBeNull()
  })

  it('reports an accepted batch item with no asset ID without attempting an invented asset read', async () => {
    const { client, calls } = stubImageClient(request => request.path.includes('getSelectList') ? IMAGE_CATALOGUE : null)
    const result = await videoMethod(client, ledger, { method: 'image_generate_batch', script_id: 2708,
      items: [{ idempotency_key: 'no-asset-id', asset_name: 'lead', asset_type: 1, prompt: 'ready' }] }, imageDeps())
    expect(result.results).toMatchObject([{ status: 'returned', outcome: 'accepted', parent_asset_id: null, asset_status: 'unverified' }])
    expect(result.results).toMatchObject([{ generation_status: 'submitted_pending', idempotency_key: 'no-asset-id' }])
    expect((result.results as Array<{ readback_error: string; next: string }>)[0]?.readback_error)
      .toContain('不能按 asset_name 将同名历史资产当作本次结果')
    expect((result.results as Array<{ readback_error: string; next: string }>)[0]?.next)
      .toContain('同名历史资产不是本次结果')
    expect(calls.map(call => call.method)).toEqual(['GET', 'GET', 'POST'])
  })
  it('keeps a no-ID PUT tied to its requested parent without claiming an old active image', async () => {
    const { client, calls } = stubImageClient(request => request.path.includes('getSelectList') ? IMAGE_CATALOGUE
      : request.method === 'PUT' ? null
        : request.path.includes('getGeneratedImageByAssetId')
          ? [{ assetId: 156575, id: 160260, resultStatus: 'succeeded', assetUrl: 'https://old.example/image.png' }]
          : { id: 156575, hsAssetStatus: 'Active' })
    const args = { method: 'image_generate', script_id: 2708, asset_name: '王总监', asset_type: 1,
      prompt: '新的竖屏候选', references: [], parent_asset_id: 156575, idempotency_key: 'existing-parent-no-id' }
    const result = await videoMethod(client, ledger, args, imageDeps())
    expect(result).toMatchObject({ outcome: 'accepted', parent_asset_id: null,
      requested_parent_asset_id: 156575, asset_status: 'unverified', material_id: null, image_url: null })
    expect(result.next).toContain('现有资产 156575')
    expect(result.next).toContain('旧的 Active 材质不证明')
    expect(calls.map(call => call.method)).toEqual(['GET', 'GET', 'PUT'])
    const replay = await videoMethod(client, ledger, args, imageDeps())
    expect(replay).toMatchObject({ replayed: true, requested_parent_asset_id: 156575, asset_status: 'replayed' })
    expect(replay.next).toContain('现有资产 156575')
    expect(calls.filter(call => call.method === 'PUT')).toHaveLength(1)
  })
  it('polls with the deployment defaults and releases the timer after the generated image appears', async () => {
    vi.useFakeTimers()
    onTestFinished(() => { vi.useRealTimers() })
    const entered = Promise.withResolvers<undefined>()
    let reads = 0
    const { client, calls } = stubImageClient((request) => {
      if (request.path.includes('getSelectList')) return IMAGE_CATALOGUE
      if (request.path.includes('getGeneratedImageByAssetId')) return GENERATED_IMAGE
      if (request.method === 'GET' && request.path.includes('/aigc/asset/')) {
        entered.resolve(undefined)
        return { id: 83749, hsAssetStatus: reads++ === 0 ? 'Submitted' : 'Active' }
      }
      return 83749
    })
    const operation = videoMethod(client, ledger, { method: 'image_generate', script_id: 2708,
      asset_name: 'lead', asset_type: 1, prompt: 'ready', idempotency_key: 'defaults' })
    try {
      await entered.promise
      await vi.advanceTimersByTimeAsync(3000)
      expect(await operation).toMatchObject({ asset_status: 'active', waited_ms: 3000 })
      expect(calls.filter(call => call.method === 'POST')).toHaveLength(1)
      expect(vi.getTimerCount()).toBe(0)
    } finally { await vi.runAllTimersAsync(); await Promise.allSettled([operation]); vi.useRealTimers() }
  })

  it.each(['最多输入5张图', '图片编辑请求失败', 'Your request was rejected by the safety system.']
    .flatMap(message => [true, false].map(withTaskId => ({ message, withTaskId }))))
  ('reports an accepted image task failure %j without polling until timeout', async ({ message, withTaskId }) => {
    const { client, calls } = stubImageClient((request) => {
      if (request.path.includes('getSelectList')) return IMAGE_CATALOGUE
      if (request.method === 'POST') return 83749
      if (request.path.includes('getGeneratedImageByAssetId')) return [{ assetId: 83749, id: null, assetUrl: null,
        ...(withTaskId ? { taskId: 545217 } : {}), resultId: 1104411, resultStatus: 'failed', resultMsg: message }]
      return { id: 83749, hsAssetStatus: null }
    })
    const sleep = vi.fn(async (_ms: number) => undefined)
    const result = await videoMethod(client, ledger, { method: 'image_generate', script_id: 2708,
      asset_name: 'staging', asset_type: 2, prompt: 'p', idempotency_key: 'confirmed-image-failure' },
    { ...imageDeps(), image: { ...imageDeps().image, sleep } })
    expect(result).toMatchObject({ outcome: 'accepted', asset_status: 'failed', observed_asset_status: 'failed', waited_ms: 0 })
    expect(JSON.stringify(result)).toContain(withTaskId ? '545217' : '未提供')
    expect(sleep).not.toHaveBeenCalled()
    expect(calls.filter(call => call.method === 'POST')).toHaveLength(1)
    expect(await ledger.records()).toHaveLength(1)
  })

  it.each(['Active', null])('does not accept an unconfirmed image task with a URL when parent status is %s', async (parentStatus) => {
    for (const resultStatus of ['pending', 'future-state', 'failed']) {
      const { client, calls } = stubImageClient((request) => {
        if (request.path.includes('getSelectList')) return IMAGE_CATALOGUE
        if (request.method === 'POST') return 83749
        if (request.path.includes('getGeneratedImageByAssetId')) return [{ assetId: 83749, id: 900,
          assetUrl: 'https://media.example/placeholder.png', hsAssetStatus: 'Active', isUsed: 0,
          taskId: 545217, resultStatus }]
        return { id: 83749, hsAssetStatus: parentStatus }
      })
      const key = `image-state-${parentStatus}-${resultStatus}`
      const result = await videoMethod(client, ledger, { method: 'image_generate', script_id: 2708,
        asset_name: 'staging', asset_type: 2, prompt: 'p', idempotency_key: key }, imageDeps({ timeoutMs: 0 }))
      expect(result).toMatchObject({ outcome: 'accepted', asset_status: resultStatus === 'failed' ? 'failed' : 'timeout',
        material_id: null, image_url: null })
      if (resultStatus === 'failed') expect(JSON.stringify(result)).toContain('545217')
      expect(calls.filter(call => call.method === 'POST')).toHaveLength(1)
      expect(await ledger.find(key)).toMatchObject({ outcome: 'accepted' })
    }
  })

  it.each(['Active', null])('accepts an explicitly successful image task with parent status %s', async (parentStatus) => {
    const { client, calls } = stubImageClient((request) => {
      if (request.path.includes('getSelectList')) return IMAGE_CATALOGUE
      if (request.method === 'POST') return 83749
      if (request.path.includes('getGeneratedImageByAssetId')) return [{ assetId: 83749, id: 900,
        assetUrl: 'https://media.example/final.png', hsAssetStatus: 'Active', isUsed: 0,
        taskId: 545217, resultStatus: 'succeeded' }]
      return { id: 83749, hsAssetStatus: parentStatus }
    })
    const result = await videoMethod(client, ledger, { method: 'image_generate', script_id: 2708,
      asset_name: 'staging', asset_type: 2, prompt: 'p', idempotency_key: `image-ok-${parentStatus}` }, imageDeps({ timeoutMs: 0 }))
    expect(result).toMatchObject({ outcome: 'accepted', asset_status: parentStatus === null ? 'generated' : 'active',
      material_id: 900, image_url: 'https://media.example/final.png' })
    expect(calls.filter(call => call.method === 'POST')).toHaveLength(1)
  })

  it('polls the original image task until its explicit status succeeds', async () => {
    let reads = 0
    const { client, calls } = stubImageClient((request) => {
      if (request.path.includes('getSelectList')) return IMAGE_CATALOGUE
      if (request.method === 'POST') return 83749
      if (request.path.includes('getGeneratedImageByAssetId')) return [{ assetId: 83749, id: 900,
        assetUrl: 'https://media.example/final.png', taskId: 545217,
        resultStatus: ++reads === 1 ? 'pending' : 'succeeded' }]
      return { id: 83749, hsAssetStatus: 'Active' }
    })
    const key = 'image-status-transition'
    const result = await videoMethod(client, ledger, { method: 'image_generate', script_id: 2708,
      asset_name: 'staging', asset_type: 2, prompt: 'p', idempotency_key: key }, imageDeps({ timeoutMs: 500 }))
    expect(result).toMatchObject({ outcome: 'accepted', asset_status: 'active', material_id: 900,
      image_url: 'https://media.example/final.png' })
    expect(reads).toBe(2)
    expect(calls.filter(call => call.method === 'POST')).toHaveLength(1)
    expect(await ledger.find(key)).toMatchObject({ outcome: 'accepted' })
  })

  it('refuses oversized KU_AI references for the entire image batch before any paid write', async () => {
    const { client, calls } = stubImageClient(() => MULTI_IMAGE_CATALOGUE)
    await expect(videoMethod(client, ledger, { method: 'image_generate_batch', script_id: 2708,
      items: [batchItem('valid-staging', 'valid'), { ...batchItem('oversized-staging', 'oversized'),
        references: Array.from({ length: 6 }, (_, i) => `https://media.example/${i}.png`) }] },
    { ...imageDeps(), image: { ...imageDeps().image, selection: { platformId: 'KU_AI' } } })).rejects.toThrow('at most 5')
    expect(calls.filter(call => call.method === 'POST')).toHaveLength(0)
    expect(await ledger.records()).toEqual([])
  })

  it.each(['missing-material-id', 'rate-limited'])('preserves an accepted image write after %s readback', async (mode) => {
    const { client, calls } = stubImageClient((request) => {
      if (request.path.includes('getSelectList')) return IMAGE_CATALOGUE
      if (request.method === 'POST') return 83749
      if (request.path.includes('getGeneratedImageByAssetId')) {
        if (mode === 'rate-limited') return new Response(JSON.stringify({ code: 429, data: null }))
        return [{ assetId: 83749, assetUrl: 'https://media.example/unidentified.png', hsAssetStatus: 'Active', isUsed: 0 }]
      }
      return { id: 83749, hsAssetStatus: null }
    })
    const result = await videoMethod(client, ledger, { method: 'image_generate', script_id: 2708,
      asset_name: 'staging', asset_type: 2, prompt: 'p', idempotency_key: 'readback-identity' },
    imageDeps({ timeoutMs: 50, pollMs: 100 }))
    expect(result).toMatchObject({ outcome: 'accepted', material_id: null,
      asset_status: mode === 'rate-limited' ? 'unverified' : 'timeout' })
    expect(calls.filter(call => call.method === 'POST')).toHaveLength(1)
    expect(await ledger.records()).toHaveLength(1)
  })

  it.each(['Failed', 'not-ready', 'disconnected', 'no-status'])
  ('reports an accepted asset whose generated-image readback is %s', async (state) => {
    const { client, calls } = stubImageClient((request) => {
      if (request.path.includes('getSelectList')) return IMAGE_CATALOGUE
      if (request.path.includes('getGeneratedImageByAssetId')) {
        if (state === 'disconnected') throw new Error('image read disconnected')
        return []
      }
      if (request.method === 'GET' && request.path.includes('/aigc/asset/')) {
        return { id: 83749, ...(state === 'no-status' ? {} : { hsAssetStatus: state === 'Failed' ? state : 'Active' }) }
      }
      return 83749
    })
    const result = await videoMethod(client, ledger, { method: 'image_generate', script_id: 2708,
      asset_name: 'lead', asset_type: 1, prompt: 'ready', idempotency_key: `readback-${state}` },
    imageDeps({ timeoutMs: 100, pollMs: 100 }))
    expect(result).toMatchObject({ parent_asset_id: 83749, outcome: 'accepted',
      asset_status: state === 'Failed' ? 'failed' : state === 'disconnected' ? 'unverified' : 'timeout',
      generation_status: state === 'Failed' ? 'failed' : 'submitted_pending' })
    expect(result.readback_error).toBeTypeOf('string')
    expect(calls.filter(call => call.method === 'POST')).toHaveLength(1)
  })

  it.each(['wrong-parent', 'multiple-materials'])
  ('keeps an accepted image unverified when Active readback has %s', async (kind) => {
    const { client, calls } = stubImageClient((request) => {
      if (request.path.includes('getSelectList')) return IMAGE_CATALOGUE
      if (request.path.includes('getGeneratedImageByAssetId')) return kind === 'wrong-parent'
        ? [{ ...GENERATED_IMAGE[0], assetId: 83750 }]
        : [GENERATED_IMAGE[0], { ...GENERATED_IMAGE[0], id: 901 }]
      if (request.method === 'GET' && request.path.includes('/aigc/asset/')) {
        return { id: 83749, hsAssetStatus: 'Active' }
      }
      return 83749
    })
    const result = await videoMethod(client, ledger, { method: 'image_generate', script_id: 2708,
      asset_name: 'lead', asset_type: 1, prompt: 'ready', idempotency_key: `active-${kind}` },
    imageDeps({ timeoutMs: 100, pollMs: 100 }))
    expect(result).toMatchObject({ outcome: 'accepted', parent_asset_id: 83749,
      asset_status: 'timeout', material_id: null, image_url: null })
    expect(calls.filter(call => call.method === 'POST')).toHaveLength(1)
    expect(await ledger.records()).toHaveLength(1)
  })

  it('contains an injected readback scheduler failure after recording the accepted paid write', async () => {
    const { client } = imageProvider(IMAGE_CATALOGUE, ['Submitted'])
    const result = await videoMethod(client, ledger, { method: 'image_generate', script_id: 2708,
      asset_name: 'lead', asset_type: 1, prompt: 'ready', idempotency_key: 'scheduler-error' },
    { image: { now: () => 0, sleep: async () => { throw 'scheduler unavailable' } } })
    expect(result).toMatchObject({ asset_status: 'unverified', parent_asset_id: 83749 })
    expect(result.readback_error).toContain('scheduler unavailable')
    expect((await ledger.find('scheduler-error'))?.outcome).toBe('accepted')
  })

  it.each([{ rows: [] }, { rows: [{ id: 99 }] }, { rows: [{ id: 99, duration: 8 }] },
    { rows: [{ id: 99, resultList: [{ tosVideoUrl: 'https://media.example/source.mp4' }] }] }])
  ('refuses paid media processing with no complete source media %j', async ({ rows }) => {
    const { client, calls } = stubClient(request => request.path.includes('sub/list') ? { rows }
      : { id: 42, scriptId: 2708, episodeId: 1 })
    await expect(videoMethod(client, ledger, { method: 'upscale', task_id: 42, idempotency_key: 'missing-source' }))
      .rejects.toMatchObject({ message: new JubianError('CONTRACT_CHANGED').message })
    expect(calls.map(call => call.method)).toEqual(['GET', 'POST'])
    expect(calls.filter(call => call.path.includes('hdConversion'))).toEqual([])
    expect(await ledger.records()).toEqual([])
  })

  it.each([null, 'not-an-id', 'unknown-envelope'])('preserves uncertainty when the accepted image response is %s', async (state) => {
    const { client, calls } = stubImageClient(request => request.path.includes('getSelectList') ? IMAGE_CATALOGUE
      : state === 'unknown-envelope' ? new Response(JSON.stringify([83749])) : state)
    const result = await videoMethod(client, ledger, { method: 'image_generate', script_id: 2708,
      asset_name: 'lead', asset_type: 1, prompt: 'ready', idempotency_key: 'uncertain-response' }, imageDeps())
    expect(result).toMatchObject({ asset_status: 'unverified',
      outcome: state === 'unknown-envelope' ? 'unknown' : 'accepted' })
    expect(calls.filter(call => call.method === 'POST')).toHaveLength(1)
    expect(result).toMatchObject({ parent_asset_id: null,
      generation_status: state === 'unknown-envelope' ? 'reconciliation_required' : 'submitted_pending' })
    expect(result.next).toContain('同名历史资产不是本次结果')
    expect(result.readback_error).toContain(state === 'unknown-envelope'
      ? '不能用同名历史资产认领' : '不能按 asset_name 将同名历史资产当作本次结果')
    const replayed = await videoMethod(client, ledger, { method: 'image_generate', script_id: 2708,
      asset_name: 'lead', asset_type: 1, prompt: 'ready', idempotency_key: 'uncertain-response' }, imageDeps())
    expect(replayed).toMatchObject({ replayed: true, parent_asset_id: null, asset_status: 'replayed' })
    expect(replayed.next).toContain('不能用同名历史资产认领本次结果')
    expect(calls.filter(call => call.method === 'POST')).toHaveLength(1)
  })

  it('uses the child result and explicit project fallback to name an upscale with no parent task name', async () => {
    const { client, calls } = stubClient((request) => {
      if (request.path.includes('getSelectList?taskType=20')) return UPSCALE_CATALOGUE
      if (request.method === 'GET') return { id: 42, episodeId: 1 }
      if (request.path.includes('sub/list')) return { rows: [{ id: 99, duration: 8,
        resultList: [{ lastTosVideoUrl: 'https://media.example/source.mp4' }] }] }
      return undefined
    })
    expect(await videoMethod(client, ledger, { method: 'upscale', task_id: 42, script_id: 2708,
      episode: '05', package_number: '3', idempotency_key: 'fallback-media' })).toMatchObject({ accepted_task_id: null })
    expect(calls.at(-1)?.body).toMatchObject({ scriptId: 2708, episodeCount: 1, firstResultId: 99,
      parentResultId: 99, taskName: 'EP05-P3-task-42-高清转换', videoUrl: 'https://media.example/source.mp4' })
  })

  it.each([{ asset_type: 4 }, { asset_type: 1.5 }, { asset_type: 1, asset_category: '场景' as const },
    { asset_type: 1, asset_name: ' ' }])('refuses inconsistent local image identity %j before a catalogue read', async (identity) => {
    const { client, calls } = imageProvider()
    await expect(videoMethod(client, ledger, { method: 'image_generate', script_id: 2708,
      asset_name: 'lead', prompt: 'ready', idempotency_key: 'identity-error', ...identity })).rejects.toThrow()
    expect(calls).toEqual([])
  })

  it.each([{ script_id: 0, items: [] }, { script_id: 2708, items: [] }, { script_id: 2708, items: [null] },
    { script_id: 2708, items: [{ idempotency_key: ' padded ', asset_name: 'lead', asset_type: 1, prompt: 'ready' }] },
    { script_id: 2708, items: [{ idempotency_key: 'bad\u0000key', asset_name: 'lead', asset_type: 1, prompt: 'ready' }] },
    { script_id: 2708, items: [{ idempotency_key: '\ud800', asset_name: 'lead', asset_type: 1, prompt: 'ready' }] }])
  ('refuses malformed batch tool JSON before reading the provider %j', async (wire) => {
    const { client, calls } = imageProvider()
    const args = JSON.parse(JSON.stringify({ method: 'image_generate_batch', ...wire })) as MethodArgs
    await expect(videoMethod(client, ledger, args)).rejects.toThrow()
    expect(calls).toEqual([])
  })

  it.each([null, [12]])('refuses malformed reference values decoded from batch tool JSON %j', async (references) => {
    const { client, calls } = imageProvider()
    const decoded = JSON.parse(JSON.stringify({ method: 'image_generate_batch', script_id: 2708,
      items: [{ idempotency_key: 'wire-references', asset_name: 'lead', asset_type: 1, prompt: 'ready', references }] })) as MethodArgs
    await expect(videoMethod(client, ledger, decoded, imageDeps())).rejects.toThrow('invalid image request')
    expect(calls).toEqual([])
    expect(await ledger.records()).toEqual([])
  })
  it('lists tasks and reports unresolved local writes without another provider request', async () => {
    const { client, calls } = stubClient(request => request.path.includes('/list') ? { rows: [] } : { id: 42 })
    await videoMethod(client, ledger, { method: 'task', task_id: 42 })
    await videoMethod(client, ledger, { method: 'tasks', script_id: 2708, page_num: 2 })
    expect(calls[1]?.path).toBe('https://web.jubianai.net/prod-api/admin/aigc/video/task/list?scriptId=2708&pageNum=2&pageSize=20')
    expect(await videoMethod(client, ledger, { method: 'unresolved', script_id: 2708 }))
      .toMatchObject({ unresolved: [] })
    await ledger.begin({ idempotencyKey: 'pending-native', method: 'storyboard_native_submit',
      requestSha256: 'sha256:pending', scriptId: 2708 })
    const unresolved = await videoMethod(client, ledger, { method: 'unresolved', script_id: 2708 })
    expect(unresolved.unresolved).toEqual([expect.objectContaining({ idempotency_key: 'pending-native', outcome: 'unsettled' })])
    expect(unresolved.next).toContain('同一个 idempotency_key')
    expect(calls).toHaveLength(2)
    await expect(videoMethod(client, ledger, { method: 'models' })).rejects.toThrow()
  })

  it.each([{ taskStatus: 'running', realCost: '0' }, { taskStatus: 'failed', realCost: '1' },
    { taskStatus: 'failed', realCost: '0', childStatus: 'running' },
    { taskStatus: 'failed', realCost: '0', childStatus: 'succeeded' },
    { taskStatus: 'failed', realCost: '0', childStatus: 'failed', url: 'https://media.example/result.mp4' }])
  ('refuses retry when task evidence permits success, activity or a charge %j', async (state) => {
    const { client, calls } = stubClient(request => request.path.includes('sub/list')
      ? { rows: [{ id: 99, taskStatus: state.childStatus ?? 'failed',
        ...(state.url === undefined ? {} : { resultList: [{ tosVideoUrl: state.url }] }) }] }
      : { id: 42, taskStatus: state.taskStatus, realCost: state.realCost })
    await expect(videoMethod(client, ledger, { method: 'retry', task_id: 42, idempotency_key: 'retry-gate' })).rejects.toThrow()
    expect(calls.map(call => call.method)).toEqual(['GET', 'POST'])
    expect(calls.some(call => call.path.includes('/retry/'))).toBe(false)
    expect(await ledger.records()).toEqual([])
  })

  it('retries a terminal failed task with no result or real charge once', async () => {
    const { client, calls } = stubClient(request => request.path.includes('sub/list')
      ? { rows: [{ id: 99, taskStatus: 'failed' }] } : { id: 42, taskStatus: 'failed', realCost: '0.0' })
    const args = { method: 'retry', task_id: 42, idempotency_key: 'retry-once' }
    await expect(videoMethod(client, ledger, args)).resolves.toMatchObject({ outcome: 'accepted' })
    await expect(videoMethod(client, ledger, args)).resolves.toMatchObject({ replayed: true })
    expect(calls.map(call => call.method)).toEqual(['GET', 'POST', 'POST'])
    expect(calls[2]?.path).toContain('/retry/42')
  })
  it('sends the subtask read as a POST with the parent identity in its body', async () => {
    const { client, calls } = stubClient(() => ({ total: 0, rows: [] }))
    await videoMethod(client, ledger, { method: 'subtasks', task_id: 335343 })
    expect(calls[0]!.method).toBe('POST')
    expect(calls[0]!.path).toContain('/admin/aigc/video/task/sub/list?pageNum=1&pageSize=20')
    expect(calls[0]!.body).toEqual({ aigcVideoTaskId: 335343 })
  })

  it('requires an idempotency key for the paid image generation and sends nothing without one', async () => {
    const { client, calls } = imageProvider()
    await expect(videoMethod(client, ledger, { method: 'image_generate', script_id: 2708,
      asset_name: '陆沉舟', asset_type: 1, prompt: '一位中年男性' })).rejects.toThrow()
    expect(calls.length).toBe(0)
  })

  it('rejects an unknown asset category even when asset_type is valid', async () => {
    const { client, calls } = imageProvider()
    await expect(videoMethod(client, ledger, { method: 'image_generate', script_id: 2708,
      idempotency_key: 'invalid-category', asset_name: '陆沉舟', asset_category: '未知' as '角色',
      asset_type: 1, prompt: '一位中年男性' }, imageDeps())).rejects.toThrow(/asset_category/u)
    expect(calls).toEqual([])
    expect(await ledger.records()).toEqual([])
  })

  const batchItem = (key: string, name: string) => ({
    idempotency_key: key, asset_name: name, asset_category: '角色' as const,
    episode: '01', prompt: `角色 ${name}`,
  })

  it('prechecks every batch item and refuses duplicate keys or targets before any provider read', async () => {
    const { client, calls } = imageProvider()
    for (const items of [
      [batchItem('a', '甲'), { ...batchItem('b', '乙'), prompt: '' }],
      [batchItem('a', '甲'), batchItem('a', '乙')],
      [batchItem('a', '甲'), batchItem('b', '甲')],
      [batchItem('a', '甲'), { ...batchItem('b', '乙'), parent_asset_id: 9 },
        { ...batchItem('c', '丙'), parent_asset_id: 9 }],
    ]) {
      await expect(videoMethod(client, ledger, { method: 'image_generate_batch', script_id: 2708,
        items })).rejects.toThrow()
    }
    expect(calls).toEqual([])
    expect(await ledger.records()).toEqual([])
  })

  it.each([
    ['control character in the second prompt', { prompt: '镜头\u0000服装' }],
    ['malformed Unicode in the second name', { asset_name: '\ud800' }],
    ['padded platform in the second item', { image_platform_id: ' YU_DIAN ' }],
  ])('refuses a %s before the first paid item starts', async (_reason, change) => {
    const { client, calls } = imageProvider()
    await expect(videoMethod(client, ledger, { method: 'image_generate_batch', script_id: 2708,
      items: [batchItem('local-a', '甲'), { ...batchItem('local-b', '乙'), ...change }] },
    { ...imageDeps(), imageBatch: { concurrency: 1, maxItems: 3 } })).rejects.toThrow(/items\[1\]/u)
    expect(calls).toEqual([])
    expect(await ledger.records()).toEqual([])
  })

  it('checks every selected image model row before submitting any paid batch item', async () => {
    const { client, calls } = imageProvider()
    await expect(videoMethod(client, ledger, { method: 'image_generate_batch', script_id: 2708,
      items: [batchItem('model-a', '甲'), { ...batchItem('model-b', '乙'), image_platform_id: 'OTHER' }] },
    { ...imageDeps(), imageBatch: { concurrency: 1, maxItems: 3 } })).rejects.toThrow()
    expect(calls.filter(call => call.method === 'POST')).toEqual([])
    expect(await ledger.records()).toEqual([])
  })

  it('keeps the batch concurrency bounded and returns each result in input order', async () => {
    let inFlight = 0
    let peak = 0
    let accepted = 0
    let release!: () => void
    const firstWave = new Promise<void>((resolve) => { release = resolve })
    const { client, calls } = stubImageClient(async (request) => {
      if (request.path.includes('getSelectList')) return IMAGE_CATALOGUE
      if (request.method === 'POST' && request.path.endsWith('/aigc/asset')) {
        inFlight += 1
        peak = Math.max(peak, inFlight)
        const id = 83749 + accepted++
        if (inFlight === 2) release()
        await firstWave
        inFlight -= 1
        return id
      }
      if (request.path.includes('getGeneratedImageByAssetId')) {
        const id = Number(new URL(request.path).searchParams.get('assetId'))
        return [{ id: id + 1000, assetId: id, assetUrl: `https://x/${id}.png`, hsAssetStatus: 'Active' }]
      }
      if (request.method === 'GET' && request.path.includes('/aigc/asset/')) {
        const id = Number(request.path.split('/').at(-1))
        return { id, name: 'asset', assetType: 1, hsLocal: 0, hsAssetStatus: 'Active' }
      }
      return null
    })
    const result = await videoMethod(client, ledger, { method: 'image_generate_batch', script_id: 2708,
      items: [batchItem('batch-a', '甲'), batchItem('batch-b', '乙'), batchItem('batch-c', '丙')]
        .map(item => ({ ...item, references: ['https://example.test/confirmed-identity.png'] })) },
    { ...imageDeps(), imageBatch: { concurrency: 2, maxItems: 3 } })
    expect(peak).toBe(2)
    expect(calls.filter(request => request.path.includes('getSelectList'))).toHaveLength(1)
    expect(calls.filter(request => request.method === 'POST')).toHaveLength(3)
    expect(calls.filter(request => request.method === 'POST').map(request =>
      (JSON.parse(String(request.body?.modelConfig)) as { materialList: unknown }).materialList))
      .toEqual(Array.from({ length: 3 }, () => [{ materialUrl: 'https://example.test/confirmed-identity.png',
        materialType: 'image', sortOrder: 1 }]))
    expect(result.results).toMatchObject([
      { idempotency_key: 'batch-a', status: 'returned', outcome: 'accepted' },
      { idempotency_key: 'batch-b', status: 'returned', outcome: 'accepted' },
      { idempotency_key: 'batch-c', status: 'returned', outcome: 'accepted' },
    ])
    expect(result).toMatchObject({ returned: 3, errors: 0 })
    expect((await ledger.records()).filter(record => record.outcome === 'accepted')).toHaveLength(3)
  })

  it('uses the shared ledger to refuse an unapproved overlapping charge', async () => {
    await writeFile(join(root, 'authorization.json'), JSON.stringify({ version: 1, projects: {
      '2708': { limit: '0.5', unit: 'CNY', estimates: { image_generate: '0.5' } },
    } }))
    const { client, calls } = imageProvider()
    const result = await videoMethod(client, ledger, { method: 'image_generate_batch', script_id: 2708,
      items: [batchItem('budget-a', '甲'), batchItem('budget-b', '乙')] },
    { ...imageDeps(), imageBatch: { concurrency: 2, maxItems: 3 } })
    expect(calls.filter(request => request.method === 'POST')).toHaveLength(1)
    expect((result.results as Array<{ outcome: string }>).map(row => row.outcome).sort())
      .toEqual(['accepted', 'not_sent'])
    expect(await ledger.records()).toHaveLength(1)
  })

  it('submits every accepted item before long image readbacks occupy the concurrency slots', async () => {
    let posted = 0
    const { client, calls } = stubImageClient((request) => {
      if (request.path.includes('getSelectList')) return IMAGE_CATALOGUE
      if (request.method === 'POST' && request.path.endsWith('/aigc/asset')) return 83749 + posted++
      if (request.method === 'GET' && request.path.includes('/aigc/asset/')) {
        const id = Number(request.path.split('/').at(-1))
        return { id, name: 'asset', assetType: 1, hsLocal: 0,
          hsAssetStatus: posted === 3 ? 'Active' : 'Submitted' }
      }
      if (request.path.includes('getGeneratedImageByAssetId')) {
        const id = Number(new URL(request.path).searchParams.get('assetId'))
        return [{ id: id + 1000, assetId: id, assetUrl: `https://x/${id}.png`, hsAssetStatus: 'Active' }]
      }
      return null
    })
    const result = await videoMethod(client, ledger, { method: 'image_generate_batch', script_id: 2708,
      items: [batchItem('submit-a', '甲'), batchItem('submit-b', '乙'), batchItem('submit-c', '丙')] },
    { ...imageDeps({ timeoutMs: 300, pollMs: 100 }), imageBatch: { concurrency: 2, maxItems: 3 } })
    expect(calls.filter(call => call.method === 'POST')).toHaveLength(3)
    expect(result.results).toMatchObject([
      { status: 'returned', asset_status: 'active' },
      { status: 'returned', asset_status: 'active' },
      { status: 'returned', asset_status: 'active' },
    ])
  })

  it('records an ambiguous item and never resends it when the batch is replayed', async () => {
    const { client, calls } = stubImageClient((request) => {
      if (request.path.includes('getSelectList')) return IMAGE_CATALOGUE
      if (request.method === 'POST' && request.body?.assetName === 'EP01｜角色｜甲') {
        throw new Error('connection ended after submit')
      }
      if (request.method === 'POST') return 83749
      if (request.path.includes('getGeneratedImageByAssetId')) return GENERATED_IMAGE
      return { id: 83749, name: '乙', assetType: 1, hsLocal: 0, hsAssetStatus: 'Active' }
    })
    const args = { method: 'image_generate_batch', script_id: 2708,
      items: [batchItem('unknown-a', '甲'), batchItem('known-b', '乙')] }
    const first = await videoMethod(client, ledger, args, { ...imageDeps(),
      imageBatch: { concurrency: 2, maxItems: 3 } })
    expect(first.results).toMatchObject([
      { idempotency_key: 'unknown-a', status: 'error', outcome: 'unknown' },
      { idempotency_key: 'known-b', status: 'returned', outcome: 'accepted' },
    ])
    expect((await ledger.find('unknown-a'))?.outcome).toBe('unknown')
    const paidCalls = calls.filter(call => call.method === 'POST').length
    const replayed = await videoMethod(client, ledger, args, { ...imageDeps(),
      imageBatch: { concurrency: 2, maxItems: 3 } })
    expect(calls.filter(call => call.method === 'POST')).toHaveLength(paidCalls)
    expect(replayed.results).toMatchObject([
      { idempotency_key: 'unknown-a', replayed: true, outcome: 'unknown', asset_status: 'replayed' },
      { idempotency_key: 'known-b', replayed: true, outcome: 'accepted', asset_status: 'replayed' },
    ])
  })

  it('keeps the accepted asset ID when readback fails after a paid request', async () => {
    const { client, calls } = stubImageClient((request) => {
      if (request.path.includes('getSelectList')) return IMAGE_CATALOGUE
      if (request.method === 'POST' && request.path.endsWith('/aigc/asset')) return 83749
      if (request.method === 'GET' && request.path.includes('/aigc/asset/')) {
        throw new Error('asset readback unavailable')
      }
      return null
    })
    const result = await videoMethod(client, ledger, { method: 'image_generate_batch', script_id: 2708,
      items: [batchItem('accepted-readback', '甲')] }, { ...imageDeps(),
      imageBatch: { concurrency: 1, maxItems: 3 } })
    expect(result.results).toMatchObject([{ idempotency_key: 'accepted-readback', status: 'returned',
      outcome: 'accepted', parent_asset_id: 83749, asset_status: 'unverified' }])
    expect((result.results as Array<{ readback_error: string }>)[0]?.readback_error)
      .toContain('资产 ID 为 83749，但回读失败')
    expect(calls.filter(call => call.method === 'POST')).toHaveLength(1)
  })

  it.each([
    ['another project', 2709, batchItem('reuse-key', '甲')],
    ['another asset', 2708, batchItem('reuse-key', '乙')],
    ['another prompt', 2708, { ...batchItem('reuse-key', '甲'), prompt: '另一套提示词' }],
  ])('refuses a prior image key used for %s instead of attributing it to this item', async (_reason, scriptId, item) => {
    const { client, calls } = imageProvider()
    await videoMethod(client, ledger, { method: 'image_generate', script_id: 2708,
      ...batchItem('reuse-key', '甲') }, imageDeps())
    const paidCalls = calls.filter(call => call.method === 'POST').length
    const original = await ledger.find('reuse-key')
    await expect(videoMethod(client, ledger, { method: 'image_generate_batch', script_id: scriptId,
      items: [item] }, { ...imageDeps(), imageBatch: { concurrency: 1, maxItems: 3 } }))
      .rejects.toThrow(/different image request/u)
    expect(original).toMatchObject({ method: 'image_generate', script_id: 2708 })
    expect(await ledger.find('reuse-key')).toEqual(original)
    expect(calls.filter(call => call.method === 'POST')).toHaveLength(paidCalls)
  })

  it('rejects a batch larger than the configured bound before any provider read', async () => {
    const { client, calls } = imageProvider()
    await expect(videoMethod(client, ledger, { method: 'image_generate_batch', script_id: 2708,
      items: [batchItem('a', '甲'), batchItem('b', '乙'), batchItem('c', '丙')] },
    { imageBatch: { concurrency: 2, maxItems: 2 } })).rejects.toThrow(/1\.\.2/u)
    expect(calls).toEqual([])
  })

  it('validates deployment batch limits', () => {
    expect(resolveImageBatchOptions()).toEqual({ concurrency: 3, maxItems: 12 })
    expect(() => resolveImageBatchOptions({ imageBatchConcurrency: 0 })).toThrow(/imageBatchConcurrency/u)
    expect(() => resolveImageBatchOptions({ imageBatchConcurrency: 9 })).toThrow(/imageBatchConcurrency/u)
    expect(() => resolveImageBatchOptions({ imageBatchMaxItems: 101 })).toThrow(/imageBatchMaxItems/u)
  })

  it('returns an active generated candidate before its parent has been confirmed', async () => {
    const { client, calls } = imageProvider(IMAGE_CATALOGUE, [])
    const result = await videoMethod(client, ledger, { method: 'image_generate', script_id: 2708,
      asset_name: 'lead', asset_type: 1, prompt: 'ready', idempotency_key: 'candidate-before-parent' },
    imageDeps({ timeoutMs: 100, pollMs: 100 }))
    expect(result).toMatchObject({ outcome: 'accepted', parent_asset_id: 83749,
      asset_status: 'generated', material_id: 900, image_url: 'https://x/gen.png', observed_asset_status: null })
    expect(result.next).toContain('尚未确认出演')
    expect(calls.filter(call => call.method === 'POST')).toHaveLength(1)
    expect(calls.some(call => call.path.includes('confirm'))).toBe(false)
  })

  it('reports a failed active candidate alongside an older selected image', async () => {
    const candidate = { ...GENERATED_IMAGE[0]!, resultStatus: 'Failed', resultMsg: 'insufficient credits' }
    const { client, calls } = stubImageClient((request) => {
      if (request.path.includes('getSelectList')) return IMAGE_CATALOGUE
      if (request.path.includes('getGeneratedImageByAssetId')) return [
        { ...GENERATED_IMAGE[0]!, id: 899, isUsed: 1 }, candidate,
      ]
      if (request.method === 'GET') return { id: 83749, hsAssetStatus: null }
      return 83749
    })
    const result = await videoMethod(client, ledger, { method: 'image_generate', script_id: 2708,
      asset_name: 'lead', asset_type: 1, prompt: 'ready', idempotency_key: 'failed-candidate-before-parent' },
    imageDeps({ timeoutMs: 100, pollMs: 100 }))
    expect(result).toMatchObject({ outcome: 'accepted', parent_asset_id: 83749,
      asset_status: 'failed', generation_status: 'failed', material_id: null, image_url: null })
    expect(calls.map(call => call.method)).toEqual(['GET', 'GET', 'POST', 'GET', 'GET'])
  })

  it.each(['wrong-parent', 'inactive', 'ambiguous'])
  ('does not report a generated candidate with %s identity or state as ready', async (state) => {
    const candidate = { ...GENERATED_IMAGE[0]!,
      assetId: state === 'wrong-parent' ? 83750 : 83749,
      hsAssetStatus: state === 'inactive' ? 'Submitted' : 'Active' }
    const { client, calls } = stubImageClient((request) => {
      if (request.path.includes('getSelectList')) return IMAGE_CATALOGUE
      if (request.path.includes('getGeneratedImageByAssetId')) return state === 'ambiguous'
        ? [candidate, { ...candidate, id: 901 }] : [candidate]
      if (request.method === 'GET') return { id: 83749, hsAssetStatus: null }
      return 83749
    })
    const result = await videoMethod(client, ledger, { method: 'image_generate', script_id: 2708,
      asset_name: 'lead', asset_type: 1, prompt: 'ready', idempotency_key: `candidate-${state}` },
    imageDeps({ timeoutMs: 100, pollMs: 100 }))
    expect(result).toMatchObject({ outcome: 'accepted', parent_asset_id: 83749,
      asset_status: 'timeout', material_id: null, image_url: null })
    expect(calls.filter(call => call.method === 'POST')).toHaveLength(1)
  })

  it('does not return an old unselected candidate when regeneration has no parent status', async () => {
    const { client, calls } = imageProvider(IMAGE_CATALOGUE, [])
    const result = await videoMethod(client, ledger, { method: 'image_generate', script_id: 2708,
      parent_asset_id: 83749, asset_name: 'lead', asset_type: 1, prompt: 'new version',
      idempotency_key: 'regenerate-with-old-candidate' }, imageDeps({ timeoutMs: 100, pollMs: 100 }))
    expect(result).toMatchObject({ outcome: 'accepted', parent_asset_id: 83749,
      asset_status: 'unverified', material_id: null, image_url: null })
    expect(calls.filter(call => call.method === 'PUT')).toHaveLength(1)
    expect(calls.some(call => call.path.includes('getGeneratedImageByAssetId'))).toBe(false)
  })

  it('quotes, records, settles, then reads the asset back until it is Active', async () => {
    const { client, calls } = imageProvider()
    const result = await videoMethod(client, ledger, { method: 'image_generate', idempotency_key: 'k-1',
      script_id: 2708, asset_name: '陆沉舟', asset_type: 1, prompt: '一位中年男性' }, imageDeps())
    // Project, catalogue, the one paid write, the asset status read, then the generated image.
    expect(calls.map(call => call.method)).toEqual(['GET', 'GET', 'POST', 'GET', 'GET'])
    expect(calls[2]!.path.endsWith('/aigc/asset')).toBe(true)
    expect(JSON.parse(calls[2]!.body!.modelConfig as string)).toMatchObject({ ratio: '16:9', videoStandardId: 91, style: 0 })
    expect(calls[4]!.path).toContain('getGeneratedImageByAssetId?assetId=83749')
    expect(result.outcome).toBe('accepted')
    expect(result.parent_asset_id).toBe(83749)
    expect(result.asset_status).toBe('active')
    expect(result).toMatchObject({ generation_status: 'succeeded', idempotency_key: 'k-1' })
    expect(result.material_id).toBe(900)
    expect(result.image_url).toBe('https://x/gen.png')
    const record = await ledger.find('k-1')
    expect(record?.outcome).toBe('accepted')
    expect(record?.quoted_amount).toBe('0.5')
  })

  it('sends an explicit 9:16 specification with references in their original order', async () => {
    const { client, calls } = imageProvider(PORTRAIT_IMAGE_CATALOGUE)
    const result = await videoMethod(client, ledger, { method: 'image_generate', idempotency_key: 'portrait-image',
      script_id: 2708, asset_name: '竖屏候选', asset_type: 2, prompt: '公司大厅',
      image_aspect_ratio: '9:16', references: [
        'https://example.test/character.png', 'https://example.test/twins.png',
      ] }, imageDeps({ selection: { platformId: 'KU_AI' } }))
    expect(result.outcome).toBe('accepted')
    expect(calls.filter(call => call.method === 'POST')).toHaveLength(1)
    const config = JSON.parse(calls.find(call => call.method === 'POST')!.body!.modelConfig as string) as Record<string, unknown>
    expect(config).toMatchObject({ standardId: 66, platformId: 'KU_AI', ratio: '9:16',
      videoStandardId: 93, resolution: '1K', materialList: [
        { materialUrl: 'https://example.test/character.png', materialType: 'image', sortOrder: 1 },
        { materialUrl: 'https://example.test/twins.png', materialType: 'image', sortOrder: 2 },
      ] })
  })

  it.each([undefined, 83749])('refuses missing 9:16 specification before paid POST or PUT (parent %s)',
    async (parentAssetId) => {
      const { client, calls } = imageProvider(IMAGE_CATALOGUE)
      const key = `missing-portrait-${parentAssetId ?? 'new'}`
      await expect(videoMethod(client, ledger, { method: 'image_generate', idempotency_key: key,
        script_id: 2708, asset_name: '竖屏候选', asset_type: 2, prompt: '公司大厅',
        image_aspect_ratio: '9:16',
        ...(parentAssetId === undefined ? {} : { parent_asset_id: parentAssetId }) }, imageDeps()))
        .rejects.toThrow(/9:16/u)
      expect(calls.filter(call => call.method === 'POST' || call.method === 'PUT')).toHaveLength(0)
      expect(await ledger.find(key)).toBeUndefined()
    })

  it('refuses an unsupported image ratio before a paid request or ledger intent', async () => {
    const { client, calls } = imageProvider(PORTRAIT_IMAGE_CATALOGUE)
    await expect(videoMethod(client, ledger, { method: 'image_generate', idempotency_key: 'invalid-portrait',
      script_id: 2708, asset_name: '竖屏候选', asset_type: 2, prompt: '公司大厅',
      image_aspect_ratio: '4:3' as '9:16' }, imageDeps())).rejects.toThrow(/image_aspect_ratio/u)
    expect(calls.filter(call => call.method === 'POST' || call.method === 'PUT')).toHaveLength(0)
    expect(await ledger.find('invalid-portrait')).toBeUndefined()
  })

  it('polls a pending asset instead of returning an accepted asset with no image', async () => {
    const { client, calls } = imageProvider(IMAGE_CATALOGUE, ['Pending', 'Pending', 'Active'])
    const result = await videoMethod(client, ledger, { method: 'image_generate', idempotency_key: 'k-poll',
      script_id: 2708, asset_name: 'x', asset_type: 1, prompt: 'p' }, imageDeps())
    expect(result.asset_status).toBe('active')
    expect(result.material_id).toBe(900)
    expect(calls.filter(call => call.path.includes('/aigc/asset/')).length).toBe(3)
  })

  it.each(['image_generate', 'image_generate_batch'])('reads a new Active material when %s returns no parent status', async (method) => {
    const { client, calls } = imageProvider(IMAGE_CATALOGUE, [null])
    const item = { idempotency_key: `new-material-${method}`, asset_name: 'lead', asset_type: 1, prompt: 'ready' }
    const response = await videoMethod(client, ledger, method === 'image_generate'
      ? { ...item, method, script_id: 2708 } : { method, script_id: 2708, items: [item] }, imageDeps())
    const result = method === 'image_generate' ? response : (response.results as Record<string, unknown>[])[0]
    expect(result).toMatchObject({ generation_status: 'succeeded', asset_status: 'generated', observed_asset_status: null,
      material_id: 900, image_url: 'https://x/gen.png', waited_ms: 0 })
    expect(calls.filter(call => call.method === 'POST')).toHaveLength(1)
  })

  it.each(['pending', 'other-asset', 'ambiguous', 'missing-url', 'http-url'])
  ('does not accept a %s material under a parent with no status', async (kind) => {
    const { client, calls } = stubImageClient((request) => {
      if (request.path.includes('getSelectList')) return IMAGE_CATALOGUE
      if (request.path.includes('getGeneratedImageByAssetId')) {
        const row = { ...GENERATED_IMAGE[0], ...(kind === 'pending' ? { hsAssetStatus: 'Pending' } : {}),
          ...(kind === 'other-asset' ? { assetId: 99 } : {}),
          ...(kind === 'missing-url' ? { assetUrl: null } : {}),
          ...(kind === 'http-url' ? { assetUrl: 'http://x/image.png' } : {}) }
        return kind === 'ambiguous' ? [row, { ...row, id: 901 }] : [row]
      }
      return request.method === 'GET' ? { id: 83749 } : 83749
    })
    const result = await videoMethod(client, ledger, { method: 'image_generate', script_id: 2708,
      asset_name: 'lead', asset_type: 1, prompt: 'ready', idempotency_key: `new-material-${kind}` },
    imageDeps({ timeoutMs: 100, pollMs: 100 }))
    expect(result).toMatchObject({ generation_status: 'submitted_pending', image_url: null, asset_status: 'timeout' })
    expect(calls.filter(call => call.method === 'POST')).toHaveLength(1)
  })

  it('reads a single generated material object under a new parent with no status', async () => {
    const { client, calls } = stubImageClient((request) => {
      if (request.path.includes('getSelectList')) return IMAGE_CATALOGUE
      if (request.path.includes('getGeneratedImageByAssetId')) return GENERATED_IMAGE[0]
      return request.method === 'GET' ? { id: 83749 } : 83749
    })
    const result = await videoMethod(client, ledger, { method: 'image_generate', script_id: 2708,
      asset_name: 'lead', asset_type: 1, prompt: 'ready', idempotency_key: 'single-new-material' }, imageDeps())
    expect(result).toMatchObject({ generation_status: 'succeeded', asset_status: 'generated', observed_asset_status: null,
      material_id: 900, image_url: 'https://x/gen.png' })
    expect(calls.filter(call => call.method === 'POST')).toHaveLength(1)
  })

  it('does not use an existing parent material to declare a replacement image ready without parent status', async () => {
    const { client, calls } = imageProvider(IMAGE_CATALOGUE, [null])
    const result = await videoMethod(client, ledger, { method: 'image_generate', script_id: 2708,
      asset_name: 'lead', asset_type: 1, prompt: 'replacement', parent_asset_id: 83749,
      idempotency_key: 'replacement-no-status' }, imageDeps({ timeoutMs: 100, pollMs: 100 }))
    expect(result).toMatchObject({ generation_status: 'submitted_pending', image_url: null, asset_status: 'unverified' })
    expect(calls.some(call => call.path.includes('getGeneratedImageByAssetId'))).toBe(false)
    expect(calls.filter(call => call.method === 'PUT')).toHaveLength(1)
  })

  it('reports a readback timeout explicitly and never resends the paid write', async () => {
    const { client, calls } = imageProvider(IMAGE_CATALOGUE, ['Pending'])
    const result = await videoMethod(client, ledger, { method: 'image_generate', idempotency_key: 'k-timeout',
      script_id: 2708, asset_name: 'x', asset_type: 1, prompt: 'p' }, imageDeps({ timeoutMs: 1000, pollMs: 100 }))
    expect(result.asset_status).toBe('timeout')
    expect(result).toMatchObject({ generation_status: 'submitted_pending',
      idempotency_key: 'k-timeout', parent_asset_id: 83749, outcome: 'accepted' })
    expect(result.material_id).toBeNull()
    expect(result.image_url).toBeNull()
    expect(String(result.readback_error)).toContain('回读超时')
    expect(String(result.readback_error)).toContain('没有核实可用生成图')
    expect(String(result.next)).toContain('不要换 key 重投')
    expect(calls.filter(call => call.method === 'POST').length).toBe(1)
    expect((await ledger.find('k-timeout'))?.outcome).toBe('accepted')
  })

  it('stops waiting for the image when released and leaves the accepted request generating', async () => {
    const { client, calls } = imageProvider(IMAGE_CATALOGUE, ['Pending'])
    const release = new AbortController()
    // The user message arrives during the first delay between readback polls, which never ends on its own.
    const deps = { ...imageDeps(), release: release.signal }
    deps.image.sleep = () => { release.abort(); return new Promise<void>(() => {}) }
    const result = await videoMethod(client, ledger, { method: 'image_generate', idempotency_key: 'k-released',
      script_id: 2708, asset_name: 'x', asset_type: 1, prompt: 'p' }, deps)
    expect(result).toMatchObject({ asset_status: 'still_running', generation_status: 'submitted_pending',
      outcome: 'accepted', idempotency_key: 'k-released', parent_asset_id: 83749, material_id: null, image_url: null,
      observed_asset_status: 'Pending', readback_error: '用户发来了新消息，回读等待已提前结束。',
      next: '用户发来了新消息，回读已提前结束；请求已受理并记入本地账本（outcome=accepted），图片仍在生成。'
        + '先回复用户，之后只读查询新资产 83749 的 jubian_asset get/generated_image 续读；不要换 key 重投。' })
    expect(calls.filter(call => call.method === 'POST')).toHaveLength(1)
    expect(calls.filter(call => call.method === 'GET' && call.path.endsWith('/aigc/asset/83749'))).toHaveLength(1)
    expect((await ledger.find('k-released'))?.outcome).toBe('accepted')
  })

  it('reads each batch image once and reports it still running when released before readback', async () => {
    const { client, calls } = imageProvider(IMAGE_CATALOGUE, ['Pending'])
    const release = new AbortController()
    release.abort()
    const result = await videoMethod(client, ledger, { method: 'image_generate_batch', script_id: 2708, items: [
      { asset_name: 'x', asset_type: 1, prompt: 'p', idempotency_key: 'k-batch-released' }] },
    { ...imageDeps(), release: release.signal })
    expect((result.results as Record<string, unknown>[])[0]).toMatchObject({ status: 'returned', outcome: 'accepted',
      asset_status: 'still_running', generation_status: 'submitted_pending', parent_asset_id: 83749 })
    expect(calls.filter(call => call.method === 'POST')).toHaveLength(1)
    expect(calls.filter(call => call.method === 'GET' && call.path.endsWith('/aigc/asset/83749'))).toHaveLength(1)
  })

  it('keeps polling to the generated image while the release signal stays quiet', async () => {
    const { client, calls } = imageProvider(IMAGE_CATALOGUE, ['Pending', 'Active'])
    const result = await videoMethod(client, ledger, { method: 'image_generate', idempotency_key: 'k-quiet',
      script_id: 2708, asset_name: 'x', asset_type: 1, prompt: 'p' },
    { ...imageDeps(), release: new AbortController().signal })
    expect(result).toMatchObject({ asset_status: 'active', generation_status: 'succeeded', material_id: 900 })
    expect(calls.filter(call => call.method === 'POST')).toHaveLength(1)
  })

  it('reconciles a delayed image by read-only queries while preserving the original key', async () => {
    const statuses = ['Pending']
    const { client, calls } = imageProvider(IMAGE_CATALOGUE, statuses)
    const args = { method: 'image_generate' as const, idempotency_key: 'k-delayed',
      script_id: 2708, asset_name: 'x', asset_type: 1, prompt: 'p' }
    const pending = await videoMethod(client, ledger, args, imageDeps({ timeoutMs: 100, pollMs: 100 }))
    expect(pending).toMatchObject({ generation_status: 'submitted_pending',
      outcome: 'accepted', parent_asset_id: 83749, idempotency_key: 'k-delayed' })
    statuses.push('Active')
    expect(await assetMethod(client, ledger, { method: 'get', asset_id: 83749 }))
      .toMatchObject({ asset: { status: 'Active' } })
    expect(await assetMethod(client, ledger, { method: 'generated_image', asset_id: 83749 }))
      .toMatchObject({ image: { material_id: 900, url: 'https://x/gen.png' } })
    const replayed = await videoMethod(client, ledger, args, imageDeps())
    expect(replayed).toMatchObject({ replayed: true, generation_status: 'reconciliation_required',
      idempotency_key: 'k-delayed' })
    expect(calls.filter(call => call.method === 'POST')).toHaveLength(1)
    expect((await ledger.find('k-delayed'))?.outcome).toBe('accepted')
  })

  it('refuses to buy from one of several gpt-image-2 rows and sends no request', async () => {
    const { client, calls } = imageProvider(MULTI_IMAGE_CATALOGUE)
    await expect(videoMethod(client, ledger, { method: 'image_generate', idempotency_key: 'k-multi',
      script_id: 2708, asset_name: 'x', asset_type: 1, prompt: 'p' }, imageDeps()))
      .rejects.toThrow(/KU_AI.*DUO_YUAN_TAN_SUO|DUO_YUAN_TAN_SUO.*KU_AI/)
    expect(calls.filter(call => call.method === 'POST').length).toBe(0)
    // The refusal happens while the body is compiled, so the ledger records nothing either.
    expect(await ledger.find('k-multi')).toBeUndefined()
  })

  it('buys from the pinned row and echoes which row the price belongs to', async () => {
    const { client, calls } = imageProvider(MULTI_IMAGE_CATALOGUE)
    const result = await videoMethod(client, ledger, { method: 'image_generate', idempotency_key: 'k-pin',
      script_id: 2708, asset_name: 'x', asset_type: 1, prompt: 'p' },
    imageDeps({ selection: { platformId: 'KU_AI' } }))
    const write = calls.find(call => call.method === 'POST')
    const config = JSON.parse(String(write?.body?.modelConfig)) as Record<string, unknown>
    expect(config).toMatchObject({ standardId: 66, platformId: 'KU_AI', videoStandardId: 91 })
    expect(result.model_selection).toEqual({ standard_id: 66, platform_id: 'KU_AI' })
    // 0.12 is the pinned platform's price; 1.05 belongs to the other row.
    expect((await ledger.find('k-pin'))?.quoted_amount).toBe('0.12')
  })

  it('uses a requested backup platform for one paid image without changing the primary selection', async () => {
    const { client, calls } = imageProvider(MULTI_IMAGE_CATALOGUE)
    const result = await videoMethod(client, ledger, { method: 'image_generate', idempotency_key: 'k-backup',
      script_id: 2708, asset_name: 'x', asset_type: 1, prompt: 'p', image_platform_id: 'DUO_YUAN_TAN_SUO' },
    imageDeps({ selection: { platformId: 'KU_AI' } }))
    const write = calls.find(call => call.method === 'POST')
    const config = JSON.parse(String(write?.body?.modelConfig)) as Record<string, unknown>
    expect(config).toMatchObject({ standardId: 76, platformId: 'DUO_YUAN_TAN_SUO', videoStandardId: 92 })
    expect(result.model_selection).toEqual({ standard_id: 76, platform_id: 'DUO_YUAN_TAN_SUO' })
    expect((await ledger.find('k-backup'))?.quoted_amount).toBe('1.05')
  })

  it('never sends a second paid request for a key it already recorded', async () => {
    const first = imageProvider()
    const initial = await videoMethod(first.client, ledger, { method: 'image_generate', idempotency_key: 'k-2',
      script_id: 2708, asset_name: 'x', asset_type: 1, prompt: 'p' }, imageDeps())
    expect(initial.replayed).toBe(false)
    const second = stubImageClient(() => IMAGE_CATALOGUE)
    const replayed = await videoMethod(second.client, ledger, { method: 'image_generate', idempotency_key: 'k-2',
      script_id: 2708, asset_name: 'x', asset_type: 1, prompt: 'p' }, imageDeps())
    expect(second.calls.map(call => call.method)).toEqual(['GET', 'GET'])
    expect(replayed.replayed).toBe(true)
    expect(replayed.asset_status).toBe('replayed')
    expect(replayed).toMatchObject({ generation_status: 'reconciliation_required', idempotency_key: 'k-2' })
    expect(replayed.material_id).toBeNull()
  })

  it.each(['accepted', 'unknown'] as const)('preserves a legacy template-default %s image record without resending', async (outcome) => {
    const args = { method: 'image_generate', script_id: 2708, idempotency_key: 'legacy-template-default',
      asset_name: '旧候选', asset_type: 1, prompt: '白底单人全身肖像。' } as const
    const body = buildImageRequest({ scriptId: args.script_id, assetName: args.asset_name,
      assetType: args.asset_type, prompt: args.prompt, references: [] }, IMAGE_CATALOGUE)
    const config = JSON.parse(String(body.modelConfig)) as Record<string, unknown>
    delete config.skipAssetReferenceTemplate
    body.modelConfig = JSON.stringify(config)
    await ledger.begin({ idempotencyKey: args.idempotency_key, method: 'image_generate',
      scriptId: args.script_id, requestSha256: bodyHash(body) })
    await ledger.settle(args.idempotency_key, { httpStatus: outcome === 'accepted' ? 200 : null,
      applicationCode: outcome === 'accepted' ? 200 : null, responseSha256: null, outcome })
    const recorded = await ledger.records()
    const { client, calls } = imageProvider()
    await expect(videoMethod(client, ledger, args, imageDeps()))
      .rejects.toMatchObject({ code: 'CONTRACT_CHANGED', detail: 'Idempotency key belongs to a different image request' })
    expect(calls.map(call => call.method)).toEqual(['GET', 'GET'])
    expect(await ledger.records()).toEqual(recorded)
  })

  it.each([
    ['another project', 2709, 'x', 'p'],
    ['another asset', 2708, 'y', 'p'],
    ['another prompt', 2708, 'x', 'different'],
  ])('rejects a direct image key reused for %s without a second paid request', async (_reason, scriptId, name, prompt) => {
    const { client, calls } = imageProvider()
    await videoMethod(client, ledger, { method: 'image_generate', script_id: 2708,
      idempotency_key: 'direct-reuse', asset_name: 'x', asset_type: 1, prompt: 'p' }, imageDeps())
    const paidCalls = calls.filter(call => call.method === 'POST').length
    await expect(videoMethod(client, ledger, { method: 'image_generate', script_id: scriptId,
      idempotency_key: 'direct-reuse', asset_name: name, asset_type: 1, prompt }, imageDeps()))
      .rejects.toThrow(/different image request/u)
    expect(calls.filter(call => call.method === 'POST')).toHaveLength(paidCalls)
  })
})

describe('jubian_storyboard', () => {
  const createBody = { scriptId: 2708, episodeId: 9, storyboardName: 'P1', sortOrder: 0,
    modelConfig: { prompt: 'ready' } }

  it.each(['explicit directory', 'session directory'])('rejects stale batch creation project IDs against the %s', async (source) => {
    await writeFile(join(root, 'project_config.json'), JSON.stringify({ jubian_script_id: 2709 }))
    const { calls, client } = stubClient(() => 25)
    const explicit = source === 'explicit directory'
    await expect(storyboardMethod(client, ledger, { method: 'create_batch', script_id: 2708,
      ...(explicit ? { project_dir: root } : {}),
      storyboards: [
        { idempotency_key: 'old-p1', body: createBody },
        { idempotency_key: 'old-p2', body: { ...createBody, storyboardName: 'P2', sortOrder: 1 } },
      ] }, explicit ? {} : { creationWorkspaceDir: root })).rejects.toThrow('与目标剧变项目不符')
    expect(calls).toEqual([])
    expect(await ledger.records()).toEqual([])
  })

  it('rejects single creation when the explicit project ID differs from the body', async () => {
    const { calls, client } = stubClient(() => 25)
    await expect(storyboardMethod(client, ledger, { method: 'create', script_id: 2709,
      idempotency_key: 'wrong-single', body: createBody })).rejects.toThrow('belongs to another project')
    expect(calls).toEqual([])
    expect(await ledger.records()).toEqual([])
  })

  it('checks the project path before single creation and accepts a matching explicit target', async () => {
    await writeFile(join(root, 'project_config.json'), JSON.stringify({ jubian_script_id: 2709 }))
    const project = await mkdtemp(join(root, 'other-project-'))
    await writeFile(join(project, 'project_config.json'), JSON.stringify({ jubian_script_id: 2708 }))
    const { calls, client } = stubClient(() => 25)
    const create = { method: 'create', idempotency_key: 'scoped-single', body: createBody }
    await expect(storyboardMethod(client, ledger, { ...create, project_dir: root }))
      .rejects.toThrow('与目标剧变项目不符')
    expect(calls).toEqual([])
    expect(await ledger.records()).toEqual([])
    await expect(storyboardMethod(client, ledger, { ...create, project_dir: project, script_id: 2708 },
      { creationWorkspaceDir: root })).resolves.toMatchObject({ outcome: 'accepted', data: 25 })
    expect(calls.map(call => [call.method, call.body?.scriptId, call.body?.isGenerate])).toEqual([['POST', 2708, 0]])
  })

  it('keeps the remote-only creation path when the session directory has no project configuration', async () => {
    const { calls, client } = stubClient(({ method }) => method === 'GET' ? { rows: [], total: 0 } : 25)
    await expect(storyboardMethod(client, ledger, { method: 'create_batch', script_id: 2708,
      storyboards: [{ idempotency_key: 'remote-batch', body: createBody }] },
    { creationWorkspaceDir: root })).resolves.toMatchObject({ returned: 1, errors: 0 })
    await expect(storyboardMethod(client, ledger, { method: 'create', script_id: 2708,
      idempotency_key: 'remote-single', body: createBody },
    { creationWorkspaceDir: root })).resolves.toMatchObject({ outcome: 'accepted', data: 25 })
    expect(calls.map(call => [call.method, call.body?.scriptId, call.body?.isGenerate]))
      .toEqual([['GET', undefined, undefined], ['POST', 2708, 0], ['POST', 2708, 0]])
  })

  it('refuses the full creation batch when the workspace binding cannot be inspected', async () => {
    const { calls, client } = stubClient(() => 25)
    await expect(storyboardMethod(client, ledger, { method: 'create_batch', script_id: 2708,
      storyboards: [{ idempotency_key: 'invalid-workspace-batch', body: createBody }] },
    { creationWorkspaceDir: `${root}\u0000` })).rejects.toMatchObject({ code: 'ERR_INVALID_ARG_VALUE' })
    expect(calls).toEqual([])
    expect(await ledger.records()).toEqual([])
  })

  it('refuses absent native previews and unreadable preparation inputs before any paid request', async () => {
    const { client, calls } = stubClient(() => 1)
    await writeFile(join(root, 'project_config.json'), JSON.stringify({ jubian_script_id: 2708 }))
    await expect(storyboardMethod(client, ledger, { method: 'submit_video', project_dir: root,
      storyboard_id: 916953, preview_path: join(root, 'video_tasks', 'missing.prepared.json'),
      idempotency_key: 'missing-preview' })).rejects.toThrow(JubianError)
    await expect(storyboardMethod(client, ledger, { method: 'submit_video_batch', video_previews: [] }))
      .rejects.toThrow('video batch items')
    expect(calls).toEqual([])
    await expect(storyboardMethod(client, ledger, { method: 'prepare_video', project_dir: join(root, 'absent-project'),
      storyboard_id: 916953, content_duration_ms: 7000 })).rejects.toThrow(JubianError)
    expect(calls.map(call => call.method)).toEqual(['GET'])
    expect(await ledger.records()).toEqual([])
  })

  it('uses default edit and deletion limits while refusing an empty deletion target list', async () => {
    await writeFile(join(root, 'project_config.json'), JSON.stringify({ jubian_script_id: 2708 }))
    const { client, calls } = stubClient(() => STORYBOARD)
    const plan = await storyboardMethod(client, ledger, { method: 'edit_preview', project_dir: root,
      script_id: 2708, storyboard_id: 916953, changes: { name: 'Edited card' } })
    expect(plan).toMatchObject({ operation: 'storyboard_edit', targets: [{ storyboard_id: 916953,
      after: { name: 'Edited card' } }] })
    await expect(storyboardMethod(client, ledger, { method: 'delete_preview', project_dir: root,
      script_id: 2708, storyboard_ids: [], delete_reason: 'Remove unused cards', authorization_basis: 'User approved removal' }))
      .rejects.toThrow()
    expect(calls.every(call => call.method === 'GET')).toBe(true)
    expect(await ledger.records()).toEqual([])
  })

  it.each(['null', '[]', '"text"'])('refuses a nonobject frozen batch body %s before creating any card', async (contents) => {
    const bodyPath = join(root, 'invalid-batch-body.json')
    await writeFile(bodyPath, contents)
    const { client, calls } = stubClient(() => 1)
    await expect(storyboardMethod(client, ledger, { method: 'create_batch', script_id: 2708,
      storyboards: [{ idempotency_key: 'bad-batch-file', body_path: bodyPath }] })).rejects.toThrow('Invalid storyboard body')
    expect(calls).toEqual([])
    expect(await ledger.records()).toEqual([])
  })

  it('reports a serialized ledger failure for a creation item without sending its body', async () => {
    const { client, calls } = stubClient(() => 1)
    const read = vi.spyOn(ledger, 'find').mockRejectedValue('ledger service disconnected')
    onTestFinished(() => { read.mockRestore() })
    expect(await storyboardMethod(client, ledger, { method: 'create_batch', script_id: 2708,
      storyboards: [{ idempotency_key: 'unread-ledger', body: createBody }] })).toMatchObject({
      returned: 0, errors: 1, results: [{ status: 'error', outcome: 'unknown', record_id: null, response_sha256: null,
        ledger_error: 'ledger service disconnected', error: 'Storyboard creation failed' }],
    })
    expect(calls).toEqual([])
  })

  it.each([{ scriptId: 2709 }, { storyboardName: '' }, { sortOrder: -1 }, { sortOrder: 0.5 },
    { modelConfig: [] }, { modelConfig: null }, { modelConfig: { prompt: '' } }, { modelConfig: { prompt: 12 } }])
  ('preflights invalid batch creation fields without writing %j', async (overrides) => {
    const { client, calls } = stubClient(() => 1)
    await expect(storyboardMethod(client, ledger, { method: 'create_batch', script_id: 2708,
      storyboards: [{ idempotency_key: 'bad-create', body: { ...createBody, ...overrides } }] })).rejects.toThrow()
    expect(calls).toEqual([])
    expect(await ledger.records()).toEqual([])
  })

  it('refuses duplicate batch keys, episode names and conflicting body sources', async () => {
    const { client, calls } = stubClient(() => 1)
    for (const storyboards of [[],
      [{ idempotency_key: 'same', body: createBody }, { idempotency_key: 'same', body: { ...createBody, storyboardName: 'P2' } }],
      [{ idempotency_key: 'first', body: createBody }, { idempotency_key: 'second', body: createBody }],
      [{ idempotency_key: 'both', body: createBody, body_path: join(root, 'unused') }],
      [{ idempotency_key: 'neither' }]]) {
      await expect(storyboardMethod(client, ledger, { method: 'create_batch', script_id: 2708, storyboards })).rejects.toThrow()
    }
    expect(calls).toEqual([])
  })

  it('prepares batch bodies from files and isolates ledger conflicts per item', async () => {
    await writeFile(join(root, 'project_config.json'), JSON.stringify({ jubian_script_id: 2708 }))
    const bodyPath = join(root, 'batch-body.json')
    await writeFile(bodyPath, JSON.stringify(createBody))
    await ledger.begin({ idempotencyKey: 'conflict', method: 'asset_register', requestSha256: 'sha256:other' })
    const { client, calls } = stubClient(({ method }) => method === 'GET' ? { rows: [], total: 0 } : 1)
    // A relative body_path names the file in the Session working directory.
    const result = await storyboardMethod(client, ledger, { method: 'create_batch', script_id: 2708, project_dir: root,
      storyboards: [{ idempotency_key: 'file-create', body_path: 'batch-body.json' },
        { idempotency_key: 'conflict', body: { ...createBody, storyboardName: 'P2' } }] }, { sessionDirectory: root })
    expect(result).toMatchObject({ total: 2, returned: 1, errors: 1,
      results: [expect.objectContaining({ status: 'returned' }),
        expect.objectContaining({ status: 'error', outcome: 'not_sent', record_id: null })] })
    expect(calls.map(call => call.method)).toEqual(['GET', 'POST'])
    expect(calls[1]?.body).toMatchObject({ ...createBody, isGenerate: 0 })
  })

  it('numbers the records of a concurrent batch in item order even when a later item reaches the ledger first', async () => {
    const { client } = stubClient(({ method }) => method === 'GET' ? { rows: [], total: 0 } : 1)
    const find = ledger.find.bind(ledger)
    // The first item's ledger read is the slow one, so the second item reaches its ledger write first.
    const slow = vi.spyOn(ledger, 'find').mockImplementation(async (key: string) => {
      if (key === 'order-p1') await new Promise<void>((resolve) => { setTimeout(resolve, 40) })
      return find(key)
    })
    onTestFinished(() => { slow.mockRestore() })
    await storyboardMethod(client, ledger, { method: 'create_batch', script_id: 2708,
      storyboards: [{ idempotency_key: 'order-p1', body: createBody },
        { idempotency_key: 'order-p2', body: { ...createBody, storyboardName: 'P2', sortOrder: 1 } }] },
    { storyboardBatch: { concurrency: 2, maxItems: 10 } })
    const number = (record: { record_id: string } | undefined) => Number.parseInt(record?.record_id.split('_').at(-1) ?? '', 36)
    const first = number(await ledger.find('order-p1')), second = number(await ledger.find('order-p2'))
    expect(second).toBe(first + 1)
  })

  it('reports each failed batch item from its ledger intent', async () => {
    const card = { ...createBody, storyboardName: 'EP09-P2', sortOrder: 1 }
    const created = { id: 77, scriptId: 2708, episodeId: 9, storyboardName: card.storyboardName, sortOrder: 1,
      modelConfig: JSON.stringify(card.modelConfig) }
    let posted = false
    const { client, calls } = stubClient(({ method, path }) => {
      if (method === 'POST') { posted = true; return new Response(JSON.stringify({ code: 401, msg: 'provider detail text' }), { status: 200 }) }
      if (path.includes('/list?')) return posted ? { rows: [created], total: 1 } : { rows: [], total: 0 }
      return { ...created, isGenerate: 1, storyboardMaterialList: [] }
    })
    const begin = vi.spyOn(ledger, 'beginChecked').mockRejectedValueOnce(new Error('Ledger unavailable'))
    onTestFinished(() => { begin.mockRestore() })
    const result = await storyboardMethod(client, ledger, { method: 'create_batch', script_id: 2708,
      storyboards: [{ idempotency_key: 'never-sent', body: createBody }, { idempotency_key: 'timed-out', body: card }] },
    { storyboardBatch: { concurrency: 1, maxItems: 10 } })
    const [unsent, submitted] = result.results as Record<string, unknown>[]
    expect(unsent).toMatchObject({ index: 0, idempotency_key: 'never-sent', status: 'error',
      outcome: 'not_sent', record_id: null, response_sha256: null, error: 'Ledger unavailable' })
    const record = await ledger.find('timed-out')
    expect(record).toMatchObject({ outcome: 'unknown' })
    expect(String(record?.response_sha256)).toMatch(/^sha256:/u)
    expect(submitted).toMatchObject({ index: 1, idempotency_key: 'timed-out', status: 'error',
      outcome: 'unknown', record_id: record?.record_id, response_sha256: record?.response_sha256 })
    expect(result).toMatchObject({ total: 2, returned: 0, errors: 2 })
    expect(JSON.stringify(result.results)).not.toContain('provider detail text')
    expect(calls.filter(call => call.method === 'POST')).toHaveLength(1)
  })

  it.each(['{', 'null', '[]'])('refuses unreadable creation body files %s', async (contents) => {
    const bodyPath = join(root, 'bad-body.json')
    await writeFile(bodyPath, contents)
    const { client, calls } = stubClient(() => 1)
    await expect(storyboardMethod(client, ledger, { method: 'create', idempotency_key: 'bad-file', body_path: bodyPath }))
      .rejects.toThrow()
    expect(calls).toEqual([])
  })

  it('refuses a direct creation with conflicting sources and unsupported methods', async () => {
    const { client, calls } = stubClient(() => null)
    await expect(storyboardMethod(client, ledger, { method: 'create', idempotency_key: 'both', body: createBody,
      body_path: join(root, 'unused') })).rejects.toThrow()
    await expect(storyboardMethod(client, ledger, { method: 'models' })).rejects.toThrow()
    expect(calls).toEqual([])
  })
  it('directs changes to existing identities to editing instead of creating another card', async () => {
    const { calls, client } = stubClient(() => null)
    const body = { id: 916953, scriptId: 2708, episodeId: 9, storyboardName: 'EP01-P1', sortOrder: 1,
      modelConfig: { prompt: '已有镜头的改动', duration: 9 } }
    await expect(storyboardMethod(client, ledger, { method: 'create', body, idempotency_key: 'not-new' }))
      .rejects.toThrow('edit_preview')
    await expect(storyboardMethod(client, ledger, { method: 'create_batch', script_id: 2708,
      storyboards: [{ body, idempotency_key: 'not-new-batch' }] })).rejects.toThrow('edit_preview')
    expect(calls).toEqual([])
    expect(await ledger.records()).toEqual([])
  })
  it.each(['unique', 'duplicate', 'unknown-episode', 'different', 'malformed', 'missing', 'unavailable', 'cancelled'] as const)(
    'reads back a timed-out creation from its original batch with %s evidence without another write', async (scenario) => {
      const body = { ...createBody, storyboardName: 'EP01-P2', sortOrder: 1 }
      const match = { id: 42, ...body }
      const first = { id: 41, ...createBody }
      const rows = [first, ...(scenario === 'missing' ? [] : [match]),
        ...(scenario === 'duplicate' || scenario === 'unknown-episode'
          ? [{ ...match, id: 43, episodeId: scenario === 'unknown-episode' ? null : match.episodeId }] : [])]
      const controller = new AbortController()
      let posted = false
      const { client, calls } = stubClient(({ method, path, body: request }) => {
        if (method === 'POST') {
          posted = true
          if (request?.storyboardName === body.storyboardName) {
            if (scenario === 'cancelled') controller.abort()
            throw new Error('response lost after creation')
          }
          return first.id
        }
        if (path.includes('/list?')) return posted ? { rows, total: rows.length + Number(scenario === 'unavailable') } : { rows: [], total: 0 }
        const found = path.endsWith('/41') ? first : match
        const savedConfig = scenario === 'different' ? { prompt: 'A different card' } : found.modelConfig
        return { ...found, isGenerate: 1, storyboardMaterialList: [],
          modelConfig: scenario === 'malformed' ? null : JSON.stringify(savedConfig) }
      })
      const args: MethodArgs = { method: 'create_batch', script_id: 2708,
        storyboards: [{ body: createBody, idempotency_key: 'first-card' }, { body, idempotency_key: 'timed-out-card' }] }
      const result = await storyboardMethod(client, ledger, args, { signal: controller.signal })
      const reasons = { duplicate: 'multiple_matching_cards', 'unknown-episode': 'matching_card_episode_unknown',
        different: 'card_details_differ', malformed: 'readback_unavailable:Missing saved card configuration',
        missing: 'matching_card_not_visible', unavailable: 'readback_unavailable:Duplicate or invalid project inventory identity',
        cancelled: 'readback_cancelled' }
      expect(result).toMatchObject({ total: 2, returned: 1, errors: 1,
        verified_existing: Number(scenario === 'unique'), reconcile_required: Number(scenario !== 'unique'),
        results: [{ storyboard_id: 41 }, {
          index: 1, script_id: 2708, episode_id: 9, sort_order: 1, idempotency_key: 'timed-out-card',
          status: 'error', reconciliation: scenario === 'unique'
            ? { status: 'verified_matching_card', storyboard_id: 42 }
            : { status: 'reconcile_required', storyboard_id: null, reason: reasons[scenario] },
        }] })
      const proof = await ledger.records()
      expect(proof).toContainEqual(expect.objectContaining({ idempotency_key: 'timed-out-card', outcome: 'unknown' }))
      if (scenario === 'unique') {
        expect(await storyboardMethod(client, ledger, args)).toMatchObject({ results: [
          { replayed: true, storyboard_id: 41, reconciliation: { storyboard_id: 41 } },
          { replayed: true, storyboard_id: 42, reconciliation: { storyboard_id: 42 } },
        ] })
        expect(await ledger.records()).toEqual(proof)
      }
      expect(calls.filter(call => call.method === 'POST')).toHaveLength(2)
      expect(calls.some(call => call.method === 'PUT')).toBe(false)
    })

  it('submits prepared storyboard bodies concurrently and keeps replay keys per item', async () => {
    let active = 0
    let peak = 0
    let posted = 0
    let release: (() => void) | undefined
    const { client, calls } = stubClient(async ({ method }) => {
      if (method === 'GET') return { rows: [], total: 0 }
      active++; peak = Math.max(peak, active)
      if (active === 2) { release?.(); release = undefined }
      else await new Promise<void>((resolve) => { release = resolve })
      active--; return 100 + posted++
    })
    const args: MethodArgs = { method: 'create_batch', script_id: 2708,
      storyboards: Array.from({ length: 4 }, (_, i) => ({ idempotency_key: `board-${i}`,
        body: { scriptId: 2708, episodeId: 9, storyboardName: `EP01-P${i + 1}`, sortOrder: i,
          modelConfig: JSON.stringify({ prompt: '@[主角](lead) 走进房间', duration: 8 }) } })) }
    const deps = { storyboardBatch: { concurrency: 2, maxItems: 10 } }
    const result = await storyboardMethod(client, ledger, args, deps)
    expect(peak).toBe(2)
    expect(result).toMatchObject({ total: 4, returned: 4, errors: 0 })
    expect(calls.map(call => call.method)).toEqual(['GET', 'POST', 'POST', 'POST', 'POST'])
    expect(calls.filter(call => call.method === 'POST').every(call => call.body?.isGenerate === 0)).toBe(true)
    await storyboardMethod(client, ledger, args, deps)
    expect(calls.filter(call => call.method === 'POST')).toHaveLength(4)
    expect(calls.filter(call => call.method === 'GET')).toHaveLength(2)
  })

  it.each([
    ['EP09-P2', 'episode 9 「EP09-P2」 (next free: EP09-P4)'],
    ['开场', 'episode 9 「开场」'],
  ])('refuses a new card named like an existing card in its episode: %s', async (name, named) => {
    const existing = [{ id: 31, episodeId: 9, storyboardName: name }, { id: 32, episodeId: 9, storyboardName: 'EP09-P3' },
      { id: 33, episodeId: 10, storyboardName: 'EP09-P7' }, { id: 34, episodeId: 9, storyboardName: 'EP09-Px' },
      { id: 35, episodeId: 9, storyboardName: '片头' }]
      .map(row => ({ ...row, scriptId: 2708 }))
    const { client, calls } = stubClient(() => ({ rows: existing, total: existing.length }))
    await expect(storyboardMethod(client, ledger, { method: 'create_batch', script_id: 2708, storyboards: [
      { idempotency_key: 'clash', body: { ...createBody, storyboardName: name } },
      { idempotency_key: 'other-episode', body: { ...createBody, episodeId: 11, storyboardName: name } }] }))
      .rejects.toThrow(`Storyboard name already used in its episode: ${named}; choose an unused name`)
    expect(calls.map(call => call.method)).toEqual(['GET'])
    expect(await ledger.records()).toEqual([])
  })

  it('checks every create body before writing any storyboard', async () => {
    const { client, calls } = stubClient(() => 1)
    await expect(storyboardMethod(client, ledger, { method: 'create_batch', script_id: 2708,
      storyboards: [0, 1].map(i => ({ idempotency_key: `bad-${i}`, body: {
        scriptId: 2708, episodeId: 9, storyboardName: `P${i}`, sortOrder: i,
        modelConfig: JSON.stringify(i ? {} : { prompt: 'ready' }) } })) }))
      .rejects.toThrow('modelConfig.prompt')
    expect(calls).toEqual([])
    expect(await ledger.records()).toEqual([])
  })

  it.each([[1, 611, 611], [2, 101, 101], [7, 100, 11], [8, 100, 0]])(
    'preserves storyboard window %i at size %i when the provider caps large replies', async (num, size, count) => {
      const { client, calls } = stubClient(({ path }) => {
        const query = new URL(path).searchParams
        const width = Number(query.get('pageSize')), start = (Number(query.get('pageNum')) - 1) * width
        if (width > 20) return new Response('x'.repeat(2097153))
        return { total: 611, rows: Array.from({ length: Math.min(width, 611 - start) }, (_, index) =>
          ({ id: start + index + 1, scriptId: 2708 })) }
      })
      const result = await storyboardMethod(client, ledger, { method: 'list', script_id: 2708, page_num: num, page_size: size })
      expect(result).toMatchObject({ page_num: num, page_size: size, storyboards: { total: 611,
        rows: Array.from({ length: count }, (_, index) => ({ storyboard_id: (num - 1) * size + index + 1 })) } })
      expect(calls.every(call => call.method === 'GET')).toBe(true)
    })

  it.each(['repeat', 'missing', 'changed'])('does not report incomplete storyboard pages as missing cards: %s', async (mode) => {
    const { client } = stubClient(({ path }) => {
      const first = new URL(path).searchParams.get('pageNum') === '1'
      return { total: !first && mode === 'changed' ? 201 : 200,
        rows: Array.from({ length: !first && mode === 'missing' ? 0 : 100 }, (_, index) =>
          ({ id: index + (first || mode === 'repeat' ? 1 : 101), scriptId: 2708 })) }
    })
    await expect(storyboardMethod(client, ledger, { method: 'list', script_id: 2708, page_size: 200 }))
      .rejects.toThrow('补建')
  })

  it('rejects unsafe offsets before listing and keeps an omitted total unknown', async () => {
    const { client, calls } = stubClient(() => ({ rows: [{ id: 17, scriptId: 2708 }] }))
    const input = { method: 'list', script_id: 2708, page_size: 100 }
    await expect(storyboardMethod(client, ledger, { ...input, page_num: Number.MAX_SAFE_INTEGER }))
      .rejects.toMatchObject({ code: 'INVALID_ARGUMENT' })
    expect(calls).toHaveLength(0)
    expect(await storyboardMethod(client, ledger, input)).toMatchObject({
      storyboards: { total: null, rows: [{ storyboard_id: 17 }] },
    })
    expect(calls).toHaveLength(1)
  })

  it('does not retry a contract error without an explicit response limit', async () => {
    const { client } = stubClient(() => ({ rows: [] }))
    const error = new JubianError('CONTRACT_CHANGED')
    const request = vi.spyOn(client, 'request').mockRejectedValue(error)
    await expect(storyboardMethod(client, ledger, { method: 'list', script_id: 2708, page_size: 100 }))
      .rejects.toBe(error)
    expect(request).toHaveBeenCalledTimes(1)
  })

  it('lists an empty project without model settings, local project files or writes', async () => {
    const { client, calls } = stubClient(() => ({ rows: [], total: 0 }))
    expect(await storyboardMethod(client, ledger, { method: 'list', script_id: 2708 }))
      .toMatchObject({ storyboards: { rows: [], total: 0 }, page_num: 1 })
    expect(calls).toHaveLength(1)
    expect(calls[0]).toMatchObject({ method: 'GET' })
    expect(calls[0]!.path).toContain('/aigc/storyboard/list?scriptId=2708&pageNum=1&pageSize=20')
    expect(await ledger.records()).toEqual([])
  })

  it('reads the snapshot with the requested identity', async () => {
    const { client, calls } = stubClient(() => STORYBOARD)
    const result = await storyboardMethod(client, ledger, { method: 'get', storyboard_id: 916953 })
    expect(calls[0]!.path.endsWith('/aigc/storyboard/916953')).toBe(true)
    expect((result.storyboard as { content_duration_ms: number }).content_duration_ms).toBe(7000)
  })

  it('reports an absent card instead of a contract refusal', async () => {
    const { client, calls } = stubClient(() => null)
    const absent = await storyboardMethod(client, ledger, { method: 'get', storyboard_id: 916953 })
    expect(absent).toMatchObject({ storyboard: null, storyboard_id: 916953, status: 'absent' })
    expect(String(absent.next)).toContain('list')
    expect(calls).toHaveLength(1)
    expect(calls[0]?.method).toBe('GET')
    expect(calls[0]?.path).toContain('/aigc/storyboard/916953')
    expect(await ledger.records()).toEqual([])
  })

  it('refuses a card from another project and keeps the requested one readable', async () => {
    const { client, calls } = stubClient(() => STORYBOARD)
    expect(await storyboardMethod(client, ledger, { method: 'get', storyboard_id: 916953, script_id: 2709 }))
      .toMatchObject({ storyboard: null, storyboard_id: 916953, status: 'project_mismatch',
        script_id: 2709, actual_script_id: 2708 })
    expect(calls).toHaveLength(1)
    await expect(storyboardMethod(client, ledger, { method: 'get', storyboard_id: 916953, script_id: 0 }))
      .rejects.toMatchObject({ code: 'CONTRACT_CHANGED' })
    expect(calls).toHaveLength(1)
    expect(await storyboardMethod(client, ledger, { method: 'get', storyboard_id: 916953, script_id: 2708 }))
      .toMatchObject({ storyboard: { storyboard_id: 916953, script_id: 2708 } })
    expect(calls).toHaveLength(2)
  })

  it('creates from a frozen JSON body file', async () => {
    const bodyPath = join(root, 'storyboard.json')
    await writeFile(bodyPath, JSON.stringify({ scriptId: 2708, episodeCount: 4, isGenerate: 0 }))
    const { client, calls } = stubClient(() => 1572762)
    await storyboardMethod(client, ledger, { method: 'create', idempotency_key: 'k-file', body_path: bodyPath })
    expect(calls[0]).toMatchObject({ method: 'POST', body: { scriptId: 2708, episodeCount: 4, isGenerate: 0 } })
  })

  it('reads a relative body_path from the Session working directory, and refuses one without a Session', async () => {
    await mkdir(join(root, 'bodies'), { recursive: true })
    await writeFile(join(root, 'bodies', 'storyboard.json'), JSON.stringify({ scriptId: 2708, episodeCount: 4, isGenerate: 0 }))
    const { client, calls } = stubClient(() => 1572762)
    await storyboardMethod(client, ledger, { method: 'create', idempotency_key: 'k-relative', body_path: 'bodies/storyboard.json' },
      { sessionDirectory: root })
    expect(calls[0]).toMatchObject({ method: 'POST', body: { scriptId: 2708, episodeCount: 4 } })
    await expect(storyboardMethod(client, ledger, { method: 'create', idempotency_key: 'k-no-session', body_path: 'bodies/storyboard.json' }))
      .rejects.toThrow('body_path is a relative path and this call has no Session working directory')
    await expect(storyboardMethod(client, ledger, { method: 'create_batch', script_id: 2708,
      storyboards: [{ idempotency_key: 'batch-no-session', body_path: 'bodies/storyboard.json' }] }))
      .rejects.toThrow('storyboards[0].body_path is a relative path')
    expect(calls).toHaveLength(1)
  })

  it.each(['inline', 'file'])('creates without generation even when the %s input requests it', async (mode) => {
    const body = { scriptId: 2708, episodeCount: 4, isGenerate: 1, content: 'preserve this prompt' }
    const bodyPath = join(root, 'requested-generation.json')
    await writeFile(bodyPath, JSON.stringify(body))
    const { client, calls } = stubClient(() => 1572762)
    await storyboardMethod(client, ledger, { method: 'create', idempotency_key: `free-${mode}`,
      ...(mode === 'file' ? { body_path: bodyPath } : { body }) })
    expect(calls).toHaveLength(1)
    expect(calls[0]).toMatchObject({ method: 'POST', body: { ...body, isGenerate: 0 } })
    expect(body.isGenerate).toBe(1)
  })

  it('says in both creation results that a new card reads back isGenerate=1 although creation sent 0', async () => {
    // 2026-12-03 feedback: a card created with isGenerate=0 read back 1. The provider stores 1 on every card.
    const { client, calls } = stubClient(({ method }) => method === 'GET' ? { rows: [], total: 0 } : 25)
    const single = await storyboardMethod(client, ledger, { method: 'create', idempotency_key: 'flag-single', body: createBody })
    const batch = await storyboardMethod(client, ledger, { method: 'create_batch', script_id: 2708,
      storyboards: [{ idempotency_key: 'flag-batch', body: { ...createBody, storyboardName: 'P2', sortOrder: 1 } }] })
    expect(single).toMatchObject({ outcome: 'accepted', data: 25, next: STORED_GENERATION_FLAG_NOTE })
    expect(batch).toMatchObject({ returned: 1 })
    expect((batch as { next: string }).next.endsWith(STORED_GENERATION_FLAG_NOTE)).toBe(true)
    expect(STORED_GENERATION_FLAG_NOTE).toContain('创建时提交的 0 读回也是 1')
    expect(calls.filter(call => call.method === 'POST').map(call => call.body?.isGenerate)).toEqual([0, 0])
  })

  it('saves with generation disabled', async () => {
    const save = stubClient(() => STORYBOARD)
    await storyboardMethod(save.client, ledger, { method: 'save', idempotency_key: 'k-3', storyboard_id: 916953 })
    expect(save.calls[1]!.method).toBe('PUT')
    expect(save.calls[1]!.body!.isGenerate).toBe(0)
  })

  it('requires a bound project before generate can prepare without a paid key', async () => {
    await rm(join(root, 'authorization.json'))
    const { client, calls } = stubClient(() => STORYBOARD)
    await expect(storyboardMethod(client, ledger, { method: 'generate',
      storyboard_id: 916953, content_duration_ms: 7000 })).rejects.toMatchObject({
      code: 'INVALID_ARGUMENT', detail: 'project_dir',
    })
    expect(calls).toEqual([])
    expect(await ledger.records()).toEqual([])
  })

  it('requires a storyboard before generate can prepare', async () => {
    const { client, calls } = stubClient(() => STORYBOARD)
    await expect(storyboardMethod(client, ledger, { method: 'generate', project_dir: root }))
      .rejects.toMatchObject({ code: 'INVALID_ARGUMENT', detail: 'storyboard_id' })
    expect(calls).toEqual([])
  })

  it('compiles the erasure body without another catalogue read when a caller estimate exists', async () => {
    const { client, calls } = stubClient(request => request.path.includes('sub/list')
      ? { total: 1, rows: [{ id: 972949, aigcVideoTaskId: 428322, taskStatus: 'succeeded', duration: 13,
        modelId: 'doubao-seedance-2-0-260128', resolution: '720p',
        resultList: [{ taskType: 1, hdCount: 0, lastTaskType: 1,
          tosVideoUrl: 'https://jubian-aigc.tos-cn-beijing.volces.com/prod/media/v.mp4' }] }] }
      : { id: 428322, taskType: 1, taskStatus: 'succeeded', episodeId: 46734, episodeCount: 1,
        taskName: 'null-第1集' })
    const result = await storyboardMethod(client, ledger, { method: 'erase_subtitle', idempotency_key: 'k-6',
      task_id: 428322, script_id: 2708, model_id: 'quzimuToB', video_width: 720, video_height: 1280,
      estimated_cost_cny: '1.00', estimate_basis: 'Offline body fixture' })
    expect(result.next).toContain('subtitle_erased=true')
    expect(result.next).not.toContain('last_task_type=10')
    // Two reads then one submit — the selectors are pinned, so no catalogue call.
    expect(calls.length).toBe(3)
    expect(calls.some(call => call.path.includes('getSelectList'))).toBe(false)
    expect(calls[2]!.path.endsWith('/aigc/storyboard/subtitleEraser')).toBe(true)
    expect(calls[2]!.body).toMatchObject({ taskType: 10, standardId: 26, platformId: 'YU_DIAN',
      modelId: 'quzimuToB', videoStandardId: null,
      episodeId: 46734, episodeCount: 1, firstResultId: 972949, duration: 13,
      zimuLeft: 0, zimuTop: 570, zimuWidth: 719, zimuHeight: 720,
      videoWidth: 720, videoHeight: 1280 })
    expect(result.next).not.toContain('回放')
    // The same key replays the first submission and says how a failed erasure is tried again.
    const replayed = await storyboardMethod(client, ledger, { method: 'erase_subtitle', idempotency_key: 'k-6',
      task_id: 428322, script_id: 2708, model_id: 'quzimuToB', video_width: 720, video_height: 1280,
      estimated_cost_cny: '1.00', estimate_basis: 'Offline body fixture' })
    expect(replayed).toMatchObject({ replayed: true })
    expect(replayed.next).toContain('用一个新的 idempotency_key 重新提交，erasure_fallback_for_key 填这个 key、resubmit_basis 填用户要求重交的原话')
    expect(replayed.next).toContain('task_type=10、parent_result_id')
    expect(calls.length).toBe(3)
  })

  it('reads the project from the task row, so erase_subtitle needs no script_id', async () => {
    // Regression: the description promised "task_id and the frame size" while the
    // body demanded script_id, so a caller following the description failed with a
    // bare CONTRACT_CHANGED and no request ever left.
    const { client, calls } = stubClient(request => request.path.includes('sub/list')
      ? { total: 1, rows: [{ id: 972949, aigcVideoTaskId: 428322, taskStatus: 'succeeded', duration: 13,
        modelId: 'doubao-seedance-2-0-260128', resolution: '720p',
        resultList: [{ taskType: 1, hdCount: 0, lastTaskType: 1,
          tosVideoUrl: 'https://jubian-aigc.tos-cn-beijing.volces.com/prod/media/v.mp4' }] }] }
      : { id: 428322, taskType: 1, taskStatus: 'succeeded', scriptId: 2708, episodeId: 46734,
        episodeCount: 1, taskName: 'null-第1集' })
    await storyboardMethod(client, ledger, { method: 'erase_subtitle', idempotency_key: 'k-6b',
      task_id: 428322, model_id: 'quzimuToB', video_width: 720, video_height: 1280,
      estimated_cost_cny: '1.00', estimate_basis: 'Offline identity fixture' })
    expect(calls.length).toBe(3)
    expect(calls[2]!.path.endsWith('/aigc/storyboard/subtitleEraser')).toBe(true)
    expect(calls[2]!.body).toMatchObject({ scriptId: 2708 })
  })

  it('uses an explicit subtitle rectangle and task fallback name for a nameless parent', async () => {
    const { client, calls } = stubClient(request => request.path.includes('sub/list')
      ? { total: 1, rows: [{ id: 99, duration: 8, resultList: [{ tosVideoUrl: 'https://example.test/source.mp4' }] }] }
      : { id: 42, scriptId: 2708, episodeId: 1 })
    expect(await storyboardMethod(client, ledger, { method: 'erase_subtitle', idempotency_key: 'explicit-subtitle-box',
      task_id: 42, model_id: 'quzimuToB', video_width: 1280, video_height: 720,
      estimated_cost_cny: '1.00', estimate_basis: 'Offline rectangle fixture',
      subtitle_box: { zimuLeft: 0, zimuTop: 600, zimuWidth: 1279, zimuHeight: 100 } }))
      .toMatchObject({ outcome: 'accepted' })
    expect(calls[2]?.body).toMatchObject({ taskName: 'task-42-去字幕',
      zimuLeft: 0, zimuTop: 600, zimuWidth: 1279, zimuHeight: 100 })
    expect(calls.map(call => call.method)).toEqual(['GET', 'POST', 'POST'])
  })

  it('refuses an erasure with no model rather than defaulting to one', async () => {
    const { client, calls } = stubClient(request => request.path.includes('sub/list')
      ? { total: 1, rows: [{ id: 972949, aigcVideoTaskId: 428322, taskStatus: 'succeeded', duration: 13,
        modelId: 'doubao-seedance-2-0-260128', resolution: '720p',
        resultList: [{ taskType: 1, hdCount: 0, lastTaskType: 1,
          tosVideoUrl: 'https://jubian-aigc.tos-cn-beijing.volces.com/prod/media/v.mp4' }] }] }
      : { id: 428322, taskType: 1, taskStatus: 'succeeded', scriptId: 2708, episodeId: 46734,
        episodeCount: 1, taskName: 'null-第1集' })
    await expect(storyboardMethod(client, ledger, { method: 'erase_subtitle', idempotency_key: 'k-6c',
      task_id: 428322, video_width: 720, video_height: 1280 })).rejects.toThrow(/model_id/)
    expect(calls.some(call => call.path.includes('subtitleEraser'))).toBe(false)
  })
})

describe('required arguments', () => {
  it.each([{ storyboardBatchConcurrency: 0 }, { storyboardBatchConcurrency: 9 },
    { storyboardBatchConcurrency: 1.5 }, { storyboardBatchMaxItems: 0 }, { storyboardBatchMaxItems: 1001 }])
  ('rejects invalid storyboard batch limits %j', (config) => {
    expect(() => resolveStoryboardBatchOptions(config)).toThrow('storyboardBatchConcurrency')
  })

  it('resolves explicit storyboard batch limits', () => {
    expect(resolveStoryboardBatchOptions({ storyboardBatchConcurrency: 2, storyboardBatchMaxItems: 8 }))
      .toEqual({ concurrency: 2, maxItems: 8 })
  })
  it('names the missing argument and lets nothing reach the transport', () => {
    // The schema is one object per tool, so it cannot say "required for this
    // method only"; this check is what turns that into an actionable failure.
    expect(() => {
      requireArguments('jubian_storyboard',
        { method: 'erase_subtitle', task_id: 1, model_id: 'quzimuToB', video_width: 720 })
    }).toThrow(/jubian_storyboard erase_subtitle requires video_height/)
    expect(() => {
      requireArguments('jubian_catalog', { method: 'script' })
    }).toThrow(/jubian_catalog script requires script_id/)
  })

  it('accepts a method whose derived arguments are absent from the call', () => {
    expect(() => {
      requireArguments('jubian_storyboard',
        { method: 'erase_subtitle', task_id: 1, model_id: 'quzimuToB', video_width: 720, video_height: 1280 })
    }).not.toThrow()
    expect(() => {
      requireArguments('jubian_video', { method: 'upscale', task_id: 1 })
    }).not.toThrow()
  })
})

describe('jubian_media', () => {
  it.each([
    ['video', 'clip.mp4', '000000106674797069736f6d00000000'],
    ['image', 'cover.png', '89504e470d0a1a0a'],
  ] as const)('allows a single slow %s transfer beyond one minute', async (kind, filename, header) => {
    // Resolve the transport at a simulated 65 seconds without sleeping or scheduling a real timer.
    const deadline = vi.spyOn(AbortSignal, 'timeout').mockImplementation(ms =>
      ms <= 65_000 ? AbortSignal.abort() : new AbortController().signal)
    onTestFinished(() => { deadline.mockRestore() })
    const bytes = Buffer.from(header, 'hex')
    const transport = vi.spyOn(globalThis, 'fetch').mockImplementation(async (_url, init) => {
      init?.signal?.throwIfAborted()
      return new Response(bytes)
    })
    onTestFinished(() => { transport.mockRestore() })
    const output_path = join(root, filename)
    const result = await mediaMethod({ method: 'download', media_kind: kind, output_path,
      media_url: `https://jubian-aigc.tos-cn-beijing.volces.com/${filename}` }, new AbortController().signal)
    expect(deadline).toHaveBeenCalledWith(300_000)
    expect(transport).toHaveBeenCalledTimes(1)
    expect(await readFile(output_path)).toEqual(bytes)
    expect(result.download_receipt_path !== undefined).toBe(kind === 'video')
  })

  it.each([
    [false, 'headers'], [false, 'body'], [true, 'headers'], [true, 'body'],
  ] as const)('propagates caller cancellation with resume=%s during %s', async (resume, phase) => {
    const caller = new AbortController()
    const reason = new Error('caller cancelled download')
    const transport = vi.spyOn(globalThis, 'fetch').mockImplementation(async (_input, init) => {
      const signal = init?.signal
      if (!signal) throw new Error('Missing transfer signal')
      if (phase === 'headers') {
        caller.abort(reason)
        signal.throwIfAborted()
        throw new Error('Transfer ignored cancellation')
      }
      return new Response(new ReadableStream<Uint8Array>({
        start(controller) {
          signal.addEventListener('abort', () => { controller.error(new Error('stream interrupted')) }, { once: true })
          controller.enqueue(new Uint8Array([1]))
        },
        pull() { caller.abort(reason) },
      }))
    })
    onTestFinished(() => { transport.mockRestore() })
    const before = await readdir(root)
    await expect(mediaMethod({ method: 'download', media_kind: 'video', resume,
      media_url: 'https://jubian-aigc.tos-cn-beijing.volces.com/fixture.mp4', output_path: join(root, 'fresh.mp4') }, caller.signal))
      .rejects.toBe(reason)
    expect(transport).toHaveBeenCalledTimes(1)
    expect(await readdir(root)).toEqual(before)
  })

  it('keeps a tool-issued receipt for video downloads unless resume is explicitly false', async () => {
    const bytes = Buffer.from('000000106674797069736f6d00000000', 'hex')
    const transport = vi.spyOn(globalThis, 'fetch').mockImplementation(async () => new Response(bytes))
    try {
      const media_url = 'https://jubian-aigc.tos-cn-beijing.volces.com/default-receipt.mp4?signature=fixture'
      const sourceHash = createHash('sha256').update(media_url).digest('hex')
      const target = join(root, 'default.mp4')
      const first = await mediaMethod({ method: 'download', media_kind: 'video', media_url, output_path: target })
      expect(first).toMatchObject({ path: target, reused: false, source_sha256: sourceHash,
        download_receipt_path: `${target}.jubian-video-${sourceHash.slice(0, 16)}.json` })
      expect(JSON.parse(await readFile(String(first.download_receipt_path), 'utf8'))).toMatchObject({ path: target, sha256: first.sha256 })
      expect(await mediaMethod({ method: 'download', media_kind: 'video', media_url, output_path: target })).toMatchObject({ reused: true })

      const plain = join(root, 'plain.mp4')
      const overwritten = await mediaMethod({ method: 'download', media_kind: 'video', media_url, output_path: plain, resume: false },
        new AbortController().signal)
      expect(overwritten).not.toHaveProperty('download_receipt_path')
      expect(await readFile(plain)).toEqual(bytes)
    } finally { transport.mockRestore() }
  })

  it('saves a relative output_path in the Session working directory, and refuses one without a Session before downloading', async () => {
    const bytes = Buffer.from('000000106674797069736f6d00000000', 'hex')
    const transport = vi.spyOn(globalThis, 'fetch').mockImplementation(async () => new Response(bytes))
    try {
      const media_url = 'https://jubian-aigc.tos-cn-beijing.volces.com/relative.mp4?signature=fixture'
      const saved = await mediaMethod({ method: 'download', media_kind: 'video', media_url, output_path: 'clips/ep1.mp4' },
        new AbortController().signal, root)
      expect(saved).toMatchObject({ path: join(root, 'clips', 'ep1.mp4'), reused: false })
      expect(await readFile(join(root, 'clips', 'ep1.mp4'))).toEqual(bytes)
      await expect(mediaMethod({ method: 'download', media_kind: 'video', media_url, output_path: 'clips/ep2.mp4' }))
        .rejects.toThrow('output_path is a relative path and this call has no Session working directory')
      expect(transport).toHaveBeenCalledTimes(1)
    } finally { transport.mockRestore() }
  })

  it('reuses a receipt after restart and preserves a same-length file that has changed', async () => {
    const original = Buffer.from('000000106674797069736f6d00000000', 'hex')
    const changed = Buffer.from('000000106674797069736f6d00000001', 'hex')
    const transport = vi.spyOn(globalThis, 'fetch').mockImplementation(async () => new Response(original))
    try {
      const target = join(root, 'pack.mp4')
      const args = { method: 'download', media_kind: 'video', resume: true,
        media_url: 'https://jubian-aigc.tos-cn-beijing.volces.com/verified-pack.mp4?signature=fixture', output_path: target } as const
      const first = await mediaMethod(args)
      const sourceHash = createHash('sha256').update(args.media_url).digest('hex')
      const receiptPath = `${target}.jubian-video-${sourceHash.slice(0, 16)}.json`
      expect(first).toMatchObject({ path: target, reused: false, download_receipt_path: receiptPath, source_sha256: sourceHash })
      const receipt = await readFile(receiptPath, 'utf8')
      expect(receipt).not.toContain('signature=fixture')
      expect(JSON.parse(receipt)).toMatchObject({ source_sha256: sourceHash, path: target, sha256: first.sha256 })
      expect(await mediaMethod(args)).toMatchObject({ path: target, reused: true, sha256: first.sha256,
        download_receipt_path: receiptPath, source_sha256: sourceHash })
      expect(transport).toHaveBeenCalledTimes(1)

      await writeFile(target, changed)
      const replacement = await mediaMethod(args)
      expect(replacement).toMatchObject({ reused: false, sha256: first.sha256, download_receipt_path: receiptPath })
      expect(replacement.path).not.toBe(target)
      expect(typeof replacement.path).toBe('string')
      expect(await readFile(String(replacement.path))).toEqual(original)
      expect(await readFile(target)).toEqual(changed)
      expect(await mediaMethod(args)).toMatchObject({ path: replacement.path, reused: true, download_receipt_path: receiptPath })
      expect(transport).toHaveBeenCalledTimes(2)
    } finally { transport.mockRestore() }
  })
  it.each([
    ['cover.jpg', 'cover.png', '89504e470d0a1a0a', 'image', 'image/png'],
    ['cover', 'cover.png', '89504e470d0a1a0a', 'image', 'image/png'],
    ['cover.PNG', 'cover.PNG', '89504e470d0a1a0a', 'image', 'image/png'],
    ['cover.jpg', 'cover.jpg', 'ffd8ff', 'image', 'image/jpeg'],
    ['cover.txt', 'cover.jpeg', 'ffd8ff', 'image', 'image/jpeg'],
    ['cover.jpg', 'cover.webp', '524946460000000057454250', 'image', 'image/webp'],
    ['clip.jpg', 'clip.mp4', '000000106674797069736f6d00000000', 'video', 'video/mp4'],
  ] as const)('saves %s at %s according to its downloaded header', async (requested, saved, header, kind, mediaType) => {
    const bytes = Buffer.from(header, 'hex')
    const original = globalThis.fetch
    globalThis.fetch = async () => new Response(bytes, { status: 200 })
    try {
      const result = await mediaMethod({ method: 'download', media_kind: kind,
        media_url: 'https://jubian-aigc.tos-cn-beijing.volces.com/provider.jpg', output_path: join(root, requested) })
      expect(result).toMatchObject({ path: join(root, saved), media_type: mediaType, bytes: bytes.length })
      expect(await readFile(join(root, saved))).toEqual(bytes)
      if (requested !== saved) await expect(readFile(join(root, requested))).rejects.toMatchObject({ code: 'ENOENT' })
    } finally { globalThis.fetch = original }
  })

  it('writes the downloaded bytes to disk and returns the path, never the payload', async () => {
    const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8DwHwAFAAH/q842iQAAAABJRU5ErkJggg==', 'base64')
    const original = globalThis.fetch
    globalThis.fetch = async () => new Response(png, { status: 200 })
    const target = join(root, 'nested', 'cover.png')
    try {
      const result = await mediaMethod({ method: 'media', media_kind: 'image',
        media_url: 'https://jubian-aigc.tos-cn-beijing.volces.com/a/b.png', output_path: target })
      expect(result.path).toBe(target)
      expect(result.media_type).toBe('image/png')
      expect(result.base64).toBeUndefined()
      expect((await readFile(target)).equals(png)).toBe(true)
    } finally {
      globalThis.fetch = original
      await rm(root, { recursive: true, force: true })
    }
  })
})

it('rejects the free-erasure flag on a different storyboard operation before reading or writing', async () => {
  const { client, calls } = stubClient(() => { throw new Error('Invalid operation must not reach provider') })
  await expect(storyboardMethod(client, ledger, { method: 'get', storyboard_id: 1,
    only_if_verified_free: true })).rejects.toThrow('only_if_verified_free must be a boolean for erase_subtitle')
  expect(calls).toEqual([])
})


describe('image style at the billed request', () => {
  it.each([
    { prompt: '人物设定图。', image_style: 'realistic_3d' as const },
    { prompt: '项目风格：3d 写实，人物设定图。' },
  ])('uses the declared realistic 3D style without reading the project ($prompt)', async (item) => {
    const { client, calls } = imageProvider(undefined, undefined, { id: 2708, scriptStyle: 0 })
    const result = await videoMethod(client, ledger, { method: 'image_generate', script_id: 2708,
      idempotency_key: 'declared-3d', asset_name: 'lead', asset_type: 1, ...item }, imageDeps())

    expect(result.image_style).toBe('realistic_3d')
    expect(calls.filter(call => call.path.endsWith('/aigc/script/2708'))).toEqual([])
    const writes = calls.filter(call => call.method === 'POST' && call.path.endsWith('/aigc/asset'))
    expect(writes).toHaveLength(1)
    expect(JSON.parse(String(writes[0]?.body?.modelConfig))).toMatchObject({ style: 3, prompt: item.prompt })
  })

  it('inherits a saved realistic 3D project style for an unmarked image prompt', async () => {
    const { client, calls } = imageProvider(undefined, undefined, { id: 2708, scriptStyle: 3 })
    const prompt = '人物设定图。'
    const result = await videoMethod(client, ledger, { method: 'image_generate', script_id: 2708,
      idempotency_key: 'inherited-3d', asset_name: 'lead', asset_type: 1, prompt }, imageDeps())

    expect(result.image_style).toBe('realistic_3d')
    expect(calls.filter(call => call.path.endsWith('/aigc/script/2708')).map(call => call.method)).toEqual(['GET'])
    const writes = calls.filter(call => call.method === 'POST' && call.path.endsWith('/aigc/asset'))
    expect(writes).toHaveLength(1)
    expect(JSON.parse(String(writes[0]?.body?.modelConfig))).toMatchObject({ style: 3, prompt })
  })

  it('shares one project read across a batch with inherited and explicit styles', async () => {
    const { client, calls } = imageProvider(undefined, undefined, { id: 2708, scriptStyle: 3 })
    const items = [
      { idempotency_key: 'inherited-create', asset_name: 'lead', asset_type: 1, prompt: '人物设定图。' },
      { idempotency_key: 'inherited-update', asset_name: 'scene', asset_type: 2, prompt: '场景设定图。', parent_asset_id: 77 },
      { idempotency_key: 'explicit', asset_name: 'prop', asset_type: 3, prompt: '道具设定图。', image_style: 'anime' as const },
    ]
    const batch = await videoMethod(client, ledger, {
      method: 'image_generate_batch', script_id: 2708, items,
    }, { ...imageDeps(), signal: new AbortController().signal })

    expect(batch.errors).toBe(0)
    expect(batch.results).toMatchObject([
      { image_style: 'realistic_3d' }, { image_style: 'realistic_3d' }, { image_style: 'anime' },
    ])
    expect(calls.filter(call => call.path.endsWith('/aigc/script/2708')).map(call => call.method)).toEqual(['GET'])
    const writes = calls.filter(call => call.method !== 'GET' && call.path.endsWith('/aigc/asset'))
    expect(writes).toHaveLength(3)
    expect(Object.fromEntries(writes.map((call) => {
      const config: unknown = JSON.parse(String(call.body?.modelConfig))
      return [String(call.body?.assetName), { method: call.method, config }]
    }))).toMatchObject({
      lead: { method: 'POST', config: { style: 3, prompt: '人物设定图。' } },
      scene: { method: 'PUT', config: { style: 3, prompt: '场景设定图。' } },
      prop: { method: 'POST', config: { style: 1, prompt: '道具设定图。' } },
    })
  })

  it('does not request project details for an invalid project ID', async () => {
    const { client, calls } = imageProvider()
    await expect(videoMethod(client, ledger, {
      method: 'image_generate', script_id: 0, asset_name: 'lead', asset_type: 1, prompt: '人物设定图。',
      idempotency_key: 'invalid-project',
    }, imageDeps())).rejects.toMatchObject({ code: 'INVALID_ARGUMENT' })
    expect(calls).toEqual([])
    expect(await ledger.records()).toEqual([])
  })

  it.each([
    { label: 'the wrong project ID', project: () => ({ id: 2709, scriptStyle: 3 }) },
    { label: 'an unsupported saved style', project: () => ({ id: 2708, scriptStyle: 99 }) },
    { label: 'a failed project read', project: () => new Response(null, { status: 503 }) },
  ])('refuses a single image and an entire batch with $label before writing', async ({ project }) => {
    const { client, calls } = imageProvider(undefined, undefined, project())
    const inherited = { idempotency_key: 'unverified-project', asset_name: 'lead', asset_type: 1, prompt: '人物设定图。' }
    await expect(videoMethod(client, ledger, { method: 'image_generate', script_id: 2708,
      ...inherited }, imageDeps())).rejects.toBeInstanceOf(JubianError)

    const other = imageProvider(undefined, undefined, project())
    await expect(videoMethod(other.client, ledger, { method: 'image_generate_batch', script_id: 2708,
      items: [{ idempotency_key: 'known-style', asset_name: 'prop', asset_type: 3, prompt: '道具设定图。',
        image_style: 'anime' }, inherited] }, imageDeps())).rejects.toBeInstanceOf(JubianError)
    for (const requests of [calls, other.calls]) {
      expect(requests.some(call => call.method === 'GET' && call.path.endsWith('/aigc/script/2708'))).toBe(true)
      expect(requests.filter(call => call.method === 'POST' || call.method === 'PUT')).toEqual([])
    }
    expect(await ledger.records()).toEqual([])
  })

  it.each(['accepted', 'unknown'] as const)('leaves a legacy style-zero %s image key unchanged', async (outcome) => {
    const args = { method: 'image_generate', script_id: 2708, idempotency_key: 'legacy-unmarked',
      asset_name: 'lead', asset_type: 1, prompt: '人物设定图。' } as const
    const body = buildImageRequest({ scriptId: args.script_id, assetName: args.asset_name,
      assetType: args.asset_type, prompt: args.prompt, imageStyle: 'live_action', references: [] }, IMAGE_CATALOGUE)
    await ledger.begin({ idempotencyKey: args.idempotency_key, method: 'image_generate',
      scriptId: args.script_id, requestSha256: bodyHash(body) })
    await ledger.settle(args.idempotency_key, { httpStatus: outcome === 'accepted' ? 200 : null,
      applicationCode: outcome === 'accepted' ? 200 : null, responseSha256: null, outcome })
    const records = await ledger.records()
    const { client, calls } = imageProvider(undefined, undefined, { id: 2708, scriptStyle: 3 })

    await expect(videoMethod(client, ledger, args, imageDeps())).rejects
      .toMatchObject({ code: 'CONTRACT_CHANGED', detail: 'Idempotency key belongs to a different image request' })
    expect(calls.filter(call => call.method === 'POST' || call.method === 'PUT')).toEqual([])
    expect(await ledger.records()).toEqual(records)
  })

  it.each(['风格化动画', 'stylized animation', 'stylizedanimation', '3danime', '3D 写实'])
  ('rejects a later contradictory %s batch item before catalogue reads or billing', async (medium) => {
    const { client, calls } = imageProvider()
    await expect(videoMethod(client, ledger, { method: 'image_generate_batch', script_id: 2708, items: [
      { idempotency_key: 'valid-anime', asset_name: 'valid', asset_type: 1,
        prompt: '项目风格：3D动漫，PBR材质。', image_style: 'anime' },
      { idempotency_key: 'contradictory-style', asset_name: 'invalid', asset_type: 2,
        prompt: `项目风格：${medium}，PBR材质。`, image_style: 'live_action' },
    ] }, imageDeps())).rejects.toThrow('image_style conflicts with the leading prompt medium')
    expect(calls).toEqual([])
    expect(await ledger.records()).toEqual([])
  })

  it('uses official project styles for single and mixed batch asset requests', async () => {
    const { client, calls } = imageProvider()
    expect(await videoMethod(client, ledger, { method: 'image_generate', script_id: 2708,
      idempotency_key: 'official-character', asset_name: '动画角色', asset_type: 1,
      prompt: '项目风格：3D动漫，精细PBR材质。角色身份：主角。' }, imageDeps()))
      .toMatchObject({ image_style: 'anime' })
    const batch = await videoMethod(client, ledger, { method: 'image_generate_batch', script_id: 2708, items: [
      { idempotency_key: 'official-scene', asset_name: '动画场景', asset_type: 2,
        prompt: '项目风格: 动漫，水墨线条与二维平涂。空场景。' },
      { idempotency_key: 'official-prop', asset_name: '真人道具', asset_type: 3,
        prompt: '项目风格：真人实拍，单件道具。', image_style: 'live_action', parent_asset_id: 77 },
    ] }, imageDeps())
    expect(batch.errors).toBe(0)
    expect(batch.results).toMatchObject([{ image_style: 'anime' }, { image_style: 'live_action' }])
    const paid = calls.filter(call => call.method === 'POST' || call.method === 'PUT')
    expect(paid).toHaveLength(3)
    expect(Object.fromEntries(paid.map((call) => {
      const config: unknown = JSON.parse(String(call.body?.modelConfig))
      return [String(call.body?.assetName), config]
    })))
      .toMatchObject({ '动画角色': { style: 1 }, '动画场景': { style: 1 }, '真人道具': { style: 0 } })
  })

  it('rejects a top-level batch image style before any reads or paid writes', async () => {
    const { client, calls } = imageProvider()
    await expect(videoMethod(client, ledger, { method: 'image_generate_batch', script_id: 2708,
      image_style: 'anime', items: [{ idempotency_key: 'batch-root-style', asset_name: 'neutral',
        asset_type: 1, prompt: '人物设定图。' }] }, imageDeps())).rejects.toThrow('items')
    expect(calls).toEqual([])
    expect(await ledger.records()).toEqual([])
  })

  it.each((['accepted', 'unknown'] as const).flatMap(outcome =>
    ['3D动漫', '风格化动画', 'stylized animation', '3danime'].map(medium => ({ outcome, medium }))))
  ('keeps a legacy style-zero $outcome record unchanged for $medium', async ({ outcome, medium }) => {
    const args = { method: 'image_generate', script_id: 2708, idempotency_key: 'legacy-style-zero',
      asset_name: '旧三维候选', asset_type: 1, prompt: `${medium}，人物设定图。` } as const
    const body = buildImageRequest({ scriptId: args.script_id, assetName: args.asset_name,
      assetType: args.asset_type, prompt: args.prompt, references: [] }, IMAGE_CATALOGUE)
    body.modelConfig = JSON.stringify({ ...JSON.parse(String(body.modelConfig)), style: 0 })
    await ledger.begin({ idempotencyKey: args.idempotency_key, method: 'image_generate',
      scriptId: args.script_id, requestSha256: bodyHash(body) })
    await ledger.settle(args.idempotency_key, { httpStatus: outcome === 'accepted' ? 200 : null,
      applicationCode: outcome === 'accepted' ? 200 : null, responseSha256: null, outcome })
    const records = await ledger.records()
    const { client, calls } = imageProvider()
    await expect(videoMethod(client, ledger, args, imageDeps()))
      .rejects.toMatchObject({ code: 'CONTRACT_CHANGED', detail: 'Idempotency key belongs to a different image request' })
    expect(calls.map(call => call.method)).toEqual(['GET'])
    expect(await ledger.records()).toEqual(records)
  })

  it('sends anime for a legacy leading 3D declaration and preserves explicit choices per batch item', async () => {
    const { client, calls } = imageProvider()
    const single = await videoMethod(client, ledger, { method: 'image_generate', script_id: 2708,
      idempotency_key: 'style-single', asset_name: '3D主角小样', asset_type: 1,
      prompt: '3D动漫／风格化三维动画，人物设定图。' }, imageDeps())
    expect(single.image_style).toBe('anime')
    const batch = await videoMethod(client, ledger, { method: 'image_generate_batch', script_id: 2708, items: [
      { idempotency_key: 'style-scene', asset_name: '3D场景小样', asset_type: 2, image_style: 'anime',
        prompt: '场景设定图，精细PBR材质。' },
      { idempotency_key: 'style-photo', asset_name: '真人小样', asset_type: 1, image_style: 'live_action',
        prompt: '【真人写实】人物摄影。', parent_asset_id: 77 },
    ] }, imageDeps())
    expect(batch.errors).toBe(0)
    expect(batch.results).toMatchObject([{ image_style: 'anime' }, { image_style: 'live_action' }])
    const paid = calls.filter(call => call.method === 'POST' || call.method === 'PUT')
    expect(paid).toHaveLength(3)
    expect(Object.fromEntries(paid.map((call) => {
      const config: unknown = JSON.parse(String(call.body!.modelConfig))
      return [String(call.body!.assetName), config]
    })))
      .toMatchObject({ '3D主角小样': { style: 1 }, '3D场景小样': { style: 1 }, '真人小样': { style: 0 } })
    expect(paid.find(call => call.body!.assetName === '真人小样')!.body!.id).toBe(77)
  })

  it('rejects conflicting single and later batch styles before any provider request or ledger reservation', async () => {
    const { client, calls } = imageProvider()
    await expect(videoMethod(client, ledger, { method: 'image_generate', script_id: 2708,
      idempotency_key: 'conflict-single', asset_name: 'lead', asset_type: 1,
      prompt: '项目风格：3D动漫，角色。', image_style: 'live_action' }, imageDeps())).rejects.toThrow('conflicts')
    await expect(videoMethod(client, ledger, { method: 'image_generate_batch', script_id: 2708, items: [
      { idempotency_key: 'batch-valid', asset_name: 'valid', asset_type: 1, prompt: '3D动漫，角色。', image_style: 'anime' },
      { idempotency_key: 'batch-invalid', asset_name: 'invalid', asset_type: 2, prompt: '项目风格: 【真人写实】场景。', image_style: 'anime' },
    ] }, imageDeps())).rejects.toThrow('image_style conflicts with the leading prompt medium')
    expect(calls).toEqual([])
    expect(await ledger.records()).toEqual([])
  })

  it('does not charge again when a claimed key is reused with a changed medium', async () => {
    const { client, calls } = imageProvider()
    const args = { method: 'image_generate', script_id: 2708, idempotency_key: 'frozen-style',
      asset_name: 'lead', asset_type: 1, prompt: '人物设定图。', image_style: 'live_action' } as const
    await videoMethod(client, ledger, args, imageDeps())
    await expect(videoMethod(client, ledger, { ...args, image_style: 'anime' }, imageDeps())).rejects.toThrow()
    expect(calls.filter(call => call.method === 'POST')).toHaveLength(1)
  })
})

it('refuses a malformed restricted image catalogue before exposing any rows', async () => {
  const { client, calls } = stubClient(() => ({ rows: IMAGE_CATALOGUE }))
  await expect(catalogMethod(client, { method: 'models', task_type: 2 }, [42])).rejects.toThrow('Unreadable image catalogue')
  expect(calls).toHaveLength(1)
})
it.each([undefined, 'CUSTOM_PLATFORM'])('resolves custom erasure selectors from the live catalogue on platform %s', async (platform_id) => {
  const { client, calls } = stubClient((request) => {
    if (request.path.includes('getSelectList')) return [{ id: 101, modelId: 'custom-eraser', platformId: 'CUSTOM_PLATFORM', videoStandards: [] }]
    if (request.path.includes('sub/list')) return { total: 1, rows: [{ id: 99, duration: 8,
      resultList: [{ tosVideoUrl: 'https://example.test/source.mp4' }] }] }
    return { id: 42, scriptId: 2708, episodeId: 1 }
  })
  await storyboardMethod(client, ledger, { method: 'erase_subtitle', idempotency_key: 'custom-erasure',
    task_id: 42, model_id: 'custom-eraser', ...(platform_id ? { platform_id } : {}), erase_mode: 'region',
    video_width: 1280, video_height: 720 })
  expect(calls.at(-1)?.body).toMatchObject({ modelId: 'custom-eraser', platformId: 'CUSTOM_PLATFORM', standardId: 101 })
})
it('refuses erasure when the only returned child has no source video', async () => {
  const { client, calls } = stubClient(request => request.path.includes('sub/list')
    ? { total: 1, rows: [{ id: 99, duration: 8 }] } : { id: 42, scriptId: 2708, episodeId: 1 })
  await expect(storyboardMethod(client, ledger, { method: 'erase_subtitle', idempotency_key: 'missing-original',
    task_id: 42, model_id: 'quzimuToB', video_width: 1280, video_height: 720 })).rejects.toMatchObject({ code: 'CONTRACT_CHANGED' })
  expect(calls).toHaveLength(2)
  expect(await ledger.records()).toEqual([])
})

it('uses the current video when the original result URL is absent on a returned child', async () => {
  const { client, calls } = stubClient(request => request.path.includes('sub/list')
    ? { total: 1, rows: [{ id: 99, duration: 8, resultList: [{ lastTosVideoUrl: 'https://example.test/current.mp4' }] }] }
    : { id: 42, scriptId: 2708, episodeId: 1 })
  await storyboardMethod(client, ledger, { method: 'erase_subtitle', idempotency_key: 'current-only',
    task_id: 42, model_id: 'quzimuToB', video_width: 1280, video_height: 720,
    estimated_cost_cny: '1.00', estimate_basis: 'Offline source fixture' })
  expect(calls.at(-1)?.body).toMatchObject({ videoUrl: 'https://example.test/current.mp4' })
})


describe('storyboard creation material identity', () => {
  it.each([
    ['create', '林子明', 'hall'], ['create_batch', '林子明', 'hall'],
    ['create', '周慧兰', 'rifle'], ['create_batch', '周慧兰', 'rifle'],
    ['create', '新闻记者与摄像人员', 'truck'], ['create_batch', '新闻记者与摄像人员', 'truck'],
  ] as const)('rejects unchecked %s references labelled %s before any creation request', async (method, name, image) => {
    const { client, calls } = stubClient(() => 916953)
    const material = { materialKey: 'asset_81285', assetId: 'unrelated-subject', materialAssetId: 83670,
      assetName: name, fileName: name, materialType: 'image',
      materialUrl: 'https://example.test/unrelated/' + image + '.jpg', sortOrder: 1 }
    const body = { scriptId: 2708, episodeId: 1, storyboardName: 'identity-reproduction', sortOrder: 1,
      modelConfig: JSON.stringify({ prompt: '@[' + name + '](asset_81285) 入画', materialList: [material] }),
      storyboardMaterialList: [material] }
    const args: MethodArgs = method === 'create'
      ? { method, idempotency_key: 'unchecked-' + image, body }
      : { method, script_id: 2708, storyboards: [{ idempotency_key: 'unchecked-batch-' + image, body }] }
    await expect(storyboardMethod(client, ledger, args)).rejects.toThrow('UNVERIFIED_STORYBOARD_MATERIALS')
    expect(calls).toEqual([])
    expect(await ledger.records()).toEqual([])
  })
})


it.each([
  { storyboardMaterialList: [{ materialUrl: 'https://example.test/wrong.jpg' }] },
  { storyboardMaterialList: '[{"materialUrl":"https://example.test/wrong.jpg"}]' },
  { modelConfig: { prompt: 'ready', materialList: [{ materialUrl: 'https://example.test/wrong.jpg' }] } },
  { modelConfig: JSON.stringify({ prompt: 'ready', materialList: [{ materialUrl: 'https://example.test/wrong.jpg' }] }) },
  { modelConfig: { prompt: 'ready', materialList: '[{"materialUrl":"https://example.test/wrong.jpg"}]' } },
])('rejects unverified references supplied through a frozen body: %j', async (overrides) => {
  const bodyPath = join(root, 'unverified-body.json')
  await writeFile(bodyPath, JSON.stringify({ scriptId: 2708, ...overrides }))
  const { client, calls } = stubClient(() => 1)
  await expect(storyboardMethod(client, ledger, { method: 'create', body_path: bodyPath,
    idempotency_key: 'unchecked-file' })).rejects.toThrow('UNVERIFIED_STORYBOARD_MATERIALS')
  expect(calls).toEqual([])
  expect(await ledger.records()).toEqual([])
})

it('preflights every batch material list before creating the first card', async () => {
  const { client, calls } = stubClient(() => 1)
  const base = { scriptId: 2708, episodeId: 1, sortOrder: 0, modelConfig: { prompt: '@[林子明](lead)' } }
  await expect(storyboardMethod(client, ledger, { method: 'create_batch', script_id: 2708, storyboards: [
    { idempotency_key: 'good-before-bad', body: { ...base, storyboardName: 'P1' } },
    { idempotency_key: 'bad-after-good', body: { ...base, storyboardName: 'P2',
      storyboardMaterialList: [{ fileName: '林子明', materialUrl: 'https://example.test/hall.jpg' }] } },
  ] })).rejects.toThrow('UNVERIFIED_STORYBOARD_MATERIALS')
  expect(calls).toEqual([])
  expect(await ledger.records()).toEqual([])
})

it.each([undefined, null, [], '[]', 'null'])('accepts empty creation references without losing the prompt: %j', async (materials) => {
  const { client, calls } = stubClient(() => 916953)
  const body = { scriptId: 2708, storyboardMaterialList: materials,
    modelConfig: JSON.stringify({ prompt: '@[林子明](lead) 入画', materialList: materials }) }
  await storyboardMethod(client, ledger, { method: 'create', body, idempotency_key: 'empty-bindings' })
  expect(calls[0]?.body).toEqual({ ...body, isGenerate: 0 })
})

it.each([
  { modelConfig: '{' }, { storyboardMaterialList: '{' }, { modelConfig: { materialList: '{' } },
  { storyboardMaterialList: {} }, { modelConfig: { materialList: false } },
])('refuses malformed creation reference fields before writing: %j', async (overrides) => {
  const { client, calls } = stubClient(() => 1)
  await expect(storyboardMethod(client, ledger, { method: 'create',
    body: { scriptId: 2708, ...overrides }, idempotency_key: 'malformed-refs' })).rejects.toThrow()
  expect(calls).toEqual([])
})
it('dispatches original-key recovery with its signal and retains unknown when ownership is absent', async () => {
  const { client, calls } = stubClient(() => { throw new Error('No provider request is allowed') })
  const signal = new AbortController().signal
  const args = { method: 'reconcile_video', project_dir: root, idempotency_key: 'original-key' }
  const reconcile = vi.spyOn(Native, 'recoverVideoSubmission')
    .mockResolvedValueOnce({ status: 'submitted', task_id: '42', replayed: true })
    .mockResolvedValueOnce(undefined)
  try {
    expect(await storyboardMethod(client, ledger, args, { signal }))
      .toEqual({ status: 'submitted', task_id: '42', replayed: true })
    expect(await storyboardMethod(client, ledger, args, { signal }))
      .toEqual({ status: 'reconcile_required', task_id: null })
    expect(reconcile).toHaveBeenNthCalledWith(1, client, ledger, root, 'original-key', signal)
    expect(reconcile).toHaveBeenNthCalledWith(2, client, ledger, root, 'original-key', signal)
    expect(calls).toEqual([])
    expect(await ledger.records()).toEqual([])
  } finally { reconcile.mockRestore() }
})

it('passes foreground cancellation into task-list reads without creating an intent', async () => {
  const { client, calls } = stubClient(() => ({ total: 0, rows: [] }))
  const request = vi.spyOn(client, 'request')
  const signal = new AbortController().signal
  try {
    expect(await videoMethod(client, ledger, { method: 'tasks', script_id: 2708 }, { signal }))
      .toMatchObject({ tasks: { total: 0, rows: [], complete: true } })
    expect(request).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ method: 'GET', signal }))
    expect(calls).toHaveLength(1)
    expect(calls[0]?.path).toContain('/admin/aigc/video/task/list?scriptId=2708')
    expect(await ledger.records()).toEqual([])
  } finally { request.mockRestore() }
})

it.each([null, 'not-a-page', 7, true])('refuses a primitive material inventory: %j', async (data) => {
  const { client, calls } = stubClient(() => data)
  await expect(assetMethod(client, ledger, { method: 'materials', script_id: 2708 }))
    .rejects.toMatchObject({ code: 'CONTRACT_CHANGED' })
  expect(calls).toHaveLength(1)
  expect(calls[0]?.method).toBe('GET')
  expect(await ledger.records()).toEqual([])
})

it('reports the failed unselected image among older selected rows when the parent has no status', async () => {
  const { client, calls } = stubImageClient((request) => {
    if (request.path.includes('getSelectList')) return IMAGE_CATALOGUE
    if (request.method === 'POST') return 83749
    if (request.path.includes('getGeneratedImageByAssetId')) return [
      { assetId: 83749, id: 900, assetUrl: 'https://media.example/stale-candidate.png',
        hsAssetStatus: 'Active', isUsed: 0, taskId: 545217, resultStatus: 'failed',
        resultMsg: '图片编辑请求失败' },
      { assetId: 83749, id: 899, assetUrl: 'https://media.example/old-selected.png',
        hsAssetStatus: 'Active', isUsed: 1, taskId: 545216, resultStatus: 'succeeded' },
    ]
    return { id: 83749, hsAssetStatus: null }
  })
  const sleep = vi.fn(async (_ms: number) => undefined)
  const result = await videoMethod(client, ledger, { method: 'image_generate', script_id: 2708,
    asset_name: 'staging', asset_type: 2, prompt: 'p', idempotency_key: 'failed-unselected-candidate' },
  { image: { ...imageDeps().image, sleep } })
  expect(result).toMatchObject({ outcome: 'accepted', asset_status: 'failed',
    observed_asset_status: 'failed', material_id: null, image_url: null, waited_ms: 0 })
  expect(JSON.stringify(result)).toContain('545217')
  expect(sleep).not.toHaveBeenCalled()
  expect(calls.filter(call => call.method === 'POST')).toHaveLength(1)
  expect(calls.some(call => call.method === 'PUT')).toBe(false)
  expect(await ledger.records()).toHaveLength(1)
})

describe('image actual charge', () => {
  const image = { asset_name: 'lead', asset_type: 1, prompt: 'ready', idempotency_key: 'charged-image' }
  const billing = { status: 'observed', amount: '0.135', unit: 'CNY', task_ids: [7001] }

  /** The paid image path whose generated-image row names task 7001, a finished image task. */
  function chargedImageProvider() {
    return stubImageClient((request) => {
      if (request.path.includes('getSelectList')) return IMAGE_CATALOGUE
      if (request.path.includes('/aigc/asset/list?') || request.path.includes('/aigc/material/list?')) {
        return { total: 0, rows: [] }
      }
      if (request.path.includes('getGeneratedImageByAssetId')) {
        return [{ ...GENERATED_IMAGE[0], resultStatus: 'succeeded', taskId: 7001 }]
      }
      if (request.path.endsWith('/aigc/video/task/7001')) {
        return { id: 7001, taskType: 2, scriptId: 2708, taskStatus: 'succeeded', realCost: '0.135' }
      }
      if (request.method === 'GET' && request.path.includes('/aigc/asset/')) {
        return { id: 83749, name: 'lead', assetType: 1, hsLocal: 0, hsAssetStatus: 'Active' }
      }
      return 83749
    })
  }

  it.each(['image_generate', 'image_generate_batch'] as const)
  ('settles %s at the real cost its image task row states', async (method) => {
    const { client } = chargedImageProvider()
    const result = await videoMethod(client, ledger, method === 'image_generate'
      ? { method, script_id: 2708, ...image } : { method, script_id: 2708, items: [image] }, imageDeps())
    const budget = method === 'image_generate' ? result.budget : (result.results as { budget: unknown }[])[0]!.budget
    expect(budget).toMatchObject({ this_submission: { provider_billing: billing } })
    expect(await ledger.find(image.idempotency_key)).toMatchObject({ task_ids: [7001],
      task_charges: [{ task_id: 7001, amount: '0.135' }] })
  })
})

describe('direct image orders', () => {
  const items = ['first', 'second'].map(idempotency_key => ({
    asset_name: idempotency_key, idempotency_key, prompt: 'ready', asset_type: 1,
  }))
  const batch = { method: 'image_generate_batch', script_id: 2708, items }
  const single = { method: 'image_generate', script_id: 2708, ...items[0] }
  function fixture() {
    const row = { ...IMAGE_CATALOGUE[0], unitPrice: 0.501 }
    const confirm = vi.fn(async () => true)
    const { client, calls } = stubImageClient(({ path }) => {
      if (path.endsWith('/getInfo')) return Response.json({ code: 200, user: { userId: 10, userName: 'test' } })
      if (path.includes('/quota/account/listUser')) return Response.json({ code: 200, total: 1,
        rows: [{ userId: 10, remainingAmount: 30, withholdAmount: 0 }] })
      if (path.includes('getSelectList')) return [row]
      return null
    }, () => ({ id: 2708, scriptStyle: 3 }))
    const deps = { ...imageDeps(), directOnly: true, directHost: { login: async () => ({ login: 'login', owner: 'owner' }),
      previews: new Map<string, string>(), reference: 'call', confirm } }
    const paid = () => calls.filter(call => call.method === 'POST')
    const run = (args: MethodArgs) => videoMethod(client, ledger, args, deps)
    return { row, paid, confirm, run }
  }
  it.each([single, batch])('reserves the whole $method once at the rounded-up live price', async (args) => {
    const f = fixture()
    const size = args.method === 'image_generate' ? 1 : 2
    await f.run(args)
    await f.run(args)
    expect(f.paid()).toHaveLength(size)
    expect(f.confirm).toHaveBeenCalledTimes(1)
    const records = await ledger.records()
    expect(records).toHaveLength(size)
    expect(records.every(record => record.quoted_amount === '0.51' && record.direct_payment && record.outcome === 'accepted')).toBe(true)
  })
  it.each(['partial', 'denied', 'missing', 'price', 'over', 'retry'])('stops %s before payment', async (action) => {
    const f = fixture()
    if (action === 'partial') await f.run(single)
    if (action === 'denied') f.confirm.mockResolvedValue(false)
    if (action === 'missing') f.row.unitPrice = 0
    if (action === 'price') f.confirm.mockImplementation(async () => { f.row.unitPrice = 1; return true })
    if (action === 'over') await writeFile(join(root, 'authorization.json'), JSON.stringify({
      version: 1, projects: { '2708': { limit: '1.01', unit: 'CNY' } },
    }))
    const before = f.paid()
    await expect(f.run(action === 'retry' ? { method: 'retry', task_id: 1, idempotency_key: 'retry' }
      : { ...batch, estimated_cost_cny: '0.01', estimate_basis: 'unsupported' })).rejects.toThrow()
    expect(f.paid()).toEqual(before)
    expect(await ledger.records()).toHaveLength(before.length)
  })
})
