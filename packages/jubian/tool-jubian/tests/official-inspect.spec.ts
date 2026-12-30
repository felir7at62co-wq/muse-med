/** Offline comparisons use synthetic readback only. No real provider or user files. */
import { describe, expect, it, vi } from 'vitest'
import { inspectionFields, prepareVideoInspection } from '../src/official-inspect.ts'

const ids = { scriptId: 1, episodeId: 2, storyboardId: 3 }
const config = {
  modelId: 'model-1.2', standardId: 41, videoStandardId: 47, genType: 2,
  resolution: '720p', ratio: '9:16', duration: 4, genNum: 2, prompt: '只在客户端比对的文案',
}
const plan = { ...ids, ...config, assetMaterialIds: [77, 88] }
const materialRows = [
  { materialType: 'image', materialId: 116, assetId: 11, assetMaterialId: 77, storyboardMaterialId: 700, sortOrder: 1 },
  { materialType: 'image', materialId: 226, assetId: 22, assetMaterialId: 88, storyboardMaterialId: 800, sortOrder: 2 },
]
const voice = { materialType: 'audio', assetId: 33, assetMaterialId: 99, storyboardMaterialId: 900, sortOrder: 1 }
const clip = { materialType: 'video', assetId: 44, assetMaterialId: 55, storyboardMaterialId: 600, sortOrder: 1 }
const card = { ...ids, modelConfig: config, materials: [{ assetId: 11 }, { assetId: 22 }] }
const cards = { total: 1, storyboards: [card] }
const materials = { scriptId: 1, storyboardId: 3, total: 2, materials: [...materialRows].reverse() }
const rate = { modelId: config.modelId, standardId: 41, unitPrice: '0.25', unit: 1, unitDivisor: 2 }
const prices = { total: 1, models: [rate] }
const spec = { modelId: config.modelId, videoStandardId: 47, ratio: config.ratio, resolution: config.resolution }
const specs = { total: 1, standards: [spec], pageNum: 1, pages: 1, modelId: config.modelId }
const answers: Record<string, unknown> = {
  list_storyboards: cards, list_storyboard_materials: materials, list_charge_standards: prices, list_video_standards: specs,
}

async function inspect(replace: Record<string, unknown> = {}, request: unknown = plan) {
  const data = { ...answers, ...replace }
  const read = vi.fn(async (operation: { name: string }) => data[operation.name])
  const result = await prepareVideoInspection(request)(read)
  expect(result.submitted).toBe(false)
  expect(result.spendingAuthorized).toBe(false)
  expect(result.pricing).toBe('catalog_only')
  expect(result.settlement).toBe('unverified')
  expect(JSON.stringify([read.mock.calls, result])).not.toMatch(/只在客户端|other-prompt|do-not-return|https:|unitPrice/u)
  expect(result.checked).toEqual(read.mock.calls.map(([req]) => req.name))
  return { read, result }
}

async function inspectMixed(rows: Record<string, unknown>[], assetMaterialIds: number[]) {
  const modelConfig = JSON.stringify({ ...config, genType: 3, duration: '4' })
  const bound = rows.map(({ assetId }) => ({ assetId })).reverse()
  return inspect({
    list_storyboards: { ...cards, storyboards: [{ ...card, modelConfig, materials: bound }] },
    list_storyboard_materials: { ...materials, total: rows.length, materials: rows },
  }, { ...plan, genType: 3, assetMaterialIds })
}

describe('exact saved shot comparison', () => {
  it('uses only four scoped reads, matching the ordered material versions, distinct model and tariff IDs and exact text', async () => {
    expect([...inspectionFields.required].sort()).toEqual(Object.keys(plan).sort())
    const { result, read } = await inspect()
    expect(result).toMatchObject({ ...ids, status: 'compared_fields_match', different: [], incomplete: [] })
    expect(result.proposalDigest).toMatch(/^sha256:[0-9a-f]{64}$/u)
    expect(read.mock.calls.map(([req]) => req)).toEqual([
      { name: 'list_storyboards', args: { scriptId: 1, storyboardId: 3 } },
      { name: 'list_storyboard_materials', args: { storyboardId: 3 } },
      { name: 'list_charge_standards', args: { modelType: 1, modelId: config.modelId } },
      { name: 'list_video_standards', args: { standardId: 41, ratio: config.ratio, resolution: config.resolution } },
    ])
  })

  it.each([{}, { pages: 0, pageNum: 1 }])('checks JSON settings, string IDs and a verified empty material list (%#)', async (page) => {
    const item = { ...card, scriptId: '1', materials: [], modelConfig: JSON.stringify({ ...config, duration: '4', genType: 4 }) }
    const { result } = await inspect({
      list_storyboards: { ...cards, storyboards: [item] },
      list_storyboard_materials: { ...materials, ...page, total: 0, materials: [] },
    }, { ...plan, assetMaterialIds: [], genType: 4 })
    expect(result.status).toBe('compared_fields_match')
  })

  it.each([{ materials: undefined }, { total: 1 }, { pageNum: 2 }, { pages: 2 }])(
    'rejects missing or inconsistent empty material pages even for text-only generation (%#)', async (change) => {
      const item = { ...card, materials: [], modelConfig: { ...config, genType: 4 } }
      const { result, read } = await inspect({
        list_storyboards: { ...cards, storyboards: [item] },
        list_storyboard_materials: { ...materials, pages: 0, total: 0, materials: [], ...change },
      }, { ...plan, assetMaterialIds: [], genType: 4 })
      expect(result.status).toBe('incomplete')
      expect(read).toHaveBeenCalledTimes(2)
    })

  it.each([
    { prompt: 'other-prompt' }, { prompt: config.prompt + ' ' }, { genNum: 1 }, { duration: '6' }, { ratio: '16:9' },
    { genType: 1 }, { resolution: '480p' }, { modelId: 'another' }, { standardId: '40' }, { videoStandardId: 48 },
  ])('does not equate an altered setting with a match (%#)', async (change) => {
    const { read, result } = await inspect({
      list_storyboards: { ...cards, storyboards: [{ ...card, modelConfig: { ...config, ...change } }] },
    })
    expect(result).toMatchObject({ status: 'different', different: [Object.keys(change)[0]] })
    expect(read).toHaveBeenCalledOnce()
  })

  it.each([
    { ...card, modelConfig: undefined }, { ...card, modelConfig: '{oops' }, { ...card, episodeId: undefined },
    { ...card, modelConfig: { ...config, prompt: undefined } }, { ...card, modelConfig: { ...config, backupModelList: [1] } },
    { ...card, materials: undefined }, { ...card, storyboardId: 5 }, { ...card, scriptId: 8 },
  ])('stops on missing evidence, alternate providers or conflicting identity (%#)', async (item) => {
    const { read, result } = await inspect({ list_storyboards: { ...cards, storyboards: [item] } })
    expect(result.status).toBe('incomplete')
    expect(read).toHaveBeenCalledOnce()
  })

  it('checks the episode even though the direct official lookup accepts only project and shot', async () => {
    const { result } = await inspect({}, { ...plan, episodeId: 5 })
    expect(result).toMatchObject({ status: 'different', different: ['episodeId'] })
  })

  it.each([
    [null], [{ total: 0, storyboards: [] }], [{ storyboards: [card] }],
    [{ total: 2, storyboards: [card, card] }], [{ ...cards, success: false }], [{ ...cards, code: 403 }],
    [{ ...cards, total: 2 }], [{ ...cards, pages: 2 }], [{ ...cards, error: 'do-not-return' }],
  ])('does not accept an ambiguous envelope (%#)', async (data) => {
    const { result, read } = await inspect({ list_storyboards: data })
    expect(result.status).toBe('incomplete')
    expect(read).toHaveBeenCalledOnce()
  })

  it.each([
    { materials: materialRows.map(item => ({ ...item, assetMaterialId: undefined })) },
    { materials: materialRows.map(item => ({ ...item, storyboardMaterialId: 6 })) },
    { materials: materialRows.map(item => ({ ...item, sortOrder: 0 })) },
    { materials: materialRows.map(item => ({ ...item, assetId: 1 })) },
    { materials: materialRows.map(item => ({ ...item, assetId: [item.assetId] })) },
    { materials: materialRows.map(item => ({ ...item, episodeId: [2] })) },
    { total: 1 }, { pages: 0 }, { scriptId: 7 }, { storyboardId: 8 }, { storyboardId: undefined },
  ])('requires confirmed material identity and unambiguous source order (%#)', async (changed) => {
    const { read, result } = await inspect({ list_storyboard_materials: { ...materials, ...changed } })
    expect(read).toHaveBeenCalledTimes(2)
    expect(result.status).not.toBe('compared_fields_match')
  })

  it('distinguishes order changes even with the same two referenced files', async () => {
    const { result } = await inspect({}, { ...plan, assetMaterialIds: [88, 77] })
    expect(result).toMatchObject({ status: 'different', different: ['assetMaterialIds'] })
    expect(result.proposalDigest).not.toEqual((await inspect()).result.proposalDigest)
  })

  it('compares image 1 and audio 1 without treating a field match as consent or an order', async () => {
    const { result, read } = await inspectMixed([voice, ...materialRows.slice(0, 1)], [77, 99])
    expect(result).toMatchObject({ status: 'compared_fields_match', different: [], incomplete: [] })
    expect(result.outstanding).toEqual(expect.arrayContaining(['account_rights', 'order_quote', 'actual_output']))
    expect(read).toHaveBeenCalledTimes(4)
  })

  it('orders image, video and audio groups independently of either response array', async () => {
    const secondVoice = { ...voice, assetId: 45, assetMaterialId: 66, storyboardMaterialId: 610, sortOrder: 2 }
    const rows = [secondVoice, ...materialRows.slice().reverse(), voice, clip]
    const ids = [77, 88, 55, 99, 66]
    const { result } = await inspectMixed(rows, ids)
    expect(result.status).toBe('compared_fields_match')
    expect((await inspectMixed(rows.slice().reverse(), ids)).result).toEqual(result)
    expect(inspectionFields.constraints.join(' ')).toContain('image, video, audio')
  })

  it.each([
    { sortOrder: 0 }, { sortOrder: 2 }, { sortOrder: 3 }, { sortOrder: 1.5 }, { sortOrder: undefined },
    { materialType: 'image' }, { materialType: 2 },
    { materialType: undefined }, { storyboardMaterialId: '700' }, { scriptId: 9 }, { assetMaterialId: undefined },
  ])('stops before pricing on ambiguous mixed material order or identity (%#)', async (change) => {
    const { result, read } = await inspectMixed([...materialRows, { ...voice, ...change }], [77, 88, 99])
    expect(result.status).toBe('incomplete')
    expect(read).toHaveBeenCalledTimes(2)
  })

  it.each([[88, 77, 99], [77, 99, 88], [77, 88, 98]])('rejects swapped or stale mixed versions (%#)', async (...expected) => {
    const { result, read } = await inspectMixed([voice, ...materialRows], expected)
    expect(result).toMatchObject({ status: 'different', different: ['assetMaterialIds'] })
    expect(read).toHaveBeenCalledTimes(2)
  })

  it('finds the saved tariff beyond the display limit and a unique specification for that tariff', async () => {
    const models = Array.from({ length: 60 }, (_, i) => ({ ...rate, standardId: 100 + i }))
    const { result, read } = await inspect({
      list_charge_standards: { total: 61, models: [...models, { ...rate, standardId: '41' }] },
      list_video_standards: { ...specs, total: 2, standards: [
        { ...spec, videoStandardId: 48 }, { ...spec, standardId: '41', videoStandardId: '47' },
      ] },
    })
    expect(result.status).toBe('compared_fields_match')
    expect(read).toHaveBeenCalledTimes(4)
  })

  it.each([
    { models: [{ ...rate, unit: undefined }] }, { total: 2, models: [rate, rate] },
    { models: [{ ...rate, standardId: 7 }] }, { models: [{ ...rate, modelId: 'unknown' }] },
    { standardId: 7 }, { modelType: 2 }, { modelTypeDesc: '图片' },
    { total: 2, models: [rate, { ...rate, standardId: '41', unitPrice: '1' }] },
    { total: 2, models: [rate, { ...rate, standardId: 42, modelId: 'other' }] },
    { total: 2, models: [rate, { ...rate, standardId: 42, scriptId: 7 }] },
    { total: 2, models: [rate, { ...rate, standardId: 42, code: 403 }] },
    { total: 2, models: [rate, { ...rate, standardId: 42, modelType: 2 }] },
    { total: 2, models: [rate, { ...rate, standardId: 42, modelTypeDesc: '图片' }] },
    { total: 2, models: [{ ...rate, genType: 3 }, { ...rate, standardId: 42 }] },
    { total: 2, models: [{ ...rate, standardId: 42 }, { ...rate, standardId: 43 }] },
  ])('never selects another price row or assumes an absent price (%#)', async (changed) => {
    const { read, result } = await inspect({ list_charge_standards: { ...prices, ...changed } })
    expect(result.status).not.toBe('compared_fields_match')
    expect(read).toHaveBeenCalledTimes(3)
  })

  it.each([
    { standards: [{ ...spec, ratio: '1:1' }] }, { standards: [{ ...spec, resolution: '480p' }] },
    { standards: [{ ...spec, videoStandardId: 9 }] }, { total: 2, standards: [spec, spec] }, { pages: 2 }, { pageNum: 2 },
    { total: 2, standards: [spec, { ...spec, videoStandardId: '47' }] },
    { total: 2, standards: [spec, { ...spec, videoStandardId: 48, standardId: 42 }] },
    { total: 2, standards: [spec, { ...spec, videoStandardId: 48, ratio: '1:1' }] },
    { total: 2, standards: [spec, { ...spec, videoStandardId: 48, modelId: 'other' }] },
    { total: 2, standards: [spec, { ...spec, videoStandardId: 48, resolution: '480p' }] },
  ])('requires one precise video specification (%#)', async (changed) => {
    const { result } = await inspect({ list_video_standards: { ...specs, ...changed } })
    expect(result.status).not.toBe('compared_fields_match')
  })

  it.each([
    { storyboardId: 0 }, { scriptId: 1.1 }, { prompt: 'https://private.invalid' }, { modelId: 'bearer do-not-return' },
    { assetMaterialIds: [1, 1] }, { assetMaterialIds: Array.from({ length: 13 }, (_, i) => i + 1) },
    { genNum: -1 }, { duration: 0 }, { priceApproved: true }, { taskId: 9 }, { extra: 'do-not-return' },
  ])('rejects incompatible input before any lookup (%#)', (change) => {
    expect(() => prepareVideoInspection({ ...plan, ...change })).toThrow(expect.objectContaining({ code: 'INVALID_ARGS' }))
  })

  it.each([1, 2, 3])('does not infer an input image for an image-based proposal %i', async (genType) => {
    const item = { ...card, materials: [], modelConfig: { ...config, genType } }
    const { result } = await inspect({
      list_storyboards: { ...cards, storyboards: [item] },
      list_storyboard_materials: { ...materials, total: 0, materials: [] },
    }, { ...plan, assetMaterialIds: [], genType })
    expect(result.status).toBe('incomplete')
  })

  it.each([
    { list_storyboards: { ...cards, episodeId: 9 } },
    { list_storyboard_materials: { ...materials, episodeId: 9 } },
    { list_storyboard_materials: { ...materials, projectId: 9 } },
    { list_storyboards: { ...cards, storyboards: [{ ...card, projectId: 7 }] } },
    { list_storyboards: { ...cards, storyboards: [{ ...card, modelConfig: { ...config, episodeId: 9 } }] } },
    { list_charge_standards: { ...prices, models: [{ ...rate, success: false }] } },
    { list_charge_standards: { ...prices, models: [{ ...rate, code: 403 }] } },
    { list_video_standards: { ...specs, standards: [{ ...spec, error: 'do-not-return' }] } },
    { list_storyboard_materials: { ...materials, materials: materialRows.map(item => ({ ...item, isError: true })) } },
  ])('refuses contradictory scope or a rejected detail inside a successful response (%#)', async (disagreement) => {
    const { result } = await inspect(disagreement)
    expect(result.status).not.toBe('compared_fields_match')
  })

  it.each([
    { materialType: 'audio' }, { materialId: 27 }, { sortOrder: 2 }, { code: 400 },
  ])('checks identifiers, order, type and row errors across both material views (%#)', async (change) => {
    const item = { ...card, materials: [{ assetId: 11, ...change }, { assetId: 22 }] }
    const { result } = await inspect({ list_storyboards: { ...cards, storyboards: [item] } })
    expect(result.status).not.toBe('compared_fields_match')
  })

  it.each(['audio', 1, undefined])('does not guess a frame from another or unknown material type (%#)', async (materialType) => {
    const changed = materialRows.map((item, i) => i ? item : { ...item, materialType })
    const { result } = await inspect({ list_storyboard_materials: { ...materials, materials: changed } })
    expect(result.status).toBe('incomplete')
  })

  it('propagates cancellation and performs no further queries or automatic retries', async () => {
    const read = vi.fn().mockResolvedValueOnce(cards).mockRejectedValueOnce(new Error('revoked'))
    await expect(prepareVideoInspection(plan)(read)).rejects.toThrow('revoked')
    expect(read).toHaveBeenCalledTimes(2)
  })
})

it('reports terms only for an identified saved prompt and still reports a mismatched proposal', async () => {
  const options = { terms: ['回读词'], contextChars: 0, maxMatches: 1 }
  const saved = { ...card, modelConfig: { ...config, prompt: '第一行回读词' } }
  const probe = (entry: typeof saved) => prepareVideoInspection(plan, options)(async () => ({ total: 1, storyboards: [entry] }))
  const result = await probe(saved)
  expect(result).toMatchObject({ status: 'different', different: ['prompt'], checked: ['list_storyboards'],
    prompt_risk_review: { source: 'saved', total_matches: 1, matches: [{ storyboard_id: 3, offset: 3 }] } })
  expect(JSON.stringify(result)).not.toContain('回读词')
  for (const wrong of [{ scriptId: 4 }, { episodeId: 5 }, { storyboardId: 6 }]) {
    expect(await probe({ ...saved, ...wrong })).not.toHaveProperty('prompt_risk_review')
  }
})
