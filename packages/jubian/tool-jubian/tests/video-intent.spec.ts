import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Context } from '@deepseek-ai/cordis'
import type { Agent } from '@deepseek-ai/dsh-agent'
import { createUserMessage } from '@deepseek-ai/dsh-llm'
import { Session, SessionId, SessionLogOffset, SessionSeq, type SessionEvent, type SessionHeader } from '@deepseek-ai/dsh-session'
import { expect, it, onTestFinished, vi } from 'vitest'
import { assertPaidVideoIntent, confirmImplicitVideoTargets, paidVideoIntent, type VideoPaymentTarget } from '../src/video-intent.ts'

type State = ReturnType<typeof paidVideoIntent.stateSchema.parse>
const directory = join(tmpdir(), 'series')
const board: VideoPaymentTarget = { projectDir: directory, scriptId: 900000123, episode: 8, storyboardId: 123, pack: 2, key: 'p2' }
const header = Session.create(SessionId('intent-example')).header
const blank = (cwd?: string, inherited = 0) =>
  paidVideoIntent.init({ ...header, ...(cwd === undefined ? {} : { cwd }) }, SessionLogOffset(inherited))
function input(parts: string[], seq = 0): SessionEvent {
  return { seq: SessionSeq(seq), time: seq, type: 'user/message', surfaceOp: 'append', data: createUserMessage({
    source: { kind: 'user' }, content: parts.map(text => ({ type: 'text', text })) }) }
}
const state = (text: string, prev: State = blank(directory)) => paidVideoIntent.apply(prev, input([text]))
const permanent = state('无人值守生成整部剧')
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
  return folder
}
const ctx = new Context()

it('parses exact operator scopes and rejects invalid episode, pack and record bounds', () => {
  expect(state('请现在将第08集P2生成。').grant).toEqual({ kind: 'episodes', first: 8, last: 8, pack: 2 })
  expect(state('生成第8集第2镜').grant).toEqual({ kind: 'episodes', first: 8, last: 8, pack: 2 })
  expect(state('提交分镜卡#123').grant).toEqual({ kind: 'storyboard', id: 123 })
  expect(state('重试原任务123').grant).toEqual({ kind: 'retry', id: 123 })
  for (const command of ['重试任务0', '重试任务9999999999999999999', '生成第0集', '生成第9999999999999999999集',
    '生成第9至8集', '生成第8至9999999999999999999集', '生成第8集第00镜', '生成第8集P9999999999999999999',
    '生成第8至9集第2镜']) expect(state(command).grant, command).toBeNull()
})

it('requires an unambiguous instruction to start the paid project named in a multisection brief', () => {
  const p = '按顺序完成《测试剧》第05～09集，剧变项目900000123。'
  const tail = '\n实际付费生成已经授权。\n现在开始。'
  expect(state(p + tail).projectId).toBe(900000123)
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
  const approved = await attempt(implicit, [board, { ...board, key: 'p3', episode: null }])
  expect(approved?.keys).toEqual(new Set(['p2', 'p3']))
  await expect(assertPaidVideoIntent(ui, projection(implicit), operator, board, root, approved)).resolves.toBeUndefined()
  for (const [s, target] of [[implicit, { ...board, key: '' }], [implicit, { ...board, key: 'other' }],
    [state('只预览'), board]] as [State, VideoPaymentTarget][]) {
    await expect(assertPaidVideoIntent(ui, projection(s), operator, target, root, approved)).rejects.toThrow('没有覆盖')
  }
})
