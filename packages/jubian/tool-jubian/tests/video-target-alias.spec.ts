import { expect, it } from 'vitest'
import { createUserMessage } from '@deepseek-ai/dsh-llm'
import { Session, SessionId, SessionLogOffset, SessionSeq, type SessionEvent } from '@deepseek-ai/dsh-session'
import { actionState, paidVideoIntent } from '../src/video-intent.ts'
import { resolveBoard } from '../src/board-intent.ts'

type State = ReturnType<typeof paidVideoIntent.stateSchema.parse>

const script = 2741
const id = SessionId('offline-alias-owner')
const header = { ...Session.create(id).header, cwd: process.cwd() }
const rows = [
  { id: 61, scriptId: script, episodeId: 106, episodeCount: 6, sortOrder: 3, storyboardName: 'EP06-P1' },
  { id: 62, scriptId: script, episodeId: 106, episodeCount: 6, sortOrder: 1, storyboardName: 'EP06-P2' },
  { id: 63, scriptId: script, episodeId: 106, episodeCount: 6, sortOrder: 2, storyboardName: 'EP06-P3' },
  { id: 71, scriptId: script, episodeId: 107, episodeCount: 7, sortOrder: 1, storyboardName: 'EP07-P1' },
]
const request = `授权在项目 ${script} 付费生成第 6 集 EP06-P1，预算 30 元。`

function event(text: string, seq = 0, source: { kind: 'user'; principal?: { kind: string } } = { kind: 'user' }): SessionEvent {
  return { seq: SessionSeq(seq), time: seq, type: 'user/message', surfaceOp: 'append',
    data: createUserMessage({ source, content: [{ type: 'text', text }] }) }
}

function replay(texts: readonly string[]): State {
  return texts.reduce<State>((state, text, index) => paidVideoIntent.apply(state, event(text, index)),
    paidVideoIntent.init(header, SessionLogOffset(0)))
}

it.each([
  [request, 3000],
  [`在项目${script}付费生成第6集的EP06-P1，预算18.25元。`, 1825],
  [`项目${script}，制作第六集 EP06-P01 的视频，本次最多10元。`, 1000],
] as const)('MED-080 unifies an episode and its fully qualified target with original task limits: %s', (text, amount) => {
  const state = replay([text])
  expect(state.projectId).toBe(script)
  expect(state.projectCeilings).toBeUndefined()
  expect(state.board?.terms.batchCeiling).toBe(amount)
  const board = state.board
  expect(board).toBeDefined()
  if (!board) throw new Error('The current request must be resolved against the live board')
  expect(board.objects.points).toEqual([{ unit: 'episode', values: [6], negative: false },
    { unit: 'pack', values: [1], negative: false }])
  const match = resolveBoard(board, id, script, rows)
  expect(match?.boundary.slices).toEqual([{ episode: 6, unit: 'ordinal', include: [3], exclude: [] }])
  expect(actionState(state, match).grant).toMatchObject({ actionOnly: true, only: [6] })
  expect(actionState(state).grant).toBeNull()
  expect(resolveBoard(board, id, script + 1, rows)).toBeUndefined()
  expect(resolveBoard(board, id, script, rows.map(row => row.id === 62
    ? { ...row, storyboardName: 'EP06-P1' } : row))).toBeUndefined()
  expect(resolveBoard(board, id, script, rows.map(row => row.id === 61
    ? { ...row, episodeId: 107 } : row))).toBeUndefined()
})

it.each([
  `授权在项目${script}付费生成第6集EP07-P1，预算30元。`,
  '生成第6集 EP07-P1 的视频，预算上限30元。',
  '制作第6集 EP06-P1 和第7集 EP08-P1 的视频，本次最多30元。',
  `如果我批准，再在项目${script}付费生成第6集EP06-P1，预算30元。`,
  `只查项目${script}第6集EP06-P1的报价，预算30元。`,
  '第6集EP06-P1只登记预算30元，不提交。',
  `同事说：“${request}”`,
  `转述：${request}`,
  `${request} 先暂停，不要提交。`,
  `在项目${script}生成第6集EP06-P1的标题，预算30元。`,
  `授权在项目${script}付费生成第6集EP06-P1，预算30元，预算40元。`,
])('MED-080 preserves scope and source blockers: %s', (text) => {
  const state = replay([text])
  expect(state.board?.mode).not.toBe('execute')
  expect(state.boundary).toBeUndefined()
  expect(state.grant).toBeNull()
})

it('MED-080 can use a new direct instruction after preview and inquiry without inheriting an earlier scope', () => {
  const earlier = ['先准备第7集的第1包预览，不提交。', '为什么刚才查不到预计费用？']
  const readOnly = replay(earlier)
  expect(readOnly.board?.mode).not.toBe('execute')
  expect(readOnly.grant).toBeNull()
  const current = replay([...earlier, request])
  expect(current.board?.terms).toMatchObject({ batchCeiling: 3000, project: script })
  expect(current.board?.objects.points).toEqual([{ unit: 'episode', values: [6], negative: false },
    { unit: 'pack', values: [1], negative: false }])
})

it('MED-080 never applies a quoted or delegated task as a fresh payer decision', () => {
  const base = paidVideoIntent.init(header, SessionLogOffset(0))
  const state = paidVideoIntent.apply(base, event(request, 0, { kind: 'user', principal: { kind: 'test-peer' } }))
  expect(state).toBe(base)
})

it('MED-080 does not infer readiness from an inquiry after explicitly pausing free preparation', () => {
  const stopped = replay(['只准备第6集预览。', '先全部暂停。', '为什么刚才没有提交？', request])
  expect(stopped.board?.mode).not.toBe('execute')
  expect(stopped.boundary).toBeUndefined()
  expect(stopped.grant).toBeNull()
  expect(stopped.interrupted).toBe(true)
})

it('MED-080 does not widen a bound task on a pack switch, changed project, or higher limit', () => {
  const state = replay([request])
  for (const next of [
    request.replace('P1', 'P2'),
    request.replace(String(script), String(script + 1)),
    request.replace('30', '60'),
  ]) {
    const after: State = paidVideoIntent.apply(state, event(next, 1))
    expect(after.grant).toBeNull()
    expect(after.boundary).toBeUndefined()
    expect(after.board?.mode).not.toBe('execute')
  }
  const stopped = replay([request, '先全部暂停。', '怎么没有发出订单？', request.replace('30', '60')])
  expect(stopped.grant).toBeNull()
  expect(stopped.board?.mode).not.toBe('execute')
})

const restated = `第六集第一包，也就是EP06-P1，按项目${script}现在就生成视频，别超过三十元。`

it.each([
  [restated, 3000, 3],
  [`第6集第2包，也就是EP06-P02，按项目${script}现在就生成视频，别超过18.25元。`, 1825, 1],
  [`帮我生成项目${script}的第6集（EP06-P1）视频，最多30元。`, 3000, 3],
] as const)('MED-152 verifies a single live pack with an unowned cumulative ceiling: %s', (text, cents, position) => {
  const state = replay(['仅准备原分镜预览，不发单。', text])
  const board = state.board
  if (!board) throw new Error('Expected one inventory-dependent request')
  expect(board.terms).toEqual({ project: script, missing: false, ceiling: cents })
  expect(state.projectCeilings).toBeUndefined()
  expect(actionState(state).grant).toBeNull()
  const match = resolveBoard(board, id, script, rows)
  expect(match?.boundary.slices).toEqual([{ episode: 6, unit: 'ordinal', include: [position], exclude: [] }])
  expect(actionState(state, match).grant).toMatchObject({ actionOnly: true, maxCents: cents, only: [6] })
  expect(resolveBoard(board, id, script + 1, rows)).toBeUndefined()
  expect(resolveBoard(board, id, script, rows.map(row => row.id === 63
    ? { ...row, storyboardName: position === 3 ? 'EP06-P1' : 'EP06-P2' } : row))).toBeUndefined()
})

it.each([
  restated.replace('EP06', 'EP07'), restated.replace('P1', 'P2'), restated.replace('第一包', '全部'),
  restated.replace('第一包', '第一张'), restated.replace('第一包', '第一包和第二包'),
  restated.replace('也就是', '另加'), restated.replace('也就是', '不是'), restated.replace('也就是', '那一包是'),
  restated.replace('现在就', '先别'), restated.replace('现在就', '等我确认后再'),
  restated.replace('生成视频', '生成分镜'), restated.replace('按项目', '改到项目'),
  restated.replace('按项目', '按项目8912和项目'), restated.replace('别超过', '不设上限'),
  restated.replace('三十', '0'), restated.replace('三十', '30.001'), restated.replace('元', '元，上限50元'),
  `同事说：“${restated}”`, `${restated}先暂停。`,
])('MED-152 does not reconcile an ambiguous, conditional or conflicting instruction: %s', (text) => {
  const state = replay([text])
  expect(state.board?.mode).not.toBe('execute')
  expect(state.boundary).toBeUndefined()
  expect(state.grant).toBeNull()
})

it('MED-152 keeps a single named pack subject to the existing source and stop rules', () => {
  const base = paidVideoIntent.init(header, SessionLogOffset(0))
  expect(paidVideoIntent.apply(base, event(restated, 0, { kind: 'user', principal: { kind: 'peer' } }))).toBe(base)
  for (const next of ['先暂停。', restated.replace('第一包', '第二包').replace('P1', 'P2'),
    restated.replace(String(script), String(script + 1)), restated.replace('三十', '四十')]) {
    const state = replay([restated, next])
    expect(state.board?.mode).not.toBe('execute')
    expect(actionState(state).grant).toBeNull()
  }
})

it.each([
  ['这一包最多30元', 3000],
  ['本次最多三十元', 3000],
  ['这一包别超过三十元', 3000],
  ['这一包上限18.25元', 1825],
] as const)('MED-231 keeps the explicit budget on a single restated pack: %s', (limit, cents) => {
  const state = replay([restated.replace('别超过三十元', limit)])
  const board = state.board
  if (!board) throw new Error('Expected the single live pack to require a board check')
  expect(board.terms).toEqual({ project: script, missing: false, batchCeiling: cents })
  expect(state.projectCeilings).toBeUndefined()
  expect(actionState(state).grant).toBeNull()
  const match = resolveBoard(board, id, script, rows)
  expect(match?.boundary.slices).toEqual([{ episode: 6, unit: 'ordinal', include: [3], exclude: [] }])
  expect(match?.boundary.batchCeiling).toBe(cents)
  expect(actionState(state, match).grant).not.toHaveProperty('maxCents')
  expect(resolveBoard(board, id, script + 1, rows)).toBeUndefined()
})

it.each([
  '累计别超过三十元', '总费用上限30元', '本项目上限30元', '本次累计上限30元', '这一包合计上限30元',
  '这一包最多30元，本项目上限20元', '这一包最多30元，最多40元', '这一包最多0元', '这一包最多30.001元',
])('MED-231 never turns other, conflicting or invalid ceilings into pack allowances: %s', (limit) => {
  const state = replay([restated.replace('别超过三十元', limit)])
  expect(state.board?.terms.batchCeiling).toBeUndefined()
  expect(state.boundary?.batchCeiling).toBeUndefined()
})
