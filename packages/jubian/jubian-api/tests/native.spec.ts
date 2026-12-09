import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import {
  assertImageReferenceConsistency, audioMarkerName, buildNativeVideoPreview, childrenOf, classifyExistingNativeMatches,
  classifyNewNativeCandidates, isAudioMaterial, isRelatedTaskCandidate, markerLabel, MARKER_LABEL_MAX_CHARS, matchesNativeEpisode,
  nativeEpisodeScope, nativeModelSignature, nativeObservablePrompt, nativeResultUrls,
  normalizedPrompt, readBackIdentity, resolveVideoModel, validateVideoDuration, stableJson, stableSha256,
  subjectIdentitySignature, submissionSemantics, taskIdOf, taskSemanticFields, taskStatusOf,
  terminalOutcome, validateNativeVideoPreview, validatedVideoMaterials, wireText,
  responseRecords, storyboardMaterials,
} from '../src/native.ts'

const URL_LEAD = 'https://jubian-aigc.tos-cn-beijing.volces.com/prod/lead.jpg'
const URL_GUEST = 'https://jubian-aigc.tos-cn-beijing.volces.com/prod/guest.jpg'
const PROMPT = '雨夜街头 @[陆沉舟](lead) 与 @[苏晚](guest)'

const MODEL_CONFIG = { platformId: 'YU_DIAN', modelId: 'doubao-seedance-2-0-260128', standardId: 11, genType: 3,
  modelGenerationTypeId: 7, videoStandardId: 91, duration: 8, ratio: '9:16', resolution: '720p', genNum: 1,
  materialList: [], backupModelList: [], prompt: PROMPT }

const MATERIALS = [
  { assetId: 'asset-lead', materialAssetId: 81285, fileName: '陆沉舟｜西装', materialKey: 'lead',
    materialType: 'image', materialUrl: URL_LEAD, sortOrder: 1 },
  { assetId: 'asset-guest', materialAssetId: 83670, fileName: '苏晚｜风衣', materialKey: 'guest',
    materialType: 'image', materialUrl: URL_GUEST, sortOrder: 2 },
]

const STORYBOARD = { id: 916953, scriptId: 2708, isGenerate: 0, storyboardName: '第1集-分镜1',
  modelConfig: JSON.stringify(MODEL_CONFIG), storyboardMaterialList: MATERIALS }

const ASSETS = [
  { id: 81285, scriptId: 2708, assetUrl: URL_LEAD, hsAssetId: 'asset-lead', hsAssetStatus: 'Active', isUsed: 1,
    official: true, asset_status: 'confirmed' },
  { id: 83670, scriptId: 2708, assetUrl: URL_GUEST, hsAssetId: 'asset-guest', hsAssetStatus: 'Active', isUsed: 1,
    official: true, asset_status: 'confirmed' },
]

const CATALOGUE = [{ id: 11, standardId: 11, modelId: 'doubao-seedance-2-0-260128', platformId: 'YU_DIAN',
  duration: 8, genNum: 1, genTypes: [{ id: 7, type: 3 }],
  videoStandards: [{ id: 91, ratio: '9:16', resolution: '720p', genNum: 1 }] },
{ id: 12, modelId: 'doubao-seedance-2-0-mini-260128', platformId: 'YU_DIAN', genTypes: [{ id: 7, type: 3 }],
  videoStandards: [{ id: 92, ratio: '9:16', resolution: '720p', genNum: 1 }] }]

const HUAN_CHANG_CATALOGUE: unknown = JSON.parse(readFileSync(
  new URL('./fixtures/catalogue-huanchang-20261114.json', import.meta.url), 'utf8'))

const CHILD = { id: 972949, aigcVideoTaskId: 335343, storyboardId: 916953, taskStatus: 'succeeded',
  imageMaterials: MATERIALS, modelConfig: JSON.stringify(MODEL_CONFIG) }

const PREVIEW = buildNativeVideoPreview({ storyboard: STORYBOARD, assets: ASSETS, models: CATALOGUE,
  createdAt: '2026-09-20T10:00:00.000Z' })

const EXPECTATION = { scriptId: 2708, storyboardId: 916953, episodeId: 46737,
  expectedIdentity: subjectIdentitySignature(MATERIALS),
  expectedModel: nativeModelSignature(JSON.stringify(MODEL_CONFIG)),
  expectedPrompt: normalizedPrompt(PROMPT), beforeTaskIds: [] as string[] }

describe('video replacement channel identity', () => {
  const oldChannel = { extAssetId: 'channel-old-asset', extGroupId: 'channel-old-group' }
  const newChannel = { extAssetId: 'channel-new-asset', extGroupId: 'channel-new-group' }
  const materials = (channel: typeof newChannel) => [{ ...MATERIALS[0]!, ...channel }, MATERIALS[1]!]
  const assets = (channel: typeof newChannel) => [{ ...ASSETS[0]!, ...channel }, ASSETS[1]!]
  const storyboard = (channel: typeof newChannel) => ({ ...STORYBOARD,
    storyboardMaterialList: materials(channel),
    modelConfig: JSON.stringify({ ...MODEL_CONFIG, materialList: materials(channel) }) })
  const prepare = (channel: typeof newChannel) => buildNativeVideoPreview({
    storyboard: storyboard(channel), assets: assets(channel), models: CATALOGUE, createdAt: 'now',
  })

  it('keeps the selected picture channel pair in both generation PUT material lists and changes the preview key', () => {
    const previous = prepare(oldChannel)
    const replacement = prepare(newChannel)

    expect(replacement.payload.isGenerate).toBe(1)
    expect(replacement.payload.storyboardMaterialList).toMatchObject([{ materialKey: 'lead', ...newChannel },
      { materialKey: 'guest' }])
    const config = JSON.parse(String(replacement.payload.modelConfig)) as Record<string, unknown>
    expect(config.materialList).toEqual(replacement.payload.storyboardMaterialList)
    expect(replacement.idempotencyKey).not.toBe(previous.idempotencyKey)
    expect(validateNativeVideoPreview(replacement)).toEqual(replacement)
  })

  it('rejects conflicting channel pairs across the two saved reference lists', () => {
    expect(() => buildNativeVideoPreview({
      storyboard: { ...storyboard(newChannel),
        modelConfig: JSON.stringify({ ...MODEL_CONFIG, materialList: materials(oldChannel) }) },
      assets: assets(newChannel), models: CATALOGUE, createdAt: 'now',
    })).toThrow()
  })

  it('rejects a saved pair that disagrees with the live asset channel registration', () => {
    expect(() => buildNativeVideoPreview({
      storyboard: storyboard(oldChannel), assets: assets(newChannel), models: CATALOGUE, createdAt: 'now',
    })).toThrow()
  })

  it('keeps saved channel IDs the live asset does not state, and names the material when one it states differs', () => {
    const kept = buildNativeVideoPreview({
      storyboard: storyboard(oldChannel), assets: ASSETS, models: CATALOGUE, createdAt: 'now',
    })
    expect(kept.payload.storyboardMaterialList).toMatchObject([{ materialKey: 'lead', ...oldChannel }, { materialKey: 'guest' }])
    // 剧变's web page saves extAssetId alone; the live asset adds its group.
    const webBound = buildNativeVideoPreview({
      storyboard: storyboard({ ...newChannel, extGroupId: '' }), assets: assets(newChannel), models: CATALOGUE, createdAt: 'now',
    })
    expect(webBound.payload.storyboardMaterialList).toMatchObject([{ materialKey: 'lead', ...newChannel }, { materialKey: 'guest' }])
    expect(() => buildNativeVideoPreview({
      storyboard: storyboard(oldChannel), assets: assets(newChannel), models: CATALOGUE, createdAt: 'now',
    })).toThrow(/素材「.+」保存的通道 ID 和当前资产不一致（extAssetId、extGroupId）；先用 jubian_storyboard select_assets 重新绑定/u)
  })

  it.each([
    { name: 'lead costume', expected: 'lead costume' },
    { name: undefined, expected: 'lead' },
  ])('names the stale channel using the saved material name or key', ({ name, expected }) => {
    const [lead, guest] = materials(oldChannel)
    const saved = [{ ...lead, fileName: undefined, materialName: name }, guest]
    const snapshot = { ...storyboard(oldChannel), storyboardMaterialList: saved,
      modelConfig: JSON.stringify({ ...MODEL_CONFIG, materialList: saved }) }
    expect(() => buildNativeVideoPreview({
      storyboard: snapshot, assets: assets(newChannel), models: CATALOGUE, createdAt: 'now',
    })).toThrow(`素材「${expected}」保存的通道 ID`)
  })

  it('keeps legacy generation valid when neither channel identifier is present', () => {
    const preview = buildNativeVideoPreview({
      storyboard: STORYBOARD, assets: ASSETS, models: CATALOGUE, createdAt: 'now',
    })
    const saved = preview.payload.storyboardMaterialList as Record<string, unknown>[]
    expect(saved[0]).not.toHaveProperty('extAssetId')
    expect(saved[0]).not.toHaveProperty('extGroupId')
    const config = JSON.parse(String(preview.payload.modelConfig)) as Record<string, unknown>
    expect(config.materialList).toEqual(saved)
    expect(validateNativeVideoPreview(preview)).toEqual(preview)
  })

  it.each([['西装造型', '西装造型'], [undefined, 'lead']])('identifies unnamed stale material by %s or by key', (materialName, label) => {
    const saved = [{ ...materials(oldChannel)[0], fileName: undefined, materialName }, MATERIALS[1]!]
    expect(() => validatedVideoMaterials({ ...STORYBOARD, storyboardMaterialList: saved }, assets(newChannel)))
      .toThrow(`素材「${label}」保存的通道 ID`)
  })

  it('does not reuse an existing task for an older channel identity with the same generic asset and image URL', () => {
    const expectation = { ...EXPECTATION, expectedIdentity: subjectIdentitySignature(materials(newChannel)) }
    const task = (imageMaterials: Record<string, unknown>[]) => ({
      taskId: '335343', task: { id: 335343, scriptId: 2708, storyboardId: 916953 },
      children: [{ ...CHILD, imageMaterials }],
    })
    expect(classifyExistingNativeMatches([task(materials(newChannel))], expectation).status).toBe('matched')
    expect(classifyExistingNativeMatches([task(materials(oldChannel))], expectation).status).not.toBe('matched')
    expect(classifyExistingNativeMatches([task(MATERIALS)], expectation).status).toBe('reconcile_conflict')
    const incomplete = [{ ...MATERIALS[0], extAssetId: oldChannel.extAssetId }, MATERIALS[1]!]
    expect(classifyExistingNativeMatches([task(incomplete)], EXPECTATION).status).toBe('matched')
  })

  it.each([
    { taskStatus: 'running', status: 'none' },
    { taskStatus: 'succeeded', status: 'subject_identity_lost' },
  ])('reconciles a $taskStatus submission without a confirmed child channel pair', ({ taskStatus, status }) => {
    const expectation = { ...EXPECTATION, expectedIdentity: subjectIdentitySignature(materials(newChannel)) }
    const task = { taskId: '335343', task: { id: 335343, scriptId: 2708, storyboardId: 916953 },
      children: [{ ...CHILD, taskStatus, imageMaterials: MATERIALS }] }
    expect(classifyNewNativeCandidates([task], expectation).status).toBe(status)
  })
})

describe('saved image reference consistency', () => {
  it.each([undefined, null, {}, { materialList: undefined }, { materialList: null }, { materialList: [] },
    { materialList: [{ materialType: 'audio', materialKey: 'voice' }] }])
  ('does not invent an image baseline from missing historical config %j', (config) => {
    expect(() => { assertImageReferenceConsistency({ ...STORYBOARD, modelConfig: config }) }).not.toThrow()
  })

  it.each([{}, 'not-json', [null]])('refuses an unreadable nonempty config reference list %j', (materialList) => {
    expect(() => { assertImageReferenceConsistency({ ...STORYBOARD, modelConfig: { materialList } }) }).toThrow()
  })

  it.each([null, '', 'lead'])('refuses missing or duplicate saved image keys %j', (materialKey) => {
    expect(() => {
      assertImageReferenceConsistency({ ...STORYBOARD, modelConfig: { materialList: [
        MATERIALS[0], { ...MATERIALS[1], materialKey },
      ] } })
    }).toThrow('materialKey')
  })

  it('accepts legacy numeric-parent omissions without skipping trusted identity or URL comparisons', () => {
    for (const source of ['model', 'storyboard']) {
      const legacy = MATERIALS.map(({ materialAssetId: _parent, materialUrl, ...material }) => ({ ...material, imageUrl: materialUrl }))
      expect(() => {
        assertImageReferenceConsistency({ ...STORYBOARD,
          storyboardMaterialList: source === 'storyboard' ? legacy : MATERIALS,
          modelConfig: { materialList: JSON.stringify(source === 'model' ? legacy : MATERIALS) } })
      }).not.toThrow()
    }
  })

  it('hashes unusual keys and subject IDs, and reports missing identity values without raw URLs', () => {
    const materialKey = 'https://media.example/key?token=do-not-echo'
    try {
      assertImageReferenceConsistency({ ...STORYBOARD, storyboardMaterialList: [{ ...MATERIALS[0], materialKey }],
        modelConfig: { materialList: [{ ...MATERIALS[0], materialKey, assetId: null, materialUrl: null },
          { ...MATERIALS[1], assetId: 'https://media.example/id?token=do-not-echo' }] } })
      expect.fail('a conflicting reference must be refused')
    } catch (error) {
      expect(String(error)).toContain('sha256:')
      expect(String(error)).toContain('"assetId":null')
      expect(String(error)).toContain('"materialUrlSha256":null')
      expect(String(error)).not.toContain('https://')
      expect(String(error)).not.toContain('do-not-echo')
    }
  })

  it.each(['assetId', 'materialAssetId', 'materialUrl', 'materialKey'])
  ('refuses conflicting %s across the two nonempty saved reference sources', (field) => {
    const baseline = structuredClone(MATERIALS) as Record<string, unknown>[]
    baseline[0]![field] = field === 'materialAssetId' ? 99999
      : field === 'materialUrl' ? 'https://media.example/other.jpg?token=do-not-echo' : 'different'
    expect(() => buildNativeVideoPreview({ storyboard: { ...STORYBOARD,
      modelConfig: JSON.stringify({ ...MODEL_CONFIG, materialList: baseline }) },
    assets: ASSETS, models: CATALOGUE, createdAt: 'now' }))
      .toThrow(/IMAGE_REFERENCE_CONFLICT.*modelConfig\.materialList.*storyboardMaterialList/)
  })

  it('does not expose signed URL queries in the conflict diagnostic', () => {
    try {
      buildNativeVideoPreview({ storyboard: { ...STORYBOARD,
        modelConfig: JSON.stringify({ ...MODEL_CONFIG, materialList: [
          { ...MATERIALS[0], materialUrl: 'https://media.example/other.jpg?token=do-not-echo' }, MATERIALS[1],
        ] }) }, assets: ASSETS, models: CATALOGUE, createdAt: 'now' })
      expect.fail('a conflicting reference must be refused')
    } catch (error) {
      const detail: unknown = expect.stringContaining('IMAGE_REFERENCE_CONFLICT')
      expect(error).toMatchObject({ code: 'CONTRACT_CHANGED', detail })
      expect(String(error)).not.toContain('do-not-echo')
      expect(String(error)).not.toContain('https://')
    }
  })

  it('accepts a reordered baseline with equivalent numeric wire identities', () => {
    const materialList = [...MATERIALS].reverse().map(material => ({ ...material,
      materialAssetId: String(material.materialAssetId), sortOrder: String(material.sortOrder) }))
    expect(buildNativeVideoPreview({ storyboard: { ...STORYBOARD,
      modelConfig: JSON.stringify({ ...MODEL_CONFIG, materialList }) },
    assets: ASSETS, models: CATALOGUE, createdAt: 'now' }).status).toBe('prepared')
  })

  it('refuses a conflicting frozen config even when its fingerprint was recomputed', () => {
    const payload = structuredClone(PREVIEW.payload)
    payload.modelConfig = JSON.stringify({ ...JSON.parse(String(payload.modelConfig)),
      materialList: [{ ...MATERIALS[0], assetId: 'different' }, MATERIALS[1]] })
    expect(() => validateNativeVideoPreview({ ...PREVIEW, payload,
      idempotencyKey: stableSha256(submissionSemantics(payload)) })).toThrow('IMAGE_REFERENCE_CONFLICT')
  })
})

it.each([undefined, null])('prepares an explicit empty backup list when the saved field is %s', (backups) => {
  const config = { ...MODEL_CONFIG, backupModelList: backups }
  const result = buildNativeVideoPreview({ storyboard: { ...STORYBOARD, modelConfig: JSON.stringify(config) },
    assets: ASSETS, models: CATALOGUE, createdAt: 'now' })
  expect((JSON.parse(String(result.payload.modelConfig)) as Record<string, unknown>).backupModelList).toEqual([])
  expect(result.payload.isGenerate).toBe(1)
})
it('preserves an explicitly configured backup model list in the frozen payload', () => {
  const backups = [{ modelId: 'selected-backup', standardId: 12 }]
  const result = buildNativeVideoPreview({ storyboard: { ...STORYBOARD,
    modelConfig: JSON.stringify({ ...MODEL_CONFIG, backupModelList: backups }) },
  assets: ASSETS, models: CATALOGUE, createdAt: 'now' })
  expect((JSON.parse(String(result.payload.modelConfig)) as Record<string, unknown>).backupModelList).toEqual(backups)
})
it.each([{}, 'invalid', 1])('refuses an unreadable backup model list before producing a payable preview: %j', (backups) => {
  expect(() => buildNativeVideoPreview({ storyboard: { ...STORYBOARD,
    modelConfig: JSON.stringify({ ...MODEL_CONFIG, backupModelList: backups }) },
  assets: ASSETS, models: CATALOGUE, createdAt: 'now' })).toThrow('backupModelList')
})

describe('canonical hashing and wire reading', () => {
  it('bounds prompt marker labels before echoing them', () => {
    expect(markerLabel('\n\t ')).toBe('<blank>')
    expect(markerLabel('preview https://example.test/fixture')).toBe('<url-like>')
    const maximum = '镜'.repeat(MARKER_LABEL_MAX_CHARS)
    expect(markerLabel(`${maximum}尾`)).toBe(`${maximum}…`)
    expect(markerLabel('  角色\n造型  ')).toBe('角色 造型')
  })

  it('recognizes provider audio rows and prompt voice labels', () => {
    expect(isAudioMaterial({ materialType: 'audio' })).toBe(true)
    expect(isAudioMaterial({ assetType: '4' })).toBe(true)
    expect(isAudioMaterial({ materialType: 'image', assetType: 1 })).toBe(false)
    expect(audioMarkerName(' Voice 2 ')).toBe(true)
    expect(audioMarkerName('镜头示意')).toBe(false)
  })
  it('reads task records without inventing records from absent data', () => {
    expect(responseRecords(null)).toEqual([])
    expect(responseRecords('unavailable')).toEqual([])
    expect(responseRecords({ id: 1 })).toEqual([{ id: 1 }])
    expect(responseRecords({ rows: [{ id: 1 }] })).toEqual([{ id: 1 }])
    expect(() => responseRecords({ rows: null })).toThrow()
    expect(() => responseRecords([null])).toThrow()
    expect(() => responseRecords([[]])).toThrow()
  })

  it('rejects unreadable serialized storyboard fields', () => {
    expect(() => storyboardMaterials({ storyboardMaterialList: '{' })).toThrow()
    expect(() => storyboardMaterials({ storyboardMaterialList: {} })).toThrow('no readable')
    expect(() => normalizedPrompt(null)).toThrow()
    expect(storyboardMaterials({ storyboardMaterialList: JSON.stringify(MATERIALS) })).toMatchObject({ serialized: true })
    expect(wireText(Number.NaN)).toBeNull()
    expect(wireText(Infinity)).toBeNull()
    expect(stableJson(null)).toBe('null')
    expect(stableJson(false)).toBe('false')
  })

  it('ignores unreadable scalar task fields while retaining valid fallback fields', () => {
    expect(taskIdOf({ id: '', taskId: null, aigcVideoTaskId: 42 })).toBe('42')
    expect(taskIdOf({ id: {}, taskId: false })).toBe('false')
    expect(taskSemanticFields({ subTaskList: [null], modelConfig: '{', storyboardMaterialList: [null, {},
      { assetUrl: URL_LEAD }], imageUrls: null })).toEqual({ storyboardId: null, prompt: null, imageUrls: [URL_LEAD] })
    expect(taskSemanticFields({ subTaskList: ['unreadable'], modelConfig: [], imageUrls: 'unreadable' }))
      .toEqual({ storyboardId: null, prompt: null, imageUrls: null })
    expect(taskSemanticFields({ imageUrls: [URL_LEAD, null, 12] }).imageUrls).toEqual([URL_LEAD, '12'])
    expect(taskStatusOf({ taskStatus: 1 }, { status: '  FAILED  ' })).toBe('failed')
    expect(nativeResultUrls([null, false, { data: { rows: [{ resultUrl: [URL_LEAD, URL_LEAD, null, 'http://bad/a'] }] } }]))
      .toEqual([URL_LEAD])
  })

  it('accepts padded decimal storyboard identifiers and rejects unreadable identifiers', () => {
    expect(buildNativeVideoPreview({ storyboard: { ...STORYBOARD, id: ' 0916953 ', scriptId: ' 02708 ' },
      assets: ASSETS, models: CATALOGUE, createdAt: 'now' }))
      .toMatchObject({ scriptId: 2708, storyboardId: 916953 })
    expect(() => buildNativeVideoPreview({ storyboard: { ...STORYBOARD, id: 'not-an-id' },
      assets: ASSETS, models: CATALOGUE, createdAt: 'now' })).toThrow()
  })

  it.each(['http://media.example/lead.jpg', 'https://user:password@media.example/lead.jpg'])
  ('rejects an unsafe material URL %s', (url) => {
    expect(() => buildNativeVideoPreview({ storyboard: { ...STORYBOARD,
      storyboardMaterialList: [{ ...MATERIALS[0], materialUrl: url }, MATERIALS[1]] },
    assets: [{ ...ASSETS[0]!, assetUrl: url }, ASSETS[1]!], models: CATALOGUE, createdAt: 'now' })).toThrow()
  })

  it('freezes uploaded voice references without treating them as character image assets', () => {
    const audio = { materialType: 'audio', materialUrl: 'https://jubian-aigc.tos-cn-beijing.volces.com/prod/voice.wav',
      materialKey: 'voice-lead', fileName: '陆沉舟声线', sortOrder: 1, audioDuration: 2 }
    const storyboard = { ...STORYBOARD, storyboardMaterialList: [...MATERIALS, audio],
      modelConfig: JSON.stringify({ ...MODEL_CONFIG, prompt: `${PROMPT} 陆沉舟声音参照 @[陆沉舟声线](voice-lead)` }) }
    const preview = buildNativeVideoPreview({ storyboard, assets: ASSETS, models: CATALOGUE, createdAt: 'now' })
    expect(preview.assetSummary.count).toBe(2)
    expect((preview.payload.storyboardMaterialList as Record<string, unknown>[]).at(-1)).toEqual(audio)
    expect(validateNativeVideoPreview(preview)).toEqual(preview)
    const changed = buildNativeVideoPreview({ storyboard: { ...storyboard,
      storyboardMaterialList: [...MATERIALS, { ...audio, materialUrl: `${audio.materialUrl}?version=2` }] },
    assets: ASSETS, models: CATALOGUE, createdAt: 'now' })
    expect(changed.idempotencyKey).not.toBe(preview.idempotencyKey)
    expect(() => buildNativeVideoPreview({ storyboard: { ...storyboard,
      storyboardMaterialList: [...MATERIALS, { ...audio, audioDuration: 16 }] },
    assets: ASSETS, models: CATALOGUE, createdAt: 'now' })).toThrow('15')
  })

  it('requires audio source readback to claim a video submitted with voice references', () => {
    const url = 'https://jubian-aigc.tos-cn-beijing.volces.com/prod/voice.wav'
    const expectation = { ...EXPECTATION, expectedAudioUrls: [url] }
    const candidate = { taskId: '335343', task: { id: 335343, scriptId: 2708, storyboardId: 916953 },
      children: [{ ...CHILD, audioMaterials: [{ audioUrl: url }] }] }
    expect(classifyNewNativeCandidates([candidate], expectation).status).toBe('matched')
    expect(classifyExistingNativeMatches([candidate], expectation).status).toBe('matched')
    expect(classifyExistingNativeMatches([{ ...candidate, children: [CHILD] }], expectation).status)
      .toBe('reconcile_conflict')
    expect(classifyNewNativeCandidates([{ ...candidate,
      children: [{ ...CHILD, audioMaterials: [{ audioUrl: `${url}?different=1` }] }] }], expectation).status)
      .toBe('reconcile_conflict')
  })

  it.each([['doubao-seedance-2-0-260128', 3], ['doubao-seedance-2-5-260628', 10],
    ['doubao-seedance-2.0', 3], ['doubao-seedance-2.5', 10]])
  ('refuses excess audio references for %s before producing a preview', (modelId, limit) => {
    const audio = Array.from({ length: limit + 1 }, (_, index) => ({ materialType: 'audio',
      materialUrl: `https://jubian-aigc.tos-cn-beijing.volces.com/prod/voice-${index}.wav`,
      materialKey: `voice-${index}`, fileName: `voice-${index}`, sortOrder: index + 1, audioDuration: 1 }))
    const storyboard = { ...STORYBOARD, storyboardMaterialList: [...MATERIALS, ...audio],
      modelConfig: JSON.stringify({ ...MODEL_CONFIG, modelId,
        prompt: `${PROMPT} ${audio.map(item => `@[${item.fileName}](${item.materialKey})`).join(' ')}` }) }
    expect(() => validatedVideoMaterials(storyboard, ASSETS)).toThrow(`at most ${limit}`)
  })

  it.each([['doubao-seedance-2.0', 3], ['doubao-seedance-2.5', 10]])
  ('accepts exactly the documented audio-reference limit for %s', (modelId, limit) => {
    const audio = Array.from({ length: limit }, (_, index) => ({ materialType: 'audio',
      materialUrl: `https://jubian-aigc.tos-cn-beijing.volces.com/prod/voice-${index}.wav`,
      materialKey: `voice-${index}`, fileName: `voice-${index}`, sortOrder: index + 1, audioDuration: 1 }))
    const storyboard = { ...STORYBOARD, storyboardMaterialList: [...MATERIALS, ...audio],
      modelConfig: JSON.stringify({ ...MODEL_CONFIG, modelId,
        prompt: `${PROMPT} ${audio.map(item => `@[${item.fileName}](${item.materialKey})`).join(' ')}` }) }
    expect(validatedVideoMaterials(storyboard, ASSETS).materials.filter(item => item.materialType === 'audio'))
      .toEqual(audio)
  })

  it('hashes key order independently', () => {
    expect(stableJson({ b: 1, a: [{ y: 2, x: 1 }] })).toBe('{"a":[{"x":1,"y":2}],"b":1}')
    expect(stableSha256({ a: 1, b: 2 })).toBe(stableSha256({ b: 2, a: 1 }))
    expect(stableSha256('x')).toHaveLength(64)
  })

  it('drops only server-owned audit fields from the fingerprinted semantics', () => {
    expect(submissionSemantics({ id: 1, createTime: 'x', nested: { updateBy: 'y', keep: 2 } }))
      .toEqual({ id: 1, nested: { keep: 2 } })
  })

  it('never stringifies an object into a wire scalar', () => {
    expect(wireText('a')).toBe('a')
    expect(wireText(12)).toBe('12')
    expect(wireText(true)).toBe('true')
    expect(wireText({ a: 1 })).toBeNull()
    expect(wireText(null)).toBeNull()
    expect(taskIdOf({ taskId: 12 })).toBe('12')
    expect(taskIdOf({ id: { nested: true } })).toBeNull()
  })

  it('reads the semantic fields of a task in either provider shape', () => {
    expect(taskSemanticFields({ storyboardId: 916953, prompt: PROMPT, imageUrls: [URL_LEAD] }))
      .toEqual({ storyboardId: 916953, prompt: PROMPT, imageUrls: [URL_LEAD] })
    expect(taskSemanticFields({ subTaskList: [{ storyboardId: 916953, prompt: PROMPT }],
      storyboardMaterialList: JSON.stringify([{ materialUrl: URL_LEAD }]) }))
      .toEqual({ storyboardId: 916953, prompt: PROMPT, imageUrls: [URL_LEAD] })
    expect(taskSemanticFields({ modelConfig: JSON.stringify({ prompt: PROMPT }) }).prompt).toBe(PROMPT)
  })

  it('classifies task status without inventing a fourth state', () => {
    expect(taskStatusOf({ taskStatus: 'Succeeded' })).toBe('succeeded')
    expect(taskStatusOf({}, { status: 'failed' })).toBe('failed')
    expect(taskStatusOf({})).toBe('')
    expect(terminalOutcome('succeeded')).toBe('succeeded')
    expect(terminalOutcome('no_all_failed')).toBe('failed')
    expect(terminalOutcome('running')).toBe('pending')
  })
})

describe('model and identity readers', () => {
  it.each([null, '{', [], { prompt: null }, { prompt: '' }, { prompt: '   ' },
    { modelConfig: null }, { modelConfig: 12 }, { modelConfig: '{' }])
  ('refuses an unreadable observable prompt %j', (config) => {
    expect(() => nativeObservablePrompt(config)).toThrow()
  })

  it('reads nested prompts and the alternate video-standard selector', () => {
    expect(nativeObservablePrompt({ modelConfig: JSON.stringify({ prompt: ` ${PROMPT} ` }) })).toBe(PROMPT)
    expect(nativeModelSignature({ ...MODEL_CONFIG, videoStandardId: '', modelVideoStandardId: 91 }))
      .toEqual(nativeModelSignature(MODEL_CONFIG))
    expect(() => nativeModelSignature('{')).toThrow()
    expect(() => nativeModelSignature({ ...MODEL_CONFIG, ratio: {} })).toThrow()
  })

  it.each([{ assetId: '' }, { materialName: '' }, { materialName: null, fileName: null },
    { imageUrl: 'http://bad/image.jpg' }])('rejects incomplete child identity %j', (overrides) => {
    expect(() => subjectIdentitySignature([{ assetId: 'a', materialName: 'lead', imageUrl: URL_LEAD, ...overrides }])).toThrow()
  })

  it('refuses an audio-only child identity and accepts numeric identity values', () => {
    expect(() => subjectIdentitySignature([{ materialType: 'audio' }])).toThrow()
    expect(() => subjectIdentitySignature(null)).toThrow()
    expect(subjectIdentitySignature([{ assetId: 17, assetName: 'lead', materialUrl: URL_LEAD }]))
      .toEqual([{ assetId: '17', materialName: 'lead', imageUrl: URL_LEAD }])
  })

  it.each([{ genTypes: null }, { videoStandards: null }, { platformId: '' },
    { genTypes: [{ id: 7, type: 3 }], videoStandards: [{ id: 91, ratio: '', resolution: '720p' }] }])
  ('refuses a malformed matching catalogue row %j', (overrides) => {
    expect(() => resolveVideoModel([{ ...CATALOGUE[0], ...overrides }], MODEL_CONFIG)).toThrow()
  })

  it('resolves a single selector with missing platform intent and alternate standard id', () => {
    expect(resolveVideoModel([{ ...CATALOGUE[0], id: undefined, standardId: 11, genNum: undefined,
      videoStandards: [{ id: 91, ratio: '9:16', resolution: '720p' }] }], { ...MODEL_CONFIG, platformId: undefined }))
      .toMatchObject({ standardId: 11, platformId: 'YU_DIAN', genNum: 1 })
  })
  it('refreshes selectors without changing exact live intent or duration', () => {
    expect(resolveVideoModel(CATALOGUE, { ...MODEL_CONFIG, standardId: 999, modelGenerationTypeId: 999,
      videoStandardId: 999, duration: 12, resolution: '720P' })).toEqual({
      platformId: 'YU_DIAN', modelId: MODEL_CONFIG.modelId, standardId: 11, genType: 3,
      modelGenerationTypeId: 7, videoStandardId: 91, ratio: '9:16', resolution: '720p', duration: 12, genNum: 1 })
  })

  it.each(['10', ' 0010 '])('normalizes a saved decimal duration %j before exact model validation', (duration) => {
    expect(resolveVideoModel(CATALOGUE, { ...MODEL_CONFIG, duration }).duration).toBe(10)
    const models = [{ ...CATALOGUE[0]!, modelId: 'doubao-seedance-2-5-260628' }]
    expect(resolveVideoModel(models, { ...MODEL_CONFIG, modelId: models[0]!.modelId, duration: '30' }).duration).toBe(30)
    expect(() => resolveVideoModel(models, { ...MODEL_CONFIG, modelId: models[0]!.modelId, duration: '31' })).toThrow()
    expect(() => resolveVideoModel(CATALOGUE, { ...MODEL_CONFIG, duration: '16' })).toThrow()
    expect(() => resolveVideoModel(CATALOGUE, { ...MODEL_CONFIG, duration: '3' })).toThrow()
    expect(resolveVideoModel(CATALOGUE, { ...MODEL_CONFIG, modelId: CATALOGUE[1]!.modelId, duration: '1' }).duration).toBe(1)
  })

  it.each(['', ' ', 'NaN', 'Infinity', '1e1', '10.0', '+10', '-10', '0xA', '10s', '0', '9007199254740992'])
  ('refuses a noninteger provider duration %j', (duration) => {
    expect(() => resolveVideoModel(CATALOGUE, { ...MODEL_CONFIG, duration })).toThrow()
  })

  it('refuses missing models, ambiguous platforms and duplicate matching standards', () => {
    expect(() => resolveVideoModel([CATALOGUE[1]], MODEL_CONFIG)).toThrow('No catalogue row matches video settings')
    expect(() => resolveVideoModel({ rows: [] }, MODEL_CONFIG)).toThrow()
    const other = { ...CATALOGUE[0]!, platformId: 'FANG_ZHOU', id: 61 }
    expect(() => resolveVideoModel([CATALOGUE[0], other], { ...MODEL_CONFIG, platformId: undefined }))
      .toThrow('Video settings match multiple catalogue selectors')
    expect(resolveVideoModel([CATALOGUE[0], other], MODEL_CONFIG).platformId).toBe('YU_DIAN')
    expect(() => resolveVideoModel([{ ...CATALOGUE[0]!, videoStandards: [
      ...CATALOGUE[0]!.videoStandards, { ...CATALOGUE[0]!.videoStandards[0]!, id: 92 },
    ] }], MODEL_CONFIG)).toThrow()
  })

  it('refuses a matching catalogue specification that only accepts multiple generations', () => {
    const videoStandards = [{ ...CATALOGUE[0]!.videoStandards[0], genNum: 2 }]
    expect(() => resolveVideoModel([{ ...CATALOGUE[0], videoStandards }], MODEL_CONFIG))
      .toThrow('The selected specification does not support genNum=1.')
  })

  it('bounds model suggestions and omits names that cannot be used as selectors', () => {
    const names = ['https://example.test/fixture', ...Array.from({ length: 7 }, (_, index) => `model-${index}`)]
    expect(() => resolveVideoModel(names.map(modelId => ({ modelId })), MODEL_CONFIG))
      .toThrow('Current modelId options ["model-0","model-1","model-2","model-3","model-4","model-5"].')
    expect(() => validateVideoDuration('other-provider-model', 0)).toThrow('Duration must be a positive integer')
  })

  it.each([
    { field: 'modelId', value: 'stale-model', options: '["doubao-seedance-2-0-260128","doubao-seedance-2-0-mini-260128"]' },
    { field: 'platformId', value: 'RETIRED', options: '["YU_DIAN"]' },
    { field: 'genType', value: 4, options: '[3]' },
    { field: 'ratio', value: '1:1', options: '["9:16"]' },
    { field: 'resolution', value: '1080p', options: '["720p"]' },
  ])('identifies unsupported $field and reports live alternatives', ({ field, value, options }) => {
    expect(() => resolveVideoModel(CATALOGUE, { ...MODEL_CONFIG, [field]: value })).toThrow(expect.objectContaining({
      code: 'CONTRACT_CHANGED',
      detail: expect.stringContaining(`${field} does not match. Current ${field} options ${options}`) as string,
    }))
  })

  it('rejects foreign model ids on matching generation and video-standard rows', () => {
    const row = CATALOGUE[0]!
    expect(() => resolveVideoModel([{ ...row,
      genTypes: [{ ...row.genTypes[0]!, modelId: 'foreign-model' }] }], MODEL_CONFIG)).toThrow()
    expect(() => resolveVideoModel([{ ...row,
      videoStandards: [{ ...row.videoStandards[0]!, modelId: 'foreign-model' }] }], MODEL_CONFIG)).toThrow()
    expect(resolveVideoModel([{ ...row,
      genTypes: [{ ...row.genTypes[0]!, modelId: MODEL_CONFIG.modelId }],
      videoStandards: [{ ...row.videoStandards[0]!, modelId: MODEL_CONFIG.modelId }] }], MODEL_CONFIG))
      .toMatchObject({ modelGenerationTypeId: 7, videoStandardId: 91 })
  })

  it('requires duration evidence for the exact model and integer numeric bounds', () => {
    expect(validateVideoDuration(MODEL_CONFIG.modelId, 15)).toBe(15)
    expect(() => validateVideoDuration(MODEL_CONFIG.modelId, 16)).toThrow()
    expect(validateVideoDuration('doubao-seedance-2-5-260628', 30)).toBe(30)
    for (const duration of [1, 2, 3, 31, 2.5, NaN, Infinity, '30', null]) {
      expect(() => validateVideoDuration('doubao-seedance-2-5-260628', duration)).toThrow('Duration must be an integer')
    }
    expect(validateVideoDuration('doubao-seedance-2-5-unknown', 8)).toBe(8)
    expect(() => resolveVideoModel(CATALOGUE, { ...MODEL_CONFIG, modelId: 'absent-model' })).toThrow('No catalogue row')
    expect(() => resolveVideoModel(CATALOGUE, { ...MODEL_CONFIG, genNum: 2 })).toThrow()
    expect(() => resolveVideoModel(CATALOGUE, { ...MODEL_CONFIG, genType: 4 })).toThrow()
  })

  it.each([
    ['doubao-seedance-2.0', 15, 92, 117, 451],
    ['doubao-seedance-2.5', 30, 93, 114, 438],
  ])('keeps live Huan Chang selectors while applying %s duration limits',
    (modelId, maximum, standardId, modelGenerationTypeId, videoStandardId) => {
      for (const duration of [4, maximum]) {
        const selectors = { modelId, platformId: 'FZ_HUAN_CHANG', duration, standardId,
          modelGenerationTypeId, videoStandardId, ratio: '9:16', resolution: '720p', genNum: 1, genType: 3 }
        const config = { ...MODEL_CONFIG, ...selectors }
        expect(resolveVideoModel(HUAN_CHANG_CATALOGUE, config)).toEqual(selectors)
        const preview = buildNativeVideoPreview({ storyboard: { ...STORYBOARD, modelConfig: JSON.stringify(config) },
          assets: ASSETS, models: HUAN_CHANG_CATALOGUE, createdAt: '2026-11-14T00:00:00.000Z' })
        const prepared: unknown = JSON.parse(String(preview.payload.modelConfig))
        expect(prepared).toMatchObject({ ...selectors, prompt: PROMPT, backupModelList: [] })
        expect(validateNativeVideoPreview(preview)).toEqual(preview)
      }
      for (const duration of [1, 2, 3, maximum + 1, 4.5, NaN, Infinity, '4', null]) {
        expect(() => validateVideoDuration(modelId, duration)).toThrow('Duration must be an integer')
      }
      expect(() => resolveVideoModel(HUAN_CHANG_CATALOGUE,
        { ...MODEL_CONFIG, modelId, platformId: 'FZ_HUAN_CHANG', duration: maximum + 1, standardId }))
        .toThrow('Duration must be an integer')
    })

  it('does not infer known limits from similar unregistered Seedance ids', () => {
    expect(validateVideoDuration('doubao-seedance-2.5-unknown', 31)).toBe(31)
    expect(validateVideoDuration('doubao-seedance-2.0-unknown', 16)).toBe(16)
  })

  it('reads a model signature only when every field is present', () => {
    expect(nativeModelSignature(JSON.stringify(MODEL_CONFIG))).toHaveLength(10)
    expect(() => nativeModelSignature(JSON.stringify({ ...MODEL_CONFIG, videoStandardId: undefined }))).toThrow()
    expect(nativeObservablePrompt(JSON.stringify({ prompt: `  ${PROMPT}\n ` }))).toBe(PROMPT)
  })

  it('reads the ordered identity and refuses a child that lost a field', () => {
    expect(subjectIdentitySignature(MATERIALS)).toEqual([
      { assetId: 'asset-lead', materialName: '陆沉舟｜西装', imageUrl: URL_LEAD },
      { assetId: 'asset-guest', materialName: '苏晚｜风衣', imageUrl: URL_GUEST },
    ])
    expect(() => subjectIdentitySignature([{ assetId: 'a', materialName: 'n' }])).toThrow()
    expect(() => subjectIdentitySignature([])).toThrow()
    expect(readBackIdentity(CHILD, EXPECTATION.expectedIdentity)).toEqual({ status: 'ok' })
    expect(readBackIdentity({ ...CHILD, imageMaterials: MATERIALS.slice(0, 1) }, EXPECTATION.expectedIdentity).status)
      .toBe('subject_identity_lost')
  })

  it('collects distinct result URLs and filters children by storyboard', () => {
    expect(nativeResultUrls([{ taskStatus: 'succeeded' },
      { resultList: [{ tosVideoUrl: 'https://a/x.mp4,https://a/y.mp4' }] },
      { resultList: [{ tosVideoUrl: 'https://a/x.mp4' }] }]))
      .toEqual(['https://a/x.mp4', 'https://a/y.mp4'])
    expect(childrenOf([{ storyboardId: 916953 }, { storyboardId: 1 }], 916953)).toHaveLength(1)
  })
})

describe('preview construction and validation', () => {
  it('freezes equivalent saved duration representations into the same numeric payload and submission key', () => {
    const result = buildNativeVideoPreview({ storyboard: { ...STORYBOARD,
      modelConfig: JSON.stringify({ ...MODEL_CONFIG, duration: '8' }) }, assets: ASSETS, models: CATALOGUE,
    createdAt: PREVIEW.createdAt })
    expect(result).toEqual(PREVIEW)
    expect(validateNativeVideoPreview(result)).toEqual(result)
    const altered = { ...result, payload: { ...result.payload,
      modelConfig: JSON.stringify({ ...MODEL_CONFIG, duration: '8' }) } }
    expect(() => validateNativeVideoPreview(altered)).toThrow()
  })
  it.each([{ asset_status: 'pending' }, { isUsed: 0 }])
  ('requires confirmed and selected source assets before building a preview %j', (overrides) => {
    expect(() => buildNativeVideoPreview({ storyboard: STORYBOARD, models: CATALOGUE, createdAt: 'now',
      assets: [{ ...ASSETS[0]!, ...overrides }, ASSETS[1]!] })).toThrow()
  })

  it('rejects a nonofficial asset in the standalone material reader', () => {
    expect(() => validatedVideoMaterials(STORYBOARD, [{ ...ASSETS[0]!, official: false }, ASSETS[1]!])).toThrow()
  })

  it('requires nonblank trusted identity and display name in preview summaries', () => {
    for (const material of [{ ...MATERIALS[0]!, assetId: '' }, { ...MATERIALS[0]!, fileName: '' },
      { ...MATERIALS[0]!, fileName: undefined, assetName: undefined }]) {
      const storyboard = { ...STORYBOARD, storyboardMaterialList: [material, MATERIALS[1]!] }
      expect(() => buildNativeVideoPreview({ storyboard, models: CATALOGUE, createdAt: 'now',
        assets: [{ ...ASSETS[0]!, hsAssetId: undefined }, ASSETS[1]!] })).toThrow()
    }
  })

  it('requires the original parent identifier in ordered preview metadata', () => {
    const material = { ...MATERIALS[0]!, materialAssetId: undefined, assetId: 81285 }
    expect(() => buildNativeVideoPreview({ storyboard: { ...STORYBOARD, storyboardMaterialList: [material, MATERIALS[1]!] },
      models: CATALOGUE, createdAt: 'now', assets: ASSETS })).toThrow()
  })

  it('accepts the storyboard alias and material name alias when the provider supplies them', () => {
    const material: Record<string, unknown> = { ...MATERIALS[0]!, assetName: 'lead' }
    delete material.fileName
    const storyboard: Record<string, unknown> = { ...STORYBOARD, storyboardId: STORYBOARD.id,
      storyboardMaterialList: [material, MATERIALS[1]!] }
    delete storyboard.id
    expect(buildNativeVideoPreview({ storyboard, models: CATALOGUE, assets: ASSETS, createdAt: 'now' }))
      .toMatchObject({ storyboardId: STORYBOARD.id, assetSummary: { orderedAssets: [
        expect.objectContaining({ materialName: 'lead' }), expect.any(Object)] } })
  })
  it.each([{ hsAssetStatus: 'inactive' }, { delFlag: '1' }, { deleted: 1 }, { resultStatus: 'failed' },
    { taskStatus: 'disabled' }, { assetStatus: 'unverified' }, { isUsed: 0 }, { assetUrl: null, url: null },
    { id: null }, { id: 81286 }])('rejects a parent asset that is unusable %j', (overrides) => {
    expect(() => validatedVideoMaterials(STORYBOARD, [{ ...ASSETS[0]!, ...overrides }, ASSETS[1]!])).toThrow()
  })

  it.each([{ materialType: null }, { materialType: 'video' }, { materialKey: '' }])
  ('rejects unusable image material fields %j', (overrides) => {
    expect(() => validatedVideoMaterials({ ...STORYBOARD,
      storyboardMaterialList: [{ ...MATERIALS[0]!, ...overrides }, MATERIALS[1]!] }, ASSETS)).toThrow()
  })

  it('retains trusted material identity when the parent has no translated identity', () => {
    const asset = { ...ASSETS[0]!, id: undefined, assetId: 81285, assetUrl: undefined, url: URL_LEAD,
      hsAssetId: undefined, hsAssetStatus: undefined, isUsed: undefined, resultStatus: '', taskStatus: null,
      assetStatus: 'succeeded' }
    expect(validatedVideoMaterials(STORYBOARD, [asset, ASSETS[1]!]).materials[0]).toMatchObject({ assetId: 'asset-lead' })
  })

  it.each([{ modelConfig: null }, { modelConfig: { ...MODEL_CONFIG, prompt: null } }])
  ('rejects a storyboard without saved prompt settings %j', (overrides) => {
    expect(() => validatedVideoMaterials({ ...STORYBOARD, ...overrides }, ASSETS)).toThrow()
  })

  it('accepts normal and repeated Prompt markers in first-seen bound order', () => {
    expect(validatedVideoMaterials(STORYBOARD, ASSETS).materials).toHaveLength(2)
    const prompt = `${PROMPT}；再次出现 @[陆沉舟](lead) 和 @[苏晚](guest)`
    const storyboard = { ...STORYBOARD, modelConfig: JSON.stringify({ ...MODEL_CONFIG, prompt }) }
    const preview = buildNativeVideoPreview({ storyboard, assets: ASSETS, models: CATALOGUE, createdAt: 'now' })
    expect(preview.assetSummary.count).toBe(2)
    expect(preview.assetSummary.orderedAssets.map(asset => asset.materialKey)).toEqual(['lead', 'guest'])
    expect((JSON.parse(String(preview.payload.modelConfig)) as { prompt: string }).prompt).toBe(prompt)
    expect(validateNativeVideoPreview(preview)).toEqual(preview)
  })

  it('accepts repeated audio references without duplicating the bound audio material', () => {
    const audio = { materialType: 'audio', materialUrl: 'https://media.example/voice.wav',
      materialKey: 'voice', fileName: 'voice', sortOrder: 1, audioDuration: 2 }
    const prompt = `${PROMPT}；声音 @[旁白](voice)，再次引用 @[旁白](voice)`
    const storyboard = { ...STORYBOARD, storyboardMaterialList: [...MATERIALS, audio],
      modelConfig: JSON.stringify({ ...MODEL_CONFIG, prompt }) }
    const preview = buildNativeVideoPreview({ storyboard, assets: ASSETS, models: CATALOGUE, createdAt: 'now' })
    expect(preview.assetSummary.count).toBe(2)
    expect(preview.payload.storyboardMaterialList).toHaveLength(3)
    expect(validateNativeVideoPreview(preview)).toEqual(preview)
  })

  it.each([
    { label: 'conflicting image group order', prompt: '@[苏晚](guest) @[陆沉舟](lead) @[苏晚](guest)',
      keys: ['guest', 'lead'] },
    { label: 'unknown marker', prompt: '@[陆沉舟](lead) @[未知](unknown) @[苏晚](guest)',
      keys: ['lead', 'unknown', 'guest'] },
  ])('rejects $label before preparing a payable preview', ({ label, prompt, keys }) => {
    const storyboard = { ...STORYBOARD, modelConfig: JSON.stringify({ ...MODEL_CONFIG, prompt }) }
    const prepare = () => buildNativeVideoPreview({ storyboard, assets: ASSETS, models: CATALOGUE, createdAt: 'now' })
    if (label === 'conflicting image group order') {
      expect(prepare).toThrow(expect.objectContaining({ code: 'CONTRACT_CHANGED',
        detail: 'Image material sortOrder conflicts with prompt group order' }))
    } else {
      expect(prepare).toThrow(expect.objectContaining({ code: 'INVALID_ARGUMENT',
        detail: `PREPARE_VIDEO_IMAGE_MARKER_MISMATCH: prompt keys=${JSON.stringify(keys)}, bound keys=["lead","guest"]; no PUT sent` }))
    }
  })

  it('keeps the bound image identity check when repeated markers are valid', () => {
    const prompt = `${PROMPT}；再次出现 @[陆沉舟](lead)`
    const storyboard = { ...STORYBOARD, modelConfig: JSON.stringify({ ...MODEL_CONFIG, prompt }),
      storyboardMaterialList: [{ ...MATERIALS[0]!, materialAssetId: 83670 }, MATERIALS[1]!] }
    expect(() => buildNativeVideoPreview({ storyboard, assets: ASSETS, models: CATALOGUE, createdAt: 'now' }))
      .toThrow(expect.objectContaining({ code: 'CONTRACT_CHANGED' }))
  })

  it('rejects duplicated image and audio marker keys and misplaced audio prompt markers', () => {
    const audio = { materialType: 'audio', materialUrl: 'https://media.example/voice.wav', materialKey: 'lead',
      fileName: 'voice', sortOrder: 1, audioDuration: 2 }
    expect(() => validatedVideoMaterials({ ...STORYBOARD, storyboardMaterialList: [...MATERIALS, audio] }, ASSETS)).toThrow()
    expect(() => validatedVideoMaterials({ ...STORYBOARD,
      storyboardMaterialList: [...MATERIALS, { ...audio, materialKey: 'voice' }] }, ASSETS)).toThrow()
  })

  it.each([{ status: 'submitted' }, { storyboardId: 1 }, { scriptId: 1 }, { idempotencyKey: null },
    { idempotencyKey: 'broken' }, { assetSummary: { count: 2, orderedAssets: null } },
    { assetSummary: { count: 1, orderedAssets: PREVIEW.assetSummary.orderedAssets } }])
  ('rejects invalid durable preview metadata %j', (overrides) => {
    expect(() => validateNativeVideoPreview({ ...PREVIEW, ...overrides })).toThrow()
  })

  it('rejects invalid re-fingerprinted model settings in a preview', () => {
    for (const config of [null, { ...MODEL_CONFIG, genNum: 2 }, { ...MODEL_CONFIG, standardId: null },
      { ...MODEL_CONFIG, platformId: '' }]) {
      const payload = { ...PREVIEW.payload, modelConfig: config }
      expect(() => validateNativeVideoPreview({ ...PREVIEW, payload,
        idempotencyKey: stableSha256(submissionSemantics(payload)) })).toThrow()
    }
    expect(() => validateNativeVideoPreview({ ...PREVIEW,
      extra: [{ nested: { 'private-key': 'secret' } }] })).toThrow()
  })
  it('prepares and validates the live 2.5 480p 30-second setting without downgrading it', () => {
    const modelId = 'doubao-seedance-2-5-260628'
    const models = [...CATALOGUE, { id: 61, platformId: 'FANG_ZHOU', modelId,
      genTypes: [{ id: 71, type: 3 }, { id: 72, type: 4 }],
      videoStandards: [{ id: 338, ratio: '9:16', resolution: '480p' }] }]
    const preview = buildNativeVideoPreview({ storyboard: { ...STORYBOARD,
      modelConfig: JSON.stringify({ ...MODEL_CONFIG, modelId, platformId: 'FANG_ZHOU',
        resolution: '480P', duration: 30, genType: 4 }) }, assets: ASSETS, models, createdAt: 'now' })
    expect(JSON.parse(String(preview.payload.modelConfig))).toMatchObject({
      modelId, platformId: 'FANG_ZHOU', standardId: 61, modelGenerationTypeId: 72, genType: 4,
      videoStandardId: 338, resolution: '480p', duration: 30, genNum: 1 })
    expect(validateNativeVideoPreview(preview)).toEqual(preview)
    const payload = { ...preview.payload, modelConfig: JSON.stringify({
      ...JSON.parse(String(preview.payload.modelConfig)), duration: 31 }) }
    expect(() => validateNativeVideoPreview({ ...preview, payload,
      idempotencyKey: stableSha256(submissionSemantics(payload)) })).toThrow()
  })

  it.each([{ label: 'empty', materials: [] }, { label: 'audio-only', materials: [
    { materialType: 'audio', materialUrl: 'https://example.test/voice.wav',
      materialKey: 'voice', fileName: 'voice', sortOrder: 1 },
  ] }])('refuses $label subjects before preparing a native video', ({ materials }) => {
    expect(() => buildNativeVideoPreview({ storyboard: { ...STORYBOARD, storyboardMaterialList: materials },
      assets: [], models: CATALOGUE, createdAt: 'now' })).toThrow(expect.objectContaining({
      code: 'INVALID_ARGUMENT',
      detail: '缺少视频主体素材：主体视频模式至少需要一张已绑定的图片主体，角色图和这张镜头的场景图都可以当主体。两条做法：①用 select_assets 把本镜头的场景图绑成主体（它写 isGenerate=0，免费）；②在提示词里加上角色素材标记并绑定对应角色图。本次调用尚未进入账本，尚未发出远端付费请求。',
    }))
  })

  it('rejects a historical empty preview with a local parameter error', () => {
    const payload = { ...PREVIEW.payload, storyboardMaterialList: [],
      modelConfig: JSON.stringify({ ...MODEL_CONFIG, prompt: 'A quiet street', materialList: [] }) }
    expect(() => validateNativeVideoPreview({ ...PREVIEW, payload,
      assetSummary: { count: 0, orderedAssets: [] },
      idempotencyKey: stableSha256(submissionSemantics(payload)) })).toThrow(expect.objectContaining({
      code: 'INVALID_ARGUMENT',
      detail: '缺少视频主体素材：主体视频模式至少需要一张已绑定的图片主体，角色图和这张镜头的场景图都可以当主体。两条做法：①用 select_assets 把本镜头的场景图绑成主体（它写 isGenerate=0，免费）；②在提示词里加上角色素材标记并绑定对应角色图。本次调用尚未进入账本，尚未发出远端付费请求。',
    }))
  })

  it('builds one PUT body with the live model selectors and a deterministic fingerprint', () => {
    expect(PREVIEW.operation).toBe('prepare_storyboard_native_video')
    expect(PREVIEW.payload.isGenerate).toBe(1)
    expect(PREVIEW.estimatedSubmissions).toBe(1)
    expect(PREVIEW.nextAction).toBe('核对 preview 的项目、主体、配置、预计费用与已有任务。用户最新请求若为只预览或先看，到此展示结果，不沿用此前制作授权提交；本次请求包含已授权生成时才调用 submit_video。prepare 本身不 PUT、不创建任务、不收费。')
    expect(PREVIEW.assetSummary.orderedAssets[0]).toEqual({ assetId: 'asset-lead', materialAssetId: 81285,
      materialKey: 'lead', materialName: '陆沉舟｜西装', imageUrl: URL_LEAD })
    const config = JSON.parse(String(PREVIEW.payload.modelConfig)) as Record<string, unknown>
    expect(config).toMatchObject({ modelId: 'doubao-seedance-2-0-260128', genType: 3, videoStandardId: 91,
      ratio: '9:16', resolution: '720p', genNum: 1 })
    expect(config.materialList).toHaveLength(2)
    expect(PREVIEW.idempotencyKey).toHaveLength(64)
    expect(validateNativeVideoPreview(PREVIEW)).toEqual(PREVIEW)
    const again = buildNativeVideoPreview({ storyboard: STORYBOARD, assets: ASSETS, models: CATALOGUE,
      createdAt: '2026-09-21T10:00:00.000Z' })
    expect(again.idempotencyKey).toBe(PREVIEW.idempotencyKey)
  })

  it('preserves authored shot and performance paragraphs in the frozen paid payload', () => {
    const prompt = `  ${PROMPT}\r\n\r\n【镜头1】\r\n动作：先放下水桶，再说话。\r\n台词：苏晚：慢一点。\r\n\r\n【镜头2】\r\n运镜：缓慢推近。  `
    const preview = buildNativeVideoPreview({ storyboard: { ...STORYBOARD,
      modelConfig: JSON.stringify({ ...MODEL_CONFIG, prompt }) }, assets: ASSETS, models: CATALOGUE, createdAt: 'now' })
    expect((JSON.parse(String(preview.payload.modelConfig)) as Record<string, unknown>).prompt).toBe(prompt)
    expect(validateNativeVideoPreview(preview)).toEqual(preview)
    const tampered = { ...preview.payload, modelConfig: JSON.stringify({
      ...JSON.parse(String(preview.payload.modelConfig)), prompt: prompt.replaceAll('\n', ' ') }) }
    expect(() => validateNativeVideoPreview({ ...preview, payload: tampered })).toThrow()
  })

  it('refuses a payload whose settings, duration or assets break the contract', () => {
    const broken = (overrides: Record<string, unknown>) => ({ ...STORYBOARD,
      modelConfig: JSON.stringify({ ...MODEL_CONFIG, ...overrides }) })
    expect(() => buildNativeVideoPreview({ storyboard: broken({ ratio: '16:9' }), assets: ASSETS,
      models: CATALOGUE, createdAt: 'now' })).toThrow()
    expect(() => buildNativeVideoPreview({ storyboard: broken({ resolution: '1080p' }), assets: ASSETS,
      models: CATALOGUE, createdAt: 'now' })).toThrow()
    expect(() => buildNativeVideoPreview({ storyboard: broken({ genNum: 2 }), assets: ASSETS,
      models: CATALOGUE, createdAt: 'now' })).toThrow()
    expect(() => buildNativeVideoPreview({ storyboard: broken({ duration: 1 }), assets: ASSETS,
      models: CATALOGUE, createdAt: 'now' })).toThrow()
    expect(() => buildNativeVideoPreview({ storyboard: broken({ duration: 16 }), assets: ASSETS,
      models: CATALOGUE, createdAt: 'now' })).toThrow()
    expect(() => buildNativeVideoPreview({ storyboard: STORYBOARD, assets: [ASSETS[0]!],
      models: CATALOGUE, createdAt: 'now' })).toThrow()
    expect(() => buildNativeVideoPreview({ storyboard: STORYBOARD,
      assets: [{ ...ASSETS[0]!, official: false }, ASSETS[1]!], models: CATALOGUE, createdAt: 'now' })).toThrow()
  })

  it('normalizes physical row order while still refusing a missing trusted identity', () => {
    const reordered = { ...STORYBOARD, storyboardMaterialList: [MATERIALS[1]!, MATERIALS[0]!] }
    expect(buildNativeVideoPreview({ storyboard: reordered, assets: [ASSETS[1]!, ASSETS[0]!],
      models: CATALOGUE, createdAt: 'now' }).idempotencyKey).toBe(PREVIEW.idempotencyKey)
    // A local upload has no generated material id, so its usability rests
    // entirely on the trusted hsAssetId the subject row carries.
    const localWithoutTrust = { ...ASSETS[0]!, hsAssetId: '', isLocal: 1 }
    expect(() => buildNativeVideoPreview({ storyboard: STORYBOARD,
      assets: [localWithoutTrust, ASSETS[1]!], models: CATALOGUE, createdAt: 'now' })).toThrow()
  })

  it('rejects a tampered preview, a foreign operation and any embedded secret', () => {
    const tampered = { ...PREVIEW, idempotencyKey: 'f'.repeat(64) }
    expect(() => validateNativeVideoPreview(tampered)).toThrow()
    expect(() => validateNativeVideoPreview({ ...PREVIEW, operation: 'prepare_video_task' })).toThrow()
    expect(() => validateNativeVideoPreview({ ...PREVIEW, payload: { ...PREVIEW.payload, isGenerate: 0 } })).toThrow()
    expect(() => validateNativeVideoPreview({ ...PREVIEW, apiKey: 'x' })).toThrow()
    expect(() => validateNativeVideoPreview({ ...PREVIEW, payload: { ...PREVIEW.payload, token: 'x' } })).toThrow()
    const swapped = { ...PREVIEW, assetSummary: { count: 2,
      orderedAssets: [PREVIEW.assetSummary.orderedAssets[1], PREVIEW.assetSummary.orderedAssets[0]] } }
    expect(() => validateNativeVideoPreview(swapped)).toThrow()
  })

  it.each([
    { version: 2 }, { estimatedSubmissions: 0 }, { createdAt: null }, { nextAction: null },
  ])('rejects incomplete preview metadata %j', (overrides) => {
    expect(() => validateNativeVideoPreview({ ...PREVIEW, ...overrides })).toThrow()
  })

  it.each([{ materialAssetId: null }, { materialKey: null }, { imageUrl: null }])
  ('rejects incomplete ordered material metadata %j', (overrides) => {
    const orderedAssets = PREVIEW.assetSummary.orderedAssets.map((asset, index) => index === 0 ? { ...asset, ...overrides } : asset)
    expect(() => validateNativeVideoPreview({ ...PREVIEW, assetSummary: { count: 2, orderedAssets } })).toThrow()
  })

  it('validates the ordered materials of a live storyboard directly', () => {
    const { materials, prompt, config } = validatedVideoMaterials(STORYBOARD, ASSETS)
    expect(materials[1]).toMatchObject({ assetId: 'asset-guest', official: true, asset_status: 'confirmed' })
    expect(prompt).toBe(PROMPT)
    expect(config.ratio).toBe('9:16')
    expect(() => validatedVideoMaterials(STORYBOARD, [{ ...ASSETS[0]!, scriptId: 1 }, ASSETS[1]!])).toThrow()
    expect(() => validatedVideoMaterials({
      ...STORYBOARD,
      storyboardMaterialList: [{ ...MATERIALS[0]!, materialUrl: 'https://other/x.jpg' }, MATERIALS[1]!],
    }, ASSETS)).toThrow()
  })
})

describe('task claiming', () => {
  const related = { taskId: '335343', task: { id: 335343, scriptId: 2708, storyboardId: 916953, taskType: 1,
    taskStatus: 'succeeded' }, children: [CHILD] }

  it('claims a provider child with flat model fields and its modelVideoStandardId alias', () => {
    const child: Record<string, unknown> = { ...MODEL_CONFIG, id: CHILD.id, storyboardId: CHILD.storyboardId,
      imageMaterials: MATERIALS, modelVideoStandardId: MODEL_CONFIG.videoStandardId }
    delete child.videoStandardId
    const candidate = { ...related, children: [child] }
    expect(classifyNewNativeCandidates([candidate], EXPECTATION).status).toBe('matched')
    expect(classifyExistingNativeMatches([candidate], EXPECTATION).status).toBe('matched')
  })

  it.each([
    { overrides: { resolution: '480p' }, existing: 'none' },
    { overrides: { prompt: 'Different scene' }, existing: 'none' },
    { overrides: { duration: null }, existing: 'reconcile_conflict' },
  ])('does not claim incomplete or changed flat model evidence: $overrides', ({ overrides, existing }) => {
    const candidate = { ...related, children: [{ ...MODEL_CONFIG, ...overrides,
      id: CHILD.id, storyboardId: CHILD.storyboardId, imageMaterials: MATERIALS }] }
    expect(classifyNewNativeCandidates([candidate], EXPECTATION).status).toBe('reconcile_conflict')
    expect(classifyExistingNativeMatches([candidate], EXPECTATION).status).toBe(existing)
  })

  it.each([
    { modelConfig: '{', existing: 'reconcile_conflict' },
    { modelConfig: { ...MODEL_CONFIG, resolution: '480p' }, existing: 'none' },
  ])('does not replace stated nested model evidence with flat fields: $modelConfig', ({ modelConfig, existing }) => {
    const candidate = { ...related, children: [{ ...MODEL_CONFIG, ...CHILD, modelConfig }] }
    expect(classifyNewNativeCandidates([candidate], EXPECTATION).status).toBe('reconcile_conflict')
    expect(classifyExistingNativeMatches([candidate], EXPECTATION).status).toBe(existing)
  })

  it('coalesces repeated task ids and rejects candidate child ambiguity', () => {
    expect(classifyNewNativeCandidates([related, related], EXPECTATION).status).toBe('matched')
    expect(classifyNewNativeCandidates([{ ...related, children: [CHILD, CHILD] }], EXPECTATION).status)
      .toBe('reconcile_conflict')
    expect(classifyExistingNativeMatches([{ ...related, children: [] }], EXPECTATION).status).toBe('reconcile_conflict')
    expect(classifyExistingNativeMatches([{ ...related, children: [CHILD, CHILD] }], EXPECTATION).status)
      .toBe('reconcile_conflict')
    expect(classifyExistingNativeMatches([], EXPECTATION).status).toBe('none')
  })

  it('waits for an unresolved new child before claiming an otherwise exact task', () => {
    const pending = { ...related, taskId: '335344', children: [] }
    expect(classifyNewNativeCandidates([related, pending], EXPECTATION).status).toBe('none')
  })

  it.each([{ modelConfig: null }, { modelConfig: { ...MODEL_CONFIG, prompt: '' } },
    { modelConfig: { ...MODEL_CONFIG, prompt: 'different' } }, { modelConfig: { ...MODEL_CONFIG, resolution: '480p' } }])
  ('refuses incomplete or mismatching child model evidence %j', (overrides) => {
    const candidate = { ...related, children: [{ ...CHILD, ...overrides }] }
    expect(classifyNewNativeCandidates([candidate], EXPECTATION).status).toBe('reconcile_conflict')
    expect(classifyExistingNativeMatches([candidate], EXPECTATION).status)
      .toBe(overrides.modelConfig === null || overrides.modelConfig.prompt === '' ? 'reconcile_conflict' : 'none')
  })

  it('reports ambiguity between identity loss and another undecidable task', () => {
    const lost = { ...related, children: [{ ...CHILD, imageMaterials: [] }] }
    const secondLost = { ...lost, taskId: '335344' }
    const mismatch = { ...related, taskId: '335345', children: [{ ...CHILD, modelConfig: null }] }
    expect(classifyNewNativeCandidates([lost, secondLost], EXPECTATION).status).toBe('reconcile_conflict')
    expect(classifyNewNativeCandidates([lost, mismatch], EXPECTATION).status).toBe('reconcile_conflict')
    expect(readBackIdentity({ imageMaterials: [] }, EXPECTATION.expectedIdentity).status).toBe('subject_identity_lost')
    expect(readBackIdentity({ imageMaterials: [...MATERIALS].reverse() }, EXPECTATION.expectedIdentity).status)
      .toBe('subject_identity_lost')
  })

  it('claims a channel child that repeats the submitted asset ID without its group ID', () => {
    const channel = { extAssetId: 'channel-lead-asset', extGroupId: 'channel-lead-group' }
    const expectedIdentity = EXPECTATION.expectedIdentity.map((item, index) => index === 0 ? { ...item, ...channel } : item)
    const expectation = { ...EXPECTATION, expectedIdentity }
    const stating = (stated: Record<string, unknown>) => ({ ...CHILD,
      imageMaterials: MATERIALS.map((material, index) => index === 0 ? { ...material, ...stated } : material) })
    for (const stated of [{ extAssetId: channel.extAssetId }, channel]) {
      expect(readBackIdentity(stating(stated), expectedIdentity).status).toBe('ok')
      expect(classifyNewNativeCandidates([{ ...related, children: [stating(stated)] }], expectation).status).toBe('matched')
    }
    for (const stated of [{ extAssetId: channel.extAssetId, extGroupId: 'channel-other-group' }, { extAssetId: 'channel-other-asset' }]) {
      expect(readBackIdentity(stating(stated), expectedIdentity).status).toBe('subject_identity_lost')
      expect(classifyNewNativeCandidates([{ ...related, children: [stating(stated)] }], expectation).status).not.toBe('matched')
    }
  })

  it('keeps settled reordered identities unresolved when no exact task exists', () => {
    const candidate = { ...related, children: [{ ...CHILD, imageMaterials: [...MATERIALS].reverse() }] }
    expect(classifyNewNativeCandidates([candidate], EXPECTATION).status).toBe('reconcile_conflict')
    expect(classifyExistingNativeMatches([candidate], EXPECTATION).status).toBe('reconcile_conflict')
  })

  it('allows related storyboard-less task details only in the expected episode', () => {
    const candidate = { ...related, task: { id: 335343, scriptId: 2708, episode_id: 46737 } }
    expect(classifyNewNativeCandidates([candidate], EXPECTATION).status).toBe('matched')
    expect(classifyNewNativeCandidates([{ ...candidate, task: { ...candidate.task, episode_id: 1 } }], EXPECTATION).status)
      .toBe('none')
  })

  it('claims the one new task whose child repeats the whole identity', () => {
    expect(classifyNewNativeCandidates([related], EXPECTATION)).toMatchObject({ status: 'matched',
      taskId: '335343' })
    expect(classifyExistingNativeMatches([related], EXPECTATION)).toMatchObject({ status: 'matched' })
  })

  it.each([undefined, null])('claims complete direct child fields when modelConfig is %j', (modelConfig) => {
    const { videoStandardId, ...directFields } = MODEL_CONFIG
    const child = { ...CHILD, ...directFields, modelVideoStandardId: videoStandardId, modelConfig }
    const candidate = { ...related, children: [child] }
    expect(classifyNewNativeCandidates([candidate], EXPECTATION)).toMatchObject({ status: 'matched', taskId: '335343' })
    expect(classifyExistingNativeMatches([candidate], EXPECTATION)).toMatchObject({ status: 'matched', taskId: '335343' })
  })

  it.each([...EXPECTATION.expectedModel.map(([field]) => field), 'prompt'])
  ('refuses incomplete direct child field %s', (field) => {
    const candidate = { ...related, children: [{ ...CHILD, ...MODEL_CONFIG, modelConfig: null, [field]: null }] }
    expect(classifyNewNativeCandidates([candidate], EXPECTATION)).toEqual({ status: 'reconcile_conflict' })
    expect(classifyExistingNativeMatches([candidate], EXPECTATION)).toEqual({ status: 'reconcile_conflict' })
  })

  it('keeps malformed nested evidence a conflict even when direct fields are complete', () => {
    const candidate = { ...related, children: [{ ...CHILD, ...MODEL_CONFIG, modelConfig: '{' }] }
    expect(classifyNewNativeCandidates([candidate], EXPECTATION)).toEqual({ status: 'reconcile_conflict' })
    expect(classifyExistingNativeMatches([candidate], EXPECTATION)).toEqual({ status: 'reconcile_conflict' })
  })

  it('does not claim direct child fields with a different prompt or model', () => {
    for (const fields of [{ ...MODEL_CONFIG, prompt: 'another shot' }, { ...MODEL_CONFIG, resolution: '480p' }]) {
      const candidate = { ...related, children: [{ ...CHILD, ...fields, modelConfig: null }] }
      expect(classifyNewNativeCandidates([candidate], EXPECTATION)).toEqual({ status: 'reconcile_conflict' })
      expect(classifyExistingNativeMatches([candidate], EXPECTATION)).toEqual({ status: 'none' })
    }
  })

  it('ignores a task that already existed before the PUT', () => {
    expect(classifyNewNativeCandidates([related], { ...EXPECTATION, beforeTaskIds: ['335343'] }))
      .toEqual({ status: 'none' })
  })

  it('reports a child that lost its identity as terminal instead of a retry signal', () => {
    expect(classifyNewNativeCandidates([{ ...related, children: [{ ...CHILD, imageMaterials: [{ assetId: 'a' }] }] }],
      EXPECTATION)).toMatchObject({ status: 'subject_identity_lost', taskId: '335343' })
    expect(classifyExistingNativeMatches([{ ...related, children: [{ ...CHILD, imageMaterials: [{ assetId: 'a' }] }] }],
      EXPECTATION)).toEqual({ status: 'reconcile_conflict' })
  })

  it('waits while a new task has no child yet', () => {
    expect(classifyNewNativeCandidates([{ ...related, children: [] }], EXPECTATION)).toEqual({ status: 'none' })
  })

  it('refuses to pick between two exact candidates', () => {
    const second = { ...related, taskId: '335344', task: { ...related.task, id: 335344 } }
    expect(classifyNewNativeCandidates([related, second], EXPECTATION)).toEqual({ status: 'reconcile_conflict' })
    expect(classifyExistingNativeMatches([related, second], EXPECTATION)).toEqual({ status: 'reconcile_conflict' })
  })

  it('treats an exact candidate next to a still-running mismatch as a conflict', () => {
    const otherChild = { ...CHILD, imageMaterials: MATERIALS.map(material => ({ ...material, materialName: 'other' })) }
    const other = { ...related, taskId: '335345',
      task: { ...related.task, id: 335345, taskStatus: 'running' }, children: [otherChild] }
    expect(classifyNewNativeCandidates([related, other], EXPECTATION)).toEqual({ status: 'reconcile_conflict' })
    // A settled mismatch cannot converge any more, so the one exact candidate still wins.
    const settled = { ...other, task: { ...other.task, taskStatus: 'succeeded' } }
    expect(classifyNewNativeCandidates([related, settled], EXPECTATION)).toMatchObject({ status: 'matched' })
  })

  /** What the provider leaves on a result once it has run: its own fields, no materials. */
  const processedChild = (overrides: Record<string, unknown> = {}) => ({ id: 972949, aigcVideoTaskId: 335343,
    storyboardId: 916953, taskStatus: 'succeeded', image_urls: [URL_LEAD, URL_GUEST],
    modelId: 'doubao-seedance-2-0-260128', standardId: 11, resolution: '720p', ...overrides })

  it('drops a processed child whose image sequence contradicts this submission', () => {
    // A different ordered image list proves the child belongs to another submission, which
    // is a decision rather than the unreadable evidence a conflict is for.
    expect(classifyExistingNativeMatches([{ ...related,
      children: [processedChild({ image_urls: ['https://other.test/x.jpg'] })] }], EXPECTATION))
      .toEqual({ status: 'none' })
  })

  it('drops a processed child whose recorded model contradicts this submission', () => {
    // The live case: same materials re-run under a newer model. The URLs agree, so only the
    // recorded model proves this child is the older submission rather than this one.
    expect(classifyExistingNativeMatches([{ ...related,
      children: [processedChild({ modelId: 'doubao-seedance-2-5-260628', resolution: '480p' })] }], EXPECTATION))
      .toEqual({ status: 'none' })
  })

  it('keeps a processed child a conflict while its evidence cannot contradict this submission', () => {
    // Agreeing evidence still cannot prove the child is this submission, and a child that
    // states nothing at all is exactly as undecidable as before.
    expect(classifyExistingNativeMatches([{ ...related, children: [processedChild()] }], EXPECTATION))
      .toEqual({ status: 'reconcile_conflict' })
    expect(classifyExistingNativeMatches([{ ...related, children: [{ id: 972949, aigcVideoTaskId: 335343,
      storyboardId: 916953, taskStatus: 'succeeded' }] }], EXPECTATION)).toEqual({ status: 'reconcile_conflict' })
    expect(classifyExistingNativeMatches([{ ...related, children: [processedChild({ image_urls: [] })] }],
      { ...EXPECTATION, expectedModel: [] })).toEqual({ status: 'reconcile_conflict' })
  })

  it('ignores storyboard-less history from a different episode', () => {
    const oldEpisode = { ...related, taskId: '444610',
      task: { id: 444610, scriptId: 2708, episodeId: 46735, taskType: 1 }, children: [] }
    expect(classifyExistingNativeMatches([oldEpisode], EXPECTATION)).toEqual({ status: 'none' })
  })

  it('only considers tasks of the same project and storyboard', () => {
    expect(isRelatedTaskCandidate({ scriptId: 1, storyboardId: 916953 }, 2708, 916953)).toBe(false)
    expect(isRelatedTaskCandidate({ taskType: 10 }, 2708, 916953)).toBe(false)
    expect(isRelatedTaskCandidate({ storyboardId: 1 }, 2708, 916953)).toBe(false)
    expect(isRelatedTaskCandidate({}, 2708, 916953)).toBe(true)
    const foreign = { ...related, task: { ...related.task, storyboardId: 5 } }
    expect(classifyNewNativeCandidates([foreign], EXPECTATION)).toEqual({ status: 'none' })
  })
})


describe('native episode scope', () => {
  it.each([{}, { episodeId: null }, { episode_id: '', episode_count: null }])('preserves missing axes in %j', (record) => {
    expect(nativeEpisodeScope(record)).toEqual({ episodeId: null, episodeCount: null })
    expect(matchesNativeEpisode(record, { episodeId: null, episodeCount: 76 })).toBe(true)
  })
  it('reads positive IDs and numbers from either alias without changing the record', () => {
    const record = { episodeId: '93828', episode_id: 93828, episodeCount: ' 76 ', episode_count: 76 }
    expect(nativeEpisodeScope(record)).toEqual({ episodeId: 93828, episodeCount: 76 })
    expect(record.episodeCount).toBe(' 76 ')
  })
  it.each([0, -1, 1.5, false, {}, 'unknown', '9007199254740992'])('rejects invalid episode axes %j', (value) => {
    expect(() => nativeEpisodeScope({ episodeId: value })).toThrow(/VIDEO_EPISODE_INVALID/)
    expect(() => nativeEpisodeScope({ episodeCount: value })).toThrow(/VIDEO_EPISODE_INVALID/)
  })
  it.each([{ episodeId: 1, episode_id: 2 }, { episodeCount: 76, episode_count: 85 }])('rejects disagreeing aliases %j', (record) => {
    expect(() => nativeEpisodeScope(record)).toThrow(/VIDEO_EPISODE_CONFLICT/)
  })
  it.each([{ episodeId: 93828, episodeCount: 85 }, { episodeId: 93837, episodeCount: 76 }])('rejects contradictory axes %j', (record) => {
    expect(() => matchesNativeEpisode(record, { episodeId: 93828, episodeCount: 76 })).toThrow(/VIDEO_EPISODE_CONFLICT/)
  })
  it('uses episode number when the frozen ID is absent and excludes different known IDs', () => {
    expect(matchesNativeEpisode({ episode_id: 93837, episode_count: 85 }, { episodeId: null, episodeCount: 76 })).toBe(false)
    expect(matchesNativeEpisode({ episode_id: 93828 }, { episodeId: null, episodeCount: 76 })).toBe(true)
    expect(matchesNativeEpisode({ episode_id: 93837 }, { episodeId: 93828 })).toBe(false)
    expect(matchesNativeEpisode({ episode_id: 93837, episode_count: 85 }, { episodeId: 93828, episodeCount: 76 })).toBe(false)
  })
  it('claims an explicit remote ID against a missing frozen ID using the frozen episode number', () => {
    const candidate = { taskId: '335343', task: { id: 335343, scriptId: 2708, episode_id: 93828, episode_count: 76 }, children: [CHILD] }
    const expected = { ...EXPECTATION, episodeId: null, episodeCount: 76 }
    expect(classifyNewNativeCandidates([candidate], expected).status).toBe('matched')
    expect(classifyExistingNativeMatches([candidate], expected).status).toBe('matched')
    expect(classifyNewNativeCandidates([{ ...candidate, task: { ...candidate.task, episode_count: 85 } }], expected).status).toBe('none')
    expect(classifyExistingNativeMatches([{ ...candidate, task: { ...candidate.task, episode_count: 85 } }], expected).status).toBe('none')
  })
})

describe('keyed storyboard binding normalization', () => {
  it.each([
    { modelConfig: MODEL_CONFIG, status: 'reconcile_conflict' },
    { modelConfig: { ...MODEL_CONFIG, duration: 6 }, status: 'none' },
    { modelConfig: { ...MODEL_CONFIG, prompt: 'Another known scene' }, status: 'none' },
    { modelConfig: { ...MODEL_CONFIG, duration: 6, prompt: '' }, status: 'none' },
    { modelConfig: { prompt: 'Another known scene' }, status: 'none' },
    { modelConfig: { prompt: PROMPT }, status: 'reconcile_conflict' },
    { modelConfig: { ...MODEL_CONFIG, prompt: '' }, status: 'reconcile_conflict' },
    { modelConfig: null, status: 'reconcile_conflict' },
  ])('compares known intent before treating reordered identities as unresolved: %j', ({ modelConfig, status }) => {
    const candidate = { taskId: '335343', task: { scriptId: 2708, storyboardId: 916953 },
      children: [{ ...CHILD, imageMaterials: [...MATERIALS].reverse(), modelConfig }] }
    expect(classifyExistingNativeMatches([candidate], EXPECTATION).status).toBe(status)
  })

  it.each([
    { imageMaterials: [...MATERIALS].reverse() },
    { imageMaterials: undefined, image_urls: [URL_GUEST, URL_LEAD] },
  ])('retains reconciliation for reordered existing identity evidence: %j', (overrides) => {
    const candidate = { taskId: '335343', task: { scriptId: 2708, storyboardId: 916953 },
      children: [{ ...CHILD, ...overrides }] }
    expect(classifyExistingNativeMatches([candidate], EXPECTATION).status).toBe('reconcile_conflict')
  })

  it.each([
    { imageMaterials: [MATERIALS[0]!, MATERIALS[0]!] },
    { imageMaterials: undefined, image_urls: [URL_LEAD, URL_LEAD] },
    { imageMaterials: undefined, image_urls: [URL_LEAD] },
  ])('excludes different existing identity multiplicities: %j', (overrides) => {
    const candidate = { taskId: '335343', task: { scriptId: 2708, storyboardId: 916953 },
      children: [{ ...CHILD, ...overrides }] }
    expect(classifyExistingNativeMatches([candidate], EXPECTATION).status).toBe('none')
  })

  it('resolves A/C/B parent assets and material rows into A/B/C prompt order with one fingerprint', () => {
    const keys = ['A', 'B', 'C']
    const materials = keys.map((key, index) => ({ assetId: `asset-${key}`, materialAssetId: index + 1,
      fileName: key, materialKey: key, materialType: 'image', materialUrl: `https://media.example/${key}.jpg`,
      sortOrder: index + 1 }))
    const assets = materials.map(material => ({ id: material.materialAssetId, scriptId: 2708,
      assetUrl: material.materialUrl, hsAssetId: material.assetId, hsAssetStatus: 'Active', isUsed: 1,
      official: true, asset_status: 'confirmed' }))
    const storyboard = { ...STORYBOARD, modelConfig: JSON.stringify({ ...MODEL_CONFIG,
      prompt: keys.map(key => `@[${key}](${key})`).join(' ') }), storyboardMaterialList: materials }
    const expected = buildNativeVideoPreview({ storyboard, assets, models: CATALOGUE, createdAt: 'now' })
    const actual = buildNativeVideoPreview({ storyboard: { ...storyboard,
      storyboardMaterialList: [materials[0]!, materials[2]!, materials[1]!] },
    assets: [assets[0]!, assets[2]!, assets[1]!], models: CATALOGUE, createdAt: 'later' })
    for (const input of [
      { storyboard, assets: [assets[0]!, assets[2]!, assets[1]!] },
      { storyboard: { ...storyboard, storyboardMaterialList: [materials[0]!, materials[2]!, materials[1]!] }, assets },
    ]) {
      expect(buildNativeVideoPreview({ ...input, models: CATALOGUE, createdAt: 'now' }).idempotencyKey)
        .toBe(expected.idempotencyKey)
    }
    expect(actual.assetSummary.orderedAssets.map(asset => asset.materialKey)).toEqual(keys)
    expect(actual.payload).toEqual(expected.payload)
    expect(actual.idempotencyKey).toBe(expected.idempotencyKey)
    expect(validateNativeVideoPreview(actual)).toEqual(actual)
  })

  it('preserves image/audio interleaving in both PUT material lists while retaining separate group order', () => {
    const audio = [
      { materialType: 'audio', materialKey: 'voice-lead', materialUrl: 'https://media.example/lead.wav',
        fileName: 'lead voice', sortOrder: 1, audioDuration: 2 },
      { materialType: 'audio', materialKey: 'voice-guest', materialUrl: 'https://media.example/guest.wav',
        fileName: 'guest voice', sortOrder: 2, audioDuration: 2 },
    ]
    const storyboard = { ...STORYBOARD, storyboardMaterialList: [audio[1]!, MATERIALS[1]!, audio[0]!, MATERIALS[0]!],
      modelConfig: JSON.stringify({ ...MODEL_CONFIG,
        prompt: '@[陆沉舟](lead) @[陆沉舟声线](voice-lead) @[苏晚](guest) @[苏晚声线](voice-guest) @[陆沉舟](lead)' }) }
    const actual = buildNativeVideoPreview({ storyboard, assets: [ASSETS[1]!, ASSETS[0]!],
      models: CATALOGUE, createdAt: 'now' })
    const ordered = actual.payload.storyboardMaterialList as Record<string, unknown>[]
    expect(ordered.map(material => material.materialKey)).toEqual(['lead', 'voice-lead', 'guest', 'voice-guest'])
    expect(ordered.map(material => material.sortOrder)).toEqual([1, 1, 2, 2])
    expect((JSON.parse(String(actual.payload.modelConfig)) as Record<string, unknown>).materialList).toEqual(ordered)
    expect(actual.assetSummary.orderedAssets.map(asset => asset.materialKey)).toEqual(['lead', 'guest'])
    expect(validateNativeVideoPreview(actual)).toEqual(actual)
    const repeated = buildNativeVideoPreview({ storyboard: { ...storyboard, storyboardMaterialList: [...ordered].reverse() },
      assets: ASSETS, models: CATALOGUE, createdAt: 'later' })
    expect(repeated.idempotencyKey).toBe(actual.idempotencyKey)
  })

  it.each([
    ['missing key', [{ ...MATERIALS[0]!, materialKey: undefined }, MATERIALS[1]!]],
    ['duplicate key', [MATERIALS[0]!, { ...MATERIALS[1]!, materialKey: 'lead' }]],
    ['extra key', [...MATERIALS, { ...MATERIALS[0]!, materialKey: 'extra' }]],
    ['wrong identity', [{ ...MATERIALS[0]!, assetId: 'asset-elsewhere' }, MATERIALS[1]!]],
    ['conflicting group order', [{ ...MATERIALS[0]!, sortOrder: 2 }, MATERIALS[1]!]],
  ])('refuses %s rather than rebinding another asset', (_label, materials) => {
    expect(() => validatedVideoMaterials({ ...STORYBOARD, storyboardMaterialList: materials }, ASSETS)).toThrow()
  })

  it('refuses duplicate, missing, foreign-project and audio parent assets', () => {
    for (const assets of [[ASSETS[0]!, ASSETS[0]!], [ASSETS[0]!],
      [{ ...ASSETS[0]!, scriptId: 999 }, ASSETS[1]!], [{ ...ASSETS[0]!, assetType: 4 }, ASSETS[1]!]]) {
      expect(() => validatedVideoMaterials(STORYBOARD, assets)).toThrow()
    }
  })
})

it('refuses two image keys sharing one parent and a non-text material key', () => {
  expect(() => validatedVideoMaterials({ ...STORYBOARD,
    storyboardMaterialList: [MATERIALS[0]!, { ...MATERIALS[1]!, materialAssetId: 81285 }] }, ASSETS))
    .toThrow('unique parent IDs')
  expect(() => validatedVideoMaterials({ ...STORYBOARD,
    storyboardMaterialList: [{ ...MATERIALS[0]!, materialKey: 1 }, MATERIALS[1]!] }, ASSETS)).toThrow('materialKey')
})

describe('http image addresses', () => {
  it('names the material whose in-use image address is http instead of reporting a changed response', () => {
    const httpLead = [{ ...ASSETS[0]!, assetUrl: 'http://jubian-aigc.tos-cn-beijing.volces.com/prod/lead.jpg' }, ASSETS[1]!]
    expect(() => buildNativeVideoPreview({ storyboard: STORYBOARD, assets: httpLead, models: CATALOGUE, createdAt: 'now' }))
      .toThrow('素材「陆沉舟｜西装」在用的图片地址是 http，剧变出视频只接受 https')
    const unnamed = { ...STORYBOARD, storyboardMaterialList: [{ ...MATERIALS[0]!, fileName: undefined }, MATERIALS[1]!] }
    const urlOnly = [{ ...ASSETS[0]!, assetUrl: undefined, url: 'http://jubian-aigc.tos-cn-beijing.volces.com/prod/lead.jpg' }, ASSETS[1]!]
    expect(() => buildNativeVideoPreview({ storyboard: unnamed, assets: urlOnly, models: CATALOGUE, createdAt: 'now' }))
      .toThrow('素材「lead」在用的图片地址是 http')
  })
})
