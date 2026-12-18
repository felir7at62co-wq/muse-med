import { describe, expect, it } from 'vitest'
import { assetCoversEpisode, buildSubjectSelection, selectionState, trustedSubjectId, trustedSubjectKey,
  verifySubjectSelection } from '../src/selection.ts'

it('matches only declared episode numbers and inclusive positive ranges', () => {
  for (const episode of [1, 23, 50]) expect(assetCoversEpisode(['1-50'], episode)).toBe(true)
  expect(assetCoversEpisode([false, 1, '3 至 5', '7'], 7)).toBe(true)
  expect(assetCoversEpisode(['all'], 6)).toBe(true)
  expect(assetCoversEpisode([6], 6)).toBe(true)
  for (const invalid of [false, 'draft 1-50', '3-1', '0-7', '1-9007199254740999', '23-50']) {
    expect(assetCoversEpisode([invalid], 2)).toBe(false)
  }
  expect(assetCoversEpisode(['1–2'], 3)).toBe(false)
})

const PROMPT = '雨夜街头 @[陆沉舟](lead) 与 @[苏晚](guest)'
const URL_LEAD = 'https://jubian-aigc.tos-cn-beijing.volces.com/prod/lead.jpg'
const URL_GUEST = 'https://jubian-aigc.tos-cn-beijing.volces.com/prod/guest.jpg'

const STORYBOARD = {
  id: 916953,
  scriptId: 2708,
  // What the provider stores on every storyboard it holds, generated or not.
  isGenerate: 1,
  storyboardName: '第1集-分镜1',
  createTime: '2026-09-01 10:00:00',
  modelConfig: JSON.stringify({ prompt: PROMPT, ratio: '9:16', resolution: '720p', genNum: 1, duration: 8 }),
  storyboardMaterialList: [],
}

const ROWS = [
  { id: 1, assetId: 81285, scriptId: 2708, hsAssetId: 'asset-lead', assetUrl: URL_LEAD, assetName: '陆沉舟｜西装',
    hsAssetStatus: 'Active', isUsed: 1 },
  { id: 2, assetId: 83670, scriptId: 2708, hsAssetId: 'asset-guest', assetUrl: URL_GUEST, assetName: '苏晚｜风衣',
    hsAssetStatus: 'Active', isUsed: '1' },
]
const PARENTS = [
  { id: 81285, scriptId: 2708, assetUrl: URL_LEAD, delFlag: 0 },
  { id: 83670, scriptId: 2708, assetUrl: URL_GUEST, delFlag: 0 },
]

const SELECTIONS = [{ material_key: 'lead', asset_id: 81285 }, { material_key: 'guest', asset_id: 83670 }]

const oneSubject = () => ({ storyboard: { ...STORYBOARD, modelConfig: { prompt: '@[陆沉舟](lead)' } },
  selections: [SELECTIONS[0]!], subjectRows: [ROWS[0]!], parentAssets: [PARENTS[0]!] })

describe('subject selection planning', () => {
  it('saves both reference sources and repairs a conflicting config before reporting already_applied', () => {
    const first = buildSubjectSelection({ storyboard: STORYBOARD, selections: SELECTIONS,
      subjectRows: ROWS, parentAssets: PARENTS })
    const references = first.payload.storyboardMaterialList as Record<string, unknown>[]
    expect((JSON.parse(String(first.payload.modelConfig)) as Record<string, unknown>).materialList).toEqual(references)
    const stale = { ...first.payload, modelConfig: JSON.stringify({ prompt: PROMPT,
      materialList: [{ ...references[0], assetId: 'different' }, references[1]] }) }
    expect(verifySubjectSelection(stale, first.after).matches).toBe(false)
    const repaired = buildSubjectSelection({ storyboard: stale, selections: SELECTIONS,
      subjectRows: ROWS, parentAssets: PARENTS })
    expect(repaired.status).toBe('ready')
    expect(verifySubjectSelection(repaired.payload, repaired.after).matches).toBe(true)
    expect(buildSubjectSelection({ storyboard: repaired.payload, selections: SELECTIONS,
      subjectRows: ROWS, parentAssets: PARENTS }).status).toBe('already_applied')
  })

  it('requires both planned reference sources on explicit selection readback', () => {
    const first = buildSubjectSelection(oneSubject())
    expect(verifySubjectSelection({ ...first.payload, modelConfig: { prompt: '@[陆沉舟](lead)' } }, first.after).matches)
      .toBe(false)
  })

  it('rejects malformed config reference lists in planning and verification', () => {
    const first = buildSubjectSelection(oneSubject())
    const storyboard = { ...first.payload, modelConfig: { prompt: '@[陆沉舟](lead)', materialList: {} } }
    expect(() => buildSubjectSelection({ ...oneSubject(), storyboard })).toThrow()
    expect(() => verifySubjectSelection(storyboard, first.after)).toThrow()
  })

  it('preserves uploaded audio while replacing the ordered character image selections', () => {
    const audio = { materialType: 'audio', materialKey: 'voice-lead', materialUrl: 'https://x/voice.wav',
      fileName: '陆沉舟声线', sortOrder: 1 }
    const plan = buildSubjectSelection({ storyboard: { ...STORYBOARD, storyboardMaterialList: [audio],
      modelConfig: JSON.stringify({ prompt: `${PROMPT} 声音 @[陆沉舟声线](voice-lead)` }) },
    selections: SELECTIONS, subjectRows: ROWS, parentAssets: PARENTS })
    expect((plan.payload.storyboardMaterialList as Record<string, unknown>[]).at(-1)).toEqual(audio)
    expect(plan.after.orderedMaterials.map(material => material.materialKey)).toEqual(['lead', 'guest', 'voice-lead'])
    expect(verifySubjectSelection({ ...plan.payload }, plan.after).matches).toBe(true)
  })

  it('keeps audio metadata corroborated only in the saved config across image reselection and readback', () => {
    const voice = { materialType: 'audio', materialKey: 'speech', materialUrl: 'https://x/voice.wav',
      fileName: 'sample.wav', sortOrder: 1 }
    const full = { ...voice, materialName: 'sample', audioDuration: 1.85 }
    const modelConfig = { modelId: 'happywan', platformId: 'JI_MENG', resolution: '480p',
      prompt: `${PROMPT} @[sample](speech)`, materialList: [full] }
    const storyboard = { ...STORYBOARD, modelConfig, storyboardMaterialList: [voice] }
    const input = { storyboard, selections: SELECTIONS, subjectRows: ROWS, parentAssets: PARENTS }
    const plan = buildSubjectSelection(input)
    const images = (plan.payload.storyboardMaterialList as Record<string, unknown>[]).slice(0, 2)
    expect(plan.payload.modelConfig).toMatchObject({ materialList: [...images, full] })
    const readback = { ...plan.payload, storyboardMaterialList: [...images, voice] }
    expect(verifySubjectSelection(readback, plan.after).matches).toBe(true)
    expect(buildSubjectSelection({ ...input, storyboard: readback }).status).toBe('already_applied')
    expect(verifySubjectSelection({ ...readback, modelConfig: { ...modelConfig, materialList: readback.storyboardMaterialList } },
      plan.after).matches).toBe(false)
    expect(verifySubjectSelection(plan.payload, plan.after).matches).toBe(true)
    const withoutMetadata = { ...storyboard, modelConfig: { ...modelConfig, materialList: [voice] } }
    expect(buildSubjectSelection({ ...input, storyboard: withoutMetadata }).payload.storyboardMaterialList)
      .toEqual([...images, voice])
    for (const other of [{ platformId: 'HH' }, { resolution: '720p' }, { modelId: 'other' }]) {
      const otherBoard = { ...storyboard, modelConfig: { ...modelConfig, ...other } }
      const unchanged = buildSubjectSelection({ ...input, storyboard: otherBoard })
      expect(unchanged.payload.storyboardMaterialList).toEqual([...images, voice])
      expect(unchanged.after).toEqual(selectionState([...images, voice], modelConfig.prompt))
    }
    for (const conflicting of [{ ...voice, audioDuration: 2 }, { ...voice, materialName: 'other' }]) {
      expect(() => buildSubjectSelection({ ...input, storyboard: { ...storyboard, storyboardMaterialList: [conflicting] } }))
        .toThrow('AUDIO_REFERENCE_CONFLICT')
    }
    for (const conflict of [[full, full], [{ ...full, materialUrl: 'https://x/another.wav' }], [{ ...full, materialKey: 'other' }]]) {
      const inconsistent = { ...storyboard, modelConfig: { ...modelConfig, materialList: conflict } }
      expect(() => buildSubjectSelection({ ...input, storyboard: inconsistent }))
        .toThrow('AUDIO_REFERENCE_CONFLICT')
    }
  })

  it('binds the trusted hsAssetId, the official URL and one-based order', () => {
    const plan = buildSubjectSelection({ storyboard: STORYBOARD, selections: SELECTIONS,
      subjectRows: ROWS, parentAssets: PARENTS })
    expect(plan.status).toBe('ready')
    expect(plan.paidRequests).toBe(0)
    expect(plan.payload.isGenerate).toBe(0)
    expect(plan.payload.storyboardMaterialList).toEqual([
      { assetId: 'asset-lead', materialAssetId: 81285, fileName: '陆沉舟｜西装', materialKey: 'lead',
        materialType: 'image', materialUrl: URL_LEAD, sortOrder: 1 },
      { assetId: 'asset-guest', materialAssetId: 83670, fileName: '苏晚｜风衣', materialKey: 'guest',
        materialType: 'image', materialUrl: URL_GUEST, sortOrder: 2 },
    ])
    expect(plan.after.orderedMaterials.map(material => material.materialKey)).toEqual(['lead', 'guest'])
  })

  it('refuses a selection order that disagrees with the prompt', () => {
    expect(() => buildSubjectSelection({ storyboard: STORYBOARD,
      selections: [SELECTIONS[1]!, SELECTIONS[0]!], subjectRows: ROWS, parentAssets: PARENTS })).toThrow()
  })

  it('refuses a row that is not confirmed for use, not active, or missing its trusted id', () => {
    const cases = [
      { ...ROWS[0]!, isUsed: 0 },
      { ...ROWS[0]!, hsAssetStatus: 'Inactive' },
      { ...ROWS[0]!, hsAssetId: '' },
    ]
    for (const broken of cases) {
      expect(() => buildSubjectSelection({ storyboard: STORYBOARD, selections: [SELECTIONS[0]!],
        subjectRows: [broken], parentAssets: [PARENTS[0]!] })).toThrow()
    }
  })

  it('refuses a row whose official URL disagrees with the parent asset', () => {
    expect(() => buildSubjectSelection({ storyboard: STORYBOARD, selections: [SELECTIONS[0]!],
      subjectRows: [ROWS[0]!], parentAssets: [{ id: 81285, scriptId: 2708, assetUrl: URL_GUEST }] })).toThrow()
  })

  it('refuses two parents that share one trusted identity', () => {
    expect(() => buildSubjectSelection({ storyboard: STORYBOARD, selections: SELECTIONS,
      subjectRows: [ROWS[0]!, { ...ROWS[1]!, hsAssetId: 'asset-lead' }], parentAssets: PARENTS })).toThrow()
  })

  it('refuses a selection that resolves to no unique subject row', () => {
    expect(() => buildSubjectSelection({ storyboard: STORYBOARD, selections: [SELECTIONS[0]!],
      subjectRows: [], parentAssets: [PARENTS[0]!] })).toThrow()
    expect(() => buildSubjectSelection({ storyboard: STORYBOARD, selections: [SELECTIONS[0]!],
      subjectRows: [ROWS[0]!, { ...ROWS[0]!, id: 9 }], parentAssets: [PARENTS[0]!] })).toThrow()
  })

  it('identifies a removed parent even when its material disappeared from the picker', () => {
    expect(() => buildSubjectSelection({ ...oneSubject(), subjectRows: [],
      parentAssets: [{ ...PARENTS[0]!, delFlag: '1' }] }))
      .toThrow('PRE_PUT_ASSET_REMOVED: parent asset 81285 was removed remotely')
  })

  it('identifies missing or ambiguous active materials before selection is written', () => {
    for (const rows of [[], [ROWS[0]!, { ...ROWS[0]!, id: 9 }]]) {
      expect(() => buildSubjectSelection({ ...oneSubject(), subjectRows: rows }))
        .toThrow(`PRE_PUT_SUBJECT_UNAVAILABLE: parent asset 81285 has ${rows.length} active confirmed materials`)
    }
  })

  it('reports an already saved selection as a no-op instead of a second write', () => {
    const first = buildSubjectSelection({ storyboard: STORYBOARD, selections: SELECTIONS,
      subjectRows: ROWS, parentAssets: PARENTS })
    const saved = { ...first.payload, isGenerate: 1 }
    const second = buildSubjectSelection({ storyboard: saved, selections: SELECTIONS,
      subjectRows: ROWS, parentAssets: PARENTS })
    expect(second.status).toBe('already_applied')
    expect(second.nextAction).toBeNull()
  })

  it('verifies saved keyed fields independently of physical provider order', () => {
    const plan = buildSubjectSelection({ storyboard: STORYBOARD, selections: SELECTIONS,
      subjectRows: ROWS, parentAssets: PARENTS })
    const saved = { ...plan.payload, isGenerate: 1 }
    expect(verifySubjectSelection(saved, plan.after)).toMatchObject({ matches: true, is_generate: 1 })
    const reversed = { ...saved, storyboardMaterialList: [...plan.payload.storyboardMaterialList as unknown[]].reverse() }
    expect(verifySubjectSelection(reversed, plan.after).matches).toBe(true)
  })

  it('keeps provider-owned material fields out of the compared state but inside the payload', () => {
    const existing = [{ materialKey: 'lead', assetId: 'stale', materialUrl: 'https://stale/x.jpg',
      materialAssetId: 1, materialType: 'image', sortOrder: 1, id: 55, createTime: '2026-01-01' },
    { materialKey: 'guest', assetId: 'asset-guest', materialUrl: URL_GUEST, materialAssetId: 83670,
      materialType: 'image', sortOrder: 2, id: 56 }]
    const plan = buildSubjectSelection({ storyboard: { ...STORYBOARD, storyboardMaterialList: existing },
      selections: SELECTIONS, subjectRows: ROWS, parentAssets: PARENTS })
    expect(plan.before.orderedMaterialsSha256).not.toBe(plan.after.orderedMaterialsSha256)
    expect(plan.after.orderedMaterials[0]).toEqual({ assetId: 'asset-lead', materialKey: 'lead',
      assetName: '陆沉舟｜西装', sortOrder: 1 })
    const payload = plan.payload.storyboardMaterialList as Record<string, unknown>[]
    expect(payload[0]).toMatchObject({ id: 55 })
    expect(payload[1]).toMatchObject({ id: 56 })
  })

  it('round-trips a serialized material list as JSON', () => {
    const serialized = JSON.stringify([{ materialKey: 'lead', assetId: 'asset-lead', materialUrl: URL_LEAD,
      materialAssetId: 81285, materialType: 'image', sortOrder: 1 }, { materialKey: 'guest',
      assetId: 'asset-guest', materialUrl: URL_GUEST, materialAssetId: 83670, materialType: 'image', sortOrder: 2 }])
    const plan = buildSubjectSelection({ storyboard: { ...STORYBOARD, storyboardMaterialList: serialized },
      selections: SELECTIONS, subjectRows: ROWS, parentAssets: PARENTS })
    expect(typeof plan.payload.storyboardMaterialList).toBe('string')
    expect(JSON.parse(plan.payload.storyboardMaterialList as string)).toHaveLength(2)
  })

  it.each([
    ['unconfirmed', { isUsed: 0 }], ['boolean confirmation', { isUsed: true }],
    ['inactive', { hsAssetStatus: 'Inactive' }], ['missing status', { hsAssetStatus: null }],
    ['blank identity', { hsAssetId: '  ' }], ['invalid identity', { hsAssetId: false }],
    ['foreign project', { scriptId: 1 }], ['invalid URL', { assetUrl: 'http://x/lead.jpg' }],
  ])('rejects a %s subject after the prompt markers have matched', (_label, overrides) => {
    const input = oneSubject()
    expect(() => buildSubjectSelection({ ...input, subjectRows: [{ ...ROWS[0]!, ...overrides }] }))
      .toThrow(expect.objectContaining({ code: 'CONTRACT_CHANGED' }))
  })

  it.each([{ scriptId: 1 }, { assetUrl: URL_GUEST }, { delFlag: '1' }])
  ('rejects a parent that disagrees with its active picker row: %j', (overrides) => {
    expect(() => buildSubjectSelection({ ...oneSubject(), parentAssets: [{ ...PARENTS[0]!, ...overrides }] }))
      .toThrow(expect.objectContaining({ code: 'CONTRACT_CHANGED' }))
  })

  it('requires exactly one parent and one material per selected key', () => {
    const input = oneSubject()
    expect(() => buildSubjectSelection({ ...input, subjectRows: [] }))
      .toThrow(expect.objectContaining({ code: 'CONTRACT_CHANGED' }))
    for (const parentAssets of [[], [PARENTS[0]!, PARENTS[0]!]]) {
      expect(() => buildSubjectSelection({ ...input, parentAssets }))
        .toThrow(expect.objectContaining({ code: 'CONTRACT_CHANGED' }))
    }
    expect(() => buildSubjectSelection({ ...input, storyboard: { ...input.storyboard,
      storyboardMaterialList: [{ materialKey: 'lead' }, { materialKey: 'lead' }] } }))
      .toThrow(expect.objectContaining({ code: 'CONTRACT_CHANGED' }))
  })

  it('refuses an audio marker that collides with a selected image marker', () => {
    const input = oneSubject()
    expect(() => buildSubjectSelection({ ...input, storyboard: { ...input.storyboard,
      storyboardMaterialList: [{ materialType: 'audio', materialKey: 'lead', sortOrder: 1,
        materialUrl: 'https://x/voice.wav' }] } }))
      .toThrow(expect.objectContaining({ code: 'CONTRACT_CHANGED' }))
  })

  it('ignores unrelated wire rows with missing identifiers when resolving a subject', () => {
    const input = oneSubject()
    const plan = buildSubjectSelection({ ...input,
      subjectRows: [{ assetId: null }, { assetId: '' }, ...input.subjectRows],
      parentAssets: [{ id: null }, { id: '' }, ...input.parentAssets],
      storyboard: { ...input.storyboard, storyboardMaterialList: [{ materialKey: null }, { materialKey: '' }] } })
    expect(plan.payload.storyboardMaterialList).toEqual([expect.objectContaining({
      assetId: 'asset-lead', materialAssetId: 81285, materialKey: 'lead', materialUrl: URL_LEAD })])
  })

  it('rejects one trusted subject represented by numeric and string identities on different parents', () => {
    expect(() => buildSubjectSelection({ storyboard: STORYBOARD, selections: SELECTIONS,
      subjectRows: [{ ...ROWS[0]!, hsAssetId: 12 }, { ...ROWS[1]!, hsAssetId: '12' }], parentAssets: PARENTS }))
      .toThrow(expect.objectContaining({ code: 'CONTRACT_CHANGED' }))
  })

  it.each([
    { selections: [{ material_key: ' ', asset_id: 81285 }] },
    { selections: [{ material_key: 'lead', asset_id: -1 }] },
    { selections: [SELECTIONS[0]!, SELECTIONS[0]!] },
    { selections: [{ material_key: 'lead', asset_id: 81285 }, { material_key: 'guest', asset_id: 81285 }] },
  ])('refuses ambiguous or empty requested selections before producing a payload: %j', ({ selections }) => {
    expect(() => buildSubjectSelection({ ...oneSubject(), selections }))
      .toThrow(expect.objectContaining({ code: 'CONTRACT_CHANGED' }))
  })

  it('clears images only when the current prompt has no image references, preserving audio', () => {
    const audio = { materialType: 'audio', materialKey: 'voice', fileName: '声音', materialUrl: 'https://example.test/voice.wav', sortOrder: 1 }
    const plan = buildSubjectSelection({ ...oneSubject(), selections: [], storyboard: { ...STORYBOARD,
      modelConfig: { prompt: '当前镜头只有声音 @[声音](voice)' }, storyboardMaterialList: [audio] } })
    expect(plan.payload.storyboardMaterialList).toEqual([audio])
    expect(plan.payload.isGenerate).toBe(0)
    expect(() => buildSubjectSelection({ ...oneSubject(), selections: [] }))
      .toThrow(expect.objectContaining({ code: 'INVALID_ARGUMENT' }))
  })

  it.each([
    { storyboardMaterialList: '{' }, { storyboardMaterialList: {} }, { storyboardMaterialList: [null] },
    { modelConfig: '{' }, { modelConfig: [] }, { modelConfig: { prompt: 1 } },
  ])('refuses unreadable provider fields: %j', (overrides) => {
    const input = oneSubject()
    expect(() => buildSubjectSelection({ ...input, storyboard: { ...input.storyboard, ...overrides } }))
      .toThrow(expect.objectContaining({ code: 'CONTRACT_CHANGED' }))
  })
})

describe('trusted subject identity helpers', () => {
  it('treats numeric and numeric-string ids as one subject and other strings as distinct', () => {
    expect(trustedSubjectKey(12)).toBe('number:12')
    expect(trustedSubjectKey('12')).toBe('number:12')
    expect(trustedSubjectKey('asset-12')).toBe('string:asset-12')
    expect(trustedSubjectId('asset-lead')).toBe('asset-lead')
    expect(trustedSubjectId(12)).toBe(12)
    expect(trustedSubjectId(true)).toBeNull()
    expect(trustedSubjectId(1.5)).toBeNull()
  })

  it('hashes the same state for two equal material lists', () => {
    const materials = [{ materialKey: 'a', assetId: 'x', materialUrl: URL_LEAD, sortOrder: 1 }]
    expect(selectionState(materials, PROMPT)).toEqual(selectionState([...materials], PROMPT))
  })

  it('normalizes optional wire names and order without inventing missing values', () => {
    expect(trustedSubjectId('  ')).toBeNull()
    expect(trustedSubjectKey('0')).toBe('string:0')
    const state = selectionState([{ assetId: 12, materialKey: 1, materialName: 'name', imageUrl: URL_LEAD,
      sortOrder: null }, { fileName: 'fallback' }, {}], PROMPT)
    expect(state.orderedMaterials).toEqual([
      { assetId: '12', materialKey: '1', assetName: 'name', sortOrder: null },
      { assetId: null, materialKey: null, assetName: 'fallback', sortOrder: null },
      { assetId: null, materialKey: null, assetName: null, sortOrder: null },
    ])
  })
})


describe('selection readback normalization', () => {
  it('accepts repeated references in the prompt without adding materials twice', () => {
    const storyboard = { ...STORYBOARD, modelConfig: JSON.stringify({ prompt: `${PROMPT}\n素材：@[陆沉舟](lead)` }) }
    const plan = buildSubjectSelection({ storyboard, selections: SELECTIONS, subjectRows: ROWS, parentAssets: PARENTS })
    expect(plan.after.orderedMaterials).toHaveLength(2)
  })

  it('compares saved identities and URLs rather than added server metadata or numeric wire spelling', () => {
    const plan = buildSubjectSelection({ storyboard: STORYBOARD, selections: SELECTIONS, subjectRows: ROWS, parentAssets: PARENTS })
    const saved: Record<string, unknown>[] = (plan.payload.storyboardMaterialList as Record<string, unknown>[]).map((m, i) => ({
      ...m, id: i + 100, createTime: '2026-09-29', providerLabel: 'saved',
      assetName: m.fileName, materialAssetId: String(m.materialAssetId), sortOrder: String(m.sortOrder),
    }))
    expect(verifySubjectSelection({ ...plan.payload, storyboardMaterialList: saved }, plan.after).matches).toBe(true)
    saved[0]!.materialUrl = 'https://example.test/wrong.jpg'
    expect(verifySubjectSelection({ ...plan.payload, storyboardMaterialList: saved }, plan.after).matches).toBe(false)
  })

  it('rejects readback fields that no longer contain the planned material list or prompt', () => {
    const plan = buildSubjectSelection(oneSubject())
    for (const overrides of [{ storyboardMaterialList: {} }, { modelConfig: { prompt: null } }]) {
      expect(() => verifySubjectSelection({ ...plan.payload, ...overrides }, plan.after))
        .toThrow(expect.objectContaining({ code: 'CONTRACT_CHANGED' }))
    }
  })
})

describe('keyed selection readback and audio protection', () => {
  it.each([
    '@[陆沉舟](lead) @[音频1](lead)',
    '@[音频1](lead) @[陆沉舟](lead)',
  ])('refuses mixed image/audio use of a repeated key in %s', (prompt) => {
    expect(() => buildSubjectSelection({ ...oneSubject(),
      storyboard: { ...STORYBOARD, modelConfig: { prompt } } })).toThrow('AUDIO_MARKER_NOT_ALLOWED')
  })

  it('accepts physical readback reorder and avoids a second selection write', () => {
    const first = buildSubjectSelection({ storyboard: STORYBOARD, selections: SELECTIONS,
      subjectRows: ROWS, parentAssets: PARENTS })
    const saved = { ...first.payload,
      storyboardMaterialList: [...first.payload.storyboardMaterialList as Record<string, unknown>[]].reverse() }
    expect(verifySubjectSelection(saved, first.after).matches).toBe(true)
    expect(buildSubjectSelection({ storyboard: saved, selections: SELECTIONS,
      subjectRows: [...ROWS].reverse(), parentAssets: [...PARENTS].reverse() }).status).toBe('already_applied')
  })

  it('preserves interleaved audio by key and never turns an audio marker into an image', () => {
    const audio = { materialType: 'audio', materialKey: 'voice', materialUrl: 'https://media.example/voice.wav', sortOrder: 1 }
    const storyboard = { ...STORYBOARD, storyboardMaterialList: [audio],
      modelConfig: { prompt: '@[陆沉舟](lead) @[声音](voice) @[苏晚](guest)' } }
    const plan = buildSubjectSelection({ storyboard, selections: SELECTIONS, subjectRows: ROWS, parentAssets: PARENTS })
    expect((plan.payload.storyboardMaterialList as Record<string, unknown>[]).map(material => material.materialKey))
      .toEqual(['lead', 'voice', 'guest'])
    expect(() => buildSubjectSelection({ storyboard, selections: [{ material_key: 'voice', asset_id: 81285 }],
      subjectRows: ROWS, parentAssets: PARENTS })).toThrow()
    expect(() => buildSubjectSelection({ storyboard: { ...STORYBOARD,
      modelConfig: { prompt: '@[音频1 (陆沉舟)](voice)' } }, selections: [{ material_key: 'voice', asset_id: 81285 }],
    subjectRows: ROWS, parentAssets: PARENTS })).toThrow('AUDIO_MARKER_NOT_ALLOWED')
  })

  it('refuses an audio-category parent even with a generic image marker name', () => {
    expect(() => buildSubjectSelection({ ...oneSubject(), parentAssets: [{ ...PARENTS[0]!, assetType: 4 }] })).toThrow()
  })

  it.each(['assetId', 'materialAssetId', 'materialKey', 'materialType', 'materialUrl', 'sortOrder'])
  ('still detects a changed %s after physical readback reorder', (field) => {
    const plan = buildSubjectSelection({ storyboard: STORYBOARD, selections: SELECTIONS, subjectRows: ROWS, parentAssets: PARENTS })
    const changed = [...plan.payload.storyboardMaterialList as Record<string, unknown>[]].reverse()
      .map((material, index) => index === 0 ? { ...material, [field]: field === 'sortOrder' ? 9 : 'changed' } : material)
    expect(verifySubjectSelection({ ...STORYBOARD, storyboardMaterialList: changed }, plan.after).matches).toBe(false)
  })
})

it.each([null, ' ', 'voice', 'unused'])('refuses missing, duplicated or unreferenced preserved audio key %j', (key) => {
  const audio = { materialType: 'audio', materialKey: 'voice', materialUrl: 'https://media.example/voice.wav', sortOrder: 1 }
  const materials = key === 'voice' ? [audio, { ...audio }] : [{ ...audio, materialKey: key }]
  expect(() => buildSubjectSelection({ storyboard: { ...STORYBOARD, storyboardMaterialList: materials,
    modelConfig: { prompt: PROMPT + ' @[声音](voice)' } }, selections: SELECTIONS, subjectRows: ROWS, parentAssets: PARENTS }))
    .toThrow(expect.objectContaining({ code: 'CONTRACT_CHANGED' }))
})

describe('explicitly unused subject history', () => {
  it.each([0, ' 0 '])('ignores only explicitly unused flag %j before or after the current row', (flag) => {
    const old = { ...ROWS[0]!, id: 99, isUsed: flag, hsAssetId: 'asset-old', assetUrl: 'https://example.test/old.jpg' }
    for (const subjectRows of [[old, ...ROWS], [...ROWS, old]]) {
      const plan = buildSubjectSelection({ storyboard: STORYBOARD, selections: SELECTIONS, subjectRows, parentAssets: PARENTS })
      expect(plan.payload.storyboardMaterialList).toMatchObject([
        { assetId: 'asset-lead', materialAssetId: 81285, materialUrl: URL_LEAD },
        { assetId: 'asset-guest', materialAssetId: 83670 },
      ])
      expect(plan.paidRequests).toBe(0)
    }
  })
  it.each([
    { isUsed: 1, hsAssetStatus: 'Pending' }, { isUsed: 1, hsAssetStatus: 'Active' },
    { isUsed: null, hsAssetStatus: 'Active' }, { isUsed: false, hsAssetStatus: 'Active' },
    { isUsed: 'unknown', hsAssetStatus: 'Active' }, { isUsed: 1, hsAssetStatus: null },
  ])('refuses ambiguity when the second row is not explicitly unused: %j', (fields) => {
    const other = { ...ROWS[0]!, id: 99, ...fields, hsAssetId: 'asset-old', assetUrl: 'https://example.test/old.jpg' }
    expect(() => buildSubjectSelection({ storyboard: STORYBOARD, selections: SELECTIONS,
      subjectRows: [other, ...ROWS], parentAssets: PARENTS })).toThrow()
  })
  it.each([
    { label: 'wrong project', row: { ...ROWS[0]!, scriptId: 9999 }, parent: PARENTS[0]! },
    { label: 'wrong URL', row: { ...ROWS[0]!, assetUrl: URL_GUEST }, parent: PARENTS[0]! },
    { label: 'deleted parent', row: ROWS[0]!, parent: { ...PARENTS[0]!, delFlag: 1 } },
  ])('keeps the $label check with an unused historical row', ({ row, parent }) => {
    const old = { ...ROWS[0]!, id: 99, isUsed: 0 }
    expect(() => buildSubjectSelection({ ...oneSubject(), subjectRows: [old, row], parentAssets: [parent] })).toThrow()
  })
})


it('replaces stale material name aliases when an explicit asset selection changes', () => {
  const first = buildSubjectSelection({ ...oneSubject(), storyboard: { ...oneSubject().storyboard,
    storyboardMaterialList: [{ materialKey: 'lead', assetId: 'unrelated-subject', materialAssetId: 1,
      assetName: '无关大厅', materialName: '无关大厅', fileName: '无关大厅',
      materialType: 'image', materialUrl: 'https://example.test/hall.jpg', sortOrder: 1 }] } })
  expect((first.payload.storyboardMaterialList as Record<string, unknown>[])[0]).toMatchObject({
    assetId: 'asset-lead', materialAssetId: 81285, materialUrl: URL_LEAD,
    assetName: '陆沉舟｜西装', materialName: '陆沉舟｜西装', fileName: '陆沉舟｜西装',
  })
})

describe('replacement image channel identity', () => {
  const oldChannel = { extAssetId: 'asset-old-channel', extGroupId: 'group-old-channel' }
  const newChannel = { extAssetId: 'asset-new-channel', extGroupId: 'group-new-channel' }

  function replacement(subjectChannel: Record<string, unknown> = {}, parentChannel: Record<string, unknown> = {}) {
    const input = oneSubject()
    const previous = { materialKey: 'lead', assetId: 'asset-old', hsAssetId: 'asset-old', materialAssetId: 9, fileName: '旧图',
      materialType: 'image', materialUrl: 'https://example.test/old.jpg', sortOrder: 1, ...oldChannel }
    return { ...input, storyboard: { ...input.storyboard, storyboardMaterialList: [previous],
      modelConfig: JSON.stringify({ ...input.storyboard.modelConfig, materialList: [previous] }) },
    subjectRows: [{ ...input.subjectRows[0], ...subjectChannel }],
    parentAssets: [{ ...input.parentAssets[0], ...parentChannel }] }
  }

  it.each([
    { source: 'active subject', subject: newChannel, parent: {} },
    { source: 'parent asset', subject: {}, parent: newChannel },
    { source: 'both sources', subject: newChannel, parent: newChannel },
    { source: 'active subject with matching parent group ID', subject: newChannel,
      parent: { extGroupId: newChannel.extGroupId } },
    { source: 'active subject with matching parent asset ID', subject: newChannel,
      parent: { extAssetId: newChannel.extAssetId } },
  ])('replaces the pair from $source in both lists under the same material key', ({ subject, parent }) => {
    const input = replacement(subject, parent)
    const plan = buildSubjectSelection(input)
    expect(plan.status).toBe('ready')
    expect(plan.payload.isGenerate).toBe(0)
    expect(plan.payload.storyboardMaterialList).toMatchObject([
      { materialKey: 'lead', assetId: 'asset-lead', hsAssetId: 'asset-lead', materialAssetId: 81285,
        materialUrl: URL_LEAD, ...newChannel },
    ])
    const storedConfig = JSON.parse(String(plan.payload.modelConfig)) as Record<string, unknown>
    expect(storedConfig.materialList).toEqual(plan.payload.storyboardMaterialList)
    expect(verifySubjectSelection(plan.payload, plan.after).matches).toBe(true)
    expect(buildSubjectSelection({ ...input, storyboard: plan.payload }).status).toBe('already_applied')
  })

  it.each(['extAssetId', 'extGroupId'] as const)('requires matching %s in both saved lists', (field) => {
    const input = replacement(newChannel)
    const plan = buildSubjectSelection(input)
    const [saved] = plan.payload.storyboardMaterialList as Record<string, unknown>[]
    const staleReference = { ...saved, [field]: oldChannel[field] }
    const staleStoryboard = { ...plan.payload, storyboardMaterialList: [staleReference] }
    const savedConfig = JSON.parse(String(plan.payload.modelConfig)) as Record<string, unknown>
    const staleConfig = { ...plan.payload, modelConfig: JSON.stringify({ ...savedConfig, materialList: [staleReference] }) }
    expect(verifySubjectSelection(staleStoryboard, plan.after).source_matches).toEqual({
      storyboardMaterialList: false, 'modelConfig.materialList': true,
    })
    expect(verifySubjectSelection(staleConfig, plan.after).source_matches).toEqual({
      storyboardMaterialList: true, 'modelConfig.materialList': false,
    })
    expect(buildSubjectSelection({ ...input, storyboard: staleStoryboard }).status).toBe('ready')
    expect(buildSubjectSelection({ ...input, storyboard: staleConfig }).status).toBe('ready')
  })

  it.each([
    { reason: 'only one field', subject: { extAssetId: newChannel.extAssetId }, parent: {} },
    { reason: 'split fields', subject: { extAssetId: newChannel.extAssetId }, parent: { extGroupId: newChannel.extGroupId } },
    { reason: 'only the parent group ID', subject: {}, parent: { extGroupId: newChannel.extGroupId } },
    { reason: 'only the previous image has a pair', subject: {}, parent: {} },
  ])('replaces with plain image identity when the new pair is incomplete ($reason)', ({ subject, parent }) => {
    const plan = buildSubjectSelection(replacement(subject, parent))
    expect(plan.status).toBe('ready')
    const [saved] = plan.payload.storyboardMaterialList as Record<string, unknown>[]
    expect(saved).toMatchObject({ materialKey: 'lead', assetId: 'asset-lead', materialUrl: URL_LEAD })
    // The previous image's pair must never be carried over to the new subject.
    expect(saved).not.toHaveProperty('extAssetId')
    expect(saved).not.toHaveProperty('extGroupId')
    expect(verifySubjectSelection(plan.payload, plan.after).matches).toBe(true)
  })

  it('uses the complete parent pair when the subject supplies a matching partial pair', () => {
    const plan = buildSubjectSelection(replacement({ extAssetId: newChannel.extAssetId }, newChannel))
    expect(plan.payload.storyboardMaterialList).toMatchObject([newChannel])
  })

  it.each([
    { reason: 'conflicting parent group ID', subject: newChannel, parent: { extGroupId: oldChannel.extGroupId } },
    { reason: 'conflicting parent asset ID', subject: newChannel, parent: { extAssetId: oldChannel.extAssetId } },
    { reason: 'conflicting complete pairs', subject: newChannel, parent: oldChannel },
    { reason: 'conflicting partial subject', subject: { extAssetId: oldChannel.extAssetId }, parent: newChannel },
  ])('refuses replacement only when the live records conflict ($reason)', ({ subject, parent }) => {
    expect(() => buildSubjectSelection(replacement(subject, parent)))
      .toThrow('Conflicting material channel IDs')
  })

  it('rejects a channel registration with a nontext ID', () => {
    const input = replacement({ ...newChannel, extAssetId: 123 }, newChannel)
    expect(() => buildSubjectSelection(input)).toThrow('Invalid material channel ID')
  })

  it('keeps the saved pair only when its saved sources agree without live channel information', () => {
    const saved = buildSubjectSelection(replacement(newChannel)).payload
    const [row] = saved.storyboardMaterialList as Record<string, unknown>[]
    const config = JSON.parse(String(saved.modelConfig)) as Record<string, unknown>
    expect(buildSubjectSelection({ ...oneSubject(), storyboard: saved }).status).toBe('already_applied')
    // Disagreeing saved sources cannot confirm a pair: the selection proceeds with plain image identity.
    const conflict = { ...saved, modelConfig: { ...config, materialList: [{ ...row, ...oldChannel }] } }
    const differentSubject = { ...saved, modelConfig: { ...config, materialList: [{ ...row, assetId: 'old-subject' }] } }
    for (const storyboard of [conflict, differentSubject]) {
      const plan = buildSubjectSelection({ ...oneSubject(), storyboard })
      expect(plan.status).toBe('ready')
      expect((plan.payload.storyboardMaterialList as Record<string, unknown>[])[0]).not.toHaveProperty('extAssetId')
    }
  })

  it('recovers the saved pair for the same subject with a historical imageUrl field', () => {
    const saved = buildSubjectSelection(replacement(newChannel)).payload
    const [row] = saved.storyboardMaterialList as Record<string, unknown>[]
    const { materialUrl, ...otherFields } = row!
    const legacy = { ...saved, storyboardMaterialList: [{ ...otherFields, imageUrl: materialUrl }] }
    const plan = buildSubjectSelection({ ...oneSubject(), storyboard: legacy })
    expect(plan.payload.storyboardMaterialList).toMatchObject([{ ...newChannel, materialUrl: URL_LEAD }])
    expect(verifySubjectSelection(plan.payload, plan.after).matches).toBe(true)
  })

  it('repairs an incomplete saved pair when the official subject supplies both channel IDs', () => {
    const input = replacement(newChannel)
    const incomplete = { ...input.storyboard.storyboardMaterialList[0], extGroupId: null }
    const plan = buildSubjectSelection({ ...input, storyboard: { ...input.storyboard, storyboardMaterialList: [incomplete] } })
    expect(plan.payload.storyboardMaterialList).toMatchObject([newChannel])
    expect(verifySubjectSelection(plan.payload, plan.after).matches).toBe(true)
  })

  it('keeps the legacy save and readback when the selected image carries no pair', () => {
    const input = oneSubject()
    const subjectRows = [{ ...input.subjectRows[0], extAssetId: '  ', extGroupId: '\t' }]
    const plan = buildSubjectSelection({ ...input, subjectRows })
    const [saved] = plan.payload.storyboardMaterialList as Record<string, unknown>[]
    expect(saved).not.toHaveProperty('extAssetId')
    expect(saved).not.toHaveProperty('extGroupId')
    expect(verifySubjectSelection(plan.payload, plan.after).matches).toBe(true)
    expect(buildSubjectSelection({ ...input, storyboard: plan.payload }).status).toBe('already_applied')
  })
})
