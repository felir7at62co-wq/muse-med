import { join } from 'node:path'
import { expect, it, onTestFinished } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import { createUserMessage, ToolCallId } from '@deepseek-ai/dsh-llm'
import SessionStore, { Session, SessionId, SessionLogOffset, SessionSeq, type SessionEvent } from '@deepseek-ai/dsh-session'
import SessionProjections from '@deepseek-ai/dsh-session-projection'
import type {} from '@deepseek-ai/dsh-tool-present/types'
import { actionState, paidVideoIntent } from '../src/video-intent.ts'
import { resolveBoard } from '../src/board-intent.ts'

type State = ReturnType<typeof paidVideoIntent.stateSchema.parse>

const owner = SessionId('offline-first-intent')
const script = 2751
const header = { ...Session.create(owner).header, cwd: process.cwd() }
const initial = () => paidVideoIntent.init(header, SessionLogOffset(0))
const rows = [
  { id: 72, scriptId: script, episodeId: 108, episodeCount: 8, sortOrder: 1, storyboardName: 'EP08-P2' },
  { id: 73, scriptId: script, episodeId: 108, episodeCount: 8, sortOrder: 2, storyboardName: 'EP08-P3' },
  { id: 93, scriptId: script, episodeId: 109, episodeCount: 9, sortOrder: 1, storyboardName: 'EP09-P3' },
]
function human(text: string, seq = 0): SessionEvent {
  return { seq: SessionSeq(seq), time: seq, type: 'user/message', surfaceOp: 'append',
    data: createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text }] }) }
}
function input(text: string, state: State = initial(), seq = 0): State {
  return paidVideoIntent.apply(state, human(text, seq))
}
function match(state: State, inventory = rows) {
  return state.board && resolveBoard(state.board, owner, script, inventory)
}

it.each([
  `在项目${script}付费生成第八集（EP08-P03），预算25.60元。`,
  `项目${script}，制作EP08_P3（第8集）的视频。这一包上限25.60元。`,
  `生成第8集：EP08 / P3 的视频；项目${script}；只这一包，上限25.60元。`,
  `预算25.60元；请生成第8集第3包的视频，项目${script}。`,
  `项目${script}，EP08 P3 这包请制作成视频，预算25.60元。`,
] as const)('MED-085 binds the exact task and its charge cap with equivalent coordinates: %s', (text) => {
  const state = input(text)
  const resolved = match(state)
  expect(resolved?.boundary).toMatchObject({ project: script, batchCeiling: 2560, slices: [
    { episode: 8, unit: 'ordinal', include: [2], exclude: [] },
  ] })
  expect(resolved?.boundary.ceiling).toBeUndefined()
  expect(actionState(state, resolved).grant).toMatchObject({ actionOnly: true, only: [8] })
  expect(actionState(state).grant).toBeNull()
  expect(state.projectCeilings).toBeUndefined()
})

it('MED-085 retains the distinct project-wide limit at admission', () => {
  const state = input(`在项目${script}付费生成第8集（EP08-P3），本项目上限25.60元。`)
  expect(match(state)?.boundary).toMatchObject({ project: script, ceiling: 2560 })
  expect(match(state)?.boundary.batchCeiling).toBeUndefined()
  expect(state.projectCeilings?.at(-1)).toMatchObject({ cents: 2560, project: script })
})

it('MED-085 does not assume a broader remaining allowance from an unowned ceiling', () => {
  const state = input(`在项目${script}付费生成第8集（EP08-P3），上限25.60元。`)
  expect(match(state)?.boundary).toMatchObject({ project: script, ceiling: 2560 })
  expect(match(state)?.boundary.batchCeiling).toBeUndefined()
  expect(state.projectCeilings).toBeUndefined()
})

it.each([
  `在项目${script}生成第8集（EP09-P3）的视频，预算25.60元。`,
  `在项目${script}生成EP08-P3（第9集）的视频，预算25.60元。`,
  `只核对项目${script}第8集（EP08-P3）的预览和花费；这一包上限25.60元。`,
  `请修改项目${script}第8集（EP08-P3）的视频脚本，预算25.60元。`,
  `同事说：“在项目${script}生成第8集（EP08-P3）的视频，预算25.60元。”`,
  '等我批准后再生成第8集（EP08-P3）的视频，这一包上限25.60元。',
  '第8集（EP08-P3）预算25.60元，别生成。',
])('MED-085 selector facts do not override a non-order or a conflict: %s', (text) => {
  const state = input(text)
  expect(state.board?.mode).not.toBe('execute')
  expect(state.boundary).toBeUndefined()
  expect(state.grant).toBeNull()
})

it('MED-085 requires a unique adopted pack even when its display coordinates both agree', () => {
  const state = input(`在项目${script}生成第8集（EP08-P3）的视频，预算25.60元。`)
  expect(match(state)).toBeDefined()
  expect(match(state, rows.map(row => row.id === 72 ? { ...row, storyboardName: 'EP08-P3' } : row))).toBeUndefined()
  expect(match(state, rows.map(row => row.id === 73 ? { ...row, episodeId: 109 } : row))).toBeUndefined()
})

it('MED-085 uses the same projected choice after a status question and rejects a subsequent pause', () => {
  const admitted = input(`在项目${script}生成第8集（EP08-P3）的视频，预算25.60元。`)
  const checkpoint: State = paidVideoIntent.stateSchema.parse(JSON.parse(JSON.stringify(admitted)))
  const ongoing = input('还要多久能做好？', checkpoint, 1)
  expect(ongoing.messageId).toBe(admitted.messageId)
  expect(match(ongoing)).toEqual(match(admitted))
  const stop = input('现在停一下，不要提交了。', ongoing, 2)
  expect(actionState(stop, match(admitted)).grant).toBeNull()
  expect(match(input('好的，继续。', stop, 3))).toBeUndefined()
})

const shownPath = join(header.cwd, 'video_tasks', 'storyboard-73-0123456789ab.storyboard-native.prepared.json')
const otherPath = join(header.cwd, 'video_tasks', 'storyboard-72-0123456789ab.storyboard-native.prepared.json')
function presentation(files: string[]): SessionEvent {
  return { type: 'deliverables/presented', seq: SessionSeq(1), time: 1,
    data: { turn: 1, callId: ToolCallId('offline-display'), files: files.map(path => ({ path })) } }
}
function shown(files: string[], state: State = input('先只给我看第8集的预览。')): State {
  return paidVideoIntent.apply(state, presentation(files))
}

it.each([
  '请把这张分镜卡做成视频。',
  '这张做成成片。',
  '把它做成视频，马上开始。',
  '这张卡提交生成视频。',
])('MED-085 binds a singular current order to the native presentation rather than an Agent-selected card: %s', (text) => {
  const preview = shown([shownPath])
  const state = input(text, preview, 2)
  expect(state.grant).toMatchObject({ kind: 'prepared', round: preview.messageId, unique: true,
    presented: { path: shownPath, episode: 8 } })
  expect(state.grantId).toBe(state.messageId)
  expect(state.grantId).not.toBe(preview.messageId)
})

it('MED-085 never binds a singular current request to one of two shown cards or an unshown preview', () => {
  for (const files of [[], [shownPath, otherPath]]) {
    const unresolved = input('帮我把这张做成视频。', shown(files), 2)
    expect(unresolved.grant?.kind === 'prepared' ? unresolved.grant.presented : undefined).toBeUndefined()
    expect(match(unresolved)).toBeUndefined()
  }
})

it('MED-085 has no inventory fallback when the requested count disagrees with the presentation', () => {
  const onlyOneWasShown = shown([shownPath])
  const unresolved = input('把这两张卡做成视频。', onlyOneWasShown, 2)
  expect(unresolved.evidence?.missing).toEqual(['preview_presentation'])
  expect(unresolved.grant).toBeNull()
  expect(match(unresolved)).toBeUndefined()
})

it.each([
  '这张卡我看过了。',
  '等我审核完再把这张做成视频。',
  '只修这张卡的视频脚本。',
  '他问：这张卡提交生成视频吗？',
  '把这两张卡做成视频。',
  '把它们做成视频。',
  '把这张做成视频，项目上限6元。',
])('MED-085 a native presentation cannot override uncertainty, changed terms or merely reviewing: %s', (text) => {
  const state = input(text, shown([shownPath]), 2)
  expect(state.grant?.kind === 'prepared' ? state.grant.presented : undefined).toBeUndefined()
})

it('MED-085 restores the same native presentation and current decision without a second approval', async () => {
  const context = new Context()
  onTestFinished(() => context.fiber.dispose())
  await context.plugin(SessionStore)
  await context.plugin(SessionProjections)
  await context.sessionProjections.register(paidVideoIntent)
  const reader = context.sessionProjections
  const zero = SessionLogOffset(0)
  const before = [human('先只给我看第8集的预览。'), presentation([shownPath])]
  const current = human('把这张做成成片。', 2)
  const events = [...before, current]
  const checkpoint = reader.restore({}, before, zero, header, zero).checkpoint
  const fromCheckpoint = reader.restore(checkpoint, events, zero, header, zero).checkpoint.jubianPaidVideoIntent
  expect(fromCheckpoint).toEqual(reader.restore({}, events, zero, header, zero).checkpoint.jubianPaidVideoIntent)
  const state = paidVideoIntent.stateSchema.parse(fromCheckpoint?.val)
  expect(state.grant).toMatchObject({ kind: 'prepared', presented: { path: shownPath } })
  expect(paidVideoIntent.onHistoryLoss(state, initial()).grant).toBeNull()
})

const packRequest = `帮我生成项目${script}的第8集（EP08-P3）视频，最多30元。`

it.each([
  '替我看看这句话：' + packRequest,
  '请看一下这句话，生成第8集视频。',
  '帮我分析这段文字：帮忙生成这个视频。',
  '请检查下面的内容：他说「' + packRequest + '」对吗？',
  '这句话请帮我看一下：' + packRequest,
  packRequest + '帮我看看这句话。',
])('MED-159 treats the statement as the object of review before resolving any scope: %s', (text) => {
  const state = input(text)
  expect(state).toMatchObject({ grant: null, grantId: null, projectId: null, clarify: false })
  expect(state.board ?? state.boundary ?? state.prepared ?? state.projectCeilings).toBeUndefined()
  const clauseIndex: unknown = expect.any(Number)
  expect(state.evidence?.clauses).toEqual([{ index: clauseIndex, roles: ['read_or_quote'], objects: [] }])
  expect(input('进度怎么样？', state, 1).grantId).toBeNull()
  expect(match(input(packRequest, state, 1))?.boundary.project).toBe(script)
})

it.each(['这些都生成视频。', '把它们都生成视频。', '这个也生成视频。'])('MED-159 an ungrounded pointer cannot use a review as its subject: %s', (text) => {
  const reviewed = input('替我看看这句话：' + packRequest)
  const state = input(text, reviewed, 1)
  expect(state).toMatchObject({ grant: null, grantId: null, clarify: false })
  expect(state.board ?? state.boundary).toBeUndefined()
})

it.each(['请执行这句话：', '按照这段话：', '执行下面的内容：'])('MED-159 a statement used as the basis of an explicit instruction is not a review: %s', (prefix) => {
  expect(match(input(prefix + packRequest))?.boundary.project).toBe(script)
})

it('MED-159 distinguishes the text of a request from the presented card and from direct instructions', () => {
  const preview = shown([shownPath])
  const text = '把这张做成视频。'
  expect(input('看看这句话：' + text, preview, 2).grant).toBeNull()
  expect(input(text, preview, 2).grant).toMatchObject({ kind: 'prepared', presented: { path: shownPath } })
  expect(input('生成第8集视频给我看看。').grant).toMatchObject({ kind: 'episodes', first: 8 })
  expect(match(input('按这句话执行：' + packRequest))?.boundary.project).toBe(script)
})

it.each([
  '按这些要求：' + packRequest,
  `请生成这些视频：项目${script}的EP08-P3。`,
  `把这些分镜按项目${script}第八集第三包生成视频，预算30元。`,
])('MED-159 interprets a fresh instruction containing a pointer on its own evidence: %s', (text) => {
  const original = match(input(text))?.boundary
  expect(original?.project).toBe(script)
  const previous = input('替我看看这句话：帮我生成项目6789的第9集（EP09-P1）视频，最多10元。')
  const current = input(text, previous, 1)
  expect(match(current)?.boundary).toEqual({ ...original, source: current.messageId })
})

it('MED-159 discards only the review as a selection, not a later independent native instruction', () => {
  const review = input('替我看看这句话：生成项目6789第9集视频，预算1元。')
  const direct = input(packRequest, review, 1)
  expect(match(direct)?.boundary).toMatchObject({ project: script, ceiling: 3000 })
  expect(direct.grantId).not.toBe(review.messageId)
  expect(input('进度怎么样？', direct, 2)).toBe(direct)
  const selection = shown([shownPath], input('先只给我看第8集的预览。', review, 1))
  expect(input('把这张做成视频。', selection, 2).grant).toMatchObject({ kind: 'prepared', presented: { path: shownPath } })
  const paused = input('先暂停，不要提交。', direct, 2)
  const held = input('替我看看这句话：' + packRequest, paused, 3)
  expect(input('进度怎么样？', held, 4)).toMatchObject({ grant: null, interrupted: true, pausedBudget: true })
})
