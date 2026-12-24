/** Publication recovery keeps exact card versions and original keys across partial provider responses. */
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { JubianClient, JubianLedger } from '@deepseek-ai/dsh-jubian'
import { productionCard, publishProductionCard, type ProductionCardInput } from '../src/production.ts'
import type { storyboardMethod } from '../src/methods.ts'

const commands = vi.hoisted(() => ({ run: vi.fn<typeof storyboardMethod>() }))
vi.mock('../src/methods.ts', () => ({ storyboardMethod: commands.run }))
const roots: string[] = []
afterEach(async () => {
  vi.restoreAllMocks()
  commands.run.mockReset()
  await Promise.all(roots.splice(0).map(root => rm(root, { recursive: true, force: true })))
})

async function fixture() {
  const root = await mkdtemp(join(tmpdir(), 'muse-production-publish-')); roots.push(root)
  const model = { prompt: '正文', modelId: 'model', platformId: 'channel', standardId: 1,
    modelGenerationTypeId: 2, videoStandardId: 3, genType: 3, ratio: '16:9', resolution: '480p', duration: 5, genNum: 1 }
  const input: ProductionCardInput = { project_dir: root, script_id: 4908, episode_id: 102505,
    script_name: '恢复测试', episode: 1, name: 'EP01-P1', index: 1, prompt: model.prompt, model,
    storyboard_id: 11, expected_snapshot_sha256: null, images: [], voices: [], key: 'original', page_size: 100, page_limit: 5 }
  const state = { card: { id: 11, scriptId: 4908, episodeId: 102505, isGenerate: 0, storyboardName: input.name,
    modelConfig: JSON.stringify(model), storyboardMaterialList: [] as Record<string, unknown>[] },
  listed: [] as Record<string, unknown>[] }
  const client = new JubianClient({ baseUrl: 'https://publish.invalid', credential: async () => 'offline', fetch: async (request) => {
    const path = new URL(request instanceof Request ? request.url : request.toString()).pathname
    const data = path.endsWith('/list') ? { total: state.listed.length, rows: state.listed } : state.card
    return new Response(JSON.stringify({ code: 200, data }))
  } })
  const ledger = new JubianLedger({ root: join(root, 'ledger') })
  commands.run.mockImplementation(async (_client, _ledger, args) => {
    if (args.method === 'create') return { data: { id: 11 } }
    if (args.method === 'edit_preview' || args.method === 'audio_preview') {
      const prompt = args.method === 'audio_preview' ? args.prompt : args.changes?.prompt
      state.card.modelConfig = JSON.stringify({ ...model, prompt, materialList: state.card.storyboardMaterialList })
      return { preview_path: 'frozen-preview', fingerprint: 'frozen-fingerprint' }
    }
    return { status: 'applied', verified_readback: true }
  })
  input.expected_snapshot_sha256 = (await productionCard(client, 11)).sha256
  const publish = () => publishProductionCard(client, ledger, input, new AbortController().signal)
  return { input, state, client, ledger, publish }
}

it('does not create after a same-name card appears or when the original create receipt remains ambiguous', async () => {
  const f = await fixture(); f.input.storyboard_id = null
  f.state.listed = [{ id: 11, scriptId: 4908, episodeId: 102505, storyboardName: f.input.name }]
  expect(await f.publish()).toMatchObject({ status: 'current_card_changed' })
  expect(commands.run).not.toHaveBeenCalled()
  f.state.listed = []
  commands.run.mockResolvedValue({ data: null })
  expect(await f.publish()).toMatchObject({ status: 'reconcile_required', original_key: 'original-create' })
})

it.each([true, false])('reconciles an original create receipt only when the current prompt agrees: %s', async (agrees) => {
  const f = await fixture(); f.input.storyboard_id = null
  await f.ledger.begin({ idempotencyKey: 'original-create', method: 'storyboard_create', scriptId: 4908,
    requestSha256: 'a'.repeat(64) })
  f.state.listed = [{ id: 11, scriptId: 4908, episodeId: 102505, storyboardName: f.input.name }]
  commands.run.mockImplementation(async (_client, _ledger, args) => args.method === 'create'
    ? { data: [] } : { status: 'applied', verified_readback: true })
  if (!agrees) f.state.card.modelConfig = JSON.stringify({ ...f.input.model, prompt: '用户新稿' })
  expect(await f.publish()).toMatchObject({ status: agrees ? 'saved' : 'reconcile_required' })
  expect(commands.run.mock.calls.filter(call => call[2].method === 'create')).toHaveLength(1)
})

it('accepts a numeric creation ID and refuses mismatched project or prompt readback', async () => {
  const f = await fixture(); f.input.storyboard_id = null
  commands.run.mockResolvedValue({ data: 11, status: 'applied' })
  f.state.card.scriptId = 999
  expect(await f.publish()).toMatchObject({ status: 'readback_mismatch' })
  expect(commands.run).toHaveBeenCalledTimes(1)
})

it('returns the update instruction before publishing images with a frozen prompt-only model', async () => {
  const f = await fixture()
  Object.assign(f.input.model, { modelId: 'doubao-seedance-2.5', platformId: 'FZ_HUAN_CHANG', genType: 4 })
  f.input.images = [{ asset_id: 81285, material_key: 'lead' }]
  expect(await f.publish()).toMatchObject({ status: 'reference_video_mode_needs_update', paid_requests: 0 })
  expect(commands.run).not.toHaveBeenCalled()
  expect(await f.ledger.records()).toEqual([])
})

it('retains the current card on stale expected snapshots', async () => {
  const f = await fixture(); f.state.card.storyboardName = '用户编辑'
  expect(await f.publish()).toMatchObject({ status: 'current_card_changed' })
  expect(commands.run).not.toHaveBeenCalled()
})

it.each(['edit_apply', 'select_assets', 'audio_apply'] as const)('returns an incomplete %s result without claiming the package saved', async (method) => {
  const f = await fixture()
  if (method === 'audio_apply') f.input.voices = [{ asset_id: 401, kind: 'voice', name: '苏晚', url: 'https://cdn.example.test/voice.wav',
    material_id: null, usable: true, duration_seconds: 2 }]
  commands.run.mockImplementation(async (_client, _ledger, args) => {
    if (args.method === method) return { status: 'readback_mismatch', verified_readback: false }
    if (args.method.endsWith('_preview')) return { preview_path: 'plan', fingerprint: 'hash' }
    return { status: 'applied' }
  })
  expect(await f.publish()).toMatchObject({ status: 'readback_mismatch' })
})

it('requires verified audio readback even when the audio operation reports applied', async () => {
  const f = await fixture()
  f.input.voices = [{ asset_id: 401, kind: 'voice', name: '苏晚', url: 'https://cdn.example.test/v.wav',
    material_id: null, usable: true, duration_seconds: 2 }]
  commands.run.mockResolvedValue({ status: 'applied', verified_readback: false })
  const result = await f.publish()
  expect(result.status).toBe('applied')
  expect(result.verified_readback).toBe(false)
})

it('returns unresolved voice IDs and refuses final selector or image identity mismatches', async () => {
  const f = await fixture()
  f.input.voices = [{ asset_id: 401, kind: 'voice', name: '未核样本', url: null, material_id: null, usable: false }]
  expect(await f.publish()).toMatchObject({ status: 'saved', unbound_voice_ids: [401] })
  f.input.images = [{ asset_id: 101, material_key: 'lead' }]
  expect(await f.publish()).toMatchObject({ status: 'readback_mismatch' })
  f.input.images = []
  f.input.model = { ...f.input.model, resolution: '720p' }
  expect(await f.publish()).toMatchObject({ status: 'readback_mismatch' })
})

const savedAudio = [{ materialType: 'audio', materialKey: 'voice_401', materialUrl: 'https://cdn.example.test/voice.wav',
  fileName: '苏晚', sortOrder: 1, audioDuration: 2 }, { materialType: 'audio', materialKey: 'old_voice',
  materialUrl: 'https://cdn.example.test/v.wav', materialName: '旧声音', sortOrder: 2, audioDuration: 3 }]
const matchingVoice = { asset_id: 401, kind: 'voice' as const, name: '苏晚', url: 'https://cdn.example.test/voice.wav',
  material_id: null, usable: true, duration_seconds: 2 }

it('preserves an explicitly absent optional audio name across an exact publication readback', async () => {
  const f = await fixture()
  f.state.card.storyboardMaterialList = [{ ...savedAudio[0], materialName: null }]
  f.input.expected_snapshot_sha256 = (await productionCard(f.client, 11)).sha256
  expect(await f.publish()).toMatchObject({ status: 'saved' })
  expect(f.state.card.storyboardMaterialList[0]?.materialName).toBeNull()
})

it('returns a pending package without a saved receipt or paid work when the native selection lacks costume evidence', async () => {
  const f = await fixture()
  const original = commands.run.getMockImplementation()!
  const costume_review = { status: 'needs_review', candidates: [{ role: '甲', asset_ids: [1, 2] }] }
  commands.run.mockImplementation(async (...params) => {
    return params[2].method === 'select_assets' ? { status: 'costume_review_required', paid_requests: 0, costume_review } : original(...params)
  })
  expect(await f.publish()).toMatchObject({ status: 'costume_review_required', paid_requests: 0, costume_review })
})

it.each([
  { name: 'omitted', voices: [], unbound: [] },
  { name: 'unresolved', voices: [{ ...matchingVoice, asset_id: 402, usable: false }], unbound: [402] },
  { name: 'partial with another candidate', voices: [matchingVoice, { ...matchingVoice, asset_id: 402 }], unbound: [402] },
])('keeps every existing audio row and marker when a plan voice is $name', async ({ voices, unbound }) => {
  const f = await fixture()
  f.state.card.storyboardMaterialList = structuredClone(savedAudio)
  f.input.voices = voices
  f.input.expected_snapshot_sha256 = (await productionCard(f.client, 11)).sha256
  expect(await f.publish()).toMatchObject({ status: 'saved', unbound_voice_ids: unbound })
  const edit = commands.run.mock.calls.find(call => call[2].method === 'edit_preview')?.[2]
  expect(edit?.changes).toMatchObject({ prompt: '正文\n声音参考：@[苏晚](voice_401)、@[旧声音](old_voice)' })
  expect(commands.run.mock.calls.map(call => call[2].method)).toEqual(['edit_preview', 'edit_apply', 'select_assets'])
  expect(f.state.card.storyboardMaterialList).toEqual(savedAudio)
})

it.each(['edit', 'model selection'] as const)('rejects lost audio in the %s readback', async (step) => {
  const f = await fixture()
  f.state.card.storyboardMaterialList = structuredClone(savedAudio)
  f.input.expected_snapshot_sha256 = (await productionCard(f.client, 11)).sha256
  const original = commands.run.getMockImplementation()!
  commands.run.mockImplementation(async (client, ledger, args) => {
    const result = await original(client, ledger, args)
    if (step === 'edit' && args.method === 'edit_apply') f.state.card.storyboardMaterialList = []
    if (step === 'model selection' && args.method === 'select_assets') {
      f.state.card.modelConfig = JSON.stringify({ ...JSON.parse(f.state.card.modelConfig), materialList: [] })
    }
    return result
  })
  expect(await f.publish()).toMatchObject({ status: 'readback_mismatch' })
  expect(commands.run.mock.calls.map(call => call[2].method)).toEqual(step === 'edit'
    ? ['edit_preview', 'edit_apply'] : ['edit_preview', 'edit_apply', 'select_assets'])
})

it('hashes a readable legacy card with an absent episode field without inventing its identity', async () => {
  const f = await fixture()
  const response = await f.client.request({ method: 'GET', path: '/aigc/storyboard/11' })
  const read = vi.spyOn(f.client, 'request').mockResolvedValue({ ...response, data: { ...f.state.card, episodeId: undefined } })
  // Transport JSON omits absent fields; the parser still reports the same actual card.
  await expect(productionCard(f.client, 11)).resolves.toMatchObject({ card: { storyboard_id: 11 } })
  read.mockRestore()
})

it('MED-578 keeps ordinary card readback compatible and cancels an opted-in review before transport', async () => {
  const { client, ledger, input, state } = await fixture()
  const requests = vi.spyOn(client, 'request')
  const ordinary = await productionCard(client, state.card.id)
  expect(Object.keys(ordinary).sort()).toEqual(['card', 'sha256'])
  expect(requests.mock.calls.map(([request]) => [request.method, request.path])).toEqual([['GET', '/aigc/storyboard/11']])

  const controller = new AbortController()
  controller.abort(new Error('cancelled before review'))
  await expect(productionCard(client, state.card.id, {
    ledger, signal: controller.signal, project_dir: input.project_dir, script_id: input.script_id, episode_id: input.episode_id,
    snapshot_sha256: ordinary.sha256, source_sha256: 'a'.repeat(64), shot: 1, character_id: 'su-wan',
    voice_period_id: 'adult', replacement: undefined,
  })).rejects.toBe(controller.signal.reason)
  expect(requests).toHaveBeenCalledTimes(1)
  expect(commands.run).not.toHaveBeenCalled()
  expect(await ledger.records()).toEqual([])
})

it.each([
  { fault: 'non-ready status', reply: { status: 'needs_review', preview_path: 'preview.json', fingerprint: 'frozen-key' } },
  { fault: 'missing preview path', reply: { status: 'ready', fingerprint: 'frozen-key' } },
  { fault: 'missing fingerprint', reply: { status: 'ready', preview_path: 'preview.json' } },
])('MED-565c rejects an injected audio-preview contract fault: $fault', async ({ reply }) => {
  const { input, client, ledger, state } = await fixture()
  const voice = { materialType: 'audio', materialAssetId: 401, materialKey: 'voice_401',
    materialUrl: 'https://cdn.example.test/voice.wav', fileName: '苏晚', sortOrder: 1, audioDuration: 2 }
  const wanted = { asset_id: 402, url: 'https://cdn.example.test/current-voice.wav', duration_seconds: 2 }
  await writeFile(join(input.project_dir, 'project_config.json'), JSON.stringify({
    jubian_script_id: input.script_id, project_bible: { characters: [{
      name: '苏晚', character_id: 'su-wan', voice_profiles: [
        { voice_period_id: 'child', reference_audio_asset_id: 401, reference_audio: voice.materialUrl },
        { voice_period_id: 'adult', reference_audio_asset_id: wanted.asset_id, reference_audio: wanted.url },
      ],
    }] },
  }))
  const prompt = '【镜头1】\n发声类型：dialogue\n台词：苏晚：“宴席今晚开始。”\n声音参考：@[苏晚](voice_401)'
  state.card.storyboardMaterialList = [voice]
  state.card.modelConfig = JSON.stringify({ ...input.model, prompt, materialList: [voice] })
  const original = await productionCard(client, state.card.id)
  const requests = vi.spyOn(client, 'request')
  commands.run.mockResolvedValueOnce(reply)

  const { voicePeriodReview: result } = await productionCard(client, original.card.storyboard_id, {
    ledger, signal: new AbortController().signal, project_dir: input.project_dir, script_id: input.script_id, episode_id: input.episode_id,
    snapshot_sha256: original.sha256, source_sha256: 'a'.repeat(64),
    shot: 1, character_id: 'su-wan', voice_period_id: 'adult', replacement: wanted,
  })

  expect(result).toMatchObject({ status: 'voice_period_rebind_required', voice_period_review: {
    bound_period_id: 'child', expected_period_id: 'adult', recovery: { status: 'refresh_required' },
  } })
  expect(result).not.toHaveProperty('voice_period_review.recovery.arguments')
  expect(commands.run.mock.calls.map(call => call[2].method)).toEqual(['audio_preview'])
  expect(requests.mock.calls.every(([request]) => request.method === 'GET')).toBe(true)
  expect(requests.mock.calls.filter(([request]) => request.path === '/aigc/storyboard/11')).toHaveLength(2)
  expect(await productionCard(client, state.card.id)).toEqual(original)
  expect(await ledger.records()).toEqual([])
})
