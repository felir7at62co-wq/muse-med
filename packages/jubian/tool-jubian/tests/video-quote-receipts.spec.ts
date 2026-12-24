import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { JubianLedger } from '@deepseek-ai/dsh-jubian'
import { buildNativeVideoPreview } from '@deepseek-ai/dsh-jubian-api'
import { expect, it, onTestFinished, vi } from 'vitest'
import { increasedVideoEstimate, noteVideoEstimate, videoEstimate } from '../src/video-quote.ts'

const model = { platformId: 'YU_DIAN', modelId: 'happywan', standardId: 11, genType: 3, modelGenerationTypeId: 7,
  videoStandardId: 91, duration: 8, ratio: '9:16', resolution: '480p', genNum: 1, materialList: [],
  prompt: '@[Lead](lead) opens the window silently.' }
const standard = { id: 91, modelId: model.modelId, ratio: model.ratio, resolution: model.resolution, genNum: 1 }
const product = { id: 11, standardId: 11, modelId: model.modelId, platformId: model.platformId,
  genTypes: [{ id: 7, type: 3 }] }
const image = 'https://catalogue.invalid/lead.png'

function preview(id = 301, backupModelList: string[] = []) {
  return buildNativeVideoPreview({
    createdAt: '2026-10-11T00:00:00Z',
    storyboard: { id, scriptId: 19, episodeId: 51, episodeCount: 8, storyboardName: 'EP08-P1',
      modelConfig: JSON.stringify({ ...model, backupModelList }), isGenerate: 0,
      storyboardMaterialList: [{ assetId: 'asset-lead', materialAssetId: 81285, fileName: 'Lead',
        materialKey: 'lead', materialType: 'image', materialUrl: image, sortOrder: 1 }] },
    assets: [{ id: 81285, scriptId: 19, assetUrl: image, hsAssetId: 'asset-lead', hsAssetStatus: 'Active',
      isUsed: 1, official: true, asset_status: 'confirmed' }],
    models: [{ ...product, videoStandards: [standard] }],
  })
}

function catalogue(unit: string, price: number, base?: number) {
  return [{ ...product, unit, ...(base === undefined ? {} : { unitPrice: base }),
    videoStandards: [{ ...standard, unit, price }] }]
}

it.each([
  { unit: '元/条', price: 3, base: 3, cents: 300 },
  { unit: '元/分钟', price: 7.19, cents: 96 },
  { unit: '元/秒', price: 0.121, cents: 97 },
  { unit: '元/分钟（1系数）', price: 3.6, base: 7.2, cents: 48 },
  { unit: '元/秒(1系数)', price: 0.12, base: 0.1, cents: 96 },
])('prices one frozen card from its exact standard: $price $unit', ({ unit, price, base, cents }) => {
  const card = preview()
  const rows = catalogue(unit, price, base)
  expect(videoEstimate(card, rows, 8)).toEqual({ unit: unit.normalize('NFKC'), price, base: base ?? null,
    modelId: model.modelId, platformId: model.platformId, standardId: 11, videoStandardId: 91,
    resolution: model.resolution, ratio: model.ratio, currency: 'CNY', seconds: 8, episode: 8, cents })
})

it('accepts a unique standardId without a row id but never guesses a fallback model', () => {
  const row = { standardId: 11, modelId: model.modelId, platformId: model.platformId, unit: '元/条',
    videoStandards: [{ ...standard, price: 2 }] }
  expect(videoEstimate(preview(), [row], null)).toMatchObject({ episode: null, cents: 200, standardId: 11 })
  expect(videoEstimate(preview(), [row, row], null)).toBeUndefined()
  expect(videoEstimate(preview(301, ['alternate']), [row], null)).toBeUndefined()
})

it.each([
  ['different model', { modelId: 'alternate' }],
  ['wrong resolution', { resolution: '720p' }],
  ['wrong ratio', { ratio: '16:9' }],
  ['conflicting unit', { unit: '元/秒' }],
  ['unverified quality', { quality: 'premium' }],
  ['unspecified discount', { discount: 0.5 }],
  ['free rate', { price: 0 }],
] as const)('does not quote an incompatible catalogue specification: %s', (label, override) => {
  const row = { ...product, unit: '元/分钟', videoStandards: [{ ...standard, price: 7.2, ...override }] }
  expect(videoEstimate(preview(), [row], 8), label).toBeUndefined()
})

it('refuses conflicting base prices without a coefficient and duplicated standard prices', () => {
  const card = preview()
  expect(videoEstimate(card, catalogue('元/分钟', 3.6, 7.2), 8)).toBeUndefined()
  const spec = { ...standard, unit: '元/分钟', price: 7.2 }
  expect(videoEstimate(card, [{ ...product, unit: '元/分钟', videoStandards: [spec, spec] }], 8)).toBeUndefined()
  expect(videoEstimate(card, [{ ...product, unit: '元/分钟', videoStandards: [] }], 8)).toBeUndefined()
})

async function observe() {
  const root = await mkdtemp(join(tmpdir(), 'native-catalogue-'))
  onTestFinished(async () => { await rm(root, { recursive: true, force: true }) })
  const card = preview()
  const key = card.idempotencyKey
  const estimate = videoEstimate(card, catalogue('元/分钟', 7.2), 8)
  if (!estimate) throw new Error('Missing verified estimate')
  await noteVideoEstimate(root, key, estimate)
  const file = join(root, 'video-catalogue-estimates', key)
  const stored = async (): Promise<unknown> => JSON.parse(await readFile(file, 'utf8'))
  expect(await stored()).toEqual({ lowest: 96, latest: 96 })
  return { root, key, card, file, stored, estimate, ledger: new JubianLedger({ root }) }
}

it.each(['{', '{"lowest":97,"latest":96}', '{"lowest":0,"latest":96}'])(
  'does not overwrite damaged estimate history with a fresh offer: %s', async (corrupt) => {
    const { root, key, file, estimate, ledger } = await observe()
    await writeFile(file, corrupt)
    const read = vi.fn(() => estimate)
    await expect(increasedVideoEstimate(root, key, '0.96', read)).rejects.toMatchObject({ code: 'INVALID_ARGUMENT' })
    expect(read).not.toHaveBeenCalled()
    await expect(noteVideoEstimate(root, key, estimate)).rejects.toThrow('无法核实原卡目录估价记录')
    expect(await readFile(file, 'utf8')).toBe(corrupt)
    expect(await ledger.records()).toEqual([])
  })

it('keeps the lowest price across a discount and a rebound without transferring it to another key', async () => {
  const { root, key, card, stored, estimate, ledger } = await observe()
  await noteVideoEstimate(root, key, estimate)
  const discounted = videoEstimate(card, catalogue('元/分钟(1系数)', 3.6, 7.2), 8)
  if (!discounted) throw new Error('Missing standard-specific rate')
  expect(await increasedVideoEstimate(root, key, '0.96', () => discounted)).toBeUndefined()
  expect(await stored()).toEqual({ lowest: 48, latest: 48 })
  const rebound = await increasedVideoEstimate(root, key, '0.48', () => estimate)
  expect(rebound?.video_estimate).toEqual(estimate)
  expect(rebound?.reason).toContain('升至 0.96 元')
  expect(await stored()).toEqual({ lowest: 48, latest: 96 })
  expect(await increasedVideoEstimate(root, key, '0.48', () => undefined)).toMatchObject({ video_estimate: null })
  expect(await increasedVideoEstimate(root, key, '0.96', () => estimate)).toBeUndefined()
  const read = vi.fn(() => estimate)
  expect(await increasedVideoEstimate(root, key, undefined, read)).toBeUndefined()
  expect(await increasedVideoEstimate(root, preview(302).idempotencyKey, '0.48', read)).toBeUndefined()
  expect(read).not.toHaveBeenCalled()
  expect(await ledger.records()).toEqual([])
})
