import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, onTestFinished } from 'vitest'
import { JubianClient, JubianLedger } from '@deepseek-ai/dsh-jubian'
import { prepareVideoMethod, submitVideoMethod } from '../src/native.ts'
import { bodyHash } from '../src/write.ts'

type Row = Record<string, unknown>
const scriptId = 501
const cardId = 204
const face = { materialType: 'image', materialKey: 'portrait', materialAssetId: 73, assetId: 'portrait-73',
  fileName: '林青', sortOrder: 1, materialUrl: 'https://assets.invalid/portrait.jpg' }
const voice = { materialType: 'audio', materialKey: 'recording', materialAssetId: 82, audioDuration: 2,
  fileName: '原声', sortOrder: 1, materialUrl: 'https://assets.invalid/clerk.wav' }
const settings = { platformId: 'FZ_HUAN_CHANG', modelId: 'happywan', standardId: 135, modelGenerationTypeId: 182,
  genType: 3, videoStandardId: 630, duration: 12, ratio: '9:16', resolution: '480p', genNum: 1 }
const character = { name: '林青', asset_id: 73, voice_profiles: [{ voice_period_id: 'adult' }] }
const clerk = { name: '杜明', character_id: 'clerk', asset_id: 74 }
const phone = '发声类型：电话画外音\n台词：林青：「请签收。」'
const spoken = { name: '林青', slot: 'asset:73/adult', status: 'missing', clear_dialogue: false }

async function shot(line: string, characters: Row[], audio = false) {
  const project = await realpath(await mkdtemp(join(tmpdir(), 'scene-voice-')))
  onTestFinished(() => rm(project, { recursive: true, force: true }))
  const ledger = new JubianLedger({ root: join(project, 'ledger') })
  await mkdir(ledger.root)
  await writeFile(join(ledger.root, 'authorization.json'), JSON.stringify({ version: 1, projects: {
    [scriptId]: { limit: '2', unit: 'CNY', estimates: { storyboard_native_submit: '1' } },
  } }))
  await writeFile(join(project, 'project_config.json'), JSON.stringify({ jubian_script_id: scriptId,
    project_bible: { characters } }))
  const materialList = audio ? [face, voice] : [face]
  const prompt = '@[林青](portrait)\n【镜头4】\n动作：林青递交文件，杜明接过。\n' + line
  const board = { id: cardId, scriptId, episodeId: 102, episodeCount: 2, storyboardName: 'EP02-P4',
    storyboardMaterialList: materialList, modelConfig: JSON.stringify({ ...settings, materialList, prompt }) }
  const asset = { id: 73, name: face.fileName, scriptId, assetUrl: face.materialUrl }
  const reads = new Map<string, unknown>([
    ['/aigc/storyboard/204', board],
    ['/aigc/asset/73', asset],
    ['/aigc/material/list', { total: 1, rows: [{ ...asset, assetId: 73, isUsed: 1,
      hsAssetId: face.assetId, hsAssetStatus: 'Active' }] }],
    ['/model/charge/getSelectList', [{ ...settings, id: settings.standardId,
      genTypes: [{ id: settings.modelGenerationTypeId, type: 3 }],
      videoStandards: [{ id: settings.videoStandardId, ratio: '9:16', resolution: '480p' }] }]],
    ['/aigc/storyboard/byStoryboard/204', []],
    ['/admin/aigc/video/task/list', { total: 0, rows: [] }],
  ])
  const writes: Row[] = []
  const client = new JubianClient({ baseUrl: 'https://scene.invalid', credential: async () => 'offline',
    fetch: async (input, init) => {
      const url = new URL(input instanceof Request ? input.url : String(input))
      if (url.origin !== 'https://scene.invalid') throw new Error('Unexpected scene provider')
      const path = url.pathname
      if (init?.method === 'GET' && reads.has(path)) return Response.json({ code: 200, data: reads.get(path) })
      if (init?.method !== 'PUT' || path !== '/aigc/storyboard' || typeof init.body !== 'string') {
        throw new Error('Unexpected scene operation: ' + path)
      }
      writes.push(JSON.parse(init.body) as Row)
      return Response.json({ code: 200, data: 1 })
    } })
  const prepared = await prepareVideoMethod(client, ledger, { project_dir: project, storyboard_id: cardId })
  const key = String(prepared.idempotencyKey)
  const path = String(prepared.preview_path)
  expect(prepared.submission_ref).toEqual({ preview_path: path, idempotency_key: key })
  expect(writes).toEqual([])
  expect(await ledger.records()).toEqual([])
  const submit = () => submitVideoMethod(client, ledger, { preview_path: path, idempotency_key: key,
    estimated_cost_cny: '1', estimate_basis: 'fixture' })
  return { key, path, ledger, writes, submit, review: prepared.voice_continuity_review }
}

it.each([
  { label: 'action without a voice field', line: '台词：无', status: 'no_dialogue_detected', speakers: [], slots: [] },
  { label: 'silent offscreen direction', line: '发声类型：画外无对白\n对白：无',
    status: 'no_dialogue_detected', speakers: [], slots: [] },
  { label: 'unvoiced phone prop', line: '发声类型：电话音\n动作：把手机放在文件上。',
    status: 'no_dialogue_detected', speakers: [], slots: [] },
  { label: 'two action fields', line: '发声类型：动作\n语音类型：环境声\n台词：无',
    status: 'no_dialogue_detected', speakers: [], slots: [] },
  { label: 'direct speech without a voice field', line: '台词：林青：「请签收。」',
    status: 'dialogue_without_voice_reference', speakers: [{ ...spoken, clear_dialogue: true }], slots: [spoken.slot] },
  { label: 'declared direct speech', line: '发声类型：现场对白\n台词：林青：「请签收。」',
    status: 'dialogue_without_voice_reference', speakers: [{ ...spoken, clear_dialogue: true }], slots: [spoken.slot] },
  { label: 'two lines from one speaker', line: '发声类型：现场对白\n台词：林青：「请签收。」\n对白：林青：「谢谢。」',
    status: 'dialogue_without_voice_reference', speakers: [{ ...spoken, clear_dialogue: true }], slots: [spoken.slot] },
  { label: 'a phone speaker identified by the matching face alone', line: phone,
    status: 'scene_voice_without_sample', speakers: [{ ...spoken, scene_voice_only: true }], slots: [] },
])('reserves only clean direct speech on EP02-P4: $label', async ({ line, status, speakers, slots }) => {
  const test = await shot(line, [character, clerk])
  expect(test.review).toMatchObject({ status })
  if (speakers.length) expect(test.review).toHaveProperty('speakers', speakers)
  else expect(test.review).not.toHaveProperty('speakers')
  const frozen = JSON.parse(await readFile(test.path, 'utf8')) as { payload: Row }
  expect(frozen.payload).toMatchObject({ id: cardId, scriptId, isGenerate: 1 })
  const sent = await test.submit()
  expect(sent).toMatchObject({ outcome: 'accepted', status: 'reconcile_required', task_id: null,
    put_sent: true, replayed: false, idempotency_key: test.key })
  expect(sent.voice_sample_slots).toEqual(slots.length ? slots : undefined)
  const records = await test.ledger.records()
  expect(records).toMatchObject([{ method: 'storyboard_native_submit', outcome: 'accepted', script_id: scriptId,
    video_storyboard_id: cardId, idempotency_key: test.key, voice_sample_slots: slots, request_sha256: bodyHash(frozen.payload) }])
  expect(await test.submit()).toMatchObject({ outcome: 'accepted', status: 'reconcile_required', task_id: null,
    put_sent: false, replayed: true, idempotency_key: test.key })
  expect(test.writes).toEqual([frozen.payload])
  expect(await test.ledger.records()).toEqual(records)
})

it.each([
  { label: 'the saved face differs from the project', roles: [{ ...character, asset_id: 91 }, clerk],
    slot: 'asset:91/adult', reason: 'need_clear_dialogue' },
  { label: 'two project roles share the face', roles: [character, { ...clerk, asset_id: 73 }],
    slot: spoken.slot, reason: 'need_clear_dialogue' },
  { label: 'the stable role ID is reused', roles: [{ ...character, character_id: clerk.character_id }, clerk],
    slot: spoken.slot, reason: 'need_clear_dialogue' },
  { label: 'another person has the same name', roles: [character, { ...clerk, name: character.name }],
    slot: spoken.slot, reason: 'identify_period' },
])('does not waive a voice check when $label', async ({ roles, slot, reason }) => {
  const test = await shot(phone, roles)
  expect(test.review).toMatchObject({ status: 'dialogue_without_voice_reference',
    speakers: [{ ...spoken, slot, status: reason === 'identify_period' ? 'identify_period' : 'missing' }] })
  expect(await test.submit()).toMatchObject({ status: 'waiting_for_voice_reference', put_sent: false,
    idempotency_key: test.key, storyboard_id: cardId, task_id: null, waiting_speakers: [{ speaker: '林青', slot, reason }] })
  expect(test.writes).toEqual([])
  expect(await test.ledger.records()).toEqual([])
})

it('never treats a silent colleague’s adopted audio as the named phone speaker’s reference', async () => {
  const roles = [character, { ...clerk, voice_profiles: [{ voice_period_id: 'adult',
    reference_audio: voice.materialUrl, reference_audio_asset_id: voice.materialAssetId }] }]
  const test = await shot('台词：林青（电话中）@[原声](recording)：「请签收。」', roles, true)
  const keys = { existing_material_keys: ['recording'], unverified_material_keys: ['recording'] }
  expect(test.review).toMatchObject({ status: 'voice_reference_present_unverified',
    speakers: [{ ...spoken, status: 'bind_existing', ...keys }] })
  expect(await test.submit()).toMatchObject({ status: 'waiting_for_voice_reference', put_sent: false,
    idempotency_key: test.key, waiting_speakers: [{ speaker: '林青', slot: spoken.slot, reason: 'bind_existing', ...keys }] })
  expect(test.writes).toEqual([])
  expect(await test.ledger.records()).toEqual([])
})
