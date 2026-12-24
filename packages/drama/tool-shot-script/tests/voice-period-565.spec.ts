import { executeModelToolFixture } from '@deepseek-ai/dsh-tool-testkit'
import { ToolCallId } from '@deepseek-ai/dsh-llm'
import { JubianLedger } from '@deepseek-ai/dsh-jubian'
import { encodeVoiceSlot } from '@deepseek-ai/dsh-jubian-api'
import * as Publication from '@deepseek-ai/dsh-tool-jubian'
import { appendFile, mkdtemp, readFile, realpath, rename, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { z } from 'zod'
import { MemoryCredentials } from '../../../credentials/credentials/tests/memory.ts'
import { productionHash } from '../src/production-plan.ts'
import { sessionVideoShot } from './fixtures/session-video.ts'
import { actionShot, cleanup, speakingShot } from './harness.ts'

const scriptId = 4908
const episodeId = 102505
const boardId = 10000
const character = '苏晚'
const characterId = 'su-wan'
const child = { assetId: 401, period: 'child', url: 'https://voice.invalid/first.wav' }
const adult = { assetId: 402, period: 'adult', url: 'https://voice.invalid/second.wav' }
const record = z.record(z.string(), z.unknown())
const configShape = z.looseObject({ prompt: z.string(), materialList: z.array(record) })
const candidateShape = z.object({ asset_id: z.number(), compatible: z.boolean(),
  character_id: z.string(), voice_period_id: z.string(), url: z.url(), duration_seconds: z.number() })
const disposers: Array<() => Promise<unknown>> = []
const voiceKey = (assetId: number) => 'voice_' + String(assetId)

afterEach(async () => {
  for (const dispose of disposers.splice(0).reverse()) await dispose()
  vi.restoreAllMocks()
})

async function fixture(independentShot = false) {
  const root = await mkdtemp(join(await realpath(tmpdir()), 'med565-'))
  disposers.push(() => cleanup(root))
  const origin = 'https://production.invalid'
  const catalogue = record.parse(JSON.parse(await readFile(new URL(
    '../../../jubian/jubian-api/tests/fixtures/catalogue-20261016.json', import.meta.url), 'utf8')))
  const images = [
    { id: 101, assetType: 1, assetName: '苏晚（红婚服）', assetUrl: 'https://image.invalid/person.png' },
    { id: 201, assetType: 2, assetName: '后厨', assetUrl: 'https://image.invalid/scene.png' },
  ]
  const assets = [...images, ...[child, adult].map(voice => ({
    id: voice.assetId, assetType: 4, assetName: character + ' ' + encodeVoiceSlot(scriptId, characterId, voice.period),
    assetUrl: voice.url,
  }))].map(row => ({ ...row, scriptId, delFlag: '0' }))
  const materials = images.map(row => ({ id: row.id + 1000, scriptId, assetId: row.id,
    hsAssetId: 'asset-' + String(row.id), assetName: row.assetName, assetUrl: row.assetUrl, isUsed: 1, hsAssetStatus: 'Active' }))
  const calls: { method: string; path: string; generation: unknown }[] = []
  const cards = new Map<number, Record<string, unknown>>()
  const script = join(root, 'shots.txt')
  let historyUnknown = false
  let changeSourceOnRead = false
  let adultAvailability: 'available' | 'missing' | 'detail_missing' = 'available'
  let changeAfterBoardReads = 0
  let changeDuringAudioPreview = false
  const editCurrentTitle = () => {
    const current = cards.get(boardId)
    if (!current) throw new Error('Expected the original card')
    cards.set(boardId, { ...current, storyboardName: '同事刚保存的标题' })
  }
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
    const address = new URL(input instanceof Request ? input.url : String(input))
    expect(address.origin).toBe(origin)
    const method = init?.method ?? 'GET'
    const route = address.pathname
    const body = typeof init?.body === 'string' ? record.parse(JSON.parse(init.body)) : undefined
    calls.push({ method, path: route, generation: body?.isGenerate })
    if (historyUnknown && (route.startsWith('/aigc/storyboard/byStoryboard/')
      || route === '/admin/aigc/video/task/list')) return new Response('', { status: 503 })
    if (changeSourceOnRead && route === '/aigc/asset/' + String(adult.assetId)) {
      await appendFile(script, '\n')
      changeSourceOnRead = false
    }
    if (route === '/aigc/asset/' + String(adult.assetId)) {
      if (adultAvailability !== 'available') return Response.json({ code: 404 }, { status: 404 })
      if (changeDuringAudioPreview) {
        editCurrentTitle()
        changeDuringAudioPreview = false
      }
    }
    if (route === '/aigc/storyboard/' + String(boardId) && changeAfterBoardReads > 0 && --changeAfterBoardReads === 0) {
      editCurrentTitle()
    }
    let data: unknown
    if (method === 'GET') {
      if (route === '/model/charge/getSelectList') data = catalogue['1']
      else if (route === '/aigc/script/' + String(scriptId)) data = { id: scriptId, scriptName: 'Production fixture' }
      else if (route === '/aigc/episode/list') data = { total: 1, rows: [{ id: episodeId, scriptId, episodeCount: 1 }] }
      else if (route === '/aigc/asset/list') {
        const visible = adultAvailability === 'missing' ? assets.filter(row => row.id !== adult.assetId) : assets
        data = { total: visible.length, rows: visible }
      }
      else if (route.startsWith('/aigc/asset/')) data = assets.find(row => row.id === Number(route.split('/').at(-1)))
      else if (route === '/aigc/material/list') data = { total: materials.length, rows: materials }
      else if (route === '/aigc/storyboard/list') data = { total: cards.size, rows: [...cards.values()] }
      else if (route.startsWith('/aigc/storyboard/byStoryboard/')) data = { total: 0, rows: [] }
      else if (route.startsWith('/aigc/storyboard/')) data = cards.get(Number(route.split('/').at(-1)))
      else if (route === '/admin/aigc/video/task/list') data = { total: 0, rows: [] }
      else throw new Error('Unexpected read ' + route)
    } else {
      expect(route).toBe('/aigc/storyboard')
      expect(body?.isGenerate).toBe(0)
      if (method === 'POST' && body) {
        expect(cards.size).toBeLessThan(independentShot ? 2 : 1)
        const id = boardId + cards.size
        const config = record.parse(JSON.parse(String(body.modelConfig)))
        cards.set(id, { ...body, id, storyboardMaterialList: [],
          modelConfig: JSON.stringify({ ...config, materialList: [] }) })
        data = { id }
      } else if (method === 'PUT' && body) {
        const id = z.number().int().parse(body.id)
        expect(cards.has(id)).toBe(true)
        cards.set(id, structuredClone(body))
        data = id
      } else throw new Error('Unexpected write ' + method + ' ' + route)
    }
    return new Response(JSON.stringify({ code: 200, data }))
  })
  const projectConfig = { jubian_script_id: scriptId, project_bible: { characters: [{
    character_id: characterId, name: character, voice_profiles: [child, adult].map(voice => ({
      voice_period_id: voice.period, reference_audio_asset_id: voice.assetId, reference_audio: voice.url,
      reference_audio_sha256: productionHash(voice.url), reference_audio_duration_seconds: 2,
    })),
  }] } }
  const configPath = join(root, 'project_config.json')
  await writeFile(configPath, JSON.stringify(projectConfig))
  const source = speakingShot(1, '苏晚：宴席今晚开始。', [
    '出镜人物：苏晚', '核心场景：后厨', '发声类型：dialogue', independentShot ? '时长：21秒' : '时长：8秒',
  ]) + (independentShot ? '\n\n' + actionShot(2, ['核心场景：后厨', '发声类型：action', '时长：20秒']) : '')
  await writeFile(script, source)
  const production = { baseUrl: origin, workspaceSecrets: false, ledgerRoot: join(root, 'ledger') }
  const harness = await sessionVideoShot(root, { reviewMode: 'advisory', sessionVideoSelection: true,
    productionPackaging: true, production })
  disposers.push(harness.dispose)
  await harness.ctx.plugin(MemoryCredentials, { JUBIANAI_ADMIN_TOKEN: 'offline-test-token' })
  await harness.ctx.plugin(Publication, production)
  const agent = await harness.create('voice-period-diagnostic')
  let count = 0
  const invoke = (name: string, args: Record<string, unknown>) => executeModelToolFixture(harness.ctx, { agent, name,
    arguments: { project_dir: root, ...args }, callId: ToolCallId('voice-period-' + String(++count)),
    signal: new AbortController().signal })
  const call = async (name: string, args: Record<string, unknown>) => {
    const result = await invoke(name, args)
    expect(result.isError, JSON.stringify(result.content)).not.toBe(true)
    const block = result.content[0]
    if (block?.type !== 'text') throw new Error('Missing native tool report')
    return record.parse(JSON.parse(block.text))
  }
  const plan = (args: Record<string, unknown>) => call('muse_production', args)
  const boardArgs = (args: Record<string, unknown>) => ({ script_id: scriptId, storyboard_id: boardId, ...args })
  const storyboard = (args: Record<string, unknown>) => call('jubian_storyboard', boardArgs(args))
  const rejectedStoryboard = (args: Record<string, unknown>) => invoke('jubian_storyboard', boardArgs(args))
  return { plan, storyboard, rejectedStoryboard, script, source, calls, cards,
    ledger: new JubianLedger({ root: production.ledgerRoot }),
    setHistoryUnknown: (unavailable: boolean) => { historyUnknown = unavailable },
    changeSourceDuringRecovery: () => { changeSourceOnRead = true },
    setAdultAvailability: (availability: typeof adultAvailability) => { adultAvailability = availability },
    changeCardOnRead: (read: number) => { changeAfterBoardReads = read },
    changeCardDuringRecovery: () => { changeDuringAudioPreview = true },
    makeAudioPreviewUnwritable: async () => {
      const path = join(root, 'video_tasks')
      await rename(path, join(root, 'saved_previews'))
      await writeFile(path, 'path occupied by a file')
    },
    addAnotherRole: async (name = character) => {
      await writeFile(configPath, JSON.stringify({ ...projectConfig, project_bible: { characters: [
        ...projectConfig.project_bible.characters, { character_id: 'other-su-wan', name, voice_profiles: [] },
      ] } }))
    },
  }
}

it('MED-565 compares the authored period to the existing card and repairs it without generation', async () => {
  const { plan, storyboard, rejectedStoryboard, script, source, calls, cards, setHistoryUnknown } = await fixture()
  const requirement = { shot: 1, kind: 'voice', name: character, character_id: characterId, voice_period_id: adult.period }
  const choice = (assetId: number) => [{ shot: 1, kind: 'voice', name: character, asset_id: assetId }]
  const voiceMatchOf = (report: Record<string, unknown>) =>
    z.array(record).parse(report.rows).find(row => row.kind === 'voice' && row.shot === 1)
  const expectedPeriod = { ...requirement, candidates: [
    { asset_id: adult.assetId, compatible: true, reasons: [] },
    { asset_id: child.assetId, compatible: false, reasons: ['voice_slot_unverified'] },
  ] }
  const source_sha256 = productionHash(source)
  const original = await plan({ method: 'preview', script, episode: 1, ratio: '16:9', gen_type: 3,
    requirements: [{ shot: 1, kind: 'character', name: character, state: '红婚服' }, requirement] })
  expect(original).toMatchObject({ script_id: scriptId, source_sha256, paid_requests: 0 })
  expect(voiceMatchOf(original)).toMatchObject({
    ...expectedPeriod, selected_asset_id: adult.assetId, selection_basis: 'unique_metadata',
  })
  expect(calls.every(call => call.method === 'GET')).toBe(true)
  const wrong = await plan({ method: 'update', plan_path: original.plan_path, choices: choice(child.assetId) })
  expect(wrong).toMatchObject({ source_sha256, voice_follow_up: { missing: [] } })
  expect(voiceMatchOf(wrong)).toMatchObject({
    ...expectedPeriod, selected_asset_id: child.assetId, selection_basis: 'explicit',
  })
  const warnings = await plan({ method: 'read', plan_path: wrong.plan_path, section: 'warnings' })
  expect(warnings.rows).toContainEqual(expect.objectContaining({ code: 'selected_asset_needs_review', shot: 1 }))
  const flagged = await plan({ method: 'apply', plan_path: wrong.plan_path })
  expect(flagged).toMatchObject({ saved: 0, paid_requests: 0, results: [{
    storyboard_id: boardId, status: 'voice_period_rebind_required', unbound_voice_ids: [],
    voice_period_review: { shot: 1, character_id: characterId, source_sha256,
      expected_period_id: adult.period, bound_period_id: child.period, bound_asset_id: child.assetId,
      recovery: { status: 'ready', tool: 'jubian_storyboard', arguments: { method: 'audio_apply', storyboard_id: boardId } },
    },
  }] })
  const beforeRetry = calls.length
  setHistoryUnknown(true)
  expect(await plan({ method: 'apply', plan_path: wrong.plan_path })).toMatchObject({
    saved: 0, paid_requests: 0, results: [{ status: 'voice_period_rebind_required',
      voice_period_review: { recovery: { status: 'reconcile_original', tool: 'jubian_storyboard',
        arguments: { method: 'sources', storyboard_id: boardId } } } }],
  })
  setHistoryUnknown(false)
  expect(calls.slice(beforeRetry).every(call => call.method === 'GET')).toBe(true)
  const check = async (voice: typeof child) => {
    const prepared = await storyboard({ method: 'prepare_video' })
    expect(prepared).toMatchObject({ voice_continuity_review: { speakers: [
      expect.objectContaining({ status: 'bound', slot: 'character:' + characterId + '/' + voice.period }),
    ] }, audio_references: [expect.objectContaining({ material_key: voiceKey(voice.assetId), material_url: voice.url })] })
    return prepared
  }
  const wrongPrepared = await check(child)
  const corrected = await plan({ method: 'update', plan_path: wrong.plan_path, choices: choice(adult.assetId) })
  expect(corrected).toMatchObject({ source_sha256, package_index: [
    expect.objectContaining({ storyboard_id: boardId, shots: [1], proposed_voice_ids: [adult.assetId] }),
  ] })
  expect(voiceMatchOf(corrected)).toMatchObject({ ...expectedPeriod, selected_asset_id: adult.assetId })
  const pending = await plan({ method: 'apply', plan_path: corrected.plan_path })
  expect(pending).toMatchObject({
    saved: 0, paid_requests: 0, results: [{ status: 'voice_period_rebind_required', storyboard_id: boardId,
      unbound_voice_ids: [adult.assetId], voice_period_review: { recovery: { status: 'ready' } } }],
  })
  const retained = await check(child)
  const published = z.object({ payload: z.object({ modelConfig: z.string() }) }).parse(retained)
  const snapshot = configShape.parse(JSON.parse(published.payload.modelConfig))
  const rawBefore = cards.get(boardId)
  const savedBefore = configShape.parse(JSON.parse(String(rawBefore?.modelConfig)))
  const matches = await plan({ method: 'read', plan_path: corrected.plan_path, section: 'matches' })
  const eligible = z.array(candidateShape).parse(voiceMatchOf(matches)?.candidates).filter(row => row.compatible)
  expect(eligible).toHaveLength(1)
  const [replacement] = eligible
  if (!replacement) throw new Error('No verified replacement candidate')
  const audioOnly = (row: Record<string, unknown>) => row.materialType === 'audio'
  const before = calls.length
  const previousMarker = '(' + voiceKey(child.assetId) + ')'
  expect(snapshot.prompt).toContain(previousMarker)
  const marker = voiceKey(replacement.asset_id)
  const prompt = snapshot.prompt.replaceAll(previousMarker, '(' + marker + ')')
  const audioReference = {
    materialType: 'audio', materialKey: marker, materialUrl: replacement.url, fileName: character + '声线',
    audioDuration: replacement.duration_seconds, sortOrder: 1, audio_asset_id: replacement.asset_id,
    character_id: replacement.character_id, voice_period_id: replacement.voice_period_id,
  }
  const wrongPeriod = await rejectedStoryboard({ method: 'audio_preview', prompt,
    audio_references: [{ ...audioReference, voice_period_id: child.period }] })
  expect(wrongPeriod).toMatchObject({ isError: true })
  expect(JSON.stringify(wrongPeriod.content)).toContain('Audio asset ID and URL differ from the current character voice period')
  expect(calls.slice(before).every(call => call.method === 'GET')).toBe(true)
  const recoveryReply = z.object({ results: z.tuple([z.object({ voice_period_review: z.object({
    recovery: z.object({ tool: z.literal('jubian_storyboard'), arguments: record }),
  }) })]) })
  const onCard = recoveryReply.parse(pending).results[0].voice_period_review.recovery.arguments
  expect(await storyboard(onCard)).toMatchObject({ status: 'applied', verified_readback: true, paid_requests: 0,
    replayed: false, mismatched_fields: [] })
  expect(calls.slice(before).filter(call => call.method === 'PUT')).toHaveLength(1)
  const verifiedCalls = calls.length
  expect(await storyboard(onCard)).toMatchObject({ status: 'applied', verified_readback: true, paid_requests: 0, replayed: true })
  expect(calls.slice(verifiedCalls).every(call => call.method === 'GET')).toBe(true)
  const readBack = cards.get(boardId)
  const revised = configShape.parse(JSON.parse(String(readBack?.modelConfig)))
  expect(revised.prompt).toBe(savedBefore.prompt.replaceAll(/@\[[^\]\n]+\]\(voice_401\)/gu, '@[苏晚](voice_402)'))
  expect(revised.materialList.filter(row => !audioOnly(row))).toEqual(savedBefore.materialList.filter(row => !audioOnly(row)))
  const expectedAudio = [expect.objectContaining({ materialKey: voiceKey(adult.assetId), materialUrl: adult.url })]
  expect(revised.materialList.filter(audioOnly)).toEqual(expectedAudio)
  const revisedMaterials = z.array(record).parse(readBack?.storyboardMaterialList)
  expect(revisedMaterials.filter(audioOnly)).toEqual(expectedAudio)
  expect(revisedMaterials.filter(row => !audioOnly(row)))
    .toEqual(z.array(record).parse(rawBefore?.storyboardMaterialList).filter(row => !audioOnly(row)))
  expect((await check(adult)).idempotencyKey).not.toBe(wrongPrepared.idempotencyKey)
  const refreshed = await plan({ method: 'update', plan_path: corrected.plan_path })
  expect(await plan({ method: 'apply', plan_path: refreshed.plan_path })).toMatchObject({
    saved: 1, paid_requests: 0, source_manifest: { status: 'published' }, results: [{ storyboard_id: boardId, status: 'saved' }],
  })
  expect(cards.size).toBe(1)
  expect(await readFile(script, 'utf8')).toBe(source)
  expect(calls.filter(call => call.method === 'POST')).toEqual([
    { method: 'POST', path: '/aigc/storyboard', generation: 0 },
  ])
  expect(calls.every(call => call.method === 'GET' || call.generation === 0)).toBe(true)
})

it('MED-565 leaves a separate silent package available when one card has a proven mismatch', async () => {
  const { plan, script, cards, calls } = await fixture(true)
  const preview = await plan({ method: 'preview', script, episode: 1, ratio: '16:9', gen_type: 3,
    requirements: [
      { shot: 1, kind: 'character', name: character, state: '红婚服' },
      { shot: 1, kind: 'voice', name: character, character_id: characterId, voice_period_id: adult.period },
    ], choices: [{ shot: 1, kind: 'voice', name: character, asset_id: child.assetId }] })
  expect(preview).toMatchObject({ package_index: [{ shots: [1] }, { shots: [2] }] })
  const applied = await plan({ method: 'apply', plan_path: preview.plan_path })
  expect(applied).toMatchObject({ saved: 1, processed: 2, paid_requests: 0,
    results: [{ storyboard_id: boardId, status: 'voice_period_rebind_required' }, { storyboard_id: boardId + 1, status: 'saved' }],
    source_manifest: { status: 'not_published' } })
  const independent = configShape.parse(JSON.parse(String(cards.get(boardId + 1)?.modelConfig)))
  expect(independent.materialList.every(row => row.materialType !== 'audio')).toBe(true)
  expect(calls.filter(call => call.path.startsWith('/aigc/storyboard/byStoryboard/')).map(call => call.path))
    .toEqual(['/aigc/storyboard/byStoryboard/' + String(boardId)])
})

it.each([
  { label: 'the current role and period already match', declared: true, selection: adult },
  { label: 'the plan lacks an explicit period for the old card', declared: false, selection: child },
])('MED-565 preserves the original binding when $label', async ({ declared, selection }) => {
  const { plan, script, storyboard, calls } = await fixture()
  const requirements = [{ shot: 1, kind: 'character', name: character, state: '红婚服' },
    ...(declared ? [{ shot: 1, kind: 'voice', name: character, character_id: characterId, voice_period_id: adult.period }] : [])]
  const preview = await plan({ method: 'preview', script, episode: 1, ratio: '16:9', gen_type: 3, requirements,
    choices: [{ shot: 1, kind: 'voice', name: character, asset_id: selection.assetId }] })
  expect(await plan({ method: 'apply', plan_path: preview.plan_path })).toMatchObject({
    saved: 1, results: [{ status: 'saved', storyboard_id: boardId }], paid_requests: 0,
  })
  expect(calls.some(call => call.path.startsWith('/aigc/storyboard/byStoryboard/'))).toBe(false)
  const refreshed = await plan({ method: 'update', plan_path: preview.plan_path })
  expect(await plan({ method: 'apply', plan_path: refreshed.plan_path })).toMatchObject({ saved: 1, paid_requests: 0 })
  expect(await storyboard({ method: 'prepare_video' })).toMatchObject({
    voice_continuity_review: { speakers: [{ slot: 'character:' + characterId + '/' + selection.period, status: 'bound' }] },
  })
})

it('MED-565 withholds the free apply action when the authored source changes during verification', async () => {
  const { plan, script, source, calls, changeSourceDuringRecovery } = await fixture()
  const preview = await plan({ method: 'preview', script, episode: 1, ratio: '16:9', gen_type: 3,
    requirements: [
      { shot: 1, kind: 'character', name: character, state: '红婚服' },
      { shot: 1, kind: 'voice', name: character, character_id: characterId, voice_period_id: adult.period },
    ], choices: [{ shot: 1, kind: 'voice', name: character, asset_id: child.assetId }] })
  changeSourceDuringRecovery()
  const changed = await plan({ method: 'apply', plan_path: preview.plan_path })
  expect(changed).toMatchObject({ saved: 0, paid_requests: 0,
    results: [{ status: 'source_changed', storyboard_id: boardId }], source_manifest: { status: 'not_published' } })
  expect(z.array(record).parse(changed.results)[0]).not.toHaveProperty('voice_period_review')
  expect(await readFile(script, 'utf8')).toBe(source + '\n')
  const before = calls.length
  expect(await plan({ method: 'apply', plan_path: preview.plan_path })).toMatchObject({ status: 'source_changed', paid_requests: 0 })
  expect(calls.slice(before)).toEqual([])
})

async function wrongPeriodPlan(harness: Awaited<ReturnType<typeof fixture>>, identity = characterId, period = adult.period) {
  return await harness.plan({ method: 'preview', script: harness.script, episode: 1, ratio: '16:9', gen_type: 3,
    requirements: [
      { shot: 1, kind: 'character', name: character, state: '红婚服' },
      { shot: 1, kind: 'voice', name: character, character_id: identity, voice_period_id: period },
    ], choices: [{ shot: 1, kind: 'voice', name: character, asset_id: child.assetId }] })
}

it('MED-565b keeps only a diagnostic when the required adopted asset is no longer in the project inventory', async () => {
  const harness = await fixture()
  harness.setAdultAvailability('missing')
  const preview = await wrongPeriodPlan(harness)
  const applied = await harness.plan({ method: 'apply', plan_path: preview.plan_path })
  expect(applied).toMatchObject({ saved: 0, paid_requests: 0, results: [{ status: 'voice_period_rebind_required',
    voice_period_review: { bound_asset_id: child.assetId, expected_period_id: adult.period, recovery: { status: 'refresh_required' } },
  }] })
  const result = z.array(record).parse(applied.results)[0]
  expect(result).not.toHaveProperty('voice_period_review.recovery.arguments')
  expect(harness.calls.some(call => call.path.startsWith('/aigc/storyboard/byStoryboard/'))).toBe(false)
  const rows = await harness.ledger.records()
  expect(rows.length).toBeGreaterThan(0)
  expect(rows.every(row => row.quoted_amount === null && row.method !== 'storyboard_native_submit')).toBe(true)
})

it.each([
  { label: 'an asset removed after preview', failure: 'asset', result: 'voice_period_rebind_required' },
  { label: 'a local preview directory occupied by a file', failure: 'filesystem', result: 'reconcile_required' },
])('MED-565b preserves the saved card and ledger after $label', async ({ failure, result }) => {
  const harness = await fixture()
  const preview = await wrongPeriodPlan(harness)
  await harness.plan({ method: 'apply', plan_path: preview.plan_path })
  if (failure === 'asset') harness.setAdultAvailability('detail_missing')
  else await harness.makeAudioPreviewUnwritable()
  const current = structuredClone(harness.cards.get(boardId))
  const charges = await harness.ledger.records()
  const before = harness.calls.length
  const replay = await harness.plan({ method: 'apply', plan_path: preview.plan_path })
  expect(replay).toMatchObject({ saved: 0, paid_requests: 0, results: [{ status: result }] })
  const item = z.array(record).parse(replay.results)[0]
  expect(item).not.toHaveProperty('voice_period_review.recovery.arguments')
  if (failure === 'asset') expect(item).toHaveProperty('voice_period_review.recovery.status', 'refresh_required')
  else expect(item).toHaveProperty('error', expect.stringMatching(/EEXIST|ENOTDIR|EPERM/u))
  expect(harness.calls.slice(before).every(call => call.method === 'GET')).toBe(true)
  expect(harness.cards.get(boardId)).toEqual(current)
  expect(await harness.ledger.records()).toEqual(charges)
})

it.each([
  { label: 'before the saved receipt is read', atRead: 1 },
  { label: 'between the receipt and voice reads', atRead: 2 },
  { label: 'while preparing the free audio edit', atRead: null },
])('MED-565b retains a collaborator edit made $label', async ({ atRead }) => {
  const harness = await fixture()
  const preview = await wrongPeriodPlan(harness)
  await harness.plan({ method: 'apply', plan_path: preview.plan_path })
  if (atRead === null) harness.changeCardDuringRecovery()
  else harness.changeCardOnRead(atRead)
  const before = harness.calls.length
  const entries = await harness.ledger.records()
  const replay = await harness.plan({ method: 'apply', plan_path: preview.plan_path })
  expect(replay).toMatchObject({ saved: 0, paid_requests: 0, results: [{ status: 'current_card_changed', storyboard_id: boardId }] })
  expect(z.array(record).parse(replay.results)[0]).not.toHaveProperty('voice_period_review')
  expect(harness.cards.get(boardId)?.storyboardName).toBe('同事刚保存的标题')
  expect(harness.calls.slice(before).every(call => call.method === 'GET')).toBe(true)
  expect(await harness.ledger.records()).toEqual(entries)
})

it.each(['missing audio corroboration', 'same-named role'])('MED-565b does not offer a rebind with %s', async (evidence) => {
  const harness = await fixture()
  const preview = await wrongPeriodPlan(harness)
  await harness.plan({ method: 'apply', plan_path: preview.plan_path })
  if (evidence === 'same-named role') await harness.addAnotherRole()
  else {
    const current = harness.cards.get(boardId)
    if (!current) throw new Error('Missing original card')
    const config = configShape.parse(JSON.parse(String(current.modelConfig)))
    harness.cards.set(boardId, { ...current, modelConfig: JSON.stringify({
      ...config, materialList: config.materialList.filter(row => row.materialType !== 'audio'),
    }) })
  }
  const before = harness.calls.length
  const entries = await harness.ledger.records()
  const replay = await harness.plan({ method: 'apply', plan_path: preview.plan_path })
  expect(replay).toMatchObject({ paid_requests: 0, results: [{ status: 'already_saved', storyboard_id: boardId }] })
  expect(z.array(record).parse(replay.results)[0]).not.toHaveProperty('voice_period_review')
  expect(harness.calls.slice(before).every(call => call.method === 'GET' && !call.path.includes('/byStoryboard/'))).toBe(true)
  expect(await harness.ledger.records()).toEqual(entries)
})

it('MED-565b leaves group dialogue and a later explicit audio omission outside single-voice recovery', async () => {
  const harness = await fixture()
  await writeFile(harness.script, harness.source.replace('运镜：', '场面：多人同时开口。\n运镜：'))
  const preview = await wrongPeriodPlan(harness)
  const applied = await harness.plan({ method: 'apply', plan_path: preview.plan_path })
  expect(applied).toMatchObject({ results: [{ status: 'saved', storyboard_id: boardId }], paid_requests: 0 })
  expect(z.array(record).parse(applied.results)[0]).not.toHaveProperty('voice_period_review')
  const omitted = await harness.plan({ method: 'update', plan_path: preview.plan_path,
    choices: [{ shot: 1, kind: 'voice', name: character, asset_id: null }] })
  const retained = await harness.plan({ method: 'apply', plan_path: omitted.plan_path })
  expect(retained).toMatchObject({ results: [{ status: 'saved', storyboard_id: boardId }], paid_requests: 0 })
  expect(z.array(record).parse(retained.results)[0]).not.toHaveProperty('voice_period_review')
  expect(harness.calls.some(call => call.path.includes('/byStoryboard/'))).toBe(false)
  const saved = configShape.parse(JSON.parse(String(harness.cards.get(boardId)?.modelConfig)))
  expect(saved.materialList.filter(row => row.materialType === 'audio')).toMatchObject([{ materialUrl: child.url }])
})

it.each([
  { label: 'a different stable role', identity: 'other-su-wan', period: adult.period },
  { label: 'a period absent from the verified role', identity: characterId, period: 'senior' },
])('MED-565b keeps an existing reference when the requirement names $label', async ({ identity, period }) => {
  const harness = await fixture()
  await harness.addAnotherRole('苏宁')
  const preview = await wrongPeriodPlan(harness, identity, period)
  const applied = await harness.plan({ method: 'apply', plan_path: preview.plan_path })
  expect(applied).toMatchObject({ saved: 1, paid_requests: 0, results: [{ status: 'saved', storyboard_id: boardId }] })
  expect(z.array(record).parse(applied.results)[0]).not.toHaveProperty('voice_period_review')
  expect(await harness.storyboard({ method: 'prepare_video' })).toMatchObject({
    voice_continuity_review: { speakers: [{ slot: 'character:' + characterId + '/' + child.period, status: 'bound' }] },
  })
  expect((await harness.ledger.records()).every(row => row.quoted_amount === null)).toBe(true)
})

it.each([
  { label: 'a separate ambient reference', keepBackground: true },
  { label: 'a legacy marker already named for the proposed key', keepBackground: false },
])('MED-565b preserves $label during automatic review', async ({ keepBackground }) => {
  const harness = await fixture()
  const preview = await wrongPeriodPlan(harness)
  await harness.plan({ method: 'apply', plan_path: preview.plan_path })
  const saved = configShape.parse(JSON.parse(String(harness.cards.get(boardId)?.modelConfig)))
  const key = keepBackground ? voiceKey(child.assetId) : voiceKey(adult.assetId)
  const background = 'https://voice.invalid/room-tone.wav'
  const prompt = saved.prompt.replace(/@\[[^\]\n]+\]\(voice_401\)/gu, '@[' + character + '](' + key + ')')
    + (keepBackground ? '\n环境音：@[房间底噪](room-tone)' : '')
  const prepared = await harness.storyboard({ method: 'audio_preview', prompt, audio_references: [
    { materialType: 'audio', materialKey: key, materialUrl: child.url, fileName: character,
      audioDuration: 2, sortOrder: 1, audio_asset_id: child.assetId, character_id: characterId, voice_period_id: child.period },
    ...(keepBackground ? [{ materialType: 'audio', materialKey: 'room-tone', materialUrl: background, fileName: '房间底噪',
      audioDuration: 2, sortOrder: 2 }] : []),
  ] })
  expect(await harness.storyboard({ method: 'audio_apply', preview_path: prepared.preview_path,
    expected_fingerprint: prepared.fingerprint, idempotency_key: prepared.fingerprint })).toMatchObject({
    status: 'applied', verified_readback: true, paid_requests: 0,
  })
  const updated = await harness.plan({ method: 'update', plan_path: preview.plan_path })
  const applied = await harness.plan({ method: 'apply', plan_path: updated.plan_path })
  expect(applied).toMatchObject({ paid_requests: 0, results: [{ storyboard_id: boardId,
    status: keepBackground ? 'saved' : 'voice_period_rebind_required' }] })
  const result = z.array(record).parse(applied.results)[0]
  if (!keepBackground) expect(result).toHaveProperty('voice_period_review.recovery.status', 'refresh_required')
  expect(result).not.toHaveProperty('voice_period_review.recovery.arguments')
  const after = configShape.parse(JSON.parse(String(harness.cards.get(boardId)?.modelConfig)))
  expect(after.materialList.filter(row => row.materialType === 'audio').map(row => row.materialUrl))
    .toEqual(keepBackground ? [child.url, background] : [child.url])
  expect((await harness.ledger.records()).every(row => row.quoted_amount === null)).toBe(true)
})
