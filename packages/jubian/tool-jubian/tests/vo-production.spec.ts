import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, onTestFinished, vi } from 'vitest'
import AgentRegistry from '@deepseek-ai/dsh-agent'
import AgentLoop from '@deepseek-ai/dsh-agent-loop'
import { JubianClient, JubianLedger } from '@deepseek-ai/dsh-jubian'
import Llm, { ToolCallId, createUserMessage } from '@deepseek-ai/dsh-llm'
import SessionStore, { SessionId } from '@deepseek-ai/dsh-session'
import * as Persistence from '@deepseek-ai/dsh-session-persistence-jsonl'
import SessionProjections from '@deepseek-ai/dsh-session-projection'
import SystemPrompt from '@deepseek-ai/dsh-system-prompt'
import Tools from '@deepseek-ai/dsh-tools'
import * as NativeExecutor from '@deepseek-ai/dsh-tool-executor-native'
import { executeToolFixture } from '@deepseek-ai/dsh-tool-testkit'
import { MockAdapter, textResponse } from '../../../core/agent-loop/tests/mock-adapter.ts'
import { MemoryCredentials } from '../../../credentials/credentials/tests/memory.ts'
import { configurationFixture } from '../../../settings/settings/tests/configuration-fixture.ts'
import * as Jubian from '../src/index.ts'
import { generatedVoice } from '../src/generated-voice.ts'
import { speakingVoices } from '../src/video-voice-continuity.ts'
import { bodyHash } from '../src/write.ts'

const scriptId = 7
const firstCard = 91
const cleanCard = 92
const origin = 'https://fixture.invalid'
const model = { platformId: 'JI_MENG', modelId: 'happywan', standardId: 17, genType: 3, modelGenerationTypeId: 53,
  videoStandardId: 78, duration: 12, ratio: '9:16', resolution: '480p', genNum: 1, backupModelList: [] }
const huanchang = { ...model, platformId: 'FZ_HUAN_CHANG', standardId: 135, modelGenerationTypeId: 182, videoStandardId: 630 }
const teacher = { name: '王老师', character_id: 'teacher', voice_profiles: [{ voice_period_id: 'adult', description: '成年老师' }] }
const phoneLine = '王老师（VO，电话那头）：「早上好，接送时间调整了。」'
const nativePhone = '台词：王老师（电话中）：请到东门接孩子。'
const twoAdults = [{ name: '方林', character_id: 'lead', asset_id: 31 }, { name: '陈雁', character_id: 'guest', asset_id: 32 }]
const assets = twoAdults.map(role => ({ ...role, url: origin + '/portrait-' + String(role.asset_id) }))
const voice = (index: number) => ({
  materialType: 'audio', materialKey: 'voice-' + String(index), materialAssetId: 701 + index,
  materialUrl: origin + '/voice-' + String(index), audioDuration: 2, sortOrder: 1 + index,
})
const registered = twoAdults.map((role, index) => ({ ...role, voice_profiles: [{ voice_period_id: 'adult',
  reference_audio_asset_id: voice(index).materialAssetId, reference_audio: voice(index).materialUrl }] }))
type Reference = {
  preview_path: string
  idempotency_key: string
  estimated_cost_cny: string
  estimate_basis: string
}
type Receipt = {
  status?: string
  put_sent: boolean
  waiting_speakers?: { speaker: string; reason: string }[]
  actions?: { checked_ref: string }
}

async function fixture(settings = model) {
  const root = await mkdtemp(join(tmpdir(), 'med116-'))
  const ledgerRoot = join(root, 'ledger')
  const sent: Record<string, unknown>[] = []
  vi.stubEnv('DSH_HOME', root)
  await mkdir(ledgerRoot)
  await writeFile(join(ledgerRoot, 'authorization.json'), JSON.stringify({ version: 1, projects: {
    [scriptId]: { limit: '10', unit: 'CNY', estimates: { storyboard_native_submit: '1' } },
  } }))
  const configure = async (characters: readonly object[]) => {
    await writeFile(join(root, 'project_config.json'), JSON.stringify({ jubian_script_id: scriptId,
      project_bible: { characters } }))
  }
  await configure([...registered, teacher])
  const rows = new Map<number, Record<string, unknown>>()
  const save = (id: number, line: string, peers = false, bindings: number[] = []) => {
    const images = assets.map((asset, index) => ({ materialType: 'image', materialKey: asset.character_id,
      materialAssetId: asset.asset_id, assetId: 'asset-' + asset.character_id, materialUrl: asset.url,
      fileName: asset.name, sortOrder: index + 1 }))
    const references = [...images, ...bindings.map(voice)]
    const adults = peers ? twoAdults.map((peer, index) => peer.name
      + (bindings.includes(index) ? '@[角色声线](' + voice(index).materialKey + ')' : '') + '：「好的。」') : []
    const prompt = [assets.map(asset => '@[' + asset.name + '](' + asset.character_id + ')').join(' '), ...adults, line].join('\n')
    rows.set(id, { id, scriptId, episodeId: 304, episodeCount: 4, sortOrder: id - firstCard,
      storyboardName: 'EP04-P' + String(id - firstCard + 1), isGenerate: 0, storyboardMaterialList: references,
      modelConfig: JSON.stringify({ ...settings, prompt, materialList: references }) })
  }
  save(firstCard, phoneLine, true)
  save(cleanCard, '王老师（现场）：「请进来。」')
  const transport = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
    const url = new URL(input instanceof Request ? input.url : String(input))
    if (url.origin !== origin) throw new Error('Unexpected transport origin')
    const path = url.pathname
    let data: unknown
    if (path === '/aigc/storyboard' && init?.method === 'PUT' && typeof init.body === 'string') {
      const payload = JSON.parse(init.body) as Record<string, unknown>
      if (payload.isGenerate !== 1) throw new Error('Unexpected non-generation write')
      sent.push(payload)
      data = 1
    } else if (path === '/aigc/storyboard/list') data = { rows: [...rows.values()], total: rows.size, hasMore: false }
    else if (path.startsWith('/aigc/storyboard/')) data = rows.get(Number(path.split('/').at(-1)))
    else if (path === '/model/charge/getSelectList') data = [{ ...settings, id: settings.standardId,
      genTypes: [{ id: settings.modelGenerationTypeId, type: settings.genType }],
      videoStandards: [{ id: settings.videoStandardId, ratio: settings.ratio, resolution: settings.resolution }] }]
    else if (path.startsWith('/aigc/asset/')) {
      const asset = assets.find(row => String(row.asset_id) === path.split('/').at(-1))
      if (!asset) throw new Error('Unknown parent')
      data = { id: asset.asset_id, scriptId, assetUrl: asset.url, name: asset.name }
    } else if (path === '/aigc/material/list') data = { total: assets.length, rows: assets.map(asset => ({
      id: asset.asset_id, assetId: asset.asset_id, scriptId, assetUrl: asset.url,
      assetName: asset.name, hsAssetId: 'asset-' + asset.character_id, hsAssetStatus: 'Active', isUsed: 1,
    })) }
    else if (path === '/admin/aigc/video/task/list') data = { rows: [], total: 0 }
    else throw new Error('Unexpected request: ' + path)
    return Response.json({ code: 200, data })
  })
  const sid = SessionId('isolated-vo-production')
  const mount = async (resume = false) => {
    const { ctx } = await configurationFixture({ hmr: false, rows: [
      { id: 'prompt', name: 'cordis:prompt' }, { id: 'tools', name: 'cordis:tools' },
      { id: 'executor', name: 'cordis:executor' }, { id: 'credentials', name: 'cordis:credentials',
        config: { JUBIANAI_ADMIN_TOKEN: 'fixture' } },
      { id: 'jubian', name: 'cordis:jubian', config: { baseUrl: origin, ledgerRoot, workspaceSecrets: false,
        requireVideoIntent: true, generationWatch: false } },
    ], builtins: { prompt: SystemPrompt, tools: Tools, executor: NativeExecutor, credentials: MemoryCredentials, jubian: Jubian } })
    await ctx.plugin(Llm)
    await ctx.plugin(SessionStore)
    await ctx.plugin(SessionProjections)
    await ctx.plugin(AgentRegistry)
    await ctx.plugin(Persistence, { root: join(root, 'sessions'), compression: 'none' })
    await ctx.plugin(AgentLoop, { agents: [] })
    ctx.llm.registerAdapter(['fixture'], new MockAdapter(Array.from({ length: 6 }, () => textResponse('OK'))))
    const agent = resume ? (await ctx.agents.resume({ resumeSessionId: sid })).agent
      : await ctx.agentLoop.create(sid, { provider: 'fixture', model: 'fixture' }, { cwd: root })
    return { ctx, agent }
  }
  let host = await mount()
  onTestFinished(async () => {
    await host.ctx.fiber.dispose()
    transport.mockRestore()
    vi.unstubAllEnvs()
    await rm(root, { recursive: true, force: true })
  })
  const restart = async () => {
    await host.ctx.sessions.flush(host.agent.session)
    await host.ctx.fiber.dispose()
    host = await mount(true)
  }
  const say = async (text: string) => {
    host.agent.followup(createUserMessage({ content: [{ type: 'text', text }], source: { kind: 'user' } }))
    await host.agent.whenIdle()
  }
  let callIndex = 0
  const invoke = (args: Record<string, unknown>) => executeToolFixture(host.ctx, { callId: ToolCallId('call-' + String(++callIndex)),
    name: 'jubian_storyboard', arguments: args, agent: host.agent, signal: new AbortController().signal })
  const prepare = async (id: number) => {
    const result = await invoke({ method: 'prepare_video', storyboard_id: id, project_dir: root })
    expect(result.isError, JSON.stringify(result)).toBe(false)
    const preview = result.value as { preview_path: string; idempotencyKey: string; voice_continuity_review: unknown }
    const ref: Reference = { preview_path: preview.preview_path, idempotency_key: preview.idempotencyKey,
      estimated_cost_cny: '0.50', estimate_basis: 'fixture' }
    return { ref, review: preview.voice_continuity_review }
  }
  const check = (refs: Reference[], include: number[]) => invoke({ method: 'check_video_scope', video_previews: refs,
    actions: { script_id: scriptId, operation: 'fill_missing', include, exclude: [] } })
  const submit = async (ref: Reference) => {
    const result = await invoke({ method: 'submit_video', ...ref })
    expect(result.isError, JSON.stringify(result)).toBe(false)
    return result.value as Receipt
  }
  return { root, ledger: new JubianLedger({ root: ledgerRoot }), sent, save, configure, prepare, check, submit, restart, say, invoke,
    session: () => host.agent.session }
}

it('submits independent phone dialogue only after binding existing voices and keeps the later clean sample available', async () => {
  const task = await fixture()
  await task.say('生成第4集的视频。')
  const missing = await task.prepare(firstCard)
  const waiting = await task.submit(missing.ref)
  expect(waiting).toMatchObject({ status: 'waiting_for_voice_reference', put_sent: false })
  expect(waiting.waiting_speakers?.filter(speaker => speaker.reason === 'bind_existing')).toMatchObject([
    { speaker: '方林', slot: 'asset:31/adult' }, { speaker: '陈雁', slot: 'asset:32/adult' },
  ])
  expect(task.sent).toEqual([])

  task.save(firstCard, phoneLine, true, [0, 1])
  const phone = await task.prepare(firstCard)
  expect(phone.review).toMatchObject({ status: 'scene_voice_without_sample', speakers: [
    { status: 'bound' }, { status: 'bound' }, { status: 'missing', clear_dialogue: false, scene_voice_only: true },
  ] })
  const check = await task.check([phone.ref], [firstCard])
  expect(check.isError).toBe(false)
  const receipt = await task.submit(phone.ref)
  expect(receipt.put_sent, JSON.stringify(receipt)).toBe(true)
  expect(receipt).not.toHaveProperty('voice_sample_slots')
  expect(await task.ledger.find(phone.ref.idempotency_key)).toMatchObject({ outcome: 'accepted', voice_sample_slots: [] })
  const raw = JSON.parse(await readFile(phone.ref.preview_path, 'utf8')) as { payload: Record<string, unknown> }
  expect(task.sent[0]).toEqual(raw.payload)

  vi.stubEnv('MUSE_GENERATED_VOICE_PROJECT_ID', String(scriptId))
  const verify = vi.fn(async () => { throw new Error('The source must not be opened') })
  await expect(generatedVoice({ method: 'register_generated_voice', script_id: scriptId, task_id: 42, project_dir: task.root,
    character_id: 'teacher', voice_period_id: 'adult', generated_voice: { original_key: phone.ref.idempotency_key,
      episode_id: 304, storyboard_id: firstCard, subtask_id: 43, first_result_id: 44, start_ms: 0,
      source_path: join(task.root, 'fake-result.mp4') } },
  { ledger: task.ledger, session: task.session(), signal: new AbortController().signal, verify,
    client: new JubianClient({ baseUrl: origin, credential: async () => 'fixture' }) })).rejects.toMatchObject({ code: 'INVALID_ARGUMENT' })
  expect(verify).not.toHaveBeenCalled()

  await task.restart()
  const reconciled = await task.invoke({ method: 'reconcile_video', project_dir: task.root,
    idempotency_key: phone.ref.idempotency_key })
  expect(reconciled.isError, JSON.stringify(reconciled)).toBe(false)
  expect(reconciled.value).not.toHaveProperty('voice_sample_slots')
  expect((await task.submit(phone.ref)).put_sent).toBe(false)
  const clean = await task.prepare(cleanCard)
  expect(await task.submit(clean.ref)).toMatchObject({ put_sent: true, voice_sample_slots: ['character:teacher/adult'] })
  expect(task.sent.map(payload => payload.id)).toEqual([firstCard, cleanCard])
})

it.each([
  { note: 'overlapping voices', line: '王老师（画外音，与另一人同时说话，人声重叠）：「开始了。」' },
  { note: 'explicit sample requirement', line: phoneLine + '\n王老师需要先绑定本人指定声线。' },
  { note: 'named cloning input', line: phoneLine + '\n配音：使用真人老师的声音进行克隆。' },
  { note: 'internal monologue', line: '王老师（OS，内心）：「快到时间了。」' },
  { note: 'unregistered role', line: phoneLine, characters: [] },
  { note: 'anonymous narration on the same card', line: phoneLine + '\n旁白：「请注意。」' },
  { note: 'unconfirmed period', line: phoneLine, characters: [{ ...teacher, voice_profiles: [] }] },
  { note: 'mixed periods', line: phoneLine, characters: [{ ...teacher,
    voice_profiles: [...teacher.voice_profiles, { voice_period_id: 'senior', description: '老年' }] }] },
  { note: 'existing but unbound reference', line: phoneLine, characters: [{ ...teacher, voice_profiles: [{
    ...teacher.voice_profiles[0], reference_audio: origin + '/teacher.wav', reference_audio_asset_id: 704,
  }] }] },
  { note: 'existing selected voice identity', line: phoneLine, characters: [{ ...teacher, voice_profiles: [{
    ...teacher.voice_profiles[0], speaker_id: 'approved-speaker',
  }] }] },
])('does not waive authority or voice verification for $note', async ({ line, characters }) => {
  const task = await fixture()
  if (characters) await task.configure([...registered, ...characters])
  task.save(firstCard, line)
  await task.say('生成第4集的视频。')
  const { ref, review } = await task.prepare(firstCard)
  expect(review).not.toMatchObject({ status: 'scene_voice_without_sample' })
  expect(await task.submit(ref)).toMatchObject({ status: 'waiting_for_voice_reference', put_sent: false })
  expect(await task.ledger.find(ref.idempotency_key)).toBeUndefined()
  expect(task.sent).toEqual([])
})

it('does not substitute another speaker or a partial binding for the registered voice', async () => {
  const task = await fixture()
  task.save(firstCard, phoneLine, true, [0])
  await task.say('生成第4集的视频。')
  const partial = await task.prepare(firstCard)
  const waiting = await task.submit(partial.ref)
  expect(waiting).toMatchObject({ put_sent: false })
  expect(waiting.waiting_speakers?.find(speaker => speaker.speaker === '陈雁')).toMatchObject({ reason: 'bind_existing' })
  expect(task.sent).toEqual([])
})

it('reads a legacy phone-only archive without treating it as the first reusable sample', async () => {
  const task = await fixture()
  task.save(firstCard, phoneLine, true, [0, 1])
  await task.say('生成第4集的视频。')
  const phone = await task.prepare(firstCard)
  const raw = JSON.parse(await readFile(phone.ref.preview_path, 'utf8')) as { payload: Record<string, unknown> }
  await task.ledger.begin({ idempotencyKey: phone.ref.idempotency_key, method: 'storyboard_native_submit',
    scriptId, requestSha256: bodyHash(raw.payload), beforeTaskIds: [], videoPreviewPath: phone.ref.preview_path,
    quotedAmount: '0.50', quoteUnit: 'CNY' })
  const record = await task.ledger.find(phone.ref.idempotency_key)
  expect(record).toBeDefined()
  expect(record).not.toHaveProperty('voice_sample_slots')
  await task.restart()
  expect((await task.submit(phone.ref)).put_sent).toBe(false)
  const clean = await task.prepare(cleanCard)
  expect(await task.submit(clean.ref)).toMatchObject({ put_sent: true, voice_sample_slots: ['character:teacher/adult'] })
  expect(task.sent.map(payload => payload.id)).toEqual([cleanCard])
})

it.each([model, huanchang])('keeps an existing clean sample claim on $platformId', async (settings) => {
  const task = await fixture(settings)
  task.save(firstCard, phoneLine, true, [0, 1])
  await task.say('生成第4集的视频。')
  const phone = await task.prepare(firstCard)
  const clean = await task.prepare(cleanCard)
  expect(await task.submit(clean.ref)).toMatchObject({ put_sent: true, voice_sample_slots: ['character:teacher/adult'] })
  await task.restart()
  expect(await task.submit(phone.ref)).toMatchObject({ status: 'waiting_for_voice_reference', put_sent: false,
    waiting_speakers: [{ reason: 'retrieve_existing_sample', original_idempotency_key: clean.ref.idempotency_key }] })
  await task.say('暂停所有提交。')
  const paused = await task.invoke({ method: 'submit_video', ...phone.ref })
  expect(paused.isError || !(paused.value as Receipt).put_sent).toBe(true)
  expect(task.sent.map(payload => payload.id)).toEqual([cleanCard])
})

it('reserves only the clean card when sending the phone and clean cards in one ordered batch', async () => {
  const task = await fixture()
  task.save(firstCard, '【镜头1】\n发声类型：电话画外音\n台词：王老师：「准备接孩子了。」', true, [0, 1])
  await task.say('生成第4集的视频。')
  const phone = await task.prepare(firstCard)
  const clean = await task.prepare(cleanCard)
  expect(phone.review).toMatchObject({ status: 'scene_voice_without_sample' })
  const refs = [phone.ref, clean.ref]
  const checked = await task.check(refs, [firstCard, cleanCard])
  const actions = (checked.value as Receipt).actions
  expect(actions?.checked_ref, JSON.stringify(checked)).toBeTruthy()
  const batch = await task.invoke({ method: 'submit_video_batch', video_previews: refs, actions })
  expect(batch.isError, JSON.stringify(batch)).toBe(false)
  expect(batch.value).toMatchObject({ results: [{ put_sent: true },
    { put_sent: true, voice_sample_slots: ['character:teacher/adult'] }] })
  expect(await task.ledger.find(phone.ref.idempotency_key)).toMatchObject({ voice_sample_slots: [] })
  expect(task.sent.map(payload => Number(payload.id)).sort((left, right) => left - right)).toEqual([firstCard, cleanCard])
})

it.each([model, huanchang])('does not use the scene-only finding to submit while paused on $platformId', async (settings) => {
  const task = await fixture(settings)
  task.save(firstCard, phoneLine)
  await task.say('生成第4集第1包视频。')
  const phone = await task.prepare(firstCard)
  expect(phone.review).toMatchObject({ status: 'scene_voice_without_sample' })
  await task.say('暂停所有提交。')
  const paused = await task.invoke({ method: 'submit_video', ...phone.ref })
  expect(paused.isError || !(paused.value as Receipt).put_sent).toBe(true)
  expect(task.sent).toEqual([])
})

it('does not submit more than once across competing calls for the same scene-only card', async () => {
  const task = await fixture()
  task.save(firstCard, phoneLine)
  await task.say('生成第4集第1包视频。')
  const phone = await task.prepare(firstCard)
  const results = await Promise.all([task.invoke({ method: 'submit_video', ...phone.ref }),
    task.invoke({ method: 'submit_video', ...phone.ref })])
  expect(results.filter(result => !result.isError && (result.value as Receipt).put_sent), JSON.stringify(results)).toHaveLength(1)
  expect(task.sent.map(payload => payload.id)).toEqual([firstCard])
})

it('does not assume another model or route supports the same scene-only voice', () => {
  const preview = { payload: { storyboardMaterialList: [],
    modelConfig: JSON.stringify({ ...model, platformId: 'UNKNOWN', materialList: [], prompt: phoneLine }) } }
  expect(speakingVoices(preview, [teacher])).toEqual([{ name: teacher.name, slot: 'character:teacher/adult',
    status: 'missing', clear_dialogue: false }])
})

it.each([model, huanchang])('does not turn scene-only dialogue into an over-budget order on $platformId', async (settings) => {
  const task = await fixture(settings)
  task.save(firstCard, phoneLine)
  await task.say('生成第4集第1包视频，本项目预算最多0.20元。')
  const phone = await task.prepare(firstCard)
  expect(phone.review).toMatchObject({ status: 'scene_voice_without_sample' })
  const result = await task.invoke({ method: 'submit_video', ...phone.ref })
  expect(result.isError || !(result.value as Receipt).put_sent).toBe(true)
  expect(await task.ledger.find(phone.ref.idempotency_key)).toBeUndefined()
  expect(task.sent).toEqual([])
})

it('uses only the verified Huanchang phone scene without consuming that speaker’s clean sample', async () => {
  const task = await fixture(huanchang)
  await task.configure([...registered, { ...teacher, asset_id: 33 }])
  await task.say('生成第4集的视频。')
  task.save(firstCard, nativePhone, true, [0])
  const partial = await task.prepare(firstCard)
  const waiting = await task.submit(partial.ref)
  expect(waiting.put_sent).toBe(false)
  expect(waiting.waiting_speakers?.find(speaker => speaker.speaker === '陈雁')).toMatchObject({
    slot: 'asset:32/adult', reason: 'bind_existing',
  })
  expect(task.sent).toEqual([])

  task.save(firstCard, nativePhone, true, [0, 1])
  const phone = await task.prepare(firstCard)
  const check = await task.check([phone.ref], [firstCard])
  expect(check.isError).toBe(false)
  expect((check.value as Receipt).actions?.checked_ref).toBeTruthy()
  const receipt = await task.submit(phone.ref)
  expect(receipt.put_sent, JSON.stringify({ review: phone.review, receipt })).toBe(true)
  expect(phone.review).toMatchObject({ status: 'scene_voice_without_sample',
    speakers: [{ status: 'bound' }, { status: 'bound' },
      { slot: 'asset:33/adult', status: 'missing', clear_dialogue: false, scene_voice_only: true }] })
  expect(receipt).not.toHaveProperty('voice_sample_slots')
  expect(await task.ledger.find(phone.ref.idempotency_key)).toMatchObject({ outcome: 'accepted', voice_sample_slots: [] })
  const saved = JSON.parse(await readFile(phone.ref.preview_path, 'utf8')) as { payload: Record<string, unknown> }
  expect(JSON.parse(String(saved.payload.modelConfig))).toMatchObject(huanchang)
  expect(task.sent[0]).toEqual(saved.payload)

  vi.stubEnv('MUSE_GENERATED_VOICE_PROJECT_ID', String(scriptId))
  const verify = vi.fn(async () => { throw new Error('The source must not be opened') })
  await expect(generatedVoice({ method: 'register_generated_voice', script_id: scriptId, task_id: 42, project_dir: task.root,
    character_id: 'teacher', voice_period_id: 'adult', generated_voice: { original_key: phone.ref.idempotency_key,
      episode_id: 304, storyboard_id: firstCard, subtask_id: 43, first_result_id: 44, start_ms: 0,
      source_path: join(task.root, 'fake-result.mp4') } },
  { ledger: task.ledger, session: task.session(), signal: new AbortController().signal, verify,
    client: new JubianClient({ baseUrl: origin, credential: async () => 'fixture' }) })).rejects.toMatchObject({ code: 'INVALID_ARGUMENT' })
  expect(verify).not.toHaveBeenCalled()

  await task.restart()
  expect((await task.submit(phone.ref)).put_sent).toBe(false)
  const clean = await task.prepare(cleanCard)
  expect(await task.submit(clean.ref)).toMatchObject({ put_sent: true, voice_sample_slots: ['asset:33/adult'] })
  expect(task.sent.map(payload => payload.id)).toEqual([firstCard, cleanCard])
})

it.each([
  { note: 'HH with the same generation and video standard IDs', patch: { platformId: 'HH', standardId: 121 } },
  { note: 'a different model', patch: { modelId: 'other-model' } },
  { note: 'a different standard', patch: { standardId: 136 } },
  { note: 'a different generation type', patch: { genType: 4 } },
  { note: 'a different model generation type', patch: { modelGenerationTypeId: 183 } },
  { note: 'a different video standard', patch: { videoStandardId: 631 } },
  { note: 'a different aspect ratio', patch: { ratio: '16:9' } },
  { note: 'a different resolution', patch: { resolution: '720p' } },
])('does not waive a voice reference on $note', async ({ patch }) => {
  const task = await fixture({ ...huanchang, ...patch })
  await task.configure([...registered, { ...teacher, asset_id: 33 }])
  await task.say('生成第4集的视频。')
  task.save(firstCard, nativePhone, true, [0, 1])
  const phone = await task.prepare(firstCard)
  expect(phone.review).not.toMatchObject({ status: 'scene_voice_without_sample' })
  expect(await task.submit(phone.ref)).toMatchObject({ status: 'waiting_for_voice_reference', put_sent: false,
    waiting_speakers: [{ speaker: '王老师', reason: 'need_clear_dialogue' }] })
  expect(await task.ledger.find(phone.ref.idempotency_key)).toBeUndefined()
  expect(task.sent).toEqual([])
})

it('does not classify a multi-output Huanchang preview as scene-only', () => {
  const preview = { payload: { storyboardMaterialList: [],
    modelConfig: JSON.stringify({ ...huanchang, genNum: 2, materialList: [], prompt: nativePhone }) } }
  expect(speakingVoices(preview, [{ ...teacher, asset_id: 33 }])).toEqual([
    { name: teacher.name, slot: 'asset:33/adult', status: 'missing', clear_dialogue: false },
  ])
})

it.each([
  { note: 'the same speaker also has direct dialogue', suffix: '\n王老师（现场，对着电话）：「我马上来。」', clear: true },
  { note: 'the user requires a selected voice', suffix: '\n王老师需要先绑定本人指定声线。', clear: false },
])('keeps Huanchang voice checks when $note', async ({ suffix, clear }) => {
  const task = await fixture(huanchang)
  await task.configure([...registered, { ...teacher, asset_id: 33 }])
  await task.say('生成第4集的视频。')
  task.save(firstCard, nativePhone + suffix, true, [0, 1])
  const phone = await task.prepare(firstCard)
  expect(phone.review).not.toMatchObject({ status: 'scene_voice_without_sample' })
  const review = phone.review as { speakers?: { slot: string; clear_dialogue: boolean }[] }
  expect(review.speakers?.find(speaker => speaker.slot === 'asset:33/adult')).toMatchObject({ clear_dialogue: clear })
  const receipt = await task.submit(phone.ref)
  if (clear) expect(receipt).toMatchObject({ put_sent: true, voice_sample_slots: ['asset:33/adult'] })
  else expect(receipt).toMatchObject({ status: 'waiting_for_voice_reference', put_sent: false })
  expect(task.sent.map(payload => payload.id)).toEqual(clear ? [firstCard] : [])
})
