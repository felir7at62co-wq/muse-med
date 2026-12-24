import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import AgentRegistry from '@deepseek-ai/dsh-agent'
import AgentLoop from '@deepseek-ai/dsh-agent-loop'
import { JubianClient, JubianLedger } from '@deepseek-ai/dsh-jubian'
import { storyboardMaterials, validateNativeVideoPreview } from '@deepseek-ai/dsh-jubian-api'
import Llm, { createUserMessage, ToolCallId } from '@deepseek-ai/dsh-llm'
import SessionStore, { SessionId } from '@deepseek-ai/dsh-session'
import SessionProjections from '@deepseek-ai/dsh-session-projection'
import SystemPrompt from '@deepseek-ai/dsh-system-prompt'
import * as NativeExecutor from '@deepseek-ai/dsh-tool-executor-native'
import { executeToolFixture } from '@deepseek-ai/dsh-tool-testkit'
import Tools from '@deepseek-ai/dsh-tools'
import { expect, it, onTestFinished, vi } from 'vitest'
import { z } from 'zod'
import { MockAdapter, textResponse } from '../../../core/agent-loop/tests/mock-adapter.ts'
import { MemoryCredentials } from '../../../credentials/credentials/tests/memory.ts'
import { configurationFixture } from '../../../settings/settings/tests/configuration-fixture.ts'
import * as Jubian from '../src/index.ts'
import { productionCard, publishProductionCard, type ProductionLibraryEntry } from '../src/production.ts'
import { bodyHash } from '../src/write.ts'

const scriptId = 501
const cardId = 204
const baseUrl = 'https://voice-wire.invalid'
const images = [{ id: 73, name: '林青' }, { id: 74, name: '杜明' }].map(({ id, name }) => ({
  scriptId, id, name, assetName: name, assetType: 1, assetId: id, isUsed: 1,
  hsAssetId: 'portrait-' + String(id), assetUrl: baseUrl + '/portrait-' + String(id) + '.jpg', hsAssetStatus: 'Active',
}))
const faces = images.map((asset, index) => ({ materialType: 'image', materialKey: asset.hsAssetId,
  materialAssetId: asset.id, assetId: asset.hsAssetId, fileName: asset.name, sortOrder: index + 1, materialUrl: asset.assetUrl }))
function reference(id: number, fileName: string) {
  return { materialType: 'audio', materialKey: 'dialogue-ref', materialAssetId: id, audioDuration: 2,
    fileName, sortOrder: 1, materialUrl: baseUrl + '/' + String(id) + '.wav' }
}
const adult = reference(81, '林青本期样本')
const child = reference(82, '林青童年样本')
const other = reference(83, '杜明本期样本')
const profile = (voice: ReturnType<typeof reference>, voice_period_id: string) => ({
  voice_period_id, reference_audio_asset_id: voice.materialAssetId, reference_audio: voice.materialUrl,
})
const characters = [
  { name: '林青', character_id: 'lin', asset_id: 73, voice_profiles: [profile(adult, 'adult'), profile(child, 'child')] },
  { name: '杜明', character_id: 'du', asset_id: 74, voice_profiles: [profile(other, 'adult')] },
]
const settings = { platformId: 'FZ_HUAN_CHANG', modelId: 'happywan', standardId: 135, modelGenerationTypeId: 182,
  genType: 3, videoStandardId: 630, duration: 12, ratio: '9:16', resolution: '480p', genNum: 1 }
const action = '@[林青](portrait-73) @[杜明](portrait-74)\n【镜头24】\n人物：林青、杜明\n动作：杜明把文件递给窗边的林青。'
const silent = action + '\n发声类型：action\n台词：无'
const mark = (voice: ReturnType<typeof reference>) => '@[' + voice.fileName + '](dialogue-ref)'
const speaking = (voice: ReturnType<typeof reference>) => action + '\n发声类型：现场对白\n台词：林青（成年）' + mark(voice) + '：「请签收。」'
const payloadSchema = z.object({ id: z.literal(cardId), scriptId: z.literal(scriptId), isGenerate: z.union([z.literal(0), z.literal(1)]),
  modelConfig: z.string(), storyboardMaterialList: z.array(z.looseObject({
    materialType: z.string(), materialKey: z.string(), materialAssetId: z.number(),
  })) })
const reviewSchema = z.object({ status: z.string(), speakers: z.array(z.object({ name: z.string(), status: z.string(),
  slot: z.string(), unverified_material_keys: z.array(z.string()).optional() })).optional() })

interface FixtureOptions {
  unknown?: boolean
  conflictingRead?: boolean
  historyUnavailable?: boolean
  ignoreAudioWrite?: boolean
  referenceAlongside?: ReturnType<typeof reference>
  modelAudio?: 'omitted' | ReturnType<typeof reference>
}

async function fixture(prompt: string, voice?: ReturnType<typeof reference>, options: FixtureOptions = {}) {
  const cwd = await mkdtemp(join(await realpath(tmpdir()), 'med545-wire-'))
  const ledgerRoot = join(cwd, 'ledger')
  const ledger = new JubianLedger({ root: ledgerRoot })
  const calls: z.infer<typeof payloadSchema>[] = []
  vi.stubEnv('DSH_HOME', cwd)
  onTestFinished(async () => {
    vi.unstubAllEnvs()
    await rm(cwd, { recursive: true, force: true })
  })
  await mkdir(ledgerRoot)
  await writeFile(join(cwd, 'project_config.json'), JSON.stringify({ jubian_script_id: scriptId, project_bible: { characters } }))
  await writeFile(join(ledgerRoot, 'authorization.json'), JSON.stringify({ version: 1, projects: {
    [scriptId]: { limit: '2', unit: 'CNY', estimates: { storyboard_native_submit: '1' } },
  } }))
  const materials = voice ? [...faces, voice, ...(options.referenceAlongside ? [options.referenceAlongside] : [])] : faces
  const modelList = options.modelAudio === 'omitted' ? undefined : options.modelAudio ? [...faces, options.modelAudio] : materials
  const initial = { id: cardId, scriptId, episodeId: 102, episodeCount: 2, sortOrder: 3, storyboardName: 'EP02-P4', isGenerate: 0,
    storyboardMaterialList: materials, modelConfig: JSON.stringify({ ...settings, prompt, materialList: modelList }) }
  let current: Record<string, unknown> = initial
  let cardReads = 0
  const inventory = [201, 202, 203].map((id, sortOrder) => ({
    ...initial, id, sortOrder, storyboardName: 'EP02-P' + String(sortOrder + 1),
    storyboardMaterialList: [...faces, adult], modelConfig: JSON.stringify({ ...settings, prompt: speaking(adult),
      materialList: [...faces, adult] }),
  }))
  const transport = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
    const url = new URL(input instanceof Request ? input.url : String(input))
    if (url.origin !== baseUrl) throw new Error('Network denied')
    let data: unknown
    if (init?.method === 'PUT' && url.pathname === '/aigc/storyboard') {
      if (typeof init.body !== 'string') throw new Error('Expected storyboard JSON')
      const wire = z.looseObject(payloadSchema.shape).parse(JSON.parse(init.body))
      calls.push(wire)
      if (wire.isGenerate === 0 && !options.ignoreAudioWrite) current = { ...current, ...wire }
      if (wire.isGenerate === 1 && options.unknown) return Response.json({ code: 502 }, { status: 502 })
      data = 1
    } else if (url.pathname === '/aigc/storyboard/list') data = { rows: [...inventory, current], total: 4, hasMore: false }
    else if (url.pathname === '/aigc/storyboard/204') {
      if (++cardReads === 4 && options.conflictingRead) current = { ...current, storyboardName: 'EP02-P4 并发改稿' }
      data = current
    }
    else if (url.pathname.startsWith('/aigc/storyboard/2') && /^\/aigc\/storyboard\/20[1-3]$/u.test(url.pathname)) {
      data = inventory.find(item => url.pathname.endsWith('/' + String(item.id)))
    } else if (url.pathname.startsWith('/aigc/storyboard/byStoryboard/') || url.pathname === '/admin/aigc/video/task/list') {
      if (options.historyUnavailable) return Response.json({ code: 502 }, { status: 502 })
      data = { rows: [], total: 0 }
    } else if (url.pathname === '/aigc/episode/list') data = { rows: [{ id: 102, scriptId, episodeCount: 2 }], total: 1 }
    else if (url.pathname.startsWith('/aigc/asset/')) data = images.find(item => url.pathname.endsWith('/' + String(item.id)))
    else if (url.pathname === '/aigc/material/list') data = { rows: images, total: images.length }
    else if (url.pathname === '/model/charge/getSelectList') data = [{ ...settings, id: settings.standardId,
      genTypes: [{ id: settings.modelGenerationTypeId, type: 3 }],
      videoStandards: [{ id: settings.videoStandardId, ratio: settings.ratio, resolution: settings.resolution }] }]
    else throw new Error('Unexpected fixture route ' + url.pathname)
    return Response.json({ code: 200, data })
  })
  onTestFinished(() => { transport.mockRestore() })
  const { ctx } = await configurationFixture({ hmr: false, rows: [
    { id: 'prompt', name: 'cordis:prompt' }, { id: 'tools', name: 'cordis:tools' }, { id: 'executor', name: 'cordis:executor' },
    { id: 'credentials', name: 'cordis:credentials', config: { JUBIANAI_ADMIN_TOKEN: 'offline' } },
    { id: 'jubian', name: 'cordis:jubian', config: { baseUrl, ledgerRoot, workspaceSecrets: false, requireVideoIntent: true,
      generationWatch: false, videoBatchConcurrency: 1 } },
  ], builtins: { prompt: SystemPrompt, tools: Tools, executor: NativeExecutor, credentials: MemoryCredentials, jubian: Jubian } })
  onTestFinished(async () => { await ctx.fiber.dispose() })
  await ctx.plugin(Llm)
  await ctx.plugin(SessionStore)
  await ctx.plugin(SessionProjections)
  await ctx.plugin(AgentRegistry)
  await ctx.plugin(AgentLoop, { agents: [] })
  ctx.llm.registerAdapter(['mock'], new MockAdapter([textResponse('OK')]))
  const ask = vi.fn(async () => ({ answers: [{ selected: ['仅保留预览'] }] }))
  ctx.provide('userQuestions', { ask })
  const agent = await ctx.agentLoop.create(SessionId('med545-wire'), { provider: 'mock', model: 'mock' }, { cwd })
  agent.followup(createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text: '生成第2集第4包的视频。' }] }))
  await agent.whenIdle()
  let sequence = 0
  const invoke = (parameters: Record<string, unknown>) => executeToolFixture(ctx, { callId: ToolCallId(`voice-wire-${++sequence}`),
    name: 'jubian_storyboard', arguments: parameters, agent, signal: new AbortController().signal })
  const base = { storyboard_id: cardId, project_dir: cwd, script_id: scriptId }
  const prepare = async () => {
    const result = await invoke({ ...base, method: 'prepare_video' })
    expect(result).toMatchObject({ isError: false })
    return z.object({ next: z.string(), voice_continuity_review: reviewSchema, payload: payloadSchema, submission_ref: z.object({
      preview_path: z.string(), idempotency_key: z.string(),
    }) }).parse(result.value)
  }
  const check = async (receipt: Awaited<ReturnType<typeof prepare>>) => {
    const video_previews = [{ ...receipt.submission_ref, estimated_cost_cny: '1', estimate_basis: 'fixture' }]
    const proposal = { operation: 'generate', script_id: scriptId, include: [cardId], exclude: [] }
    const checked = await invoke({ method: 'check_video_scope', video_previews, actions: proposal })
    const parsed = z.object({ actions: z.looseObject({ checked_ref: z.string().min(1) }) }).parse(checked.value)
    return () => invoke({ method: 'submit_video_batch', video_previews, actions: parsed.actions })
  }
  const updateToSilent = async (prompt = silent, voices: ProductionLibraryEntry[] = []) => {
    const client = new JubianClient({ baseUrl, credential: async () => 'offline', fetch: globalThis.fetch })
    const card = await productionCard(client, cardId)
    return publishProductionCard(client, ledger, { project_dir: cwd, script_id: scriptId, episode_id: 102, episode: 2,
      script_name: '合成声线核验', name: 'EP02-P4', index: 4, prompt, model: settings,
      storyboard_id: cardId, expected_snapshot_sha256: card.sha256,
      images: faces.map(face => ({ asset_id: face.materialAssetId, material_key: face.materialKey })),
      voices, key: 'existing-card-silent', page_size: 100, page_limit: 2,
    }, new AbortController().signal)
  }
  const readCard = () => productionCard(new JubianClient({ baseUrl, credential: async () => 'offline', fetch: globalThis.fetch }), cardId)
  return { prepare, check, updateToSilent, readCard, ledger, calls, ask }
}

function materials(body: z.infer<typeof payloadSchema>) {
  const config = z.object({ prompt: z.string(), materialList: payloadSchema.shape.storyboardMaterialList })
    .parse(JSON.parse(body.modelConfig))
  expect(config.materialList).toEqual(body.storyboardMaterialList)
  expect(config.materialList.filter(item => item.materialType === 'image').map(item => item.materialAssetId)).toEqual([73, 74])
  return config.materialList.filter(item => item.materialType === 'audio').map(item => item.materialAssetId)
}

it.each([
  { label: 'silent', prompt: silent, expectedAudio: [], expectedSpeakers: [] },
  { label: 'adult-only', prompt: speaking(adult), voice: adult, expectedAudio: [81], expectedSpeakers: [{ name: '林青', status: 'bound', slot: 'asset:73/adult' }] },
  { label: 'silent colleague reference', prompt: speaking(other), voice: other, expectedAudio: [83],
    expectedSpeakers: [{ name: '林青', status: 'identify_period', unverified_material_keys: ['dialogue-ref'] }], blocked: true },
])('observes the actual request body: $label', async ({ prompt, voice, expectedAudio, expectedSpeakers, blocked }) => {
  const test = await fixture(prompt, voice)
  const receipt = await test.prepare()
  expect(receipt.voice_continuity_review.speakers ?? []).toMatchObject(expectedSpeakers)
  expect(receipt.voice_continuity_review.speakers ?? []).toHaveLength(expectedSpeakers.length)
  expect(materials(receipt.payload)).toEqual(expectedAudio)
  const send = await test.check(receipt)
  expect(test.calls).toEqual([])
  expect(await test.ledger.records()).toEqual([])
  const dispatch = await send()
  expect(dispatch).toMatchObject({ isError: false, value: { results: [{
    idempotency_key: receipt.submission_ref.idempotency_key, put_sent: !blocked,
    status: blocked ? 'waiting_for_voice_reference' : 'reconcile_required',
  }] } })
  if (blocked) {
    expect(test.calls).toEqual([])
    expect(await test.ledger.records()).toEqual([])
    expect(receipt.next).toContain('audio_preview/audio_apply')
    expect(dispatch.value).toMatchObject({ results: [{ waiting_speakers: [{ speaker: '林青', reason: 'identify_period',
      unverified_material_keys: ['dialogue-ref'] }] }] })
  } else {
    expect(test.calls).toHaveLength(1)
    for (const body of test.calls) {
      expect(body.isGenerate).toBe(1)
      expect(materials(body)).toEqual(expectedAudio)
    }
    expect(await test.ledger.find(receipt.submission_ref.idempotency_key)).toMatchObject({ outcome: 'accepted',
      script_id: scriptId, video_storyboard_id: cardId, voice_sample_slots: [] })
  }
  expect(test.ask).not.toHaveBeenCalled()
})

it('removes an exclusive old dialogue reference in the original-card action update', async () => {
  const test = await fixture(speaking(adult), adult)
  const stale = await test.prepare()
  const sendStale = await test.check(stale)
  expect(await test.updateToSilent()).toMatchObject({ status: 'saved', paid_requests: 0, unbound_voice_ids: [] })
  const receipt = await test.prepare()
  expect(receipt.submission_ref.idempotency_key).not.toBe(stale.submission_ref.idempotency_key)
  expect(receipt.voice_continuity_review).toEqual(expect.objectContaining({ status: 'no_dialogue_detected' }))
  expect(receipt.voice_continuity_review).not.toHaveProperty('speakers')
  expect(materials(receipt.payload)).toEqual([])
  expect(z.object({ prompt: z.string() }).parse(JSON.parse(receipt.payload.modelConfig)).prompt).toBe(silent)
  expect(test.calls.map(body => ({ isGenerate: body.isGenerate, audio: materials(body) }))).toEqual([{ isGenerate: 0, audio: [] }])
  expect(await sendStale()).not.toMatchObject({ isError: false, value: { results: [{ put_sent: true }] } })
  expect(await test.ledger.find(stale.submission_ref.idempotency_key)).toBeUndefined()
  const send = await test.check(receipt)
  expect(await send()).toMatchObject({ isError: false, value: { results: [{ put_sent: true }] } })
  expect(await send()).toMatchObject({ isError: false, value: { results: [{ put_sent: false, replayed: true }] } })
  const wire = test.calls.map(body => ({ isGenerate: body.isGenerate, audio: materials(body) }))
  expect(wire).toEqual([{ isGenerate: 0, audio: [] }, { isGenerate: 1, audio: [] }])
  const records = await test.ledger.records()
  expect(records.filter(record => record.method === 'storyboard_native_submit')).toMatchObject([{
    outcome: 'accepted', video_storyboard_id: cardId, idempotency_key: receipt.submission_ref.idempotency_key, quoted_amount: '1.00',
  }])
  expect(records.filter(record => record.method !== 'storyboard_native_submit').every(record => record.quoted_amount === null)).toBe(true)
  expect(test.ask).not.toHaveBeenCalled()
})

const ambience = { ...reference(90, '办公室环境底声'), materialKey: 'room-tone', sortOrder: 2 }
const mixed = speaking(adult) + '\n音效：@[办公室环境底声](room-tone)'
const unverified = { ...adult, materialAssetId: 181 }

it.each([
  { source: speaking(adult).replace('（成年）', '（电话中）'), replacement: silent, audio: [81] },
  { source: mixed, replacement: silent, alongside: ambience, audio: [81, 90] },
  { source: speaking(adult), replacement: silent + '\n配乐：继续使用办公室环境底声。', audio: [81] },
  { source: speaking(adult), replacement: action + '\n发声类型：vo\n台词：林青（画外）：「请签收。」', audio: [81] },
  { source: speaking(unverified), replacement: silent, base: unverified, audio: [181] },
])('preserves audio when the old or new shot is not exclusively replaceable: $audio', async ({ source, replacement, alongside, audio, base }) => {
  const test = await fixture(source, base ?? adult, alongside ? { referenceAlongside: alongside } : {})
  expect(await test.updateToSilent(replacement)).toMatchObject({ status: 'saved', paid_requests: 0 })
  const receipt = await test.prepare()
  expect(materials(receipt.payload)).toEqual(audio)
  expect(test.calls).toHaveLength(1)
  expect(test.calls[0]?.isGenerate).toBe(0)
  expect((await test.ledger.records()).filter(record => record.method === 'storyboard_native_submit')).toEqual([])
})

it.each(['accepted', 'unknown'])('keeps the %s original order in read-only recovery rather than refreshing the card', async (outcome) => {
  const test = await fixture(speaking(adult), adult, { unknown: outcome === 'unknown' })
  const original = await test.prepare()
  const send = await test.check(original)
  expect(await send()).toMatchObject({ isError: false, value: { results: [{ put_sent: true, outcome }] } })
  expect(await test.updateToSilent()).toMatchObject({ status: 'voice_update_reconcile_required', paid_requests: 0 })
  expect(await send()).toMatchObject({ isError: false, value: { results: [{ put_sent: false, replayed: true, outcome }] } })
  expect(test.calls.map(body => ({ isGenerate: body.isGenerate, audio: materials(body) }))).toEqual([{ isGenerate: 1, audio: [81] }])
  expect(await test.ledger.find(original.submission_ref.idempotency_key)).toMatchObject({ outcome, quoted_amount: '1.00' })
  expect(await test.ledger.records()).toHaveLength(1)
})

it('keeps a concurrent card edit without issuing a free audio edit or a paid request', async () => {
  const test = await fixture(speaking(adult), adult, { conflictingRead: true })
  expect(await test.updateToSilent()).toMatchObject({ status: 'current_card_changed', paid_requests: 0 })
  expect(test.calls).toEqual([])
  expect(await test.ledger.records()).toEqual([])
})

it('does not clear old references when provider history cannot be verified', async () => {
  const test = await fixture(speaking(adult), adult, { historyUnavailable: true })
  expect(await test.updateToSilent()).toMatchObject({ status: 'voice_update_reconcile_required', paid_requests: 0 })
  expect(test.calls).toEqual([])
  expect(await test.ledger.records()).toEqual([])
})

it('does not report success if the provider did not apply the free removal', async () => {
  const test = await fixture(speaking(adult), adult, { ignoreAudioWrite: true })
  expect(await test.updateToSilent()).toMatchObject({ verified_readback: false, status: 'readback_mismatch' })
  expect(test.calls.map(body => ({ isGenerate: body.isGenerate, audio: materials(body) }))).toEqual([{ isGenerate: 0, audio: [] }])
  expect((await test.ledger.records()).filter(record => record.method === 'storyboard_native_submit')).toEqual([])
})

it('identifies a planned but unapplied voice on the original card without treating age text as a verified period', async () => {
  const test = await fixture(speaking(child), child)
  const candidate = { asset_id: adult.materialAssetId, name: adult.fileName, kind: 'voice' as const,
    url: adult.materialUrl, material_id: null, usable: true, duration_seconds: 2, character_id: 'lin', voice_period_id: 'adult' }
  const result = await test.updateToSilent(action + '\n发声类型：现场对白\n台词：林青（成年）：「请签收。」', [candidate])
  expect(result).toMatchObject({ status: 'saved', paid_requests: 0, unbound_voice_ids: [81] })
  expect(result.next).toContain('audio_preview/audio_apply')
  expect(result.next).toContain('时期不明')
  expect(materials((await test.prepare()).payload)).toEqual([82])
  expect((await test.ledger.records()).filter(record => record.method === 'storyboard_native_submit')).toEqual([])
})

it('MED-556 reconciles an old reservation identified by its original prepared path alone', async () => {
  const test = await fixture(speaking(adult), adult)
  const prepared = await test.prepare()
  const path = await realpath(prepared.submission_ref.preview_path)
  const frozen = validateNativeVideoPreview(JSON.parse(await readFile(path, 'utf8')))
  const sendOriginal = await test.check(prepared)
  const key = prepared.submission_ref.idempotency_key
  expect(frozen).toMatchObject({ idempotencyKey: key, storyboardId: cardId, scriptId })
  const prior = await test.ledger.begin({ idempotencyKey: key, method: 'storyboard_native_submit', scriptId,
    videoPreviewPath: path, beforeTaskIds: [], requestSha256: bodyHash(frozen.payload), quotedAmount: '1.00', quoteUnit: 'CNY' })
  expect(prior.replayed).toBe(false)
  const [original] = await test.ledger.records()
  expect(original).toMatchObject({ script_id: scriptId, video_preview_path: path, outcome: null })
  expect(original).not.toHaveProperty('video_storyboard_id')

  const update = await test.updateToSilent()
  expect(update).toMatchObject({ status: 'voice_update_reconcile_required', storyboard_id: cardId, paid_requests: 0 })
  expect(update.next).toContain('原键')
  expect(await sendOriginal()).toMatchObject({ isError: false, value: { results: [{
    idempotency_key: key, outcome: 'unknown', put_sent: false, replayed: true,
  }] } })
  expect(test.calls).toEqual([])
  expect(await test.ledger.records()).toEqual([original])
  expect((await test.readCard()).card.model_config.prompt).toBe(speaking(adult))
  expect(test.ask).not.toHaveBeenCalled()
})

const mismatchedColumn = { ...adult, materialUrl: baseUrl + '/other-copy.wav' }
it.each([
  { modelAudio: 'omitted' as const, url: undefined },
  { modelAudio: mismatchedColumn, url: mismatchedColumn.materialUrl },
])('MED-556 retains the original reference when the model column cannot corroborate it: $url', async ({ modelAudio, url }) => {
  const test = await fixture(speaking(adult), adult, { modelAudio })
  const before = await test.readCard()
  const saved = storyboardMaterials(before.card.snapshot).materials.find(row => row.materialType === 'audio')
  expect(saved).toMatchObject({ materialKey: adult.materialKey, materialAssetId: adult.materialAssetId, materialUrl: adult.materialUrl })
  const priorModel = storyboardMaterials({ storyboardMaterialList: before.card.model_config.materialList ?? [] }).materials
  expect(priorModel.find(row => row.materialType === 'audio')?.materialUrl).toBe(url)

  const result = await test.updateToSilent()
  expect(result).toMatchObject({ storyboard_id: cardId, paid_requests: 0 })
  const actual = await test.readCard()
  const retained = storyboardMaterials(actual.card.snapshot).materials.filter(row => row.materialType === 'audio')
  expect(retained).toMatchObject([adult])
  for (const body of test.calls) {
    expect(body.isGenerate).toBe(0)
    expect(body.storyboardMaterialList.filter(row => row.materialType === 'audio')).toMatchObject([adult])
  }
  expect((await test.ledger.records()).filter(record => record.method === 'storyboard_native_submit')).toEqual([])
})

const unkeyedSpeech = speaking(adult).replace(mark(adult), '') + '\n声音参考：' + mark(adult)
const unregisteredSpeaker = speaking(adult).replace('台词：林青（成年）', '台词：来访者')
it.each([
  { label: 'old reference reused', original: speaking(adult) + '\n声音参考：' + mark(adult), replacement: silent },
  { label: 'new shot still references it', original: speaking(adult), replacement: silent + '\n声音参考：' + mark(adult) },
  { label: 'new shot changes an image label', original: speaking(adult), replacement: silent.replace('@[林青]', '@[窗边的林青]') },
  { label: 'direct cue lacks a per-line key', original: unkeyedSpeech, replacement: silent, originalSlot: 'asset:73/adult' },
  { label: 'cue speaker is not identified', original: unregisteredSpeaker, replacement: silent, originalSlot: null },
])('MED-556 retains audio when removal is not proven: $label', async ({ original, replacement, originalSlot }) => {
  const test = await fixture(original, adult)
  if (originalSlot !== undefined) {
    const { voice_continuity_review: review } = await test.prepare()
    if (originalSlot === null) expect(review.speakers).toBeUndefined()
    else expect(review.speakers).toMatchObject([{ status: 'bound', slot: originalSlot }])
  }
  const result = await test.updateToSilent(replacement)
  expect(result).toMatchObject({ status: 'saved', paid_requests: 0 })
  expect(result.next).toContain('实际图片／音频复检')
  expect(test.calls.length).toBeGreaterThan(0)
  for (const body of test.calls) {
    expect(body.isGenerate).toBe(0)
    expect(materials(body)).toEqual([81])
  }
  const receipt = await test.prepare()
  expect(materials(receipt.payload)).toEqual([81])
  expect((await test.ledger.records()).filter(record => record.method === 'storyboard_native_submit')).toEqual([])
  expect(test.ask).not.toHaveBeenCalled()
})
