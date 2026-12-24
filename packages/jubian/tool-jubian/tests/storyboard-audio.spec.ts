/** Original-card audio edits retain image selection, generation settings and remote identity. */
import { lstat, mkdtemp, readFile, readdir, rm, unlink, writeFile } from 'node:fs/promises'
import { createHash } from 'node:crypto'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, onTestFinished, vi } from 'vitest'
import { JubianClient, JubianLedger } from '@deepseek-ai/dsh-jubian'
import { stableSha256 } from '@deepseek-ai/dsh-jubian-api'
import { storyboardAudioMethod } from '../src/storyboard-audio.ts'
import { bodyHash } from '../src/write.ts'
import * as audioOperationLock from '../src/audio-operation-lock.ts'
import { encodeVoiceSlot } from '../src/voice-slot.ts'

const storage = vi.hoisted(() => ({ lockFailure: false }))
vi.mock('node:fs/promises', async (importOriginal) => {
  const fs = await importOriginal<typeof import('node:fs/promises')>()
  return { ...fs, open: async (...args: Parameters<typeof fs.open>) => {
    if (storage.lockFailure && String(args[0]).endsWith('.storyboard-audio.lock')) {
      throw Object.assign(new Error('card lock storage unavailable'), { code: 'EACCES' })
    }
    return await fs.open(...args)
  } }
})

type Row = Record<string, unknown>
const image = { id: 42, assetId: 'character-zhou', materialAssetId: 142,
  materialType: 'image', materialUrl: 'https://media.example/zhou.jpg',
  fileName: '周海生', materialKey: 'zhou', sortOrder: 1 }
const voice = { materialType: 'audio', materialUrl: 'https://media.example/zhou.wav',
  fileName: '周海生声音', materialKey: 'zhou-voice', sortOrder: 1, audioDuration: 2 }
const basePrompt = '@[周海生](zhou)走到门口'
const audioPrompt = `${basePrompt}，声音参照@[周海生声音](zhou-voice)`
const model = { platformId: 'YU_DIAN', modelId: 'doubao-seedance-2-5-260628', standardId: 11,
  genType: 3, modelGenerationTypeId: 7, videoStandardId: 91, duration: 29,
  ratio: '9:16', resolution: '480p', genNum: 1, seed: 12, prompt: basePrompt, materialList: [image] }
let root: string
let client: JubianClient
let ledger: JubianLedger
let board: Row
let otherBoard: Row | undefined
let assets: Map<number, Row>
let calls: { method: string; path: string; body?: Row }[]
let onPut: ((body: Row) => void) | undefined
let onRead: ((current: Row) => Promise<void>) | undefined
let readOverride: unknown
beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'jubian-storyboard-audio-'))
  await writeFile(join(root, 'project_config.json'), JSON.stringify({ jubian_script_id: 2708 }))
  ledger = new JubianLedger({ root: join(root, 'ledger') })
  board = { id: 1745324, scriptId: 2708, episodeId: 13, episodeCount: 2, scriptName: '原项目',
    storyboardName: 'EP02-P01', sortOrder: 1, isGenerate: 1,
    modelConfig: JSON.stringify(model), storyboardMaterialList: [image], custom: 'preserve' }
  calls = []; onPut = undefined; onRead = undefined; otherBoard = undefined; readOverride = undefined; storage.lockFailure = false
  assets = new Map([[77, { id: 77, scriptId: 2708, assetType: 4, assetName: '周海生声音',
    assetUrl: voice.materialUrl, isLocal: 1, delFlag: '0' }]])
  client = new JubianClient({ credential: async () => 'token', fetch: async (url, init) => {
    const path = new URL(url instanceof Request ? url.url : url.toString()).pathname.replace('/prod-api', '')
    const method = String(init?.method)
    const body = typeof init?.body === 'string' ? JSON.parse(init.body) as Row : undefined
    calls.push({ method, path, ...(body ? { body } : {}) })
    if (method === 'GET' && path === '/aigc/storyboard/1745324') {
      const current = structuredClone(board)
      await onRead?.(current)
      return new Response(JSON.stringify({ code: 200, data: readOverride === undefined ? current : readOverride }))
    }
    if (method === 'GET' && path === '/aigc/storyboard/1745325' && otherBoard) {
      const current = structuredClone(otherBoard)
      await onRead?.(current)
      return new Response(JSON.stringify({ code: 200, data: current }))
    }
    if (method === 'GET' && path.startsWith('/aigc/asset/')) {
      return new Response(JSON.stringify({ code: 200, data: assets.get(Number(path.split('/').pop())) ?? null }))
    }
    if (method === 'PUT' && path === '/aigc/storyboard' && body) {
      const current = structuredClone(body)
      if (body.id === 1745325) otherBoard = current
      else board = current
      onPut?.(current)
      return new Response(JSON.stringify({ code: 200, data: null }))
    }
    throw new Error(`Unexpected ${method} ${path}`)
  } })
})
afterEach(async () => { await rm(root, { recursive: true, force: true }) })
const preview = (references: Row[], prompt = audioPrompt) => storyboardAudioMethod(client, ledger, {
  method: 'audio_preview', project_dir: root, script_id: 2708, storyboard_id: 1745324,
  ...{ audio_references: references }, prompt,
})
const apply = (plan: Row, extra = {}) => storyboardAudioMethod(client, ledger, {
  method: 'audio_apply', project_dir: root, script_id: 2708, storyboard_id: 1745324,
  preview_path: String(plan.preview_path), expected_fingerprint: String(plan.fingerprint),
  idempotency_key: String(plan.fingerprint), ...extra,
})
const writes = () => calls.filter(call => call.method !== 'GET')

const happyWan = { ...model, modelId: 'happywan', platformId: 'HH', standardId: 121,
  modelGenerationTypeId: 182, videoStandardId: 630, duration: 21 }

it('warns about short HappyWan audio without changing the fingerprint, the free save or its replay', async () => {
  board.modelConfig = JSON.stringify(happyWan)
  const short = { ...voice, audioDuration: 1.85, materialUrl: 'https://media.example/private.wav?Signature=private' }
  const plan = await preview([short])
  expect(plan).toMatchObject({ status: 'ready', paid_requests: 0,
    warnings: [expect.stringContaining('REFERENCE_AUDIO_DURATION_RISK')] })
  const warning = String(plan.warnings)
  for (const detail of ['HappyWan', '480p', '第1条', '1.85秒', '未实测', '同角色', '静音', '回读', '对账']) {
    expect(warning).toContain(detail)
  }
  for (const sensitive of ['private', voice.materialKey, voice.fileName, 'https://']) expect(warning).not.toContain(sensitive)
  const frozen = JSON.parse(await readFile(String(plan.preview_path), 'utf8')) as Row
  expect(frozen).not.toHaveProperty('warnings')
  const { fingerprint, ...reviewed } = frozen
  expect(fingerprint).toEqual(stableSha256(reviewed))
  expect(writes()).toEqual([])
  for (const replayed of [false, true]) {
    expect(await apply(plan)).toMatchObject({ status: 'applied', verified_readback: true, replayed,
      paid_requests: 0, warnings: plan.warnings })
  }
  expect(writes()).toHaveLength(1)
  expect(writes()[0]?.body).toMatchObject({ isGenerate: 0, storyboardMaterialList: [image, short] })
  expect(writes()[0]?.body).not.toHaveProperty('warnings')
})

it('distinguishes unknown duration from a short reference and retains independent asset warnings', async () => {
  board.modelConfig = happyWan
  assets.set(77, { id: 77, scriptId: 2708, assetType: 4, assetUrl: voice.materialUrl })
  const second = { ...voice, materialKey: 'second', sortOrder: 2, audioDuration: null }
  const third = { ...voice, materialKey: 'third', sortOrder: 3, audioDuration: 1.999 }
  const plan = await preview([{ ...voice, audio_asset_id: 77 }, second, third],
    audioPrompt + '、@[第二条](second)、@[第三条](third)')
  const warnings = plan.warnings as string[]
  expect(warnings).toContainEqual(expect.stringContaining('删除标记'))
  expect(warnings).toContainEqual(expect.stringMatching(/第2条时长未知.*第3条.*1\.999秒/))
  expect(String(warnings)).not.toContain('第1条')
  expect(await apply(plan)).toMatchObject({ verified_readback: true, warnings })
  expect(writes()).toHaveLength(1)
})

it.each([2, 3.5, 15])('does not flag %s seconds on the observed HappyWan audio route', async (audioDuration) => {
  board.modelConfig = happyWan
  expect(await preview([{ ...voice, audioDuration }])).not.toHaveProperty('warnings')
})

it.each([model, { ...happyWan, platformId: 'other' }, { ...happyWan, resolution: '720p' },
  { ...happyWan, modelId: 'happywan-other' }])('keeps other routes unchanged for short audio: $modelId $platformId $resolution', async (config) => {
  board.modelConfig = config
  expect(await preview([{ ...voice, audioDuration: 1.85 }])).not.toHaveProperty('warnings')
})

it('reports omitted HappyWan duration without guessing from video length or overriding a readback mismatch', async () => {
  board.modelConfig = happyWan
  const reference: Row = { ...voice }
  delete reference.audioDuration
  const plan = await preview([reference])
  expect(plan.warnings).toEqual([expect.stringContaining('第1条时长未知')])
  expect(String(plan.warnings)).not.toContain('21秒')
  onPut = (body) => { body.storyboardMaterialList = [image] }
  const result = await apply(plan)
  expect(result).toMatchObject({ status: 'readback_mismatch', verified_readback: false, paid_requests: 0 })
  expect(result).not.toHaveProperty('warnings')
})

it('freezes a materialName-only voice with a persistent fileName before saving', async () => {
  const named: Row = { ...voice, materialName: '周海生声线' }
  delete named.fileName
  const plan = await preview([named])
  expect(plan.audio_references).toEqual([{ ...named, fileName: '周海生声线' }])
  onPut = (body) => {
    body.storyboardMaterialList = (body.storyboardMaterialList as Row[]).map((row) => {
      if (row.materialType !== 'audio') return row
      const saved: Row = { ...row, fileName: row.fileName ?? null }
      delete saved.materialName
      return saved
    })
  }
  expect(await apply(plan)).toMatchObject({ status: 'applied', verified_readback: true })
  expect(await apply(plan)).toMatchObject({ status: 'applied', replayed: true, verified_readback: true })
  expect(writes()).toHaveLength(1)
  expect((board.storyboardMaterialList as Row[])[1]).toMatchObject({ fileName: '周海生声线' })
})

it('preserves distinct file and role names without requiring the relationship table to store materialName', async () => {
  const named = { ...voice, fileName: 'zhou-reference.wav', materialName: '周海生声线' }
  const plan = await preview([named])
  expect(((plan.after_snapshot as Row).storyboardMaterialList as Row[])[1]).toEqual({
    ...voice, fileName: 'zhou-reference.wav',
  })
  expect(await apply(plan)).toMatchObject({ status: 'applied', verified_readback: true })
  expect((JSON.parse(String(board.modelConfig)) as Row).materialList).toEqual([image, named])
})

it('uses the exact registered audio name already present in the prompt without a duplicate field', async () => {
  const { fileName: _name, ...unnamed } = voice
  const plan = await preview([{ ...unnamed, audio_asset_id: 77 }])
  expect(plan.audio_references).toEqual([voice])
  expect(calls.map(call => call.path)).toEqual(['/aigc/storyboard/1745324', '/aigc/asset/77'])
  const explicit = await preview([{ ...unnamed, audio_asset_id: 77, fileName: voice.fileName }])
  expect(plan.fingerprint).toBe(explicit.fingerprint)
  expect(writes()).toEqual([])
  expect(await apply(plan)).toMatchObject({ status: 'applied', verified_readback: true })
  expect((board.storyboardMaterialList as Row[])[1]).toMatchObject({ fileName: voice.fileName })
  expect(writes()).toHaveLength(1)
})

const readCard = { method: 'GET', path: '/aigc/storyboard/1745324' }
const readAsset = { method: 'GET', path: '/aigc/asset/77' }
const missingName = 'New audio references require a nonempty fileName or materialName'

it.each([
  { label: 'omitted', edit: {}, detail: 'jubian_storyboard audio_preview requires prompt', reads: [readCard] },
  { label: 'unmarked', edit: { prompt: basePrompt }, detail: missingName, reads: [readCard, readAsset] },
  { label: 'conflicting', edit: { prompt: audioPrompt.replace(voice.fileName, '另一人') },
    detail: missingName, reads: [readCard, readAsset] },
])('never borrows a matching saved marker when the edit prompt is $label', async ({ edit, detail, reads }) => {
  board.modelConfig = { ...model, prompt: audioPrompt, materialList: [image, voice] }
  board.storyboardMaterialList = [image, voice]
  const { fileName: _name, ...unnamed } = voice
  await expect(storyboardAudioMethod(client, ledger, { method: 'audio_preview', project_dir: root,
    script_id: 2708, storyboard_id: 1745324, audio_references: [{ ...unnamed, audio_asset_id: 77 }], ...edit }))
    .rejects.toMatchObject({ code: 'INVALID_ARGUMENT', detail })
  expect(calls).toEqual(reads)
  expect(await readdir(root)).not.toContain('video_tasks')
  expect(await ledger.records()).toEqual([])
})

it('freezes the revised marker, rechecks missing audio before claiming and only reads the card after claiming', async () => {
  const previous = { ...voice, fileName: '旧录音' }
  board.modelConfig = { ...model, prompt: audioPrompt.replace(voice.fileName, previous.fileName), materialList: [image, previous] }
  board.storyboardMaterialList = [image, previous]
  const { fileName: _name, ...unnamed } = voice
  const plan = await preview([{ ...unnamed, audio_asset_id: 77 }], audioPrompt)
  expect(plan).toMatchObject({ status: 'ready', paid_requests: 0, prompt: audioPrompt, before: [previous], after: [voice] })
  const registered = assets
  assets = new Map()
  await expect(apply(plan)).rejects.toMatchObject({ code: 'CONTRACT_CHANGED',
    detail: 'Audio asset is missing or its URL differs from the reviewed reference' })
  expect(calls).toEqual([readCard, readAsset, readAsset])
  expect(await ledger.records()).toEqual([])
  assets = registered
  const applied = { status: 'applied', outcome: 'accepted', verified_readback: true, mismatched_fields: [], paid_requests: 0 }
  expect(await apply(plan)).toMatchObject({ ...applied, replayed: false })
  expect(board).toMatchObject({ isGenerate: 0, storyboardMaterialList: [image, voice],
    modelConfig: { prompt: audioPrompt, materialList: [image, voice] } })
  const claimed = await ledger.records()
  expect(claimed).toMatchObject([{ method: 'storyboard_save', script_id: 2708, idempotency_key: plan.fingerprint,
    request_sha256: plan.request_hash, outcome: 'accepted', quoted_amount: null, quote_unit: null }])
  assets.delete(77)
  expect(await apply(plan)).toMatchObject({ ...applied, replayed: true })
  expect(calls.slice(3)).toEqual([readAsset, readCard, { method: 'PUT', path: '/aigc/storyboard', body: board }, readCard, readCard])
  expect(await ledger.records()).toEqual(claimed)
})

it.each([
  { assetName: '另一位角色' }, { assetName: null }, { delFlag: undefined },
  { assetUrl: `${voice.materialUrl}?Expires=1` }, { assetName: '周海生\n声音' },
])('does not infer an audio name from incomplete or conflicting evidence %j', async (change) => {
  const { fileName: _name, ...unnamed } = voice
  assets.set(77, { ...assets.get(77), ...change })
  const prompt = change.assetName?.includes('\n') ? audioPrompt.replace(voice.fileName, change.assetName) : audioPrompt
  await expect(preview([{ ...unnamed, audio_asset_id: 77 }], prompt)).rejects.toThrow('nonempty fileName or materialName')
  expect(writes()).toEqual([])
})

it('does not infer a name for a missing or inconsistent audio marker or an explicit blank name', async () => {
  const { fileName: _name, ...unnamed } = voice
  const registered = { ...unnamed, audio_asset_id: 77 }
  await expect(preview([registered], basePrompt)).rejects.toThrow('nonempty fileName or materialName')
  await expect(preview([registered], `${audioPrompt}，@[另一个人](zhou-voice)`)).rejects.toThrow('Audio prompt labels')
  await expect(preview([{ ...registered, fileName: ' ' }])).rejects.toThrow('nonempty fileName or materialName')
  expect(writes()).toEqual([])
})

it.each([{}, { fileName: null }, { fileName: ' ', materialName: '' }, { fileName: 123, materialName: null }])(
  'rejects a new voice without a usable persisted name %j', async (names) => {
    const unnamed: Row = { ...voice }
    delete unnamed.fileName
    await expect(preview([{ ...unnamed, ...names }])).rejects.toThrow('nonempty fileName or materialName')
    expect(writes()).toEqual([])
  },
)

it.each(['@[](zhou-voice)', '@[   ](zhou-voice)', '@[另一个人](zhou-voice)'])(
  'rejects an empty or conflicting audio label even after a valid reference: %s', async (marker) => {
    await expect(preview([voice], `${audioPrompt}，${marker}`)).rejects.toThrow('Audio prompt labels')
    expect(writes()).toEqual([])
  },
)

it('allows the same named voice reference at multiple dialogue positions', async () => {
  const plan = await preview([voice], `${audioPrompt}，下一句仍参照@[周海生声音](zhou-voice)`)
  expect(await apply(plan)).toMatchObject({ status: 'applied', verified_readback: true })
})

it('repairs an old unnamed reference without requiring a saved name on the old card', async () => {
  const unnamed: Row = { ...voice, fileName: null }
  board.storyboardMaterialList = [image, unnamed]
  board.modelConfig = { ...model, prompt: `${basePrompt} @[](zhou-voice)`, materialList: [image, unnamed] }
  const plan = await preview([{ ...voice, fileName: ' ', materialName: '周海生声音' }])
  expect(await apply(plan)).toMatchObject({ status: 'applied', verified_readback: true })
  expect((board.storyboardMaterialList as Row[])[1]).toMatchObject({ fileName: '周海生声音' })
})

async function legacyNamedPlan(includeName = true): Promise<{ plan: Row; saved: Row }> {
  const plan = await preview([voice])
  const named: Row = { ...voice, materialName: 'legacy voice' }
  if (!includeName) {
    delete named.fileName
    delete named.materialName
  }
  const saved = { ...board, isGenerate: 0, modelConfig: JSON.stringify({ ...model,
    prompt: audioPrompt, materialList: [image, named] }), storyboardMaterialList: [image, named] }
  const legacy = await revisedPlan(plan, (prepared) => {
    prepared.audio_references = [named]
    const after = prepared.after_snapshot as Row
    const modelRows = (after.modelConfig as Row).materialList as Row[]
    modelRows[1] = named
    ;(after.storyboardMaterialList as Row[])[1] = named
    prepared.request_hash = bodyHash(saved)
  })
  return { plan: legacy, saved }
}

it('requires a fresh preview before sending an old unclaimed relationship-name payload', async () => {
  const { plan } = await legacyNamedPlan()
  await expect(apply(plan)).rejects.toThrow('request changed since audio preview; preview again')
  expect(writes()).toEqual([])
})

it('refuses an unclaimed legacy preview that has no persistent audio name', async () => {
  const { plan } = await legacyNamedPlan(false)
  await expect(apply(plan)).rejects.toThrow('nonempty persisted fileName; preview again')
  expect(writes()).toEqual([])
})

it('only reads an already claimed legacy preview that has no persistent audio name', async () => {
  const { plan, saved } = await legacyNamedPlan(false)
  const prepared = JSON.parse(await readFile(String(plan.preview_path), 'utf8')) as Row
  await ledger.begin({ idempotencyKey: String(plan.fingerprint), method: 'storyboard_save',
    scriptId: 2708, requestSha256: String(prepared.request_hash) })
  board = saved
  expect(await apply(plan)).toMatchObject({ replayed: true, verified_readback: true })
  expect(writes()).toEqual([])
})

it.each([true, false])('only reconciles an already claimed legacy preview with retained name=%s', async (retained) => {
  const { plan, saved } = await legacyNamedPlan()
  const prepared = JSON.parse(await readFile(String(plan.preview_path), 'utf8')) as Row
  await ledger.begin({ idempotencyKey: String(plan.fingerprint), method: 'storyboard_save',
    scriptId: 2708, requestSha256: String(prepared.request_hash) })
  board = saved
  if (!retained) delete (board.storyboardMaterialList as Row[])[1]!.materialName
  expect(await apply(plan)).toMatchObject({ replayed: true, verified_readback: retained,
    status: retained ? 'applied' : 'readback_mismatch' })
  expect(writes()).toEqual([])
})

it('propagates a card-lock storage failure without fetching the current card or saving', async () => {
  const plan = await preview([voice]), start = calls.length
  storage.lockFailure = true
  await expect(apply(plan)).rejects.toMatchObject({ code: 'EACCES' })
  expect(calls.slice(start)).toEqual([])
})

it('reports fields removed from saved model and board data as a readback mismatch', async () => {
  const plan = await preview([voice])
  onPut = (body) => {
    const config = JSON.parse(String(body.modelConfig)) as Row
    delete config.seed
    body.modelConfig = config
    delete body.storyboardName
  }
  expect(await apply(plan)).toMatchObject({ status: 'readback_mismatch', verified_readback: false })
})

async function revisedPlan(plan: Row, change: (prepared: Row) => void, retainPath = false): Promise<Row> {
  const prepared = JSON.parse(await readFile(String(plan.preview_path), 'utf8')) as Row
  change(prepared)
  delete prepared.fingerprint
  const fingerprint = stableSha256(prepared)
  prepared.fingerprint = fingerprint
  const path = retainPath ? String(plan.preview_path) : join(root, 'video_tasks', `${fingerprint}.storyboard-audio.prepared.json`)
  await writeFile(path, JSON.stringify(prepared))
  return { fingerprint: retainPath ? plan.fingerprint : fingerprint, preview_path: path }
}

it.each([{ value: null }, { value: [] }, { value: 'not a card' }])('rejects nonobject provider card JSON %j', async ({ value }) => {
  readOverride = value
  await expect(preview([voice])).rejects.toMatchObject({ code: 'CONTRACT_CHANGED' })
  expect(writes()).toEqual([])
})

it.each(['broken', '[]', 'null'])('rejects malformed saved modelConfig %s', async (value) => {
  board.modelConfig = value
  await expect(preview([voice])).rejects.toMatchObject({ code: 'CONTRACT_CHANGED' })
  expect(writes()).toEqual([])
})

it.each(['broken', 'null', '[null]'])('rejects malformed model material-list JSON %s', async (value) => {
  board.modelConfig = JSON.stringify({ ...model, materialList: value })
  await expect(preview([voice])).rejects.toMatchObject({ code: 'CONTRACT_CHANGED' })
  expect(writes()).toEqual([])
})

it('reads a serialized model material list and retains the original prompt when removing all audio', async () => {
  board.modelConfig = JSON.stringify({ ...model, materialList: JSON.stringify([image]) })
  expect(await storyboardAudioMethod(client, ledger, { method: 'audio_preview', project_dir: root,
    script_id: 2708, storyboard_id: 1745324, audio_references: [] })).toMatchObject({ prompt: basePrompt })
  board.modelConfig = { ...model, prompt: null }
  await expect(storyboardAudioMethod(client, ledger, { method: 'audio_preview', project_dir: root,
    script_id: 2708, storyboard_id: 1745324, audio_references: [] })).rejects.toThrow('Missing storyboard prompt')
})

it('retains image materials when modelConfig has no materialList and rejects missing or empty prompt text', async () => {
  const config: Row = { ...model }
  delete config.materialList
  board.modelConfig = JSON.stringify(config)
  const plan = await preview([voice])
  expect(await apply(plan)).toMatchObject({ status: 'applied' })
  expect(JSON.parse(String(board.modelConfig))).toMatchObject({ materialList: [image, voice] })
  board.modelConfig = JSON.stringify({ ...model, prompt: 12 })
  await expect(preview([voice])).rejects.toThrow('complete audio-edit prompt')
  board.modelConfig = JSON.stringify(model)
  await expect(preview([voice], ' ')).rejects.toThrow('complete audio-edit prompt')
})

it('refuses a provider card with a different identity', async () => {
  board.id = 1745325
  await expect(preview([voice])).rejects.toThrow('identity mismatch')
  expect(writes()).toEqual([])
})

it('rejects an unknown audio operation without fetching or saving a card', async () => {
  await expect(storyboardAudioMethod(client, ledger, { method: 'other', project_dir: root,
    script_id: 2708, storyboard_id: 1745324 })).rejects.toThrow('Unknown storyboard audio method')
  expect(calls).toEqual([])
})

it.each([
  { version: 2 }, { operation: 'other' }, { prompt: null }, { request_hash: 12 }, { request_hash: 'sha256:broken' },
  { audio_references: {} }, { audio_references: 'broken' }, { audio_asset_bindings: {} },
  { audio_asset_bindings: [{ asset_id: 77, material_key: null, url: voice.materialUrl }] },
  { audio_asset_bindings: [{ asset_id: 77, material_key: voice.materialKey, url: null }] },
  { audio_asset_bindings: [{ asset_id: 77, material_key: 'other', url: voice.materialUrl }] },
  { audio_asset_bindings: [{ asset_id: 77, material_key: voice.materialKey, url: 'https://media.example/other.wav' }] },
  { before_snapshot: null }, { after_snapshot: [] },
])('rejects malformed frozen audio plan fields %j before saving', async (fields) => {
  const plan = await preview([voice]), changed = await revisedPlan(plan, (prepared) => { Object.assign(prepared, fields) })
  await expect(apply(changed)).rejects.toMatchObject({ code: 'CONTRACT_CHANGED' })
  expect(writes()).toEqual([])
})

it('rejects duplicate audio bindings and edited fingerprints before writing', async () => {
  const plan = await preview([{ ...voice, audio_asset_id: 77 }])
  const duplicate = await revisedPlan(plan, (prepared) => {
    const bindings = prepared.audio_asset_bindings as Row[]
    prepared.audio_asset_bindings = [...bindings, ...bindings]
  })
  await expect(apply(duplicate)).rejects.toThrow('Duplicate audio asset binding')
  const prepared = JSON.parse(await readFile(String(plan.preview_path), 'utf8')) as Row
  prepared.extra = 'unreviewed'
  await writeFile(String(plan.preview_path), JSON.stringify(prepared))
  await expect(apply(plan)).rejects.toThrow('fingerprint mismatch')
  expect(writes()).toEqual([])
})

it.each(['project', 'card', 'key'])('rejects a self-consistent audio plan for a different %s', async (kind) => {
  const plan = await preview([voice])
  const changed = await revisedPlan(plan, (prepared) => {
    if (kind === 'project') prepared.script_id = 2709
    else if (kind === 'card') prepared.storyboard_id = 1745325
    else prepared.prompt = `${audioPrompt}，新增文字`
  }, kind === 'key')
  await expect(apply(changed)).rejects.toThrow('project/card/key mismatch')
  expect(writes()).toEqual([])
})

it.each(['method', 'project', 'body'])('refuses a claimed key for another audio %s', async (kind) => {
  const plan = await preview([voice])
  await ledger.begin({ idempotencyKey: String(plan.fingerprint),
    method: kind === 'method' ? 'asset_remove' : 'storyboard_save',
    scriptId: kind === 'project' ? 2709 : 2708, requestSha256: kind === 'body' ? 'sha256:other' : String(plan.request_hash) })
  await expect(apply(plan)).rejects.toThrow('different audio edit')
  expect(writes()).toEqual([])
})

it('detects changes to provider fields excluded from the reviewed snapshot before sending', async () => {
  const plan = await preview([voice])
  board.custom = 'changed outside reviewed fields'
  await expect(apply(plan)).rejects.toThrow('request changed since audio preview')
  expect(writes()).toEqual([])
})

it.each(['provider', 'local'])('reports %s readback failure and replays an unsettled key without PUT', async (kind) => {
  const plan = await preview([voice])
  await ledger.begin({ idempotencyKey: String(plan.fingerprint), method: 'storyboard_save',
    scriptId: 2708, requestSha256: String(plan.request_hash) })
  if (kind === 'provider') onRead = async () => { throw new Error('provider disconnected') }
  else {
    const request = vi.spyOn(client, 'request').mockRejectedValueOnce(new Error('local reader unavailable'))
    onTestFinished(() => { request.mockRestore() })
  }
  expect(await apply(plan)).toMatchObject({ status: 'unknown', replayed: true, outcome: 'unknown',
    error: kind === 'provider' ? 'NETWORK_ERROR' : 'READBACK_FAILED' })
  expect(writes()).toEqual([])
})

it('propagates failure to record a fresh intent and releases the card lock without sending', async () => {
  const plan = await preview([voice])
  const claim = vi.spyOn(ledger, 'beginChecked').mockRejectedValueOnce(new Error('intent storage unavailable'))
  onTestFinished(() => { claim.mockRestore() })
  await expect(apply(plan)).rejects.toThrow('intent storage unavailable')
  expect(writes()).toEqual([])
  expect((await readdir(join(root, 'video_tasks'))).filter(name => name.endsWith('.storyboard-audio.lock'))).toEqual([])
})

it('previews adding a voice to the original card without changing images or generation settings', async () => {
  await expect(preview([voice])).resolves.toMatchObject({ status: 'ready', operation: 'storyboard_audio',
    before: [], after: [voice], paid_requests: 0 })
  expect(writes()).toEqual([])
})

it('adds the voice with one free PUT and verifies both material lists on the same card', async () => {
  const original = structuredClone(board)
  const plan = await preview([voice])
  expect(await apply(plan)).toMatchObject({ status: 'applied', verified_readback: true, paid_requests: 0 })
  expect(writes()).toHaveLength(1)
  expect(writes()[0]?.body).toEqual({ ...original, isGenerate: 0,
    modelConfig: JSON.stringify({ ...model, prompt: audioPrompt, materialList: [image, voice] }),
    storyboardMaterialList: [image, voice] })
  expect(calls.at(-1)).toMatchObject({ method: 'GET', path: '/aigc/storyboard/1745324' })
})

it('rechecks a saved audio preview against held sources before binding', async () => {
  const plan = await preview([voice])
  onTestFinished(() => { vi.unstubAllEnvs() })
  vi.stubEnv('MUSE_HELD_AUDIO_URL_SHA256', 'invalid')
  await expect(apply(plan)).rejects.toMatchObject({ code: 'INVALID_ARGUMENT' })
  vi.stubEnv('MUSE_HELD_AUDIO_URL_SHA256', createHash('sha256').update(voice.materialUrl).digest('hex'))
  await expect(apply(plan)).rejects.toMatchObject({ code: 'INVALID_ARGUMENT' })
  await expect(preview([voice])).rejects.toMatchObject({ code: 'INVALID_ARGUMENT' })
  expect(writes()).toEqual([])
  vi.stubEnv('MUSE_HELD_AUDIO_URL_SHA256', 'a'.repeat(64))
  await expect(apply(plan)).resolves.toMatchObject({ verified_readback: true })
})

it('updates an existing voice URL without creating another card or losing image selections', async () => {
  board.modelConfig = JSON.stringify({ ...model, prompt: audioPrompt, materialList: [image, voice] })
  board.storyboardMaterialList = JSON.stringify([image, voice])
  const changed = { ...voice, materialUrl: 'https://media.example/revised.wav', audioDuration: 3 }
  const plan = await preview([changed])
  expect(await apply(plan)).toMatchObject({ status: 'applied', verified_readback: true })
  expect(JSON.parse(String(writes()[0]?.body?.storyboardMaterialList))).toEqual([image, changed])
  expect(writes()[0]?.body).toMatchObject({ id: 1745324, scriptId: 2708, episodeId: 13, episodeCount: 2 })
})

it('removes audio explicitly while retaining every original image and generation setting', async () => {
  board.modelConfig = { ...model, prompt: audioPrompt, materialList: [image, voice] }
  board.storyboardMaterialList = [image, voice]
  const plan = await preview([], basePrompt)
  expect(await apply(plan)).toMatchObject({ status: 'applied', verified_readback: true })
  expect(writes()[0]?.body?.modelConfig).toEqual(model)
  expect(writes()[0]?.body?.storyboardMaterialList).toEqual([image])
})

it('repairs a prompt voice marker whose saved selection is missing using its verified project asset', async () => {
  board.modelConfig = { ...model, prompt: audioPrompt }
  const plan = await preview([{ ...voice, audio_asset_id: 77 }])
  expect(await apply(plan)).toMatchObject({ status: 'applied', verified_readback: true, paid_requests: 0 })
  expect(writes()).toHaveLength(1)
  expect(writes()[0]?.body?.storyboardMaterialList).toEqual([image, voice])
})

it('can clear a dangling voice marker when the model list still proves its audio type', async () => {
  board.modelConfig = { ...model, prompt: audioPrompt, materialList: [image, voice] }
  const plan = await preview([], basePrompt)
  expect(await apply(plan)).toMatchObject({ status: 'applied', verified_readback: true })
  expect(writes()[0]?.body?.modelConfig).toEqual(model)
  expect(writes()[0]?.body?.storyboardMaterialList).toEqual([image])
})

it('will not treat an unverified dangling marker or a selected image as a voice', async () => {
  board.modelConfig = { ...model, prompt: audioPrompt }
  await expect(preview([voice])).rejects.toThrow('preserve image marker')
  const retypedImage = { ...voice, materialKey: image.materialKey, audio_asset_id: 77 }
  await expect(preview([retypedImage], basePrompt)).rejects.toThrow('separate from image keys')
  expect(writes()).toEqual([])
})

it('refuses stale generation settings before any PUT', async () => {
  const plan = await preview([voice])
  board.modelConfig = JSON.stringify({ ...model, duration: 28 })
  await expect(apply(plan)).rejects.toMatchObject({ code: 'CONTRACT_CHANGED' })
  expect(writes()).toEqual([])
  board.modelConfig = JSON.stringify(model)
  expect(await apply(plan)).toMatchObject({ status: 'applied', verified_readback: true })
})

it('refuses a new binding while an audio-asset deletion flag exists', async () => {
  const plan = await preview([{ ...voice, audio_asset_id: 77 }])
  const flag = join(root, '.audio-asset-delete.lock')
  await writeFile(flag, '', { flag: 'wx', mode: 0o600 })
  const start = calls.length
  await expect(apply(plan)).rejects.toMatchObject({ code: 'CONTRACT_CHANGED' })
  expect(calls.slice(start)).toEqual([])
  expect(writes()).toEqual([])
  await unlink(flag)
  expect(await apply(plan)).toMatchObject({ status: 'applied', verified_readback: true })
})

it('refuses deletion starting after the card lock is created and releases that card lock', async () => {
  const plan = await preview([{ ...voice, audio_asset_id: 77 }])
  const flag = join(root, '.audio-asset-delete.lock')
  const cardLock = join(root, 'video_tasks', '2708.1745324.storyboard-audio.lock')
  const entered = Promise.withResolvers<undefined>(), release = Promise.withResolvers<undefined>()
  const originalCheck = audioOperationLock.assertNoAudioDeletion
  const check = vi.spyOn(audioOperationLock, 'assertNoAudioDeletion')
  onTestFinished(() => { check.mockRestore() })
  let checks = 0
  check.mockImplementation(async (projectRoot) => {
    if (projectRoot === root && ++checks === 2) {
      expect((await lstat(cardLock)).isFile()).toBe(true)
      entered.resolve(undefined)
      await release.promise
    }
    await originalCheck(projectRoot)
  })
  const start = calls.length
  const operation = apply(plan)
  try {
    await Promise.race([entered.promise, operation.then(() => { throw new Error('Save finished before the second deletion check') })])
    await writeFile(flag, '', { flag: 'wx', mode: 0o600 })
    release.resolve(undefined)
    await expect(operation).rejects.toMatchObject({ code: 'CONTRACT_CHANGED' })
  } finally {
    release.resolve(undefined)
    await Promise.allSettled([operation])
    check.mockRestore()
  }
  expect(calls.slice(start)).toEqual([])
  expect(writes()).toEqual([])
  expect((await readdir(join(root, 'video_tasks'))).filter(name => name.endsWith('.storyboard-audio.lock'))).toEqual([])
  await unlink(flag)
  expect(await apply(plan)).toMatchObject({ status: 'applied', verified_readback: true })
})

it('refuses replay during deletion and only reads the original card after the flag is released', async () => {
  const plan = await preview([{ ...voice, audio_asset_id: 77 }])
  expect(await apply(plan)).toMatchObject({ status: 'applied', verified_readback: true })
  const flag = join(root, '.audio-asset-delete.lock')
  await writeFile(flag, '', { flag: 'wx', mode: 0o600 })
  const busyStart = calls.length
  await expect(apply(plan)).rejects.toMatchObject({ code: 'CONTRACT_CHANGED' })
  expect(calls.slice(busyStart)).toEqual([])
  await unlink(flag)
  assets.delete(77)
  const replayStart = calls.length
  expect(await apply(plan)).toMatchObject({ status: 'applied', replayed: true, verified_readback: true })
  expect(calls.slice(replayStart)).toEqual([{ method: 'GET', path: '/aigc/storyboard/1745324' }])
  expect(writes()).toHaveLength(1)
})

it('refuses a competing key while the original card is being checked and saved', async () => {
  const firstPlan = await preview([voice])
  const secondPlan = await preview([{ ...voice, materialUrl: 'https://media.example/revised.wav' }])
  const entered = Promise.withResolvers<undefined>(), release = Promise.withResolvers<undefined>()
  let firstRead = true
  onRead = async () => {
    if (firstRead) { firstRead = false; entered.resolve(undefined); await release.promise }
  }
  const first = apply(firstPlan)
  try {
    await Promise.race([entered.promise, first.then(() => { throw new Error('Save finished before the held card read') })])
    await expect(apply(secondPlan)).rejects.toMatchObject({ code: 'CONTRACT_CHANGED' })
    expect(writes()).toEqual([])
  } finally { release.resolve(undefined); await first }
  expect(writes()).toHaveLength(1)
  expect((await readdir(join(root, 'video_tasks'))).filter(name => name.endsWith('.storyboard-audio.lock'))).toEqual([])
})

it('allows another card to save while the first card is being checked', async () => {
  otherBoard = { ...structuredClone(board), id: 1745325 }
  const firstPlan = await preview([voice])
  const otherPlan = await storyboardAudioMethod(client, ledger, {
    method: 'audio_preview', project_dir: root, script_id: 2708, storyboard_id: 1745325,
    audio_references: [voice], prompt: audioPrompt,
  })
  const entered = Promise.withResolvers<undefined>(), release = Promise.withResolvers<undefined>()
  let firstRead = true
  onRead = async (current) => {
    if (current.id === 1745324 && firstRead) { firstRead = false; entered.resolve(undefined); await release.promise }
  }
  const first = apply(firstPlan)
  try {
    await Promise.race([entered.promise, first.then(() => { throw new Error('Save finished before the held card read') })])
    expect(await apply(otherPlan, { storyboard_id: 1745325 })).toMatchObject({ status: 'applied', verified_readback: true })
    expect(writes()[0]?.body?.id).toBe(1745325)
  } finally { release.resolve(undefined); await first }
  expect(writes()).toHaveLength(2)
})

it('holds the card lock until the saved state readback finishes', async () => {
  const firstPlan = await preview([voice])
  const entered = Promise.withResolvers<undefined>(), release = Promise.withResolvers<undefined>()
  let saved = false, paused = false
  onPut = () => { saved = true }
  onRead = async () => {
    if (saved && !paused) { paused = true; entered.resolve(undefined); await release.promise }
  }
  const first = apply(firstPlan)
  let nextPlan: Row
  try {
    await Promise.race([entered.promise, first.then(() => { throw new Error('Save finished before the held readback') })])
    nextPlan = await preview([{ ...voice, materialUrl: 'https://media.example/revised.wav' }])
    await expect(apply(nextPlan)).rejects.toMatchObject({ code: 'CONTRACT_CHANGED' })
    expect(writes()).toHaveLength(1)
  } finally { release.resolve(undefined); await first }
  expect(await apply(nextPlan)).toMatchObject({ status: 'applied', verified_readback: true })
  expect(writes()).toHaveLength(2)
})

it('requires the reviewed fingerprint and its matching idempotency key', async () => {
  const plan = await preview([voice])
  await expect(apply(plan, { expected_fingerprint: 'a'.repeat(64) })).rejects.toMatchObject({ code: 'CONTRACT_CHANGED' })
  await expect(apply(plan, { idempotency_key: 'other-key' })).rejects.toMatchObject({ code: 'CONTRACT_CHANGED' })
  expect(writes()).toEqual([])
})

it('rejects changing an image marker while adding a voice', async () => {
  await expect(preview([voice], '@[另一角色](zhou)声音参照@[周海生声音](zhou-voice)'))
    .rejects.toMatchObject({ code: 'INVALID_ARGUMENT' })
  expect(writes()).toEqual([])
})

it('rejects audio without matching prompt markers and duplicate material keys', async () => {
  await expect(preview([voice], basePrompt)).rejects.toMatchObject({ code: 'INVALID_ARGUMENT' })
  await expect(preview([voice, { ...voice, sortOrder: 2 }])).rejects.toMatchObject({ code: 'INVALID_ARGUMENT' })
  expect(writes()).toEqual([])
})

it('rejects invalid audio URL and duration before saving the card', async () => {
  await expect(preview([{ ...voice, materialUrl: 'http://media.example/voice.wav' }]))
    .rejects.toMatchObject({ code: 'CONTRACT_CHANGED' })
  await expect(preview([{ ...voice, audioDuration: 16 }])).rejects.toMatchObject({ code: 'CONTRACT_CHANGED' })
  expect(writes()).toEqual([])
})

it('accepts provider audit churn and added fields while verifying requested audio and model fields', async () => {
  const plan = await preview([voice])
  onPut = (body) => {
    body.isGenerate = 1
    body.updateTime = 'new audit time'
    body.providerAdded = 'readback metadata'
    body.storyboardMaterialList = (body.storyboardMaterialList as Row[])
      .map(item => ({ ...item, id: 900, updateTime: 'changed', serverFlag: 1 }))
    const config = JSON.parse(String(body.modelConfig)) as Row
    config.providerExtra = true
    body.modelConfig = config
  }
  expect(await apply(plan)).toMatchObject({ status: 'applied', verified_readback: true })
})

it('reports a readback mismatch when the provider drops an image', async () => {
  const plan = await preview([voice])
  onPut = (body) => { body.storyboardMaterialList = [voice] }
  expect(await apply(plan)).toMatchObject({ status: 'readback_mismatch', verified_readback: false })
})

it('accepts provider-filled audio identifiers absent from the reviewed request', async () => {
  const plan = await preview([voice])
  onPut = (body) => {
    const enrich = (item: Row) => item.materialType === 'audio'
      ? { ...item, assetId: 901, materialAssetId: 902 } : item
    body.storyboardMaterialList = (body.storyboardMaterialList as Row[]).map(enrich)
    const config = JSON.parse(String(body.modelConfig)) as Row
    config.materialList = (config.materialList as Row[]).map(enrich)
    body.modelConfig = config
  }
  expect(await apply(plan)).toMatchObject({ status: 'applied', verified_readback: true })
})

it('reports a readback mismatch when the saved audio URL differs from the reviewed reference', async () => {
  const plan = await preview([voice])
  onPut = (body) => {
    body.storyboardMaterialList = [image, { ...voice, materialUrl: 'https://media.example/different.wav' }]
  }
  expect(await apply(plan)).toMatchObject({ status: 'readback_mismatch', verified_readback: false })
})

it.each([
  ['storyboardMaterialList', 'rename'],
  ['modelConfig', 'rename'], ['modelConfig', 'drop'],
])('reports a readback mismatch when %s materials %s the requested materialName', async (list, change) => {
  const named = { ...voice, materialName: 'reviewed voice name' }
  const plan = await preview([named])
  onPut = (body) => {
    const revised: Row = { ...named }
    if (change === 'drop') delete revised.materialName
    else revised.materialName = 'different voice name'
    if (list === 'storyboardMaterialList') body.storyboardMaterialList = [image, revised]
    else body.modelConfig = { ...model, prompt: audioPrompt, materialList: [image, revised] }
  }
  const result = await apply(plan)
  expect(result).toMatchObject({ status: 'readback_mismatch', verified_readback: false,
    mismatched_fields: [list] })
  expect(result.next).toContain('Do not claim completion')
})

it.each(['rename', 'drop'])('does not verify a relationship table that %s the persisted fileName', async (change) => {
  const plan = await preview([voice])
  onPut = (body) => {
    const revised: Row = { ...voice }
    if (change === 'drop') delete revised.fileName
    else revised.fileName = 'another character'
    body.storyboardMaterialList = [image, revised]
  }
  const result = await apply(plan)
  expect(result).toMatchObject({ status: 'readback_mismatch', verified_readback: false,
    mismatched_fields: ['storyboardMaterialList'] })
  expect(result.next).toContain('original preview and key')
  expect(JSON.stringify(result)).not.toContain('https://')
  expect(await apply(plan)).toMatchObject({ replayed: true, verified_readback: false })
  expect(writes()).toHaveLength(1)
})

it('does not resend an unknown save and reconciles the applied card under the original key', async () => {
  const plan = await preview([voice])
  onPut = () => { throw new Error('connection interrupted after provider save') }
  expect(await apply(plan)).toMatchObject({ status: 'applied', outcome: 'unknown', verified_readback: true })
  expect(await apply(plan)).toMatchObject({ replayed: true, status: 'applied', verified_readback: true })
  expect(writes()).toHaveLength(1)
})

it.each([
  ['accepted', 'delete'], ['accepted', 'change URL'],
  ['unknown', 'delete'], ['unknown', 'change URL'],
])('reconciles an %s save after the audio library asset undergoes %s', async (outcome, change) => {
  const plan = await preview([{ ...voice, audio_asset_id: 77 }])
  if (outcome === 'unknown') onPut = () => { throw new Error('connection interrupted after provider save') }
  expect(await apply(plan)).toMatchObject({ status: 'applied', outcome, verified_readback: true })
  if (change === 'delete') assets.delete(77)
  else assets.set(77, { id: 77, scriptId: 2708, assetType: 4, assetUrl: 'https://media.example/replaced.wav' })
  const start = calls.length
  expect(await apply(plan)).toMatchObject({ status: 'applied', replayed: true, outcome, verified_readback: true })
  expect(calls.slice(start)).toEqual([{ method: 'GET', path: '/aigc/storyboard/1745324' }])
  expect(writes()).toHaveLength(1)
})

it.each(['image', 'video'])('rejects a direct audio preview containing a %s row', async (type) => {
  await expect(preview([{ ...voice, materialType: type }])).rejects.toMatchObject({ code: 'CONTRACT_CHANGED' })
  expect(writes()).toEqual([])
})

it('rejects a non-audio row from a self-consistent prepared file before saving', async () => {
  const plan = await preview([voice])
  const prepared = JSON.parse(await readFile(String(plan.preview_path), 'utf8')) as Row
  const nonAudio = { ...voice, materialType: 'image' }
  prepared.audio_references = [nonAudio]
  const after = prepared.after_snapshot as Row
  for (const row of after.storyboardMaterialList as Row[]) {
    if (row.materialKey === voice.materialKey) row.materialType = 'image'
  }
  for (const row of (after.modelConfig as Row).materialList as Row[]) {
    if (row.materialKey === voice.materialKey) row.materialType = 'image'
  }
  prepared.request_hash = bodyHash({ ...board, isGenerate: 0,
    modelConfig: JSON.stringify({ ...model, prompt: audioPrompt, materialList: [image, nonAudio] }),
    storyboardMaterialList: [image, nonAudio] })
  delete prepared.fingerprint
  const fingerprint = stableSha256(prepared)
  prepared.fingerprint = fingerprint
  const path = join(root, 'video_tasks', `${fingerprint}.storyboard-audio.prepared.json`)
  await writeFile(path, JSON.stringify(prepared))
  await expect(apply({ fingerprint, preview_path: path })).rejects.toMatchObject({ code: 'CONTRACT_CHANGED' })
  expect(writes()).toEqual([])
})

it('refuses a project mismatch and a noncanonical prepared path', async () => {
  await writeFile(join(root, 'project_config.json'), JSON.stringify({ jubian_script_id: 2709 }))
  await expect(preview([voice])).rejects.toMatchObject({ code: 'PROJECT_BINDING_INVALID' })
  await writeFile(join(root, 'project_config.json'), JSON.stringify({ jubian_script_id: 2708 }))
  const plan = await preview([voice])
  await expect(apply(plan, { preview_path: join(root, 'unreviewed.json') })).rejects.toMatchObject({ code: 'CONTRACT_CHANGED' })
  expect(writes()).toEqual([])
})

it('freezes a verified audio-asset association without writing its local binding field to provider rows', async () => {
  const plan = await preview([{ ...voice, audio_asset_id: 77 }])
  expect(plan).toMatchObject({ audio_asset_bindings: [{ asset_id: 77, material_key: 'zhou-voice', url: voice.materialUrl }] })
  expect(await apply(plan)).toMatchObject({ status: 'applied', verified_readback: true })
  expect(writes()[0]?.body?.storyboardMaterialList).toEqual([image, voice])
  expect(JSON.parse(String(writes()[0]?.body?.modelConfig))).toMatchObject({ materialList: [image, voice] })
})

it('refuses binding an audio row to a different asset URL', async () => {
  await expect(preview([{ ...voice, audio_asset_id: 77, materialUrl: 'https://media.example/unrelated.wav' }]))
    .rejects.toMatchObject({ code: 'CONTRACT_CHANGED' })
  expect(writes()).toEqual([])
})

it('refuses an audio-asset deletion or URL change after preview before saving the card', async () => {
  const plan = await preview([{ ...voice, audio_asset_id: 77 }])
  assets.delete(77)
  await expect(apply(plan)).rejects.toMatchObject({ code: 'CONTRACT_CHANGED' })
  assets.set(77, { id: 77, scriptId: 2708, assetType: 4, assetUrl: 'https://media.example/replaced.wav', isLocal: 1 })
  await expect(apply(plan)).rejects.toMatchObject({ code: 'CONTRACT_CHANGED' })
  expect(writes()).toEqual([])
})

it('refuses a combined reference duration above fifteen seconds before any binding PUT', async () => {
  const references = Array.from({ length: 8 }, (_, index) => ({ ...voice, materialKey: `voice-${index}`, sortOrder: index + 1 }))
  await expect(preview(references)).rejects.toThrow('Total reference audio duration exceeds 15 seconds')
  expect(calls.some(call => call.method === 'PUT')).toBe(false)
  expect(board.storyboardMaterialList).toEqual([image])
})


const adultProfile = { description: '成年周海生', reference_audio_asset_id: 77, reference_audio: voice.materialUrl,
  reference_audio_sha256: 'a'.repeat(64), reference_audio_duration_seconds: 2 }
const childProfile = { description: '童年周海生', reference_audio_asset_id: 78,
  reference_audio: 'https://media.example/zhou-child.wav', reference_audio_sha256: 'b'.repeat(64), reference_audio_duration_seconds: 2 }
const phasedCharacter = { character_id: 'zhou', voice_profile: adultProfile,
  voice_profiles: [{ voice_period_id: 'adult', ...adultProfile }, { voice_period_id: 'child', ...childProfile }] }
const adultReference = { ...voice, audio_asset_id: 77, character_id: 'zhou', voice_period_id: 'adult' }
async function voices(characters: unknown): Promise<void> {
  await writeFile(join(root, 'project_config.json'), JSON.stringify({ jubian_script_id: 2708, project_bible: { characters } }))
  assets.set(78, { id: 78, scriptId: 2708, assetType: 4, assetName: '童年周海生声音', assetUrl: childProfile.reference_audio, isLocal: 1, delFlag: '0' })
}

it('binds adult and child voices independently and strips local identities from both provider lists', async () => {
  await voices([phasedCharacter])
  const child = { ...voice, materialKey: 'child-voice', materialUrl: childProfile.reference_audio,
    sortOrder: 2, audio_asset_id: 78, character_id: 'zhou', voice_period_id: 'child' }
  const plan = await preview([adultReference, child], `${audioPrompt}，童年参照@[童年声音](child-voice)`)
  expect(plan.audio_asset_bindings).toEqual([
    { asset_id: 77, material_key: voice.materialKey, url: voice.materialUrl, character_id: 'zhou',
      voice_period_id: 'adult', voice_profile_fingerprint: stableSha256(phasedCharacter.voice_profiles[0]) },
    { asset_id: 78, material_key: 'child-voice', url: child.materialUrl, character_id: 'zhou',
      voice_period_id: 'child', voice_profile_fingerprint: stableSha256(phasedCharacter.voice_profiles[1]) },
  ])
  expect(await apply(plan)).toMatchObject({ status: 'applied', verified_readback: true })
  const put = writes()[0]?.body
  expect(put).toBeDefined()
  if (!put) throw new Error('Missing PUT payload')
  for (const rows of [put.storyboardMaterialList, (JSON.parse(String(put.modelConfig)) as Row).materialList]) {
    expect(rows).toEqual([image, voice, { materialType: 'audio', materialUrl: child.materialUrl,
      materialKey: 'child-voice', sortOrder: 2, audioDuration: 2, fileName: voice.fileName }])
  }
})

it('supports the legacy default only when a character has no voice periods', async () => {
  await voices([{ character_id: 'zhou', voice_profile: adultProfile }])
  const plan = await preview([{ ...voice, audio_asset_id: 77, character_id: 'zhou' }])
  expect(plan.audio_asset_bindings).toEqual([{ asset_id: 77, material_key: voice.materialKey, url: voice.materialUrl,
    character_id: 'zhou', voice_profile_fingerprint: stableSha256(adultProfile) }])
  expect(await apply(plan)).toMatchObject({ status: 'applied' })
  await voices([{ character_id: 'zhou', voice_profile: adultProfile, voice_profiles: [] }])
  expect(await preview([{ ...voice, audio_asset_id: 77, character_id: 'zhou' }])).toMatchObject({ status: 'ready' })
})

it.each([
  { identity: { character_id: '' }, message: 'character_id' },
  { identity: { character_id: 3 }, message: 'character_id' },
  { identity: { voice_period_id: 'adult' }, message: 'character_id' },
  { identity: { character_id: 'zhou', voice_period_id: '' }, message: 'voice_period_id' },
  { identity: { character_id: 'zhou', voice_period_id: 3 }, message: 'voice_period_id' },
])('refuses malformed local voice identity $identity without a provider save', async ({ identity, message }) => {
  await voices([phasedCharacter])
  await expect(preview([{ ...voice, audio_asset_id: 77, ...identity }])).rejects.toThrow(message)
  expect(writes()).toEqual([])
})

it('requires an actual asset ID for character-aware binding', async () => {
  await voices([phasedCharacter])
  await expect(preview([{ ...voice, character_id: 'zhou', voice_period_id: 'adult' }])).rejects.toThrow('require audio_asset_id')
  expect(writes()).toEqual([])
})

it.each([
  { characters: null, reference: adultReference, message: 'not configured' },
  { characters: [null], reference: adultReference, message: 'JSON object' },
  { characters: [], reference: adultReference, message: 'exact stable character' },
  { characters: [phasedCharacter, phasedCharacter], reference: adultReference, message: 'exact stable character' },
  { characters: [{ ...phasedCharacter, voice_profiles: {} }], reference: adultReference, message: 'material list' },
  { characters: [phasedCharacter], reference: { ...voice, audio_asset_id: 77, character_id: 'zhou' }, message: 'requires voice_period_id' },
  { characters: [phasedCharacter], reference: { ...adultReference, voice_period_id: 'elder' }, message: 'missing or ambiguous' },
  { characters: [{ ...phasedCharacter, voice_profiles: [phasedCharacter.voice_profiles[0], phasedCharacter.voice_profiles[0]] }],
    reference: adultReference, message: 'missing or ambiguous' },
  { characters: [{ character_id: 'zhou', voice_profile: adultProfile }], reference: adultReference, message: 'no legacy voice fallback' },
  { characters: [{ character_id: 'zhou' }], reference: { ...voice, audio_asset_id: 77, character_id: 'zhou' }, message: 'JSON object' },
  { characters: [phasedCharacter], reference: { ...adultReference, voice_period_id: 'child' }, message: 'ID and URL differ' },
  { characters: [{ ...phasedCharacter, voice_profiles: [{ voice_period_id: 'adult', ...adultProfile,
    reference_audio: childProfile.reference_audio }] }], reference: adultReference, message: 'ID and URL differ' },
])('refuses unresolved character-period associations $message', async ({ characters, reference, message }) => {
  await voices(characters)
  await expect(preview([reference])).rejects.toThrow(message)
  expect(writes()).toEqual([])
})

it('refuses unreadable or changed project voice identities during asynchronous preview reads', async () => {
  await voices([phasedCharacter])
  onRead = async () => { await writeFile(join(root, 'project_config.json'), 'broken') }
  await expect(preview([adultReference])).rejects.toThrow('Cannot read current project voice identities')
  await voices([phasedCharacter])
  onRead = async () => { await writeFile(join(root, 'project_config.json'), JSON.stringify({ jubian_script_id: 2709 })) }
  await expect(preview([adultReference])).rejects.toThrow('another project')
  await voices([phasedCharacter])
  onRead = async () => { await writeFile(join(root, 'project_config.json'), JSON.stringify({ jubian_script_id: 2708 })) }
  await expect(preview([adultReference])).rejects.toThrow('JSON object')
  expect(writes()).toEqual([])
})

it('rechecks a selected voice profile after current-card read before sending a new save', async () => {
  await voices([phasedCharacter])
  const plan = await preview([adultReference])
  onRead = async () => { await voices([{ ...phasedCharacter, voice_profiles: [
    { ...phasedCharacter.voice_profiles[0], description: '另一个版本' }, phasedCharacter.voice_profiles[1],
  ] }]) }
  await expect(apply(plan)).rejects.toThrow('changed since audio preview')
  expect(writes()).toEqual([])
})

it('allows other-period and costume updates but a claimed key never saves again after voice removal', async () => {
  await voices([phasedCharacter])
  const plan = await preview([adultReference])
  await voices([{ ...phasedCharacter, asset_id: 99, voice_profiles: [phasedCharacter.voice_profiles[0],
    { ...phasedCharacter.voice_profiles[1], description: '童年新版本' }] }])
  expect(await apply(plan)).toMatchObject({ status: 'applied', replayed: false })
  await voices([])
  expect(await apply(plan)).toMatchObject({ status: 'applied', replayed: true })
  expect(writes()).toHaveLength(1)
})

it.each([
  { character_id: 'zhou' },
  { voice_period_id: 'adult' },
  { voice_profile_fingerprint: 'a'.repeat(64) },
  { character_id: 'zhou', voice_profile_fingerprint: 3 },
  { character_id: 'zhou', voice_profile_fingerprint: 'broken' },
  { character_id: '', voice_profile_fingerprint: 'a'.repeat(64) },
  { character_id: 'zhou', voice_period_id: '', voice_profile_fingerprint: 'a'.repeat(64) },
])('refuses malformed frozen identity fields %j without saving', async (fields) => {
  const plan = await preview([{ ...voice, audio_asset_id: 77 }])
  const changed = await revisedPlan(plan, (prepared) => {
    const [binding] = prepared.audio_asset_bindings as Row[]
    if (!binding) throw new Error('Missing audio binding fixture')
    Object.assign(binding, fields)
  })
  await expect(apply(changed)).rejects.toThrow()
  expect(writes()).toEqual([])
})


it.each(['audio_asset_id', 'character_id', 'voice_period_id'])('refuses %s injected into a frozen provider audio row', async (field) => {
  const plan = await preview([voice])
  const changed = await revisedPlan(plan, (prepared) => {
    const [row] = prepared.audio_references as Row[]
    if (!row) throw new Error('Missing audio reference fixture')
    row[field] = field === 'audio_asset_id' ? 77 : 'zhou'
  })
  await expect(apply(changed)).rejects.toThrow('omit local identity fields')
  expect(writes()).toEqual([])
})


it.each([{ character: 'other', period: 'adult' }, { character: 'zhou', period: 'child' }])(
  'refuses a remote shared slot contradicting the local selected voice %j', async ({ character, period }) => {
    await voices([phasedCharacter])
    assets.set(77, { id: 77, scriptId: 2708, assetType: 4, assetName: `声音 ${encodeVoiceSlot(2708, character, period)}`,
      url: voice.materialUrl, isLocal: 1, delFlag: '0' })
    await expect(preview([adultReference])).rejects.toThrow('Remote voice slot differs')
    expect(writes()).toEqual([])
  },
)

it('accepts an exact remote character/period slot but refuses a later remote rename before a new save', async () => {
  await voices([phasedCharacter])
  assets.set(77, { id: 77, scriptId: 2708, assetType: 4, assetName: `声音 ${encodeVoiceSlot(2708, 'zhou', 'adult')}`,
    url: voice.materialUrl, isLocal: 1, delFlag: '0' })
  const plan = await preview([adultReference])
  assets.set(77, { id: 77, scriptId: 2708, assetType: 4, assetName: `声音 ${encodeVoiceSlot(2708, 'zhou', 'child')}`,
    url: voice.materialUrl, isLocal: 1, delFlag: '0' })
  await expect(apply(plan)).rejects.toThrow('Remote voice slot differs')
  expect(writes()).toEqual([])
})

it('requires explicit character identities for a canonical shared asset instead of downgrading to asset-only', async () => {
  assets.set(77, { id: 77, scriptId: 2708, assetType: 4, assetName: `声音 ${encodeVoiceSlot(2708, 'zhou', 'adult')}`,
    url: voice.materialUrl, isLocal: 1, delFlag: '0' })
  await expect(preview([{ ...voice, audio_asset_id: 77 }])).rejects.toThrow('Shared character voice requires character_id and voice_period_id')
  expect(writes()).toEqual([])
})

it.each([undefined, null, []])('reports a missing or malformed project bible %s as a local configuration error', async (bible) => {
  await writeFile(join(root, 'project_config.json'), JSON.stringify({ jubian_script_id: 2708, project_bible: bible }))
  await expect(preview([adultReference])).rejects.toMatchObject({ code: 'INVALID_ARGUMENT',
    message: 'Jubian tool call is missing an argument it cannot run without: Project voice configuration project_bible must be a JSON object; adopt the approved character voice, then preview again' })
  expect(writes()).toEqual([])
})

it.each([false, true])('cannot downgrade an adopted phased voice to a legacy reference with asset ID %s', async (includeId) => {
  await voices([phasedCharacter])
  await expect(preview([{ ...voice, ...(includeId ? { audio_asset_id: 77 } : {}) }])).rejects.toThrow('Adopted character voice requires its exact')
  expect(writes()).toEqual([])
})

it('requires identities when a legacy prepared reference becomes an adopted phased voice before apply', async () => {
  const plan = await preview([voice])
  await voices([phasedCharacter])
  await expect(apply(plan)).rejects.toThrow('Adopted character voice requires its exact')
  expect(writes()).toEqual([])
})

it('requires identities when a legacy asset acquires a shared slot before apply', async () => {
  const plan = await preview([{ ...voice, audio_asset_id: 77 }])
  assets.set(77, { id: 77, scriptId: 2708, assetType: 4, assetName: `声音 ${encodeVoiceSlot(2708, 'zhou', 'adult')}`,
    url: voice.materialUrl, isLocal: 1, delFlag: '0' })
  await expect(apply(plan)).rejects.toThrow('Shared character voice requires')
  expect(writes()).toEqual([])
})

it('retains a URL-only reference unrelated to adopted character voices', async () => {
  await voices([phasedCharacter])
  const unrelated = { ...voice, materialUrl: 'https://media.example/ambient.wav' }
  const plan = await preview([unrelated])
  expect(await apply(plan)).toMatchObject({ status: 'applied', verified_readback: true })
})

it('retains legacy references when unrelated characters have no voice profiles', async () => {
  await voices([{ character_id: 'unrelated' }])
  expect(await preview([voice])).toMatchObject({ status: 'ready' })
  await voices([{ character_id: 'zhou', voice_profile: adultProfile }])
  expect(await preview([voice])).toMatchObject({ status: 'ready' })
})

it('retains unrelated legacy URL editing when the project bible configures delivery without characters', async () => {
  await writeFile(join(root, 'project_config.json'), JSON.stringify({ jubian_script_id: 2708,
    project_bible: { delivery: { type: 'short_drama' } } }))
  expect(await apply(await preview([voice]))).toMatchObject({ status: 'applied', verified_readback: true })
})

it.each(['add', 'remove'])('rejects image-marker %s during an audio-only edit', async (change) => {
  const prompt = change === 'add' ? `${audioPrompt}，@[门](door)` : '@[周海生声音](zhou-voice)'
  await expect(preview([voice], prompt)).rejects.toThrow('preserve image marker names, keys and order')
  expect(writes()).toEqual([])
})

it.each([undefined, null])('accepts omitted provider audio display fields only when the model list corroborates them (%s)', async (omission) => {
  const named = { ...voice, materialName: 'reviewed voice name' }
  const plan = await preview([named])
  onPut = (body) => {
    const revised: Row = omission === undefined
      ? Object.fromEntries(Object.entries(named).filter(([field]) => !['materialName', 'audioDuration'].includes(field)))
      : { ...named, materialName: null, audioDuration: null }
    body.storyboardMaterialList = [image, revised]
  }
  expect(await apply(plan)).toMatchObject({ status: 'applied', verified_readback: true })
  expect(await apply(plan)).toMatchObject({ status: 'applied', verified_readback: true, replayed: true })
  expect(writes()).toHaveLength(1)
})

it.each(['materialName', 'audioDuration'])('does not accept %s omitted from both provider audio lists', async (field) => {
  const named = { ...voice, materialName: 'reviewed voice name' }
  const plan = await preview([named])
  onPut = (body) => {
    const revised: Row = Object.fromEntries(Object.entries(named).filter(([key]) => key !== field))
    body.storyboardMaterialList = [image, revised]
    body.modelConfig = { ...model, prompt: audioPrompt, materialList: [image, revised] }
  }
  expect(await apply(plan)).toMatchObject({ status: 'readback_mismatch', verified_readback: false })
})

it.each(['materialUrl', 'materialKey', 'materialType', 'sortOrder', 'audioDuration', 'materialName'])('rejects a changed audio %s despite model-list corroboration', async (field) => {
  const named = { ...voice, materialName: 'reviewed voice name' }
  const plan = await preview([named])
  onPut = (body) => { body.storyboardMaterialList = [image, { ...named, [field]: field === 'sortOrder' || field === 'audioDuration' ? 8 : 'different' }] }
  expect(await apply(plan)).toMatchObject({ status: 'readback_mismatch', verified_readback: false })
})


it.each([false, true])('refuses deleted audio on %s character-aware preview without any PUT', async (phased) => {
  await voices([phasedCharacter])
  assets.set(77, { id: 77, scriptId: 2708, assetType: 4, assetName: '周海生声音', assetUrl: voice.materialUrl, delFlag: '1' })
  await expect(preview([phased ? adultReference : { ...voice, audio_asset_id: 77 }])).rejects.toThrow('Only this storyboard audio binding is pending')
  expect(writes()).toEqual([])
})

it('warns on an absent provider flag and signed URL rotation for an exact same-project voice period', async () => {
  await voices([phasedCharacter])
  assets.set(77, { id: 77, scriptId: 2708, assetType: 4, assetName: '周海生声音', assetUrl: `${voice.materialUrl}?Signature=fresh` })
  const plan = await preview([adultReference])
  expect(plan.warnings).toHaveLength(3)
  expect(plan.audio_references).toMatchObject([{ materialUrl: `${voice.materialUrl}?Signature=fresh` }])
  expect(await apply(plan)).toMatchObject({ status: 'applied', warnings: [expect.any(String)] })
})

it.each([null, 'http://cdn.example/voice.mp3', 'https://user:pw@cdn.example/voice.mp3', 'bad-url'])(
  'refuses unsafe or absent media locations as a rotated signature: %s', async (assetUrl) => {
    await voices([phasedCharacter])
    assets.set(77, { id: 77, scriptId: 2708, assetType: 4, assetName: '周海生声音', assetUrl, delFlag: 0 })
    await expect(preview([adultReference])).rejects.toThrow()
    expect(writes()).toEqual([])
  })

it('reconciles a signed URL rotation after preview without replacing the saved audio edit intent', async () => {
  await voices([phasedCharacter])
  const plan = await preview([adultReference])
  assets.set(77, { id: 77, scriptId: 2708, assetType: 4, assetName: '周海生声音', delFlag: 0,
    assetUrl: `${voice.materialUrl}?Signature=fresh` })
  expect(await apply(plan)).toMatchObject({ status: 'applied', warnings: [expect.stringContaining('签名')] })
})

it.each(['pending', null])('requires explicit active detail on a phased voice with flag %s before preview', async (delFlag) => {
  await voices([phasedCharacter])
  assets.set(77, { id: 77, scriptId: 2708, assetType: 4, assetName: '周海生声音', assetUrl: voice.materialUrl, delFlag })
  await expect(preview([adultReference])).rejects.toThrow('continue independent work')
  expect(writes()).toEqual([])
})

it.each(['deleted', 'unknown'] as const)('rechecks %s phased voice state before applying the prepared original-card edit', async (state) => {
  await voices([phasedCharacter])
  const plan = await preview([adultReference])
  assets.set(77, { id: 77, scriptId: 2708, assetType: 4, assetName: '周海生声音', assetUrl: voice.materialUrl,
    delFlag: state === 'deleted' ? '1' : 'pending' })
  await expect(apply(plan)).rejects.toThrow('Only this storyboard audio binding is pending')
  expect(writes()).toEqual([])
})

it('retains legacy unphased binding compatibility when deletion evidence is unavailable', async () => {
  assets.set(77, { id: 77, scriptId: 2708, assetType: 4, assetName: '周海生声音', assetUrl: voice.materialUrl })
  const plan = await preview([{ ...voice, audio_asset_id: 77 }])
  expect(await apply(plan)).toMatchObject({ status: 'applied', verified_readback: true })
  expect(writes()).toHaveLength(1)
})

it.each([{ delFlag: '0', deleted: true }, { delFlag: '1', deleted: false }, { delFlag: true }, { delFlag: null }])(
  'refuses explicitly conflicting or unreadable deletion flags on legacy preview and apply: %j', async (flags) => {
    const reference = { ...voice, audio_asset_id: 77 }
    const plan = await preview([reference])
    assets.set(77, { id: 77, scriptId: 2708, assetType: 4, assetName: '周海生声音', assetUrl: voice.materialUrl, ...flags })
    await expect(preview([reference])).rejects.toMatchObject({ code: 'CONTRACT_CHANGED' })
    await expect(apply(plan)).rejects.toMatchObject({ code: 'CONTRACT_CHANGED' })
    expect(writes()).toEqual([])
  })


it('keeps same-name references separate by their keys, URLs and group order', async () => {
  const first: Row = { ...voice, materialKey: 'voice-a', materialName: '同一显示名' }
  delete first.fileName
  const second: Row = { ...voice, materialKey: 'voice-b', materialUrl: 'https://media.example/second.wav',
    materialName: '同一显示名', fileName: 'explicit-second.wav', sortOrder: 2 }
  const plan = await preview([first, second], `${basePrompt}，参照@[同一显示名](voice-a)与@[同一显示名](voice-b)`)
  expect(plan.audio_references).toEqual([{ ...first, fileName: '同一显示名' }, second])
  expect(await apply(plan)).toMatchObject({ status: 'applied', verified_readback: true })
  expect((board.storyboardMaterialList as Row[]).slice(1)).toEqual([
    { ...voice, materialKey: 'voice-a', fileName: '同一显示名' },
    { ...voice, materialKey: 'voice-b', materialUrl: 'https://media.example/second.wav', fileName: 'explicit-second.wav', sortOrder: 2 },
  ])
  expect(writes()).toHaveLength(1)
})

it.each([
  ['fileName', 'different-name.wav'], ['materialUrl', 'https://media.example/wrong.wav'],
  ['materialKey', 'voice-a'], ['sortOrder', 1],
])('retains the claimed key when saved reference %s differs', async (field, value) => {
  const references = [
    { ...voice, materialKey: 'voice-a', materialName: '同一显示名' },
    { ...voice, materialKey: 'voice-b', materialName: '同一显示名', materialUrl: 'https://media.example/second.wav', sortOrder: 2 },
  ]
  const plan = await preview(references, `${basePrompt}，参照@[同一显示名](voice-a)与@[同一显示名](voice-b)`)
  onPut = (body) => {
    const rows = body.storyboardMaterialList as Row[]
    body.storyboardMaterialList = [rows[0], rows[1], { ...rows[2], [field]: value }]
  }
  expect(await apply(plan)).toMatchObject({ status: 'readback_mismatch', verified_readback: false,
    mismatched_fields: ['storyboardMaterialList'] })
  const claimed = await ledger.records()
  expect(claimed).toHaveLength(1)
  expect(claimed[0]?.idempotency_key).toBe(plan.fingerprint)
  expect(await apply(plan)).toMatchObject({ replayed: true, verified_readback: false })
  expect(await ledger.records()).toEqual(claimed)
  expect(writes()).toHaveLength(1)
})
