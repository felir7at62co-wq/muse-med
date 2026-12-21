import { mkdtempSync } from 'node:fs'
import { mkdir, mkdtemp, readdir, realpath, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Context } from '@deepseek-ai/cordis'
import { JubianLedger } from '@deepseek-ai/dsh-jubian'
import type { Agent } from '@deepseek-ai/dsh-agent'
import { createToolResultMessage, createUserMessage, ToolCallId } from '@deepseek-ai/dsh-llm'
import SessionStore, { Session, SessionId, SessionLogOffset, SessionSeq, type SessionEvent, type SessionHeader } from '@deepseek-ai/dsh-session'
import SessionProjections from '@deepseek-ai/dsh-session-projection'
import type {} from '@deepseek-ai/dsh-tool-executor-ptc/types'
import { afterAll, expect, it, onTestFinished, vi } from 'vitest'
import { boardContext } from '../src/board-context.ts'
import { paymentTarget } from '../src/native.ts'
import { assertPaidVideoIntent, canOfferPreview, captureEpisodeContext, compoundRepairScopeFeedback, confirmImplicitVideoTargets,
  actionBudget, actionState, hasCurrentPreview, hasPreviewGroup, needsWholeEpisode, paidVideoIntent, preparedVideoRecorder,
  recordActionTurn, recordVideoInstruction, type VideoPaymentTarget } from '../src/video-intent.ts'

type State = ReturnType<typeof paidVideoIntent.stateSchema.parse>
const directory = mkdtempSync(join(tmpdir(), 'muse-paid-intent-project-'))
afterAll(() => rm(directory, { recursive: true, force: true }))
const board: VideoPaymentTarget = { projectDir: directory, scriptId: 900000123, episode: 8, storyboardId: 123, pack: 2, key: 'p2' }
const header = Session.create(SessionId('intent-example')).header
const blank = (cwd?: string, inherited = 0) =>
  paidVideoIntent.init({ ...header, ...(cwd === undefined ? {} : { cwd }) }, SessionLogOffset(inherited))
function input(parts: string[], seq = 0): SessionEvent {
  return { seq: SessionSeq(seq), time: seq, type: 'user/message', surfaceOp: 'append', data: createUserMessage({
    source: { kind: 'user' }, content: parts.map(text => ({ type: 'text', text })) }) }
}
const state = (text: string, prev: State = blank(directory)) => paidVideoIntent.apply(prev, input([text]))
const permanent = state('把这部50集剧从头到尾做完')
function agentFixture(name: string, origin?: SessionHeader['origin'], parent?: string, pending?: 'user' | 'notice'): Agent {
  const id = SessionId(name), session = Session.create(id, [], { ...header, id,
    ...(origin ? { origin } : {}), ...(parent ? { parentSession: SessionId(parent) } : {}) })
  const source = pending === 'user' ? { kind: 'user' as const } : { kind: 'jubian-video-selection' as const }
  return { id, session, ctx: new Context(), options: {}, status: 'idle', get model(): never { throw new Error('unused model') },
    inbox: { nextStep: pending ? [createUserMessage({ source, content: [] })] : [], nextTurn: [],
      clear: vi.fn(), append: vi.fn(), prepend: vi.fn(), replace: vi.fn(), remove: vi.fn(), splice: vi.fn() },
    send: vi.fn(), followup: vi.fn(), steer: vi.fn(), inject: vi.fn(), cancel: vi.fn(),
    whenIdle: async () => {}, runMaintenance: task => task(new AbortController().signal) }
}
const operator = agentFixture('maker')
const projection = (current: State) => ({ stateOf: () => current })
async function ledger() {
  const folder = await mkdtemp(join(tmpdir(), 'muse-paid-intent-'))
  onTestFinished(() => rm(folder, { recursive: true, force: true }))
  return realpath(folder)
}
const ctx = new Context()

it.each(['按原计划接着做吧。', '麻烦，做吧。', '这集的进度到哪一步了？', '麻烦快一点。'])(
  'retains the original production instruction through %s', (utterance) => {
    const active = state('生成第8集。')
    expect(active.grant).toMatchObject({ kind: 'episodes', first: 8, last: 8 })
    expect(state(utterance, active)).toBe(active)
  })

it('retains the same existing-card reconciliation scope after a neutral follow-up', () => {
  const active = state('把第8集已有的分镜生成一下。')
  expect(active.board).toMatchObject({ mode: 'execute', terms: { missing: true } })
  expect(state('按原计划接着做。', active)).toBe(active)
})

it('holds the order when one message gives two separate continuation instructions', () => {
  const active = state('生成第8集。')
  expect(state('按刚才的来。', active)).toBe(active)
  const conflicting = state('按刚才的来，按原计划接着做。', active)
  expect(conflicting.grant).toBeNull()
  expect(conflicting.board?.mode).not.toBe('execute')
  expect(state('继续吧。', conflicting).grant).toBeNull()
})

it.each([
  ['第8集分镜都准备好了', '只生成第8集第2个分镜'],
  ['EP08的分镜卡已经排好了', '请生成EP08-P2的视频'],
])('only removes ready context when the same-episode action is independently addressed: %s', (ready, action) => {
  const [background, request] = boardContext.collect([ready, action])
  expect(background).toEqual({ raw: ready, text: '', note: 'modifier' })
  expect(request).toEqual(boardContext.collect([action])[0])
})

it.each([
  { ver: 72, text: '第8集分镜都准备好了，只生成第8集第2个分镜。' },
  { ver: 73, text: '第8集分镜都准备好了，先把第8集的第2个分镜做成视频。' },
  { ver: 77, text: '道具图已备齐，请生成第8集第2包视频。', pack: 2 },
  { ver: 77, text: '第8集P2先做成视频，剩下的卡暂时等一会儿。', pack: 2 },
])('refolds a v$ver checkpoint without retaining a rejected scoped request', async (scenario) => {
  const { ver, text } = scenario
  const context = new Context()
  onTestFinished(() => context.fiber.dispose())
  await context.plugin(SessionStore)
  await context.plugin(SessionProjections)
  await context.sessionProjections.register(paidVideoIntent)
  const originalHeader = { ...header, cwd: directory }
  const origin = SessionLogOffset(0)
  const scoped = input([text])
  const old = { jubianPaidVideoIntent: { ver, seq: scoped.seq, val: { ...blank(directory), human: true, interrupted: true } } }
  const replay = (events: SessionEvent[]) => {
    const fromStart = context.sessionProjections.restore({}, events, origin, originalHeader, origin)
    const fromCheckpoint = context.sessionProjections.restore(old, events, origin, originalHeader, origin)
    expect(fromCheckpoint).toEqual(fromStart)
    return paidVideoIntent.stateSchema.parse(fromCheckpoint.checkpoint.jubianPaidVideoIntent?.val)
  }
  const current = replay([scoped])
  expect(current.interrupted).toBe(false)
  if ('pack' in scenario) {
    expect(current.board).toMatchObject({ mode: 'execute', objects: { points: [
      { unit: 'episode', values: [8], negative: false }, { unit: 'pack', values: [scenario.pack], negative: false },
    ] } })
  }
  expect(replay([scoped, input(['暂停。'], 1)])).toMatchObject({ grant: null, interrupted: true })
})

it.each([
  '只看预览',
  '生成第8集至第9集的P2',
  '第8集生成第9集',
  '生成第8集首包',
  '生成第8集前2张',
  '只生成第8集P2到P4',
  '只生成第8集P2与P3',
  '只生成第8集P2和第9集P3',
  '生成第8集但不要生成P2',
])('does not discard readiness context for an unproven single-target relation: %s', (action) => {
  const ready = '第8集分镜都准备好了'
  const [background] = boardContext.collect([ready, action])
  expect(background).toEqual(boardContext.collect([ready])[0])
})

it.each(['第8集P2。', '第8集P2先看看。', '明天再生成第8集P2。', '同事说生成第8集P2。'])(
  'does not turn readiness into permission alongside %s', (action) => {
    const result = state('第8集分镜都准备好了，' + action)
    expect(result.grant).toBeNull()
    expect(result.board?.mode).not.toBe('execute')
  },
)

it('retains preview identity requirements when acknowledging a singular prepared reference', () => {
  const request = '只生成第8集第2张卡'
  const [acknowledged, action] = boardContext.collect(['这张预览我看过了', request])
  expect(acknowledged).toMatchObject({ text: '', frozen: true, previewCount: 1 })
  expect(action).toEqual(boardContext.collect([request])[0])
})

it.each([
  '请不要生成第8集现在已有的分镜卡。',
  '第8集排好的分镜先看预览，等我确认再生成视频。',
  '可以用第8集的现成分镜制作视频吗？',
  '请交给剪辑组用第8集已有的分镜制作视频。',
])('does not turn a held existing-card request into an execution plan: %s', (utterance) => {
  const result = state(utterance)
  expect(result.grant).toBeNull()
  expect(result.board?.mode).not.toBe('execute')
})

it.each([
  ['接着做，先不提交。'],
  ['撤回先前的要求。接着做。'],
  ['你接着做，等我确认。'],
  ['请继续，交给陈同事做。'],
  ['继续吧，等同事审批再下单。'],
  ['继续吧，先把报价给我。'],
  ['“继续吧”是同事举的例子。'],
  ['先给我看看预览，然后再制作。'],
  ['先换到项目9981，再继续。'],
  ['所有集都重新做。'],
])('holds original scope on contradictory follow-up %s', (utterance) => {
  const active = state('生成第8集。')
  const next = state(utterance, active)
  expect(next.grant).toBeNull()
  expect(state('按原计划接着做。', next).grant).toBeNull()
})

it.each(['先看第8集的预览。', '先查第8集的报价。', '等同事确认再生成第8集。'])(
  'keeps %s unpaid through a short continuation or acknowledgement', (utterance) => {
    const first = state(utterance)
    expect(first.grant).toBeNull()
    for (const next of ['继续吧。', '进度到哪儿了？', '好。']) {
      const result = state(next, first)
      expect(result.grant).toBeNull()
      expect(result.board?.mode).not.toBe('execute')
    }
  },
)

it('keeps a paused task held and does not move its authority to a new conversation', () => {
  const active = state('生成第8集。')
  const paused = state('暂停。', active)
  expect(state('继续吧。', paused)).toBe(paused)
  const transferred = state('继续吧。', blank(directory))
  expect(transferred.grant).toBeNull()
  expect(transferred.board?.mode).not.toBe('execute')
})

it('keeps a parked single episode held when the operator only asks for progress', async () => {
  const active = state('生成第8集。')
  const parked = state('暂停第8集。', active)
  expect(parked).toMatchObject({ parkedEpisodes: [8], interrupted: true, grant: null, clarify: false })
  const queried = state('到哪一步了？', parked)
  expect(queried).toBe(parked)
  const root = await ledger()
  for (const episode of [8, 9]) {
    await expect(assertPaidVideoIntent(ctx, projection(queried), operator, { ...board, episode }, root))
      .rejects.toThrow('已停止沿用之前的制作范围')
  }
})

it.each(['第08集', 'EP-08'])('blocks scope-free continuation after the same project presented %s', (folder) => {
  const active = paidVideoIntent.apply(blank(directory), input(['生成第8集。'], 1))
  const moved = paidVideoIntent.apply(active, { type: 'working-directory/change', seq: SessionSeq(2), time: 2,
    data: { cwd: join(directory, '..', 'other-project') } })
  expect(state('按原计划接着做。', moved).grant).toBeNull()
  const redirected = state('好的，按刚才的来。', moved)
  expect(redirected.grant).toBeNull()
  expect(redirected.board?.mode).not.toBe('execute')
  expect(state('继续吧。', moved).grant).toBeNull()
  const present = (root: string, episode: number) => ({
    type: 'deliverables/presented' as const, seq: SessionSeq(2), time: 2,
    data: { turn: 1, callId: ToolCallId('delivery'), files: [
      { path: join(root, '视频', folder, '01_可交付视频', `第${String(episode).padStart(2, '0')}集.mp4`) },
    ] },
  })
  expect(paidVideoIntent.apply(active, present(join(directory, '..', 'other-project'), 8))).toBe(active)
  expect(paidVideoIntent.apply(active, present(directory, 9))).toBe(active)
  const relativeDelivery = paidVideoIntent.apply(active, present('.', 8))
  expect(relativeDelivery).toBe(active)
  expect(paidVideoIntent.apply(relativeDelivery, input(['继续吧。'], 3))).toBe(active)
  const delivered = paidVideoIntent.apply(active, present(directory, 8))
  expect(paidVideoIntent.apply(delivered, input(['继续。'], 3))).toMatchObject({ grant: null, interrupted: true })
  expect(paidVideoIntent.apply(delivered, input(['继续吧。'], 3))).toBe(delivered)
  expect(paidVideoIntent.apply(delivered, input(['按原计划接着做。'], 3)).grant).toBeNull()
  const resumed = paidVideoIntent.apply(delivered, input(['那就照刚才说的接着做。'], 3))
  expect(resumed.grant).toBeNull()
  expect(resumed.board?.mode).not.toBe('execute')
  expect(paidVideoIntent.apply(delivered, input(['麻烦快一点。'], 3)).grant).toBeNull()
  expect(paidVideoIntent.apply(delivered, input(['这集目前做到哪个环节了？'], 3))).toBe(delivered)
})

it('keeps an attached voice opaque and requires a matching native upload, profile and on-card voice', async () => {
  const root = await ledger()
  const project = await ledger()
  const path = 'C:\\audio\\生成第12集.wav'
  const note = ' @' + path + ' 是小星的声线'
  const initial = state('生成第8集' + note, blank(project))
  expect(initial.grant).toMatchObject({ kind: 'episodes', first: 8, last: 8, voice: { name: '小星' } })
  expect(JSON.stringify(initial)).not.toContain('生成第12集')
  for (const text of ['只预览第8集', '生成第8集吗？', '等我确认再生成第8集', '生成第8和第9集', '生成第8集P2']) {
    expect(state(text + note).grant).toBeNull()
  }
  expect(state('生成第8集' + note + '，先暂停').grant).toBeNull()
  captureEpisodeContext(root, operator.id, initial)
  const callId = ToolCallId('upload')
  const call = (audioPath: string): SessionEvent => ({ type: 'tool/call', seq: SessionSeq(1), time: 1,
    data: { callId, name: 'jubian_asset', arguments: JSON.stringify({ method: 'upload_audio', audio_path: audioPath }), turn: 1, step: 1 } })
  const url = 'https://example.test/voice.wav'
  const digest = 'b'.repeat(64)
  const result = (failed: boolean): SessionEvent => ({ type: 'tool/result', seq: SessionSeq(2), time: 2,
    surfaceOp: 'append', data: { turn: 1, step: 1, message: createToolResultMessage({ callId, isError: failed, content: [
      { type: 'text', text: JSON.stringify({ materialType: 'audio', materialUrl: url, sha256: 'sha256:' + digest, duration_verified: true }) },
    ] }) } })
  expect(paidVideoIntent.apply(initial, call('other.wav'))).toBe(initial)
  expect(paidVideoIntent.apply(initial, result(false))).toBe(initial)
  const pending = paidVideoIntent.apply(initial, call(path))
  expect(paidVideoIntent.apply(pending, result(true))).toEqual(initial)
  const uploaded = paidVideoIntent.stateSchema.parse(paidVideoIntent.apply(pending, result(false)))
  expect(JSON.stringify(uploaded)).not.toContain(url)
  const character = { name: '小星', character_id: 'child', asset_id: 11, voice_profile: {
    voice_period_id: 'child', reference_audio_asset_id: 21, reference_audio: url, reference_audio_sha256: digest,
  } }
  const face = { materialType: 'image', materialKey: 'face', materialAssetId: 11 }
  const sound = { materialType: 'audio', materialKey: 'voice', materialAssetId: 21, materialUrl: url }
  const check = async (prompt: string, characters: unknown[], audio = true) => {
    await writeFile(join(project, 'project_config.json'), JSON.stringify({ jubian_script_id: board.scriptId,
      project_bible: { characters } }))
    const materialList = audio ? [face, sound] : [face]
    const target = paymentTarget(join(project, 'video_tasks', 'fixture.json'), {
      scriptId: board.scriptId, storyboardId: 123, idempotencyKey: 'original', status: 'prepared', version: 1,
      operation: 'prepare_storyboard_native_video', estimatedSubmissions: 1, createdAt: '', nextAction: '',
      assetSummary: { count: 0, orderedAssets: [] }, payload: { storyboardName: 'EP08-P1', storyboardMaterialList: materialList,
        modelConfig: JSON.stringify({ prompt, materialList }) },
    })
    return await assertPaidVideoIntent(ctx, projection(uploaded), operator, target, root, undefined, false)
  }
  const speech = '@[小星](face)' + '\n小星@[童声](voice)：「你好。」'
  await expect(check(speech, [character])).resolves.toBeUndefined()
  await expect(check(speech, [])).rejects.toThrow('声线')
  await expect(check(speech, [character, character])).rejects.toThrow('声线')
  await expect(check(speech, [character, { ...character, name: '小云' }])).rejects.toThrow('声线')
  const alternative = { ...character.voice_profile, reference_audio_asset_id: 22, reference_audio: 'https://example.test/other.wav' }
  await expect(check(speech, [{ ...character, voice_profiles: [alternative, character.voice_profile] }])).rejects.toThrow('声线')
  await expect(check(speech, [{ ...character, voice_profile: { ...character.voice_profile, reference_audio_sha256: 'a'.repeat(64) } }]))
    .rejects.toThrow('声线')
  await expect(check('小星：「你好。」', [character], false)).rejects.toThrow('声线')
  await expect(check('空镜', [character], false)).resolves.toBeUndefined()
  await expect(check('空镜', [character])).rejects.toThrow('声线')
  const other = { name: '小云', character_id: 'other', asset_id: 12 }
  await expect(check('小云：「你好。」', [character, other], false)).resolves.toBeUndefined()
  await expect(check('小星向小云挥手。小云：「你好。」', [character, other], false)).rejects.toThrow('声线')
  await expect(check('灯光暗下。小星：「你好。」', [character], false)).rejects.toThrow('声线')
  await expect(check('小星向小云挥手。\n小云：「你好。」', [character, other], false)).rejects.toThrow('声线')
})

it('keeps a free user selection separate from a receipt and requires a fresh, unambiguous action', () => {
  const select = '第11集我选P01、P03，先不要下单。'
  const picked = state(select)
  expect(actionState(picked).grant).toBeNull()
  const restored = paidVideoIntent.stateSchema.parse(JSON.parse(JSON.stringify(picked)))
  const execute = '选好的两包现在提交生成视频。'
  const choice = actionState(state(execute, restored))
  expect(choice.boundary).toMatchObject({ choiceRound: picked.messageId, slices: [{ episode: 11, include: [1, 3] }] })
  expect(choice.grant).not.toHaveProperty('priorRound')
  for (const next of ['选好的两包生成视频，先给我报价。', '选好的两包等批准才生成视频', '选好的三包现在提交生成视频']) {
    expect(actionState(state(next, restored)).grant).toBeNull()
  }
  expect(actionState(state(execute, state('取消', restored))).grant).toBeNull()
  expect(actionState(state(execute, state(select, state('只生成第12集')))).grant).toBeNull()
  const preview = state('第11集先只做P1和P3的预览')
  const ready = actionState(state('按上一轮的选择做成视频，费用这批最多6元。', preview))
  expect(ready.boundary).toMatchObject({ priorRound: preview.messageId, batchCeiling: 600, slices: [{ include: [1, 3] }] })
  expect(actionState(state('EP 011 - P 02 一起做成视频。')).boundary?.slices).toMatchObject([{ episode: 11, include: [2] }])
})

it('scoped paid action preserves the user, original limits and exclusions through an amendment and a restart', async () => {
  const root = await ledger()
  const initial = state('麻烦把第八集P2送去生成视频，这批上限6元')
  expect(initial.boundary?.batchCeiling).toBe(600)
  recordActionTurn(root, operator.id, initial)
  recordActionTurn(root, operator.id, initial)
  const changed = state('P2先不做，改成P1', initial)
  expect(changed.boundary?.slices[0]?.include).toEqual([1])
  const resumed = paidVideoIntent.stateSchema.parse(JSON.parse(JSON.stringify(changed)))
  const current = state('不打断你，只问一下现在做到哪一步了？', resumed)
  expect(current).toBe(resumed)
  expect(state('我仅想了解目前视频进度到哪一步？', current)).toBe(current)
  const intent = actionState(current)
  const sender = agentFixture('resumed')
  const checkedAction = { operation: 'generate' as const, source: String(current.messageId) }
  const authorize = () => assertPaidVideoIntent(ctx, projection(current), sender, { ...board, pack: 1, checkedAction }, root)
  await expect(authorize()).rejects.toThrow('最新操作')
  recordActionTurn(root, sender.id, current)
  captureEpisodeContext(root, sender.id, intent)
  await expect(authorize()).resolves.toBeUndefined()
  const narrowed = state('继续生成第8集', current)
  expect(narrowed.boundary?.batchCeiling).toBe(600)
  expect(narrowed.boundary?.slices[0]?.include).toEqual([1])
  expect(narrowed.grantId).toEqual(initial.grantId)
  expect(state('只生成第8集P3', narrowed).interrupted).toBe(true)
  expect(state('先看看情况', initial).boundary).toBeUndefined()
  recordActionTurn(root, sender.id, state('暂停', current))
  await expect(authorize()).rejects.toThrow('最新操作')
  expect(state('继续', state('暂停', current)).boundary).toBeUndefined()
})

it('scoped paid action binds the project title and only requires a full inventory for a whole episode', async () => {
  const root = await ledger()
  const cwd = join(root, '春山')
  await mkdir(cwd)
  await writeFile(join(cwd, 'project_config.json'), JSON.stringify({ jubian_script_id: board.scriptId }))
  const project = state('请给《春山》第8集做成视频，这集上限六元', blank(cwd))
  const active = actionState(project)
  expect(active.boundary?.title).toBe('春山')
  captureEpisodeContext(root, operator.id, active)
  expect(needsWholeEpisode(active)).toBe(true)
  expect(needsWholeEpisode({ ...active, boundary: undefined })).toBe(true)
  await writeFile(join(cwd, 'project_config.json'), JSON.stringify({ jubian_script_id: board.scriptId, project_bible: { title: '秋水' } }))
  captureEpisodeContext(root, operator.id, active)
  expect(actionState(state('麻烦把第8集P2拍成视频，预算上限6元')).grant).toMatchObject({ maxCents: 600 })
  expect(needsWholeEpisode(actionState(state('请帮我把第8集P1做成视频，这集上限六元')))).toBe(false)
  const continued = state('给我把第8集第一张卡做成视频', state('生成第8集'))
  expect(continued.boundary?.slices[0]?.unit).toBe('ordinal')
  expect(state('给我把第9集第一张卡做成视频', state('生成第8集')).boundary).toBeUndefined()
  const current = state('项目17请把第8集做成视频')
  expect(current.boundary?.project).toBe(17)
  expect(state('项目18请把第8集做成视频', current).boundary).toBeUndefined()
  expect(state('项目17请把第8集做成视频', current).boundary?.project).toBe(17)
  const free = state('先准备第八集的分镜卡，不要提交', state('生成第9集'))
  const status = state('我仅想了解目前视频进度到哪一步？', free)
  expect(status).toBe(free)
  expect(actionState(status).grant).toBeNull()
  const resumed = state('就按上面这批，直接提交生成视频', status)
  expect(resumed.boundary?.priorRound).toBe(free.messageId)
  expect(actionState(resumed).grant).toMatchObject({ actionOnly: true, only: [8], priorRound: free.messageId })
  expect(actionState(state('继续', status)).grant).toBeNull()
  expect(actionState(state('只生成P2', state('暂停', status))).grant).toBeNull()
  expect(state('只生成P2', free).boundary).toMatchObject({ priorRound: free.messageId, slices: [{ episode: 8, include: [2] }] })
  expect(state('请把第8集P2送去生成视频', state('先只做第八集的预览')).boundary?.slices[0]?.include).toEqual([2])
  const pair = state('先准备第8集P1和P3的预览，不要提交')
  const implicit = paidVideoIntent.stateSchema.parse(JSON.parse(JSON.stringify(state('请直接提交生成视频', pair))))
  expect(implicit.evidence).toMatchObject({ source: implicit.messageId, prior_round: pair.messageId, missing: [] })
  expect(actionState(implicit).grant).toMatchObject({ actionOnly: true, priorRound: pair.messageId })
  expect(actionState(state('不打断你，只问一下现在做到哪一步了？', implicit)).grant)
    .toMatchObject({ actionOnly: true, priorRound: pair.messageId })
  expect(actionState(state('请直接提交生成视频', state('暂停', pair))).grant).toBeNull()
  expect(actionState(state('批准后提交生成视频', pair)).grant).toBeNull()
  expect(actionState(state('请直接提交生成视频')).grant).toBeNull()
  const next = state('这两张分镜卡提交生成', pair)
  expect(next.boundary).toMatchObject({ priorRound: pair.messageId, slices: [{ episode: 8, include: [1, 3] }] })
  expect(actionState(state('把刚才这三包提交生成', pair)).grant).toBeNull()
  expect(actionState(state('把刚才这两包提交生成', state('暂停', pair))).grant).toBeNull()
})

it('scoped paid action keeps the same delivery modifiers inline and separately without making them orders', () => {
  const task = '请生成第8集'
  const note = '字幕和配乐也补上，配乐轻一点'
  const active = state(task)
  expect(state(note, active)).toBe(active)
  expect(actionState(state(task + '，' + note)).grant).toMatchObject({ first: 8, last: 8 })
  expect(actionState(state(note)).grant).toBeNull()
  expect(actionState(state(task + '，' + note + '，等我确认才能下单')).grant).toBeNull()
})

it('scoped paid action replaces one explicitly retired episode, not a report subject or a constrained grant', () => {
  const order = '第8集先搁置，这次请生成第9集'
  const active = state('生成第8集')
  const change = '第8集先不做，改成第9集的P1和第9集的P2出片，这批最多6元'
  const switched = state(change, active)
  expect(switched.boundary).toBeUndefined()
  expect(switched.evidence?.missing).toEqual(['relation'])
  const restored = paidVideoIntent.stateSchema.parse(JSON.parse(JSON.stringify(switched)))
  expect(actionState(restored).grant).toMatchObject({ only: [9], actionOnly: true })
  expect(actionState(restored).boundary?.slices).toEqual([{ episode: 9, unit: 'pack', include: [1, 2], exclude: [] }])
  expect(actionBudget(restored, directory, operator.id)?.limit).toBe(600)
  expect(actionState(state('继续', state('暂停', restored))).grant).toBeNull()
  expect(actionState(state(change, state('麻烦把第八集P2送去生成视频，这批上限3元'))).grant).toBeNull()
  expect(actionState(state('请给第11集的 P2 一起做成视频')).boundary?.slices[0]?.include).toEqual([2])
  expect(actionState(state(order, active)).grant).toMatchObject({ first: 9, last: 9, only: [9] })
  expect(actionState(state('请把第9集做成视频，做完告诉我第8集缺什么资产', active)).grant).toBeNull()
  expect(actionState(state(order, state('生成第8集P2'))).grant).toBeNull()
  expect(actionState(state(order, state('生成第8集，本集上限6元'))).grant).toBeNull()
})

it('rejects a damaged project authorization directory during read-only validation', async () => {
  const root = await ledger()
  await writeFile(join(root, 'video-intent-projects'), 'damaged ledger')
  await expect(assertPaidVideoIntent(ctx, projection(permanent), operator, board, root, undefined, false))
    .rejects.toThrow('无法读取项目制作授权目录')
})

it('accepts an explicit immediate action, not a held, malformed or contradictory one', () => {
  expect(state('不要只准备，直接生成第8集第2包').grant).toMatchObject({ first: 8, last: 8, pack: 2 })
  for (const phrase of ['不要仅准备', '仅准备，等我确认再生成第8集', '生成第8集第2给我看看',
    '生成第8集P2，授权额度0元', '生成第8集P2，授权额度5元，授权额度10元',
    '生成项目0的EP8-P2（分镜卡123），按原预览与指纹提交',
    '生成项目900000123的EP8-P2到P4（分镜卡123），按原预览与指纹提交']) {
    expect(state(phrase).grant, phrase).toBeNull()
  }
  const scoped = state('生成第8集P2，费用上限2.10元')
  const exact = '生成项目900000123的EP8-P2（分镜卡123），按原预览与指纹提交'
  expect(state(exact, state(exact)).grant).toMatchObject({ frozen: { storyboardId: 123 } })
  expect(state('生成第8集P2', state(exact)).grant).toMatchObject({ frozen: { storyboardId: 123 } })
  for (const phrase of ['换成P3生成', '生成第8集P3']) {
    const switched = state(phrase, state(exact))
    expect(switched).toMatchObject({ projectId: 900000123, grant: { first: 8, last: 8, pack: 3 } })
    expect(switched.grant).not.toHaveProperty('frozen')
    expect(switched).toStrictEqual(JSON.parse(JSON.stringify(switched)))
  }
  expect(state(exact.replace('900000123', '900000124'), state(exact)).grant).toBeNull()
  expect(state('生成第8集P3', scoped).grant).toMatchObject({ first: 8, pack: 3, maxCents: 210 })
  expect(state('生成第8集P2，费用上限10元', scoped).grant).toMatchObject({ maxCents: 210 })
})

it('does not turn a missing pre-upgrade marker, wrong fingerprint or unknown charge into payment', async () => {
  const root = await ledger()
  const original = state('生成项目900000123的EP8-P2（分镜卡123），按原预览与指纹提交')
  const check = (order: State, target: VideoPaymentTarget) => assertPaidVideoIntent(ctx, projection(order), operator, target, root)
  captureEpisodeContext(root, operator.id, original)
  await expect(check(original, board)).rejects.toThrow('原预览')
  const preparing = state('仅准备')
  preparedVideoRecorder(ctx, projection(preparing), operator, root, new Set())?.(board)
  await expect(check(original, board)).rejects.toThrow('原预览')
  const fresh = state('生成项目900000123的EP8-P2（分镜卡123），按原预览与指纹提交')
  captureEpisodeContext(root, operator.id, fresh)
  await expect(check(fresh, { ...board, key: 'other' })).rejects.toThrow('指纹已变')
  await expect(check(fresh, board)).resolves.toBeUndefined()
  await expect(check(state('生成第8集'), { ...board, replacement: true })).rejects.toThrow('替代卡缺少')
  const capped = state('生成第8集P2，费用上限2元')
  await expect(check(capped, { ...board, reservation: { reason: '', status: 'authorized', reservedCents: 0,
    settledCents: 0, chargedUnit: 'CNY' } })).rejects.toThrow('无法核实')
})

it('keeps a file reference a proposal only; the immutable file must precede its operator message', async () => {
  const root = await ledger(), folder = await ledger()
  const request = (name = 'cards.json', count = 2) => state('在项目 900000123 按 ' + name + ' 提交这'
    + String(count) + '张，模型2.5/480p，上限19.90元', blank(folder))
  const initial = request()
  expect(initial.grant).toBeNull()
  expect(initial.clarify).toMatchObject({ filtered: { manifest: 'cards.json', modelId: 'doubao-seedance-2.5', maxCents: 1990 } })
  for (const invalid of [request('../cards.json'), request('cards.json', 0), request('file.json', 101)]) {
    expect(invalid.clarify).toBe(false)
  }
  const questions = new Context()
  const ask = vi.fn()
  questions.provide('userQuestions', { ask })
  const proposed = [1, 2].map(card => ({ ...board, storyboardId: card, projectDir: folder, key: String(card), estimatedCents: 100,
    model: { modelId: 'doubao-seedance-2.5', resolution: '480p' } }))
  for (const keys of [['1'], ['1', '1'], ['1', '3']]) {
    await writeFile(join(folder, 'cards.json'), JSON.stringify({ video_previews: keys.map(key => ({ idempotency_key: key })) }))
    const current = request()
    captureEpisodeContext(root, operator.id, current)
    await expect(confirmImplicitVideoTargets(questions, projection(current), operator, proposed,
      new AbortController().signal, root)).rejects.toThrow('清单')
  }
  const invalid = request('directory.json')
  await mkdir(join(folder, 'directory.json'))
  captureEpisodeContext(root, operator.id, invalid)
  expect(ask).not.toHaveBeenCalled()
})

it('accepts a new named pack after pausing a narrowed pack, never the old episode grant', async () => {
  const root = await ledger()
  const first = state('生成第8集')
  const narrowed = state('只生成第8集P1', first)
  const pause = paidVideoIntent.stateSchema.parse(state('暂停', narrowed))
  for (const text of ['继续', '继续生成第8集P2', '生成第8集', '生成第8集P1', '生成第8集第2镜', '只做P2',
    '如果可以就生成第8集P2', '生成第8集P2吗？', '生成第8集P2，先别提交']) {
    expect(actionState(state(text, pause)).grant, text).toBeNull()
  }
  for (const previous of [state('暂停', first), state('暂停第8集', narrowed), state('全部暂停', narrowed)]) {
    expect(actionState(state('生成第8集P2', previous)).grant).toBeNull()
  }
  const renewed = state('生成第8集P2', pause)
  expect(renewed.grantId).toBe(renewed.messageId)
  expect(renewed.grantId).not.toBe(first.grantId)
  const check = (pack: number) => assertPaidVideoIntent(ctx, projection(renewed), operator, { ...board, pack }, root)
  await expect(check(2)).resolves.toBeUndefined()
  await expect(check(1)).rejects.toThrow()
  await expect(check(3)).rejects.toThrow()
})

it('carries one live pack across a switch but not a pause, other episode or ambiguous target', () => {
  const plain = state('生成第8集P1')
  const repeated = state('换成P1生成', plain)
  expect(repeated.grant).toMatchObject({ first: 8, last: 8, pack: 1 })
  expect(repeated.grantId).toBe(plain.grantId)
  expect(repeated.projectId).toBe(plain.projectId)
  for (const phrase of ['换 EP08-P02', '换成P2生成', '改成 P02']) {
    const changed = state(phrase, plain)
    expect(changed.grant).toMatchObject({ first: 8, last: 8, pack: 2, packOrderId: changed.messageId })
    expect(changed).toStrictEqual(JSON.parse(JSON.stringify(changed)))
    expect(changed.grantId).toBe(plain.grantId)
    for (const previous of [state('暂停', plain), state('生成第8集'), state('生成第7到第8集')]) {
      expect(state(phrase, previous).grant).toBeNull()
    }
  }
  for (const phrase of ['换 EP9-P2', '改成P2和P3', '换成P2吗？', '换成P0', '改成P2先别生成']) {
    expect(state(phrase, plain).grant).toBeNull()
  }
})

const repair = '生成第8集第2镜。用已冻结的修音预览，仅提交分镜卡123这一笔约¥13的返工，核对第8集总额在¥100内。'
  + '受理后复验「指定对白」原声。其他镜头和第9–15集只读，复用原单。'
function repairOperator(parts: string[]) {
  const owner = agentFixture('repair-feedback')
  const event = owner.session.append('user/message', createUserMessage({ source: { kind: 'user' },
    content: parts.map(text => ({ type: 'text', text })) }), { surfaceOp: 'append' })
  return { owner, current: paidVideoIntent.apply(blank(directory), event) }
}

it('keeps a plain wording check within the last episode and never promotes a question into a grant', () => {
  const previous = state('生成第30集')
  const current = state('生成第31集', previous)
  for (const question of ['这样可以吗', '这样发可以了吗？', '这么说能识别吗？', '进度呢', '进度怎么样了']) {
    expect(state(question, current)).toBe(current)
    expect(state(question).grant).toBeNull()
  }
  for (const restriction of ['这样可以吗？先不提交', '等我确认', '暂停', '只预览', '不用提交了，我手动了', '这样可以吗？改成32集']) {
    expect(state(restriction, current).grant).toBeNull()
  }
  expect(state('生成第32集', current).grant).toMatchObject({ first: 32, last: 32 })
  expect(state('这样可以吗', state('停止', current)).grant).toBeNull()
  const card = state('提交分镜卡123')
  expect(state('这样可以吗', card)).toBe(card)
})

it('keeps only the original payment scope across neutral clauses, not mixed or unknown instructions', () => {
  const current = state('暂停第30集', state('生成第30-31集'))
  expect(current.grant).toMatchObject({ first: 30, last: 31 })
  expect(current.excluded).toEqual([30])
  for (const text of ['我这样说可以吗？谢谢', '这样行不行', '这样可以吗～', '请问，能正常提交吗？',
    '你收到没', '到哪一步了', '现在怎么样了', '还有多久', '好', '收到', 'How is it going? Thanks!',
    'Is this okay?', '進度怎麼樣了？', 'これでいいですか？', '不打断，目前进度如何？']) {
    expect(state(text, current), text).toBe(current)
    expect(state(text).grant).toBeNull()
    expect(state(text, state('暂停', current)).grant).toBeNull()
  }
  for (const text of ['？', '谢谢，等我确认', '收到。先暂停', '还有多久？只预览', 'Is this okay? Stop!',
    'これでいいですか？中止', '進度如何？不要提交', '好，改预算', '请换个项目', 'Stop?', '好，改第32集']) {
    expect(state('继续', state(text, current)).grant, text).toBeNull()
  }
  expect(paidVideoIntent.apply(current, input(['收到', '停止'])).grant).toBeNull()
})

it('pins one project under concurrent requests and refuses a later rebind', async () => {
  const root = await ledger()
  const current = projection(state('生成第8集'))
  const pay = (target: VideoPaymentTarget) => assertPaidVideoIntent(ctx, current, operator, target, root)
  await Promise.all(Array.from({ length: 8 }, () => pay(board)))
  await expect(pay({ ...board, scriptId: 123 })).rejects.toThrow('项目绑定已改变')
})

it('stops paid work after history loss until a fresh user order, preserving the working directory', async () => {
  const held = paidVideoIntent.onHistoryLoss(state('生成第8集'), blank())
  expect(held).toMatchObject({ human: true, interrupted: true, grant: null, grantId: null, clarify: false })
  for (const current of [held, state('继续', held)]) {
    await expect(assertPaidVideoIntent(ctx, projection(current), operator, board, directory)).rejects.toThrow('已停止沿用')
  }
  const next = state('生成第9集', held)
  expect(next.grant).toMatchObject({ first: 9, last: 9 })
  expect(next.cwd).toBe(held.cwd)
})

it('refuses an older coherent log and cache after a live stop or narrowing even on a fresh reader', async () => {
  const root = await ledger()
  const first = state('生成第8集')
  const replay = () => projection(paidVideoIntent.stateSchema.parse(JSON.parse(JSON.stringify(first))))
  const old = () => assertPaidVideoIntent(ctx, replay(), operator, board, root)
  recordVideoInstruction(root, operator.id, first)
  await expect(old()).resolves.toBeUndefined()
  const narrower = state('只生成第8集P1', first)
  recordVideoInstruction(root, operator.id, narrower)
  await expect(old()).rejects.toThrow('更新的制作指令')
  const pause = state('暂停', narrower)
  recordVideoInstruction(root, operator.id, pause)
  await expect(old()).rejects.toThrow('更新的制作指令')
  const renewed = state('生成第8集P2', pause)
  recordVideoInstruction(root, operator.id, renewed)
  await expect(assertPaidVideoIntent(ctx, projection(renewed), operator, board, root)).resolves.toBeUndefined()
  await expect(old()).rejects.toThrow('更新的制作指令')
  recordVideoInstruction(root, operator.id, blank(directory))
  await expect(assertPaidVideoIntent(ctx, projection(renewed), operator, board, root)).rejects.toThrow('更新的制作指令')
  await expect(assertPaidVideoIntent(ctx, projection(blank(directory)), operator, board, root)).rejects.toThrow('更新的制作指令')
})

it('explains an interrupted order without allowing a generic continuation to revive it', async () => {
  const held = state('继续', state('请等我确认后再操作', state('生成第8集')))
  await expect(assertPaidVideoIntent(ctx, projection(held), operator, board, directory)).rejects.toThrow('已停止沿用')
  const next = state('生成第9集', held)
  expect(next.interrupted).toBe(false)
  expect(next.grant).toMatchObject({ first: 9, last: 9 })
})

it('distinguishes duplicate projects in standard folders without searching arbitrary descendants', async () => {
  const parent = await ledger(), root = await ledger()
  const selected = join('short-drama', 'projects', 'series')
  const child = join('projects', 'series')
  const other = join('notes', 'series')
  for (const name of [selected, child, other]) {
    await mkdir(join(parent, name), { recursive: true })
    await writeFile(join(parent, name, 'project_config.json'), JSON.stringify({ jubian_script_id: board.scriptId }))
  }
  const current = state('生成第8集', blank(parent))
  captureEpisodeContext(root, operator.id, current)
  const choose = vi.fn(async (options: string[]) => options.find(label => label.startsWith(selected)))
  const pay = (name: string) => assertPaidVideoIntent(ctx, projection(current), operator,
    { ...board, projectDir: join(parent, name) }, root, undefined, true, undefined, choose)
  await expect(pay(other)).rejects.toThrow('项目目录')
  await pay(selected)
  expect(choose.mock.calls[0]?.[0]).toHaveLength(2)
  await expect(pay(child)).rejects.toThrow('未选择当前项目')
  await writeFile(join(parent, 'short-drama', 'project_config.json'), JSON.stringify({ jubian_script_id: 99 }))
  await expect(pay(selected)).rejects.toThrow('项目目录')
  expect(choose).toHaveBeenCalledOnce()
})

it('excludes linked project containers and unrelated nested directories', async () => {
  const parent = await ledger(), root = await ledger(), external = await ledger()
  const projectDir = join(external, 'series')
  await mkdir(projectDir)
  await writeFile(join(projectDir, 'project_config.json'), JSON.stringify({ jubian_script_id: board.scriptId }))
  await symlink(external, join(parent, 'short-drama'), 'junction')
  const current = state('生成第8集', blank(parent))
  captureEpisodeContext(root, operator.id, current)
  await expect(assertPaidVideoIntent(ctx, projection(current), operator, { ...board, projectDir }, root)).rejects.toThrow('项目目录')
})

it('reads emphatic single-episode generation without treating a count or a condition as an order', () => {
  for (const text of ['你接着把212集这一集生成完', '把第212集这一集生成一下', '先把第212集做完，后面等我说',
    '你先生成第212集，别生成后面的', '请接着生成第212集', '接着把第212集生成出来']) {
    expect(state(text).grant, text).toEqual({ kind: 'episodes', first: 212, last: 212, pack: null })
  }
  for (const text of ['生成212集', '第212集生成完了吗', '第212集这一集先改分镜', '别把212集这一集生成出来',
    '第212集处理完了吗', '先生成第212集，等我确认', '生成第212集，后面等我说，先不要提交',
    '生成第1到10集这一集', '生成第2集、第4集这一集', '生成第2集这一集、第3集']) {
    expect(state(text).grant, text).toBeNull()
  }
})

it('narrows a continuing production without turning an unrelated request into permission', async () => {
  const root = await ledger()
  const prior = state('生成第6到10集')
  for (const text of ['你接着把8集这一集处理完', '请把第八集处理完吧', '继续把EP8处理好', '第8集继续完成']) {
    const resumed = state(text, prior)
    expect(resumed.grantId).toBe(prior.grantId)
    await assertPaidVideoIntent(ctx, projection(resumed), operator, board, root)
    await expect(assertPaidVideoIntent(ctx, projection(resumed), operator, { ...board, episode: 9 }, root)).rejects.toThrow()
    expect(state(text).grant).toBeNull()
    expect(state(text, state('暂停', prior)).grant).toBeNull()
  }
  const hold = state('接着把第8集处理完', state('暂停第8集', prior))
  await expect(assertPaidVideoIntent(ctx, projection(hold), operator, board, root)).rejects.toThrow()
  for (const text of ['把8集处理完', '把第8集处理完？', '只做预览', '接着把第8集处理完，先别提交', '第0集处理完']) {
    expect(state(text, prior).grant).toBeNull()
  }
})

it('requires a single explicit, scoped answer for finishing an episode in a registered project', async () => {
  const parent = await ledger(), root = await ledger(), projectDir = await ledger()
  const config = join(projectDir, 'project_config.json')
  await writeFile(config, JSON.stringify({ jubian_script_id: board.scriptId }))
  const current = state('你接着把212集这一集处理完', blank(parent))
  expect(current).toMatchObject({ grant: null, clarify: { first: 212, last: 212, continuation: true } })
  captureEpisodeContext(root, operator.id, current, [projectDir])
  const target = { ...board, projectDir, episode: 212 }
  const ui = new Context(), proposed = new WeakMap<Agent['session'], string>()
  const ask = vi.fn(async () => ({ answers: [{ selected: ['提交以上分镜生成视频（计费）'] }] }))
  ui.provide('userQuestions', { ask })
  const reader = projection(current)
  const offer = (targets: VideoPaymentTarget[], folder?: string) =>
    confirmImplicitVideoTargets(ui, reader, operator, targets, new AbortController().signal, folder, proposed)
  await expect(offer([target])).resolves.toBeUndefined()
  await expect(offer([target, { ...target, projectDir: parent }], root)).resolves.toBeUndefined()
  await expect(offer([{ ...target, episode: 213 }], root)).resolves.toBeUndefined()
  await expect(offer([{ ...target, retryId: 123 }], root)).resolves.toBeUndefined()
  await expect(assertPaidVideoIntent(ui, reader, operator, target, root)).rejects.toThrow()
  expect(ask).not.toHaveBeenCalled()
  const approvals = await Promise.all([offer([target], root), offer([target], root)])
  const approved = approvals.find(Boolean)
  expect(ask).toHaveBeenCalledOnce()
  expect(approved?.projectDir).toBe(projectDir)
  await assertPaidVideoIntent(ui, reader, operator, target, root, approved)
  for (const changed of [{ scriptId: 4 }, { key: 'other' }, { episode: 213 }, { projectDir: directory }]) {
    await expect(assertPaidVideoIntent(ui, reader, operator, { ...target, ...changed }, root, approved)).rejects.toThrow()
  }
  await writeFile(config, JSON.stringify({ jubian_script_id: 4 }))
  await expect(assertPaidVideoIntent(ui, reader, operator, target, root, approved)).rejects.toThrow()
})

it('pins registered external workspaces only after an explicit choice and keeps the range', async () => {
  const parent = await ledger(), root = await ledger(), projectDir = await ledger()
  await writeFile(join(projectDir, 'project_config.json'), JSON.stringify({ jubian_script_id: board.scriptId }))
  const current = state('生成 EP8–EP10', blank(parent))
  captureEpisodeContext(root, operator.id, current, [projectDir])
  const choose = vi.fn(async (labels: string[]) => labels[0])
  const pay = (episode: number, persist = true) => assertPaidVideoIntent(ctx, projection(current), operator,
    { ...board, projectDir, episode }, root, undefined, persist, undefined, choose)
  await expect(pay(8, false)).rejects.toThrow('确认本次项目')
  await expect(pay(7)).rejects.toThrow()
  expect(choose).not.toHaveBeenCalled()
  await pay(8)
  await pay(10)
  await expect(pay(11)).rejects.toThrow()
  expect(choose).toHaveBeenCalledOnce()
})

it('only offers a verified external project to an eligible workspace and never trusts a moved receipt', async () => {
  const parent = await ledger(), projectDir = await ledger()
  await writeFile(join(projectDir, 'project_config.json'), JSON.stringify({ jubian_script_id: board.scriptId }))
  const current = state('提交 EP8', blank(parent))
  for (const paths of [['relative'], [directory], [parent]]) {
    const root = await ledger()
    captureEpisodeContext(root, operator.id, current, paths)
    const pay = () => assertPaidVideoIntent(ctx, projection(current), operator, { ...board, projectDir }, root)
    await expect(pay()).rejects.toThrow(paths.includes(parent) ? '确认本次项目' : '项目目录')
    if (paths.includes(parent)) {
      const folder = join(root, 'video-episode-contexts')
      const file = (await readdir(folder))[0]!
      await writeFile(join(folder, file.replace(/\.roots$/u, '.children')), JSON.stringify([{ path: projectDir, script: board.scriptId }]))
      await expect(pay()).rejects.toThrow('项目目录')
    }
  }
})

it('bounds a multi-line handover by directory, project, provider and both EP endpoints', async () => {
  const parent = await ledger(), root = await ledger(), projectDir = join(parent, '工作流')
  await mkdir(projectDir)
  await writeFile(join(projectDir, 'project_config.json'), JSON.stringify({ jubian_script_id: board.scriptId }))
  const brief = ['在这个项目里无人值守做完整部剧：' + projectDir, '剧变项目 900000123《测试剧》，只做 EP17–EP33。',
    '先读项目里的 交接单-HANDOVER.md，按里面的要求继续：', 'EP17 四张卡（1/2/3/4）已备好预览，直接提交生成；',
    '然后 EP18、EP19 补 prepare_video 后提交；再继续 EP20 起往后做。',
    '生成用 example / demo / 480p / 9:16 / genType 3（参考图）。'].join('\r\n')
  expect(state(brief.split('\r\n').slice(0, 2).join('\n')).grant).toBeNull()
  expect(state(brief.replace('剧变项目', '示例')).grant).toBeNull()
  const current = state(brief, blank(parent))
  captureEpisodeContext(root, operator.id, current)
  const pay = (episode: number, platformId = 'demo') => assertPaidVideoIntent(ctx, projection(current), operator,
    { ...board, projectDir, episode, model: { modelId: 'example', resolution: '480p', platformId } }, root)
  await pay(17)
  await pay(33)
  await expect(pay(16)).rejects.toThrow()
  await expect(pay(34)).rejects.toThrow()
  await expect(pay(17, 'other')).rejects.toThrow()
  for (const invalid of [brief + '\n先不要提交', brief.replace('EP20', 'EP34'), brief.replace('EP33', 'EP0'),
    brief.replace('直接提交生成', '仅预览'), brief.replace('900000123', '0'), '只做 EP8–EP2']) {
    expect(state(invalid).grant).toBeNull()
  }
})

it('pins direct children when the human speaks, not when the model later selects a preview', async () => {
  const parent = await ledger(), root = await ledger()
  await writeFile(join(parent, 'notes.txt'), 'work')
  captureEpisodeContext(root, operator.id, state('生成第8集', blank(parent)))
  const projectDir = join(parent, 'season')
  await mkdir(projectDir)
  const config = join(projectDir, 'project_config.json')
  const write = (script: number) => writeFile(config, JSON.stringify({ jubian_script_id: script }))
  await write(board.scriptId)
  const vague = state('改好的四张卡生成视频', blank(parent))
  captureEpisodeContext(root, operator.id, vague)
  expect(await readdir(root)).toEqual([])
  const initial = state('生成第8集', blank(parent))
  captureEpisodeContext(root, operator.id, initial)
  const pay = (target = projectDir) => assertPaidVideoIntent(ctx, projection(initial), operator, { ...board, projectDir: target }, root)
  await expect(pay()).resolves.toBeUndefined()
  await expect(pay(parent)).rejects.toThrow('项目目录')
  const sibling = join(parent, 'new')
  await mkdir(sibling)
  await writeFile(join(sibling, 'project_config.json'), JSON.stringify({ jubian_script_id: board.scriptId }))
  await expect(pay(sibling)).rejects.toThrow('项目目录')
  await write(board.scriptId + 1)
  await expect(pay()).rejects.toThrow('项目目录')
  await rm(config)
  await expect(pay()).rejects.toThrow('项目目录')
  await mkdir(config)
  await expect(pay()).rejects.toThrow('项目目录')
  const damaged = state('生成第8集', blank(parent))
  captureEpisodeContext(root, operator.id, damaged)
  await expect(assertPaidVideoIntent(ctx, projection(damaged), operator, { ...board, projectDir: sibling }, root))
    .rejects.toThrow('项目目录')
})

it('serializes competing choices and refuses an unreadable project selection', async () => {
  const parent = await ledger(), root = await ledger()
  const projectDir = join(parent, 'first')
  for (const path of [projectDir, join(parent, 'other')]) {
    await mkdir(path)
    await writeFile(join(path, 'project_config.json'), JSON.stringify({ jubian_script_id: board.scriptId }))
  }
  const initial = state('提交分镜卡123', blank(parent))
  captureEpisodeContext(root, operator.id, initial)
  const choose = vi.fn(async () => 'first · ' + String(board.scriptId))
  const pay = (path: string) => assertPaidVideoIntent(ctx, projection(initial), operator, { ...board, projectDir: path },
    root, undefined, true, new AbortController().signal, choose)
  await Promise.all([pay(projectDir), pay(projectDir)])
  expect(choose).toHaveBeenCalledOnce()
  await expect(pay(join(parent, 'other'))).rejects.toThrow('未选择当前项目')
  const folder = join(root, 'video-episode-contexts')
  const receipt = join(folder, (await readdir(folder)).find(name => name.endsWith('.selection'))!)
  await rm(receipt)
  await mkdir(receipt)
  await expect(pay(projectDir)).rejects.toThrow('项目目录')
})

it('does not follow a replaced child directory or apply a selection after a stop', async () => {
  const parent = await ledger(), root = await ledger()
  const projectDir = join(parent, 'first'), sibling = join(parent, 'second')
  for (const path of [projectDir, sibling]) {
    await mkdir(path)
    await writeFile(join(path, 'project_config.json'), JSON.stringify({ jubian_script_id: board.scriptId }))
  }
  const initial = state('生成第8集', blank(parent))
  captureEpisodeContext(root, operator.id, initial)
  let live = initial
  const choose = async () => {
    live = state('停止', initial)
    return 'first · ' + String(board.scriptId)
  }
  await expect(assertPaidVideoIntent(ctx, { stateOf: () => live }, operator, { ...board, projectDir },
    root, undefined, true, new AbortController().signal, choose)).rejects.toThrow('没有覆盖')
  await rm(projectDir, { recursive: true })
  await symlink(sibling, projectDir, 'junction')
  await expect(assertPaidVideoIntent(ctx, projection(initial), operator, { ...board, projectDir }, root)).rejects.toThrow('项目目录')
})

it('declines automatic selection in oversized workspaces', async () => {
  const parent = await ledger(), root = await ledger()
  const projectDir = join(parent, 'first')
  await mkdir(projectDir)
  await writeFile(join(projectDir, 'project_config.json'), JSON.stringify({ jubian_script_id: board.scriptId }))
  for (let index = 0; index < 256; index++) await writeFile(join(parent, String(index)), '')
  const initial = state('生成第8集', blank(parent))
  captureEpisodeContext(root, operator.id, initial)
  await expect(assertPaidVideoIntent(ctx, projection(initial), operator, { ...board, projectDir }, root)).rejects.toThrow('项目目录')
})

it('refuses an otherwise covered episode when the turn was stopped', async () => {
  const { owner, current } = repairOperator(['生成第8集'])
  const signal = AbortSignal.abort(new Error('operator stopped'))
  await expect(assertPaidVideoIntent(ctx, projection(current), owner, board, await ledger(), undefined, true, signal))
    .rejects.toThrow('operator stopped')
})

it('explains observed repair fields while keeping compound payment and all confirmation evidence ungranted', async () => {
  const { owner, current } = repairOperator([repair])
  const read = (target = board) => compoundRepairScopeFeedback(ctx, projection(current), owner, target)
  expect(current).toMatchObject({ grant: null, clarify: false })
  expect(read()).toMatchObject({ kind: 'compound_repair_needs_review', grants_approval: false,
    requested: { episode: 8, pack: 2, storyboard_id: 123, approximate_cost_cny: '13', episode_total_limit_cny: '100' },
    supplied_preview: { matches_requested_target: true, idempotency_key: 'p2' },
    confirmation: { status: 'not_requested' } })
  const withoutPack = { ...board }
  delete withoutPack.pack
  for (const target of [{ ...board, storyboardId: 124 }, { ...board, episode: 9 }, { ...board, pack: 3 }, withoutPack]) {
    const feedback = read(target)
    expect(feedback).toMatchObject({ supplied_preview: { matches_requested_target: false } })
    expect(feedback?.required_evidence).toContain('requested_target_match')
  }
  const root = await ledger()
  await expect(assertPaidVideoIntent(ctx, projection(current), owner, board, root)).rejects.toThrow('第8集第2镜')
  const ask = vi.fn(), host = new Context()
  host.provide('userQuestions', { ask })
  await expect(confirmImplicitVideoTargets(host, projection(current), owner, [board], new AbortController().signal))
    .resolves.toBeUndefined()
  expect(ask).not.toHaveBeenCalled()
})

it('keeps compound submit errors specific for mismatched previews and unresolved budget language', async () => {
  for (const [text, target, explanation] of [
    [repair, { ...board, pack: 3 }, '与原话不一致'],
    ['生成第8集第2镜。仅提交分镜卡123。核对第8集总额在100美元内。', board, '币种及费用口径尚未核实'],
    ['生成第8集第2镜。仅提交分镜卡123。', board, '当前未请求、未签发该确认'],
  ] as const) {
    const { owner, current } = repairOperator([text])
    await expect(assertPaidVideoIntent(ctx, projection(current), owner, target, await ledger())).rejects.toThrow(explanation)
    expect(current).toMatchObject({ grant: null, clarify: false })
  }
})

it.each([
  ['约13美元', '第8集总额在100美元内'], ['约¥13万', '第8集总额在¥100万内'],
  ['约¥13.001', '第8集总额在¥100.005内'], ['约¥99999999999999999999', '第8集总额在¥99999999999999999999内'],
  ['约¥13USD', '第8集总额在¥100USD内'],
  ['约¥1,300', '第8集总额在¥2,000内'], ['约¥1 ,300', '第8集总额上限¥2 ,000'],
])('does not invent CNY values for unsupported repair amounts %s / %s', (approximate, budget) => {
  const { owner, current } = repairOperator([`生成第8集第2镜。仅提交分镜卡123这一笔${approximate}的返工，核对${budget}。`])
  const feedback = compoundRepairScopeFeedback(ctx, projection(current), owner, board)
  expect(feedback).toBeDefined()
  expect(feedback?.requested).not.toHaveProperty('approximate_cost_cny')
  expect(feedback?.requested).not.toHaveProperty('episode_total_limit_cny')
  expect(feedback?.required_evidence).toContain('episode_total_cost_basis')
  expect(current.grant).toBeNull()
})

it('reads only direct CNY conditions and never treats quoted acceptance dialogue as a budget', () => {
  const { owner, current } = repairOperator(['生成第8集第2镜。只提交分镜卡123这一笔约13元的返工，核对第8集总额在100元以内。'
    + '复验「约999元」和“第8集总额在¥900内”这两句原声。'])
  expect(compoundRepairScopeFeedback(ctx, projection(current), owner, board)?.requested)
    .toMatchObject({ approximate_cost_cny: '13', episode_total_limit_cny: '100' })
  const quoted = repairOperator(['生成第8集第2镜。仅提交分镜卡123。复验「约13元」和“第8集总额在¥100内”这两句原声。'])
  const feedback = compoundRepairScopeFeedback(ctx, projection(quoted.current), quoted.owner, board)
  expect(feedback?.requested).not.toHaveProperty('approximate_cost_cny')
  expect(feedback?.requested).not.toHaveProperty('episode_total_limit_cny')
  expect(feedback?.required_evidence).toEqual(['original_preview_and_compound_scope_approval'])
})

it.each([
  '请分析这条引用：生成第8集第2镜。仅提交分镜卡123。', '生成第8集第2镜。仅提交分镜卡123，可以吗？',
  '生成第8集第2镜。仅提交分镜卡123。取消提交。', '生成第8集第2镜。仅提交分镜卡123。只预览。',
  '生成第8集第2镜。仅提交分镜卡123。不要生成。', '生成第8集第2镜。仅提交分镜卡123。第8集只读。',
  '生成第8集第2镜。仅提交分镜卡123。也生成第9集。', '生成第8集第2镜。仅提交分镜卡123和分镜卡124。',
  '生成第8集第2镜。仅提交分镜卡123。核对第9集总额在¥100内。',
])('does not offer a specialized compound confirmation for a question, cancellation or conflict: %s', async (text) => {
  const { owner, current } = repairOperator([text])
  expect(compoundRepairScopeFeedback(ctx, projection(current), owner, board)).toBeUndefined()
  expect(current.grant).toBeNull()
  await expect(assertPaidVideoIntent(ctx, projection(current), owner, board, await ledger())).rejects.toThrow('没有覆盖')
})

it('keeps missing message, owner, preview and project evidence on the existing denial path', () => {
  const { owner, current } = repairOperator([repair])
  expect(compoundRepairScopeFeedback(ctx, undefined, owner, board)).toBeUndefined()
  expect(compoundRepairScopeFeedback(ctx, projection(current), undefined, board)).toBeUndefined()
  const withoutKey = { ...board }, withoutCard = { ...board }
  delete withoutKey.key
  delete withoutCard.storyboardId
  for (const target of [withoutKey, withoutCard, { ...board, projectDir: tmpdir() }]) {
    expect(compoundRepairScopeFeedback(ctx, projection(current), owner, target)).toBeUndefined()
  }
  for (const change of [{ cwd: null }, { human: false }, { messageId: 'not-in-session' }]) {
    expect(compoundRepairScopeFeedback(ctx, projection({ ...current, ...change }), owner, board)).toBeUndefined()
  }
  const split = repairOperator([repair, 'another text block'])
  expect(compoundRepairScopeFeedback(ctx, projection(split.current), split.owner, board)).toBeUndefined()
  const pending = agentFixture('pending-repair', undefined, undefined, 'user')
  expect(compoundRepairScopeFeedback(ctx, projection(current), pending, board)).toBeUndefined()
  for (const text of ['生成第8集第2镜', '提交分镜卡123。仅提交分镜卡123。', '生成第8至9集。仅提交分镜卡123。',
    '生成第8集。仅提交分镜卡123。', '修复预览', '生成第8集第2镜。没有指定卡。',
    '生成第8集第2镜。仅提交分镜卡0。', '生成第8集第2镜。仅提交分镜卡999999999999999999999。',
    '生成第8集第2镜。查看分镜卡123。', '生成第8集第2镜。仅提交分镜卡123。核对第8集总额在¥100内，核对第8集总额在¥90内。']) {
    const other = repairOperator([text])
    expect(compoundRepairScopeFeedback(ctx, projection(other.current), other.owner, board), text).toBeUndefined()
  }
})

it('requires an explicit positive serial delivery clause within the already authorized brief', () => {
  const brief = (clause: string) => '按顺序完成《裴总，你女儿长了乌鸦嘴》第11至15集，使用剧变项目7241。'
    + `实际付费生成已经授权。按已定稿剧本制作，${clause}。现在开始。`
  const grant = { kind: 'episodes', first: 11, last: 15, pack: null }
  for (const clause of ['每集正式交付后再做下一集', '每集正式交付后，再做下一集', '逐集验收通过后再继续', '逐集验收通过后，再继续']) {
    expect(state(brief(clause)).grant, clause).toEqual({ ...grant, serialDelivery: true })
  }
  for (const clause of ['每集候选完成归档后做下一集', '每集候选成片归档完成后，再做下一集']) {
    expect(state(brief(clause)).grant, clause).toEqual({ ...grant, serialDelivery: 'candidate' })
  }
  for (const clause of ['按集制作', '各集可并行生成', '不要求每集正式交付后再做下一集',
    '不用逐集验收通过后再继续', '原话是“建议，每集正式交付后再做下一集，评估中”',
    '“逐集验收通过后再继续”', '把「若有要求，逐集交付，届时再执行」写入说明', '参照《先讨论，逐集交付，后续复盘》',
    '不要求每集候选完成归档后做下一集', '用户之前说“每集候选完成归档后做下一集”']) {
    expect(state(brief(clause)).grant, clause).toEqual(grant)
  }
  for (const clause of ['按11、12、13、14逐集交付', '按11、13、12、14、15逐集交付']) {
    expect(state(brief(clause)).grant, clause).toBeNull()
  }
})

it('replays the EP12–15 instruction and advances only through correlated current candidate stages', async () => {
  const production = '请启动一个无人值守制作任务。按顺序完成《候选串行测试剧》第12至15集，剧变项目900000123。'
    + '实际付费生成已经授权。沿用已批准的额度，先复用原卡、声线和已受理原单。'
    + '每集把待验成片放进隔离工作区视频目录对应的01_可交付视频，另存同版剪映草稿和回执。'
    + '每集候选完成归档后做下一集，四集全部归档后由用户逐一验收。保留待听审记录，实际有缺陷就继续处理或登记具体原因。'
    + '第11集保留既有候选及试验证据，第12至15集以外只读。现在开始。'
  const root = await ledger(), context = new Context()
  const run = agentFixture('candidate-run')
  const events: SessionEvent[] = [input([production], 1)]
  const nextSeq = () => SessionSeq(events.length + 1)
  const proof = (episode: number, project = directory) => {
    const archived = join(project, '视频', `第${episode}集`)
    return { project, receipt: join(archived, '成片与草稿回执.json'), draft: join(archived, '02_剪映草稿', '同版草稿'),
      video: join(archived, '01_可交付视频', `第${episode}集.mp4`), sha256: 'a'.repeat(64) }
  }
  const stage = (episode: number, project = directory, mode: 'failed' | 'unpaired' | 'ok' | 'nested' = 'ok') => {
    const callId = ToolCallId(`stage-${nextSeq()}`)
    const args = { method: 'stage_delivery', project, episode }
    const { project: archiveProject, ...delivery } = proof(episode, project)
    const content = [{ type: 'text' as const, text: JSON.stringify({ method: args.method, project: archiveProject,
      episode: String(episode), ok: true, delivery_package: { ...delivery, status: 'candidate' } }) }]
    if (mode === 'nested') {
      const ids = { rootCallId: ToolCallId('stage-batch'), parentCallId: ToolCallId('stage-batch'), subCallId: callId }
      const data = { ...ids, name: 'drama_render', arguments: args }
      events.push({ type: 'tool/ptc-dispatch-start', seq: nextSeq(), time: 1, data })
      events.push({ type: 'tool/ptc-dispatch', seq: nextSeq(), time: 1, data: { ...data, isError: false, content } })
      return
    }
    if (mode !== 'unpaired') events.push({ type: 'tool/call', seq: nextSeq(), time: 1,
      data: { callId, name: 'drama_render', arguments: JSON.stringify(args), turn: 1, step: 1 } })
    events.push({ type: 'tool/result', seq: nextSeq(), time: 1, surfaceOp: 'append',
      data: { turn: 1, step: 1, message: createToolResultMessage({ callId, isError: mode === 'failed',
        content }) } })
  }
  const replay = () => events.reduce<State>((current, event) => paidVideoIntent.apply(current, event), blank(directory))
  const check = (episode: number, actor = run) => assertPaidVideoIntent(context, projection(replay()), actor,
    { ...board, episode }, root)
  let damaged: number | undefined
  context.on('jubian/verify-serial-video-delivery', async ({ episode, file, archive }) => {
    const expected = proof(episode)
    return episode !== damaged && file === expected.video && archive?.project === expected.project
      && archive.draft === expected.draft && archive.receipt === expected.receipt && archive.sha256 === expected.sha256
      ? true : undefined
  })
  expect(replay().grant).toMatchObject({ first: 12, last: 15, serialDelivery: 'candidate' })
  await expect(check(12)).resolves.toBeUndefined()
  await expect(check(15)).rejects.toThrow('第12集')
  await expect(check(16)).rejects.toThrow('没有覆盖')
  const sequence = nextSeq()
  events.push({ type: 'deliverables/presented', seq: sequence, time: 1,
    data: { turn: 1, callId: ToolCallId('a-presentation-alone'), files: [{ path: proof(12).video }] } })
  stage(12, directory, 'unpaired')
  stage(12, directory, 'failed')
  stage(12, join(directory, 'other-project'))
  await expect(check(13)).rejects.toThrow('第12集')
  for (const episode of [12, 13, 14]) {
    stage(episode, directory, episode === 13 ? 'nested' : 'ok')
    await expect(check(episode + 1, agentFixture(`restore-${episode}`))).resolves.toBeUndefined()
    if (episode < 14) await expect(check(15)).rejects.toThrow(`第${episode + 1}集`)
  }
  stage(12)
  await expect(check(15)).resolves.toBeUndefined()
  const projected = replay(), original = projected.serialPresentations['12']
  if (!original?.archive) throw Error('Expected the first work product to have native archive evidence')
  const archive = original.archive
  const checkChangedProof = (item: State['serialPresentations'][string]) => assertPaidVideoIntent(
    context, projection({ ...projected, serialPresentations: { ...projected.serialPresentations, '12': item } }),
    run, { ...board, episode: 15 }, root)
  await expect(checkChangedProof({ file: original.file, seq: original.seq })).rejects.toThrow('第12集')
  for (const difference of [{ sha256: 'b'.repeat(64) }, { draft: join(directory, 'other-draft') },
    { receipt: join(directory, 'other-receipt.json') }, { project: join(directory, 'other-project') }]) {
    await expect(checkChangedProof({ ...original, archive: { ...archive, ...difference } })).rejects.toThrow('第12集')
  }
  damaged = 12
  await expect(check(15)).rejects.toThrow(/第12集.*核对本集已归档成片.*stage_delivery/u)
  damaged = undefined
  await expect(check(15, agentFixture('candidate-new-unread', undefined, undefined, 'user'))).rejects.toThrow('没有覆盖')
  stage(15)
  await expect(check(15)).rejects.toThrow('候选已全部归档')
})

it('rejects malformed and mismatched archive events without producing candidate evidence', () => {
  const initial = state('按顺序完成《测试剧》第12至15集，剧变项目900000123。实际付费生成已经授权。每集候选完成归档后做下一集。现在开始。')
  expect(initial.grant).toMatchObject({ serialDelivery: 'candidate' })
  const callId = ToolCallId('stage-candidate')
  const args = { method: 'stage_delivery', project: directory, episode: 12 }
  const proof = { method: 'stage_delivery', ok: true, project: directory, episode: '12',
    delivery_package: { status: 'candidate', video: 'clip.mp4', draft: 'draft', receipt: 'receipt.json', sha256: 'a'.repeat(64) } }
  const start = (text: string): SessionEvent => ({ type: 'tool/call', seq: SessionSeq(1), time: 1,
    data: { callId, name: 'drama_render', arguments: text, turn: 1, step: 1 } })
  const text = (value: string) => ({ type: 'text' as const, text: value })
  type Content = ReturnType<typeof createToolResultMessage>['content']
  const result = (content: Content): SessionEvent => ({ type: 'tool/result', seq: SessionSeq(2), time: 2,
    surfaceOp: 'append', data: { turn: 1, step: 1, message: createToolResultMessage({ callId, isError: false, content }) } })
  for (const malformed of ['{broken-json', ' '.repeat(256 * 1024 + 1), JSON.stringify({ ...args, method: 'verify' }),
    JSON.stringify({ ...args, episode: 11 }), JSON.stringify({ ...args, episode: 16 })]) {
    expect(paidVideoIntent.apply(initial, start(malformed))).toBe(initial)
  }
  const active = paidVideoIntent.apply(initial, start(JSON.stringify(args)))
  for (const content of [[], [text('{not-json')], [text(JSON.stringify({ ...proof, ok: false }))],
    [text(JSON.stringify({ ...proof, episode: '13' }))], [text(JSON.stringify(proof)), text('unexpected addition')]]) {
    const settled = paidVideoIntent.apply(active, result(content))
    expect(settled.serialPresentations).toEqual({})
    expect(settled.candidateStageCalls).toEqual({})
  }

  const parentCallId = ToolCallId('run-code')
  const dispatch = { rootCallId: parentCallId, parentCallId, subCallId: callId, name: 'drama_render', arguments: args }
  const nestedStart: SessionEvent = { type: 'tool/ptc-dispatch-start', seq: SessionSeq(1), time: 1, data: dispatch }
  const nestedActive = paidVideoIntent.apply(initial, nestedStart)
  for (const patch of [{ isError: true }, { arguments: { ...args, method: 'verify' } }, { arguments: { ...args, episode: 13 } },
    { arguments: { ...args, project: join(directory, 'other-project') } }, { subCallId: ToolCallId('another-subcall') }]) {
    const settled = paidVideoIntent.apply(nestedActive, { type: 'tool/ptc-dispatch', seq: SessionSeq(2), time: 2,
      data: { ...dispatch, isError: false, content: [text(JSON.stringify(proof))], ...patch } })
    expect(settled.serialPresentations).toEqual({})
  }
})

it('holds a live serial brief at the first episode without a verified in-order delivery', async () => {
  const root = await ledger()
  const production = '按顺序完成《裴总，你女儿长了乌鸦嘴》第11至15集，使用剧变项目7241。实际付费生成已经授权。'
    + '走当前隔离工作区的原生制作工具，按11、12、13、14、15逐集交付。现在开始。'
  const context = new Context()
  const file = (episode: number) => join(directory, '视频', `第${episode}集`, '01_可交付视频', `第${episode}集.mp4`)
  const present = (episode: number, seq: number): SessionEvent => ({
    type: 'deliverables/presented', seq: SessionSeq(seq), time: seq,
    data: { turn: 1, callId: ToolCallId(`delivery-${seq}`), files: [{ path: file(episode) }] },
  })
  const events = [input([production], 1), present(12, 2), present(11, 3)]
  const replay = (through: number) => events.slice(0, through).reduce<State>((current, event) =>
    paidVideoIntent.apply(current, event), blank(directory))
  const check = (episode: number, projected: State, actor = operator) => assertPaidVideoIntent(
    context, projection(projected), actor, { ...board, scriptId: 7241, episode }, root)
  const active = replay(1)
  const unrelatedPresentation: SessionEvent = { type: 'deliverables/presented', seq: SessionSeq(2), time: 2,
    data: { turn: 1, callId: ToolCallId('unrelated-delivery'),
      files: [{ path: file(16) }, { path: join(directory, '临时视频', '第11集.mp4') }] } }
  expect(paidVideoIntent.apply(active, unrelatedPresentation)).toBe(active)
  await expect(check(11, replay(1))).resolves.toBeUndefined()
  await expect(check(12, replay(1))).rejects.toThrow('第11集')
  await expect(check(12, replay(3))).rejects.toThrow('第11集')
  const verified = vi.fn(async (request: { episode: number; file: string }) =>
    request.episode === 11 && request.file === file(11) ? true as const : undefined)
  context.on('jubian/verify-serial-video-delivery', verified)
  await expect(check(12, replay(3), agentFixture('restored-owner'))).resolves.toBeUndefined()
  await expect(check(13, replay(3))).rejects.toThrow('第12集')
  expect(verified.mock.calls.every(([request]) => request.episode === 11)).toBe(true)
  await expect(check(15, state(production.replace('，按11、12、13、14、15逐集交付', '，五集可并行交付')))).resolves.toBeUndefined()
})

it('rejects a new paid submit once every authorized episode has been verified and delivered', async () => {
  const root = await ledger(), context = new Context(), actor = agentFixture('completed-serial-owner')
  const production = '按顺序完成《测试剧》第11至11集，使用剧变项目7241。实际付费生成已经授权。逐集交付。现在开始。'
  const active = paidVideoIntent.apply(blank(directory), input([production], 1))
  const target = { ...board, scriptId: 7241, episode: 11 }
  await expect(assertPaidVideoIntent(context, projection(active), actor, target, root)).resolves.toBeUndefined()

  const path = join(directory, '视频', '第11集', '01_可交付视频', '第11集.mp4')
  const delivered = paidVideoIntent.apply(active, {
    type: 'deliverables/presented', seq: SessionSeq(2), time: 2,
    data: { turn: 1, callId: ToolCallId('delivery-final'), files: [{ path }] },
  })
  context.on('jubian/verify-serial-video-delivery', async ({ episode, file }) => episode === 11 && file === path ? true : undefined)
  await expect(assertPaidVideoIntent(context, projection(delivered), actor, target, root)).rejects.toThrow('正式交付完毕')
})

it('keeps the verified serial prefix when an earlier episode is presented again', async () => {
  const root = await ledger(), context = new Context(), actor = agentFixture('serial-representation-owner')
  const production = '按顺序完成《测试剧》第11至15集，使用剧变项目7241。实际付费生成已经授权。逐集交付。现在开始。'
  let current = paidVideoIntent.apply(blank(directory), input([production], 1))
  expect(state('暂停', current).grant).toBeNull()
  function present(episode: number, seq: number) {
    const path = join(directory, '视频', `第${episode}集`, '01_可交付视频', `第${episode}集.mp4`)
    current = paidVideoIntent.apply(current, {
      type: 'deliverables/presented', seq: SessionSeq(seq), time: seq,
      data: { turn: 1, callId: ToolCallId(`delivery-${seq}`), files: [{ path }] },
    })
  }
  const check = (episode: number) => assertPaidVideoIntent(
    context, projection(current), actor, { ...board, scriptId: 7241, episode }, root)
  let earlierStillValid = true
  context.on('jubian/verify-serial-video-delivery', async ({ episode }) => episode !== 11 || earlierStillValid ? true : undefined)
  present(11, 2)
  await expect(check(12)).resolves.toBeUndefined()
  present(12, 3)
  await expect(check(13)).resolves.toBeUndefined()
  present(11, 4)
  await expect(check(13)).resolves.toBeUndefined()
  earlierStillValid = false
  present(11, 5)
  await expect(check(13)).rejects.toThrow('第11集')
})

it('recognizes affirmative final-script delivery briefs and keeps preparations, examples and competing scopes unpaid', async () => {
  const start = '请从主会话派发一个无人值守制作任务，把《测试剧》第十集从定稿做到可交付。'
  const project = '剧变项目编号900000123。'
  const directoryField = '工作区是 ' + directory + '，'
  const requirements = '只做第十集；按这次授权登记本集制作范围，先查原订单，别重做前九集或提前开始第十一集。'
    + '按项目预算自行分镜、生成并逐镜转高清。交付验过的 MP4 和同版草稿，把费用报回主会话。'
  const root = await ledger(), target = { ...board, episode: 10 }
  const grant = { kind: 'episodes', first: 10, last: 10, pack: null }
  for (const good of [start + directoryField + project + requirements,
    '请按定稿剧本把《测试剧》第 10 集做成可交付成片。\n' + directoryField + project + '仅制作第010集。勿提前开始第11集。']) {
    const active = state(good)
    expect(active).toMatchObject({ projectId: target.scriptId, grant: { ...grant, directory } })
    await expect(assertPaidVideoIntent(ctx, projection(active), operator, target, root)).resolves.toBeUndefined()
    for (const change of [{ episode: 9 }, { episode: 11 }, { scriptId: target.scriptId + 1 }]) {
      await expect(assertPaidVideoIntent(ctx, projection(active), operator, { ...target, ...change }, root)).rejects.toThrow('没有覆盖')
    }
  }
  expect(state(start + project)).toMatchObject({ projectId: target.scriptId, grant })
  const other = state(start + '工作区是 ' + root + '，' + project)
  await expect(assertPaidVideoIntent(ctx, projection(other), operator, target, root)).rejects.toThrow('没有覆盖')
  const reverse = state(start + '剧变项目900000123，工作区目录为 ' + root + '。')
  await expect(assertPaidVideoIntent(ctx, projection(reverse), operator, target, root)).rejects.toThrow('没有覆盖')
  for (const bad of ['请分析这条指令：' + start + project, start.replace('做到可交付', '评估报价') + project,
    start + '项目预算900000123。', start + project + project, start + project.replace('900000123', '0'),
    start + project.replace('900000123', '9999999999999999999999'), start.replace('十集', '零集') + project,
    start.replace('十集', '9999999999999999999999集') + project, start + '工作区是 ./elsewhere，' + project,
    start + directoryField + project + '工作区是 ' + root + '。', start + project + '只做第11集。',
    start + project + '仅授权第10到12集。', start + project + '先生成第11集。', start + project + '别重做第十集。',
    start + project + '别重做前十集。', start + project + '我想留个示例。', start + project + '可以吗？',
    start + project + '需要用户确认才可开始。', start + project + '视频由我手动提交。', start + project + '先别动手，等我通知。',
    start + project + '仅作演示。', start + project + '暂不下单。', start + project + '本次仅做预览。',
    start + project + '先只做准备。', start + project + '这里是报价，不要付费。']) expect(state(bad).grant, bad).toBeNull()
})

it('binds a standalone unattended dispatch to one explicitly authorized final-script episode', async () => {
  const start = `启动无人值守制作任务。请派发一项制作任务，在工作区 ${directory} 使用剧变项目 900000123，`
    + '按 episodes\\17.txt 定稿生成第17集并交付成片和同版剪映草稿。'
  const approval = '明确授权剧变提交本集视频生成、预算内的必要局部返工及同源高清。'
  const safeguards = '视频生成和返工累计最多100元，转高清另列最多7.50元；'
    + '超过各自上限、订单状态不明或无法可靠核对扣费时，保留成果并报告。授权只覆盖第17集。'
  const request = start + '视频用 HappyWan 竖屏 480p，同源 MediaKit 云 1080p。' + approval + safeguards
  const active = state(request), root = await ledger(), target = { ...board, episode: 17 }
  expect(active).toMatchObject({ projectId: target.scriptId, grant: { kind: 'episodes', first: 17, last: 17, pack: null, directory } })
  await expect(assertPaidVideoIntent(ctx, projection(active), operator, target, root)).resolves.toBeUndefined()
  for (const change of [{ episode: 16 }, { episode: 18 }, { projectDir: root }, { scriptId: target.scriptId + 1 }]) {
    await expect(assertPaidVideoIntent(ctx, projection(active), operator, { ...target, ...change }, root)).rejects.toThrow('没有覆盖')
  }
  const windowsDirectory = String.raw`D:\Muse\试拍，样例`
  expect(state(request.replace(directory, windowsDirectory)).grant).toMatchObject({ directory: windowsDirectory })
  const named = '把《测试剧》第17集从定稿剧本做成可交付成片。剧变项目 900000123。' + safeguards
  for (const heading of ['启动无人值守制作任务：', '请从主会话派发一个无人值守制作任务：']) {
    expect(state(heading + named)).toMatchObject({ projectId: target.scriptId, grant: { kind: 'episodes', first: 17, last: 17, pack: null } })
    expect(state(heading + named + '只看报价。').grant).toBeNull()
    expect(state(heading + named + '暂不下单。').grant).toBeNull()
    expect(state(heading + named + '剧变项目 900000124。').grant).toBeNull()
  }

  for (const bad of [
    request.replace(approval, ''), request.replace(approval, `“${approval}”`), '请分析以下示例。' + request,
    request.replace('episodes\\17.txt', 'episodes/18.txt'), request.replace('episodes\\17.txt', 'episodes/../17.txt'),
    request.replace(directory, './other'), request.replace('900000123', '0'), request.replace('900000123', '9007199254740999'),
    request + '剧变项目900000124。', request + `工作区：${root}。`, request + '随后生成第18集。',
    request + '本次仅做预览。', request + '仅给出报价。', request + '先不要付费。', request + '待我批准后再下单。',
    request + '这次订单状态不明或无法可靠核对扣费时，禁止提交。',
  ]) expect(state(bad, active).grant, bad).toBeNull()
})

it('preserves exact prepared receipts through a project alias and refuses a different or missing directory', async () => {
  const root = await ledger(), actual = join(root, 'project'), alias = join(root, 'alias'), other = join(root, 'other')
  await mkdir(actual)
  await mkdir(other)
  await symlink(actual, alias, 'junction')
  const original = state('只预览', blank(alias)), target = { ...board, projectDir: actual }
  preparedVideoRecorder(ctx, projection(original), operator, root, new Set())?.(target)
  const ready = state('pre好的可以提交开始跑了', original)
  const pay = (projectDir: string) => assertPaidVideoIntent(ctx, projection(ready), operator, { ...target, projectDir }, root)
  await expect(pay(actual)).resolves.toBeUndefined()
  await expect(pay(other)).rejects.toThrow('没有覆盖')
  await rm(actual, { recursive: true })
  await expect(pay(alias)).rejects.toThrow('没有覆盖')
})

it.each([
  ['生成第11集，只做第2个分包', 2],
  ['先生成第11集P1，剩下的等通知', 1],
  ['把第十一集的第二个视频包做出来，其他的先别动', 2],
  ['第十一集，先把第三包生成出来', 3],
] as const)('applies the restrictive part of the user request before offering or sending %s', async (text, selected) => {
  const current = state(text)
  const root = await ledger()
  captureEpisodeContext(root, operator.id, current)
  const restored = paidVideoIntent.stateSchema.parse(JSON.parse(JSON.stringify(current)))
  const packs = [1, 2, 3].map(pack => ({ ...board, episode: 11, pack, storyboardId: 1100 + pack, key: 'pack-' + String(pack) }))
  for (const target of packs) {
    expect(canOfferPreview(restored, target)).toBe(false)
    const result = assertPaidVideoIntent(ctx, projection(restored), operator, target, root)
    if (target.pack === selected) await expect(result).resolves.toBeUndefined()
    else await expect(result).rejects.toThrow()
  }
  await expect(assertPaidVideoIntent(ctx, projection(restored), operator, { ...board, pack: selected }, root)).rejects.toThrow()
})

it('keeps a spoken project ceiling through status checks, restart and a narrower selection', () => {
  const current = state('生成第11集，最多3块')
  expect(current.grant).toMatchObject({ first: 11, last: 11, maxCents: 300 })
  expect(current.clarify).toBe(false)
  const restored = paidVideoIntent.stateSchema.parse(JSON.parse(JSON.stringify(current)))
  const narrower = state('只生成第11集P2', state('进度怎么样？', restored))
  expect(narrower.grant).toMatchObject({ pack: 2, maxCents: 300 })
  expect(state('生成第11集，最多三块钱').grant).toMatchObject({ maxCents: 300 })
  expect(state('生成第11集，预算上限2.05元').grant).toMatchObject({ maxCents: 205 })
})

it('keeps a current-episode ceiling separate from project exposure through restart and narrowing', () => {
  const original = state('生成第11集，本集最多6元')
  expect(original.grant).toMatchObject({ first: 11, last: 11, pack: null, episodeBudgetCents: 600 })
  expect(original.grant).not.toHaveProperty('maxCents')
  expect(canOfferPreview(original, { ...board, episode: 11 })).toBe(false)
  const restored = paidVideoIntent.stateSchema.parse(JSON.parse(JSON.stringify(original)))
  const next = state('生成第11集P2，这集预算上限8元', restored)
  expect(next.grant).toMatchObject({ pack: 2, episodeBudgetCents: 600 })
  expect(state('生成第11集P2，这集最多2.05元', next).grant).toMatchObject({ episodeBudgetCents: 205 })
  expect(state('生成第11集，本集最多6元', state('生成第11集，最多3元')).grant)
    .toMatchObject({ maxCents: 300, episodeBudgetCents: 600 })
  expect(state('生成第11集，使用 demo-video / 720p 设置，这集最多6元').grant)
    .toMatchObject({ episodeBudgetCents: 600, model: { modelId: 'demo-video', resolution: '720p' } })
  expect(state('生成第11集，这集预算6元').grant).toMatchObject({ episodeBudgetCents: 600 })
  expect(state('生成第11集，本批最多6元', restored).grant).toBeNull()
})

it('does not guess a batch, project or episode from a conflicting scoped ceiling', () => {
  for (const text of ['生成第11集，本批最多6元', '生成第11至12集，这集最多6元', '生成第11集，本集最多0元',
    '生成第11集，本集最多6元，这集最多8元', '生成第11集，本集最多6元，最多8元', '生成第11集，最多6元，这集最多8元',
    '生成第11集，本集最多6美元', '生成第11集，这集最多6元可以吗？', '这集最多6元', '生成第11集第2镜，本集最多6元',
    '生成第11、11集，本集最多6元']) {
    const current = state(text)
    expect(current.grant, text).toBeNull()
    expect(canOfferPreview(current, { ...board, episode: 11, pack: 1 }), text).toBe(false)
  }
})

it('never drops unresolved quantity, cost, conflicting targets or conditions into a whole-episode proposal', () => {
  for (const text of ['生成第11集，只做第2个分包和第3个分包', '生成第11集，最多3块半', '生成第11集，最多0块',
    '生成第11集，最多3块，最多5块', '生成第11集，只做第0个分包', '生成第11集P2，只做第1个分包',
    '生成第11集，最多9007199254740992块', '生成第11集，仅第2个分包，先别提交', '生成第11集，最多3块可以吗？']) {
    const current = state(text)
    expect(current.grant, text).toBeNull()
    expect(canOfferPreview(current, { ...board, episode: 11, pack: 1 }), text).toBe(false)
  }
})

it('intersects explicit positive and negative selections without filling a missing middle or reviving exclusions', () => {
  for (const text of ['第11集只生成P1和P3，跳过P2。', '生成第11集P1到P3，排除P2', 'EP11：P1、P3生成视频，P2先别动']) {
    const current = state(text)
    expect(current.grant, text).toMatchObject({ first: 11, last: 11, pack: { first: 1, last: 3, only: [1, 3] } })
    expect(state('只做第11集P2', current).grant).toBeNull()
    expect(state('只做第11集P1至P3', current).grant).toBeNull()
  }
  expect(state('生成第11集，P1和P3都不要做，只生成P2。').grant).toMatchObject({ first: 11, pack: 2 })
  const conflict = state('生成第4、6、9集，跳过第6集')
  expect(conflict.grant).toBeNull()
  expect(conflict.clarify).toMatchObject({ first: 4, last: 9, only: [4, 9] })
  expect(canOfferPreview(conflict, { ...board, episode: 6 })).toBe(false)
  expect(canOfferPreview(conflict, { ...board, episode: 9 })).toBe(true)
  for (const text of ['第11集P1和P3先别生成', '第11集只生成P1和P3，别的看情况', '第11集只做P1或P3',
    '生成第11集，排除第二个镜头', '生成第3、5集，排除3、5集', '请生成第11集，除开中间那包',
    '生成第11集，最多三块，暂时先别扣钱', '第11集只生成P1和P3，再来第12集', '生成第11集P3到P1，跳过P2']) {
    const current = state(text)
    expect(current.grant, text).toBeNull()
    expect(current.clarify, text).toBe(false)
  }
})

it('combines a concrete billing action, an unambiguous pack and an exact cumulative ceiling independent of clause order', () => {
  for (const text of ['麻烦你，第十二集第2段视频包，现在下单生成视频，允许扣费，合计上限是二元。',
    '总共不能超过200分，EP12的P2直接付费生成视频！', '立刻给第12集第二包出视频，累计别超2.00块钱']) {
    expect(state(text).grant, text).toMatchObject({ first: 12, last: 12, pack: 2, maxCents: 200 })
  }
})

it('requires a matching shot label and a single version-bound selection, not a colliding pack number', async () => {
  const root = await ledger()
  const current = state('只生成第11集第1镜')
  const target = { ...board, episode: 11, storyboardId: 1101, key: 'shot-1', pack: 1, estimatedCents: 200 }
  const labelled = { ...target, shotLabel: 1, shotProof: 'candidate' as const }
  expect(canOfferPreview(current, { ...target, shotLabel: 1 })).toBe(false)
  expect(canOfferPreview({ ...current, projectId: target.scriptId + 1 }, labelled)).toBe(false)
  captureEpisodeContext(root, operator.id, current)
  const ui = new Context()
  const ask = vi.fn(async () => ({ answers: [{ selected: ['提交以上分镜生成视频（计费）'] }] }))
  ui.provide('userQuestions', { ask })
  const book = new JubianLedger({ root, defaultLimitCents: () => 300 })
  const check = (targets: VideoPaymentTarget[]) => confirmImplicitVideoTargets(ui, projection(current), operator, targets,
    new AbortController().signal, root, undefined, book)
  await expect(assertPaidVideoIntent(ctx, projection(current), operator, target, root)).rejects.toThrow()
  await expect(check([target])).resolves.toBeUndefined()
  await expect(check([{ ...labelled, shotLabel: 2 }])).resolves.toBeUndefined()
  await expect(check([{ ...labelled, episode: 12 }])).resolves.toBeUndefined()
  await expect(check([labelled, { ...labelled, storyboardId: 1111, key: 'version-2' }])).rejects.toThrow()
  await expect(check([{ ...labelled, estimatedCents: 400 }])).rejects.toThrow('差额')
  expect(ask).not.toHaveBeenCalled()
  const approval = await check([labelled])
  expect(approval).toBeDefined()
  await expect(check([labelled])).resolves.toEqual(approval)
  expect(ask).toHaveBeenCalledOnce()
  await expect(assertPaidVideoIntent(ctx, projection(current), operator, labelled, root, approval)).resolves.toBeUndefined()
  await expect(assertPaidVideoIntent(ctx, projection(current), operator, target, root, approval)).rejects.toThrow()
  await expect(assertPaidVideoIntent(ctx, projection(current), operator, { ...labelled, key: 'changed' }, root, approval)).rejects.toThrow()
  await expect(assertPaidVideoIntent(ctx, projection(state('暂停', current)), operator, labelled, root, approval)).rejects.toThrow()
})

it('never presents a whole episode as the answer to an unresolved unit, a correction or a hold', () => {
  const initial = state('生成第12集P1')
  for (const text of ['第11集那包做一下。', '第12集里那个空镜，马上生成', '行了，第12集其他包先搁着']) {
    const pending = state(text, initial)
    expect(pending.grant, text).toBeNull()
    for (const episode of [11, 12]) {
      expect(canOfferPreview(pending, { ...board, episode }), text).toBe(false)
    }
  }
  const review = state('生成第4、6、9集，跳过第6集')
  expect(canOfferPreview(review, { ...board, episode: 4 })).toBe(true)
  expect(canOfferPreview(state('暂停第4集', review), { ...board, episode: 4 })).toBe(false)
  expect(state('生成第4、6、9集，跳过第6集', initial).clarify).toBe(false)
  expect(state('生成第11集P1、P1').grant).toBeNull()
  expect(state('第11集只生成首包和P3，排除P2').grant).toMatchObject({ pack: { only: [1, 3] } })
})

it('narrows sparse and ordinal selections without filling gaps or confusing units', async () => {
  const previous = state('生成第11集P1到P4')
  const sparse = state('第11集只生成P1和P3，跳过P2', previous)
  expect(sparse.grant).toMatchObject({ pack: { only: [1, 3] } })
  expect(state('只生成第11集P1和P4，跳过P3', sparse).grant).toBeNull()
  expect(state('生成第11集P1', state('生成第11集第2个分镜')).grant).toMatchObject({ pack: 1, ordinal: false })
  const target = { ...board, episode: 11, pack: 1, reservation: { status: 'authorized' as const, reason: '',
    settledCents: 0, reservedCents: 0, chargedUnit: 'CNY', chargedAmount: '2.00' } }
  const root = await ledger()
  const submit = (fields: Partial<VideoPaymentTarget>) =>
    assertPaidVideoIntent(ctx, projection(sparse), operator, { ...target, ...fields }, root)
  for (const reservedPacks of [undefined, [1], [1, 2], [1, 1]]) {
    await expect(submit(reservedPacks ? { reservedPacks } : {})).rejects.toThrow('离散分包')
  }
  const identity = { projectDir: directory, scriptId: board.scriptId, episode: 11 }
  expect(await hasCurrentPreview(root, operator.id, identity)).toBe(false)
  expect(await hasCurrentPreview(root, operator.id, { ...identity, storyboardId: 123 })).toBe(false)
  expect(await hasCurrentPreview(root, operator.id, board)).toBe(false)
})

it('carries the shot guard through narrowing, exclusions, immutable model and original preview constraints', async () => {
  const narrowed = state('只生成第8集第2镜', state('生成第8集'))
  const target = { ...board, shotProof: 'candidate' as const }
  const scope = narrowed.grant
  if (scope?.kind !== 'episodes') throw new Error('expected episode grant')
  expect(canOfferPreview(narrowed, target)).toBe(true)
  expect(canOfferPreview(state('暂停第8集', narrowed), target)).toBe(false)
  expect(canOfferPreview(narrowed, { ...target, episode: null })).toBe(false)
  expect(canOfferPreview({ ...narrowed, grant: null }, target)).toBe(false)
  expect(canOfferPreview({ ...narrowed, grant: { ...scope, pack: 1 } }, target)).toBe(false)
  expect(canOfferPreview({ ...narrowed, grant: { ...scope, directory: tmpdir() } }, target)).toBe(false)
  const frozen = { scriptId: board.scriptId, storyboardId: 123, requestId: 'test' }
  const model = { modelId: 'demo', resolution: '480p', platformId: 'a' }
  const restricted = { ...narrowed, grant: { ...scope, model, frozen } }
  expect(canOfferPreview(restricted, { ...target, model })).toBe(true)
  expect(canOfferPreview(restricted, { ...target, storyboardId: 124 })).toBe(false)
  expect(canOfferPreview(restricted, { ...target, scriptId: 1 })).toBe(false)
  expect(canOfferPreview(restricted, target)).toBe(false)
  expect(canOfferPreview(restricted, { ...target, model: { ...model, resolution: '720p' } })).toBe(false)
  expect(canOfferPreview(restricted, { ...target, model: { ...model, platformId: 'b' } })).toBe(false)
  const root = await ledger()
  const pay = (fields: Partial<VideoPaymentTarget>) =>
    assertPaidVideoIntent(ctx, projection(narrowed), operator, { ...target, shotProof: 'single', ...fields }, root)
  await expect(pay({})).rejects.toThrow()
  await expect(pay({ shotLabel: 1 })).rejects.toThrow()
})

it('prevents an incomplete episode subset from reaching the paid question', async () => {
  const root = await ledger()
  const current = state('生成第4、6、9集，跳过第6集')
  const ui = new Context()
  const ask = vi.fn(async () => ({ answers: [{ selected: ['提交以上分镜生成视频（计费）'] }] }))
  ui.provide('userQuestions', { ask })
  const book = new JubianLedger({ root, defaultLimitCents: () => 400 })
  const review = (targets: VideoPaymentTarget[], signal = new AbortController().signal) =>
    confirmImplicitVideoTargets(ui, projection(current), operator, targets, signal, root, undefined, book)
  const first = { ...board, episode: 4, estimatedCents: 100 }
  const second = { ...first, episode: 9, storyboardId: 456, key: 'later' }
  await expect(review([first])).rejects.toThrow('收齐候选')
  expect(ask).not.toHaveBeenCalled()
  const approval = await review([first, second])
  expect(approval?.keys.size).toBe(2)
  await expect(review([first, { ...second, estimatedCents: 101 }])).rejects.toThrow('范围已变化')
  expect(ask).toHaveBeenCalledOnce()
})

it('stops when a hold arrives during the price lookup and respects an earlier negative decision after restart', async () => {
  const root = await ledger()
  const current = state('改好的1张卡生成视频')
  const ui = new Context()
  const ask = vi.fn(async () => ({ answers: [{ selected: ['仅保留预览'] }] }))
  ui.provide('userQuestions', { ask })
  const book = new JubianLedger({ root, defaultLimitCents: () => 400 })
  const signal = new AbortController().signal
  const preview = { ...board, estimatedCents: 100 }
  const stopped = state('暂停', current)
  const changing = { stateOf: vi.fn().mockReturnValueOnce(current).mockReturnValueOnce(current)
    .mockReturnValueOnce(current).mockReturnValue(stopped) }
  const confirm = (reader: ReturnType<typeof projection>) => confirmImplicitVideoTargets(ui, reader, operator, [preview],
    signal, root, undefined, book)
  await expect(confirm(changing)).rejects.toThrow('未批准')
  expect(ask).not.toHaveBeenCalled()
  await expect(confirm(projection(current))).rejects.toThrow('选择保留')
  const [file] = (await readdir(join(root, 'video-intent-batches'))).filter(name => name.endsWith('.json'))
  if (!file) throw new Error('missing confirmation receipt')
  const receipt = join(root, 'video-intent-batches', file)
  await writeFile(receipt, JSON.stringify({ approved: true, scriptId: board.scriptId + 1, estimates: {} }))
  await expect(confirm(projection(current))).rejects.toThrow('范围已变化')
  await writeFile(receipt, JSON.stringify({ approved: true, scriptId: board.scriptId, projectDir: tmpdir(), estimates: {} }))
  await expect(confirm(projection(current))).rejects.toThrow('范围已变化')
  await writeFile(receipt, JSON.stringify({ approved: true, scriptId: board.scriptId, estimates: { older: 100 } }))
  await expect(confirm(projection(current))).rejects.toThrow('范围已变化')
  expect(ask).not.toHaveBeenCalled()
})

it('parses exact operator scopes and rejects invalid episode, pack and record bounds', () => {
  expect(state('请现在将第08集P2生成。').grant).toEqual({ kind: 'episodes', first: 8, last: 8, pack: 2 })
  expect(state('把这部剧全自动做完，从第六集开始，先做五集').grant).toEqual({ kind: 'project', first: 6, last: 10 })
  expect(state('按确定的剧本生成第六至十集并交付').grant).toEqual({ kind: 'project', first: 6, last: 10 })
  expect(state('按定稿剧本制作第 1 至 50 集并交付，先做五集').grant).toEqual({ kind: 'project', first: 1, last: 5 })
  for (const invalid of ['按确认剧本制作第9至8集并交付', '按定稿剧本制作第0至3集并交付', '把这部10000集剧全部做完', '把这部0集剧全部做完', '把这部剧全部做完，试试看',
    '把这部3集剧全部做完，从第6集开始，先做5集', '把这部剧全部做完，从第0集开始，先做3集', '把这部剧全部做完，先做0集']) {
    expect(state(invalid).grant, invalid).toBeNull()
  }
  expect(state('生成第8集第2镜').grant).toEqual({ kind: 'episodes', first: 8, last: 8, pack: 2 })
  expect(state('提交分镜卡#123').grant).toEqual({ kind: 'storyboard', id: 123 })
  expect(state('重试原任务123').grant).toEqual({ kind: 'retry', id: 123 })
  for (const command of ['重试任务0', '重试任务9999999999999999999', '生成第0集', '生成第9999999999999999999集',
    '生成第9至8集', '生成第8至9999999999999999999集', '生成第8集第00镜', '生成第8集P9999999999999999999',
    '生成第8至9集第2镜']) expect(state(command).grant, command).toBeNull()
})

it.each([
  ['直接生成第6-15集', 6, 15], ['生成6-15集', 6, 15], ['帮我把第6集到第15集生成一下', 6, 15],
  ['无人值守生成第1到60集', 1, 60], ['先生成第11集看看效果', 11, 11],
] as const)('honours the operator’s natural episode order %s', (message, first, last) => {
  expect(state(message).grant).toEqual({ kind: 'episodes', first, last, pack: null })
})

it('classifies an observation separately from a pause, amendment or new order', () => {
  const order = state('生成第11集P1')
  for (const question of ['不打断、只询问做到哪里', '我只是想问一下，目前第11集做到哪里了？', '请问下，进度如何？',
    '查进度', '帮我查一下第11集进度', '劳烦核对下，当前第11集做到哪里了？']) {
    expect(state(question, order), question).toEqual(order)
    expect(state(question, state('先别做', order)).grant).toBeNull()
    expect(state(question).grant).toBeNull()
  }
  for (const instruction of ['做到哪里了？停下', '目前进度如何，先不要扣款', '只询问进度，改做第2包', '询问做到哪里；等我回复']) {
    expect(state(instruction, order).grant, instruction).toBeNull()
  }
})

it('rejects spliced numbers, mixed units and selections with no remaining targets', () => {
  for (const text of ['第11集P1生成2', '第11集P1和第2镜生成视频', '第11集生成P1、P2，排除P1和P2',
    '生成第4、9集，排除第4集，跳过第9集', '生成第4、9集，排除第4集，最多3块', '第11集生成P1，跳过第2镜']) {
    expect(state(text).grant, text).toBeNull()
  }
})

it('keeps progress checks neutral across replay and never revives stopped work', async () => {
  const root = await ledger()
  const original = state('暂停第81集', state('继续做80-120集'))
  const pay = (current: State, episode: number) => assertPaidVideoIntent(ctx, projection(current), operator, { ...board, episode }, root)
  for (const text of ['现在做到哪了', '不打断你，问一下进度', '还有几集没做完？', '第80集现在做得怎么样了？', '第121集做得怎么样了']) {
    const current = paidVideoIntent.stateSchema.parse(JSON.parse(JSON.stringify(state(text, original))))
    expect(current).toEqual(original)
    await expect(pay(current, 80)).resolves.toBeUndefined()
    await expect(pay(current, 81)).rejects.toThrow()
    await expect(pay(current, 121)).rejects.toThrow()
    expect(state(text).grant).toBeNull()
    expect(state(text, state('暂停', original)).grant).toBeNull()
  }
  for (const text of ['问一下进度，先停一下', '现在做到哪了？等我确认', '还有几集没做完？只改分镜']) {
    await expect(pay(state(text, original), 80)).rejects.toThrow()
  }
})

it('keeps status questions and delivery notes within an existing grant and honors a mixed stop', () => {
  const current = state('暂停第9集', state('生成第8至10集'))
  for (const text of ['第8集进度怎么样了？', '目前费用是多少？', '花了多少钱？', '预计什么时候做完？',
    '进度、费用和剩余时间分别是多少？', '继续原计划，字幕用白色黑边。', '补充一下，配乐音量调低，其他不变',
    '加上字幕', '成片要高清', '不用转高清', '字幕、高清和配乐也补上']) {
    expect(state(text, current), text).toBe(current)
    expect(state(text).grant).toBeNull()
    expect(state(text, state('取消', current)).grant).toBeNull()
  }
  for (const text of ['加上字幕，暂停', '目前费用是多少？取消', '预计什么时候做完？先不要提交',
    '成片要高清，改成1080p重新生成', '加上字幕，等我确认', '配乐轻一点，另付20元', '暂停？取消第8集']) {
    expect(state('继续', state(text, current)).grant, text).toBeNull()
  }
  expect(state('还要多久？取消第8集', current).excluded).toEqual([9, 8])
  expect(state('加上字幕', state('重试任务123')).grant).toBeNull()
})

it('applies exclusions and ordinal limits inside the original paid brief', async () => {
  const root = await ledger()
  const brief = (limit: string) => state('按顺序完成《测试剧》第8至10集，剧变项目900000123。'
    + limit + '。实际付费生成已经授权。现在开始。')
  for (const text of ['暂停第9集', '取消第9集', '第9集不做', '第9集我自己做', '跳过第9集']) {
    const current = brief(text)
    const check = (episode: number) => assertPaidVideoIntent(ctx, projection(current), operator, { ...board, episode }, root)
    await expect(check(8)).resolves.toBeUndefined()
    await expect(check(9)).rejects.toThrow('排除')
    await expect(check(10)).resolves.toBeUndefined()
  }
  expect(brief('只做第8集，后面的先不要动。每集预算30元').grant)
    .toMatchObject({ first: 8, last: 8, episodeBudgetCents: 3000 })
  expect(brief('本轮仅制作第8至9集').grant).toMatchObject({ first: 8, last: 9 })
  for (const text of ['只做第7集', '只做第8集。只做第9集', '只做第8集第2镜', '暂停', '取消第9至10集',
    '只做第9集。逐集交付', '每集预算0元', '每集预算20元。每集预算30元', '只做第8集？']) {
    expect(brief(text).grant, text).toBeNull()
  }
})

it('intersects relative and explicit selections with the original limits on replay', async () => {
  const project = await ledger(), root = await ledger()
  await writeFile(join(project, 'project_config.json'), JSON.stringify({ jubian_script_id: board.scriptId }))
  const original = state('用 HappyWan 480p 无人值守生成第8至10集，每集预算30元', blank(project))
  captureEpisodeContext(root, operator.id, original)
  const prior = state('暂停第9集', original)
  for (const text of ['只做第8集', '只做前两集', '只做第8至9集', '只做第8、9集', '只做第8集，每集预算50元']) {
    const current = paidVideoIntent.stateSchema.parse(JSON.parse(JSON.stringify(state(text, prior))))
    expect(current.grantId).toBe(original.grantId)
    const check = (episode: number, resolution = '480p') => assertPaidVideoIntent(ctx, projection(current), operator,
      { ...board, projectDir: project, episode, model: { modelId: 'happywan', resolution } }, root)
    await expect(check(8)).resolves.toBe(3000)
    await expect(check(8, '1080p')).rejects.toThrow('画质')
    for (const n of [1, 2, 9, 10, 11]) await expect(check(n)).rejects.toThrow()
  }
  expect(state('只做第8集，每集预算10元', prior).grant).toMatchObject({ episodeBudgetCents: 1000 })
  expect(state('只做前两集', state('连续生成第8至10集')).grant).toMatchObject({ first: 8, last: 9 })
  expect(state('只做前两集', state('提交分镜卡123')).grant).toBeNull()
  expect(state('只做第8集', state('生成第8集P2')).grant).toMatchObject({ pack: 2 })
  expect(state('只做第8集P1', state('生成第8集P2')).grant).toBeNull()
  expect(state('只做第8、9集', state('生成第8、10集')).grant).toMatchObject({ only: [8] })
  expect(state('只做第7至9集', prior).grant).toBeNull()
  expect(state('只做第9集', state('生成第8至10集，逐集交付')).grant).toBeNull()
  const unbound = state('只做第8集', state('生成第8至10集，每集预算30元', blank(project)))
  captureEpisodeContext(root, operator.id, unbound)
  await expect(assertPaidVideoIntent(ctx, projection(unbound), operator, { ...board, projectDir: project }, root))
    .rejects.toThrow('无法核实')
})

it('bounds continuous pack requests and does not turn examples, edits or mixed selections into charges', async () => {
  const root = await ledger()
  for (const text of ['生成第8集P2到P8', '帮我把第八集的第二包至第八包生成视频吧', '请生成 EP08-P02～08',
    '第8集P2—P8直接提交', 'Generate episode 8 P2 through P8', '生成第8集第2到第8包']) {
    const request = state(text)
    expect(request.grant, text).toMatchObject({ first: 8, last: 8, pack: { first: 2, last: 8 } })
    const check = (target: VideoPaymentTarget) => assertPaidVideoIntent(ctx, projection(request), operator, target, root)
    await expect(check(board)).rejects.toThrow('原始记录')
    const unavailable = join(root, 'not-a-directory')
    await writeFile(unavailable, 'unavailable')
    captureEpisodeContext(unavailable, operator.id, request)
    await expect(assertPaidVideoIntent(ctx, projection(request), operator, board, unavailable)).rejects.toThrow('原始记录')
    captureEpisodeContext(root, operator.id, request)
    captureEpisodeContext(root, operator.id, request)
    for (const pack of [2, 4, 8]) await expect(check({ ...board, pack })).resolves.toBeUndefined()
    const missingPack = { ...board }
    delete missingPack.pack
    await expect(check(missingPack)).rejects.toThrow('分包')
    for (const pack of [1, 9]) await expect(check({ ...board, pack })).rejects.toThrow('分包')
    await expect(check({ ...board, retryId: 42 })).rejects.toThrow()
    await expect(check({ ...board, episode: 9 })).rejects.toThrow()
    await expect(check({ ...board, scriptId: 9 })).rejects.toThrow()
  }
  for (const text of ['生成第8集P8到P2', '生成第8集P0到P2', '先预览第8集P2到P8', '生成第8集P2到第9集P3',
    '生成第8集P2到P8吗？', '示例：「生成第8集P2到P8」', '不要生成第8集P2到P8', '第8集P2到P8只改提示词',
    '生成第8集P2到P8，先别付费', '生成第8集P2到P8和P10', '生成第8集P2到P99999999999999999999']) {
    expect(state(text, permanent), text).toMatchObject({ grant: null, clarify: false })
  }
  const old = state('生成第8集P2到P8')
  expect(state('继续生成第8集P3到P7', old).grant).toMatchObject({ pack: { first: 3, last: 7 } })
  expect(state('继续生成第8集P3到P9', old).grant).toBeNull()
  expect(state('只生成第8集P4', old).grant).toMatchObject({ pack: 4 })
  expect(state('生成第8集', old).grant).toMatchObject({ pack: { first: 2, last: 8 } })
  const whole = state('生成第8集全部分包', old)
  captureEpisodeContext(root, operator.id, whole)
  await expect(assertPaidVideoIntent(ctx, projection(whole), operator, { ...board, pack: 1 }, root)).resolves.toBeUndefined()
  await expect(assertPaidVideoIntent(ctx, projection(whole), operator, { ...board, episode: 9 }, root)).rejects.toThrow()
  expect(state('生成第8集整集').grant).toMatchObject({ first: 8, last: 8, pack: null })
  expect(state('生成第8集整集吗？', old).grant).toBeNull()
  expect(state('只做预览', old).grant).toBeNull()
  expect(state('「生成第8集P2到P8」', state('生成第8集，每集预算20元')).clarify).toBe(false)
})

it('replaces rather than accumulates packs while retaining the original project, ceiling and exclusions', async () => {
  const root = await ledger(), project = await ledger()
  await writeFile(join(project, 'project_config.json'), JSON.stringify({ jubian_script_id: board.scriptId }))
  const initial = state('用 HappyWan 480p 生成第8至10集，每集预算30元', blank(project))
  captureEpisodeContext(root, operator.id, initial)
  const prior = state('生成第8集P1', state('暂停第9集', initial))
  const next = state('生成第8集P2', prior)
  captureEpisodeContext(root, operator.id, next)
  const restored = paidVideoIntent.stateSchema.parse(JSON.parse(JSON.stringify(state('进度怎么样了？', next))))
  expect(restored).toMatchObject({ grantId: initial.grantId, excluded: [9], grant: { pack: 2, episodeBudgetCents: 3000 } })
  const check = (pack: number, resolution = '480p') => assertPaidVideoIntent(ctx, projection(restored), operator,
    { ...board, projectDir: project, pack, model: { modelId: 'happywan', resolution } }, root)
  await expect(check(2)).resolves.toEqual(3000)
  await expect(check(2, '720p')).rejects.toThrow()
  await expect(check(1)).rejects.toThrow()
  for (const episode of [1, 8, 39, 83, 111]) {
    const request = (pack: number) => '生成第' + String(episode) + '集P' + String(pack)
    for (let first = 1; first <= 8; first++) {
      const start = state(request(first))
      for (let last = 1; last <= 8; last++) {
        expect(state(request(last), start).grant).toMatchObject({ first: episode, last: episode, pack: last })
        if (first < last) expect(state(request(first) + '到P' + String(last), start).grant)
          .toMatchObject({ first: episode, last: episode, pack: { first, last } })
      }
    }
  }
})

it('starts a different explicit pack after an ordinary episode without carrying over the old episode', async () => {
  const root = await ledger(), episode = state('做第五集')
  const current = state('先跑26p2', episode)
  expect(current.grantId).not.toBe(episode.grantId)
  expect(current.grant).toEqual({ kind: 'episodes', first: 26, last: 26, pack: 2 })
  const pay = (episode: number | null, pack: number) =>
    assertPaidVideoIntent(ctx, projection(current), operator, { ...board, episode, pack }, root)
  await expect(pay(26, 2)).resolves.toBeUndefined()
  await expect(pay(26, 1)).rejects.toThrow()
  await expect(pay(5, 2)).rejects.toThrow()
  await expect(pay(null, 2)).rejects.toThrow()
  for (const prior of [state('生成第5至6集'), state('生成第5集P1'), state('暂停第26集', episode),
    state('生成第5集，每集预算30元'), state('做完第5集，逐集交付'), state('那你提交啊', episode),
    state('只做第5集', state('生成第5、7集')), state('先做一集', state('从第5集开始')),
    state('按顺序完成《测试剧》第5至5集，剧变项目900000123。实际付费生成已经授权。现在开始。')]) {
    expect(prior.grant?.kind).toBe('episodes')
    expect(state('先跑26p2', prior).grant).toBeNull()
  }
  expect(state('先只跑26p2', episode).grant).toBeNull()
  expect(state('先跑5p2', episode).grantId).toBe(episode.grantId)
})

it('keeps serial delivery and model restrictions when an episode order repeats or adds constraints', () => {
  const model = '用 HappyWan 480p '
  const serial = state(model + '生成第8至10集，每集预算30元，逐集交付')
  const narrowed = state(model + '只做第8至9集，逐集交付', serial)
  expect(narrowed.grantId).toBe(serial.grantId)
  expect(narrowed.grant).toMatchObject({ first: 8, last: 9, serialDelivery: true,
    model: { modelId: 'happywan', resolution: '480p' }, episodeBudgetCents: 3000 })
  expect(state('只做第8集', narrowed).grant).toMatchObject({ serialDelivery: true, episodeBudgetCents: 3000 })
  expect(state('只做第8集，每集候选成片归档后再做下一集', narrowed).grant).toBeNull()
  expect(state(model + '只做第8集', state('生成第8至10集')).grant)
    .toMatchObject({ model: { modelId: 'happywan', resolution: '480p' } })
  const grant = narrowed.grant
  if (grant?.kind !== 'episodes') throw new Error('Missing scoped episode order')
  for (const previous of [{ modelId: 'other', resolution: '480p' }, { modelId: 'happywan', resolution: '720p' }]) {
    expect(state(model + '只做第8集', { ...narrowed, grant: { ...grant, model: previous } }).grant).toBeNull()
  }
})

it('accepts explicit packs and card lists without broadening the order', async () => {
  const root = await ledger()
  const pay = (current: State, pack: number, storyboardId: number) => assertPaidVideoIntent(ctx, projection(current),
    operator, { ...board, episode: 11, pack, storyboardId }, root)
  for (const text of ['只提交第11集第2包', '只提交第11集P2', '请把第11集第2包提交']) {
    const current = state(text)
    expect(current.grant).toEqual({ kind: 'episodes', first: 11, last: 11, pack: 2 })
    await expect(pay(current, 2, 123)).resolves.toBeUndefined()
    await expect(pay(current, 3, 124)).rejects.toThrow()
  }
  for (const text of ['帮忙提交分镜卡123、124', '提交分镜卡123 和 124', '提交分镜卡123及124']) {
    const current = state(text)
    await expect(pay(current, 2, 123)).resolves.toBeUndefined()
    await expect(pay(current, 3, 124)).resolves.toBeUndefined()
    await expect(pay(current, 4, 125)).rejects.toThrow()
  }
  for (const text of ['只提交第11集P2吗？', '帮忙提交分镜卡123和124先报价', '提交分镜卡123和', '只提交第11集第2包，先别生成']) {
    expect(state(text).grant).toBeNull()
  }
})

it('separates a trial, a reference request and an explicit reference generation order', () => {
  for (const text of ['先出第11集看看效果再说', '第11集先帮我出一下', '按1:1复刻第11到15集，先生成第11集看看']) {
    expect(state(text).grant).toEqual({ kind: 'episodes', first: 11, last: 11, pack: null })
  }
  expect(state('按1:1复刻第6到15集并生成视频').grant).toMatchObject({ first: 6, last: 15 })
  const request = state('按1:1复刻第6到15集')
  expect(request.grant).toBeNull()
  expect(request.clarify).toMatchObject({ first: 6, last: 15 })
})

it('preserves the exact list and clears generation intent on an edit-only followup', async () => {
  const only = state('生成第6、8、10集')
  expect(only.grant).toEqual({ kind: 'episodes', first: 6, last: 10, pack: null, only: [6, 8, 10] })
  const root = await ledger()
  const pay = (current: State, episode: number) => assertPaidVideoIntent(ctx, projection(current), operator, { ...board, episode }, root)
  await expect(pay(only, 8)).resolves.toBeUndefined()
  await expect(pay(only, 7)).rejects.toThrow('没有覆盖')
  await expect(pay(state('提交不了就继续从12集开始往下更新视频包', only), 8)).rejects.toThrow('没有覆盖')
  for (const text of ['能直接生成第6-15集吗？', '先生成第11集看看效果，如果合适再继续', '只改第6、8、10集的视频包',
    '示例：直接生成第6-15集', '生成第6、0、10集', '生成第6、8、10集后暂停提交']) {
    expect(state(text).grant, text).toBeNull()
  }
})

it('composes actions, episode ranges and conversational modifiers without a sentence template', () => {
  for (const message of ['麻烦把第6到15集都生成一下', '生成第6-15集吧', '给我把6到15集都跑一遍',
    '第6到第15集都帮我生成吧', '帮我将第六集至第十五集一起制作', '生成第6到15集，别一集一集问我',
    'Generate episodes 6 through 15.', 'Generate episodes 6-15', 'please render episodes 6 to 15 now!',
    '第6話から第15話まで生成してください', '请直接生成第六至十五集', '先生成第6—15集的成片']) {
    const scope = state(message)
    expect(scope.grant, message).toEqual({ kind: 'episodes', first: 6, last: 15, pack: null })
    expect(paidVideoIntent.stateSchema.parse(JSON.parse(JSON.stringify(scope)))).toEqual(scope)
  }
  for (const message of ['只提交第11集看效果', '就先出个第11集看看', '生成第11集，后面先别动',
    '只生成第11集，其他集不要动', '只生成第11集，其他集只更新视频包',
    'Render episode 11 only', '第11話を生成してください', '第11集先出个片看看']) {
    expect(state(message).grant, message).toEqual({ kind: 'episodes', first: 11, last: 11, pack: null })
  }
  for (const message of ['Please generate episodes 10, 6 and 8', '第10集、6集、8集都帮我生成吧']) {
    expect(state(message).grant, message).toEqual({ kind: 'episodes', first: 6, last: 10, only: [6, 8, 10], pack: null })
  }
})

it('only proposes bound ungenerated cards within the stated project, model, range and price', async () => {
  const root = await ledger()
  const request = '授权提交：春山（script 900000123），第 7–8 集所有已绑定人物、场景、声线且未生成的卡，按 doubao-seedance-2.5 / 480p 提交生成，费用约 20 元。'
  const current = state(request, permanent)
  expect(current).toMatchObject({ grant: null, clarify: { first: 7, last: 8,
    filtered: { scriptId: board.scriptId, modelId: 'doubao-seedance-2.5', resolution: '480p', maxCents: 2000 } } })
  for (const text of ['帮我把第七到八集已绑定且未生成的分镜卡提交生成', '第7-8集，提交已绑好且还没生成的视频包',
    '项目号900000123，第7到8集已绑定且未生成的卡一起提交',
    '请生成第7至8集已经绑定好但尚未生成的卡，预计费用20元']) {
    expect(state(text), text).toMatchObject({ grant: null, clarify: { first: 7, last: 8 } })
  }
  for (const text of ['不要' + request, '如果同意就' + request, request + '等我确认', request + '先只做预览',
    request + '不要第8集', request + '第9集也做', request + '？', request + '预算50元',
    request.replace('20 元', '0 元'), request.replace('900000123', '0'), request.replace('7–8', '8–7'),
    request.replace('未生成', '已生成'), request.replace('提交生成', '询价'), '检查第7集已绑定且未生成的卡',
    '生成已绑定且未生成的卡',
    '只改第7集已绑定且未生成的卡，不要提交', '暂停提交第7集已绑定且未生成的卡']) {
    expect(state(text, permanent), text).toMatchObject({ grant: null, clarify: false })
  }
  const model = { modelId: 'doubao-seedance-2.5', resolution: '480p' }
  const target = { ...board, model, estimatedCents: 1000 }
  const first = { ...target, episode: 7, storyboardId: 122, key: 'p1' }
  const ask = vi.fn(async (_input: { questions: readonly { question: string }[] }) =>
    ({ answers: [{ selected: ['提交以上分镜生成视频（计费）'] }] }))
  const ui = new Context()
  ui.provide('userQuestions', { ask })
  const approve = (cards: VideoPaymentTarget[]) =>
    confirmImplicitVideoTargets(ui, projection(current), operator, cards, new AbortController().signal, root)
  await expect(assertPaidVideoIntent(ctx, projection(current), operator, target, root)).rejects.toThrow('没有覆盖')
  for (const other of [{ ...target, episode: 9 }, { ...target, scriptId: 111 }, { ...target, model: { ...model, resolution: '720p' } },
    { ...target, model: { ...model, modelId: 'other' } }]) expect(await approve([first, other])).toBeUndefined()
  await expect(approve([first, { ...target, estimatedCents: 1001 }])).rejects.toThrow('预估')
  await expect(approve([first, { ...board, model }])).rejects.toThrow('预估')
  await expect(approve([first])).rejects.toThrow('整批')
  expect(ask).not.toHaveBeenCalled()
  const confirmed = await approve([first, target])
  expect(confirmed?.keys.size).toBe(2)
  expect(ask.mock.calls[0]?.[0].questions[0]?.question).toContain('doubao-seedance-2.5/480p')
  await expect(assertPaidVideoIntent(ctx, projection(current), operator, target, root, confirmed)).resolves.toBeUndefined()
  await expect(approve([first, { ...target, key: 'changed' }])).rejects.toThrow('原预览键')
  await expect(approve([target])).resolves.toBeDefined()
  expect(ask).toHaveBeenCalledOnce()
})

it('keeps an asset-only video request scoped across download, draft and no-upscale instructions', async () => {
  const message = '【在剧变-样例项目\n 的第17–27集 当中，将有所有放入资产的提示词卡片生成视频，随后将视频片段下载下来并剪辑成剪映草稿C:\\App\\draft；】，注意，这部剧不用转高清'
  const current = state(message)
  expect(current.grant).toBeNull()
  expect(current.clarify).toMatchObject({ first: 17, last: 27, filtered: { title: '样例项目' } })
  const cards = Array.from({ length: 11 }, (_, index) => ({ ...board, scriptName: '样例项目', episode: 17 + index,
    storyboardId: 200 + index, key: 'card-' + String(index), estimatedCents: 20, model: { modelId: 'video', resolution: '480p' } }))
  for (const episode of [16, 28, null]) expect(canOfferPreview(current, { ...board, ...cards[0], episode })).toBe(false)
  expect(canOfferPreview(current, { ...board, ...cards[0], scriptName: '其他项目' })).toBe(false)
  expect(canOfferPreview(current, board)).toBe(false)
  const ask = vi.fn(async () => ({ answers: [{ selected: ['提交以上分镜生成视频（计费）'] }] }))
  const ui = new Context()
  ui.provide('userQuestions', { ask })
  const root = await ledger()
  const approved = await confirmImplicitVideoTargets(ui, projection(current), operator, cards, new AbortController().signal, root)
  expect(approved?.keys.size).toBe(11)
  expect(ask).toHaveBeenCalledOnce()
  for (const card of cards) {
    await expect(assertPaidVideoIntent(ctx, projection(current), operator, card, root, approved)).resolves.toBeUndefined()
  }
  expect(state('第7到8集，把已绑定素材的分镜卡生成视频').clarify).toMatchObject({ first: 7, last: 8 })
  for (const order of ['第8–7集，把已绑定素材的卡片生成视频', '第7集，不要把已绑定资产的卡片生成视频', '第7集，把有素材的卡片生成视频，只做第1张']) {
    expect(state(order)).toMatchObject({ grant: null, clarify: false })
  }
})

it('separates a trial episode from instructions to leave other episodes alone', async () => {
  const root = await ledger()
  const prior = state('无人值守生成第1至34集')
  for (const message of ['先生成第11集看下效果，后面先别动', '先帮我生成第11集，其他集先别做',
    '先生成第11集让我看看效果，后续暂时别制作', '请先生成第11集看效果，后边暂时别制作',
    '麻烦把第十一集先生成一下，给我看看效果，剩下的等我通知', '请先提交第11集让我瞧一眼；后续集暂时不提交',
    '只生成第11集，不要生成第12集', '先生成第11集，12集以后只更新分镜', '第11集先出个片给我看看，别动后面的集数',
    '第11集先生成，后面的只改分镜', '先做第十一集看看，其他的暂缓',
    '第11集麻烦你先做出来给我看看，后面的先不要动', '请生成第11集，余下的先别跑']) {
    const current = state(message, prior)
    expect(current.grant, message).toEqual({ kind: 'episodes', first: 11, last: 11, pack: null })
    const pay = (episode: number) => assertPaidVideoIntent(ctx, projection(current), operator, { ...board, episode }, root)
    await expect(pay(11)).resolves.toBeUndefined()
    await expect(pay(12)).rejects.toThrow('没有覆盖')
  }
})

it('can ask about unfamiliar wording only for the requested episode, never about a conflicting hold', () => {
  for (const message of ['第11集帮我整成视频吧，后面先别动', '劳驾把第11集做个样片，其他集不动']) {
    expect(state(message), message).toMatchObject({ grant: null, clarify: { first: 11, last: 11 } })
  }
  for (const message of ['生成第11集，不要生成第11集', '生成第11集，第10集以后只更新分镜',
    '生成第11集，后面只改分镜，不要提交', '生成第11集，但别扣钱', '先生成第11集看下效果，后面先别动，等我确认',
    '先生成第11集看下效果，后面先别动，还要提交第12集', '生成第11集，等我同意后再扣费',
    '生成第11集，暂时只要预览', '生成第11集，其他的先不动，预算十元', '不要生成第11集，其他集先别动',
    '先生成第11集，后面先别动？', '只改第11集分镜，别动后面的集数', '先生成第11集，后面暂时不提交，暂停',
    '第11集还没决定，后面不动', '第11集只想看看效果', '生成第11集，免费的部分先做', '生成第11集，等我同意后再扣费',
    '生成第11到12集，不要生成第12集', '生成第11集，不要生成第0集', '生成第11集和第12集，不要生成第13集']) {
    expect(state(message, permanent), message).toMatchObject({ grant: null, clarify: false })
  }
})

it('never converts a quote, extra action, count, conditional or unknown restriction into automatic approval', () => {
  for (const message of ['生成11集吧', '先生成第11集，如果效果好再生成第12集', '把第11集生成两遍', '生成第6-15集除了第8集',
    '生成第6到15集，预算只有1元', '生成第11集，用我选的另一个模型', '“生成第11集吧”', '看看第11集生成',
    '第11集生成了吗', '先预览第11集再生成', '第11集生成，第12集只修改', '生成第11集，后面也生成',
    'Generate 11 episodes', 'Generate episodes 6-15, except episode 8', 'Generate episode 11 if ready',
    'Please do not render episode 11', 'Generate episodes 8-6', 'Generate episodes 6, 0 and 9',
    '第11話を生成しないでください', '生成第11集'.padStart(4100, '呀'), '生成第11集生成', '第11集']) {
    expect(state(message, permanent).grant, message).toBeNull()
  }
  for (const message of ['只修改第11集', '查一下第11集', '不要生成第11集', '先更新第11集视频包',
    'Do not generate episode 11', 'Preview episode 11', 'Generate episode 11 without payment', '第11話を生成しないでください']) {
    expect(state(message, permanent), message).toMatchObject({ grant: null, clarify: false })
  }
})

it('restricts an interpreted proposal to named episodes and discards late confirmations', async () => {
  const open = state('第6、8、10集帮我整成视频吧')
  expect(open).toMatchObject({ grant: null, clarify: { only: [6, 8, 10] } })
  expect(paidVideoIntent.stateSchema.parse(JSON.parse(JSON.stringify(open)))).toEqual(open)
  const signal = new AbortController()
  const ui = new Context(), proposed = new WeakMap<Agent['session'], string>()
  let current = open
  const ask = vi.fn(async () => {
    current = state('只更新视频包', open)
    return { answers: [{ selected: ['提交以上分镜生成视频（计费）'] }] }
  })
  ui.provide('userQuestions', { ask })
  const attempt = (episode: number) => confirmImplicitVideoTargets(ui, { stateOf: () => current }, operator,
    [{ ...board, episode }], signal.signal, undefined, proposed)
  await expect(attempt(7)).resolves.toBeUndefined()
  expect(ask).not.toHaveBeenCalled()
  await expect(attempt(8)).resolves.toBeUndefined()
  current = open
  await expect(attempt(8)).resolves.toBeUndefined()
  signal.abort()
  current = state('生成这一镜')
  await expect(attempt(8)).resolves.toBeUndefined()
  expect(ask).toHaveBeenCalledOnce()
})

it('distinguishes a replica plan from a trial and a paid range', () => {
  for (const text of ['1:1复刻第4-7集，先生成第4集看效果', '按原片1：1复刻第4到第7集，先只做第4集看看效果',
    '按原片节奏生成第4集', '先生成第4集看看效果']) {
    expect(state(text).grant, text).toEqual({ kind: 'episodes', first: 4, last: 4, pack: null })
  }
  expect(state('按原片1:1复刻第4到7集并生成视频').grant).toEqual({ kind: 'episodes', first: 4, last: 7, pack: null })
  for (const text of ['1:1复刻第4-7集，先生成第8集', '1:1复刻第4-7集，先别生成第4集',
    '1:1复刻第4-7集，先生成一集', '先试第4集，后面第7集再说', '生成1-1改好后的视频']) {
    expect(state(text), text).toMatchObject({ grant: null, clarify: false })
  }
  expect(state('把这五张卡一起提交吧')).toMatchObject({ grant: null, clarify: true, clarifyCount: 5 })
  expect(state('只提交分镜卡123、456').grant).toEqual({ kind: 'storyboards', ids: [123, 456] })
})

it('keeps exact card lists scoped to the named cards and their original project', async () => {
  const root = await ledger()
  for (const text of ['提交分镜卡123，456', '提交分镜卡123,456', '提交分镜卡123\n提交分镜卡456', '提交分镜卡#123、456、123']) {
    const current = state(text)
    expect(current.grant).toEqual({ kind: 'storyboards', ids: [123, 456] })
    const pay = (target: VideoPaymentTarget) => assertPaidVideoIntent(ctx, projection(current), operator, target, root)
    await expect(pay(board)).resolves.toBeUndefined()
    await expect(pay({ ...board, storyboardId: 456, episode: 19 })).resolves.toBeUndefined()
    await expect(pay({ ...board, storyboardId: 124 })).rejects.toThrow()
    await expect(pay({ ...board, retryId: 123 })).rejects.toThrow()
    await expect(pay({ ...board, scriptId: board.scriptId + 1 })).rejects.toThrow()
  }
})

it('authorizes only explicitly listed episodes even when the operator asks for parallel processing', async () => {
  const root = await ledger()
  for (const [text, allowed] of [
    ['生成第4集、第5集、第6集、第7集', [4, 5, 6, 7]],
    ['生成第4集、第7集 并行处理', [4, 7]],
    ['生成第4集 并行处理', [4]],
  ] as const) {
    const scope = projection(state(text))
    const pay = (episode: number, retryId?: number) => assertPaidVideoIntent(ctx, scope, operator,
      { ...board, episode, ...(retryId === undefined ? {} : { retryId }) }, root)
    for (const episode of [3, 4, 5, 6, 7, 8]) {
      if (allowed.some(id => id === episode)) await expect(pay(episode)).resolves.toBeUndefined()
      else await expect(pay(episode)).rejects.toThrow()
    }
    if (allowed.length > 1) await expect(pay(4, 444)).rejects.toThrow()
  }
})

it('rejects an episode list with exclusions, questions, range fragments, or incomplete conditions', () => {
  for (const text of [
    '生成第4集、第7集吗？', '生成第4集、第7集，并行处理吗？', '生成第4集、第7集，排除第7集',
    '生成第4集、第7至9集', '生成第4集、第7集（预算够才提交）', '生成第4集、第7集，如果',
    '生成第4集、', '生成第4集、第0集', '生成第4集、第9007199254740992集', '生成第4集 并行处理后再做第5集',
  ]) expect(state(text).grant, text).toBeNull()
})

it('rejects an entire card list containing a condition, quote, cancellation or malformed ID', () => {
  const prior = state('提交分镜卡123')
  for (const text of [
    '提交分镜卡123、456吗？', '“提交分镜卡123、456”', '如果可以，提交分镜卡123、456',
    '提交分镜卡123\n先不要提交分镜卡456', '提交分镜卡123\n提交分镜卡456\n只做预览',
    '提交分镜卡123、456元', '提交分镜卡123、0', '提交分镜卡123、-456', '提交分镜卡123、456.7',
    '提交分镜卡123、9007199254740992', '提交分镜卡123、', '提交分镜卡123、重试原任务456',
  ]) expect(state(text, prior).grant, text).toBeNull()
})

it('combines only a human-selected start and count and never expands an ordinal into a series', () => {
  const range = (first: number, last: number) => ({ kind: 'episodes', first, last, pack: null })
  expect(state('做第五集').grant).toEqual(range(5, 5))
  expect(state('先做前五集').grant).toEqual(range(1, 5))
  expect(state('从6开始先做5集').grant).toEqual(range(6, 10))
  expect(state('从第十二集开始，先做两集').grant).toEqual(range(12, 13))
  expect(state('从第九十九集起先做三集').grant).toEqual(range(99, 101))
  expect(state('从第一百零五集开始，做十集').grant).toEqual(range(105, 114))
  expect(state('生成第二集至第四集').grant).toEqual(range(2, 4))
  const pending = state('先做五集', permanent)
  expect(pending).toMatchObject({ grant: null, clarify: false, episodeCount: 5, startEpisode: null })
  expect(state('继续', pending)).toBe(pending)
  expect(state('第六集', pending).grant).toEqual(range(6, 10))
  const anchored = state('当前项目从第六集开始')
  expect(anchored).toMatchObject({ grant: null, startEpisode: 6 })
  expect(state('先做五集', anchored).grant).toEqual(range(6, 10))
  const preview = state('只预览', anchored)
  expect(state('先做五集', preview).grant).toBeNull()
  const newProject = paidVideoIntent.apply(anchored, { type: 'working-directory/change', seq: SessionSeq(2),
    time: 2, data: { cwd: directory + '-other' } })
  expect(state('先做五集', newProject).grant).toBeNull()
  for (const invalid of ['先做零集', '先做五六集', '从第0集开始', '从第6集开始，先做0集', '从第0集开始，先做五集',
    '从第9007199254740991集开始，先做五集', '如果从第六集开始，先做五集', '先做五集？', '从第六集开始，只做预览', '预算五百元，先看看第五集', '从6秒开始先做5集', '要先做五集吗？',
    '从第六集开始，先做五集，剩下的也做了', '从第一十百集开始，做五集']) {
    expect(state(invalid, anchored).grant, invalid).toBeNull()
  }
  expect(state('生成五六集').clarify).toBe(false)
  for (const text of ['只要五集', '这次最多五集']) {
    expect(state(text, permanent)).toMatchObject({ grant: null, episodeCount: 5 })
    expect(state(text)).toMatchObject({ grant: null, episodeCount: null })
  }
  expect(state('第七集我自己做', state('从第六集开始，先做五集')).excluded).toEqual([7])
})

it('checks every member of the previous preview group before allowing even a subset', async () => {
  const root = await ledger()
  const review = state('请先准备预览')
  const record = preparedVideoRecorder(new Context(), projection(review), operator, root, new Set())
  const boundary = { source: 'execution', project: board.scriptId, priorRound: String(review.messageId), missing: false,
    slices: [{ episode: 8, unit: 'episode' as const, include: [], exclude: [] }] }
  const group = { owner: operator.id, boundary, inventory: [[123, 124]], receiptCards: [123, 124] }
  record?.(board)
  await expect(hasPreviewGroup(root, group, directory)).resolves.toBe(false)
  record?.({ ...board, storyboardId: 124, key: 'another' })
  await expect(hasPreviewGroup(root, group, directory)).resolves.toBe(true)
  await expect(hasPreviewGroup(root, { ...group, receiptCards: [] }, directory)).resolves.toBe(false)
  await expect(hasPreviewGroup(root, group, root)).resolves.toBe(false)
})

it('requires the sole native preview in the immediately preceding free turn, including on replay', async () => {
  const root = await ledger()
  const review = state('先仅准备预览，不要下单。')
  const execute = '请把刚才这张预览提交生成视频。'
  const release = paidVideoIntent.stateSchema.parse(state(execute, review))
  expect(review.grant).toBeNull()
  expect(release.grant).toEqual({ kind: 'prepared', round: review.messageId, unique: true })
  const host = new Context()
  const record = preparedVideoRecorder(host, projection(review), operator, root, new Set())
  const run = (target = board, actor = operator) => assertPaidVideoIntent(host, projection(release), actor, target, root)
  await expect(run()).rejects.toThrow('唯一')
  record?.(board)
  record?.(board)
  await expect(run()).resolves.toBeUndefined()
  await expect(run(board, agentFixture('other'))).rejects.toThrow('唯一')
  await expect(run({ ...board, scriptId: 19 })).rejects.toThrow('唯一')
  await expect(run({ ...board, key: 'changed' })).rejects.toThrow('唯一')
  const later = { ...review, previewRequest: undefined, messageId: 'newer' }
  preparedVideoRecorder(host, projection(later), operator, root, new Set())?.({ ...board, key: 'next' })
  await expect(run()).rejects.toThrow('唯一')
  record?.({ ...board, storyboardId: 126 })
  await expect(run({ ...board, storyboardId: 126 })).rejects.toThrow('唯一')
  for (const text of ['只看预览', '预览挺好', '按这个预览生成吗？', '“按这张预览生成”', '请不要按这张预览生成']) {
    expect(state(text, review).grant).toBeNull()
  }
  for (const aside of ['好的', '先暂停', '查看进度', '只问价格']) {
    expect(state(execute, state(aside, review)).grant).toBeNull()
  }
})

it('binds only typed native previews to the same operator, project, round, and frozen selection', async () => {
  const root = await ledger(), review = state('先做预览'), release = state('pre好的可以提交开始跑了', review)
  const child = agentFixture('worker', 'subagent', 'maker'), host = new Context(), warnings = new Set<string>()
  host.provide('agents', { get: () => operator })
  const handle = { stateOf: (session: Agent['session']) => session === operator.session ? review : blank(directory) }
  expect(preparedVideoRecorder(host, undefined, child, root, warnings)).toBeUndefined()
  expect(preparedVideoRecorder(host, handle, undefined, root, warnings)).toBeUndefined()
  const record = preparedVideoRecorder(host, handle, child, root, warnings)
  record?.(board)
  const run = (target: VideoPaymentTarget) => assertPaidVideoIntent(host, projection(release), operator, target, root)
  await expect(run(board)).resolves.toBeUndefined()
  await expect(run({ ...board, key: 'changed' })).rejects.toThrow('不在用户本轮批准')
  await expect(run({ ...board, storyboardId: 124 })).rejects.toThrow('不在用户本轮批准')
  await expect(run({ ...board, scriptId: 2 })).rejects.toThrow('不在用户本轮批准')
  await expect(run({ ...board, key: '' })).rejects.toThrow('没有覆盖')
  await expect(run({ ...board, storyboardId: 0 })).rejects.toThrow('没有覆盖')
  const round = { ...review, messageId: 'different' }, late = projection(review)
  const file = join(root, 'regular-file')
  await writeFile(file, 'cannot contain receipts')
  preparedVideoRecorder(host, handle, child, file, warnings)?.(board)
  expect([...warnings].join()).toContain('预览已保留')
  preparedVideoRecorder(host, projection({ ...review, cwd: null }), operator, root, warnings)?.({ ...board, key: 'no-cwd' })
  preparedVideoRecorder(host, late, operator, root, warnings)?.({ ...board, projectDir: root, key: 'wrong-dir' })
  preparedVideoRecorder(host, late, agentFixture('maker', undefined, undefined, 'user'), root, warnings)?.({ ...board, key: 'already-paused' })
  const obsolete = preparedVideoRecorder(host, late, operator, root, warnings)
  late.stateOf = () => round
  obsolete?.({ ...board, key: 'late' })
  for (const key of ['late', 'no-cwd', 'wrong-dir', 'already-paused']) await expect(run({ ...board, key })).rejects.toThrow('不在用户本轮批准')
  for (const phrase of ['如果预览好的可以提交', '预览好的可以提交？', '预览好的可以提交，先别提交', '预览好的可以提交，跑完后把视频下载并提交下一批']) {
    expect(state(phrase, review).grant).toBeNull()
  }
  expect(state('预览好的可以提交').grant).toBeNull()
  expect(state('不改720就用480，pre好的可以提交开始跑了，跑完之后把视频下载下来', review).grant).toEqual(release.grant)
})

it('requires an unambiguous instruction to start the paid project named in a multisection brief', () => {
  const p = '按顺序完成《测试剧》第05～09集，剧变项目900000123。'
  const tail = '\n实际付费生成已经授权。\n现在开始。'
  const plan = state(p + tail)
  expect(plan.projectId).toBe(900000123)
  expect(state('先做两集', plan).grant).toEqual({ kind: 'episodes', first: 5, last: 6, pack: null })
  expect(state('先做三十集', plan).grant).toEqual(plan.grant)
  const long = p.replace('05～09', '01～30')
  const limited = state(long + '\n从第六集开始，先做五集。' + tail)
  expect(limited.grant).toEqual({ kind: 'episodes', first: 6, last: 10, pack: null })
  expect(state(long + '\n先做五集。最多做两集。' + tail).grant).toEqual({ kind: 'episodes', first: 1, last: 2, pack: null })
  expect(state(long + '\n这次最多五集。' + tail).grant).toEqual({ kind: 'episodes', first: 1, last: 5, pack: null })
  expect(state(long + '\n从第六集开始。只要五集。' + tail).grant).toEqual({ kind: 'episodes', first: 6, last: 10, pack: null })
  for (const invalid of ['先做大概五集', '先做五集左右', '从第三十一集开始，先做五集', '从第零集开始，先做五集', '先做零集', '先做五六集',
    '从第五六集开始，先做五集', '从第六集开始，从第十一集开始，先做五集']) {
    expect(state(long + '\n' + invalid + '。' + tail).grant, invalid).toBeNull()
  }
  expect(state('先做两集', { ...plan, grant: state('生成第八集P2').grant }).grant).toBeNull()
  for (const text of ['请分析' + p + tail, p + '\n实际付费生成已经授权。', p + '\n不要批量提交。' + tail,
    p + '\n以下是示例。' + tail, tail, p + p + tail, p.replace('09集', '02集') + tail,
    p.replace('900000123', '0') + tail]) expect(state(text).grant, text).toBeNull()
})

it('restores only current workspace operator inputs and excludes material quoted in other content blocks', () => {
  expect(blank().cwd).toBeNull()
  const inherited = blank(directory, 2)
  expect(paidVideoIntent.apply(inherited, input(['无人值守生成整部剧'], 1))).toBe(inherited)
  expect(paidVideoIntent.apply(permanent, { type: 'working-directory/change', seq: SessionSeq(1),
    time: 1, data: { cwd: 'elsewhere' } })).toMatchObject({ cwd: 'elsewhere', grant: null, human: false })
  expect(paidVideoIntent.apply(permanent, input([])).grant).toBeNull()
  expect(paidVideoIntent.apply(permanent, input(['无人值守生成整部剧', '引用'])).grant).toBeNull()
  expect(state('继续。', permanent)).toBe(permanent)
  expect(state('继续。').grant).toBeNull()
  expect(state('不打断，目前进度如何？', permanent)).toBe(permanent)
  expect(state('目前进度如何？').grant).toBeNull()
  expect(state('生成这一镜？').clarify).toBe(false)
  expect(state('暂停第8集', state('第8集我手动做', permanent)).excluded).toEqual([8])
})

it('checks the project, episode, board, pack and retry identity before admitting a fresh charge', async () => {
  const root = await ledger()
  const attempt = (active: State, change: Partial<VideoPaymentTarget> = {}) =>
    assertPaidVideoIntent(ctx, projection(active), operator, { ...board, ...change }, root)
  await expect(attempt(permanent)).resolves.toBeUndefined()
  await expect(attempt(permanent, { scriptId: board.scriptId + 1 })).rejects.toThrow('项目绑定已改变')
  await expect(attempt(state('生成第8集P2'))).resolves.toBeUndefined()
  await expect(attempt(state('提交分镜卡123'))).resolves.toBeUndefined()
  await expect(attempt(state('重试任务123'), { retryId: 123 })).resolves.toBeUndefined()
  for (const [active, change] of [
    [permanent, { projectDir: directory + '-other' }], [{ ...permanent, cwd: null }, {}],
    [{ ...permanent, projectId: 4 }, {}], [state('暂停第8集', permanent), {}], [state('暂停第7集', permanent), { episode: null }],
    [state('生成第9至11集'), {}], [state('生成第6至7集'), {}], [state('生成第8集P1'), {}],
    [state('生成第8集'), { episode: null }], [state('重试任务123'), {}], [state('提交分镜卡124'), {}],
    [state('只预览'), {}],
  ] as [State, Partial<VideoPaymentTarget>][]) await expect(attempt(active, change)).rejects.toThrow('没有覆盖')
  await expect(attempt({ ...permanent, grantId: null })).rejects.toThrow('缺少原始用户消息')
  await expect(assertPaidVideoIntent(ctx, undefined, operator, board, root)).rejects.toThrow('没有覆盖')
  await expect(assertPaidVideoIntent(ctx, projection(permanent), undefined, board, root)).rejects.toThrow('没有覆盖')
})

it('requires a valid immutable project capture for cross-message episode bounds', async () => {
  const root = await ledger(), start = state('从第六集开始', blank(root))
  const arg = { ...board, projectDir: root }
  const run = () => assertPaidVideoIntent(ctx, projection(state('先做五集', start)), operator, arg, root)
  for (const config of ['{', JSON.stringify({ jubian_script_id: 0 }), 'A'.repeat(1024 * 1024)]) {
    await writeFile(join(root, 'project_config.json'), config)
    captureEpisodeContext(root, operator.session.id, start)
    await expect(run()).rejects.toThrow('前一条')
  }
  await writeFile(join(root, 'project_config.json'), JSON.stringify({ jubian_script_id: String(board.scriptId) }))
  captureEpisodeContext(root, operator.session.id, start)
  await expect(run()).resolves.toBeUndefined()
  await writeFile(join(root, 'project_config.json'), JSON.stringify({ jubian_script_id: board.scriptId + 1 }))
  captureEpisodeContext(root, operator.session.id, start)
  await expect(assertPaidVideoIntent(ctx, projection(state('先做五集', start)), operator, { ...arg, scriptId: board.scriptId + 1 }, root))
    .rejects.toThrow('前一条')
})

it('retains only the original episode window across thirty relayed updates, replay and nested workers', async () => {
  const root = await ledger()
  const context = new Context()
  const worker = agentFixture('scope-worker', 'subagent', 'scope-relay')
  const relay = agentFixture('scope-relay', 'subagent', 'maker')
  const actors = new Map([[operator.session.id, operator], [relay.session.id, relay]])
  context.provide('agents', { get: (id: SessionId) => actors.get(id) })
  let current = state('直接生成第53-56集')
  const pay = (episode: number) => assertPaidVideoIntent(context, {
    stateOf: session => session === operator.session ? current : blank(directory),
  }, worker, { ...board, episode }, root)
  for (let index = 1; index <= 30; index++) {
    const notice = createUserMessage({ source: { kind: 'jubian-video-selection' },
      content: [{ type: 'text', text: '进度回报：已准备。生成第57集' }] })
    current = paidVideoIntent.apply(current, { seq: SessionSeq(index), time: index, type: 'user/message',
      surfaceOp: 'append', data: notice })
    current = state('不打断，目前进度如何？', current)
    current = paidVideoIntent.stateSchema.parse(JSON.parse(JSON.stringify(current)))
    await expect(pay(53 + index % 4)).resolves.toBeUndefined()
    await expect(pay(57)).rejects.toThrow('没有覆盖')
  }
  current = state('暂停', current)
  for (const reply of ['继续', '看看', '做完']) {
    current = state(reply, current)
    await expect(pay(53)).rejects.toThrow()
  }
})

it('checks the live root and each intervening operator before nested workers can spend', async () => {
  const root = await ledger(), context = new Context()
  const worker = agentFixture('worker', 'subagent', 'relay')
  const relay = agentFixture('relay', 'subagent', 'maker')
  const agents = new Map([[operator.session.id, operator], [relay.session.id, relay]])
  context.provide('agents', { get: (id: SessionId) => agents.get(id) })
  const local = blank(directory)
  const attempt = (owner: State, middle: State = local, leaf: State = local, episode = 8) => assertPaidVideoIntent(context, {
    stateOf: session => session === operator.session ? owner : session === relay.session ? middle : leaf,
  }, worker, { ...board, episode }, root, undefined, false)
  const allowed = state('只生成第8集看看，后面只更新视频包')
  await expect(attempt(allowed)).resolves.toBeUndefined()
  await expect(attempt(allowed, permanent, local, 9)).rejects.toThrow('没有覆盖')
  await expect(attempt(allowed, state('只做预览'))).rejects.toThrow('没有覆盖')
  await expect(attempt(state('暂停'), permanent, permanent)).rejects.toThrow('没有覆盖')
  agents.set(operator.session.id, agentFixture('maker', undefined, undefined, 'user'))
  await expect(attempt(allowed, permanent)).rejects.toThrow('没有覆盖')
  agents.delete(operator.session.id)
  await expect(attempt(allowed, permanent)).rejects.toThrow('没有覆盖')
  agents.set(operator.session.id, agentFixture('wrong-parent'))
  await expect(attempt(allowed, permanent)).rejects.toThrow('没有覆盖')
  agents.set(operator.session.id, agentFixture('maker', 'subagent', 'relay'))
  await expect(attempt(allowed, permanent)).rejects.toThrow('没有覆盖')
})

it('keeps the project, model, episode cap and final review when narrowing a reference batch', async () => {
  const project = await ledger(), root = await ledger()
  await writeFile(join(project, 'project_config.json'), JSON.stringify({ jubian_script_id: board.scriptId }))
  const request = '请按原片节奏，用 HappyWan 480p 无人值守生成第8到10集，每集视频预算上限50元，含合理返工，人工终审后正式交付'
  const start = state(request, blank(project))
  captureEpisodeContext(root, operator.id, start)
  const limited = state('先做两集', start)
  expect(limited.grantId).toBe(start.grantId)
  expect(state('从第9集起先做三集', limited).grant).toMatchObject({ first: 9, last: 9, episodeBudgetCents: 5000 })
  expect(state('从第7集起先做两集', limited).grant).toBeNull()
  const serial = state(request + '，逐集交付', blank(project))
  expect(state('先做两集', serial).grant).toMatchObject({ serialDelivery: true, first: 8, last: 9 })
  expect(state('从第9集起先做两集', serial).grant).toBeNull()
  const target = { ...board, projectDir: project, model: { modelId: 'happywan', resolution: '480p' } }
  const check = (overrides: Partial<VideoPaymentTarget>) =>
    assertPaidVideoIntent(ctx, projection(limited), operator, { ...target, ...overrides }, root, undefined, false)
  await expect(check({ episode: 9 })).resolves.toBe(5000)
  for (const mismatch of [{ episode: 7 }, { episode: 10 }, { scriptId: 999 }, { model: { ...target.model, resolution: '720p' } }]) {
    await expect(check(mismatch)).rejects.toThrow()
  }
  expect(state('照原片节奏制作第8集').grant).toMatchObject({ first: 8, last: 8 })
  expect(state('生成第8至10集的候选成片和同版剪映草稿，单集视频预算最多12.32元，合理返工包含在内').grant)
    .toMatchObject({ first: 8, last: 10, episodeBudgetCents: 1232 })
  for (const text of ['按原片节奏', '按原片节奏只看第8集', '生成第8集，含合理返工', request + '吗？',
    request + '，只做预览', request + '，别下单', request + '，每集预算80元', request + '，再做第11集',
    request.replace('50元', '0元'), request.replace('50元', '50.001元'), request.replace('生成', '分析')]) {
    expect(state(text).grant, text).toBeNull()
  }
})

it('uses the live owner scope for a child, honors local restrictions and notices queued human changes before sending', async () => {
  const root = await ledger(), child = agentFixture('child', 'subagent', 'maker')
  const attempt = (parent: Agent | undefined, worker: Agent, parentState: State, localState: State) => {
    const context = new Context()
    if (parent) context.provide('agents', { get: () => parent })
    const handle = { stateOf: (session: Agent['session']) => session === worker.session ? localState : parentState }
    return assertPaidVideoIntent(context, handle, worker, board, root)
  }
  await expect(attempt(undefined, child, permanent, blank(directory))).rejects.toThrow('没有覆盖')
  await expect(attempt(operator, agentFixture('child', 'subagent'), permanent, blank(directory))).rejects.toThrow('没有覆盖')
  await expect(attempt(operator, child, permanent, blank(directory))).resolves.toBeUndefined()
  const serial = state('按顺序完成《测试剧》第8至9集，使用剧变项目900000123。实际付费生成已经授权。逐集交付。现在开始。')
  await expect(attempt(operator, child, serial, blank(directory))).rejects.toThrow('由收到授权的原会话提交')
  await expect(attempt(operator, child, permanent, state('生成第8集'))).resolves.toBeUndefined()
  await expect(attempt(operator, child, permanent, state('只预览'))).rejects.toThrow('没有覆盖')
  await expect(attempt(operator, child, state('只预览'), permanent)).rejects.toThrow('没有覆盖')
  await expect(attempt(agentFixture('maker', undefined, undefined, 'user'), child, permanent, blank(directory))).rejects.toThrow('没有覆盖')
  await expect(attempt(operator, agentFixture('child', 'subagent', 'maker', 'user'), permanent, blank(directory))).rejects.toThrow('没有覆盖')
  await expect(attempt(agentFixture('maker', undefined, undefined, 'notice'), child, permanent, blank(directory))).resolves.toBeUndefined()
  const replaced = { stateOf: vi.fn().mockReturnValueOnce(permanent).mockReturnValue(state('暂停')) }
  await expect(assertPaidVideoIntent(ctx, replaced, operator, board, root)).rejects.toThrow('没有覆盖')
})

it('offers a Host confirmation only for exact same-project previews and binds approval to their message and keys', async () => {
  const root = await ledger(), implicit = state('生成这一镜'), signal = new AbortController().signal
  const label = '提交以上分镜生成视频（计费）'
  const ask = vi.fn(async () => ({ answers: [{ selected: [label] }] }))
  const ui = new Context()
  ui.provide('userQuestions', { ask })
  const attempt = (s: State | undefined, targets: VideoPaymentTarget[], source = operator, context = ui) =>
    confirmImplicitVideoTargets(context, s ? projection(s) : undefined, source, targets, signal)
  for (const [s, targets, source, context] of [
    [undefined, [board]], [state('只预览'), [board]], [permanent, [board]],
    [{ ...implicit, messageId: null }, [board]], [{ ...implicit, cwd: null }, [board]], [implicit, []],
    [implicit, [board], agentFixture('child', 'subagent')], [implicit, [{ ...board, key: '' }]],
    [implicit, [board, { ...board, scriptId: 1 }]], [implicit, [{ ...board, projectDir: tmpdir() }]], [implicit, [board], operator, ctx],
  ] as [State | undefined, VideoPaymentTarget[], Agent?, Context?][]) {
    await expect(attempt(s, targets, source, context)).resolves.toBeUndefined()
  }
  expect(ask).not.toHaveBeenCalled()
  ask.mockResolvedValueOnce({ answers: [] })
  await expect(attempt(implicit, [board])).resolves.toBeUndefined()
  ask.mockResolvedValueOnce({ answers: [{ selected: ['仅保留预览'] }] })
  await expect(attempt(implicit, [board])).resolves.toBeUndefined()
  const two = [board, { ...board, key: 'p3', episode: null }]
  await expect(attempt(implicit, two)).resolves.toBeUndefined()
  expect(ask).toHaveBeenCalledTimes(2)
  const batch = state('请生成这批视频')
  const approved = await attempt(batch, two)
  expect(approved?.keys).toEqual(new Set(['p2', 'p3']))
  await expect(assertPaidVideoIntent(ui, projection(batch), operator, board, root, approved)).resolves.toBeUndefined()
  for (const [s, target] of [[batch, { ...board, key: '' }], [batch, { ...board, key: 'other' }],
    [state('只预览'), board]] as [State, VideoPaymentTarget][]) {
    await expect(assertPaidVideoIntent(ui, projection(s), operator, target, root, approved)).rejects.toThrow('没有覆盖')
  }
})

it('limits explicit episode counts and models to a single reviewed batch', async () => {
  const root = await ledger(), signal = new AbortController().signal
  const current = state('用 doubao-seedance-2.5-flash 提交 EP83 七包')
  expect(current).toMatchObject({ grant: null, clarifyCount: 7, clarify: { first: 83, last: 83 } })
  const ask = vi.fn(async () => ({ answers: [{ selected: ['提交以上分镜生成视频（计费）'] }] }))
  const ui = new Context()
  ui.provide('userQuestions', { ask })
  const cards = Array.from({ length: 7 }, (_, index) => ({ ...board, episode: 83, pack: index + 1,
    storyboardId: 100 + index, key: 'card-' + String(index), model: { modelId: 'doubao-seedance-2.5-flash', resolution: '480p' } }))
  const review = (targets: VideoPaymentTarget[]) => confirmImplicitVideoTargets(ui, projection(current), operator, targets, signal, root)
  await expect(review(cards.slice(1))).rejects.toThrow()
  await expect(review(cards.map(card => ({ ...card, episode: 84 })))).resolves.toBeUndefined()
  await expect(review(cards.map(card => ({ ...card, model: { ...card.model, modelId: 'other' } })))).resolves.toBeUndefined()
  expect(ask).not.toHaveBeenCalled()
  expect((await review(cards))?.keys.size).toBe(7)
  expect(ask).toHaveBeenCalledTimes(1)
  for (const text of ['EP96 的 12 张卡全部提交生成', '提交生成 EP96 全部 12 个视频包', 'EP96 全部 12 包校验通过就提交生成']) {
    expect(state(text)).toMatchObject({ grant: null, clarifyCount: 12, clarify: { first: 96, last: 96 } })
  }
  expect(state('只生成EP96-P2').grant).toMatchObject({ first: 96, last: 96, pack: 2 })
  expect(state('第96集只生成2个视频包')).toMatchObject({ grant: null, clarifyCount: 2 })
  for (const text of ['只生成 EP96-P2 和 P3', 'EP96 的 12 张卡不要提交', '提交 EP0 七包']) {
    expect(state(text)).toMatchObject({ grant: null, clarify: false })
  }
})

it('binds a counted confirmation to four distinct cards in one project and honors a later stop', async () => {
  const root = await ledger(), signal = new AbortController().signal
  const current = state('改好的四张卡生成视频')
  expect(current).toMatchObject({ grant: null, clarify: true, clarifyCount: 4 })
  for (const text of ['改好的四张卡生成视频吗？', '改好的四张卡先只预览', '不要把改好的四张卡生成视频', '“改好的四张卡生成视频”']) {
    expect(state(text, current)).toMatchObject({ grant: null, clarify: false })
  }
  const ask = vi.fn(async () => ({ answers: [{ selected: ['提交以上分镜生成视频（计费）'] }] }))
  const ui = new Context()
  ui.provide('userQuestions', { ask })
  const cards = [123, 124, 125, 126].map(storyboardId => ({ ...board, storyboardId, key: `preview-${storyboardId}` }))
  const approve = (targets: VideoPaymentTarget[]) => confirmImplicitVideoTargets(ui, projection(current), operator, targets, signal, root)
  const mixed = [...cards.slice(1), { ...cards[0]!, scriptId: board.scriptId + 1 }]
  const duplicate = [...cards.slice(1), { ...cards[1]!, key: 'changed-preview-of-same-card' }]
  for (const invalid of [mixed, duplicate]) {
    const [result] = await Promise.allSettled([approve(invalid)])
    if (result.status === 'fulfilled') expect(result.value).toBeUndefined()
    else expect(result.reason).toMatchObject({ code: 'INVALID_ARGUMENT' })
  }
  expect(ask).not.toHaveBeenCalled()
  const [confirmed, repeated] = await Promise.all([approve(cards), approve([...cards].reverse())])
  expect(confirmed?.keys).toEqual(new Set(cards.map(card => card.key)))
  expect(repeated?.keys).toEqual(confirmed?.keys)
  await expect(approve(cards.map(card => ({ ...card, estimatedCents: 999 })))).rejects.toThrow()
  await expect(assertPaidVideoIntent(ui, projection(current), operator, cards[0]!, root, confirmed)).resolves.toBeUndefined()
  await expect(assertPaidVideoIntent(ui, projection(state('暂停', current)), operator, cards[0]!, root, confirmed)).rejects.toThrow()
  await expect(assertPaidVideoIntent(ui, projection(current), operator, { ...cards[0]!, key: 'regenerated-preview' }, root, confirmed)).rejects.toThrow()
  expect(ask).toHaveBeenCalledTimes(1)
})

it('withholds a counted confirmation without durable storage, after a stop, or on a damaged receipt', async () => {
  const root = await ledger(), current = state('改好的一张卡生成视频')
  const ask = vi.fn(async () => ({ answers: [{ selected: ['提交以上分镜生成视频（计费）'] }] }))
  const ui = new Context(), signal = new AbortController().signal
  ui.provide('userQuestions', { ask })
  const approve = (reader: ReturnType<typeof projection>, target = board, ledgerRoot?: string) =>
    confirmImplicitVideoTargets(ui, reader, operator, [target], signal, ledgerRoot)
  await expect(approve(projection(current))).resolves.toBeUndefined()
  await expect(approve(projection(current), { ...board, retryId: 42 }, root)).resolves.toBeUndefined()
  const stopped = state('暂停', current)
  const changed = { stateOf: vi.fn().mockReturnValueOnce(current).mockReturnValue(stopped) }
  await expect(approve(changed, board, root)).resolves.toBeUndefined()
  const duringLock = { stateOf: vi.fn().mockReturnValueOnce(current).mockReturnValueOnce(current).mockReturnValue(stopped) }
  await expect(approve(duringLock, board, root)).resolves.toBeUndefined()
  expect(ask).not.toHaveBeenCalled()

  expect((await approve(projection(current), board, root))?.keys).toEqual(new Set([board.key]))
  const directory = join(root, 'video-intent-batches')
  const files = (await readdir(directory)).filter(name => name.endsWith('.json'))
  expect(files).toHaveLength(1)
  const receipt = join(directory, files[0]!)
  await rm(receipt)
  await mkdir(receipt)
  await expect(approve(projection(current), board, root)).rejects.toMatchObject({ code: 'EISDIR' })
  expect(ask).toHaveBeenCalledTimes(1)
})

it('binds natural named and final-script requests to the original project and exact episode', async () => {
  const project = await ledger(), root = await ledger()
  const config = join(project, 'project_config.json')
  await writeFile(config, JSON.stringify({ jubian_script_id: 7753, project_bible: { title: '雪夜拾金' } }))
  const target: VideoPaymentTarget = { projectDir: project, scriptId: 7753, episode: 11 }
  for (const text of ['生成雪夜的第11集', '生成《雪夜拾金》的第11集',
    '照定稿把第11集做完，交付成片和同版剪映草稿', '请启动无人值守制作任务。生成第11集', '把第11集做完']) {
    const instruction = state(text, blank(project))
    expect(instruction.grant).toMatchObject({ kind: 'episodes', first: 11, last: 11, pack: null })
    captureEpisodeContext(root, operator.id, instruction)
    await expect(assertPaidVideoIntent(ctx, projection(instruction), operator, target, root)).resolves.toBeUndefined()
    await expect(assertPaidVideoIntent(ctx, projection(instruction), operator, { ...target, episode: 12 }, root)).rejects.toThrow('没有覆盖')
    await expect(assertPaidVideoIntent(ctx, projection(instruction), operator, { ...target, scriptId: 7241 }, root)).rejects.toThrow()
  }
  const other = state('生成隔壁剧的第11集', blank(project))
  captureEpisodeContext(root, operator.id, other)
  await expect(assertPaidVideoIntent(ctx, projection(other), operator, target, root)).rejects.toThrow('核实')
})

it('binds an explicitly named production to the workspace folder when the project has no title', async () => {
  const project = join(await ledger(), '雪夜拾金'), root = await ledger()
  await mkdir(project)
  await writeFile(join(project, 'project_config.json'), JSON.stringify({ jubian_script_id: 7753 }))
  const instruction = state('生成《雪夜拾金》的第11集', blank(project))
  captureEpisodeContext(root, operator.id, instruction)
  await expect(assertPaidVideoIntent(ctx, projection(instruction), operator,
    { projectDir: project, scriptId: 7753, episode: 11 }, root)).resolves.toBeUndefined()
})

it.each([
  ['每集候选成片归档后再做下一集', '归档本集候选成片'],
  ['每集正式交付后再做下一集', '正式成片、草稿验证和呈现'],
])('starts a sequential production with only the first episode authorized (%s)', async (clause, requiredEvidence) => {
  const project = await ledger(), root = await ledger()
  await writeFile(join(project, 'project_config.json'), JSON.stringify({ jubian_script_id: 7753 }))
  const instruction = state(`做完这部剧第8至9集，每集预算30元，${clause}`, blank(project))
  captureEpisodeContext(root, operator.id, instruction)
  const target = { projectDir: project, scriptId: 7753, episode: 8 }
  await expect(assertPaidVideoIntent(ctx, projection(instruction), operator, target, root)).resolves.toBe(3000)
  await expect(assertPaidVideoIntent(ctx, projection(instruction), operator, { ...target, episode: 9 }, root))
    .rejects.toThrow(requiredEvidence)
})

it.each([
  '启动无人值守制作任务',
  '按默认交付标准',
  '按定稿剧本制作第8集，每集预算0元',
  '按定稿剧本制作第8集，每集预算9007199254740991元',
  '按定稿剧本制作第8集，每集候选成片归档后再做下一集，每集正式交付后再做下一集',
])('does not authorize spending from an incomplete or conflicting production instruction (%s)', (text) => {
  expect(state(text).grant).toBeNull()
})

it('uses the requested HappyWan 480p for an exact natural episode range', async () => {
  const project = await ledger(), root = await ledger()
  await writeFile(join(project, 'project_config.json'), JSON.stringify({ jubian_script_id: 7753 }))
  const instruction = state('用 HappyWan 480p 无人值守生成第45至46集，不转高清', blank(project))
  const target: VideoPaymentTarget = { projectDir: project, scriptId: 7753, episode: 45,
    model: { modelId: 'happywan', resolution: '480p' } }
  captureEpisodeContext(root, operator.id, instruction)
  await expect(assertPaidVideoIntent(ctx, projection(instruction), operator, target, root)).resolves.toBeUndefined()
  await expect(assertPaidVideoIntent(ctx, projection(instruction), operator, { ...target, episode: 46 }, root)).resolves.toBeUndefined()
  for (const text of [
    '按剧本从第44集做到第46集，用 HappyWan 480p 无人值守制作，单集预算30元，交付成片和草稿',
    '按默认交付标准，用 HappyWan 480p 无人值守做完这部剧第 44～46 集，每集预算 30 元，无需转高清。',
  ]) {
    const full = state(text, blank(project))
    captureEpisodeContext(root, operator.id, full)
    for (const episode of [44, 45, 46]) {
      await expect(assertPaidVideoIntent(ctx, projection(full), operator, { ...target, episode }, root)).resolves.toBe(3000)
    }
    for (const episode of [43, 47]) {
      await expect(assertPaidVideoIntent(ctx, projection(full), operator, { ...target, episode }, root)).rejects.toThrow('没有覆盖')
    }
  }
  for (const mismatch of [{ projectDir: project, scriptId: 7753, episode: 45 }, { ...target, episode: 47 },
    { ...target, model: { modelId: 'happywan', resolution: '1080p' } },
    { ...target, model: { modelId: 'seedance2.5', resolution: '480p' } }]) {
    await expect(assertPaidVideoIntent(ctx, projection(instruction), operator, mismatch, root)).rejects.toThrow('没有覆盖')
  }
})

it('keeps a short submit reply within an existing verified grant without manufacturing a new one', async () => {
  const project = await ledger(), root = await ledger()
  await writeFile(join(project, 'project_config.json'), JSON.stringify({ jubian_script_id: 7753 }))
  const target: VideoPaymentTarget = { projectDir: project, scriptId: 7753, episode: 11 }
  const original = state('生成第11集', blank(project))
  captureEpisodeContext(root, operator.id, original)
  const approved = state('那你提交啊', original)
  expect(approved.grantId).toBe(original.grantId)
  await expect(assertPaidVideoIntent(ctx, projection(approved), operator, target, root)).resolves.toBeUndefined()
  await expect(assertPaidVideoIntent(ctx, projection(approved), operator, { ...target, episode: 12 }, root)).rejects.toThrow('没有覆盖')
  const moved = paidVideoIntent.apply(approved, { seq: SessionSeq(1), time: 1, type: 'working-directory/change',
    data: { cwd: directory } })
  expect(state('那你提交啊', moved).grant).toBeNull()
  const uncaptured = state('那你提交啊', state('生成第11集', blank(project)))
  captureEpisodeContext(root, operator.id, uncaptured)
  await expect(assertPaidVideoIntent(ctx, projection(uncaptured), operator, target, root)).rejects.toThrow('核实')
  for (const prior of ['', '先只预览第11集', '撤回刚才的生成授权']) {
    expect(state('那你提交啊', state(prior, blank(project))).grant).toBeNull()
  }
})

it.each([
  '生成雪夜的第11集吗？', '“生成雪夜的第11集”是示例', '生成雪夜的第11集，先只预览',
  '照定稿把第11集做完，等我确认后再提交', '照定稿把第11集做完，另外生成第12集',
  '请启动无人值守制作任务。生成第11集。暂停提交',
  '用 HappyWan 480p 无人值守生成第45至46集，先给我报价',
  '按默认交付标准，用 HappyWan 480p 无人值守做完这部剧第 44～46 集，只核对报价，无需转高清。',
  '按默认交付标准，用 HappyWan 480p 无人值守做完这部剧第 44～46 集，每集预算 30 元，先不要提交。',
])('never infers approval from a question, quotation or preparation condition: %s', (text) => {
  expect(state(text).grant).toBeNull()
})

it('keeps a preparation gate separate from reported instructions and episode counts', () => {
  const gated = state('先预览第8集，等我同意后再提交')
  expect(gated).toMatchObject({ interrupted: true, grant: null, previewRequest: { points: [{ unit: 'episode', values: [8] }] } })
  expect(state('我看过了，按预览生成', gated)).toMatchObject({ interrupted: true, grant: null, clarify: false })
  expect(state('我同意了，等别人回复后再发', gated).grant).toBeNull()
  expect(state('我确认了，按预览生成', gated).board).toMatchObject({ uniquePreview: true, terms: { priorRound: gated.messageId } })
  for (const text of ['帮我发一条通知，生成第8集', '生成第8、12两个整集', '生成第八、零两个整集',
    '生成8两集', '在这个项目里做完整部剧：' + directory + '\n先不要下单']) {
    const result = state(text)
    expect(result.grant, text).toBeNull()
    expect(result.board?.mode, text).not.toBe('execute')
  }
})

it('restricts replacements by the active project, original selection and explicit exceptions', () => {
  const original = state('生成第8集')
  const annotated = state('生成第8集首包(P3)视频', original)
  expect(annotated.board?.terms.choiceRound).toBe(original.grantId)
  expect(state('继续生成第12集，第13集只留预览', original)).toMatchObject({ interrupted: true, grant: null })
  const assignment = state('生成第8集，第12集只做预览')
  expect(state('跳过第20集', assignment)).toMatchObject({ interrupted: true, grant: null })
  const point = state('给第8集第一张卡做成视频')
  expect(state('跳过第10集', point)).toMatchObject({ interrupted: true, grant: null })
  expect(state('暂时把第8集放下吧', point).interrupted).toBe(true)
  expect(state('第8集只补没生成的包').boundary).toMatchObject({ missing: true })
  const locked = { ...blank(directory), projectId: 15 }
  expect(state('生成第8集,只补未生成的', locked)).toMatchObject({ boundary: { missing: true }, projectId: 15 })
  expect(state('项目15第8集只补没生成的包', locked).boundary).toMatchObject({ missing: true, project: 15 })
  expect(state('项目16第8集只补没生成的包', locked).boundary).toBeUndefined()
  const waiting = state('暂停第8集', original)
  expect(state('重新开始,生成第12集的缺包', waiting)).toMatchObject({ interrupted: true, grant: null })
  expect(state('生成第11集', state('生成第8集,复用原单'))).toMatchObject({ interrupted: true, grant: null })
})

it('never treats a missing receipt identity or an unchecked projected board as a paid reference', async () => {
  const root = await ledger()
  const initial = state('先看预览')
  const record = preparedVideoRecorder(ctx, projection(initial), operator, root, new Set())
  record?.({ ...board, key: '' })
  const scoped = state('生成第8集,第12集只做预览')
  const injected = paidVideoIntent.stateSchema.parse({ ...scoped, boundary: {
    source: scoped.messageId, project: board.scriptId, missing: false,
    slices: [{ episode: 8, unit: 'pack', include: [2], exclude: [] }],
  } })
  await expect(assertPaidVideoIntent(ctx, projection(injected), operator, board, root)).rejects.toThrow(/check_video_scope.*actions/u)
})

it('ties a counted execution to the actual selection without carrying over unrelated limits', () => {
  const picked = state('我选第8集P1和P2')
  expect(picked.grant).toBeNull()
  expect(state('这2张卡提交生成视频', picked).boundary).toMatchObject({
    choiceRound: picked.messageId, slices: [{ episode: 8, unit: 'pack', include: [1, 2], exclude: [] }],
  })
  expect(state('这3张卡提交生成视频', picked).boundary).toBeUndefined()
  const limited = state('生成第8集,本次预算不超过6元')
  expect(state('不用全做,只生成第8集P1', limited)).toMatchObject({ interrupted: true, grant: null })
})
