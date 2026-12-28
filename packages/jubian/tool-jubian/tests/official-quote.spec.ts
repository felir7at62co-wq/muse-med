/** Official generation estimates use fresh, keyless response fixtures. No mock implements an order endpoint. */
import { MEDIA_ALLOWED_ORIGINS } from '@deepseek-ai/dsh-jubian-api'
import { describe, expect, it, vi } from 'vitest'
import { OfficialQuoteError, quoteOfficialGeneration } from '../src/official-quote.ts'
import { prepareOfficialRead, summarizeOfficialRead } from '../src/official-read.ts'
import { officialTariffs } from './fixtures/official-tariffs.ts'

function fixture() {
  const f = officialTariffs()
  const read = vi.fn(f.read)
  const quote = (request: Parameters<typeof quoteOfficialGeneration>[0] = f.video) => quoteOfficialGeneration(request, read)
  const card = f.replies.list_storyboards.storyboards[0]!
  const rate = f.replies.list_charge_standards.models[0]!
  const spec = f.replies.list_video_standards.standards[0]!
  const material = f.replies.list_storyboard_materials.materials[0]!
  const imageSpec = f.imageReplies.list_video_standards.standards[0]!
  const imageRate = f.imageReplies.list_charge_standards.models[0]!
  return { ...f, read, quote, card, config: card.modelConfig, rate, spec, material, imageSpec, imageRate }
}

describe('official catalogue input and redacted evidence', () => {
  it.each(['1.5K', '1.5k', '2K'])('admits recorded resolution %s without accepting arbitrary dots or URLs', (resolution) => {
    const { imageSpec } = fixture()
    const query = prepareOfficialRead('list_video_standards', { standardId: 9, resolution })
    const spec = { ...imageSpec, resolution, quality: 'medium', width: 1536, height: 1536 }
    expect(summarizeOfficialRead(query.name, { standards: [{ ...spec, notes: 'private', url: 'hidden' }] }, query.args))
      .toEqual({ name: query.name, state: 'observed', rows: [spec] })
    for (const bad of ['1.5K/private', '1..5K', '1.5K?secret', 'img.example', '1.50k']) {
      expect(() => prepareOfficialRead(query.name, { standardId: 9, resolution: bad })).toThrow(expect.objectContaining({ code: 'INVALID_ARGS' }))
    }
  })

  it.each(['元/张', '元/条', '元/秒', '元/百万tokens', '元/分钟(1系数)'])('keeps the catalogue label %s separate from a quote', (unit) => {
    const tariff = { ...fixture().rate, unit }
    const { platformId: _platform, ...expected } = tariff
    expect(summarizeOfficialRead('list_charge_standards', { models: [{ ...tariff, payer: 'hidden' }] }))
      .toEqual({ name: 'list_charge_standards', state: 'observed', pricing: 'catalog_only', rows: [expected] })
    for (const bad of ['元/张/private', '元/密钥', 'https://hidden.invalid/test']) {
      const result = summarizeOfficialRead('list_charge_standards', { models: [{ ...tariff, unit: bad }] })
      expect(result).toMatchObject({ state: 'partial' })
      expect(JSON.stringify(result)).not.toContain(bad)
    }
  })
})

describe('read-only official quote', () => {
  it.each([{ readOnly: true }, { canEdit: false }, { canWrite: false }, { readOnly: 1 }, { canRead: false },
    { canWrite: '0' }, { canEdit: 'ambiguous' }])('rejects explicit or malformed project permissions before pricing (%#)', async (flags) => {
    const { quote, image, replies, read } = fixture()
    Object.assign(replies.get_script_detail, flags)
    await expect(quote()).rejects.toMatchObject({ code: 'JUBIAN_MCP_QUOTE_PERMISSION' })
    await expect(quote(image)).rejects.toMatchObject({ code: 'JUBIAN_MCP_QUOTE_PERMISSION' })
    expect(read.mock.calls.map(([request]) => request.name)).toEqual(['get_script_detail', 'get_script_detail'])
  })

  it.each([
    { readOnly: false, canRead: true, canWrite: true, canEdit: true },
    { readOnly: 0, canRead: 1, canWrite: 1, canEdit: 1 },
    { readOnly: '0', canRead: '1', canWrite: '1', canEdit: '1' },
  ])('quotes writable projects with explicit permission flags (%#)', async (flags) => {
    const { quote, replies } = fixture()
    Object.assign(replies.get_script_detail, flags)
    await expect(quote()).resolves.toMatchObject({ estimateCny: '0.23' })
  })

  it('checks the exact saved shot and its binding before looking up prices and available funds', async () => {
    const { read, quote, config } = fixture()
    const result = await quote()
    expect(result).toMatchObject({ estimateCny: '0.23', balanceCny: '12.00', label: '剧变项目 11 · 1 张分镜生成视频' })
    expect(result.basis).toBe('分镜 22，doubao-seedance-2.0（DEMO），720p 9:16，收费行 7，规格 8，0.224 元/条，4 秒 × 1 条，约 0.23 元。逐项向上取整到分。平台未承诺费用上限，实扣以剧变结算为准。')
    expect(result.fingerprint).toMatch(/^[0-9a-f]{64}$/u)
    expect(read.mock.calls.map(([request]) => request)).toEqual([
      { name: 'get_script_detail', args: { scriptId: 11 } },
      { name: 'list_storyboards', args: { scriptId: 11, storyboardId: 22 } },
      { name: 'list_storyboard_materials', args: { storyboardId: 22 } },
      { name: 'list_assets', args: { scriptId: 11, source: 'script', pageNum: 1, pageSize: 50 } },
      { name: 'list_charge_standards', args: { modelType: 1, modelId: config.modelId } },
      { name: 'list_video_standards', args: { standardId: 7, ratio: '9:16', resolution: '720p', pageNum: 1, pageSize: 50 } },
      { name: 'get_balance', args: {} },
    ])
    expect(JSON.stringify([result, read.mock.calls])).not.toContain(config.prompt)
  })

  it('rounds each card to fen before adding the batch and rejects a shortfall on the entire batch', async () => {
    const { read, video, replies, card } = fixture()
    const batch = { name: video.name, args: { ...video.args, storyboardIds: ['22', '23'] } }
    const callback = async (request: Parameters<typeof read>[0]) => {
      if (request.args.storyboardId === 23) {
        if (request.name === 'list_storyboards') return { total: 1, storyboards: [{ ...card, storyboardId: 23 }] }
        if (request.name === 'list_storyboard_materials') return { ...replies.list_storyboard_materials, storyboardId: 23 }
      }
      return read(request)
    }
    replies.get_balance.availableAmount = '0.46'
    await expect(quoteOfficialGeneration(batch, callback)).resolves.toMatchObject({ estimateCny: '0.46' })
    replies.get_balance.availableAmount = '0.4599999999999999'
    await expect(quoteOfficialGeneration(batch, callback)).rejects.toMatchObject({ code: 'JUBIAN_MCP_QUOTE_FUNDS' })
  })

  it('keeps quantity, seconds and precision distinct for fixed and per-second rates', async () => {
    const { quote, config, rate } = fixture()
    config.genNum = 3
    expect((await quote()).estimateCny).toBe('0.68')
    Object.assign(rate, { unit: '元/秒', unitPrice: '0.025' })
    expect((await quote()).estimateCny).toBe('0.30')
    rate.unitPrice = '0.0250000000000001'
    expect((await quote()).estimateCny).toBe('0.31')
    Object.assign(rate, { unit: '秒', unitPrice: 0.125, unitDivisor: '1.0' })
    expect((await quote()).estimateCny).toBe('1.50')
  })

  it('uses the actual Seedance catalogue dimensions, 24 fps, first frame, token rate and divisor', async () => {
    const { quote, config, rate, spec } = fixture()
    config.duration = 10
    Object.assign(spec, { width: 480, height: 854 })
    Object.assign(rate, { unit: '元/百万tokens', unitPrice: 70, unitDivisor: 1_000_000 })
    const result = await quote()
    expect(result.estimateCny).toBe('6.76')
    expect(result.basis).toContain('480×854，24 帧/秒，每条约 96476 tokens')
    spec.height = 840
    expect((await quote()).fingerprint).not.toBe(result.fingerprint)
  })

  it.each([{ frames: 30 }, { frames: undefined }, { width: null }, { height: 0 }, { width: 640.5 }])(
    'rejects incomplete usage evidence %j', async (change) => {
      const { quote, rate, spec } = fixture()
      Object.assign(rate, { unit: '元/百万tokens', unitPrice: 70, unitDivisor: 1_000_000 })
      Object.assign(spec, change)
      await expect(quote()).rejects.toMatchObject({ code: 'JUBIAN_MCP_QUOTE_USAGE' })
    })

  it('does not derive a token formula or duration from a similar name', async () => {
    const { quote, config, rate, spec } = fixture()
    config.modelId = rate.modelId = spec.modelId = 'doubao-seedance-2.5-other'
    config.duration = 31
    expect((await quote()).basis).toContain('时长上限未公布')
    Object.assign(rate, { unit: '元/百万tokens', unitPrice: 70, unitDivisor: 1_000_000 })
    await expect(quote()).rejects.toMatchObject({ code: 'JUBIAN_MCP_QUOTE_USAGE' })
  })

  it('honors the known 30-second alias and any narrower limits returned by the selected provider or specification', async () => {
    const { quote, config, rate, spec } = fixture()
    config.modelId = rate.modelId = spec.modelId = 'doubao-seedance-2.5'
    config.duration = 30
    expect((await quote()).basis).toContain('30 秒')
    config.duration = 31
    await expect(quote()).rejects.toMatchObject({ code: 'JUBIAN_MCP_QUOTE_DURATION' })
    config.duration = 20
    Object.assign(spec, { maxDuration: 15 })
    await expect(quote()).rejects.toMatchObject({ code: 'JUBIAN_MCP_QUOTE_DURATION' })
    config.duration = 12
    Object.assign(rate, { durations: [5, 10, 15] })
    await expect(quote()).rejects.toMatchObject({ code: 'JUBIAN_MCP_QUOTE_DURATION' })
    config.duration = 10
    expect((await quote()).basis).toContain('10 秒')
  })

  it('reads the full catalogue, including a matching row beyond the display limit', async () => {
    const { quote, rate, replies } = fixture()
    const models = Array.from({ length: 60 }, (_, i) => ({ ...rate, standardId: i + 100, unitPrice: '0.01' }))
    replies.list_charge_standards = { total: 61, models: [...models, rate] }
    expect((await quote()).estimateCny).toBe('0.23')
  })

  it('keeps empty text-only input separate from an omitted material list', async () => {
    const { quote, config, card, replies } = fixture()
    config.genType = 4
    card.materials = []
    Object.assign(replies.list_storyboard_materials, { materials: [], total: 0, pages: 0 })
    Object.assign(card, { modelConfig: JSON.stringify(config) })
    expect((await quote()).estimateCny).toBe('0.23')
    Object.assign(card, { materials: undefined })
    await expect(quote()).rejects.toBeInstanceOf(OfficialQuoteError)
  })

  it('compares ordered attachment versions within each material type, regardless of response order', async () => {
    const { quote, config, replies, material, card } = fixture()
    config.genType = 3
    const sound = { ...material, materialType: 'audio', storyboardMaterialId: 42, assetId: 23, assetMaterialId: 24 }
    card.materials.push({ assetId: 23 })
    replies.list_assets.total++
    replies.list_assets.assets.push({ scriptId: 11, assetId: 23, assetType: 4, materials: [
      { assetMaterialId: 24, materialType: 'audio', assetUrl: MEDIA_ALLOWED_ORIGINS[0] + '/voice.wav' },
    ] })
    replies.list_storyboard_materials = { ...replies.list_storyboard_materials, total: 2, materials: [sound, material] }
    const before = await quote()
    expect(before.rightsNotice).toContain('项目图片 1 次、声音 1 次')
    replies.list_storyboard_materials.materials.reverse()
    expect(await quote()).toEqual(before)
    sound.materialType = 'image'
    await expect(quote()).rejects.toMatchObject({ code: 'JUBIAN_MCP_QUOTE_MATERIAL' })
  })

  it('accepts a version identified by the video card key and media path, ignoring only signing noise', async () => {
    const { quote, material, card, replies } = fixture()
    const asset = { assetId: 'bound-subject', materialAssetId: 4, materialKey: 'key-44', assetMaterialId: undefined }
    const url = MEDIA_ALLOWED_ORIGINS[0] + '/asset-v1.png?versionId=3'
    replies.list_assets.assets[0]!.materials[0]!.assetUrl = url
    Object.assign(card.materials[0]!, asset, { materialUrl: url + '&X-Tos-Signature=A' })
    Object.assign(material, asset, { materialUrl: url + '&X-Tos-Signature=B' })
    const first = await quote()
    expect(JSON.stringify(first)).not.toContain(MEDIA_ALLOWED_ORIGINS[0])
    Object.assign(material, { materialUrl: url + '&X-Tos-Signature=C', updateTime: 101 })
    expect(await quote()).toEqual(first)
    Object.assign(material, { materialUrl: url + '0' })
    await expect(quote()).rejects.toMatchObject({ code: 'JUBIAN_MCP_QUOTE_MATERIAL' })
  })

  it('checks the resolved project version against both the card and saved configuration', async () => {
    const { quote, material, card, replies, config } = fixture()
    const asset = replies.list_assets.assets[0]!
    Object.assign(material, { assetMaterialId: undefined, materialUrl: asset.materials[0]!.assetUrl })
    Object.assign(card.materials[0]!, { assetMaterialId: 600 })
    await expect(quote()).rejects.toMatchObject({ code: 'JUBIAN_MCP_QUOTE_MATERIAL' })
    Object.assign(card.materials[0]!, { assetMaterialId: 5 })
    Object.assign(config, { materialList: [{ assetId: 4, assetMaterialId: 600 }] })
    await expect(quote()).rejects.toMatchObject({ code: 'JUBIAN_MCP_QUOTE_MATERIAL' })
    Object.assign(config, { materialList: [{ assetId: 4, assetMaterialId: 5 }], voiceAuthorized: true, portraitStatus: 'approved' })
    const first = await quote()
    Object.assign(asset, { extGroupId: 'new-registration' })
    expect((await quote()).fingerprint).not.toBe(first.fingerprint)
  })
})

describe('same-order recheck', () => {
  it('pins a price change even at the same rounded cost, the saved prompt, attachment version, channel and payer', async () => {
    const { quote, rate, config, material, replies, spec } = fixture()
    const digests = new Set<string>()
    const take = async () => { digests.add((await quote()).fingerprint) }
    await take()
    rate.unitPrice = '0.223'
    await take()
    config.prompt += ' '
    await take()
    material.assetMaterialId = replies.list_assets.assets[0]!.materials[0]!.assetMaterialId = 99
    await take()
    config.platformId = rate.platformId = 'ANOTHER'
    await take()
    replies.get_balance.userId = 82
    await take()
    spec.videoStandardId = config.videoStandardId = 82
    await take()
    config.genNum = 2
    await take()
    expect(digests.size).toBe(8)
  })

  it('excludes unrelated balance and clock changes, retaining an exact host-only account ID if supplied', async () => {
    const { quote, replies, card, config, rate } = fixture()
    const balance = replies.get_balance
    Object.assign(balance, { userId: '12345678901234567890123456' })
    const first = await quote()
    expect(first.payerId).toBe('12345678901234567890123456')
    expect(first.rightsNotice).toContain('肖像和声音')
    Object.assign(card, { updateTime: 33, modelConfig: JSON.stringify({ ...config, updateTime: 18, updatedAt: 71 }) })
    Object.assign(rate, { timestamp: 34 })
    balance.availableAmount = '2.1000'
    expect(await quote()).toEqual({ ...first, balanceCny: '2.10' })
    Object.assign(balance, { userId: undefined })
    expect((await quote()).payerId).toBeNull()
  })

  it.each([['22', 22], ['0'], ['9007199254740993'], [], [0], ['022'], Array.from({ length: 51 }, (_, i) => i + 1)].map(ids => ({ ids })))(
    'rejects invalid or repeated card IDs before reading an account %#', async ({ ids }) => {
      const { read, quote, video } = fixture()
      await expect(quote({ ...video, args: { scriptId: 11, storyboardIds: ids } })).rejects.toMatchObject({ code: 'INVALID_ARGS' })
      expect(read).not.toHaveBeenCalled()
    })

  it.each([{ name: 'retry_task' }, { name: 'generate_image', scene: 'canvas' }, { name: 'generate_video' }])(
    'does not quote an unsupported request %j', async ({ name }) => {
      const { quote, read } = fixture()
      await expect(quote({ name, args: { storyboardIds: ['11'] } })).rejects.toMatchObject({ code: 'INVALID_ARGS' })
      expect(read).not.toHaveBeenCalled()
    })

  it('stops immediately on a read failure and never retries it', async () => {
    const { quote, read } = fixture()
    read.mockRejectedValueOnce(new OfficialQuoteError('JUBIAN_MCP_QUOTE_SCOPE'))
    await expect(quote()).rejects.toMatchObject({ code: 'JUBIAN_MCP_QUOTE_SCOPE' })
    expect(read).toHaveBeenCalledOnce()
  })

  it.each([
    ['get_script_detail', { projectId: 12 }], ['get_script_detail', { projectId: 11, scriptId: 12 }],
    ['get_script_detail', { success: false }], ['get_script_detail', {}],
    ['list_storyboards', { total: 0, storyboards: [] }], ['list_storyboards', { total: 2 }], ['list_storyboards', { pages: 2 }],
    ['list_storyboards', { projectId: 12 }], ['list_storyboard_materials', { storyboardId: 9 }],
    ['list_storyboard_materials', { total: 0, materials: [] }], ['list_storyboard_materials', { scriptId: undefined }],
    ['list_charge_standards', { error: 'private' }], ['list_charge_standards', { modelType: 2 }],
    ['list_video_standards', { modelId: 'different' }], ['list_video_standards', { total: 2 }], ['list_video_standards', { pageNum: 2 }],
    ['list_video_standards', { standardId: 9 }], ['list_video_standards', { resolution: '480p' }],
    ['get_balance', { availableAmount: undefined }], ['get_balance', { availableAmount: '0.22999999999999' }],
    ['get_balance', { availableAmount: '0.23 CNY' }], ['get_balance', { availableAmount: -1 }], ['get_balance', { code: 503 }],
    ['get_balance', { withholdAmount: '14.9' }], ['get_balance', { userId: 'hidden' }],
  ] as const)('blocks inconsistent, failed and incomplete %s responses (%#)', async (name, changes) => {
    const { quote, replies } = fixture()
    Object.assign(replies[name], changes)
    if (name === 'get_script_detail' && !Object.keys(changes).length) Object.assign(replies[name], { projectId: undefined })
    await expect(quote()).rejects.toBeInstanceOf(OfficialQuoteError)
  })

  it.each([
    ['config', { modelId: 'different' }], ['config', { prompt: '   ' }], ['config', { genNum: -1 }], ['config', { duration: 16 }],
    ['config', { duration: 3 }], ['config', { duration: 4.5 }], ['config', { duration: 'unlimited' }],
    ['config', { genType: 2 }], ['config', { genType: 4 }], ['config', { genType: 5 }],
    ['config', { episodeId: 44 }], ['config', { backupModelList: [42] }], ['config', { backupModelIds: [12] }],
    ['config', { materialList: [{ assetId: 9 }] }], ['config', { materialList: 'bad json' }],
    ['config', { materialList: [{ assetId: 4, voiceId: 15 }] }], ['config', { portraitStatus: 'pending' }],
    ['material', { referenceImageUrl: 'https://example.invalid/test.png' }], ['card', { materials: [{ assetId: 4, portraitId: 11 }] }],
    ['config', { speakerId: 123 }], ['config', { voiceId: 123 }], ['config', { portraitId: 25 }],
    ['config', { referenceImages: ['https://example.invalid/unsafe.jpg'] }], ['config', { prompt: 'https://example.invalid/unsafe' }],
    ['card', { scriptId: 88 }], ['card', { episodeId: undefined }], ['card', { modelConfig: '{' }], ['card', { modelConfig: null }],
    ['card', { materials: [{ assetId: 41 }] }], ['card', { materials: [{ assetId: 4, portraitAuthorized: false }] }],
    ['material', { storyboardId: 33 }], ['material', { assetMaterialId: 24 }], ['material', { materialType: 'audio' }],
    ['material', { assetMaterialId: null }], ['material', { assetId: null }], ['material', { isAuthorized: false }],
    ['material', { sortOrder: 2 }], ['material', { materialUrl: 'https://example.invalid/unapproved.jpg' }],
    ['rate', { modelTypeDesc: '图片' }], ['rate', { code: '403' }], ['rate', { standardId: 5 }], ['rate', { platformId: 'other' }],
    ['rate', { unitPrice: '0' }], ['rate', { unitDivisor: 0 }], ['rate', { unitDivisor: 10 }], ['rate', { unitPrice: null }],
    ['rate', { unitPrice: '1e-8' }], ['rate', { unit: '元/张' }], ['rate', { unit: 1 }], ['rate', { unit: '元/分钟(1系数)' }],
    ['rate', { genTypes: [{ type: 3 }] }], ['rate', { genType: 3 }], ['rate', { duration: 8 }], ['rate', { minDuration: 5 }],
    ['spec', { modelId: 'wrong' }], ['spec', { ratio: '1:1' }], ['spec', { unit: '元/秒' }],
    ['spec', { videoStandardId: 10 }], ['spec', { quality: 'medium', price: '8' }], ['spec', { unitPrice: '8' }],
  ] as const)('stops on an unsafe %s field before the funds read (%#)', async (target, changes) => {
    const f = fixture()
    Object.assign(f[target], changes)
    await expect(f.quote()).rejects.toBeInstanceOf(OfficialQuoteError)
    expect(f.read.mock.calls.some(([request]) => request.name === 'get_balance')).toBe(false)
  })

  it.each([{ authorized: false }, { voiceAuthorized: false }, { portraitAuthorized: false }, { deleted: 1 },
    { source: 'library' }, { authorizationStatus: 'pending' }, { hsAssetStatus: 'Rejected' }, { extAssetStatus: 'Inactive' }])(
    'blocks restricted or unverified parent and version rows %j', async (status) => {
      for (const parent of [true, false]) {
        const { quote, replies } = fixture()
        const asset = replies.list_assets.assets[0]!
        Object.assign(parent ? asset : asset.materials[0]!, status)
        // A library parent is rejected by projectAssets before any individual version is evaluated.
        const outsideProject = parent && 'source' in status
        await expect(quote()).rejects.toMatchObject(outsideProject
          ? { name: 'OfficialProductionError', code: 'JUBIAN_MCP_TARGET_UNVERIFIED' }
          : { name: 'OfficialQuoteError', code: 'JUBIAN_MCP_QUOTE_RIGHTS' })
      }
    })

  it('does not substitute a second tariff or duplicated specification when identity is ambiguous', async () => {
    const { quote, replies, rate, spec } = fixture()
    replies.list_charge_standards = { total: 2, models: [rate, { ...rate, unitPrice: '0.8' }] }
    await expect(quote()).rejects.toMatchObject({ code: 'JUBIAN_MCP_QUOTE_TARIFF' })
    replies.list_charge_standards = { total: 1, models: [rate] }
    replies.list_video_standards = { total: 2, standards: [spec, spec] }
    await expect(quote()).rejects.toMatchObject({ code: 'JUBIAN_MCP_QUOTE_SPEC' })
  })
})

describe('image scope and selection', () => {
  it('quotes asset and fusion images from the image tariff, using the project style and exact selected quality', async () => {
    const { quote, image, fusion, replies, imageSpec, imageReplies } = fixture()
    const initial = await quote(image)
    expect(initial.estimateCny).toBe('0.18')
    expect(initial.basis).toContain('0.18 元/张')
    expect(initial.rightsNotice).toContain('未挂载')
    expect((await quote(fusion)).fingerprint).not.toBe(initial.fingerprint)
    replies.get_script_detail.scriptStyle = 5
    expect((await quote(image)).fingerprint).not.toBe(initial.fingerprint)
    const medium = { ...imageSpec, quality: 'medium' }, high = { ...imageSpec, videoStandardId: 16, quality: 'high' }
    imageReplies.list_video_standards = { total: 2, standards: [medium, high] }
    await expect(quote(image)).rejects.toMatchObject({ code: 'JUBIAN_MCP_QUOTE_SPEC' })
    const selected = await quote({ ...image, args: { ...image.args, quality: 'high', genNum: 3 } })
    expect(selected.estimateCny).toBe('0.54')
    expect(selected.basis).toContain('规格 16')
  })

  it('binds host-resolved project references without disclosing them or the prompts in a read', async () => {
    const { quote, image, read } = fixture()
    const urls = [MEDIA_ALLOWED_ORIGINS[0] + '/object-A.png', MEDIA_ALLOWED_ORIGINS[0] + '/object-B.png']
    const args = { ...image.args, imageUrls: urls }
    const before = await quote({ ...image, args })
    const after = await quote({ ...image, args: { ...args, imageUrls: [...urls].reverse() } })
    expect(before.fingerprint).not.toBe(after.fingerprint)
    expect(before.rightsNotice).toContain('图片 2 次')
    expect(JSON.stringify([before, after, read.mock.calls])).not.toMatch(/object-[AB]|https:|窗边|台灯/u)
    await expect(quote({ ...image, args: { ...args, imageUrls: ['https://example.invalid/external.png'] } }))
      .rejects.toMatchObject({ code: 'JUBIAN_MCP_QUOTE_MATERIAL' })
  })

  it('enforces supported image counts and refuses a foreign storyboard or episode', async () => {
    const { quote, image, fusion, imageRate, card } = fixture()
    await expect(quote({ ...image, args: { ...image.args, genNum: 16 } })).rejects.toMatchObject({ code: 'INVALID_ARGS' })
    Object.assign(imageRate, { modelName: 'Nano Banana' })
    await expect(quote({ ...image, args: { ...image.args, genNum: 2 } })).rejects.toMatchObject({ code: 'JUBIAN_MCP_QUOTE_SPEC' })
    card.episodeId = 12
    await expect(quote(fusion)).rejects.toMatchObject({ code: 'JUBIAN_MCP_QUOTE_SCOPE' })
    card.scriptId = 24
    await expect(quote({ ...fusion, args: { ...fusion.args, episodeId: undefined } })).rejects.toMatchObject({ code: 'JUBIAN_MCP_QUOTE_SCOPE' })
  })
})
