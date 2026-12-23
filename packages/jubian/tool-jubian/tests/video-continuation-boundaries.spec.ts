import { mkdir, mkdtemp, readFile, realpath, rename, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import AgentRegistry from '@deepseek-ai/dsh-agent'
import AgentLoop from '@deepseek-ai/dsh-agent-loop'
import { JubianLedger } from '@deepseek-ai/dsh-jubian'
import Llm, { createUserMessage, ToolCallId } from '@deepseek-ai/dsh-llm'
import SessionStore, { SESSION_FORMAT_VERSION, Session, SessionId } from '@deepseek-ai/dsh-session'
import SessionProjections from '@deepseek-ai/dsh-session-projection'
import SystemPrompt from '@deepseek-ai/dsh-system-prompt'
import * as NativeExecutor from '@deepseek-ai/dsh-tool-executor-native'
import { executeToolFixture } from '@deepseek-ai/dsh-tool-testkit'
import Tools from '@deepseek-ai/dsh-tools'
import { describe, expect, it, onTestFinished, vi } from 'vitest'
import { MockAdapter, textResponse } from '../../../core/agent-loop/tests/mock-adapter.ts'
import { MemoryCredentials } from '../../../credentials/credentials/tests/memory.ts'
import { configurationFixture } from '../../../settings/settings/tests/configuration-fixture.ts'
import { boardContext } from '../src/board-context.ts'
import * as Jubian from '../src/index.ts'
import {
  narrowPlan, operatorParts, operatorProof, proposalRelation, scopedExistingOutputWork, separateHdWork, withinSelection,
} from '../src/operator-boundary.ts'
import { activePlanAside, progressAside } from '../src/progress-aside.ts'
import { contextPath, paidVideoIntent } from '../src/video-intent.ts'

const order = '请按剧本生成第5到6集视频。'
const episode = (number: number) => ({ episode: number, unit: 'episode', include: [], exclude: [] })
const proof = (text: string) => operatorProof(text, 'operator', undefined, true, undefined, text)

type VideoIntent = ReturnType<typeof paidVideoIntent.apply>

function dialogue() {
  const id = SessionId('video-continuation')
  const session = Session.create(id, undefined, { id, version: SESSION_FORMAT_VERSION, createdAt: 0, isSeeded: false, cwd: process.cwd() })
  let state: VideoIntent = paidVideoIntent.init(session.header, session.inheritedEventCount)
  return (text: string) => {
    const message = createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text }] })
    const event = session.append('user/message', message, { surfaceOp: 'append' })
    state = paidVideoIntent.apply(state, event)
    return state
  }
}

function expectNoOrder(state: VideoIntent) {
  expect(state.boundary).toBeUndefined()
  expect(state.board?.mode).not.toBe('execute')
  expect(state.grant).toBeNull()
}

describe('an observation or finishing duty needs an existing production assignment', () => {
  const preservesWhileLive = (texts: string[]) => {
    it.each(texts)('preserves the original two episodes only while live: %s', (text) => {
      const say = dialogue()
      expectNoOrder(say(text))
      const assigned = say(order)
      expect(assigned.boundary).toEqual({ source: assigned.messageId, slices: [episode(5), episode(6)], missing: false })
      expect(say(text)).toBe(assigned)
      expectNoOrder(say('先暂停，等我通知。'))
      expectNoOrder(say(text))
    })
  }

  preservesWhileLive(['第5集有回片了吗？', '第5集还没出片么？'])

  it('preserves the original two episodes only while live: 进度如何，跟我汇报。', async () => {
    const text = '进度如何，跟我汇报。'
    const say = dialogue()
    expectNoOrder(say(text))
    const assigned = say(order)
    expect(assigned.boundary).toEqual({ source: assigned.messageId, slices: [episode(5), episode(6)], missing: false })
    expect(say(text)).toStrictEqual({ ...assigned, requireOriginalProject: true })
    expectNoOrder(say('先暂停，等我通知。'))
    const stopped = say(text)
    expectNoOrder(stopped)
    expect(stopped).toMatchObject({ interrupted: true, grantId: null })

    const native = await checkedCard(order)
    const projection = await native.ctx.sessionProjections.register(paidVideoIntent)
    const original = projection.stateOf(native.agent.session)
    if (!original.grantId) throw new Error('Missing original production assignment')
    expect(original.boundary).toEqual({ source: original.messageId, slices: [episode(5), episode(6)], missing: false })
    const path = contextPath(native.ledger.root, native.agent.id, original.grantId)
    expect(await readFile(path, 'utf8')).toBe(JSON.stringify('7'))
    await native.say(text)
    expect(projection.stateOf(native.agent.session)).toStrictEqual({ ...original, requireOriginalProject: true })

    const parked = path + '.med465-offline'
    await rename(path, parked)
    try {
      const unbound = await native.check()
      expect(unbound.value, JSON.stringify(unbound.value)).toMatchObject({
        put_sent: false, items: [{ ...native.card, status: 'not_covered' }],
        scope_recovery: { reason: 'scope_unresolved', grants_approval: false } })
      expect(unbound.value).toHaveProperty('items.0.reason', expect.stringContaining('无法核实原制作指令绑定的剧变项目'))
      expect(unbound.value).not.toHaveProperty('actions.checked_ref')
      expect((await native.submit()).isError).toBe(true)
      expect(native.writes).toEqual([])
      expect(await native.ledger.records()).toEqual([])
    } finally { await rename(parked, path) }

    expect(await native.check()).toMatchObject({ isError: false, value: { put_sent: false, actions: native.actions,
      items: [{ ...native.card, status: 'covered' }], selection: { idempotency_keys: [native.idempotencyKey] } } })
    const paid = { storyboard_id: 92, idempotency_key: native.idempotencyKey }
    expect(await native.submit()).toMatchObject({ isError: false, value: { results: [{ ...paid, put_sent: true, replayed: false }] } })
    expect(await native.submit()).toMatchObject({ isError: false, value: { results: [{ ...paid, put_sent: false, replayed: true }] } })
    const charged = await native.ledger.records()
    expect(charged).toMatchObject([{ idempotency_key: native.idempotencyKey, script_id: 7, outcome: 'accepted',
      video_storyboard_id: 92, quoted_amount: '0.50', quote_unit: 'CNY' }])

    const pending = await native.prepare(24)
    const preflight = await pending.check()
    expect(preflight.value).toMatchObject({ put_sent: false, items: [{ ...pending.card, status: 'covered' }] })
    const value: unknown = preflight.value
    if (!value || typeof value !== 'object' || !('actions' in value) || !value.actions || typeof value.actions !== 'object'
      || !('checked_ref' in value.actions) || typeof value.actions.checked_ref !== 'string') {
      throw new Error('Missing checked original-project receipt')
    }
    const checkedRef = value.actions.checked_ref
    await native.say('换到项目91。')
    await native.say(text)
    const moved = projection.stateOf(native.agent.session)
    expectNoOrder(moved)
    expect(moved.projectRedirect).toMatchObject({ scriptId: 91 })
    const outside = await pending.check()
    expect(outside.value).toMatchObject({ put_sent: false, items: [{ ...pending.card, status: 'not_covered' }],
      scope_recovery: { reason: 'project_unverified', grants_approval: false } })
    expect(outside.value).not.toHaveProperty('actions.checked_ref')
    expect((await pending.send({ ...pending.proposal, checked_ref: checkedRef })).isError).toBe(true)
    expect(native.writes).toMatchObject([{ method: 'PUT', path: '/aigc/storyboard', body: { scriptId: 7, id: 92, isGenerate: 1 } }])
    expect(await native.ledger.records()).toEqual(charged)
    expect(await native.ledger.find(pending.idempotencyKey)).toBeUndefined()
    expect(native.ask).not.toHaveBeenCalled()
  })

  preservesWhileLive([
    '制作你继续做，等这批都做完我来剪辑。', '视频你接着做，成片我验收。',
    '从已生成的视频里提取首个对白后继续任务，电话音可以作为首个对白。',
  ])

  it.each([
    '进度如何？顺带告诉我一下。', '照之前的任务做，你出片后我审。', '按原来的来，你出片后我审。',
  ])('keeps a qualified follow-up pinned to the same project: %s', (text) => {
    const say = dialogue()
    const assigned = say(order)
    expect(assigned.boundary?.slices).toEqual([episode(5), episode(6)])
    expect(say(text)).toEqual({ ...assigned, requireOriginalProject: true })
    const moved = say('换到项目91。')
    expectNoOrder(moved)
    expect(moved.projectRedirect).toEqual({ source: moved.messageId, scriptId: 91 })
    expectNoOrder(say(text))
  })

  it.each([
    '顺带告诉我。', '你出片后我审。', '你出片后同事审。', '不用等我说继续。',
    '进度如何？按原来的来。', '照旧推进。', '忙你的，原计划不变。', '手上的任务照常推进。',
    '忙你手上的活吧，原计划不变。', '你的工作照常推进。', '你手上的工作先改方向。',
    '视频你继续做。', '你继续做着，进度如何？顺带告诉我一下。',
    '视频你接着做，等这批有结果我来剪辑。', '视频你继续做，进度如何？顺带告诉我一下。',
  ])('cannot start or revive paid work from a follow-up alone: %s', (text) => {
    const alone = dialogue()(text)
    expectNoOrder(alone)
    expect(alone.evidence?.missing).toEqual(['coordinates'])
    const say = dialogue()
    expect(say(order).boundary?.slices).toEqual([episode(5), episode(6)])
    const followup = say(text)
    expect(followup.grant).toBeNull()
    expect(followup.board?.mode).not.toBe('execute')
    expectNoOrder(say('全项目暂停。'))
    const repeated = say(text)
    expectNoOrder(repeated)
    expect(repeated).toMatchObject({ interrupted: true, grantId: null })
  })

  it.each([
    '只告诉我进度。', '你手上的活改由同事制作。', '同事负责第5集视频。', '全项目暂停。',
    '视频你继续做，等这批做完我先确认。', '视频你继续做，等那批做完我来剪辑。', '等这批做完我来剪辑。',
  ])('does not lift a restriction with a later question: %s', (text) => {
    const say = dialogue()
    expect(say(order).boundary?.slices).toEqual([episode(5), episode(6)])
    const changed = say(text)
    expectNoOrder(changed)
    expect(changed).toMatchObject({ interrupted: true, grantId: null })
    expectNoOrder(say('进度如何？'))
  })

  it('distinguishes a retrospective result from a request to obtain one', () => {
    const sameTask = boardContext.neutralContinuation
    expect(progressAside('第5集有回片了吗?', sameTask)).toBe(true)
    expect(progressAside('第5集有回片了吗?')).toBe(false)
    expect(progressAside('第5集重新出回片了吗?', sameTask)).toBe(false)
    expect(progressAside('第5集还没有做完吗?')).toBe(true)
    expect(progressAside('进度如何,跟我汇报')).toBe(true)
    expect(progressAside('进度如何,跟我汇报,先停下')).toBe(false)
    expect(activePlanAside('收到,这1包有结果了吗?', sameTask)).toBe(true)
    expect(activePlanAside('收到,这1包有结果了吗?,改成第7集', sameTask)).toBe(false)
  })

  it('keeps both measurements but neither an empty conjunction nor a stop in a report', () => {
    const sameTask = boardContext.neutralContinuation
    expect(operatorParts.statusFragments(' , ; ... ', true)).toEqual([])
    expect(progressAside(' , ; ... ')).toBe(false)
    expect(operatorParts.statusFragments('当前进度,以及还要多久?', true)).toEqual(['当前进度', '以及还要多久'])
    expect(progressAside('当前进度,以及还要多久?', sameTask)).toBe(true)
    expect(progressAside('当前进度,以及?', sameTask)).toBe(false)
    expect(progressAside('按目前的速度,还要多久?', sameTask)).toBe(true)
    expect(progressAside('按目前的速度,先暂停', sameTask)).toBe(false)
    expect(progressAside('目前进度和费用分别是多少?', sameTask)).toBe(true)
    expect(progressAside('目前进度和费用分别是多少,别继续了', sameTask)).toBe(false)
    expect(activePlanAside('收到,,这1包有结果了吗?', sameTask)).toBe(true)
  })
})

describe('current production and editorial assignments', () => {
  it.each([
    ['暂停制作', 'all'], ['全项目暂停', 'project'], ['剩下的不要继续', 'other'], ['其余别恢复', 'other'],
    ['之前暂停了', 'past'], ['刚才全部暂停了', 'past'], ['之前暂停', undefined], ['之前全剧暂停了', undefined],
    ['之前其他集暂停了', undefined], ['制作之前暂停了', undefined], ['暂停继续', undefined], ['继续暂停制作', undefined],
  ] as const)('keeps the tense and scope of %s', (text, kind) => {
    expect(boardContext.productionStopPart(text)).toBe(kind)
    if (kind === 'past') expect(boardContext.stoppedProduction(text)).toBeUndefined()
  })

  it('distinguishes a waiver of the next prompt from waiting and pausing other episodes', () => {
    expect(boardContext.ongoingPlan('不用等我说继续')).toBe('withoutWait')
    expect(boardContext.ongoingPlan('先等我确认再继续')).toBeUndefined()
    expect(boardContext.remainderContinuation('其他集照常继续')).toBe(true)
    expect(boardContext.remainderContinuation('其他集照常暂停')).toBe(false)
  })

  it('recognizes a social transition without turning it into a new assignment', () => {
    expect(boardContext.taskTransition('收到这批做')).toBe(true)
    expect(boardContext.taskTransition('好你做')).toBe(false)
    expect(boardContext.taskTransition('好'.repeat(128))).toBe(true)
    expect(boardContext.taskTransition('好'.repeat(129))).toBe(false)
    expect(proof('收到这批做').boundary).toBeUndefined()
  })

  it('requires a completed output for personal review and a named actor for editing', () => {
    expect(boardContext.personalReview('我来审核')).toBe(false)
    expect(boardContext.personalReview('成片我自己验收')).toBe(true)
    expect(boardContext.continuationRole('同事负责终审')).toBeUndefined()
    expect(boardContext.continuationRole('成片由我验收')).toBe('review')
    expect(boardContext.ownEdit('同事', '自己剪辑')).toBe(false)
    expect(boardContext.ownEdit('我', '自己剪辑')).toBe(true)
    expect(operatorParts.scopedPostRole('你只负责做字幕')).toBe('limited')
    expect(operatorParts.scopedPostRole('你只负责审核字幕')).toBeUndefined()
  })

  it('separates recurring review waivers only from an explicit episode order', () => {
    expect(boardContext.reviewHandoff('生成第5集视频,不用逐集等我确认')).toBe('生成第5集视频')
    expect(boardContext.reviewHandoff('生成第5集视频,不用等我确认')).toBeUndefined()
    expect(boardContext.reviewHandoff('生成视频,不用逐集等我确认')).toBeUndefined()
    expect(boardContext.reviewHandoff('生成第5集视频,不用等我再说1遍')).toBe('生成第5集视频')
  })

  it.each([
    ['在视频里加字幕', true], ['在成片中处理配乐', true], ['在视频上加字幕', false],
  ] as const)('retains exactly the episode covered by a distinct editing clause: %s', (edit, separate) => {
    const result = proof('生成第5集视频,' + edit)
    if (separate) {
      expect(result.boundary).toEqual({ source: 'operator', slices: [episode(5)], missing: false })
      expect(result.evidence.clauses[1]?.roles).toEqual(['finishing', 'editorial_handoff'])
    } else {
      expect(result.boundary).toBeUndefined()
      expect(result.evidence.missing).toEqual(['immediate_action'])
    }
  })

  it('retains the episode from an editorial topic only when the action has no competing subject', () => {
    expect(proof('我给第5集做字幕,你生成视频').boundary?.slices).toEqual([episode(5)])
    expect(proof('我给第5集做字幕,你生成第6集视频').boundary).toBeUndefined()
    const implicit = '第5集视频,请生成视频'
    const conflicting = '第5集视频,请生成第6集视频'
    expect(proof(implicit).boundary?.slices).toEqual([episode(5)])
    expect(proposalRelation(implicit, 'operator')).toEqual(proof(implicit).boundary)
    expect(proof(conflicting).evidence.missing).toEqual(['immediate_action'])
    expect(proposalRelation(conflicting, 'operator')).toBeUndefined()
    expect(proposalRelation('第5集所有分镜', 'operator')).toBeUndefined()
  })

  it.each([
    ['转交甲方生成视频', '转交你制作视频', '第5集视频转交甲方生成'],
    ['留给甲方生成视频', '交给你生成视频', '第5集视频留给甲方生成'],
  ])('distinguishes a third party from the operator: %s', (outside, direct, transferred) => {
    expect(operatorParts.transferredProduction(outside)).toBe(true)
    expect(operatorParts.transferredProduction(direct)).toBe(false)
    expect(proof(transferred).boundary).toBeUndefined()
    expect(proof('第5集视频交给你做').boundary?.slices).toEqual([episode(5)])
  })

  it('requires both a source and an explicit sampling policy to continue a voice workflow', () => {
    const sequence = '从已生成的视频里提取首个对白后继续任务'
    expect(boardContext.voiceWorkflowContinuation(sequence)).toBe(false)
    expect(boardContext.voiceWorkflowContinuation(sequence + ',电话音作为首个对白')).toBe(false)
    expect(boardContext.voiceWorkflowContinuation(sequence + ',电话音可以作为首个对白')).toBe(true)
  })

  it('does not infer an episode or HD instruction from a reference to existing work', () => {
    expect(operatorParts.existingOutputEpisode('原视频已经有了')).toBeUndefined()
    expect(operatorParts.existingOutputEpisode('第5集已有视频')).toBe(5)
    expect(scopedExistingOutputWork('只处理清晰度')).toBe(false)
    expect(scopedExistingOutputWork('只处理清晰度', true)).toBe(true)
    expect(scopedExistingOutputWork('只处理原片分辨率')).toBe(true)
    expect(separateHdWork('生成视频,生成后转高清', true)).toBeUndefined()
    expect(separateHdWork('生成第5集视频,生成后转高清', true)).toEqual({ remaining: '生成第5集视频', reserved: new Set() })
  })
})

describe('explicit card and project scope', () => {
  it.each(['请写好第5集所有分镜。', '只整理第5集分镜，不生成视频。', '第5集所有分镜', '第5集分镜卡已写好。'])(
    'does not equate a storyboard subject with paid video: %s', (text) => {
      const state = dialogue()(text)
      expectNoOrder(state)
      expect(state.evidence?.missing).toEqual(['immediate_action'])
    })

  it('requires the complete storyboard object and explicit filming action for one episode', () => {
    expect(operatorParts.wholeStoryboardAction('开拍所有分镜')).toBeUndefined()
    expect(operatorParts.wholeStoryboardAction('第5集开拍')).toBeUndefined()
    expect(operatorParts.wholeStoryboardAction('第5集全部视频开拍')).toBeUndefined()
    expect(operatorParts.wholeStoryboardAction('第5集所有分镜开拍')).toBe('第5集开拍')
    expect(operatorParts.materialOutcome('把分镜脚本制成视频')).toBeUndefined()
    expect(operatorParts.materialOutcome('把照片制成视频')).toBeUndefined()
    expect(operatorParts.materialOutcome('把分镜制成视频')).toEqual({ kind: 'storyboard', predicate: '把分镜制成视频' })
    expect(operatorParts.materialOutcome('把原片剪成视频')).toEqual({ kind: 'edit' })
  })

  it('uses all existing shots only with an explicit preceding video order', () => {
    const basis = '所有镜头用现有分镜'
    const main = '第5集视频直接生成'
    expect(boardContext.collect([main, basis])[1]).toEqual({ raw: basis, text: '', inventoryInput: true, completeInput: true })
    expect(boardContext.collect(['', basis])[1]?.completeInput).toBeUndefined()
    expect(boardContext.collect([main, '夜景镜头用现有分镜'])[1]?.completeInput).toBeUndefined()
  })

  it('requires an actual card readiness fact before resolving a reference to these cards', () => {
    const command = '按这些卡生成视频'
    expect(boardContext.preparedCardAction('草稿已经建好了', command)).toBeUndefined()
    expect(boardContext.preparedCardAction('分镜卡已准备好', command)).toBe('生成视频')
    expect(boardContext.preparedCards('我已准备好素材', command)).toBe(false)
    expect(boardContext.preparedCards('我已提交卡片', command)).toBe(false)
    expect(boardContext.preparedCards('我已经建好分镜卡', command)).toBe(true)
    expect(proof('请用这些分镜卡生成视频').evidence.missing).toEqual(['prior_selection'])
  })

  it('rejects conflicting pack withdrawals and incomplete pack starts', () => {
    expect(operatorParts.packOmission('第5集跳过P2不要')).toBeUndefined()
    expect(operatorParts.packOmission('第5集P2不要做')).toEqual({ episode: 5, unit: 'pack', values: [2] })
    expect(operatorParts.availablePackStart('视频可以制作了,开始吧')).toBeUndefined()
    expect(operatorParts.availablePackStart('第5集P2视频可以制作了,开始吧')).toBe('第5集P2视频制作')
    expect(operatorParts.directPackProduct('第5集P2生成视频')).toEqual({ episode: 5, pack: 2 })
    expect(operatorParts.directPackProduct('第5集P0生成视频')).toBeUndefined()
    expect(operatorParts.directPackProduct('第0集P2生成视频')).toBeUndefined()
    expect(operatorParts.directPackProduct('第9999集P1生成视频')).toEqual({ episode: 9999, pack: 1 })
    expect(operatorParts.directPackProduct('第10000集P1生成视频')).toBeUndefined()
  })

  it('does not promote a bare amount or a pack exception into an episode remainder', () => {
    for (const text of ['从第5集起连续1集生成视频', '生成第5集视频,其他集不用']) {
      expect(proof(text).boundary).toEqual({ source: 'operator', slices: [episode(5)], missing: false })
    }
    for (const text of ['5集生成视频,其他集不用', '生成第5集视频,其他包不用']) {
      const result = proof(text)
      expect(result.boundary).toBeUndefined()
      expect(result.evidence.missing).toEqual(['immediate_action'])
    }
  })

  it('keeps one selected model reference and refuses conflicting menu evidence', () => {
    expect(boardContext.modelLabel('分辨率沿用')).toBeUndefined()
    expect(boardContext.modelLabel('模型用之前的')).toBeUndefined()
    expect(boardContext.modelLabel('第5集模型用当前的')).toBe(3)
    const menu = { modelId: 'happywan', resolution: '480p', label: boardContext.modelLabel,
      reference: { seq: 42, read: boardContext.menuModelReference, style: (part: string) => boardContext.retainedStyle.test(part) } }
    const select = (text: string) => operatorProof(text, 'owner', undefined, true, menu, text)
    const current = '生成第5集视频,模型保持当前选项'
    expect(select(current).boundary).toMatchObject({ modelId: 'happywan', resolution: '480p', selectedModel: true, menuReferenceSeq: 42 })
    const duplicate = select(current + ',沿用现在的模型选项')
    expect(duplicate.boundary).toBeUndefined()
    expect(duplicate.evidence.missing).toEqual(['settings'])
  })

  it('intersects episode, pack, project and price without granting a replacement project', () => {
    const original = proof('项目7第5集P1和P2都生成视频,每集上限6元').boundary
    const request = (text: string) => operatorProof(text, 'worker').boundary
    const selected = request('项目7第5集P2生成视频,每集上限9元')
    if (!original || !selected) throw Error('Expected scoped video orders')
    const narrowed = narrowPlan(original, selected)
    expect(narrowed).toEqual({ ...selected, episodeCeiling: 600 })
    const slice = narrowed?.slices[0]
    if (!slice) throw Error('Expected one selected pack')
    expect(withinSelection(slice, { pack: 2 })).toBe(true)
    expect(withinSelection(slice, { pack: 1 })).toBe(false)
    for (const text of ['项目8第5集P2生成视频', '项目7第5集P3生成视频', '项目7第6集P2生成视频']) {
      const proposed = request(text)
      if (!proposed) throw Error('Expected an explicit proposal')
      expect(narrowPlan(original, proposed)).toBeUndefined()
    }
    expect(original.slices[0]?.include).toEqual([1, 2])
  })
})

async function checkedCard(instruction: string) {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'continuation-')))
  const ledger = new JubianLedger({ root: join(root, 'ledger') })
  const baseUrl = 'https://127.0.0.1'
  vi.stubEnv('DSH_HOME', root)
  onTestFinished(async () => {
    vi.unstubAllEnvs()
    await rm(root, { recursive: true, force: true })
  })
  await mkdir(ledger.root)
  await writeFile(join(root, 'project_config.json'), JSON.stringify({ jubian_script_id: 7 }))
  await writeFile(join(ledger.root, 'authorization.json'), JSON.stringify({
    version: 1, projects: { 7: { limit: '5', unit: 'CNY', estimates: { storyboard_native_submit: '1' } } },
  }))
  const model = { platformId: 'YU_DIAN', modelId: 'happywan', standardId: 11, genType: 3, modelGenerationTypeId: 7,
    videoStandardId: 91, duration: 8, ratio: '9:16', resolution: '480p', genNum: 1, materialList: [], backupModelList: [] }
  const image = baseUrl + '/cat.png'
  const rows = [92, 24].map((id, index) => ({ scriptId: 7, episodeId: 305, episodeCount: 5, sortOrder: index, id,
    storyboardName: 'EP05-P' + String(index + 1), isGenerate: 0,
    modelConfig: JSON.stringify({ ...model, prompt: '@[小猫](cat) 月夜树下，只有一只小猫，没有人物。' }),
    storyboardMaterialList: [{ materialAssetId: 32, assetId: 'asset-cat', fileName: '小猫', materialKey: 'cat',
      materialType: 'image', materialUrl: image, sortOrder: 1 }] }))
  const writes: unknown[] = []
  const transport = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
    const url = new URL(input instanceof Request ? input.url : String(input))
    const path = url.pathname
    const method = init?.method ?? (input instanceof Request ? input.method : 'GET')
    let data: unknown
    if (url.origin !== baseUrl) throw Error('External request')
    if (method !== 'GET') {
      const body: unknown = typeof init?.body === 'string' ? JSON.parse(init.body) : null
      writes.push({ method, path, body })
      if (method !== 'PUT' || path !== '/aigc/storyboard') throw Error('Unexpected write: ' + path)
      data = 1
    } else if (path === '/aigc/storyboard/list') data = { rows, total: rows.length, hasMore: false }
    else if (path === '/aigc/storyboard/92' || path === '/aigc/storyboard/24') data = rows.find(row => path.endsWith('/' + String(row.id)))
    else if (path === '/aigc/storyboard/byStoryboard/92' || path === '/aigc/storyboard/byStoryboard/24') data = { rows: [], total: 0 }
    else if (path === '/model/charge/getSelectList') data = [{ ...model, id: 11, genTypes: [{ id: 7, type: 3 }],
      videoStandards: [{ id: 91, ratio: model.ratio, resolution: model.resolution, genNum: 1 }] }]
    else if (path === '/aigc/asset/32') data = { id: 32, scriptId: 7, assetUrl: image, name: '小猫' }
    else if (path === '/aigc/material/list') data = { total: 1, rows: [{ id: 32, scriptId: 7, assetId: 32,
      hsAssetId: 'asset-cat', assetUrl: image, assetName: '小猫', hsAssetStatus: 'Active', isUsed: 1 }] }
    else if (path === '/admin/aigc/video/task/list') data = { rows: [], total: 0 }
    else throw Error('Unexpected request: ' + path)
    return Response.json({ code: 200, data })
  })
  onTestFinished(() => { transport.mockRestore() })

  const { ctx } = await configurationFixture({ hmr: false, rows: [
    { id: 'prompt', name: 'cordis:prompt' }, { id: 'tools', name: 'cordis:tools' },
    { id: 'executor', name: 'cordis:executor' },
    { id: 'credentials', name: 'cordis:credentials', config: { JUBIANAI_ADMIN_TOKEN: 'offline' } },
    { id: 'jubian', name: 'cordis:jubian', config: { baseUrl, workspaceSecrets: false, ledgerRoot: ledger.root,
      requireVideoIntent: true, generationWatch: false } },
  ], builtins: { prompt: SystemPrompt, tools: Tools, executor: NativeExecutor, credentials: MemoryCredentials, jubian: Jubian } })
  await ctx.plugin(Llm)
  await ctx.plugin(SessionStore)
  await ctx.plugin(SessionProjections)
  await ctx.plugin(AgentRegistry)
  await ctx.plugin(AgentLoop, { agents: [] })
  ctx.llm.registerAdapter(['mock'], new MockAdapter(Array.from({ length: 4 }, () => textResponse('OK'))))
  const agent = await ctx.agentLoop.create(SessionId('continuation'), { provider: 'mock', model: 'mock' }, { cwd: root })
  const ask = vi.fn(async () => ({ answers: [{ selected: ['仅保留预览'] }] }))
  ctx.provide('userQuestions', { ask })
  const say = async (text: string) => {
    agent.followup(createUserMessage({ content: [{ type: 'text', text }], source: { kind: 'user' } }))
    await agent.whenIdle()
  }
  let calls = 0
  const invoke = (args: Record<string, unknown>) => executeToolFixture(ctx, { callId: ToolCallId('call-' + String(++calls)),
    name: 'jubian_storyboard', arguments: args, agent, signal: new AbortController().signal })
  await say(instruction)
  const prepare = async (storyboardId: number) => {
    const prepared = await invoke({ method: 'prepare_video', storyboard_id: storyboardId, project_dir: root })
    expect(prepared.isError).toBe(false)
    const { preview_path, idempotencyKey } = prepared.value as { preview_path: string; idempotencyKey: string }
    const video_previews = [{ preview_path, idempotency_key: idempotencyKey, estimated_cost_cny: '0.50', estimate_basis: 'fixture' }]
    const proposal = { operation: 'generate', script_id: 7, include: [storyboardId] }
    const card = { script_id: 7, storyboard_id: storyboardId, episode: 5, idempotency_key: idempotencyKey }
    const check = () => invoke({ method: 'check_video_scope', video_previews, actions: proposal })
    const send = (actions: typeof proposal & { checked_ref: string }) => invoke({ method: 'submit_video_batch', video_previews, actions })
    return { check, send, proposal, idempotencyKey, card }
  }
  const { check, send, proposal, idempotencyKey, card } = await prepare(92)
  const checked = await check()
  const checkedRef: unknown = expect.stringMatching(/^[a-f0-9]{64}$/u)
  expect(checked).toMatchObject({ isError: false, value: { put_sent: false, items: [{ ...card, status: 'covered' }],
    actions: { ...proposal, checked_ref: checkedRef },
    selection: { idempotency_keys: [idempotencyKey] } } })
  const { actions } = checked.value as { actions: typeof proposal & { checked_ref: string } }
  const submit = () => send(actions)
  expect(writes).toEqual([])
  expect(await ledger.records()).toEqual([])
  return { ctx, agent, ledger, writes, say, check, submit, ask, idempotencyKey, card, actions, prepare }
}

describe('a checked video on the native executor', () => {
  const single = '请生成第5集P1的视频。'

  it('does not carry the P1 assignment or receipt over to P2 of the same episode', async () => {
    const { say, prepare, actions, ledger, writes, ask, idempotencyKey } = await checkedCard(single)
    await say('第5集有回片了吗？')
    const other = await prepare(24)
    expect(other.idempotencyKey).not.toBe(idempotencyKey)
    const check = await other.check()
    expect(check).toMatchObject({ isError: false, value: { put_sent: false, items: [{ ...other.card, status: 'not_covered' }],
      scope_recovery: { grants_approval: false } } })
    expect(check.value).not.toHaveProperty('actions')
    const message: unknown = expect.stringContaining('原预览不一致')
    expect(await other.send(actions)).toMatchObject({ isError: true, error: { message } })
    expect(ask).not.toHaveBeenCalled()
    expect(writes).toEqual([])
    expect(await ledger.records()).toEqual([])
  })

  it.each([
    [single, '第5集有回片了吗？'], [single, '制作你继续做，等这批都做完我来剪辑。'],
    [order, '进度如何？顺带告诉我。'],
  ])('retains the same card and never buys twice: %s / %s', async (instruction, text) => {
    const { say, ask, check, submit, card, actions, writes, ledger, idempotencyKey } = await checkedCard(instruction)
    await say(text)
    expect(await check()).toMatchObject({ isError: false, value: { put_sent: false, actions,
      items: [{ ...card, status: 'covered' }], selection: { idempotency_keys: [idempotencyKey] } } })
    expect(writes).toEqual([])
    expect(await ledger.records()).toEqual([])

    const decision = { status: 'reconcile_required', total: 1, submitted: 0, reconcile_required: 1 }
    const result = { idempotency_key: idempotencyKey, storyboard_id: 92, status: 'reconcile_required', outcome: 'accepted' }
    expect(await submit()).toMatchObject({ isError: false, value: { ...decision,
      results: [{ ...result, put_sent: true, replayed: false }] } })
    expect(writes).toMatchObject([{ method: 'PUT', path: '/aigc/storyboard', body: { scriptId: 7, id: 92, isGenerate: 1 } }])
    const record = await ledger.find(idempotencyKey)
    expect(record).toMatchObject({ idempotency_key: idempotencyKey, method: 'storyboard_native_submit', outcome: 'accepted',
      script_id: 7, video_storyboard_id: 92, quoted_amount: '0.50', quote_unit: 'CNY' })
    expect(await submit()).toMatchObject({ isError: false, value: { ...decision,
      results: [{ ...result, put_sent: false, replayed: true }] } })
    expect(writes).toHaveLength(1)
    expect(await ledger.records()).toEqual([record])
    expect(ask).not.toHaveBeenCalled()
  })

  it.each([
    ['暂停制作。', 'paused'], ['换到项目91。', 'project_unverified'], ['同事负责第5集视频。', 'scope_unresolved'],
    ['只整理第5集分镜，不生成视频。', 'scope_unresolved'], ['只告诉我进度。', 'scope_unresolved'],
  ])('rejects both a fresh check and the old receipt after a progress question following %s', async (change, reason) => {
    const { say, ask, check, submit, card, writes, ledger, idempotencyKey } = await checkedCard(single)
    await say(change)
    await say('第5集有回片了吗？')
    const updated = await check()
    expect(updated).toMatchObject({ isError: false, value: { put_sent: false, items: [{ ...card, status: 'not_covered' }],
      scope_recovery: { reason, grants_approval: false } } })
    expect(updated.value).not.toHaveProperty('actions')
    const message: unknown = expect.stringContaining('check_video_scope')
    expect(await submit()).toMatchObject({ isError: true, error: { message } })
    expect(writes).toEqual([])
    expect(ask).not.toHaveBeenCalled()
    expect(await ledger.find(idempotencyKey)).toBeUndefined()
    expect(await ledger.records()).toEqual([])
  })
})
